// Public types for @pagekin/host-knowledge (P2-7).
// Shapes mirror upstream `electron/vector-store.ts` / `electron/knowledge-base.ts` / `src/shared/knowledge-*`
// with additive fields (sourceType/chapter/revision/hits metadata) needed by the SQLite replacement.

export type KnowledgeCorpusKind = 'reference' | 'project-knowledge' | 'unknown'
export type KnowledgeMaterialRole = 'author-material' | 'finalized-chapter'
export type KnowledgeDocumentRole = KnowledgeMaterialRole | 'reference'

/**
 * Classification used by the SQLite schema (superset of upstream corpusKind + materialRole):
 *  - finalized: finalized chapter prose (`materialRole: 'finalized-chapter'`, `corpusKind: 'project-knowledge'`)
 *  - planning : author planning material (`materialRole: 'author-material'`, `corpusKind: 'project-knowledge'`)
 *  - reference: a reference document imported as plain text (`corpusKind: 'reference'`, no material role)
 *  - split    : a book-split reference import keyed by a stable reference id (`importReferenceText` upstream)
 *  - legacy   : raw chunks with no metadata (`corpusKind: 'unknown'`)
 */
export type KnowledgeSourceType = 'finalized' | 'planning' | 'reference' | 'split' | 'legacy'
export type KnowledgeLane = 'author' | 'history'
export type VectorState = 'embedded' | 'pending'
export type EmbeddingSpaceStatus = 'active' | 'building' | 'inactive'
export type CopyIndexStatus = 'current' | 'stale' | 'unavailable'

// ---------------------------------------------------------------------------------------------
// Database surface (compatible with better-sqlite3 and @pagekin/host-sqlite dist/index.mjs)
// ---------------------------------------------------------------------------------------------

export interface KnowledgeRunResult {
  changes: number
  lastInsertRowid: number | bigint
}

export interface KnowledgeStatement {
  run(...params: unknown[]): KnowledgeRunResult
  get(...params: unknown[]): unknown
  all(...params: unknown[]): Record<string, unknown>[]
  iterate?(...params: unknown[]): Iterable<Record<string, unknown>>
}

export interface KnowledgeDatabase {
  exec(sql: string): unknown
  prepare(sql: string): KnowledgeStatement
  transaction?<F extends (...args: any[]) => any>(fn: F): (...args: Parameters<F>) => ReturnType<F>
}

// ---------------------------------------------------------------------------------------------
// Embedding / rerank hooks
// ---------------------------------------------------------------------------------------------

export interface EmbeddingOptions {
  chunkSize: number
  chunkOverlap: number
  batchSize: number
}

export interface EmbeddingModel {
  provider: string
  baseUrl: string
  apiKey: string
  modelName?: string
  embeddingOptions?: Partial<EmbeddingOptions> | null
}

export interface EmbeddingSpaceIdentity {
  modelFingerprint?: string
  distanceMetric?: string
}

export interface KnownEmbeddingSpace {
  modelFingerprint: string
  distanceMetric: string
}

export interface EmbeddingVectors {
  vectors: number[][]
  embeddingSpace: KnownEmbeddingSpace
}

export interface KnowledgeEmbedder {
  /** Same identity string as upstream `embeddingSpaceFor(protocol, model).modelFingerprint`. */
  modelFingerprint: string
  /** Defaults to 'l2' (upstream default). Ranking is always cosine similarity. */
  distanceMetric?: string
  modelName?: string
  /** Optional expected dimension. When omitted the dimension is learned from actual responses. */
  dimension?: number
  chunkSize?: number
  chunkOverlap?: number
  /** Batch size used by rebuild/fill. Defaults to 50 (upstream max). */
  batchSize?: number
  /** Optional "model currently configured" probe (e.g. API key present). */
  configured?: () => boolean
  embed(texts: string[], options?: { signal?: AbortSignal }): Promise<number[][]> | number[][]
}

export type RerankFailure = 'timeout' | 'request-failed' | 'http-error' | 'invalid-response'

export interface RerankEndpoint {
  baseUrl: string
  apiKey: string
  modelName: string
}

/**
 * Injected rerank hook. Receives the query and the recalled hits (ordered by base ranking) and returns
 * hits in the new order (or a list of indices). Any thrown error falls back to the original order.
 */
export type KnowledgeReranker = (
  query: string,
  hits: KnowledgeSearchHit[],
  topK: number,
) => Promise<KnowledgeSearchHit[]> | KnowledgeSearchHit[]

// ---------------------------------------------------------------------------------------------
// Documents / chunks / copies
// ---------------------------------------------------------------------------------------------

export interface KnowledgeCopy {
  content: string
  indexedHash: string
  edited: boolean
  indexDirty: boolean
}

export interface KnowledgeCopyView {
  available: boolean
  content?: string
  contentHash?: string
  edited?: boolean
  indexStatus: CopyIndexStatus
}

export interface DocumentInfo {
  [key: string]: unknown
  id: string
  fileName: string
  title: string
  importedAt: string
  updatedAt: string
  chunkCount: number
  /** `knowledge-copy:<docId>` when a copy is stored, otherwise the original file path or ''. */
  filePath: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  sourceType: KnowledgeSourceType
  sourceRef?: string
  chapterNumber?: number
  chapterTitle?: string
  revision: number
  contentHash?: string
  hasCopy: boolean
  copyEdited?: boolean
  copyIndexStatus: CopyIndexStatus
  /** True when the stored copy is stale (edited/unindexed/hash or revision mismatch). */
  stale: boolean
}

export interface DocumentStatus {
  docId: string
  exists: boolean
  stale: boolean
  copyStale: boolean
  vectorStale: boolean
  copyIndexStatus: CopyIndexStatus
  reasons: string[]
  embeddingModel?: string
  targetFingerprint?: string
  targetGeneration?: number | null
  targetStatus?: EmbeddingSpaceStatus | null
  missingVectors: number
  totalChunks: number
}

export interface ChunkInfo {
  id: string
  documentId: string
  ordinal: number
  text: string
  charCount: number
  tokenEstimate: number
  embeddingModel: string | null
  dim: number | null
  vectorState: VectorState
  createdAt: string
}

export interface ChunkText {
  id: string
  text: string
}

export interface EmbeddedChunk {
  id: string
  vector: number[]
}

export interface KnowledgeEmbeddingSpace {
  generation: number
  tableName: string
  modelFingerprint: string
  vectorDimension: number
  distanceMetric: string
  status: EmbeddingSpaceStatus
  createdAt: string
}

export interface KnowledgeEmbeddingRegistry {
  version: 1
  activeGeneration: number | null
  spaces: KnowledgeEmbeddingSpace[]
}

export type IncrementalEmbeddingPlan = { mode: 'text-only' } | { mode: 'embed'; vectorDimension?: number }

export interface DocumentIntegrity {
  docId: string
  corpusKind: KnowledgeCorpusKind
  chunkCount: number
  chunkSetHash: string
  complete: boolean
  embeddingGenerations: Array<{
    generation: number | null
    tableName: string
    status: EmbeddingSpaceStatus | 'unregistered'
    chunkCount: number
    complete: boolean
  }>
}

export interface KnowledgeStats {
  documentCount: number
  totalChunks: number
  vectorDimension: number
  embeddedChunks: number
  vectorlessCount: number
  activeGeneration: number | null
  activeModelFingerprint: string | null
  indexVersion: number
}

export interface UnindexedChunks {
  count: number
  resumable?: true
}

// ---------------------------------------------------------------------------------------------
// Import / CRUD inputs
// ---------------------------------------------------------------------------------------------

export interface AddChunksOptions {
  embedding?: EmbeddingVectors
  filePath?: string
  title?: string
  chapterNumber?: number
  chapterTitle?: string
  corpusKind?: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  sourceType?: KnowledgeSourceType
  sourceRef?: string
  revision?: number
  contentHash?: string
  copy?: KnowledgeCopy
  supersedes?: (document: DocumentInfo) => boolean
}

export interface AddChunksResult {
  success: boolean
  chunkCount: number
  removed?: string[]
  error?: string
}

export interface KnowledgeImportGuard {
  signal?: AbortSignal
  assertActive?: () => void
}

export interface ImportTextInput extends KnowledgeImportGuard {
  text: string
  fileName: string
  title?: string
  sourceType?: KnowledgeSourceType
  materialRole?: KnowledgeMaterialRole
  corpusKind?: KnowledgeCorpusKind
  chapterNumber?: number
  chapterTitle?: string
  sourceRef?: string
  /** Explicit document id ("引用 id"); defaults to a random UUID. */
  docId?: string
  revision?: number
  chunkSize?: number
  chunkOverlap?: number
  /** false forces text-only import (no embedding request). */
  embed?: boolean
  embedder?: KnowledgeEmbedder | null
  writeCopy?: boolean
  supersedes?: (document: DocumentInfo) => boolean
}

export interface KnowledgeImportResult {
  success: boolean
  docId?: string
  chunkCount?: number
  replaced?: string[]
  idempotent?: boolean
  error?: string
}

export interface ReferenceImportInput extends KnowledgeImportGuard {
  text: string
  fileName: string
  /** Stable reference id (<=512 chars, [\w:.-]). Document id = sha256('reference-import:' + stableKey). */
  stableKey: string
  chapterNumber?: number
  chapterTitle?: string
  embedder?: KnowledgeEmbedder | null
  chunkSize?: number
  chunkOverlap?: number
  embed?: boolean
}

export interface PlanningReplacement {
  id: string
  contentHash?: string
}

export interface PlanningConflictDocument {
  id: string
  contentHash: string | null
  importedAt: string
  edited: boolean
}

export interface PlanningImportConflict {
  materialIndex: number
  fileName: string
  documents: PlanningConflictDocument[]
}

export interface ImportPlanningMaterialInput extends KnowledgeImportGuard {
  text: string
  fileName: string
  linkedChapters?: ReadonlyMap<string, number> | Record<string, number>
  replaces?: readonly PlanningReplacement[]
  title?: string
  embedder?: KnowledgeEmbedder | null
  chunkSize?: number
  chunkOverlap?: number
  embed?: boolean
}

export interface ReplaceChunksResult {
  success: boolean
  chunkCount: number
  error?: string
}

export interface SaveCopyResult {
  success: boolean
  error?: string
  copy?: KnowledgeCopyView
  searchError?: string
}

export interface DocumentListFilters {
  sourceTypes?: readonly KnowledgeSourceType[]
  excludeSourceTypes?: readonly KnowledgeSourceType[]
  corpusKinds?: readonly KnowledgeCorpusKind[]
  excludeCorpusKinds?: readonly KnowledgeCorpusKind[]
  materialRoles?: readonly (KnowledgeMaterialRole | null)[]
  documentIds?: readonly string[]
  beforeChapter?: number
  lanes?: readonly KnowledgeLane[]
  chapterNumber?: number
  linkedChapters?: ReadonlyMap<string, number> | Record<string, number>
  roles?: readonly KnowledgeDocumentRole[]
}

export interface StaleDocumentOptions {
  /** Also report documents whose chunks lack vectors for the current embedding space (model/dimension change). */
  includeVectorStale?: boolean
  embedder?: KnowledgeEmbedder | null
}

// ---------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------

export interface KnowledgeSearchFilters extends DocumentListFilters {
  excludeDocumentIds?: readonly string[]
}

export interface KnowledgeSearchOptions {
  topK?: number
  /** Explicit query vector + embedding space identity (overrides the injected embedder for the query). */
  queryVector?: number[]
  embeddingSpace?: EmbeddingSpaceIdentity
  filters?: KnowledgeSearchFilters
  /** Upstream `excludedCorpusKinds` argument (merged with filters.excludeCorpusKinds). */
  excludedCorpusKinds?: readonly KnowledgeCorpusKind[]
  /** 'hybrid' (default; vector when available + FTS fused), 'fts' (words only), 'vector' (vector only). */
  mode?: 'hybrid' | 'fts' | 'vector'
  embedder?: KnowledgeEmbedder | null
  /** false disables the injected reranker for this call. */
  rerank?: boolean
  reranker?: KnowledgeReranker | null
  /** Candidate recall count before rerank; defaults to 40 when reranking (upstream RERANK_CANDIDATE_COUNT). */
  rerankCandidates?: number
}

export interface KnowledgeHitMetadata {
  title: string
  fileName: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  sourceType: KnowledgeSourceType
  sourceRef?: string
  chapterNumber?: number
  chapterTitle?: string
  revision: number
}

export interface KnowledgeSearchHit {
  // upstream SearchResult fields
  text: string
  score: number
  fileName: string
  docId: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  // additive identification / metadata (task: documentId/chunk/score/metadata/quote)
  documentId: string
  chunkId: string
  chunkIndex: number
  ordinal: number
  totalChunks: number
  quote: string
  metadata: KnowledgeHitMetadata
  title: string
  sourceType: KnowledgeSourceType
  sourceRef?: string
  chapterNumber?: number
  chapterTitle?: string
  revision: number
  role?: KnowledgeDocumentRole
  similarity?: number
  matchedBy?: 'meaning' | 'words' | 'both'
  ranking?: 'vector' | 'fts' | 'fused'
  rerankFallback?: RerankFailure
}

// ---------------------------------------------------------------------------------------------
// Rebuild / backfill / progress
// ---------------------------------------------------------------------------------------------

export interface KnowledgeRebuildResult {
  success: boolean
  processed: number
  failed: number
  stopped?: true
  error?: string
}

export interface RebuildProgress {
  status: 'idle' | 'running' | 'stopped' | 'completed' | 'failed'
  generation: number | null
  modelFingerprint: string | null
  total: number
  done: number
  processed: number
  failed: number
  stopRequested: boolean
  startedAt?: string
  updatedAt?: string
  error?: string
}

export interface ProcessPendingOptions extends KnowledgeImportGuard {
  embedder?: KnowledgeEmbedder | null
  /** Maximum number of chunks to embed in this call (default unlimited). */
  limit?: number
  /** Chunks per embedder request (default embedder.batchSize ?? 50). */
  batchSize?: number
  onProgress?: (progress: RebuildProgress) => void
}

export interface ProcessPendingResult {
  processed: number
  failed: number
  remaining: number
  total: number
  done: number
  generation: number | null
  spaceStatus: EmbeddingSpaceStatus | null
  activated: boolean
  stopped?: true
  status: 'idle' | 'pending' | 'running' | 'completed' | 'stopped' | 'failed'
  error?: string
}

export interface BackfillOptions {
  batchSize?: number
  signal?: AbortSignal
  configured?: () => KnowledgeEmbedder | null | undefined
  onProgress?: (progress: RebuildProgress) => void
}

export interface FillDocumentVectorsResult {
  processed: number
  remaining: number
  chunkCount: number
  error?: string
}

export interface EmbeddingProbe {
  chunk: { id: string; text: string }
  total: number
  missing: number
}

export interface VectorCacheStats {
  cached: boolean
  generation: number | null
  fingerprint: string | null
  dim: number
  rows: number
  bytes: number
  indexVersion: number | null
}

// ---------------------------------------------------------------------------------------------
// Portable knowledge snapshot (P2-8b: archive export/restore, upstream-compatible document/chunk format)
// ---------------------------------------------------------------------------------------------

export interface PortableKnowledgeChunk {
  chunkIndex: number
  text: string
}

export interface PortableKnowledgeDocument {
  docId: string
  fileName: string
  corpusKind: KnowledgeCorpusKind
  materialRole?: KnowledgeMaterialRole
  chunks: PortableKnowledgeChunk[]
  copy?: KnowledgeCopy
}

/** Upstream `portable-knowledge-source.json` shape (version 1, strict keys). */
export interface PortableKnowledgeSnapshot {
  version: 1
  documents: PortableKnowledgeDocument[]
}

/** Embedding space identity stored with the optional Android vector sidecar (`temp/portable-knowledge-vectors.json`). */
export interface PortableKnowledgeEmbeddingSpace {
  modelFingerprint: string
  distanceMetric: string
  vectorDimension: number
  modelName: string
}

/** Float32 little-endian vector encoded as canonical base64 (dimension * 4 bytes). */
export interface PortableKnowledgeVectorEntry {
  chunkIndex: number
  f32: string
}

export interface PortableKnowledgeVectorMetadata {
  title: string
  sourceType: KnowledgeSourceType
  sourceRef?: string
  chapterNumber?: number
  chapterTitle?: string
  revision: number
  contentHash?: string
}

export interface PortableKnowledgeVectorDocument {
  docId: string
  metadata: PortableKnowledgeVectorMetadata
  vectors: PortableKnowledgeVectorEntry[]
}

/**
 * Optional vector/metadata sidecar accompanying `portable-knowledge-source.json`. Desktop releases ignore it
 * (stored under `.ai-novel/temp/` on restore, which upstream treats as omitted temp storage).
 */
export interface HostPortableKnowledgeVectors {
  version: 1
  embeddingSpace: PortableKnowledgeEmbeddingSpace | null
  documents: PortableKnowledgeVectorDocument[]
}

/** Optional target embedding-space gate: vectors are reused only when fingerprint/distance/dimension match. */
export interface ExpectedEmbeddingSpace {
  modelFingerprint: string
  distanceMetric?: string
  vectorDimension?: number
}

export interface PortableKnowledgeStats {
  documents: number
  chunks: number
  vectorChunks: number
  hasVectors: boolean
}

export interface PortableKnowledgeExportResult {
  snapshot: PortableKnowledgeSnapshot
  vectors: HostPortableKnowledgeVectors
  stats: PortableKnowledgeStats
}

export interface PortableKnowledgeImportOutcome {
  documents: number
  chunks: number
  vectorChunks: number
  vectorState: 'reused' | 'pending' | 'none'
  embeddingSpace: PortableKnowledgeEmbeddingSpace | null
}
