// SQLite knowledge store: documents / chunks / copies / embedding spaces / vectors / search / rebuild.
// Table prefix: kb_ only. All state lives in the injected project DB (see schema.ts).
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { chunkText } from '@upstream/embedding'
import { normalizeEmbeddingOptions } from '@upstream/embedding-options'
import { fuseRecall } from '@upstream/knowledge-recall'
import { knowledgeDocumentRole, isKnowledgeMaterialRole } from '@upstream/knowledge-document-role'
import { knowledgeLaneOf } from '@upstream/generation-knowledge'
import { knowledgeFailureCode } from '@upstream/knowledge-base-failure'
import type {
  AddChunksOptions,
  AddChunksResult,
  BackfillOptions,
  ChunkInfo,
  ChunkText,
  CopyIndexStatus,
  DocumentInfo,
  DocumentIntegrity,
  DocumentListFilters,
  DocumentStatus,
  EmbeddingProbe,
  EmbeddingSpaceIdentity,
  EmbeddingSpaceStatus,
  EmbeddingVectors,
  FillDocumentVectorsResult,
  ImportPlanningMaterialInput,
  ImportTextInput,
  IncrementalEmbeddingPlan,
  KnowledgeCopy,
  KnowledgeCopyView,
  KnowledgeCorpusKind,
  KnowledgeDatabase,
  KnowledgeEmbedder,
  KnowledgeEmbeddingRegistry,
  KnowledgeEmbeddingSpace,
  KnowledgeHitMetadata,
  KnowledgeImportGuard,
  KnowledgeImportResult,
  KnowledgeLane,
  KnowledgeMaterialRole,
  KnowledgeRebuildResult,
  KnowledgeReranker,
  KnowledgeSearchFilters,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeSourceType,
  KnowledgeStatement,
  KnowledgeStats,
  KnownEmbeddingSpace,
  PlanningImportConflict,
  PlanningReplacement,
  ProcessPendingOptions,
  ProcessPendingResult,
  RebuildProgress,
  ReferenceImportInput,
  ReplaceChunksResult,
  SaveCopyResult,
  StaleDocumentOptions,
  UnindexedChunks,
  VectorCacheStats,
} from './types'
import {
  KB_META_KEYS,
  bumpIndexVersion,
  ensureKnowledgeSchema,
  getAllMeta,
  getMeta,
  getMetaInt,
  setMeta,
  withTransaction,
} from './schema'
import {
  embedderIdentity,
  isEmbedderConfigured,
  normalizeIdentity,
  usableVectors,
  validateVectorsForChunks,
} from './embedder'
import {
  encodeVector,
  normalizeQuery,
  readVectorInto,
  scanTopK,
  scoreFromCosine,
} from './vector'
import { codePointLength, distinctWordRows, queryTerms, rankWordRows } from './word-search'
import { RERANK_CANDIDATE_COUNT, applyReranker, rerankRecallCount } from './rerank'

export const KNOWLEDGE_COPY_MARKER = 'knowledge-copy:'
export const KB_SCHEMA_VERSION = 1
const EMPTY_CHAPTERS: ReadonlyMap<string, number> = new Map()

// ---------------------------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------------------------

interface DocumentRow {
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
  file_path: string
  imported_at: string
  updated_at: string
  copy_present: number
  copy_content: string | null
  copy_indexed_hash: string | null
  copy_edited: number
  copy_index_dirty: number
  copy_indexed_revision: number | null
  copy_stale: number
  chunk_count: number
}

interface ChunkRow {
  id: string
  document_id?: string
  ordinal?: number
  text?: string
  char_count?: number
  token_estimate?: number
  embedding_model?: string | null
  dim?: number | null
  vector_state?: string
  created_at?: string
}

interface SpaceRow {
  generation: number
  model_fingerprint: string
  distance_metric: string
  vector_dimension: number
  status: EmbeddingSpaceStatus
  created_at: string
  model_name: string
}

interface JoinedChunkRow extends Record<string, unknown> {
  chunk_id: string
  document_id: string
  ordinal: number
  text: string
  file_name: string
  title: string
  corpus_kind: string
  material_role: string | null
  source_type: string
  source_ref: string | null
  chapter_number: number | null
  chapter_title: string | null
  revision: number
  total_chunks: number
}

interface VectorCache {
  generation: number
  fingerprint: string
  dim: number
  indexVersion: number
  ids: string[]
  indexById: Map<string, number>
  matrix: Float32Array
  invNorms: Float32Array
  count: number
  bytes: number
}

interface RebuildJobHandle {
  fingerprint: string
  controller: AbortController
  promise: Promise<KnowledgeRebuildResult>
}

class RebuildStoppedError extends Error {
  constructor() {
    super('KNOWLEDGE_REBUILD_STOPPED')
    this.name = 'RebuildStoppedError'
  }
}

const DOCUMENT_SELECT = `SELECT d.*, (SELECT COUNT(*) FROM kb_chunks c WHERE c.document_id = d.id) AS chunk_count FROM kb_documents d`
const HIT_SELECT = `SELECT c.id AS chunk_id, c.document_id AS document_id, c.ordinal AS ordinal, c.text AS text,
  d.file_name AS file_name, d.title AS title, d.corpus_kind AS corpus_kind, d.material_role AS material_role,
  d.source_type AS source_type, d.source_ref AS source_ref, d.chapter_number AS chapter_number,
  d.chapter_title AS chapter_title, d.revision AS revision,
  (SELECT COUNT(*) FROM kb_chunks c2 WHERE c2.document_id = d.id) AS total_chunks
  FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id`

// ---------------------------------------------------------------------------------------------
// Pure helpers (exported for tests / host-entry reuse)
// ---------------------------------------------------------------------------------------------

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function hashCanonicalChunkSet(chunks: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(chunks), 'utf8').digest('hex')
}

export function knowledgeCopyIndexed(copy: KnowledgeCopy): boolean {
  return !copy.indexDirty && sha256Hex(copy.content) === copy.indexedHash
}

/**
 * Upstream `parseChapterMetaFromFileName` matches only `第N章 标题 正文|要点|蓝图.md`.
 * A looser fallback (`第N章 标题.ext`, `第N章.ext`) fills document.chapter_number for timeline isolation when
 * the caller does not pass an explicit chapterNumber / linkedChapters map.
 */
export function parseChapterMetaFromFileName(fileName: string): { chapterNumber?: number; chapterTitle?: string } | undefined {
  const upstream = fileName.match(/^第(\d+)章\s+(.+?)\s+(正文|要点|蓝图)\.md$/)
  if (upstream) return { chapterNumber: Number.parseInt(upstream[1]!, 10), chapterTitle: upstream[2]! }
  const loose = fileName.match(/^第(\d+)章(?:[\s　_：:.-]+(.+?))?(?:\.[A-Za-z0-9]+)?$/)
  if (loose) {
    const title = loose[2]?.trim()
    return { chapterNumber: Number.parseInt(loose[1]!, 10), ...(title ? { chapterTitle: title } : {}) }
  }
  return undefined
}

function estimateTokens(text: string): number {
  let han = 0
  let other = 0
  for (const char of text) {
    if (/\p{Script=Han}/u.test(char)) han += 1
    else other += 1
  }
  return Math.max(1, Math.ceil(han + other / 4))
}

function normalizeCorpusKind(value: unknown): KnowledgeCorpusKind {
  return value === 'reference' || value === 'project-knowledge' ? value : 'unknown'
}

function normalizeMaterialRole(value: unknown): KnowledgeMaterialRole | undefined {
  return isKnowledgeMaterialRole(value) ? value : undefined
}

function normalizeSourceType(value: unknown): KnowledgeSourceType {
  return value === 'finalized' || value === 'planning' || value === 'reference' || value === 'split' || value === 'legacy'
    ? value
    : 'legacy'
}

function normalizeSpaceStatus(value: unknown): EmbeddingSpaceStatus {
  return value === 'active' || value === 'building' || value === 'inactive' ? value : 'inactive'
}

export function resolveTaxonomy(input: {
  sourceType?: KnowledgeSourceType
  materialRole?: KnowledgeMaterialRole
  corpusKind?: KnowledgeCorpusKind
}): { sourceType: KnowledgeSourceType; materialRole?: KnowledgeMaterialRole; corpusKind: KnowledgeCorpusKind } {
  const sourceType: KnowledgeSourceType = input.sourceType
    ?? (input.corpusKind === 'reference' ? 'reference'
      : input.materialRole === 'finalized-chapter' ? 'finalized'
        : input.materialRole === 'author-material' ? 'planning'
          : 'legacy')
  const materialRole: KnowledgeMaterialRole | undefined = input.materialRole
    ?? (sourceType === 'finalized' ? 'finalized-chapter' : sourceType === 'planning' ? 'author-material' : undefined)
  const corpusKind: KnowledgeCorpusKind = input.corpusKind
    ?? (sourceType === 'reference' || sourceType === 'split' ? 'reference'
      : sourceType === 'finalized' || sourceType === 'planning' ? 'project-knowledge' : 'unknown')
  return { sourceType, materialRole, corpusKind }
}

function numberedFileName(fileName: string, number: number): string {
  const { name, ext } = path.parse(fileName)
  return `${name} (${number})${ext}`
}

function isNumberedCopyOf(candidate: string, fileName: string): boolean {
  const number = /\((\d+)\)$/.exec(path.parse(candidate).name)?.[1]
  return number !== undefined && candidate === numberedFileName(fileName, Number(number))
}

function normalizeLinkedChapters(input: ReadonlyMap<string, number> | Record<string, number> | undefined): Map<string, number> {
  if (!input) return new Map()
  if (input instanceof Map) return new Map(input)
  const map = new Map<string, number>()
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'number' && Number.isFinite(value)) map.set(key, value)
  }
  return map
}

function mergeSearchFilters(
  filters: KnowledgeSearchFilters | undefined,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] | undefined,
): KnowledgeSearchFilters {
  const excluded = new Set<KnowledgeCorpusKind>([...(filters?.excludeCorpusKinds ?? []), ...(excludedCorpusKinds ?? [])])
  return { ...(filters ?? {}), ...(excluded.size ? { excludeCorpusKinds: [...excluded] } : {}) }
}

function hasSearchFilters(filters: KnowledgeSearchFilters): boolean {
  return Boolean(
    filters.beforeChapter !== undefined || filters.chapterNumber !== undefined
    || filters.lanes !== undefined || filters.roles !== undefined || filters.linkedChapters !== undefined
    || filters.sourceTypes !== undefined || filters.excludeSourceTypes !== undefined
    || filters.corpusKinds !== undefined || filters.excludeCorpusKinds !== undefined
    || filters.materialRoles !== undefined || filters.documentIds !== undefined || filters.excludeDocumentIds !== undefined,
  )
}

function documentPassesFilters(
  doc: DocumentInfo,
  filters: KnowledgeSearchFilters,
  effectiveLinked: ReadonlyMap<string, number>,
  explicitLinked: boolean,
): boolean {
  if (filters.corpusKinds !== undefined && !filters.corpusKinds.includes(doc.corpusKind)) return false
  if (filters.excludeCorpusKinds !== undefined && filters.excludeCorpusKinds.includes(doc.corpusKind)) return false
  if (filters.sourceTypes !== undefined && !filters.sourceTypes.includes(doc.sourceType)) return false
  if (filters.excludeSourceTypes !== undefined && filters.excludeSourceTypes.includes(doc.sourceType)) return false
  if (filters.materialRoles !== undefined) {
    const value = doc.materialRole ?? null
    if (!filters.materialRoles.some(role => (role ?? null) === value)) return false
  }
  if (filters.documentIds !== undefined && !filters.documentIds.includes(doc.id)) return false
  if (filters.excludeDocumentIds !== undefined && filters.excludeDocumentIds.includes(doc.id)) return false

  const evidence = { id: doc.id, corpusKind: doc.corpusKind, materialRole: doc.materialRole ?? null }
  const role = knowledgeDocumentRole(evidence, effectiveLinked)
  if (filters.roles !== undefined && !filters.roles.includes(role)) return false

  if (filters.beforeChapter !== undefined) {
    if (role === 'finalized-chapter') {
      const chapter = explicitLinked ? effectiveLinked.get(doc.id) : doc.chapterNumber
      if (chapter === undefined || !(chapter < filters.beforeChapter)) return false
    }
  }
  if (filters.lanes !== undefined && filters.lanes.length > 0) {
    const chapterNumber = filters.beforeChapter ?? filters.chapterNumber
    if (typeof chapterNumber !== 'number') throw new Error('KNOWLEDGE_TIMELINE_CHAPTER_REQUIRED')
    const lane = knowledgeLaneOf(evidence, effectiveLinked, chapterNumber)
    if (!lane || !filters.lanes.includes(lane as KnowledgeLane)) return false
  }
  return true
}

function requestMatchesActiveSpace(active: SpaceRow, queryVector: readonly number[], embeddingSpace: EmbeddingSpaceIdentity): boolean {
  if (!Array.isArray(queryVector) || queryVector.length === 0 || queryVector.length !== active.vector_dimension) return false
  if (!queryVector.every(value => typeof value === 'number' && Number.isFinite(value))) return false
  const fingerprint = embeddingSpace?.modelFingerprint?.trim()
  if (!fingerprint || fingerprint === 'legacy:unknown' || fingerprint.startsWith('legacy:dimension:')) return false
  const requested = normalizeIdentity(embeddingSpace)
  return active.model_fingerprint === requested.modelFingerprint && active.distance_metric === requested.distanceMetric
}

const REBUILD_STATUSES: readonly RebuildProgress['status'][] = ['idle', 'running', 'stopped', 'completed', 'failed']

// ---------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------

export interface SqliteKnowledgeStoreOptions {
  db: KnowledgeDatabase
  embedder?: KnowledgeEmbedder | null
  reranker?: KnowledgeReranker | null
  now?: () => string
  newId?: () => string
  /** Create the kb_* schema on construction (default true). */
  autoSchema?: boolean
}

export class SqliteKnowledgeStore {
  readonly db: KnowledgeDatabase
  private embedder: KnowledgeEmbedder | null
  private reranker: KnowledgeReranker | null
  private readonly now: () => string
  private readonly newId: () => string
  private readonly statements = new Map<string, KnowledgeStatement>()
  private vectorCache: VectorCache | null = null
  private stopRequested = false
  private rebuildJob: RebuildJobHandle | null = null
  private pendingController: AbortController | null = null
  private progressHook: ((progress: RebuildProgress) => void) | null = null
  private readonly progressListeners = new Set<(progress: RebuildProgress) => void>()

  constructor(options: SqliteKnowledgeStoreOptions) {
    this.db = options.db
    this.embedder = options.embedder ?? null
    this.reranker = options.reranker ?? null
    this.now = options.now ?? (() => new Date().toISOString())
    this.newId = options.newId ?? randomUUID
    if (options.autoSchema !== false) ensureKnowledgeSchema(this.db)
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle / hooks
  // -------------------------------------------------------------------------------------------

  ensureSchema(): void {
    ensureKnowledgeSchema(this.db)
  }

  /** Clears cached statements/vectors (does not close the caller-owned DB). */
  close(): void {
    this.statements.clear()
    this.vectorCache = null
  }

  setEmbedder(embedder: KnowledgeEmbedder | null | undefined): void {
    this.embedder = embedder ?? null
  }

  getEmbedder(): KnowledgeEmbedder | null {
    return this.embedder
  }

  setReranker(reranker: KnowledgeReranker | null | undefined): void {
    this.reranker = reranker ?? null
  }

  getReranker(): KnowledgeReranker | null {
    return this.reranker
  }

  clearVectorCache(): void {
    this.vectorCache = null
  }

  private invalidateVectorCache(): void {
    this.vectorCache = null
  }

  getVectorCacheStats(): VectorCacheStats {
    const cache = this.vectorCache
    return cache
      ? { cached: true, generation: cache.generation, fingerprint: cache.fingerprint, dim: cache.dim, rows: cache.count, bytes: cache.bytes, indexVersion: cache.indexVersion }
      : { cached: false, generation: null, fingerprint: null, dim: 0, rows: 0, bytes: 0, indexVersion: null }
  }

  onProgress(listener: (progress: RebuildProgress) => void): () => void {
    this.progressListeners.add(listener)
    return () => { this.progressListeners.delete(listener) }
  }

  private stmt(sql: string): KnowledgeStatement {
    let statement = this.statements.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement
  }

  // -------------------------------------------------------------------------------------------
  // Row helpers
  // -------------------------------------------------------------------------------------------

  private readSpaces(): SpaceRow[] {
    const rows = this.db.prepare('SELECT * FROM kb_embedding_spaces ORDER BY generation').all()
    return rows.map(row => ({
      generation: Number(row.generation),
      model_fingerprint: String(row.model_fingerprint),
      distance_metric: String(row.distance_metric),
      vector_dimension: Number(row.vector_dimension),
      status: normalizeSpaceStatus(row.status),
      created_at: String(row.created_at),
      model_name: String(row.model_name ?? ''),
    }))
  }

  private activeSpace(spaces: SpaceRow[] = this.readSpaces()): SpaceRow | undefined {
    let active: SpaceRow | undefined
    for (const space of spaces) if (space.status === 'active') active = space
    return active
  }

  private spacesForIdentity(spaces: readonly SpaceRow[], identity: KnownEmbeddingSpace, dimension?: number): SpaceRow[] {
    const matched = spaces.filter(space => (
      space.model_fingerprint === identity.modelFingerprint
      && space.distance_metric === identity.distanceMetric
      && (dimension === undefined || space.vector_dimension === dimension)
    ))
    const ordered: SpaceRow[] = []
    for (const status of ['active', 'building', 'inactive'] as const) {
      ordered.push(...matched.filter(space => space.status === status).sort((left, right) => right.generation - left.generation))
    }
    return ordered
  }

  private spaceForIdentity(spaces: readonly SpaceRow[], identity: KnownEmbeddingSpace, dimension?: number): SpaceRow | undefined {
    return this.spacesForIdentity(spaces, identity, dimension)[0]
  }

  private indexedSpaceForIdentity(spaces: readonly SpaceRow[], identity: KnownEmbeddingSpace): SpaceRow | undefined {
    const space = this.spaceForIdentity(spaces, identity)
    return space?.status === 'inactive' ? undefined : space
  }

  private copyStatusOf(row: Pick<DocumentRow, 'copy_present' | 'copy_content' | 'copy_indexed_hash' | 'copy_index_dirty' | 'copy_indexed_revision' | 'revision'>): CopyIndexStatus {
    if (!Number(row.copy_present) || row.copy_content === null || row.copy_content === undefined) return 'unavailable'
    if (Number(row.copy_index_dirty)) return 'stale'
    if (row.copy_indexed_hash !== sha256Hex(String(row.copy_content))) return 'stale'
    if (row.copy_indexed_revision !== null && row.copy_indexed_revision !== undefined && Number(row.copy_indexed_revision) !== Number(row.revision)) return 'stale'
    return 'current'
  }

  private copyOfRow(row: DocumentRow): KnowledgeCopy | null {
    if (!Number(row.copy_present) || row.copy_content === null || row.copy_content === undefined) return null
    return {
      content: String(row.copy_content),
      indexedHash: String(row.copy_indexed_hash ?? ''),
      edited: Boolean(row.copy_edited),
      indexDirty: Boolean(row.copy_index_dirty),
    }
  }

  private copyViewOfRow(row: DocumentRow): KnowledgeCopyView {
    const copy = this.copyOfRow(row)
    if (!copy) return { available: false, indexStatus: 'unavailable' }
    return {
      available: true,
      content: copy.content,
      contentHash: sha256Hex(copy.content),
      edited: copy.edited,
      indexStatus: this.copyStatusOf(row),
    }
  }

  private documentFromRow(row: DocumentRow): DocumentInfo {
    const materialRole = normalizeMaterialRole(row.material_role)
    const copyIndexStatus = this.copyStatusOf(row)
    const chapterNumber = row.chapter_number === null || row.chapter_number === undefined ? undefined : Number(row.chapter_number)
    const chapterTitle = row.chapter_title === null || row.chapter_title === undefined || row.chapter_title === '' ? undefined : String(row.chapter_title)
    const sourceRef = row.source_ref === null || row.source_ref === undefined || row.source_ref === '' ? undefined : String(row.source_ref)
    const contentHash = row.content_hash === null || row.content_hash === undefined ? undefined : String(row.content_hash)
    return {
      id: String(row.id),
      fileName: String(row.file_name),
      title: String(row.title ?? row.file_name),
      importedAt: String(row.imported_at),
      updatedAt: String(row.updated_at),
      chunkCount: Number(row.chunk_count ?? 0),
      filePath: String(row.file_path ?? ''),
      corpusKind: normalizeCorpusKind(row.corpus_kind),
      ...(materialRole ? { materialRole } : {}),
      sourceType: normalizeSourceType(row.source_type),
      ...(sourceRef !== undefined ? { sourceRef } : {}),
      ...(chapterNumber !== undefined ? { chapterNumber } : {}),
      ...(chapterTitle !== undefined ? { chapterTitle } : {}),
      revision: Number(row.revision ?? 1),
      ...(contentHash !== undefined ? { contentHash } : {}),
      hasCopy: Boolean(Number(row.copy_present)),
      ...(Number(row.copy_present) ? { copyEdited: Boolean(Number(row.copy_edited)) } : {}),
      copyIndexStatus,
      stale: copyIndexStatus === 'stale',
    }
  }

  private getDocumentRow(docId: string): DocumentRow | undefined {
    return this.db.prepare(`${DOCUMENT_SELECT} WHERE d.id = ?`).get(docId) as unknown as DocumentRow | undefined
  }

  private listDocumentRows(): DocumentRow[] {
    return this.db.prepare(`${DOCUMENT_SELECT}`).all() as unknown as DocumentRow[]
  }

  private deriveLinkedChapters(docs: readonly DocumentInfo[]): Map<string, number> {
    const map = new Map<string, number>()
    for (const doc of docs) if (typeof doc.chapterNumber === 'number') map.set(doc.id, doc.chapterNumber)
    return map
  }

  private hitFromRow(row: JoinedChunkRow, extra: {
    score: number
    similarity?: number
    matchedBy?: 'meaning' | 'words' | 'both'
    ranking?: 'vector' | 'fts' | 'fused'
  }): KnowledgeSearchHit {
    const materialRole = normalizeMaterialRole(row.material_role)
    const corpusKind = normalizeCorpusKind(row.corpus_kind)
    const sourceType = normalizeSourceType(row.source_type)
    const chapterNumber = row.chapter_number === null || row.chapter_number === undefined ? undefined : Number(row.chapter_number)
    const chapterTitle = row.chapter_title === null || row.chapter_title === undefined || row.chapter_title === '' ? undefined : String(row.chapter_title)
    const sourceRef = row.source_ref === null || row.source_ref === undefined || row.source_ref === '' ? undefined : String(row.source_ref)
    const role = knowledgeDocumentRole({ id: String(row.document_id), corpusKind, materialRole: materialRole ?? null }, EMPTY_CHAPTERS)
    const metadata: KnowledgeHitMetadata = {
      title: String(row.title),
      fileName: String(row.file_name),
      corpusKind,
      ...(materialRole ? { materialRole } : {}),
      sourceType,
      ...(sourceRef !== undefined ? { sourceRef } : {}),
      ...(chapterNumber !== undefined ? { chapterNumber } : {}),
      ...(chapterTitle !== undefined ? { chapterTitle } : {}),
      revision: Number(row.revision ?? 1),
    }
    return {
      text: String(row.text),
      score: extra.score,
      fileName: String(row.file_name),
      docId: String(row.document_id),
      corpusKind,
      ...(materialRole ? { materialRole } : {}),
      documentId: String(row.document_id),
      chunkId: String(row.chunk_id),
      chunkIndex: Number(row.ordinal),
      ordinal: Number(row.ordinal),
      totalChunks: Number(row.total_chunks),
      quote: String(row.text),
      metadata,
      title: String(row.title),
      sourceType,
      ...(sourceRef !== undefined ? { sourceRef } : {}),
      ...(chapterNumber !== undefined ? { chapterNumber } : {}),
      ...(chapterTitle !== undefined ? { chapterTitle } : {}),
      revision: Number(row.revision ?? 1),
      role,
      ...(extra.similarity !== undefined ? { similarity: extra.similarity } : {}),
      ...(extra.matchedBy ? { matchedBy: extra.matchedBy } : {}),
      ...(extra.ranking ? { ranking: extra.ranking } : {}),
    }
  }

  // -------------------------------------------------------------------------------------------
  // Stats / embedding space registry
  // -------------------------------------------------------------------------------------------

  private countChunks(): number {
    const row = this.stmt('SELECT COUNT(*) AS n FROM kb_chunks').get() as { n?: unknown } | undefined
    return Number(row?.n ?? 0)
  }

  private countVectorisedForSpace(space: SpaceRow): number {
    if (space.status === 'active') {
      const row = this.stmt(`SELECT COUNT(*) AS n FROM kb_chunks
        WHERE vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
        .get(space.vector_dimension, space.model_fingerprint, space.vector_dimension * 4) as { n?: unknown } | undefined
      return Number(row?.n ?? 0)
    }
    const row = this.stmt(`SELECT COUNT(*) AS n FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id
      WHERE v.generation = ? AND v.dim = ? AND length(v.embedding) = ?`)
      .get(space.generation, space.vector_dimension, space.vector_dimension * 4) as { n?: unknown } | undefined
    return Number(row?.n ?? 0)
  }

  private missingCountForSpace(space: SpaceRow): number {
    return Math.max(0, this.countChunks() - this.countVectorisedForSpace(space))
  }

  private spaceToPublic(space: SpaceRow): KnowledgeEmbeddingSpace {
    return {
      generation: space.generation,
      tableName: `kb_space_${space.generation}`,
      modelFingerprint: space.model_fingerprint,
      vectorDimension: space.vector_dimension,
      distanceMetric: space.distance_metric,
      status: space.status,
      createdAt: space.created_at,
    }
  }

  getEmbeddingSpaces(): KnowledgeEmbeddingRegistry {
    const spaces = this.readSpaces()
    const active = this.activeSpace(spaces)
    return {
      version: 1,
      activeGeneration: active?.generation ?? null,
      spaces: spaces.map(space => this.spaceToPublic(space)),
    }
  }

  private refreshActiveMeta(space?: SpaceRow | null): void {
    const active = space === undefined ? this.activeSpace() : space
    setMeta(this.db, KB_META_KEYS.activeGeneration, active ? active.generation : '')
    setMeta(this.db, KB_META_KEYS.embeddingFingerprint, active ? active.model_fingerprint : '')
    setMeta(this.db, KB_META_KEYS.embeddingDim, active ? active.vector_dimension : 0)
    setMeta(this.db, KB_META_KEYS.embeddingDistanceMetric, active ? active.distance_metric : 'l2')
    setMeta(this.db, KB_META_KEYS.embeddingModel, active ? (active.model_name || active.model_fingerprint) : '')
  }

  async getKnowledgeStats(): Promise<KnowledgeStats> {
    const spaces = this.readSpaces()
    const active = this.activeSpace(spaces)
    const documentRow = this.stmt('SELECT COUNT(*) AS n FROM kb_documents').get() as { n?: unknown } | undefined
    const totalChunks = this.countChunks()
    const embeddedChunks = active ? this.countVectorisedForSpace(active) : 0
    return {
      documentCount: Number(documentRow?.n ?? 0),
      totalChunks,
      vectorDimension: active?.vector_dimension ?? 0,
      embeddedChunks,
      vectorlessCount: Math.max(0, totalChunks - embeddedChunks),
      activeGeneration: active?.generation ?? null,
      activeModelFingerprint: active?.model_fingerprint ?? null,
      indexVersion: getMetaInt(this.db, KB_META_KEYS.indexVersion, 0),
    }
  }

  getVectorlessCount(embedder?: KnowledgeEmbedder | null): UnindexedChunks {
    const target = embedder === undefined ? this.embedder : embedder
    const total = this.countChunks()
    if (target) {
      const identity = embedderIdentity(target)
      const spaces = this.readSpaces()
      const space = this.indexedSpaceForIdentity(spaces, identity)
      if (!space) return { count: total }
      const vectorised = this.countVectorisedForSpace(space)
      return {
        count: Math.max(0, total - vectorised),
        ...(space.status === 'building' && vectorised > 0 ? { resumable: true as const } : {}),
      }
    }
    const active = this.activeSpace()
    if (!active) return { count: total }
    return { count: Math.max(0, total - this.countVectorisedForSpace(active)) }
  }

  planIncrementalEmbedding(embedder?: KnowledgeEmbedder | null): IncrementalEmbeddingPlan {
    const target = embedder === undefined ? this.embedder : embedder
    if (!target) throw new Error('EMBEDDING_MODEL_NOT_CONFIGURED')
    const identity = embedderIdentity(target)
    const spaces = this.readSpaces()
    const space = this.spaceForIdentity(spaces, identity)
    const active = this.activeSpace(spaces)
    if (active) {
      return active.generation === space?.generation
        ? { mode: 'embed', vectorDimension: active.vector_dimension }
        : { mode: 'text-only' }
    }
    if (this.countChunks() > 0) return { mode: 'text-only' }
    if (spaces.length === 0) return { mode: 'embed' }
    return space
      ? { mode: 'embed', vectorDimension: space.vector_dimension }
      : { mode: 'text-only' }
  }

  getEmbeddingProbe(embedder?: KnowledgeEmbedder | null): EmbeddingProbe | undefined {
    const target = embedder === undefined ? this.embedder : embedder
    if (!target) throw new Error('EMBEDDING_MODEL_NOT_CONFIGURED')
    const identity = embedderIdentity(target)
    const probe = this.computeProbe(identity)
    if (!probe) return undefined
    return { chunk: probe.chunk, total: probe.total, missing: probe.missing }
  }

  private computeProbe(identity: KnownEmbeddingSpace): (EmbeddingProbe & { space?: SpaceRow }) | undefined {
    const total = this.countChunks()
    if (total === 0) return undefined
    const spaces = this.readSpaces()
    const space = this.indexedSpaceForIdentity(spaces, identity)
    const vectorised = space ? this.countVectorisedForSpace(space) : 0
    const missing = Math.max(0, total - vectorised)
    let chunk: { id: string; text: string } | undefined
    if (space) {
      const row = space.status === 'active'
        ? this.db.prepare(`SELECT id, text FROM kb_chunks
            WHERE NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)
            ORDER BY rowid LIMIT 1`).get(space.vector_dimension, space.model_fingerprint, space.vector_dimension * 4) as { id: string; text: string } | undefined
        : this.db.prepare(`SELECT c.id AS id, c.text AS text FROM kb_chunks c
            WHERE NOT EXISTS (SELECT 1 FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = c.id AND v.dim = ? AND length(v.embedding) = ?)
            ORDER BY c.rowid LIMIT 1`).get(space.generation, space.vector_dimension, space.vector_dimension * 4) as { id: string; text: string } | undefined
      if (row) chunk = { id: String(row.id), text: String(row.text) }
    }
    if (!chunk) {
      const row = this.db.prepare('SELECT id, text FROM kb_chunks ORDER BY rowid LIMIT 1').get() as { id: string; text: string } | undefined
      if (row) chunk = { id: String(row.id), text: String(row.text) }
    }
    return chunk ? { chunk, total, missing, space } : undefined
  }

  // -------------------------------------------------------------------------------------------
  // Documents / chunks CRUD
  // -------------------------------------------------------------------------------------------

  private async embedForImport(
    chunks: readonly string[],
    embedder: KnowledgeEmbedder | null,
    guard: KnowledgeImportGuard,
  ): Promise<EmbeddingVectors | undefined> {
    if (!embedder || !isEmbedderConfigured(embedder)) return undefined
    const identity = embedderIdentity(embedder)
    const plan = this.planIncrementalEmbedding(embedder)
    if (plan.mode === 'text-only') return undefined
    try {
      guard.assertActive?.()
      const vectors = await embedder.embed([...chunks], guard.signal ? { signal: guard.signal } : undefined)
      guard.assertActive?.()
      const valid = usableVectors(chunks, vectors, plan.vectorDimension ?? embedder.dimension)
      return { vectors: valid, embeddingSpace: identity }
    } catch (error) {
      if (guard.signal?.aborted) throw guard.signal.reason ?? new Error('KNOWLEDGE_IMPORT_ABORTED')
      guard.assertActive?.()
      console.warn('[pagekin-host-knowledge] embedding failed; storing text only:', error instanceof Error ? error.message : error)
      return undefined
    }
  }

  async addChunks(docId: string, fileName: string, chunks: string[], options: AddChunksOptions = {}): Promise<AddChunksResult> {
    if (!Array.isArray(chunks) || chunks.length === 0 || !chunks.every(chunk => typeof chunk === 'string')) {
      return { success: false, chunkCount: 0, error: 'KNOWLEDGE_BASE_CHUNKS_INVALID' }
    }
    const validation = validateVectorsForChunks(chunks, options.embedding?.vectors)
    if (validation.error) return { success: false, chunkCount: 0, error: validation.error }
    try {
      const result = withTransaction(this.db, () => this.addChunksInTransaction(docId, fileName, chunks, options, validation.vectors, validation.dimension))
      if (result.success) this.invalidateVectorCache()
      return result
    } catch (error) {
      console.error('[pagekin-host-knowledge] addChunks failed:', error)
      return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
    }
  }

  private addChunksInTransaction(
    docId: string,
    fileName: string,
    chunks: string[],
    options: AddChunksOptions,
    vectors: number[][] | undefined,
    dimension: number | undefined,
  ): AddChunksResult {
    const identity = options.embedding ? normalizeIdentity(options.embedding.embeddingSpace) : undefined
    const now = this.now()
    const spaces = this.readSpaces()

    if (this.getDocumentRow(docId)) return { success: false, chunkCount: 0, error: 'KNOWLEDGE_DOCUMENT_EXISTS' }

    let targetSpace: SpaceRow | undefined
    let createSpace = false
    if (identity && vectors && dimension !== undefined) {
      targetSpace = this.spaceForIdentity(spaces, identity, dimension)
      if (!targetSpace && (spaces.length > 0 || this.countChunks() > 0)) {
        console.warn('[pagekin-host-knowledge] embedding space incompatible with existing index; explicit rebuild required', {
          incoming: { ...identity, vectorDimension: dimension },
          active: this.activeSpace(spaces)?.model_fingerprint ?? 'fts-only',
        })
        return { success: false, chunkCount: 0, error: 'EMBEDDING_SPACE_REINDEX_REQUIRED' }
      }
      if (!targetSpace) createSpace = true
    }
    if (createSpace && identity && dimension !== undefined) {
      const generation = Math.max(0, ...spaces.map(space => space.generation)) + 1
      const modelName = this.embedder?.modelName || identity.modelFingerprint
      this.db.prepare('INSERT INTO kb_embedding_spaces (generation, model_fingerprint, distance_metric, vector_dimension, status, created_at, model_name) VALUES (?,?,?,?,?,?,?)')
        .run(generation, identity.modelFingerprint, identity.distanceMetric, dimension, 'building', now, modelName)
      targetSpace = {
        generation,
        model_fingerprint: identity.modelFingerprint,
        distance_metric: identity.distanceMetric,
        vector_dimension: dimension,
        status: 'building',
        created_at: now,
        model_name: modelName,
      }
    }

    const taxonomy = resolveTaxonomy({ sourceType: options.sourceType, materialRole: options.materialRole, corpusKind: options.corpusKind })
    const parsed = parseChapterMetaFromFileName(fileName)
    const chapterNumber = options.chapterNumber ?? parsed?.chapterNumber
    const chapterTitle = options.chapterTitle ?? parsed?.chapterTitle
    const revision = options.revision ?? 1
    const copy = options.copy
    const copyContent = copy ? copy.content : null
    const copyIndexedHash = copy ? (copy.indexDirty ? copy.indexedHash : sha256Hex(copy.content)) : null
    const copyIndexDirty = copy ? (copy.indexDirty ? 1 : 0) : 0
    const copyRevision = copy && !copy.indexDirty && copyIndexedHash === sha256Hex(copy.content) ? revision : null
    const copyStale = copy ? (copy.indexDirty || copyIndexedHash !== sha256Hex(copy.content) || copyRevision !== revision ? 1 : 0) : 0
    const filePath = copy ? `${KNOWLEDGE_COPY_MARKER}${docId}` : (options.filePath ?? '')
    const contentHash = options.contentHash ?? (copy ? sha256Hex(copy.content) : null)

    this.db.prepare(`INSERT INTO kb_documents (
        id, file_name, title, source_type, source_ref, corpus_kind, material_role, chapter_number, chapter_title,
        revision, content_hash, file_path, imported_at, updated_at,
        copy_present, copy_content, copy_indexed_hash, copy_edited, copy_index_dirty, copy_indexed_revision, copy_stale
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      docId, fileName, options.title ?? fileName, taxonomy.sourceType, options.sourceRef ?? null, taxonomy.corpusKind,
      taxonomy.materialRole ?? null, chapterNumber ?? null, chapterTitle ?? null, revision, contentHash, filePath,
      now, now, copy ? 1 : 0, copyContent, copyIndexedHash, copy ? (copy.edited ? 1 : 0) : 0, copyIndexDirty, copyRevision, copyStale,
    )

    const chunkIds: string[] = []
    const insertChunk = this.db.prepare(`INSERT INTO kb_chunks (
        id, document_id, file_name, corpus_kind, ordinal, text, char_count, token_estimate, embedding, embedding_model, dim, vector_state, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const insertSpaceVector = this.db.prepare('INSERT OR REPLACE INTO kb_space_vectors (generation, chunk_id, embedding, dim) VALUES (?,?,?,?)')
    for (let index = 0; index < chunks.length; index += 1) {
      const text = chunks[index]!
      const chunkId = this.newId()
      chunkIds.push(chunkId)
      const charCount = codePointLength(text)
      let blob: Uint8Array | null = null
      let embeddingModel: string | null = null
      let dim: number | null = null
      let vectorState = 'pending'
      if (targetSpace && vectors && dimension !== undefined) {
        if (targetSpace.status === 'active') {
          blob = encodeVector(vectors[index]!)
          embeddingModel = targetSpace.model_fingerprint
          dim = targetSpace.vector_dimension
          vectorState = 'embedded'
        } else {
          insertSpaceVector.run(targetSpace.generation, chunkId, encodeVector(vectors[index]!), targetSpace.vector_dimension)
        }
      }
      insertChunk.run(chunkId, docId, fileName, taxonomy.corpusKind, index, text, charCount, estimateTokens(text), blob, embeddingModel, dim, vectorState, now)
    }

    if (targetSpace && targetSpace.status !== 'active') {
      this.finalizeEmbeddingWrite(targetSpace)
    }

    let removed: string[] | undefined
    if (options.supersedes) {
      removed = []
      try {
        const documents = this.listDocumentRows().map(row => this.documentFromRow(row))
        const oldIds = new Set(documents.filter(doc => doc.id !== docId && options.supersedes!(doc)).map(doc => doc.id))
        // Recover orphan chunk groups from crashed imports with the same source (upstream pruneSupersededDocuments).
        const knownIds = new Set(documents.map(doc => doc.id))
        const sameSource = this.db.prepare('SELECT DISTINCT document_id AS id FROM kb_chunks WHERE file_name = ? AND corpus_kind = ?')
          .all(fileName, taxonomy.corpusKind) as Array<{ id: string }>
        for (const row of sameSource) {
          const id = String(row.id)
          if (knownIds.has(id)) continue
          const info = this.db.prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN file_name = ? AND corpus_kind = ? AND created_at <= ? THEN 0 ELSE 1 END) AS foreign_rows FROM kb_chunks WHERE document_id = ?')
            .get(fileName, taxonomy.corpusKind, now, id) as { total?: number; foreign_rows?: number } | undefined
          if (Number(info?.total ?? 0) > 0 && Number(info?.foreign_rows ?? 1) === 0) oldIds.add(id)
        }
        for (const id of oldIds) {
          try {
            if (this.removeDocumentInternal(id)) removed.push(id)
          } catch (error) {
            console.warn('[pagekin-host-knowledge] superseded document cleanup failed:', id, error)
          }
        }
      } catch (error) {
        console.warn('[pagekin-host-knowledge] superseded document scan failed:', error)
      }
    }
    bumpIndexVersion(this.db)
    return { success: true, chunkCount: chunks.length, ...(removed ? { removed } : {}) }
  }

  private finalizeEmbeddingWrite(space: SpaceRow): void {
    const current = this.readSpaces().find(item => item.generation === space.generation)
    if (!current || current.status === 'active') return
    const total = this.countChunks()
    if (total === 0) return
    const vectorised = this.countVectorisedForSpace(current)
    if (vectorised !== total) return
    const rawRows = Number((this.db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors WHERE generation = ?').get(current.generation) as { n?: unknown } | undefined)?.n ?? 0)
    if (rawRows !== total) return
    this.activateSpace(current)
  }

  private discardBuildingSpaces(predicate: (space: SpaceRow) => boolean): void {
    for (const space of this.readSpaces()) {
      if (space.status !== 'building' || !predicate(space)) continue
      this.db.prepare('DELETE FROM kb_space_vectors WHERE generation = ?').run(space.generation)
      this.db.prepare('DELETE FROM kb_embedding_spaces WHERE generation = ?').run(space.generation)
    }
  }

  private activateSpace(target: SpaceRow): void {
    const spaces = this.readSpaces()
    const previousActive = spaces.find(space => space.status === 'active' && space.generation !== target.generation)
    if (previousActive) {
      this.db.prepare('DELETE FROM kb_space_vectors WHERE generation = ?').run(previousActive.generation)
      this.db.prepare(`INSERT OR REPLACE INTO kb_space_vectors (generation, chunk_id, embedding, dim)
        SELECT ?, id, embedding, dim FROM kb_chunks
        WHERE vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
        .run(previousActive.generation, previousActive.vector_dimension, previousActive.model_fingerprint, previousActive.vector_dimension * 4)
    }
    this.db.prepare(`UPDATE kb_chunks SET embedding = NULL, embedding_model = NULL, dim = NULL, vector_state = 'pending'`).run()
    this.db.prepare(`UPDATE kb_chunks SET
        embedding = (SELECT v.embedding FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = kb_chunks.id AND v.dim = ? AND length(v.embedding) = ?),
        embedding_model = ?,
        dim = ?,
        vector_state = 'embedded'
      WHERE EXISTS (SELECT 1 FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = kb_chunks.id AND v.dim = ? AND length(v.embedding) = ?)`)
      .run(
        target.generation, target.vector_dimension, target.vector_dimension * 4,
        target.model_fingerprint, target.vector_dimension,
        target.generation, target.vector_dimension, target.vector_dimension * 4,
      )
    this.db.prepare('DELETE FROM kb_space_vectors WHERE generation = ?').run(target.generation)
    const updateStatus = this.db.prepare('UPDATE kb_embedding_spaces SET status = ? WHERE generation = ?')
    for (const space of spaces) {
      if (space.generation === target.generation) updateStatus.run('active', space.generation)
      else if (space.status === 'active') updateStatus.run('inactive', space.generation)
    }
    this.discardBuildingSpaces(space => space.generation !== target.generation)
    const active = this.readSpaces().find(space => space.generation === target.generation) ?? { ...target, status: 'active' as const }
    this.refreshActiveMeta(active)
    bumpIndexVersion(this.db)
    this.invalidateVectorCache()
  }

  /** Completes activation / cleanup for a space once every canonical chunk has a vector in it. */
  private completeSpace(space: SpaceRow): boolean {
    return withTransaction(this.db, () => {
      const current = this.readSpaces().find(item => item.generation === space.generation)
      if (!current) throw new Error('EMBEDDING_SPACE_CHANGED')
      const total = this.countChunks()
      if (total === 0) return false
      if (current.status === 'active') {
        if (this.countVectorisedForSpace(current) !== total) return false
        this.discardBuildingSpaces(item => item.model_fingerprint === current.model_fingerprint)
        this.refreshActiveMeta(current)
        bumpIndexVersion(this.db)
        this.invalidateVectorCache()
        return true
      }
      if (current.vector_dimension <= 0) return false
      if (this.countVectorisedForSpace(current) !== total) return false
      const rawRows = Number((this.db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors WHERE generation = ?').get(current.generation) as { n?: unknown } | undefined)?.n ?? 0)
      if (rawRows !== total) return false
      this.activateSpace(current)
      return true
    })
  }

  // -------------------------------------------------------------------------------------------
  // Import APIs
  // -------------------------------------------------------------------------------------------

  private resolveChunkOptions(input: { chunkSize?: number; chunkOverlap?: number; embedder?: KnowledgeEmbedder | null }): { chunkSize: number; chunkOverlap: number } {
    const embedder = input.embedder === undefined ? this.embedder : input.embedder
    const options = normalizeEmbeddingOptions({
      chunkSize: input.chunkSize ?? embedder?.chunkSize,
      chunkOverlap: input.chunkOverlap ?? embedder?.chunkOverlap,
    })
    return { chunkSize: options.chunkSize, chunkOverlap: options.chunkOverlap }
  }

  async importText(input: ImportTextInput): Promise<KnowledgeImportResult> {
    try {
      if (typeof input.text !== 'string' || !input.text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
      const embedder = input.embedder === undefined ? this.embedder : input.embedder
      const { chunkSize, chunkOverlap } = this.resolveChunkOptions({ chunkSize: input.chunkSize, chunkOverlap: input.chunkOverlap, embedder })
      const chunks = chunkText(input.text, chunkSize, chunkOverlap)
      const embedding = input.embed === false ? undefined : await this.embedForImport(chunks, embedder, input)
      const taxonomy = resolveTaxonomy({ sourceType: input.sourceType, materialRole: input.materialRole, corpusKind: input.corpusKind })
      const docId = input.docId ?? this.newId()
      const writeCopy = input.writeCopy ?? (taxonomy.sourceType !== 'split')
      const contentHash = sha256Hex(input.text)
      const copy: KnowledgeCopy | undefined = writeCopy
        ? { content: input.text, indexedHash: contentHash, edited: false, indexDirty: false }
        : undefined
      const parsed = parseChapterMetaFromFileName(input.fileName)
      const result = await this.addChunks(docId, input.fileName, chunks, {
        embedding,
        filePath: copy ? `${KNOWLEDGE_COPY_MARKER}${docId}` : (input.sourceRef ?? ''),
        title: input.title ?? input.fileName,
        chapterNumber: input.chapterNumber ?? parsed?.chapterNumber,
        chapterTitle: input.chapterTitle ?? parsed?.chapterTitle,
        corpusKind: taxonomy.corpusKind,
        materialRole: taxonomy.materialRole,
        sourceType: taxonomy.sourceType,
        sourceRef: input.sourceRef,
        revision: input.revision ?? 1,
        contentHash,
        copy,
        supersedes: input.supersedes,
      })
      if (!result.success) return { success: false, error: result.error }
      return { success: true, docId, chunkCount: result.chunkCount, ...(result.removed ? { replaced: result.removed } : {}) }
    } catch (error) {
      return { success: false, error: knowledgeFailureCode(error) }
    }
  }

  async importReferenceText(input: ReferenceImportInput): Promise<KnowledgeImportResult> {
    try {
      const stableKey = (input.stableKey ?? '').trim()
      if (!stableKey || stableKey.length > 512 || !/^[\w:.-]+$/u.test(stableKey)) {
        return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_KEY_INVALID' }
      }
      if (typeof input.text !== 'string' || !input.text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
      const docId = sha256Hex(`reference-import:${stableKey}`)
      const embedder = input.embedder === undefined ? this.embedder : input.embedder
      const { chunkSize, chunkOverlap } = this.resolveChunkOptions({ chunkSize: input.chunkSize, chunkOverlap: input.chunkOverlap, embedder })
      const chunks = chunkText(input.text, chunkSize, chunkOverlap)
      const contentHash = sha256Hex(input.text)
      const chunkSetHash = hashCanonicalChunkSet(chunks)

      const existing = this.getDocumentRow(docId)
      if (existing) {
        const existingContentHash = existing.content_hash ?? (existing.copy_content !== null ? sha256Hex(String(existing.copy_content)) : null)
        if (existingContentHash !== contentHash) {
          return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT' }
        }
        const integrity = await this.getDocumentIntegrity(docId)
        if (integrity?.complete && integrity.corpusKind === 'reference' && integrity.chunkCount === chunks.length && integrity.chunkSetHash === chunkSetHash) {
          return { success: true, docId, chunkCount: chunks.length, idempotent: true }
        }
        if (!(await this.removeDocument(docId))) return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_CLEANUP_FAILED' }
      }

      const embedding = input.embed === false ? undefined : await this.embedForImport(chunks, embedder, input)
      const parsed = parseChapterMetaFromFileName(input.fileName)
      const result = await this.addChunks(docId, input.fileName, chunks, {
        embedding,
        title: input.fileName,
        chapterNumber: input.chapterNumber ?? parsed?.chapterNumber,
        chapterTitle: input.chapterTitle ?? parsed?.chapterTitle,
        corpusKind: 'reference',
        sourceType: 'split',
        sourceRef: stableKey,
        contentHash,
      })
      if (!result.success) return { success: false, error: result.error }
      const committed = await this.getDocumentIntegrity(docId)
      if (!committed?.complete || committed.corpusKind !== 'reference' || committed.chunkCount !== chunks.length || committed.chunkSetHash !== chunkSetHash) {
        await this.removeDocument(docId)
        return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_VERIFY_FAILED' }
      }
      return { success: true, docId, chunkCount: chunks.length, idempotent: false }
    } catch (error) {
      return { success: false, error: knowledgeFailureCode(error) }
    }
  }

  private planningShelf(linkedChapters: ReadonlyMap<string, number> | Record<string, number> | undefined) {
    const chapters = normalizeLinkedChapters(linkedChapters)
    const rows = this.listDocumentRows()
    const documents = rows.map(row => ({ row, document: this.documentFromRow(row) }))
      .filter(({ document }) => knowledgeDocumentRole(document, chapters) === 'author-material')
    const copies = documents.map(({ row, document }) => {
      const copy = this.copyOfRow(row)
      return {
        document,
        copy,
        readable: true,
        contentHash: copy ? sha256Hex(copy.content) : null,
      }
    })
    const stored = (fileName: string, text: string) => copies.find(({ document, copy }) => (
      (document.fileName === fileName || isNumberedCopyOf(document.fileName, fileName)) && copy?.content === text
    ))
    return { documents, copies, stored }
  }

  planningImportConflicts(
    materials: ReadonlyArray<{ fileName: string; text: string }>,
    linkedChapters?: ReadonlyMap<string, number> | Record<string, number>,
  ): PlanningImportConflict[] {
    const shelf = this.planningShelf(linkedChapters)
    return [...new Set(materials.map(material => material.fileName))].flatMap(fileName => {
      const incoming = materials.filter(material => material.fileName === fileName)
      const indexWhere = (matches: (stored: ReturnType<typeof shelf.stored>) => boolean) =>
        materials.findIndex(material => material.fileName === fileName && matches(shelf.stored(fileName, material.text)))
      const added = indexWhere(stored => !stored)
      const materialIndex = added < 0 ? indexWhere(stored => stored?.document.fileName === fileName) : added
      const documents = shelf.copies.filter(({ document }) => document.fileName === fileName)
        .filter(({ copy }) => !incoming.some(material => material.text === copy?.content))
        .map(({ document, copy, contentHash }) => ({
          id: document.id,
          contentHash,
          importedAt: document.importedAt,
          edited: copy?.edited === true,
        }))
      return materialIndex < 0 || documents.length === 0 ? [] : [{ materialIndex, fileName, documents }]
    })
  }

  async importPlanningMaterial(input: ImportPlanningMaterialInput): Promise<KnowledgeImportResult> {
    try {
      if (typeof input.text !== 'string' || !input.text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
      const embedder = input.embedder === undefined ? this.embedder : input.embedder
      const { chunkSize, chunkOverlap } = this.resolveChunkOptions({ chunkSize: input.chunkSize, chunkOverlap: input.chunkOverlap, embedder })
      const initialShelf = this.planningShelf(input.linkedChapters)
      const alreadyStored = initialShelf.stored(input.fileName, input.text)
      const chunks = chunkText(input.text, chunkSize, chunkOverlap)
      const embedding = alreadyStored || input.embed === false ? undefined : await this.embedForImport(chunks, embedder, input)
      const replaces: readonly PlanningReplacement[] = input.replaces ?? []

      const shelf = this.planningShelf(input.linkedChapters)
      const superseded = new Set(shelf.copies
        .filter(({ document, contentHash }) => replaces.some(replacement => replacement.id === document.id && replacement.contentHash === contentHash))
        .map(({ document }) => document.id))
      const same = shelf.stored(input.fileName, input.text)
      if (same) {
        const docId = same.document.id
        const { document, copy } = same
        let kept = document.chunkCount
        let refreshed = false
        if (copy && this.getDocumentRow(docId) && this.copyStatusOf(this.getDocumentRow(docId)!) !== 'current') {
          const indexed = await this.saveDocumentCopy(docId, copy.content, sha256Hex(copy.content), { embedder })
          if (!indexed.success) return { success: false, error: indexed.searchError ?? indexed.error ?? 'KNOWLEDGE_BASE_COPY_EMPTY' }
          kept = this.getDocumentRow(docId)?.chunk_count ?? kept
          refreshed = true
        }
        const replaced: string[] = []
        for (const old of superseded) {
          if (old !== docId && await this.removeDocument(old)) replaced.push(old)
        }
        if (refreshed && embedder && isEmbedderConfigured(embedder)) {
          try { await this.fillDocumentVectors(docId, { embedder }) } catch (error) {
            console.warn('[pagekin-host-knowledge] fill after planning refresh failed:', error)
          }
        }
        return { success: true, docId, chunkCount: kept, replaced }
      }

      const taken = new Set(shelf.documents
        .filter(({ document }) => !superseded.has(document.id))
        .map(({ document }) => document.fileName))
      let freeName = input.fileName
      for (let number = 2; taken.has(freeName); number += 1) freeName = numberedFileName(input.fileName, number)
      const docId = this.newId()
      const contentHash = sha256Hex(input.text)
      const result = await this.addChunks(docId, freeName, chunks, {
        embedding,
        filePath: `${KNOWLEDGE_COPY_MARKER}${docId}`,
        title: input.title ?? freeName,
        corpusKind: 'project-knowledge',
        materialRole: 'author-material',
        sourceType: 'planning',
        contentHash,
        copy: { content: input.text, indexedHash: contentHash, edited: false, indexDirty: false },
        supersedes: document => superseded.has(document.id),
      })
      if (!result.success) return { success: false, error: result.error }
      return { success: true, docId, chunkCount: result.chunkCount, replaced: result.removed ?? [] }
    } catch (error) {
      return { success: false, error: knowledgeFailureCode(error) }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Document copies / replace / delete / list
  // -------------------------------------------------------------------------------------------

  async readDocumentCopy(docId: string): Promise<KnowledgeCopyView> {
    const row = this.getDocumentRow(docId)
    if (!row) return { available: false, indexStatus: 'unavailable' }
    return this.copyViewOfRow(row)
  }

  async replaceDocumentChunks(docId: string, chunks: string[], options: { copy?: KnowledgeCopy } = {}): Promise<ReplaceChunksResult> {
    try {
      if (!Array.isArray(chunks) || chunks.length === 0 || !chunks.every(chunk => typeof chunk === 'string')) {
        throw new Error('KNOWLEDGE_DOCUMENT_CHUNKS_MISSING')
      }
      const result = withTransaction(this.db, () => this.replaceDocumentChunksInternal(docId, chunks, options.copy))
      this.invalidateVectorCache()
      return result
    } catch (error) {
      return { success: false, chunkCount: 0, error: knowledgeFailureCode(error) }
    }
  }

  private replaceDocumentChunksInternal(docId: string, chunks: string[], copy?: KnowledgeCopy): ReplaceChunksResult {
    const row = this.getDocumentRow(docId)
    if (!row) throw new Error('KNOWLEDGE_DOCUMENT_CHUNKS_MISSING')
    const spaces = this.readSpaces()
    const active = this.activeSpace(spaces)
    const spaceByGen = new Map(spaces.map(space => [space.generation, space]))
    const oldChunks = this.db.prepare('SELECT id, text, embedding, embedding_model, dim, vector_state FROM kb_chunks WHERE document_id = ? ORDER BY ordinal')
      .all(docId) as unknown as Array<{ id: string; text: string; embedding: Uint8Array | null; embedding_model: string | null; dim: number | null; vector_state: string }>
    if (oldChunks.length === 0) throw new Error('KNOWLEDGE_DOCUMENT_CHUNKS_MISSING')

    const activeByText = new Map<string, { blob: Uint8Array; dim: number }>()
    if (active) {
      for (const chunk of oldChunks) {
        if (chunk.vector_state !== 'embedded' || !chunk.embedding) continue
        if (Number(chunk.dim) !== active.vector_dimension || chunk.embedding_model !== active.model_fingerprint) continue
        if (chunk.embedding.byteLength !== active.vector_dimension * 4) continue
        if (!activeByText.has(chunk.text)) activeByText.set(chunk.text, { blob: chunk.embedding, dim: active.vector_dimension })
      }
    }
    const spaceByText = new Map<number, Map<string, Uint8Array>>()
    const spaceVectorRows = this.db.prepare(`SELECT v.generation AS generation, c.text AS text, v.embedding AS embedding, v.dim AS dim
      FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id WHERE c.document_id = ?`)
      .all(docId) as unknown as Array<{ generation: number; text: string; embedding: Uint8Array; dim: number }>
    for (const item of spaceVectorRows) {
      const space = spaceByGen.get(Number(item.generation))
      if (!space || Number(item.dim) !== space.vector_dimension || item.embedding.byteLength !== space.vector_dimension * 4) continue
      let map = spaceByText.get(space.generation)
      if (!map) { map = new Map(); spaceByText.set(space.generation, map) }
      if (!map.has(String(item.text))) map.set(String(item.text), item.embedding)
    }

    const deleteSpaceVector = this.db.prepare('DELETE FROM kb_space_vectors WHERE chunk_id = ?')
    for (const chunk of oldChunks) deleteSpaceVector.run(String(chunk.id))
    this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(docId)

    const now = this.now()
    const insertChunk = this.db.prepare(`INSERT INTO kb_chunks (
        id, document_id, file_name, corpus_kind, ordinal, text, char_count, token_estimate, embedding, embedding_model, dim, vector_state, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const insertSpaceVector = this.db.prepare('INSERT OR REPLACE INTO kb_space_vectors (generation, chunk_id, embedding, dim) VALUES (?,?,?,?)')
    for (let index = 0; index < chunks.length; index += 1) {
      const text = chunks[index]!
      const chunkId = this.newId()
      const carried = active ? activeByText.get(text) : undefined
      insertChunk.run(
        chunkId, docId, row.file_name, row.corpus_kind, index, text, codePointLength(text), estimateTokens(text),
        carried ? carried.blob : null,
        carried && active ? active.model_fingerprint : null,
        carried && active ? active.vector_dimension : null,
        carried ? 'embedded' : 'pending',
        now,
      )
      for (const [generation, map] of spaceByText) {
        const blob = map.get(text)
        const space = spaceByGen.get(generation)!
        if (blob) insertSpaceVector.run(generation, chunkId, blob, space.vector_dimension)
      }
    }

    const revision = Number(row.revision ?? 1) + 1
    const contentHash = copy ? sha256Hex(copy.content) : row.content_hash
    let copyIndexedRevision: number | null = row.copy_indexed_revision
    let copyStale = Number(row.copy_stale)
    let copyIndexDirty = Number(row.copy_index_dirty)
    let copyContent = row.copy_content
    let copyIndexedHash = row.copy_indexed_hash
    let copyEdited = Number(row.copy_edited)
    let copyPresent = Number(row.copy_present)
    let filePath = row.file_path

    if (copy) {
      const indexedHash = sha256Hex(copy.content)
      copyPresent = 1
      copyContent = copy.content
      copyIndexedHash = indexedHash
      copyEdited = copy.edited ? 1 : 0
      copyIndexDirty = 0
      copyIndexedRevision = revision
      copyStale = 0
      filePath = row.file_path && row.file_path.startsWith(KNOWLEDGE_COPY_MARKER) ? row.file_path : `${KNOWLEDGE_COPY_MARKER}${docId}`
    } else if (copyPresent) {
      const hashOk = row.copy_content !== null && row.copy_indexed_hash === sha256Hex(String(row.copy_content))
      if (!copyIndexDirty && hashOk) {
        copyIndexedRevision = revision
        copyStale = 0
      } else {
        copyStale = 1
      }
    }

    this.db.prepare(`UPDATE kb_documents SET
        revision = ?, content_hash = ?, updated_at = ?, file_path = ?,
        copy_present = ?, copy_content = ?, copy_indexed_hash = ?, copy_edited = ?, copy_index_dirty = ?, copy_indexed_revision = ?, copy_stale = ?
      WHERE id = ?`).run(
      revision, contentHash, now, filePath, copyPresent, copyContent, copyIndexedHash, copyEdited, copyIndexDirty, copyIndexedRevision, copyStale, docId,
    )
    bumpIndexVersion(this.db)
    return { success: true, chunkCount: chunks.length }
  }

  async saveDocumentCopy(
    docId: string,
    content: string,
    expectedContentHash: string,
    options: { embedder?: KnowledgeEmbedder | null; chunkSize?: number; chunkOverlap?: number } = {},
  ): Promise<SaveCopyResult> {
    if (typeof content !== 'string' || typeof expectedContentHash !== 'string') {
      return { success: false, error: 'KNOWLEDGE_BASE_COPY_REQUEST_INVALID' }
    }
    const row = this.getDocumentRow(docId)
    const copy = row ? this.copyOfRow(row) : null
    if (!row || !copy) return { success: false, error: 'KNOWLEDGE_BASE_COPY_UNAVAILABLE' }
    if (sha256Hex(copy.content) !== expectedContentHash) return { success: false, error: 'KNOWLEDGE_BASE_COPY_CHANGED' }

    const saved: KnowledgeCopy = copy.content === content ? copy : { ...copy, content, edited: true, indexDirty: true }
    if (saved !== copy) {
      withTransaction(this.db, () => {
        this.db.prepare('UPDATE kb_documents SET copy_content = ?, copy_indexed_hash = ?, copy_edited = ?, copy_index_dirty = ?, copy_stale = ?, updated_at = ? WHERE id = ?')
          .run(saved.content, saved.indexedHash, saved.edited ? 1 : 0, 1, 1, this.now(), docId)
        bumpIndexVersion(this.db)
      })
      this.invalidateVectorCache()
    }

    const currentRow = this.getDocumentRow(docId)!
    let searchError: string | undefined
    if (this.copyStatusOf(currentRow) !== 'current') {
      if (!saved.content.trim()) {
        searchError = 'KNOWLEDGE_BASE_COPY_EMPTY'
      } else {
        const embedder = options.embedder === undefined ? this.embedder : options.embedder
        const { chunkSize, chunkOverlap } = this.resolveChunkOptions({ chunkSize: options.chunkSize, chunkOverlap: options.chunkOverlap, embedder })
        const chunks = chunkText(saved.content, chunkSize, chunkOverlap)
        const indexed = await this.replaceDocumentChunks(docId, chunks, { copy: saved })
        if (!indexed.success) searchError = indexed.error
      }
    }
    const finalRow = this.getDocumentRow(docId)!
    const view = this.copyViewOfRow(finalRow)
    return {
      success: true,
      copy: { ...view, indexStatus: searchError ? 'stale' : (view.indexStatus === 'current' ? 'current' : 'stale') },
      ...(searchError ? { searchError } : {}),
    }
  }

  private removeDocumentInternal(docId: string): boolean {
    return withTransaction(this.db, () => {
      const chunkIds = (this.db.prepare('SELECT id FROM kb_chunks WHERE document_id = ?').all(docId) as Array<{ id: string }>).map(row => String(row.id))
      const deleteSpaceVector = this.db.prepare('DELETE FROM kb_space_vectors WHERE chunk_id = ?')
      for (const id of chunkIds) deleteSpaceVector.run(id)
      this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(docId)
      this.db.prepare('DELETE FROM kb_documents WHERE id = ?').run(docId)
      const remainingChunks = Number((this.db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ?').get(docId) as { n?: unknown } | undefined)?.n ?? 0)
      if (remainingChunks > 0 || this.getDocumentRow(docId)) throw new Error('KNOWLEDGE_DOCUMENT_ROWS_REMAIN')
      bumpIndexVersion(this.db)
      this.invalidateVectorCache()
      return true
    })
  }

  async removeDocument(docId: string): Promise<boolean> {
    try {
      return this.removeDocumentInternal(docId)
    } catch (error) {
      console.error('[pagekin-host-knowledge] removeDocument failed:', error)
      return false
    }
  }

  async clearKnowledgeBase(): Promise<boolean> {
    try {
      await this.stopRebuild()
      withTransaction(this.db, () => {
        this.db.exec('DELETE FROM kb_space_vectors; DELETE FROM kb_chunks; DELETE FROM kb_documents; DELETE FROM kb_embedding_spaces;')
        this.refreshActiveMeta(null)
        setMeta(this.db, KB_META_KEYS.rebuildStatus, 'idle')
        setMeta(this.db, KB_META_KEYS.rebuildGeneration, '')
        setMeta(this.db, KB_META_KEYS.rebuildModelFingerprint, '')
        setMeta(this.db, KB_META_KEYS.rebuildTotal, 0)
        setMeta(this.db, KB_META_KEYS.rebuildDone, 0)
        setMeta(this.db, KB_META_KEYS.rebuildProcessed, 0)
        setMeta(this.db, KB_META_KEYS.rebuildFailed, 0)
        setMeta(this.db, KB_META_KEYS.rebuildStopRequested, 0)
        setMeta(this.db, KB_META_KEYS.rebuildStartedAt, '')
        setMeta(this.db, KB_META_KEYS.rebuildUpdatedAt, '')
        setMeta(this.db, KB_META_KEYS.rebuildError, '')
        bumpIndexVersion(this.db)
      })
      this.stopRequested = false
      this.invalidateVectorCache()
      return true
    } catch (error) {
      console.error('[pagekin-host-knowledge] clearKnowledgeBase failed:', error)
      return false
    }
  }

  async listDocuments(filters?: DocumentListFilters): Promise<DocumentInfo[]> {
    let docs = this.listDocumentRows().map(row => this.documentFromRow(row))
    if (filters) {
      const explicitLinked = filters.linkedChapters !== undefined
      const effectiveLinked = explicitLinked ? normalizeLinkedChapters(filters.linkedChapters) : this.deriveLinkedChapters(docs)
      docs = docs.filter(doc => documentPassesFilters(doc, filters, effectiveLinked, explicitLinked))
    }
    docs.sort((left, right) => {
      const leftKey = `${left.importedAt} ${left.fileName}`
      const rightKey = `${right.importedAt} ${right.fileName}`
      if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    })
    return docs
  }

  async getDocument(docId: string): Promise<DocumentInfo | null> {
    const row = this.getDocumentRow(docId)
    return row ? this.documentFromRow(row) : null
  }

  async getChunks(docId: string): Promise<ChunkInfo[]> {
    const rows = this.db.prepare(`SELECT id, document_id, ordinal, text, char_count, token_estimate, embedding_model, dim, vector_state, created_at
      FROM kb_chunks WHERE document_id = ? ORDER BY ordinal`).all(docId) as unknown as ChunkRow[]
    return rows.map(row => ({
      id: String(row.id),
      documentId: String(row.document_id),
      ordinal: Number(row.ordinal),
      text: String(row.text),
      charCount: Number(row.char_count),
      tokenEstimate: Number(row.token_estimate),
      embeddingModel: row.embedding_model ?? null,
      dim: row.dim === null || row.dim === undefined ? null : Number(row.dim),
      vectorState: row.vector_state === 'embedded' ? 'embedded' : 'pending',
      createdAt: String(row.created_at),
    }))
  }

  async hashCanonicalChunkSet(chunks: readonly string[]): Promise<string> {
    return hashCanonicalChunkSet(chunks)
  }

  async getDocumentIntegrity(docId: string): Promise<DocumentIntegrity | null> {
    const doc = this.getDocumentRow(docId)
    const chunks = this.db.prepare('SELECT id, ordinal, text FROM kb_chunks WHERE document_id = ? ORDER BY ordinal').all(docId) as Array<{ id: string; ordinal: number; text: string }>
    if (!doc && chunks.length === 0) return null
    const spaces = this.readSpaces()
    const corpusKind = normalizeCorpusKind(doc?.corpus_kind ?? 'unknown')
    const ordered = chunks.map((chunk, index) => ({ id: String(chunk.id), ordinal: Number(chunk.ordinal), text: String(chunk.text), index }))
    const canonicalComplete = Boolean(doc) && ordered.length > 0 && ordered.length === Number(doc!.chunk_count)
      && ordered.every(chunk => chunk.ordinal === chunk.index && typeof chunk.text === 'string')
    const embeddingGenerations: DocumentIntegrity['embeddingGenerations'] = spaces.map(space => {
      // Upstream DocumentIntegrity semantics: rows present for this document in a generation are "complete" when
      // every row matches the canonical chunk (valid dimension/model/length); partial generations with only
      // matching rows are complete too (a completely empty generation trivially is).
      if (space.status === 'active') {
        const ids = new Set((this.db.prepare(`SELECT id FROM kb_chunks WHERE document_id = ? AND vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
          .all(docId, space.vector_dimension, space.model_fingerprint, space.vector_dimension * 4) as Array<{ id: string }>).map(row => String(row.id)))
        const corrupt = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL
            AND NOT (vector_state = 'embedded' AND dim = ? AND embedding_model = ? AND length(embedding) = ?)`)
          .get(docId, space.vector_dimension, space.model_fingerprint, space.vector_dimension * 4) as { n?: unknown } | undefined)?.n ?? 0)
        const complete = canonicalComplete && corrupt === 0 && [...ids].every(id => ordered.some(chunk => chunk.id === id))
        return { generation: space.generation, tableName: `kb_space_${space.generation}`, status: space.status, chunkCount: ids.size, complete }
      }
      const ids = new Set((this.db.prepare(`SELECT v.chunk_id AS id FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id
          WHERE c.document_id = ? AND v.generation = ? AND v.dim = ? AND length(v.embedding) = ?`)
        .all(docId, space.generation, space.vector_dimension, space.vector_dimension * 4) as Array<{ id: string }>).map(row => String(row.id)))
      const rawRows = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id
          WHERE c.document_id = ? AND v.generation = ?`).get(docId, space.generation) as { n?: unknown } | undefined)?.n ?? 0)
      const complete = canonicalComplete && rawRows === ids.size && [...ids].every(id => ordered.some(chunk => chunk.id === id))
      return { generation: space.generation, tableName: `kb_space_${space.generation}`, status: space.status, chunkCount: ids.size, complete }
    })
    const complete = canonicalComplete && embeddingGenerations.every(generation => generation.status === 'building' || generation.complete)
    return {
      docId,
      corpusKind,
      chunkCount: ordered.length,
      chunkSetHash: hashCanonicalChunkSet(ordered.map(chunk => chunk.text)),
      complete,
      embeddingGenerations,
    }
  }

  async getDocumentStatus(docId: string, options: { embedder?: KnowledgeEmbedder | null } = {}): Promise<DocumentStatus> {
    const row = this.getDocumentRow(docId)
    if (!row) {
      return {
        docId, exists: false, stale: false, copyStale: false, vectorStale: false,
        copyIndexStatus: 'unavailable', reasons: [], missingVectors: 0, totalChunks: 0,
      }
    }
    const copyIndexStatus = this.copyStatusOf(row)
    const reasons: string[] = []
    const copyStale = copyIndexStatus === 'stale'
    if (copyStale) {
      if (Number(row.copy_index_dirty)) reasons.push('copy-index-dirty')
      if (row.copy_content === null || row.copy_indexed_hash !== sha256Hex(String(row.copy_content))) reasons.push('copy-content-hash')
      if (row.copy_indexed_revision !== null && Number(row.copy_indexed_revision) !== Number(row.revision)) reasons.push('copy-revision')
      if (!reasons.length) reasons.push('copy-stale')
    }

    const targetEmbedder = options.embedder === undefined ? this.embedder : options.embedder
    const spaces = this.readSpaces()
    let target: SpaceRow | undefined
    if (targetEmbedder) {
      target = this.spaceForIdentity(spaces, embedderIdentity(targetEmbedder))
    } else {
      target = this.activeSpace(spaces)
    }
    const totalChunks = Number(row.chunk_count ?? 0)
    let missingVectors = 0
    let modelChanged = false
    if (!target) {
      missingVectors = totalChunks
    } else if (target.status === 'active') {
      const valid = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
        .get(docId, target.vector_dimension, target.model_fingerprint, target.vector_dimension * 4) as { n?: unknown } | undefined)?.n ?? 0)
      const wrong = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL AND (embedding_model IS NULL OR embedding_model != ? OR dim IS NULL OR dim != ?)`)
        .get(docId, target.model_fingerprint, target.vector_dimension) as { n?: unknown } | undefined)?.n ?? 0)
      missingVectors = Math.max(0, totalChunks - valid)
      modelChanged = wrong > 0
    } else {
      const valid = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id
          WHERE c.document_id = ? AND v.generation = ? AND v.dim = ? AND length(v.embedding) = ?`)
        .get(docId, target.generation, target.vector_dimension, target.vector_dimension * 4) as { n?: unknown } | undefined)?.n ?? 0)
      missingVectors = Math.max(0, totalChunks - valid)
    }
    const vectorStale = missingVectors > 0 || modelChanged
    if (modelChanged) reasons.push('embedding-model-changed')
    if (missingVectors > 0) reasons.push('vectors-missing')
    return {
      docId,
      exists: true,
      stale: copyStale || vectorStale,
      copyStale,
      vectorStale,
      copyIndexStatus,
      reasons,
      ...(target ? { embeddingModel: target.model_fingerprint, targetFingerprint: target.model_fingerprint, targetGeneration: target.generation, targetStatus: target.status } : { targetGeneration: null, targetStatus: null }),
      missingVectors,
      totalChunks,
    }
  }

  async listStaleDocuments(options: StaleDocumentOptions = {}): Promise<string[]> {
    const docs = await this.listDocuments()
    let vectorStale: Set<string> | undefined
    if (options.includeVectorStale) {
      const embedder = options.embedder === undefined ? this.embedder : options.embedder
      const spaces = this.readSpaces()
      const target = embedder ? this.spaceForIdentity(spaces, embedderIdentity(embedder)) : this.activeSpace(spaces)
      vectorStale = new Set<string>()
      if (!target) {
        for (const doc of docs) if (doc.chunkCount > 0) vectorStale.add(doc.id)
      } else if (target.status === 'active') {
        const rows = this.db.prepare(`SELECT c.document_id AS id, COUNT(*) AS total,
            SUM(CASE WHEN c.vector_state = 'embedded' AND c.embedding IS NOT NULL AND c.dim = ? AND c.embedding_model = ? AND length(c.embedding) = ? THEN 1 ELSE 0 END) AS valid,
            SUM(CASE WHEN c.embedding IS NOT NULL AND (c.embedding_model IS NULL OR c.embedding_model != ? OR c.dim IS NULL OR c.dim != ?) THEN 1 ELSE 0 END) AS wrong
          FROM kb_chunks c GROUP BY c.document_id`)
          .all(target.vector_dimension, target.model_fingerprint, target.vector_dimension * 4, target.model_fingerprint, target.vector_dimension) as Array<{ id: string; total: number; valid: number; wrong: number }>
        for (const row of rows) {
          if (Number(row.valid) < Number(row.total) || Number(row.wrong) > 0) vectorStale.add(String(row.id))
        }
      } else {
        const rows = this.db.prepare(`SELECT c.document_id AS id, COUNT(*) AS total,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = c.id AND v.dim = ? AND length(v.embedding) = ?) THEN 1 ELSE 0 END) AS valid
          FROM kb_chunks c GROUP BY c.document_id`)
          .all(target.generation, target.vector_dimension, target.vector_dimension * 4) as Array<{ id: string; total: number; valid: number }>
        for (const row of rows) if (Number(row.valid) < Number(row.total)) vectorStale.add(String(row.id))
      }
    }
    const stale: string[] = []
    for (const doc of docs) {
      if (doc.copyIndexStatus === 'stale' || vectorStale?.has(doc.id)) stale.push(doc.id)
    }
    return stale
  }

  // -------------------------------------------------------------------------------------------
  // Search: vector (cosine over Float32 matrix cache) + word FTS + fusion + rerank
  // -------------------------------------------------------------------------------------------

  private loadVectorCache(active: SpaceRow, indexVersion: number): VectorCache {
    const existing = this.vectorCache
    if (existing && existing.generation === active.generation && existing.fingerprint === active.model_fingerprint
      && existing.dim === active.vector_dimension && existing.indexVersion === indexVersion) {
      return existing
    }
    const dim = active.vector_dimension
    const byteLength = dim * 4
    const countRow = this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks
      WHERE vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
      .get(dim, active.model_fingerprint, byteLength) as { n?: unknown } | undefined
    const expected = Number(countRow?.n ?? 0)
    const matrix = new Float32Array(expected * dim)
    const invNorms = new Float32Array(expected)
    const ids: string[] = new Array(expected)
    const indexById = new Map<string, number>()
    const sql = `SELECT id, embedding FROM kb_chunks
      WHERE vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`
    const statement = this.db.prepare(sql)
    let rowIndex = 0
    const consume = (row: Record<string, unknown>) => {
      const id = String(row.id)
      const blob = row.embedding as Uint8Array
      if (!blob || rowIndex >= expected) return
      const offset = rowIndex * dim
      if (!readVectorInto(blob, dim, matrix, offset)) return
      let sum = 0
      for (let index = 0; index < dim; index += 1) {
        const value = matrix[offset + index]!
        sum += value * value
      }
      invNorms[rowIndex] = sum > 0 ? 1 / Math.sqrt(sum) : 0
      ids[rowIndex] = id
      indexById.set(id, rowIndex)
      rowIndex += 1
    }
    if (typeof statement.iterate === 'function') {
      for (const row of statement.iterate(dim, active.model_fingerprint, byteLength)) consume(row)
    } else {
      for (const row of statement.all(dim, active.model_fingerprint, byteLength)) consume(row)
    }
    const count = rowIndex
    const cache: VectorCache = {
      generation: active.generation,
      fingerprint: active.model_fingerprint,
      dim,
      indexVersion,
      ids: count === expected ? ids : ids.slice(0, count),
      indexById,
      matrix: count === expected ? matrix : matrix.slice(0, count * dim),
      invNorms: count === expected ? invNorms : invNorms.slice(0, count),
      count,
      bytes: count * dim * 4 + count * 4,
    }
    this.vectorCache = cache
    return cache
  }

  private buildChunkScope(filters: KnowledgeSearchFilters): { sql: string; params: unknown[]; empty: boolean } {
    const conditions: string[] = ['d.copy_stale = 0']
    const params: unknown[] = []
    if (filters.lanes !== undefined && filters.lanes.length > 0 && filters.beforeChapter === undefined && filters.chapterNumber === undefined) {
      throw new Error('KNOWLEDGE_TIMELINE_CHAPTER_REQUIRED')
    }
    const needsJs = filters.beforeChapter !== undefined || filters.chapterNumber !== undefined
      || (filters.lanes !== undefined && filters.lanes.length > 0)
      || filters.roles !== undefined || filters.linkedChapters !== undefined
    if (needsJs) {
      const docs = this.listDocumentRows().map(row => this.documentFromRow(row))
      const explicitLinked = filters.linkedChapters !== undefined
      const effectiveLinked = explicitLinked ? normalizeLinkedChapters(filters.linkedChapters) : this.deriveLinkedChapters(docs)
      const allowed = docs.filter(doc => documentPassesFilters(doc, filters, effectiveLinked, explicitLinked))
      if (allowed.length === 0) return { sql: '0', params: [], empty: true }
      const allowedIds = new Set(allowed.map(doc => doc.id))
      if (allowed.length <= docs.length - allowed.length) {
        conditions.push(`d.id IN (${allowed.map(() => '?').join(',')})`)
        params.push(...allowed.map(doc => doc.id))
      } else {
        const disallowed = docs.filter(doc => !allowedIds.has(doc.id)).map(doc => doc.id)
        if (disallowed.length > 0) {
          conditions.push(`d.id NOT IN (${disallowed.map(() => '?').join(',')})`)
          params.push(...disallowed)
        }
      }
      return { sql: conditions.join(' AND '), params, empty: false }
    }
    if (filters.corpusKinds !== undefined) {
      if (filters.corpusKinds.length === 0) return { sql: '0', params: [], empty: true }
      conditions.push(`d.corpus_kind IN (${filters.corpusKinds.map(() => '?').join(',')})`)
      params.push(...filters.corpusKinds)
    }
    if (filters.excludeCorpusKinds !== undefined && filters.excludeCorpusKinds.length > 0) {
      conditions.push(`d.corpus_kind NOT IN (${filters.excludeCorpusKinds.map(() => '?').join(',')})`)
      params.push(...filters.excludeCorpusKinds)
    }
    if (filters.sourceTypes !== undefined) {
      if (filters.sourceTypes.length === 0) return { sql: '0', params: [], empty: true }
      conditions.push(`d.source_type IN (${filters.sourceTypes.map(() => '?').join(',')})`)
      params.push(...filters.sourceTypes)
    }
    if (filters.excludeSourceTypes !== undefined && filters.excludeSourceTypes.length > 0) {
      conditions.push(`d.source_type NOT IN (${filters.excludeSourceTypes.map(() => '?').join(',')})`)
      params.push(...filters.excludeSourceTypes)
    }
    if (filters.materialRoles !== undefined) {
      if (filters.materialRoles.length === 0) return { sql: '0', params: [], empty: true }
      const includesNull = filters.materialRoles.some(role => role === null)
      const values = filters.materialRoles.filter((role): role is KnowledgeMaterialRole => role !== null)
      const parts: string[] = []
      if (values.length > 0) {
        parts.push(`d.material_role IN (${values.map(() => '?').join(',')})`)
        params.push(...values)
      }
      if (includesNull) parts.push('d.material_role IS NULL')
      conditions.push(`(${parts.join(' OR ')})`)
    }
    if (filters.documentIds !== undefined) {
      if (filters.documentIds.length === 0) return { sql: '0', params: [], empty: true }
      conditions.push(`c.document_id IN (${filters.documentIds.map(() => '?').join(',')})`)
      params.push(...filters.documentIds)
    }
    if (filters.excludeDocumentIds !== undefined && filters.excludeDocumentIds.length > 0) {
      conditions.push(`c.document_id NOT IN (${filters.excludeDocumentIds.map(() => '?').join(',')})`)
      params.push(...filters.excludeDocumentIds)
    }
    return { sql: conditions.join(' AND '), params, empty: false }
  }

  private hasStaleDocuments(): boolean {
    return Boolean(this.db.prepare('SELECT 1 AS x FROM kb_documents WHERE copy_stale = 1 LIMIT 1').get())
  }

  private vectorSearchInternal(active: SpaceRow, queryVector: readonly number[], limit: number, filters: KnowledgeSearchFilters): KnowledgeSearchHit[] {
    if (limit <= 0) return []
    const dim = active.vector_dimension
    if (queryVector.length !== dim || !queryVector.every(value => typeof value === 'number' && Number.isFinite(value))) return []
    const indexVersion = getMetaInt(this.db, KB_META_KEYS.indexVersion, 0)
    const cache = this.loadVectorCache(active, indexVersion)
    if (cache.count === 0) return []
    const { query, invNorm } = normalizeQuery(queryVector, dim)

    let candidates: number[] | null = null
    if (hasSearchFilters(filters)) {
      const scope = this.buildChunkScope(filters)
      if (scope.empty) return []
      const ids = this.db.prepare(`SELECT c.id AS id FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id WHERE ${scope.sql}`)
        .all(...scope.params) as Array<{ id: string }>
      candidates = []
      for (const row of ids) {
        const position = cache.indexById.get(String(row.id))
        if (position !== undefined) candidates.push(position)
      }
      if (candidates.length === 0) return []
    } else if (this.hasStaleDocuments()) {
      const scope = this.buildChunkScope({})
      const ids = this.db.prepare(`SELECT c.id AS id FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id WHERE ${scope.sql}`)
        .all(...scope.params) as Array<{ id: string }>
      candidates = []
      for (const row of ids) {
        const position = cache.indexById.get(String(row.id))
        if (position !== undefined) candidates.push(position)
      }
      if (candidates.length === 0) return []
    }

    const scored = scanTopK(
      { matrix: cache.matrix, invNorms: cache.invNorms, dim, count: cache.count },
      query, invNorm, limit, candidates, cache.ids,
    )
    const chunkStatement = this.stmt(`${HIT_SELECT} WHERE c.id = ?`)
    const hits: KnowledgeSearchHit[] = []
    for (const item of scored) {
      const chunkId = cache.ids[item.index]!
      const row = chunkStatement.get(chunkId) as unknown as JoinedChunkRow | undefined
      if (!row) continue
      hits.push(this.hitFromRow(row, { score: scoreFromCosine(item.cosine), similarity: item.cosine, matchedBy: 'meaning', ranking: 'vector' }))
    }
    return hits
  }

  private wordSearchInternal(terms: readonly string[], limit: number, filters: KnowledgeSearchFilters): KnowledgeSearchHit[] {
    if (limit <= 0) return []
    const scope = this.buildChunkScope(filters)
    if (scope.empty) return []
    const totalRows = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks c JOIN kb_documents d ON d.id = c.document_id WHERE ${scope.sql}`)
      .get(...scope.params) as { n?: unknown } | undefined)?.n ?? 0)
    if (totalRows === 0) return []
    let rows: JoinedChunkRow[]
    if (terms.length > 0) {
      const likes = terms.map(() => 'c.text LIKE ?').join(' OR ')
      rows = this.db.prepare(`${HIT_SELECT} WHERE ${scope.sql} AND (${likes})`)
        .all(...scope.params, ...terms.map(term => `%${term}%`)) as unknown as JoinedChunkRow[]
    } else {
      rows = this.db.prepare(`${HIT_SELECT} WHERE ${scope.sql}`).all(...scope.params) as unknown as JoinedChunkRow[]
    }
    if (rows.length === 0) return []
    const wordRows = rows.map(row => ({ ...row, text: String(row.text), fileName: String(row.file_name) }))
    const ranked = rankWordRows(wordRows, terms, totalRows)
    const picked = distinctWordRows(ranked).slice(0, limit)
    return picked.map(({ row }) => this.hitFromRow(row, { score: 0.5, matchedBy: 'words', ranking: 'fts' }))
  }

  private async searchBase(query: string, options: KnowledgeSearchOptions, limit: number): Promise<KnowledgeSearchHit[]> {
    const mode = options.mode ?? 'hybrid'
    const filters = mergeSearchFilters(options.filters, options.excludedCorpusKinds)
    let meaning: KnowledgeSearchHit[] = []
    if (mode !== 'fts') {
      try {
        let request: { queryVector: number[]; embeddingSpace: EmbeddingSpaceIdentity } | undefined
        if (options.queryVector && options.queryVector.length > 0) {
          const explicitEmbedder = options.embedder === undefined ? this.embedder : options.embedder
          const embeddingSpace = options.embeddingSpace ?? (explicitEmbedder ? embedderIdentity(explicitEmbedder) : undefined)
          if (embeddingSpace) request = { queryVector: options.queryVector, embeddingSpace }
        } else if (query.trim()) {
          const embedder = options.embedder === undefined ? this.embedder : options.embedder
          if (embedder && isEmbedderConfigured(embedder)) {
            try {
              const vectors = await embedder.embed([query])
              const vector = vectors?.[0]
              if (vector && vector.length > 0) {
                request = { queryVector: vector, embeddingSpace: embedderIdentity(embedder) }
              }
            } catch (error) {
              console.warn('[pagekin-host-knowledge] query embedding failed; using full-text search:', error instanceof Error ? error.message : error)
            }
          }
        }
        if (request && request.queryVector.length > 0 && request.queryVector.every(value => typeof value === 'number' && Number.isFinite(value))) {
          const active = this.activeSpace()
          if (active && requestMatchesActiveSpace(active, request.queryVector, request.embeddingSpace)) {
            meaning = this.vectorSearchInternal(active, request.queryVector, limit, filters)
          }
        }
      } catch (error) {
        console.warn('[pagekin-host-knowledge] vector search failed; using full-text results:', error)
        meaning = []
      }
    }
    if (mode === 'vector') return meaning.slice(0, limit)

    const terms = queryTerms(query)
    if (terms.length === 0 && meaning.length > 0 && mode === 'hybrid') return meaning.slice(0, limit)
    let words: KnowledgeSearchHit[] = []
    try {
      words = this.wordSearchInternal(terms, limit, filters)
    } catch (error) {
      console.warn('[pagekin-host-knowledge] word search failed:', error)
      words = []
    }
    if (mode === 'fts') return words.slice(0, limit)
    if (meaning.length === 0) {
      return words.slice(0, limit).map(hit => ({ ...hit, matchedBy: 'words', ranking: 'fts' }))
    }
    if (words.length === 0) {
      return meaning.slice(0, limit).map(hit => ({ ...hit, matchedBy: 'meaning', ranking: 'vector' }))
    }
    const fused = fuseRecall(meaning, words, hit => JSON.stringify([hit.fileName, hit.text])).slice(0, limit)
    const meaningKeys = new Set(meaning.map(hit => JSON.stringify([hit.fileName, hit.text])))
    const wordKeys = new Set(words.map(hit => JSON.stringify([hit.fileName, hit.text])))
    return fused.map((hit) => {
      const key = JSON.stringify([hit.fileName, hit.text])
      const inMeaning = meaningKeys.has(key)
      const inWords = wordKeys.has(key)
      return {
        ...hit,
        matchedBy: inMeaning && inWords ? 'both' : inMeaning ? 'meaning' : 'words',
        ranking: inMeaning && inWords ? 'fused' : inMeaning ? 'vector' : 'fts',
      }
    })
  }

  async search(query: string, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchHit[]> {
    if (options.filters?.lanes?.length && options.filters.beforeChapter === undefined && options.filters.chapterNumber === undefined) {
      throw new Error('KNOWLEDGE_TIMELINE_CHAPTER_REQUIRED')
    }
    try {
      const topK = Math.max(0, Math.floor(options.topK ?? 5))
      if (topK === 0) return []
      const reranker = options.reranker !== undefined ? options.reranker : this.reranker
      const useReranker = Boolean(reranker) && options.rerank !== false && topK <= RERANK_CANDIDATE_COUNT
      const recall = useReranker
        ? Math.max(topK, options.rerankCandidates ?? rerankRecallCount(true, topK))
        : topK
      const hits = await this.searchBase(query, options, recall)
      if (!useReranker || !reranker) return hits
      const outcome = await applyReranker(reranker, query, hits, topK)
      return outcome.hits
    } catch (error) {
      console.error('[pagekin-host-knowledge] search failed:', error)
      return []
    }
  }

  async searchKnowledgeFTS(
    query: string,
    options: Omit<KnowledgeSearchOptions, 'mode'> = {},
  ): Promise<KnowledgeSearchHit[]> {
    return this.search(query, { ...options, mode: 'fts' })
  }

  // -------------------------------------------------------------------------------------------
  // Vector fill / rebuild
  // -------------------------------------------------------------------------------------------

  /** Fills missing vectors for one document inside the active space when it matches the embedder identity. */
  async fillDocumentVectors(
    docId: string,
    options: { embedder?: KnowledgeEmbedder | null; batchSize?: number; signal?: AbortSignal; assertActive?: () => void } = {},
  ): Promise<FillDocumentVectorsResult> {
    const embedder = options.embedder === undefined ? this.embedder : options.embedder
    const row = this.getDocumentRow(docId)
    const chunkCount = Number(row?.chunk_count ?? 0)
    if (!embedder || !isEmbedderConfigured(embedder) || !row) return { processed: 0, remaining: 0, chunkCount }
    const identity = embedderIdentity(embedder)
    const spaces = this.readSpaces()
    const active = this.activeSpace(spaces)
    const dim = active?.vector_dimension ?? 0
    const pendingActive = () => active
      ? Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ?
          AND NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)`)
        .get(docId, dim, active.model_fingerprint, dim * 4) as { n?: unknown } | undefined)?.n ?? 0)
      : 0
    const match = this.spaceForIdentity(spaces, identity)
    if (!active || !match || match.generation !== active.generation) return { processed: 0, remaining: pendingActive(), chunkCount }
    if (Number(row.copy_present) && this.copyStatusOf(row) !== 'current') return { processed: 0, remaining: pendingActive(), chunkCount }

    const missingSql = `SELECT id, text FROM kb_chunks WHERE document_id = ?
      AND NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)
      ORDER BY ordinal`
    const missing = this.db.prepare(missingSql).all(docId, dim, active.model_fingerprint, dim * 4) as Array<{ id: string; text: string }>
    if (missing.length === 0) return { processed: 0, remaining: 0, chunkCount }
    const batchSize = Math.max(1, Math.min(50, options.batchSize ?? embedder.batchSize ?? 50))
    let processed = 0
    let errorCode: string | undefined
    const pending = missing.map(item => ({ id: String(item.id), text: String(item.text) }))
    while (pending.length > 0) {
      if (options.signal?.aborted) { errorCode = options.signal.reason instanceof Error ? options.signal.reason.message : 'ABORTED'; break }
      try { options.assertActive?.() } catch (error) { errorCode = knowledgeFailureCode(error); break }
      const batch = pending.splice(0, batchSize)
      let vectors: number[][]
      try {
        const response = await embedder.embed(batch.map(item => item.text), options.signal ? { signal: options.signal } : undefined)
        options.assertActive?.()
        vectors = usableVectors(batch.map(item => item.text), response, dim)
      } catch (error) {
        errorCode = knowledgeFailureCode(error)
        console.warn('[pagekin-host-knowledge] fillDocumentVectors stopped:', errorCode)
        break
      }
      const stored = this.storeVectorsForSpace(active, batch.map((item, index) => ({ id: item.id, vector: vectors[index]! })))
      processed += stored
    }
    const remaining = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ?
      AND NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)`)
      .get(docId, dim, active.model_fingerprint, dim * 4) as { n?: unknown } | undefined)?.n ?? 0)
    return { processed, remaining, chunkCount, ...(errorCode ? { error: errorCode } : {}) }
  }

  /** Writes vectors for chunks that still exist and are still missing in `space`; returns how many were stored. */
  private storeVectorsForSpace(space: SpaceRow, entries: ReadonlyArray<{ id: string; vector: number[] }>): number {
    if (entries.length === 0) return 0
    return withTransaction(this.db, () => {
      const dim = space.vector_dimension
      const byteLength = dim * 4
      let stored = 0
      const currentSpaces = this.readSpaces()
      const activeNow = this.activeSpace(currentSpaces)
      const isActive = activeNow?.generation === space.generation
      if (isActive) {
        const check = this.db.prepare(`SELECT id FROM kb_chunks WHERE id = ?
          AND NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)`)
        const update = this.db.prepare(`UPDATE kb_chunks SET embedding = ?, embedding_model = ?, dim = ?, vector_state = 'embedded' WHERE id = ?`)
        for (const entry of entries) {
          const validation = validateVectorsForChunks(['x'], [entry.vector])
          if (validation.error || validation.dimension !== dim) throw new Error('EMBEDDING_RESPONSE_INVALID')
          if (!check.get(entry.id, dim, space.model_fingerprint, byteLength)) continue
          update.run(encodeVector(entry.vector), space.model_fingerprint, dim, entry.id)
          stored += 1
        }
      } else {
        const check = this.db.prepare(`SELECT c.id AS id FROM kb_chunks c WHERE c.id = ?
          AND NOT EXISTS (SELECT 1 FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = c.id AND v.dim = ? AND length(v.embedding) = ?)`)
        const insert = this.db.prepare('INSERT OR REPLACE INTO kb_space_vectors (generation, chunk_id, embedding, dim) VALUES (?,?,?,?)')
        for (const entry of entries) {
          const validation = validateVectorsForChunks(['x'], [entry.vector])
          if (validation.error || validation.dimension !== dim) throw new Error('EMBEDDING_RESPONSE_INVALID')
          if (!check.get(entry.id, space.generation, dim, byteLength)) continue
          insert.run(space.generation, entry.id, encodeVector(entry.vector), dim)
          stored += 1
        }
      }
      if (stored > 0) bumpIndexVersion(this.db)
      return stored
    })
  }

  private nextMissingChunksForSpace(space: SpaceRow, limit: number): ChunkText[] {
    if (limit <= 0) return []
    const dim = space.vector_dimension
    if (space.status === 'active') {
      const rows = this.db.prepare(`SELECT id, text FROM kb_chunks
        WHERE NOT (vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?)
        ORDER BY rowid LIMIT ?`).all(dim, space.model_fingerprint, dim * 4, limit) as Array<{ id: string; text: string }>
      return rows.map(row => ({ id: String(row.id), text: String(row.text) }))
    }
    const rows = this.db.prepare(`SELECT c.id AS id, c.text AS text FROM kb_chunks c
      WHERE NOT EXISTS (SELECT 1 FROM kb_space_vectors v WHERE v.generation = ? AND v.chunk_id = c.id AND v.dim = ? AND length(v.embedding) = ?)
      ORDER BY c.rowid LIMIT ?`).all(space.generation, dim, dim * 4, limit) as Array<{ id: string; text: string }>
    return rows.map(row => ({ id: String(row.id), text: String(row.text) }))
  }

  private getRebuildProgressInternal(): RebuildProgress {
    const meta = getAllMeta(this.db)
    const statusRaw = meta[KB_META_KEYS.rebuildStatus] ?? 'idle'
    const status = (REBUILD_STATUSES as readonly string[]).includes(statusRaw) ? statusRaw as RebuildProgress['status'] : 'idle'
    const num = (key: string): number => {
      const parsed = Number.parseInt(meta[key] ?? '', 10)
      return Number.isFinite(parsed) ? parsed : 0
    }
    const generationRaw = meta[KB_META_KEYS.rebuildGeneration] ?? ''
    const parsedGeneration = generationRaw ? Number.parseInt(generationRaw, 10) : Number.NaN
    return {
      status,
      generation: Number.isFinite(parsedGeneration) ? parsedGeneration : null,
      modelFingerprint: meta[KB_META_KEYS.rebuildModelFingerprint] || null,
      total: num(KB_META_KEYS.rebuildTotal),
      done: num(KB_META_KEYS.rebuildDone),
      processed: num(KB_META_KEYS.rebuildProcessed),
      failed: num(KB_META_KEYS.rebuildFailed),
      stopRequested: meta[KB_META_KEYS.rebuildStopRequested] === '1' || this.stopRequested,
      startedAt: meta[KB_META_KEYS.rebuildStartedAt] || undefined,
      updatedAt: meta[KB_META_KEYS.rebuildUpdatedAt] || undefined,
      error: meta[KB_META_KEYS.rebuildError] || undefined,
    }
  }

  getRebuildProgress(): RebuildProgress {
    return this.getRebuildProgressInternal()
  }

  private writeProgress(update: {
    status?: RebuildProgress['status']
    generation?: number | null
    modelFingerprint?: string | null
    total?: number
    done?: number
    processed?: number
    failed?: number
    startedAt?: string
    error?: string
  }): RebuildProgress {
    if (update.status !== undefined) setMeta(this.db, KB_META_KEYS.rebuildStatus, update.status)
    if (update.generation !== undefined) setMeta(this.db, KB_META_KEYS.rebuildGeneration, update.generation === null ? '' : update.generation)
    if (update.modelFingerprint !== undefined) setMeta(this.db, KB_META_KEYS.rebuildModelFingerprint, update.modelFingerprint ?? '')
    if (update.total !== undefined) setMeta(this.db, KB_META_KEYS.rebuildTotal, update.total)
    if (update.done !== undefined) setMeta(this.db, KB_META_KEYS.rebuildDone, update.done)
    if (update.processed !== undefined) setMeta(this.db, KB_META_KEYS.rebuildProcessed, update.processed)
    if (update.failed !== undefined) setMeta(this.db, KB_META_KEYS.rebuildFailed, update.failed)
    if (update.startedAt !== undefined) setMeta(this.db, KB_META_KEYS.rebuildStartedAt, update.startedAt)
    if (update.error !== undefined) setMeta(this.db, KB_META_KEYS.rebuildError, update.error)
    setMeta(this.db, KB_META_KEYS.rebuildUpdatedAt, this.now())
    const progress = this.getRebuildProgressInternal()
    for (const listener of this.progressListeners) {
      try { listener(progress) } catch { /* listener errors are ignored */ }
    }
    if (this.progressHook) {
      try { this.progressHook(progress) } catch { /* hook errors are ignored */ }
    }
    return progress
  }

  requestStopRebuild(): void {
    this.stopRequested = true
    try { setMeta(this.db, KB_META_KEYS.rebuildStopRequested, '1') } catch { /* db may be closing */ }
    const controller = this.pendingController ?? this.rebuildJob?.controller
    if (controller && !controller.signal.aborted) controller.abort(new RebuildStoppedError())
  }

  async stopRebuild(): Promise<void> {
    this.requestStopRebuild()
    const job = this.rebuildJob
    if (job) await job.promise.catch(() => undefined)
  }

  private resolveEmbedderForJob(embedderArg: KnowledgeEmbedder | null | undefined): { embedder: KnowledgeEmbedder; identity: KnownEmbeddingSpace } | { error: string } {
    const embedder = embedderArg === undefined ? this.embedder : embedderArg
    if (!embedder || !isEmbedderConfigured(embedder)) return { error: 'EMBEDDING_MODEL_NOT_CONFIGURED' }
    let identity: KnownEmbeddingSpace
    try { identity = embedderIdentity(embedder) } catch (error) { return { error: knowledgeFailureCode(error) } }
    return { embedder, identity }
  }

  private async probeEmbed(embedder: KnowledgeEmbedder, text: string, signal?: AbortSignal): Promise<number[]> {
    const vectors = await embedder.embed([text], signal ? { signal } : undefined)
    const valid = usableVectors([text], vectors)
    return valid[0]!
  }

  /**
   * Incremental processor with persisted progress + cooperative stop. Fills missing vectors for the embedder's
   * space (resuming a building generation or an already-active space), creating a building generation when none
   * exists and activating it once every chunk is vectorised.
   */
  async processPending(options: ProcessPendingOptions = {}): Promise<ProcessPendingResult> {
    const resolved = this.resolveEmbedderForJob(options.embedder)
    if ('error' in resolved) {
      return { processed: 0, failed: 0, remaining: 0, total: 0, done: 0, generation: null, spaceStatus: null, activated: false, status: 'failed', error: resolved.error }
    }
    if (this.rebuildJob) {
      await this.rebuildJob.promise.catch(() => undefined)
    }
    const { embedder, identity } = resolved
    const limit = options.limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(options.limit))
    const batchSize = Math.max(1, Math.min(50, options.batchSize ?? embedder.batchSize ?? 50))
    const totalChunks = this.countChunks()
    if (totalChunks === 0) {
      this.writeProgress({ status: 'completed', total: 0, done: 0, processed: 0, failed: 0, error: '' })
      return { processed: 0, failed: 0, remaining: 0, total: 0, done: 0, generation: null, spaceStatus: null, activated: false, status: 'completed' }
    }

    this.stopRequested = false
    setMeta(this.db, KB_META_KEYS.rebuildStopRequested, 0)
    const controller = new AbortController()
    this.pendingController = controller
    const startedAt = this.now()
    const modelName = embedder.modelName || identity.modelFingerprint
    let processed = 0
    let done = 0
    let target: SpaceRow | null = null
    let activated = false
    let stopped = false
    let errorCode: string | undefined
    const previousHook = this.progressHook
    this.progressHook = options.onProgress ?? null
    const checkStopped = () => {
      if (controller.signal.aborted || this.stopRequested || getMetaInt(this.db, KB_META_KEYS.rebuildStopRequested, 0) === 1) {
        throw new RebuildStoppedError()
      }
    }
    const emit = (status: RebuildProgress['status'], failed: number, error = '') => {
      this.writeProgress({
        status,
        generation: target?.generation ?? null,
        modelFingerprint: identity.modelFingerprint,
        total: totalChunks,
        done,
        processed,
        failed,
        startedAt,
        error,
      })
    }

    try {
      // Select a target space (active / building / inactive matching the embedder identity and dimension).
      const expectedDim = embedder.dimension
      const spaces = this.readSpaces()
      let probeReady: { id: string; vector: number[] } | undefined
      let selection = this.spacesForIdentity(spaces, identity).filter(space => expectedDim === undefined || space.vector_dimension === expectedDim)
      if (limit === 0) {
        const existing = selection[0]
        const doneCount = existing ? this.countVectorisedForSpace(existing) : 0
        return {
          processed: 0, failed: 0, remaining: totalChunks - doneCount, total: totalChunks, done: doneCount,
          generation: existing?.generation ?? null, spaceStatus: existing?.status ?? null, activated: false, status: 'pending',
        }
      }
      let chosen = selection[0]
      if (chosen) {
        if (chosen.status === 'inactive') {
          const vectorised = this.countVectorisedForSpace(chosen)
          if (vectorised === totalChunks && vectorised > 0) {
            const complete = this.completeSpace(chosen)
            const refreshed = this.readSpaces().find(space => space.generation === chosen!.generation) ?? chosen
            target = refreshed
            done = this.countVectorisedForSpace(refreshed)
            activated = complete && refreshed.status === 'active'
            this.writeProgress({ status: 'completed', generation: target.generation, modelFingerprint: identity.modelFingerprint, total: totalChunks, done, processed: 0, failed: 0, startedAt, error: '' })
            return { processed: 0, failed: 0, remaining: totalChunks - done, total: totalChunks, done, generation: target.generation, spaceStatus: target.status, activated, status: 'completed' }
          }
          this.db.prepare(`UPDATE kb_embedding_spaces SET status = 'building' WHERE generation = ?`).run(chosen.generation)
          chosen = { ...chosen, status: 'building' }
        }
        target = chosen
      } else {
        // Probe the first chunk to learn the vector dimension, then create a building generation.
        checkStopped()
        const first = this.db.prepare('SELECT id, text FROM kb_chunks ORDER BY rowid LIMIT 1').get() as { id: string; text: string } | undefined
        if (!first) {
          this.writeProgress({ status: 'completed', generation: null, modelFingerprint: identity.modelFingerprint, total: 0, done: 0, processed: 0, failed: 0, startedAt, error: '' })
          return { processed: 0, failed: 0, remaining: 0, total: 0, done: 0, generation: null, spaceStatus: null, activated: false, status: 'completed' }
        }
        const vector = await this.probeEmbed(embedder, String(first.text), controller.signal)
        checkStopped()
        if (expectedDim !== undefined && vector.length !== expectedDim) throw new Error('EMBEDDING_RESPONSE_INVALID')
        const generation = Math.max(0, ...this.readSpaces().map(space => space.generation)) + 1
        const createdAt = this.now()
        target = {
          generation, model_fingerprint: identity.modelFingerprint, distance_metric: identity.distanceMetric,
          vector_dimension: vector.length, status: 'building', created_at: createdAt, model_name: modelName,
        }
        withTransaction(this.db, () => {
          this.db.prepare('INSERT INTO kb_embedding_spaces (generation, model_fingerprint, distance_metric, vector_dimension, status, created_at, model_name) VALUES (?,?,?,?,?,?,?)')
            .run(generation, identity.modelFingerprint, identity.distanceMetric, vector.length, 'building', createdAt, modelName)
        })
        probeReady = { id: String(first.id), vector }
      }
      done = this.countVectorisedForSpace(target!)
      emit('running', totalChunks - done)

      if (probeReady) {
        const wrote = this.storeVectorsForSpace(target!, [probeReady])
        processed += wrote
        done = this.countVectorisedForSpace(target!)
        emit('running', totalChunks - done)
      }

      while (processed < limit) {
        checkStopped()
        const batch = this.nextMissingChunksForSpace(target!, Math.min(batchSize, limit - processed))
        if (batch.length === 0) break
        let vectors: number[][]
        try {
          const response = await embedder.embed(batch.map(item => item.text), { signal: controller.signal })
          vectors = usableVectors(batch.map(item => item.text), response, target!.vector_dimension)
        } catch (error) {
          if (controller.signal.aborted || this.stopRequested) throw new RebuildStoppedError()
          throw error
        }
        checkStopped()
        const wrote = this.storeVectorsForSpace(target!, batch.map((item, index) => ({ id: item.id, vector: vectors[index]! })))
        processed += wrote
        done = this.countVectorisedForSpace(target!)
        if (wrote === 0 && batch.length > 0) {
          // Every selected chunk vanished before writing (e.g. deleted concurrently); re-check remaining.
          const remainingNow = this.missingCountForSpace(target!)
          if (remainingNow === 0) break
        }
        emit('running', totalChunks - done)
      }

      done = this.countVectorisedForSpace(target!)
      let remaining = Math.max(0, totalChunks - done)
      if (remaining === 0) {
        const wasActive = target!.status === 'active'
        this.completeSpace(target!)
        const refreshed = this.readSpaces().find(space => space.generation === target!.generation) ?? target!
        target = refreshed
        if (!wasActive && refreshed.status === 'active') activated = true
      }
      // Check stop flag that may have been persisted by another instance during the loop.
      const stoppedAfter = !errorCode && remaining > 0 && (this.stopRequested || getMetaInt(this.db, KB_META_KEYS.rebuildStopRequested, 0) === 1)
      if (stoppedAfter) stopped = true
      const finalStatus: ProcessPendingResult['status'] = remaining === 0 ? 'completed' : stopped ? 'stopped' : 'pending'
      emit(remaining === 0 ? 'completed' : stopped ? 'stopped' : 'running', remaining, '')
      return {
        processed,
        failed: remaining === 0 || !stopped ? 0 : remaining,
        remaining,
        total: totalChunks,
        done,
        generation: target?.generation ?? null,
        spaceStatus: target?.status ?? null,
        activated,
        ...(stopped ? { stopped: true as const } : {}),
        status: finalStatus,
      }
    } catch (error) {
      const isStop = error instanceof RebuildStoppedError || ((controller.signal.aborted || this.stopRequested) && !(error instanceof Error && error.message === 'EMBEDDING_SPACE_CHANGED'))
      done = target ? this.countVectorisedForSpace(target) : done
      const remaining = Math.max(0, totalChunks - done)
      if (isStop) {
        emit('stopped', remaining, '')
        return {
          processed, failed: remaining, remaining, total: totalChunks, done,
          generation: target?.generation ?? null, spaceStatus: target?.status ?? null, activated: false, stopped: true, status: 'stopped',
        }
      }
      errorCode = knowledgeFailureCode(error)
      emit('failed', remaining, errorCode)
      return {
        processed, failed: remaining, remaining, total: totalChunks, done,
        generation: target?.generation ?? null, spaceStatus: target?.status ?? null, activated: false, status: 'failed', error: errorCode,
      }
    } finally {
      this.progressHook = previousHook
      if (this.pendingController === controller) this.pendingController = null
    }
  }

  /** Resumable full rebuild with upstream generation semantics (active/building/inactive + switch-back reuse). */
  async backfillVectors(embedderArg?: KnowledgeEmbedder | null, options: BackfillOptions = {}): Promise<KnowledgeRebuildResult> {
    const resolved = this.resolveEmbedderForJob(embedderArg)
    if ('error' in resolved) return { success: false, processed: 0, failed: 0, error: resolved.error }
    const { embedder, identity } = resolved

    if (this.rebuildJob) {
      if (this.rebuildJob.fingerprint === identity.modelFingerprint && !this.rebuildJob.controller.signal.aborted) {
        return this.rebuildJob.promise
      }
      this.rebuildJob.controller.abort(new Error('EMBEDDING_SPACE_CHANGED'))
      await this.rebuildJob.promise.catch(() => undefined)
    }

    const controller = new AbortController()
    const job: RebuildJobHandle = {
      fingerprint: identity.modelFingerprint,
      controller,
      promise: Promise.resolve({ success: false, processed: 0, failed: 0 }),
    }
    job.promise = this.runRebuildJob(embedder, identity, controller, options).finally(() => {
      if (this.rebuildJob === job) this.rebuildJob = null
    })
    this.rebuildJob = job
    return job.promise
  }

  private async runRebuildJob(
    embedder: KnowledgeEmbedder,
    identity: KnownEmbeddingSpace,
    controller: AbortController,
    options: BackfillOptions,
  ): Promise<KnowledgeRebuildResult> {
    const batchSize = Math.max(1, Math.min(50, options.batchSize ?? embedder.batchSize ?? 50))
    const modelName = embedder.modelName || identity.modelFingerprint
    const previousHook = this.progressHook
    this.progressHook = options.onProgress ?? null
    this.stopRequested = false
    setMeta(this.db, KB_META_KEYS.rebuildStopRequested, 0)
    const startedAt = this.now()

    let total = 0
    let done = 0
    let stored = 0
    let lastRoundMissing = Number.NaN
    let lastRoundFilled = 0

    const assertCurrent = () => {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason
        if (reason instanceof Error && reason.message === 'EMBEDDING_SPACE_CHANGED') throw new Error('EMBEDDING_SPACE_CHANGED')
        throw new RebuildStoppedError()
      }
      if (options.configured) {
        const now = options.configured()
        if (!now || !isEmbedderConfigured(now)) throw new Error('EMBEDDING_SPACE_CHANGED')
        const currentIdentity = embedderIdentity(now)
        if (currentIdentity.modelFingerprint !== identity.modelFingerprint || currentIdentity.distanceMetric !== identity.distanceMetric) {
          throw new Error('EMBEDDING_SPACE_CHANGED')
        }
        return
      }
      if (typeof embedder.configured === 'function') {
        let configuredNow = false
        try { configuredNow = Boolean(embedder.configured()) } catch { configuredNow = false }
        if (!configuredNow) throw new Error('EMBEDDING_SPACE_CHANGED')
      }
    }
    const checkStopped = () => {
      assertCurrent()
      if (this.stopRequested || getMetaInt(this.db, KB_META_KEYS.rebuildStopRequested, 0) === 1) throw new RebuildStoppedError()
    }
    let lastSpace: SpaceRow | undefined
    const persist = (status: RebuildProgress['status'], failed: number, error = '') => {
      this.writeProgress({
        status,
        generation: lastSpace?.generation ?? null,
        modelFingerprint: identity.modelFingerprint,
        total, done, processed: stored, failed, startedAt, error,
      })
    }

    try {
      this.writeProgress({ status: 'running', generation: null, modelFingerprint: identity.modelFingerprint, total: 0, done: 0, processed: 0, failed: 0, startedAt, error: '' })
      const probeInfo = this.computeProbe(identity)
      if (!probeInfo) {
        this.writeProgress({ status: 'completed', generation: null, modelFingerprint: identity.modelFingerprint, total: 0, done: 0, processed: 0, failed: 0, startedAt, error: '' })
        return { success: true, processed: 0, failed: 0 }
      }
      total = probeInfo.total
      done = total - probeInfo.missing
      lastSpace = probeInfo.space
      persist('running', probeInfo.missing)

      checkStopped()
      const probeVector = await this.probeEmbed(embedder, probeInfo.chunk.text, controller.signal)
      checkStopped()
      if (embedder.dimension !== undefined && probeVector.length !== embedder.dimension) throw new Error('EMBEDDING_RESPONSE_INVALID')
      const probeDim = probeVector.length
      let ready: Array<{ id: string; vector: number[] }> = [{ id: probeInfo.chunk.id, vector: probeVector }]

      let safety = 0
      for (;;) {
        checkStopped()
        const round = this.openRebuildRound(identity, probeDim, modelName)
        if (!round) break
        lastSpace = round.space
        total = round.total
        done = total - round.missing.length
        persist('running', round.missing.length)

        if (round.missing.length === 0) {
          ready = []
          break
        }
        const stillMissing = new Set(round.missing)
        const usableReady = ready.filter(item => stillMissing.has(item.id))
        ready = []
        if (usableReady.length > 0) {
          const wrote = this.storeVectorsForSpace(round.space, usableReady)
          if (wrote > 0) {
            stored += wrote
            done = Math.min(total, done + wrote)
            persist('running', Math.max(0, total - done))
          }
        }
        let filledInRound = 0
        for (;;) {
          checkStopped()
          const batch = this.nextMissingChunksForSpace(round.space, batchSize)
          if (batch.length === 0) break
          let vectors: number[][]
          try {
            const response = await embedder.embed(batch.map(item => item.text), { signal: controller.signal })
            vectors = usableVectors(batch.map(item => item.text), response, round.space.vector_dimension)
          } catch (error) {
            checkStopped()
            throw error
          }
          checkStopped()
          const wrote = this.storeVectorsForSpace(round.space, batch.map((item, index) => ({ id: item.id, vector: vectors[index]! })))
          if (wrote > 0) {
            stored += wrote
            filledInRound += wrote
            done = Math.min(total, done + wrote)
            persist('running', Math.max(0, total - done))
          } else if (batch.length > 0) {
            // Chunks disappeared between read and write: refresh progress and continue.
            done = total - this.missingCountForSpace(round.space)
            persist('running', Math.max(0, total - done))
          }
        }
        if (filledInRound === 0 && lastRoundMissing === round.missing.length && lastRoundFilled === 0) {
          throw new Error('EMBEDDING_SPACE_VERIFY_FAILED')
        }
        lastRoundMissing = round.missing.length
        lastRoundFilled = filledInRound
        safety += 1
        if (safety > 10_000) throw new Error('EMBEDDING_SPACE_VERIFY_FAILED')
      }
      persist('completed', 0)
      return { success: true, processed: stored, failed: 0 }
    } catch (error) {
      const aborted = controller.signal.aborted
      const abortReason = controller.signal.reason
      const spaceChanged = (error instanceof Error && error.message === 'EMBEDDING_SPACE_CHANGED')
        || (aborted && abortReason instanceof Error && abortReason.message === 'EMBEDDING_SPACE_CHANGED')
      const isStopped = !spaceChanged && (error instanceof RebuildStoppedError || aborted || this.stopRequested)
      const failed = Math.max(0, total - done)
      if (isStopped) {
        persist('stopped', failed)
        return { success: true, stopped: true, processed: stored, failed }
      }
      const code = spaceChanged ? 'EMBEDDING_SPACE_CHANGED' : knowledgeFailureCode(error)
      if (code !== 'EMBEDDING_SPACE_CHANGED') console.error('[pagekin-host-knowledge] rebuild failed:', error)
      persist('failed', failed, code)
      return { success: false, processed: stored, failed, error: code }
    } finally {
      this.progressHook = previousHook
    }
  }

  private openRebuildRound(identity: KnownEmbeddingSpace, probeDim: number, modelName: string): { space: SpaceRow; total: number; missing: string[] } | undefined {
    return withTransaction(this.db, () => {
      const ids = (this.db.prepare('SELECT id FROM kb_chunks ORDER BY rowid').all() as Array<{ id: string }>).map(row => String(row.id))
      if (ids.length === 0) return undefined
      const total = ids.length
      const spaces = this.readSpaces()
      let chosen: { space: SpaceRow; vectorised: Set<string> } | undefined
      for (const space of this.spacesForIdentity(spaces, identity, probeDim)) {
        if (space.status === 'active') {
          const vectorised = new Set((this.db.prepare(`SELECT id FROM kb_chunks
            WHERE vector_state = 'embedded' AND embedding IS NOT NULL AND dim = ? AND embedding_model = ? AND length(embedding) = ?`)
            .all(space.vector_dimension, space.model_fingerprint, space.vector_dimension * 4) as Array<{ id: string }>).map(row => String(row.id)))
          chosen = { space, vectorised }
          break
        }
        const validIds = new Set((this.db.prepare(`SELECT v.chunk_id AS id FROM kb_space_vectors v JOIN kb_chunks c ON c.id = v.chunk_id
          WHERE v.generation = ? AND v.dim = ? AND length(v.embedding) = ?`)
          .all(space.generation, space.vector_dimension, space.vector_dimension * 4) as Array<{ id: string }>).map(row => String(row.id)))
        const allRows = (this.db.prepare('SELECT chunk_id FROM kb_space_vectors WHERE generation = ?').all(space.generation) as Array<{ chunk_id: string }>).map(row => String(row.chunk_id))
        const removable = allRows.filter(id => !validIds.has(id))
        if (removable.length > 0) {
          const del = this.db.prepare('DELETE FROM kb_space_vectors WHERE generation = ? AND chunk_id = ?')
          for (const id of removable) del.run(space.generation, id)
        }
        if (validIds.size <= total) {
          chosen = { space, vectorised: validIds }
          break
        }
      }

      let space: SpaceRow
      let vectorised: Set<string>
      if (chosen) {
        space = chosen.space
        vectorised = chosen.vectorised
        if (space.status === 'inactive') {
          this.db.prepare(`UPDATE kb_embedding_spaces SET status = 'building' WHERE generation = ?`).run(space.generation)
          space = { ...space, status: 'building' }
        }
      } else {
        const generation = Math.max(0, ...spaces.map(item => item.generation)) + 1
        const createdAt = this.now()
        this.db.prepare('INSERT INTO kb_embedding_spaces (generation, model_fingerprint, distance_metric, vector_dimension, status, created_at, model_name) VALUES (?,?,?,?,?,?,?)')
          .run(generation, identity.modelFingerprint, identity.distanceMetric, probeDim, 'building', createdAt, modelName)
        space = {
          generation, model_fingerprint: identity.modelFingerprint, distance_metric: identity.distanceMetric,
          vector_dimension: probeDim, status: 'building', created_at: createdAt, model_name: modelName,
        }
        vectorised = new Set()
      }

      const missing = ids.filter(id => !vectorised.has(id))
      if (missing.length === 0) {
        if (space.status === 'active') this.completeSpace(space)
        else this.completeSpace(space)
        space = this.readSpaces().find(item => item.generation === space.generation) ?? space
        setMeta(this.db, KB_META_KEYS.rebuildGeneration, space.generation)
        return { space, total, missing: [] }
      }
      setMeta(this.db, KB_META_KEYS.rebuildGeneration, space.generation)
      return { space, total, missing }
    })
  }
}

export function createSqliteKnowledgeStore(options: SqliteKnowledgeStoreOptions): SqliteKnowledgeStore {
  return new SqliteKnowledgeStore(options)
}
