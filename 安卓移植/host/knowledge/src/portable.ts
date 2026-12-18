// Portable knowledge snapshot support (P2-8b): maps the SQLite knowledge store (`kb_*` tables) to/from the
// upstream desktop `.ainovel` knowledge format and an optional Android vector/metadata sidecar.
//
// 1. `portable-knowledge-source.json` (upstream, strict): { version: 1, documents: [{ docId, fileName, corpusKind,
//    materialRole?, chunks: [{ chunkIndex, text }], copy? }] } sorted by docId. Desktop restores it as text-only
//    knowledge (LanceDB rebuilt without vectors); Android restores it into `<project>/.ai-novel/knowledge.db`.
// 2. Optional sidecar (`temp/portable-knowledge-vectors.json` in the archive; materialized under
//    `.ai-novel/temp/`): embedding-space identity + per-chunk Float32 vectors (base64) + host metadata
//    (title/sourceType/sourceRef/chapterNumber/chapterTitle/revision/contentHash). It never alters the upstream
//    snapshot schema; desktop ignores it because upstream project assets omit top-level `temp/`.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isKnowledgeMaterialRole } from '@upstream/knowledge-document-role'
import { decodeVector } from './vector'
import type { SqliteKnowledgeStore } from './store'
import type {
  ExpectedEmbeddingSpace,
  HostPortableKnowledgeVectors,
  KnowledgeCopy,
  KnowledgeCorpusKind,
  KnowledgeMaterialRole,
  KnowledgeSourceType,
  PortableKnowledgeDocument,
  PortableKnowledgeEmbeddingSpace,
  PortableKnowledgeExportResult,
  PortableKnowledgeImportOutcome,
  PortableKnowledgeSnapshot,
  PortableKnowledgeStats,
  PortableKnowledgeVectorDocument,
  PortableKnowledgeVectorEntry,
  PortableKnowledgeVectorMetadata,
} from './types'

type PortableError = Error & { code?: string }

function fail(code: string): never {
  const error = new Error(code) as PortableError
  error.code = code
  throw error
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PORTABLE_KNOWLEDGE_INVALID')
  return value as Record<string, unknown>
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail('PORTABLE_KNOWLEDGE_INVALID')
  }
}

function portableText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) fail('PORTABLE_KNOWLEDGE_INVALID')
  return value
}

function portableFileName(value: unknown): string {
  const fileName = portableText(value)
  if (fileName.length > 512 || path.posix.isAbsolute(fileName) || path.win32.isAbsolute(fileName)) {
    fail('PORTABLE_KNOWLEDGE_INVALID')
  }
  return fileName
}

function portableCorpusKind(value: unknown): KnowledgeCorpusKind {
  if (value !== 'reference' && value !== 'project-knowledge' && value !== 'unknown') {
    fail('PORTABLE_KNOWLEDGE_INVALID')
  }
  return value
}

function portableMaterialRole(value: unknown): { materialRole?: KnowledgeMaterialRole } {
  if (value === undefined || value === null) return {}
  if (!isKnowledgeMaterialRole(value)) fail('PORTABLE_KNOWLEDGE_INVALID')
  return { materialRole: value }
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Strict parser/serializer matching upstream `electron/vector-store.ts` `parsePortableKnowledgeSnapshot`. */
export function parsePortableKnowledgeSnapshot(value: unknown): PortableKnowledgeSnapshot {
  const source = record(value)
  exactKeys(source, ['version', 'documents'])
  if (source.version !== 1 || !Array.isArray(source.documents)) fail('PORTABLE_KNOWLEDGE_INVALID')
  const documentIds = new Set<string>()
  const documents = source.documents.map((item): PortableKnowledgeDocument => {
    const document = record(item)
    exactKeys(document, ['docId', 'fileName', 'corpusKind', 'chunks',
      ...(document.materialRole === undefined ? [] : ['materialRole']),
      ...(document.copy === undefined ? [] : ['copy'])])
    const docId = portableText(document.docId)
    const fileName = portableFileName(document.fileName)
    const corpusKind = portableCorpusKind(document.corpusKind)
    if (documentIds.has(docId) || !Array.isArray(document.chunks) || document.chunks.length === 0) {
      fail('PORTABLE_KNOWLEDGE_INVALID')
    }
    documentIds.add(docId)
    const chunks = document.chunks.map((entry, index) => {
      const chunk = record(entry)
      exactKeys(chunk, ['chunkIndex', 'text'])
      if (chunk.chunkIndex !== index) fail('PORTABLE_KNOWLEDGE_INVALID')
      return { chunkIndex: index, text: portableText(chunk.text) }
    })
    let copy: KnowledgeCopy | undefined
    if (document.copy !== undefined) {
      const raw = record(document.copy)
      exactKeys(raw, ['content', 'indexedHash', 'edited', 'indexDirty'])
      if (typeof raw.content !== 'string' || typeof raw.indexedHash !== 'string'
        || !/^[a-f0-9]{64}$/u.test(raw.indexedHash)
        || typeof raw.edited !== 'boolean' || typeof raw.indexDirty !== 'boolean'
        || (!raw.indexDirty && sha256Text(raw.content) !== raw.indexedHash)) {
        fail('PORTABLE_KNOWLEDGE_INVALID')
      }
      copy = { content: raw.content, indexedHash: raw.indexedHash, edited: raw.edited, indexDirty: raw.indexDirty }
    }
    return {
      docId,
      fileName,
      corpusKind,
      ...portableMaterialRole(document.materialRole),
      chunks,
      ...(copy ? { copy } : {}),
    }
  })
  documents.sort((left, right) => left.docId.localeCompare(right.docId))
  return { version: 1, documents }
}

export function serializePortableKnowledgeSnapshot(snapshot: PortableKnowledgeSnapshot): Buffer {
  return Buffer.from(`${JSON.stringify(parsePortableKnowledgeSnapshot(snapshot))}\n`, 'utf8')
}

// ---------------------------------------------------------------------------------------------
// Optional Android vector/metadata sidecar
// ---------------------------------------------------------------------------------------------

function failVectors(): never {
  fail('PORTABLE_KNOWLEDGE_VECTORS_INVALID')
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u
const SOURCE_TYPES = new Set<KnowledgeSourceType>(['finalized', 'planning', 'reference', 'split', 'legacy'])
const MAX_VECTOR_DIMENSION = 16_384

function vectorsRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) failVectors()
  return value as Record<string, unknown>
}

function vectorsExactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) failVectors()
}

function shortText(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (!allowEmpty && value.length === 0)) {
    failVectors()
  }
  return value
}

function parseEmbeddingSpace(value: unknown): PortableKnowledgeEmbeddingSpace | null {
  if (value === null) return null
  const space = vectorsRecord(value)
  vectorsExactKeys(space, ['modelFingerprint', 'distanceMetric', 'vectorDimension', 'modelName'])
  const modelFingerprint = shortText(space.modelFingerprint, 512).trim()
  if (!modelFingerprint) failVectors()
  const distanceMetric = shortText(space.distanceMetric, 64).trim().toLowerCase()
  if (!distanceMetric) failVectors()
  const vectorDimension = space.vectorDimension
  if (!Number.isSafeInteger(vectorDimension) || (vectorDimension as number) <= 0
    || (vectorDimension as number) > MAX_VECTOR_DIMENSION) failVectors()
  const modelName = shortText(space.modelName, 512, true)
  return { modelFingerprint, distanceMetric, vectorDimension: vectorDimension as number, modelName }
}

function parseVectorMetadata(value: unknown): PortableKnowledgeVectorMetadata {
  const metadata = vectorsRecord(value)
  const allowed = ['title', 'sourceType', 'revision']
  for (const optional of ['sourceRef', 'chapterNumber', 'chapterTitle', 'contentHash']) {
    if (metadata[optional] !== undefined) allowed.push(optional)
  }
  vectorsExactKeys(metadata, allowed)
  const title = shortText(metadata.title, 1024, true)
  if (typeof metadata.sourceType !== 'string' || !SOURCE_TYPES.has(metadata.sourceType as KnowledgeSourceType)) failVectors()
  const revision = metadata.revision
  if (!Number.isSafeInteger(revision) || (revision as number) < 1 || (revision as number) > 1_000_000) failVectors()
  const result: PortableKnowledgeVectorMetadata = {
    title,
    sourceType: metadata.sourceType as KnowledgeSourceType,
    ...(metadata.sourceRef !== undefined ? { sourceRef: shortText(metadata.sourceRef, 512) } : {}),
    ...(metadata.chapterNumber !== undefined ? (() => {
      const chapter = metadata.chapterNumber
      if (!Number.isSafeInteger(chapter) || (chapter as number) < 1 || (chapter as number) > 1_000_000) failVectors()
      return { chapterNumber: chapter as number }
    })() : {}),
    ...(metadata.chapterTitle !== undefined ? { chapterTitle: shortText(metadata.chapterTitle, 512) } : {}),
    revision: revision as number,
    ...(metadata.contentHash !== undefined ? (() => {
      if (typeof metadata.contentHash !== 'string' || !/^[a-f0-9]{64}$/u.test(metadata.contentHash)) failVectors()
      return { contentHash: metadata.contentHash }
    })() : {}),
  }
  return result
}

function decodeF32Base64(value: unknown, dimension: number): string {
  if (typeof value !== 'string' || value.length === 0 || !BASE64.test(value)) failVectors()
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) failVectors()
  if (bytes.byteLength !== dimension * 4) failVectors()
  const decoded = decodeVector(bytes, dimension)
  for (const entry of decoded) if (!Number.isFinite(entry)) failVectors()
  return value
}

export function parseHostPortableKnowledgeVectors(
  value: unknown,
  snapshot?: PortableKnowledgeSnapshot,
): HostPortableKnowledgeVectors {
  const source = vectorsRecord(value)
  vectorsExactKeys(source, ['version', 'embeddingSpace', 'documents'])
  if (source.version !== 1 || !Array.isArray(source.documents)) failVectors()
  const embeddingSpace = parseEmbeddingSpace(source.embeddingSpace)
  const snapshotDocs = snapshot ? new Map(snapshot.documents.map(doc => [doc.docId, doc])) : null
  const seen = new Set<string>()
  const documents = source.documents.map((item): PortableKnowledgeVectorDocument => {
    const document = vectorsRecord(item)
    vectorsExactKeys(document, ['docId', 'metadata', 'vectors'])
    const docId = shortText(document.docId, 512)
    if (seen.has(docId) || (snapshotDocs && !snapshotDocs.has(docId))) failVectors()
    seen.add(docId)
    const metadata = parseVectorMetadata(document.metadata)
    if (!Array.isArray(document.vectors)) failVectors()
    let previousIndex = -1
    const vectors = document.vectors.map((entry): PortableKnowledgeVectorEntry => {
      const vector = vectorsRecord(entry)
      vectorsExactKeys(vector, ['chunkIndex', 'f32'])
      const chunkIndex = vector.chunkIndex
      if (!Number.isSafeInteger(chunkIndex) || (chunkIndex as number) < 0 || (chunkIndex as number) <= previousIndex) {
        failVectors()
      }
      previousIndex = chunkIndex as number
      if (snapshotDocs) {
        const doc = snapshotDocs.get(docId)!
        if ((chunkIndex as number) >= doc.chunks.length) failVectors()
      }
      if (!embeddingSpace) failVectors()
      return { chunkIndex: chunkIndex as number, f32: decodeF32Base64(vector.f32, embeddingSpace.vectorDimension) }
    })
    return { docId, metadata, vectors }
  })
  if (snapshotDocs) {
    if (documents.length !== snapshotDocs.size) failVectors()
    for (const docId of snapshotDocs.keys()) if (!seen.has(docId)) failVectors()
  }
  documents.sort((left, right) => left.docId.localeCompare(right.docId))
  return { version: 1, embeddingSpace, documents }
}

export function serializeHostPortableKnowledgeVectors(value: HostPortableKnowledgeVectors): Buffer {
  return Buffer.from(`${JSON.stringify(parseHostPortableKnowledgeVectors(value))}\n`, 'utf8')
}

// ---------------------------------------------------------------------------------------------
// Store <-> portable snapshot
// ---------------------------------------------------------------------------------------------

interface RawDocumentRow {
  [key: string]: unknown
  id: string
  file_name: string
  title: string
  source_type: string
  source_ref: string | null
  corpus_kind: string
  material_role: string | null
  chapter_number: number | null
  chapter_title: string | null
  revision: number
  content_hash: string | null
  copy_present: number
  copy_content: string | null
  copy_indexed_hash: string | null
  copy_edited: number
  copy_index_dirty: number
}

interface RawChunkRow {
  [key: string]: unknown
  ordinal: number
  text: string
  embedding: Uint8Array | ArrayBuffer | null
  embedding_model: string | null
  dim: number | null
  vector_state: string
}

interface RawSpaceRow {
  [key: string]: unknown
  generation: number
  model_fingerprint: string
  distance_metric: string
  vector_dimension: number
  status: string
  model_name: string
}

function emptyExport(): PortableKnowledgeExportResult {
  return {
    snapshot: { version: 1, documents: [] },
    vectors: { version: 1, embeddingSpace: null, documents: [] },
    stats: { documents: 0, chunks: 0, vectorChunks: 0, hasVectors: false },
  }
}

function tableExists(store: SqliteKnowledgeStore, name: string): boolean {
  const row = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    { name?: unknown } | undefined
  return row?.name === name
}

function blobBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}

/** Projects the whole SQLite knowledge store into the portable snapshot + vector sidecar. Throws PORTABLE_KNOWLEDGE_INVALID. */
export function exportPortableKnowledge(store: SqliteKnowledgeStore): PortableKnowledgeExportResult {
  const db = store.db
  if (!tableExists(store, 'kb_documents') || !tableExists(store, 'kb_chunks')) return emptyExport()
  const spaces = db.prepare(
    'SELECT generation, model_fingerprint, distance_metric, vector_dimension, status, model_name FROM kb_embedding_spaces ORDER BY generation',
  ).all() as unknown as RawSpaceRow[]
  let active: RawSpaceRow | null = null
  for (const row of spaces) if (String(row.status) === 'active') active = row
  let embeddingSpace: PortableKnowledgeEmbeddingSpace | null = null
  if (active) {
    const vectorDimension = Number(active.vector_dimension)
    if (!Number.isSafeInteger(vectorDimension) || vectorDimension <= 0 || vectorDimension > MAX_VECTOR_DIMENSION) {
      fail('PORTABLE_KNOWLEDGE_INVALID')
    }
    embeddingSpace = {
      modelFingerprint: String(active.model_fingerprint),
      distanceMetric: String(active.distance_metric ?? 'l2').trim().toLowerCase() || 'l2',
      vectorDimension,
      modelName: String(active.model_name ?? ''),
    }
  }
  const rows = db.prepare(`SELECT id, file_name, title, source_type, source_ref, corpus_kind, material_role,
      chapter_number, chapter_title, revision, content_hash, copy_present, copy_content, copy_indexed_hash,
      copy_edited, copy_index_dirty FROM kb_documents ORDER BY id`).all() as unknown as RawDocumentRow[]
  const rawDocuments: Array<Record<string, unknown>> = []
  const metadataByDoc = new Map<string, PortableKnowledgeVectorMetadata>()
  const vectorsByDoc = new Map<string, PortableKnowledgeVectorEntry[]>()
  let totalChunks = 0
  let vectorChunks = 0
  const chunkStatement = db.prepare(
    'SELECT ordinal, text, embedding, embedding_model, dim, vector_state FROM kb_chunks WHERE document_id = ? ORDER BY ordinal',
  )
  for (const row of rows) {
    const docId = typeof row.id === 'string' && row.id.length > 0 ? row.id : fail('PORTABLE_KNOWLEDGE_INVALID')
    const fileName = typeof row.file_name === 'string' ? row.file_name : fail('PORTABLE_KNOWLEDGE_INVALID')
    const chunkRows = chunkStatement.all(docId) as unknown as RawChunkRow[]
    if (chunkRows.length === 0) fail('PORTABLE_KNOWLEDGE_INVALID')
    const chunks: Array<{ chunkIndex: number; text: string }> = []
    const vectors: PortableKnowledgeVectorEntry[] = []
    for (let index = 0; index < chunkRows.length; index += 1) {
      const chunk = chunkRows[index]!
      if (Number(chunk.ordinal) !== index || typeof chunk.text !== 'string') fail('PORTABLE_KNOWLEDGE_INVALID')
      chunks.push({ chunkIndex: index, text: chunk.text })
      if (embeddingSpace && chunk.vector_state === 'embedded' && chunk.embedding != null
        && String(chunk.embedding_model ?? '') === embeddingSpace.modelFingerprint
        && Number(chunk.dim) === embeddingSpace.vectorDimension) {
        const bytes = blobBytes(chunk.embedding)
        if (!bytes || bytes.byteLength !== embeddingSpace.vectorDimension * 4) fail('PORTABLE_KNOWLEDGE_INVALID')
        const decoded = decodeVector(bytes, embeddingSpace.vectorDimension)
        for (const value of decoded) if (!Number.isFinite(value)) fail('PORTABLE_KNOWLEDGE_INVALID')
        vectors.push({ chunkIndex: index, f32: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') })
      }
    }
    totalChunks += chunks.length
    vectorChunks += vectors.length
    const document: Record<string, unknown> = {
      docId,
      fileName,
      corpusKind: typeof row.corpus_kind === 'string' ? row.corpus_kind : 'unknown',
    }
    if (row.material_role !== null && row.material_role !== undefined) document.materialRole = row.material_role
    document.chunks = chunks
    if (Number(row.copy_present)) {
      document.copy = {
        content: row.copy_content,
        indexedHash: row.copy_indexed_hash,
        edited: Boolean(Number(row.copy_edited)),
        indexDirty: Boolean(Number(row.copy_index_dirty)),
      }
    }
    rawDocuments.push(document)
    const title = typeof row.title === 'string' ? row.title : fileName
    if (typeof row.source_type !== 'string' || !SOURCE_TYPES.has(row.source_type as KnowledgeSourceType)) {
      fail('PORTABLE_KNOWLEDGE_INVALID')
    }
    const revision = Number(row.revision ?? 1)
    const metadata: PortableKnowledgeVectorMetadata = {
      title,
      sourceType: row.source_type as KnowledgeSourceType,
      ...(typeof row.source_ref === 'string' && row.source_ref.length > 0 ? { sourceRef: row.source_ref } : {}),
      ...(row.chapter_number !== null && row.chapter_number !== undefined ? { chapterNumber: Number(row.chapter_number) } : {}),
      ...(typeof row.chapter_title === 'string' && row.chapter_title.length > 0 ? { chapterTitle: row.chapter_title } : {}),
      revision,
      ...(typeof row.content_hash === 'string' && row.content_hash.length > 0 ? { contentHash: row.content_hash } : {}),
    }
    metadataByDoc.set(docId, metadata)
    vectorsByDoc.set(docId, vectors)
  }
  const snapshot = parsePortableKnowledgeSnapshot({ version: 1, documents: rawDocuments })
  const vectorDocuments = snapshot.documents.map((document): PortableKnowledgeVectorDocument => ({
    docId: document.docId,
    metadata: metadataByDoc.get(document.docId) ?? fail('PORTABLE_KNOWLEDGE_INVALID'),
    vectors: vectorsByDoc.get(document.docId) ?? [],
  }))
  const vectors = parseHostPortableKnowledgeVectors({
    version: 1,
    embeddingSpace,
    documents: vectorDocuments,
  }, snapshot)
  const stats: PortableKnowledgeStats = {
    documents: snapshot.documents.length,
    chunks: totalChunks,
    vectorChunks,
    hasVectors: vectorChunks > 0,
  }
  return { snapshot, vectors, stats }
}

function matchesExpectedSpace(space: PortableKnowledgeEmbeddingSpace, expected: ExpectedEmbeddingSpace | undefined): boolean {
  if (!expected) return true
  if (typeof expected.modelFingerprint !== 'string' || !expected.modelFingerprint.trim()) return false
  if (expected.modelFingerprint.trim() !== space.modelFingerprint) return false
  const distance = (expected.distanceMetric ?? 'l2').trim().toLowerCase()
  if (distance !== space.distanceMetric) return false
  if (expected.vectorDimension !== undefined && expected.vectorDimension !== space.vectorDimension) return false
  return true
}

/**
 * Imports a portable snapshot into an EMPTY knowledge store using the host-knowledge API (`addChunks`).
 *
 * Vector reuse rule:
 *  - The snapshot + optional sidecar must be structurally valid (invalid sidecar throws
 *    `PORTABLE_KNOWLEDGE_VECTORS_INVALID`; invalid snapshot throws `PORTABLE_KNOWLEDGE_INVALID`).
 *  - Vectors are restored into the active embedding space ONLY when the sidecar carries a valid embedding space,
 *    every chunk of every document has a vector of the recorded dimension, and (when provided)
 *    `expectedEmbeddingSpace` matches fingerprint/distanceMetric/dimension.
 *  - Otherwise all chunks are imported text-only (`pending`, vectorless): full-text search works immediately,
 *    `getVectorlessCount(embedder)` reports every chunk, and `backfillVectors` rebuilds vectors later.
 */
export async function importPortableKnowledge(
  store: SqliteKnowledgeStore,
  value: unknown,
  vectorsValue?: unknown,
  options: { expectedEmbeddingSpace?: ExpectedEmbeddingSpace } = {},
): Promise<PortableKnowledgeImportOutcome> {
  const snapshot = parsePortableKnowledgeSnapshot(value)
  const parsedVectors = vectorsValue === undefined ? null : parseHostPortableKnowledgeVectors(vectorsValue, snapshot)
  if (snapshot.documents.length === 0) {
    return { documents: 0, chunks: 0, vectorChunks: 0, vectorState: 'none', embeddingSpace: null }
  }
  const existing = store.db.prepare('SELECT COUNT(*) AS n FROM kb_documents').get() as { n?: unknown } | undefined
  if (Number(existing?.n ?? 0) > 0) fail('PORTABLE_KNOWLEDGE_TARGET_EXISTS')

  let space: PortableKnowledgeEmbeddingSpace | null = null
  let reuse = false
  if (parsedVectors?.embeddingSpace && matchesExpectedSpace(parsedVectors.embeddingSpace, options.expectedEmbeddingSpace)) {
    const candidate = parsedVectors.embeddingSpace
    const byDoc = new Map(parsedVectors.documents.map(document => [document.docId, document]))
    let complete = true
    for (const document of snapshot.documents) {
      const entry = byDoc.get(document.docId)
      if (!entry || entry.vectors.length !== document.chunks.length) { complete = false; break }
      for (let index = 0; index < document.chunks.length; index += 1) {
        if (entry.vectors[index]?.chunkIndex !== index) { complete = false; break }
      }
      if (!complete) break
    }
    if (complete) {
      space = candidate
      reuse = true
    }
  }
  const vectorByDoc = reuse && parsedVectors
    ? new Map(parsedVectors.documents.map(document => [document.docId, document.vectors]))
    : null
  const metadataByDoc = parsedVectors
    ? new Map(parsedVectors.documents.map(document => [document.docId, document.metadata]))
    : null
  let totalChunks = 0
  for (const document of snapshot.documents) {
    const metadata = metadataByDoc?.get(document.docId)
    const metadataSourceType = metadata?.sourceType
    const roleMatchesSource = !(metadataSourceType === 'finalized' && document.materialRole !== 'finalized-chapter')
      && !(metadataSourceType === 'planning' && document.materialRole !== 'author-material')
    let embedding: { vectors: number[][]; embeddingSpace: { modelFingerprint: string; distanceMetric: string } } | undefined
    if (reuse && space && vectorByDoc) {
      const entries = vectorByDoc.get(document.docId)!
      embedding = {
        vectors: entries.map(entry => Array.from(decodeVector(Buffer.from(entry.f32, 'base64'), space.vectorDimension))),
        embeddingSpace: { modelFingerprint: space.modelFingerprint, distanceMetric: space.distanceMetric },
      }
    }
    const result = await store.addChunks(document.docId, document.fileName, document.chunks.map(chunk => chunk.text), {
      ...(embedding ? { embedding } : {}),
      ...(metadata ? {
        title: metadata.title,
        revision: metadata.revision,
        ...(metadata.sourceRef !== undefined ? { sourceRef: metadata.sourceRef } : {}),
        ...(metadata.chapterNumber !== undefined ? { chapterNumber: metadata.chapterNumber } : {}),
        ...(metadata.chapterTitle !== undefined ? { chapterTitle: metadata.chapterTitle } : {}),
        ...(metadata.contentHash !== undefined ? { contentHash: metadata.contentHash } : {}),
      } : {}),
      ...(metadata && roleMatchesSource ? { sourceType: metadata.sourceType } : {}),
      ...(document.materialRole ? { materialRole: document.materialRole } : {}),
      corpusKind: document.corpusKind,
      ...(document.copy ? { copy: document.copy } : {}),
    })
    if (!result.success) {
      fail(result.error && /^[A-Z][A-Z0-9_]*$/u.test(result.error) ? result.error : 'PORTABLE_KNOWLEDGE_INVALID')
    }
    totalChunks += document.chunks.length
  }
  if (reuse && space) {
    try {
      store.db.prepare("UPDATE kb_embedding_spaces SET model_name = ? WHERE status = 'active' AND model_fingerprint = ? AND vector_dimension = ?")
        .run(space.modelName, space.modelFingerprint, space.vectorDimension)
    } catch {
      // model_name is informational only; ignore metadata write failures
    }
  }
  const rebuilt = exportPortableKnowledge(store)
  if (!serializePortableKnowledgeSnapshot(snapshot).equals(serializePortableKnowledgeSnapshot(rebuilt.snapshot))) {
    fail('PORTABLE_KNOWLEDGE_REBUILD_FAILED')
  }
  return {
    documents: snapshot.documents.length,
    chunks: totalChunks,
    vectorChunks: reuse ? totalChunks : 0,
    vectorState: reuse ? 'reused' : 'pending',
    embeddingSpace: reuse ? space : null,
  }
}
