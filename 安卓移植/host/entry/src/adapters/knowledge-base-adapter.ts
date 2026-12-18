// SQLite-backed replacement for upstream `electron/knowledge-base.ts` (P2-7b).
//
// `electron/services/knowledge-base-loader.ts` keeps its lazy `import('../knowledge-base')`; the host-entry
// esbuild plugin redirects that specifier to this module. Every exported function keeps the upstream name and
// argument order, delegating storage/search/rebuild to `@pagekin/host-knowledge`
// (`createSqliteKnowledgeStore` over the currently-open project DB) while keeping upstream HTTP embedding
// (`createModelEmbedder` → bundled `electron/embedding.ts` generateEmbeddings), upstream rerank
// (`electron/rerank.ts` rankPassages via `captureKnowledge`), and `import_reference_documents` receipts.
import { createHash } from 'node:crypto'
import {
  chunkText,
  createModelEmbedder,
  embeddingSpaceFor,
  hashCanonicalChunkSet,
  hasRequiredApiKey,
  knowledgeQueryText,
  type KnowledgeCorpusKind,
  type KnowledgeEmbedder,
} from '@pagekin/host-knowledge'
import { normalizeEmbeddingOptions, type EmbeddingModel } from '../../../../../src/shared/embedding-options'
import type { EmbeddingProtocol } from '../../../../../src/shared/model-protocols'
import type { ImportRunExecutionAuthority } from '../../../../../src/shared/import-run'
import type { KnowledgeMaterialRole } from '../../../../../src/shared/knowledge-document-role'
import type { PlanningImportConflict, PlanningReplacement } from '../../../../../src/shared/planning-import'
import type { RerankConfig } from '../../../../../src/shared/rerank-config'
import { RERANK_CANDIDATE_COUNT, type KnowledgeRanking, type KnowledgeRankingFallback } from '../../../../../src/shared/knowledge-ranking'
import type { GenerationKnowledgeSnapshotV2 } from '../../../../../src/shared/generation-knowledge'
import { getProjectDb } from '../../../../../electron/database'
import { getProjectDataRoot } from '../../../../../electron/services/project-data-locator'
import { withKnowledgeSourceGate } from '../../../../../electron/services/knowledge-source-gate'
import { runKnowledgeFill } from '../../../../../electron/services/knowledge-fill'
import {
  knowledgeRebuildSettled,
  runKnowledgeRebuild,
  stopKnowledgeRebuild,
} from '../../../../../electron/services/knowledge-rebuild'
import { ImportRunRepository } from '../../../../../electron/repositories/import-run-repository'
import { rankPassages } from '../../../../../electron/rerank'
import type { KnowledgeRebuildResult } from '../../../../../electron/services/knowledge-rebuild'
import type { KnowledgeRequest } from '../../../../../electron/knowledge-base'
import {
  LEGACY_VECTOR_MIGRATION_BLOCKED,
  LegacyVectorMigrationBlockedError,
  createEmbedderForModel,
  createIdentityEmbedder,
  ensureKnowledgeMigration,
  getKnowledgeStore,
  knowledgeFailureDetails,
  type ConfiguredEmbedding,
} from './knowledge-store'
import {
  captureKnowledgePassages,
  freezeKnowledgeCandidates,
  recallKnowledgeCandidates,
} from './generation-knowledge-source-adapter'

export { LEGACY_VECTOR_MIGRATION_BLOCKED, LegacyVectorMigrationBlockedError }
export type { KnowledgeRequest }

export interface KnowledgeImportGuard {
  assertActive?: () => void
  signal?: AbortSignal
  configured?: () => ConfiguredEmbedding
}

// Exposed for tests/diagnostics: when the adapter module is first evaluated it registers a synchronous
// before-close hook that clears the store cache for the closing project DB (see knowledge-store.ts).
export function __knowledgeAdapterReady(): true { return true }

function stillConfigured(configured: () => ConfiguredEmbedding | null, fingerprint: string): ConfiguredEmbedding {
  const now = configured()
  if (!now || embeddingSpaceFor(now.protocol, now.model).modelFingerprint !== fingerprint) {
    throw new Error('EMBEDDING_SPACE_CHANGED')
  }
  return now
}

// ---------------------------------------------------------------------------------------------
// captureKnowledge (generation knowledge snapshot v2)
// ---------------------------------------------------------------------------------------------
export async function captureKnowledge({ projectPath, purpose, query, linkedChapters, embedding, rerank }: KnowledgeRequest): Promise<GenerationKnowledgeSnapshotV2> {
  ensureKnowledgeMigration(projectPath)
  const queryText = knowledgeQueryText(query)
  let queryVector: number[] | undefined
  if (embedding && hasRequiredApiKey(embedding.model) && queryText.trim()) {
    try {
      const embedder = createModelEmbedder({ protocol: embedding.protocol, model: embedding.model })
      const [vector] = await embedder.embed([queryText])
      if (vector && vector.length > 0) queryVector = vector
    } catch (error) {
      console.warn('[AI Novel KB] Writing query embedding failed; using full-text search', error instanceof Error ? error.message : error)
    }
  }
  const projectStorageRoot = getProjectDataRoot(projectPath)
  const search = {
    projectStorageRoot,
    query,
    chapterNumber: purpose.chapterNumber,
    linkedChapters,
    lanes: (purpose.kind === 'chapter-draft' ? ['author', 'history'] : ['author']) as Array<'author' | 'history'>,
    ...(queryVector && embedding ? { vector: { queryVector, embeddingSpace: embeddingSpaceFor(embedding.protocol, embedding.model) } } : {}),
  }
  const snapshot = (
    captured: Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'>,
    ranking: KnowledgeRanking,
  ): GenerationKnowledgeSnapshotV2 => ({
    version: 2,
    purpose: purpose.kind,
    chapterNumber: purpose.chapterNumber,
    query,
    outcome: { kind: 'searched' },
    ...captured,
    ranking,
  })
  const original = async (reason: KnowledgeRankingFallback) => {
    const captured = await withKnowledgeSourceGate(projectStorageRoot, () => captureKnowledgePassages(search))
    return snapshot(captured, { method: 'original', candidateCount: captured.passages.length, reason })
  }
  if (rerank.kind === 'none') return original(rerank.reason)
  const recalled = await withKnowledgeSourceGate(projectStorageRoot, () => recallKnowledgeCandidates(search))
  const { items, ranking } = await rankPassages(queryText, recalled.flatMap(lane => lane.candidates), rerank as RerankConfig, RERANK_CANDIDATE_COUNT)
  const frozen = await withKnowledgeSourceGate(projectStorageRoot, () => freezeKnowledgeCandidates(projectStorageRoot, recalled, items))
  return frozen ? snapshot(frozen, ranking) : original('source-changed')
}

// ---------------------------------------------------------------------------------------------
// Search / documents / copies
// ---------------------------------------------------------------------------------------------
export async function searchKnowledge(
  query: string,
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
) {
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  const embedder = createEmbedderForModel(protocol, model)
  return await store.search(query, { topK, excludedCorpusKinds: [...excludedCorpusKinds], embedder })
}

export async function searchKnowledgeFTS(
  query: string,
  projectPath: string,
  topK: number = 5,
  excludedCorpusKinds: readonly KnowledgeCorpusKind[] = [],
) {
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  return await store.searchKnowledgeFTS(query, { topK, excludedCorpusKinds: [...excludedCorpusKinds], embedder: null })
}

export async function listDocuments(projectPath: string) {
  ensureKnowledgeMigration(projectPath)
  return await getKnowledgeStore(projectPath).listDocuments()
}

export async function listStaleDocuments(projectPath: string): Promise<string[]> {
  ensureKnowledgeMigration(projectPath)
  return await getKnowledgeStore(projectPath).listStaleDocuments()
}

export async function readDocumentCopy(docId: string, projectPath: string) {
  ensureKnowledgeMigration(projectPath)
  return await getKnowledgeStore(projectPath).readDocumentCopy(docId)
}

export async function saveDocumentCopy(
  docId: string,
  content: string,
  expectedContentHash: string,
  projectPath: string,
  model: EmbeddingModel,
) {
  if (typeof content !== 'string' || typeof expectedContentHash !== 'string') {
    return { success: false, error: 'KNOWLEDGE_BASE_COPY_REQUEST_INVALID' }
  }
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  const { chunkSize, chunkOverlap } = normalizeEmbeddingOptions(model?.embeddingOptions)
  return await store.saveDocumentCopy(docId, content, expectedContentHash, { chunkSize, chunkOverlap })
}

export async function removeDocument(docId: string, projectPath: string): Promise<boolean> {
  ensureKnowledgeMigration(projectPath)
  return await getKnowledgeStore(projectPath).removeDocument(docId)
}

export async function clearKnowledgeBase(projectPath: string): Promise<boolean> {
  ensureKnowledgeMigration(projectPath)
  await stopKnowledgeRebuild(projectPath)
  const store = getKnowledgeStore(projectPath)
  store.requestStopRebuild()
  return await store.clearKnowledgeBase()
}

export async function getKnowledgeStats(projectPath: string): Promise<{
  documentCount: number
  totalChunks: number
  vectorDimension: number
}> {
  ensureKnowledgeMigration(projectPath)
  const stats = await getKnowledgeStore(projectPath).getKnowledgeStats()
  return { documentCount: stats.documentCount, totalChunks: stats.totalChunks, vectorDimension: stats.vectorDimension }
}

// ---------------------------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------------------------
type KnowledgeImportResult = {
  success: boolean
  docId?: string
  chunkCount?: number
  replaced?: string[]
  error?: string
  errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED
}

function usableModel(protocol: EmbeddingProtocol, model: EmbeddingModel): { embedder: KnowledgeEmbedder | null; chunkSize: number; chunkOverlap: number } {
  const { chunkSize, chunkOverlap } = normalizeEmbeddingOptions(model?.embeddingOptions)
  return { embedder: createEmbedderForModel(protocol, model), chunkSize, chunkOverlap }
}

export async function importText(
  text: string,
  fileName: string,
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
  materialRole: KnowledgeMaterialRole,
  options: KnowledgeImportGuard & { supersedes?: (document: import('@pagekin/host-knowledge').DocumentInfo) => boolean } = {},
): Promise<KnowledgeImportResult> {
  try {
    ensureKnowledgeMigration(projectPath)
    const store = getKnowledgeStore(projectPath)
    const { embedder, chunkSize, chunkOverlap } = usableModel(protocol, model)
    const result = await store.importText({
      text,
      fileName,
      materialRole,
      embedder,
      chunkSize,
      chunkOverlap,
      signal: options.signal,
      assertActive: options.assertActive,
      supersedes: options.supersedes,
    })
    if (!result.success) return { success: false, ...(result.error ? { error: result.error } : {}) }
    return { success: true, docId: result.docId, chunkCount: result.chunkCount, replaced: result.replaced ?? [] }
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

export async function planningImportConflicts(
  materials: ReadonlyArray<{ fileName: string; text: string }>,
  projectPath: string,
  linkedChapters: ReadonlyMap<string, number>,
): Promise<PlanningImportConflict[]> {
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  return store.planningImportConflicts(materials, linkedChapters)
}

export async function importPlanningMaterial(
  text: string,
  fileName: string,
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
  linkedChapters: ReadonlyMap<string, number>,
  replaces: readonly PlanningReplacement[],
  guard: KnowledgeImportGuard = {},
): Promise<KnowledgeImportResult> {
  try {
    ensureKnowledgeMigration(projectPath)
    const store = getKnowledgeStore(projectPath)
    const { embedder, chunkSize, chunkOverlap } = usableModel(protocol, model)
    const result = await store.importPlanningMaterial({
      text,
      fileName,
      linkedChapters,
      replaces: replaces.map(replacement => ({
        id: replacement.id,
        ...(typeof replacement.contentHash === 'string' ? { contentHash: replacement.contentHash } : {}),
      })),
      embedder,
      chunkSize,
      chunkOverlap,
      signal: guard.signal,
      assertActive: guard.assertActive,
    })
    if (!result.success) return { success: false, ...(result.error ? { error: result.error } : {}) }
    return { success: true, docId: result.docId, chunkCount: result.chunkCount, replaced: result.replaced ?? [] }
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

type ReferenceImportResult = {
  success: boolean
  docId?: string
  chunkCount?: number
  idempotent?: boolean
  error?: string
  errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED
}

interface ReferenceReceiptRow {
  document_id: string
  idempotency_key_hash: string
  content_hash: string
  chunk_set_hash: string
  expected_chunk_count: number
  corpus_kind: string
  state: 'prepared' | 'committed'
}

export async function importReferenceText(
  text: string,
  fileName: string,
  stableImportKey: string,
  chapterNumber: number,
  runId: string,
  executionAuthority: ImportRunExecutionAuthority,
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
): Promise<ReferenceImportResult> {
  try {
    const stableKey = String(stableImportKey ?? '').trim()
    if (!stableKey || stableKey.length > 512 || !/^[\w:.-]+$/u.test(stableKey)) {
      return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_KEY_INVALID' }
    }
    if (typeof text !== 'string' || !text.trim()) return { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' }
    const documentId = createHash('sha256').update(`reference-import:${stableKey}`, 'utf8').digest('hex')
    const assertAuthority = () => {
      const binding = ImportRunRepository.resolveReferenceImportAuthority(runId, executionAuthority, chapterNumber)
      if (binding.stableKey !== stableKey || binding.content !== text) {
        throw new Error('KNOWLEDGE_BASE_REFERENCE_AUTHORITY_MISMATCH')
      }
    }
    assertAuthority()
    ensureKnowledgeMigration(projectPath)
    const projectDb = getProjectDb()
    if (!projectDb) return { success: false, error: 'PROJECT_NOT_OPEN' }
    const { embedder, chunkSize, chunkOverlap } = usableModel(protocol, model)
    const chunks = chunkText(text, chunkSize, chunkOverlap)
    const contentHash = createHash('sha256').update(text, 'utf8').digest('hex')
    const chunkSetHash = hashCanonicalChunkSet(chunks)
    const keyHash = createHash('sha256').update(stableKey, 'utf8').digest('hex')

    const receipt = projectDb.prepare(`
      SELECT document_id, idempotency_key_hash, content_hash, chunk_set_hash,
             expected_chunk_count, corpus_kind, state
      FROM import_reference_documents
      WHERE document_id = ? OR idempotency_key_hash = ?
    `).get(documentId, keyHash) as ReferenceReceiptRow | undefined
    if (receipt && (
      receipt.document_id !== documentId
      || receipt.idempotency_key_hash !== keyHash
      || receipt.content_hash !== contentHash
      || receipt.chunk_set_hash !== chunkSetHash
      || Number(receipt.expected_chunk_count) !== chunks.length
      || receipt.corpus_kind !== 'reference'
    )) {
      return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT' }
    }
    if (!receipt) {
      assertAuthority()
      projectDb.prepare(`
        INSERT INTO import_reference_documents (
          document_id, idempotency_key_hash, content_hash, chunk_set_hash,
          expected_chunk_count, corpus_kind, state
        ) VALUES (?, ?, ?, ?, ?, 'reference', 'prepared')
      `).run(documentId, keyHash, contentHash, chunkSetHash, chunks.length)
    }

    const store = getKnowledgeStore(projectPath)
    const result = await store.importReferenceText({
      text,
      fileName,
      stableKey,
      chapterNumber,
      embedder,
      chunkSize,
      chunkOverlap,
    })
    if (!result.success) return { success: false, ...(result.error ? { error: result.error } : {}) }
    try {
      assertAuthority()
    } catch (error) {
      await store.removeDocument(documentId)
      throw error
    }
    const integrity = await store.getDocumentIntegrity(documentId)
    if (
      !integrity?.complete
      || integrity.corpusKind !== 'reference'
      || integrity.chunkCount !== chunks.length
      || integrity.chunkSetHash !== chunkSetHash
    ) {
      await store.removeDocument(documentId)
      return { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_VERIFY_FAILED' }
    }
    projectDb.prepare(`
      UPDATE import_reference_documents
      SET state = 'committed', updated_at = datetime('now')
      WHERE document_id = ?
    `).run(documentId)
    return { success: true, docId: documentId, chunkCount: chunks.length, idempotent: result.idempotent === true }
  } catch (error) {
    return { success: false, ...knowledgeFailureDetails(error) }
  }
}

// ---------------------------------------------------------------------------------------------
// Vector fill / rebuild
// ---------------------------------------------------------------------------------------------
export async function fillDocumentVectors(
  docId: string,
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
  guard: KnowledgeImportGuard = {},
): Promise<void> {
  if (!hasRequiredApiKey(model) || !model.baseUrl.trim()) return
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  const { chunkSize: _chunkSize, chunkOverlap: _chunkOverlap, embedder } = usableModel(protocol, model)
  if (!embedder) return
  const fingerprint = embeddingSpaceFor(protocol, model).modelFingerprint
  await runKnowledgeFill(projectPath, async stopped => {
    const signal = guard.signal ? AbortSignal.any([stopped, guard.signal]) : stopped
    const assertActive = () => {
      guard.assertActive?.()
      if (guard.configured) stillConfigured(guard.configured, fingerprint)
    }
    await knowledgeRebuildSettled(projectPath)
    assertActive()
    await store.fillDocumentVectors(docId, { embedder, batchSize: embedder.batchSize, signal, assertActive })
  })
}

export async function getVectorlessCount(
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
): Promise<{ count: number; resumable?: true }> {
  ensureKnowledgeMigration(projectPath)
  const store = getKnowledgeStore(projectPath)
  return store.getVectorlessCount(createIdentityEmbedder(protocol, model))
}

export async function backfillVectors(
  projectPath: string,
  protocol: EmbeddingProtocol,
  model: EmbeddingModel,
  configured: () => ConfiguredEmbedding | null = () => ({ protocol, model }),
): Promise<KnowledgeRebuildResult> {
  if (!hasRequiredApiKey(model) || !model.baseUrl.trim()) {
    return { success: false, processed: 0, failed: 0, error: 'EMBEDDING_MODEL_NOT_CONFIGURED' }
  }
  ensureKnowledgeMigration(projectPath)
  const space = embeddingSpaceFor(protocol, model)
  const currentEmbedder = (): KnowledgeEmbedder => {
    const now = stillConfigured(configured, space.modelFingerprint)
    return createModelEmbedder({ protocol: now.protocol, model: now.model })
  }
  return runKnowledgeRebuild(projectPath, space.modelFingerprint, async job => {
    const store = getKnowledgeStore(projectPath)
    const embedder = createModelEmbedder({ protocol, model })
    let total = -1
    let done = 0
    const onAbort = () => {
      try { store.requestStopRebuild() } catch { /* ignore */ }
    }
    if (job.signal.aborted) onAbort()
    else job.signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await store.backfillVectors(embedder, {
        configured: () => {
          try { return currentEmbedder() } catch { return null }
        },
        onProgress: (progress) => {
          if (progress.total !== total) {
            total = progress.total
            done = progress.done
            job.found(total, Math.max(0, total - done))
          } else if (progress.done > done) {
            const delta = progress.done - done
            done = progress.done
            job.wrote(delta)
          }
        },
      })
      if (job.signal.aborted && !job.stopped) {
        return { success: false, processed: result.processed, failed: result.failed, error: 'EMBEDDING_SPACE_CHANGED' }
      }
      if (job.stopped || result.stopped) {
        return { success: true, stopped: true as const, processed: result.processed, failed: result.failed }
      }
      if (result.success) return { success: true, processed: result.processed, failed: 0 }
      return { success: false, processed: result.processed, failed: result.failed, ...(result.error ? { error: result.error } : {}) }
    } catch (error) {
      if (job.stopped) return { success: true, stopped: true as const, processed: 0, failed: 0 }
      return { success: false, processed: 0, failed: 0, ...knowledgeFailureDetails(error) }
    } finally {
      job.signal.removeEventListener('abort', onAbort)
    }
  })
}
