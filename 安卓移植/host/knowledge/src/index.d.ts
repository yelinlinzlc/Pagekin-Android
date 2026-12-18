// Public type declarations for @pagekin/host-knowledge (P2-7).
import type {
  BackfillOptions,
  ChunkInfo,
  DocumentInfo,
  DocumentIntegrity,
  DocumentListFilters,
  DocumentStatus,
  EmbeddingModel,
  EmbeddingProbe,
  EmbeddingSpaceIdentity,
  FillDocumentVectorsResult,
  ImportPlanningMaterialInput,
  ImportTextInput,
  IncrementalEmbeddingPlan,
  KnowledgeCopyView,
  KnowledgeDatabase,
  KnowledgeEmbedder,
  KnowledgeEmbeddingRegistry,
  KnowledgeImportResult,
  KnowledgeRebuildResult,
  KnowledgeReranker,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeStats,
  KnowledgeStatement,
  PlanningImportConflict,
  ProcessPendingOptions,
  ProcessPendingResult,
  RebuildProgress,
  ReferenceImportInput,
  ReplaceChunksResult,
  SaveCopyResult,
  StaleDocumentOptions,
  UnindexedChunks,
  VectorCacheStats,
  KnowledgeCorpusKind,
  KnowledgeDocumentRole,
  KnowledgeLane,
  KnowledgeMaterialRole,
  KnowledgeQuery,
  KnowledgeQueryField,
  KnownEmbeddingSpace,
  EmbeddingVectors,
  RerankFailure,
} from './types'

export * from './types'

// ---- store ----
export declare const KNOWLEDGE_COPY_MARKER: 'knowledge-copy:'
export declare const KB_SCHEMA_VERSION: 1
export declare function sha256Hex(text: string): string
export declare function hashCanonicalChunkSet(chunks: readonly string[]): string
export declare function knowledgeCopyIndexed(copy: import('./types').KnowledgeCopy): boolean
export declare function parseChapterMetaFromFileName(fileName: string): { chapterNumber?: number; chapterTitle?: string } | undefined
export declare function resolveTaxonomy(input: {
  sourceType?: import('./types').KnowledgeSourceType
  materialRole?: KnowledgeMaterialRole
  corpusKind?: KnowledgeCorpusKind
}): { sourceType: import('./types').KnowledgeSourceType; materialRole?: KnowledgeMaterialRole; corpusKind: KnowledgeCorpusKind }

export interface SqliteKnowledgeStoreOptions {
  db: KnowledgeDatabase
  embedder?: KnowledgeEmbedder | null
  reranker?: KnowledgeReranker | null
  now?: () => string
  newId?: () => string
  autoSchema?: boolean
}

export declare class SqliteKnowledgeStore {
  readonly db: KnowledgeDatabase
  constructor(options: SqliteKnowledgeStoreOptions)
  ensureSchema(): void
  close(): void
  setEmbedder(embedder: KnowledgeEmbedder | null | undefined): void
  getEmbedder(): KnowledgeEmbedder | null
  setReranker(reranker: KnowledgeReranker | null | undefined): void
  getReranker(): KnowledgeReranker | null
  clearVectorCache(): void
  getVectorCacheStats(): VectorCacheStats
  onProgress(listener: (progress: RebuildProgress) => void): () => void
  getEmbeddingSpaces(): KnowledgeEmbeddingRegistry
  getKnowledgeStats(): Promise<KnowledgeStats>
  getVectorlessCount(embedder?: KnowledgeEmbedder | null): UnindexedChunks
  planIncrementalEmbedding(embedder?: KnowledgeEmbedder | null): IncrementalEmbeddingPlan
  getEmbeddingProbe(embedder?: KnowledgeEmbedder | null): EmbeddingProbe | undefined
  addChunks(docId: string, fileName: string, chunks: string[], options?: import('./types').AddChunksOptions): Promise<import('./types').AddChunksResult>
  importText(input: ImportTextInput): Promise<KnowledgeImportResult>
  importReferenceText(input: ReferenceImportInput): Promise<KnowledgeImportResult>
  planningImportConflicts(
    materials: ReadonlyArray<{ fileName: string; text: string }>,
    linkedChapters?: ReadonlyMap<string, number> | Record<string, number>,
  ): PlanningImportConflict[]
  importPlanningMaterial(input: ImportPlanningMaterialInput): Promise<KnowledgeImportResult>
  readDocumentCopy(docId: string): Promise<KnowledgeCopyView>
  replaceDocumentChunks(docId: string, chunks: string[], options?: { copy?: import('./types').KnowledgeCopy }): Promise<ReplaceChunksResult>
  saveDocumentCopy(
    docId: string,
    content: string,
    expectedContentHash: string,
    options?: { embedder?: KnowledgeEmbedder | null; chunkSize?: number; chunkOverlap?: number },
  ): Promise<SaveCopyResult>
  removeDocument(docId: string): Promise<boolean>
  clearKnowledgeBase(): Promise<boolean>
  listDocuments(filters?: DocumentListFilters): Promise<DocumentInfo[]>
  getDocument(docId: string): Promise<DocumentInfo | null>
  getChunks(docId: string): Promise<ChunkInfo[]>
  hashCanonicalChunkSet(chunks: readonly string[]): Promise<string>
  getDocumentIntegrity(docId: string): Promise<DocumentIntegrity | null>
  getDocumentStatus(docId: string, options?: { embedder?: KnowledgeEmbedder | null }): Promise<DocumentStatus>
  listStaleDocuments(options?: StaleDocumentOptions): Promise<string[]>
  search(query: string, options?: KnowledgeSearchOptions): Promise<KnowledgeSearchHit[]>
  searchKnowledgeFTS(query: string, options?: Omit<KnowledgeSearchOptions, 'mode'>): Promise<KnowledgeSearchHit[]>
  fillDocumentVectors(
    docId: string,
    options?: { embedder?: KnowledgeEmbedder | null; batchSize?: number; signal?: AbortSignal; assertActive?: () => void },
  ): Promise<FillDocumentVectorsResult>
  getRebuildProgress(): RebuildProgress
  requestStopRebuild(): void
  stopRebuild(): Promise<void>
  processPending(options?: ProcessPendingOptions): Promise<ProcessPendingResult>
  backfillVectors(embedderArg?: KnowledgeEmbedder | null, options?: BackfillOptions): Promise<KnowledgeRebuildResult>
}

export declare function createSqliteKnowledgeStore(options: SqliteKnowledgeStoreOptions): SqliteKnowledgeStore

// ---- schema ----
export declare const KB_TABLES: readonly ['kb_documents', 'kb_chunks', 'kb_embedding_spaces', 'kb_space_vectors', 'kb_meta']
export declare const KB_META_KEYS: Readonly<Record<string, string>>
export declare const KB_SCHEMA_SQL: string
export declare const KB_META_DEFAULTS: Readonly<Record<string, string>>
export declare function ensureKnowledgeSchema(db: KnowledgeDatabase): void
export declare function getMeta(db: KnowledgeDatabase, key: string, fallback?: string): string
export declare function getMetaInt(db: KnowledgeDatabase, key: string, fallback?: number): number
export declare function setMeta(db: KnowledgeDatabase, key: string, value: string | number | null | undefined): void
export declare function getAllMeta(db: KnowledgeDatabase): Record<string, string>

// ---- embedder ----
export declare const DEFAULT_DISTANCE_METRIC: 'l2'
export declare function embeddingSpaceFor(protocol: 'openai' | 'gemini', model: Pick<EmbeddingModel, 'baseUrl' | 'modelName'>): KnownEmbeddingSpace
export declare function normalizeIdentity(identity: EmbeddingSpaceIdentity): KnownEmbeddingSpace
export declare function embedderIdentity(embedder: KnowledgeEmbedder): KnownEmbeddingSpace
export declare function isEmbedderConfigured(embedder: KnowledgeEmbedder | null | undefined): boolean
export interface VectorValidation { vectors?: number[][]; dimension?: number; error?: string }
export declare function validateVectorsForChunks(chunks: readonly unknown[], vectors: unknown): VectorValidation
export declare function usableVectors(texts: readonly string[], vectors: unknown, dimension?: number): number[][]
export interface CreateModelEmbedderInput {
  protocol: 'openai' | 'gemini'
  model: EmbeddingModel
  generate?: (
    texts: string[],
    protocol: 'openai' | 'gemini',
    model: { baseUrl: string; apiKey: string; modelName?: string },
    configuredBatchSize?: number,
    assertActive?: () => void,
    signal?: AbortSignal,
  ) => Promise<number[][]>
  configured?: () => boolean
}
export declare function createModelEmbedder(input: CreateModelEmbedderInput): KnowledgeEmbedder

// ---- vector math ----
export declare function encodeVector(vector: ArrayLike<number>): Uint8Array
export declare function decodeVector(blob: Uint8Array | ArrayBuffer | ArrayBufferView, dim?: number): Float32Array
export declare function readVectorInto(blob: Uint8Array | ArrayBuffer | ArrayBufferView, dim: number, target: Float32Array, targetOffset: number): boolean
export declare function vectorNorm(vector: ArrayLike<number>): number
export declare function cosineSimilarity(left: ArrayLike<number>, right: ArrayLike<number>): number
export declare function scoreFromCosine(cosine: number): number
export interface VectorMatrix { matrix: Float32Array; invNorms: Float32Array; dim: number; count: number }
export interface ScoredIndex { index: number; cosine: number }
export declare class TopK {
  constructor(k: number, ids?: readonly string[])
  offer(index: number, cosine: number): void
  readonly length: number
  result(): ScoredIndex[]
}
export declare function normalizeQuery(query: ArrayLike<number>, dim: number): { query: Float32Array; invNorm: number }
export declare function scanTopK(
  data: VectorMatrix,
  query: Float32Array,
  queryInvNorm: number,
  k: number,
  candidates?: ArrayLike<number> | null,
  ids?: readonly string[],
): ScoredIndex[]

// ---- word search ----
export interface WordRowLike { text: string; fileName: string }
export interface RankedWord<T> { row: T; score: number }
export declare function queryTerms(query: string): string[]
export declare function codePointLength(text: string): number
export declare function rankWordRows<T extends WordRowLike>(rows: readonly T[], terms: readonly string[], totalRows: number): Array<RankedWord<T>>
export declare function distinctWordRows<T extends WordRowLike>(ranked: readonly RankedWord<T>[]): Array<RankedWord<T>>

// ---- rerank ----
export declare const RERANK_CANDIDATE_COUNT: 40
export declare class RerankError extends Error {
  readonly reason: RerankFailure
  readonly reply?: { status: number; body: string }
  constructor(reason: RerankFailure, options?: ErrorOptions, reply?: { status: number; body: string })
}
export declare function isRerankFailure(reason: unknown): reason is RerankFailure
export declare function rerankRecallCount(hasReranker: boolean, limit: number): number
export declare function rerankUrl(baseUrl: string): string
export declare function parseRerankOrder(body: unknown, documentCount: number, topN: number): number[]
export interface HttpRerankerOptions { fetchImpl?: typeof fetch; timeoutMs?: number }
export declare function createHttpReranker(endpoint: import('./types').RerankEndpoint, options?: HttpRerankerOptions): KnowledgeReranker
export interface RerankOutcome {
  hits: KnowledgeSearchHit[]
  method: 'rerank' | 'original'
  candidateCount: number
  reason?: RerankFailure
}
export declare function applyReranker(reranker: KnowledgeReranker, query: string, hits: readonly KnowledgeSearchHit[], topK: number): Promise<RerankOutcome>

// ---- portable knowledge snapshot (P2-8b) ----
export declare function parsePortableKnowledgeSnapshot(value: unknown): import('./types').PortableKnowledgeSnapshot
export declare function serializePortableKnowledgeSnapshot(snapshot: import('./types').PortableKnowledgeSnapshot): Buffer
export declare function parseHostPortableKnowledgeVectors(
  value: unknown,
  snapshot?: import('./types').PortableKnowledgeSnapshot,
): import('./types').HostPortableKnowledgeVectors
export declare function serializeHostPortableKnowledgeVectors(value: import('./types').HostPortableKnowledgeVectors): Buffer
export declare function exportPortableKnowledge(store: SqliteKnowledgeStore): import('./types').PortableKnowledgeExportResult
export declare function importPortableKnowledge(
  store: SqliteKnowledgeStore,
  value: unknown,
  vectorsValue?: unknown,
  options?: { expectedEmbeddingSpace?: import('./types').ExpectedEmbeddingSpace },
): Promise<import('./types').PortableKnowledgeImportOutcome>

// ---- upstream pure modules bundled in dist ----
export declare function chunkText(text: string, maxChars?: number, overlap?: number): string[]
export declare function textKnowledgeQuery(text: string): KnowledgeQuery
export declare function knowledgeQueryText(query: KnowledgeQuery): string
export declare function knowledgeTerms(query: KnowledgeQuery): string[]
export declare function writingKnowledgeQuery(chapter: {
  knowledgeQueryHint?: string
  title: string
  keyEvents: string
  characters: readonly string[]
}): KnowledgeQuery
export declare const RECIPROCAL_RANK_K: number
export declare function fuseRecall<T>(meaning: readonly T[], words: readonly T[], identity: (item: T) => string): T[]
export declare const KNOWLEDGE_MATERIAL_ROLES: readonly KnowledgeMaterialRole[]
export declare function isKnowledgeMaterialRole(value: unknown): value is KnowledgeMaterialRole
export declare function knowledgeDocumentRole(
  document: { id: string; corpusKind: KnowledgeCorpusKind; materialRole?: KnowledgeMaterialRole | null },
  linkedChapters: ReadonlyMap<string, number>,
): KnowledgeDocumentRole
export declare function knowledgeLaneOf(
  document: { id: string; corpusKind: KnowledgeCorpusKind; materialRole?: KnowledgeMaterialRole | null },
  linkedChapters: ReadonlyMap<string, number>,
  chapterNumber: number,
): KnowledgeLane | null
export declare function hasRequiredApiKey(model: { provider: string; baseUrl: string; apiKey: string }): boolean
export declare function knowledgeFailureCode(error: unknown): string
