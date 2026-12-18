// Public entry for @pagekin/host-knowledge (P2-7: LanceDB -> SQLite + in-process retrieval).
export {
  createSqliteKnowledgeStore,
  SqliteKnowledgeStore,
  KNOWLEDGE_COPY_MARKER,
  KB_SCHEMA_VERSION,
  sha256Hex,
  hashCanonicalChunkSet,
  knowledgeCopyIndexed,
  parseChapterMetaFromFileName,
  resolveTaxonomy,
} from './store'
export type { SqliteKnowledgeStoreOptions } from './store'

export {
  ensureKnowledgeSchema,
  KB_TABLES,
  KB_META_KEYS,
  KB_SCHEMA_SQL,
  KB_META_DEFAULTS,
  getAllMeta,
  getMeta,
  getMetaInt,
  setMeta,
} from './schema'

export {
  embeddingSpaceFor,
  normalizeIdentity,
  embedderIdentity,
  isEmbedderConfigured,
  validateVectorsForChunks,
  usableVectors,
  createModelEmbedder,
  DEFAULT_DISTANCE_METRIC,
} from './embedder'
export type { CreateModelEmbedderInput, VectorValidation } from './embedder'

export {
  encodeVector,
  decodeVector,
  readVectorInto,
  vectorNorm,
  cosineSimilarity,
  scoreFromCosine,
  scanTopK,
  normalizeQuery,
  TopK,
} from './vector'
export type { VectorMatrix, ScoredIndex } from './vector'

export { queryTerms, rankWordRows, distinctWordRows, codePointLength } from './word-search'
export type { RankedWord, WordRowLike } from './word-search'

export {
  RERANK_CANDIDATE_COUNT,
  RerankError,
  createHttpReranker,
  applyReranker,
  parseRerankOrder,
  rerankRecallCount,
  rerankUrl,
  isRerankFailure,
} from './rerank'
export type { HttpRerankerOptions, RerankOutcome } from './rerank'

// Re-exported upstream pure modules (same code bundled into dist via esbuild aliases).
// P2-8b portable knowledge snapshot (archive export/restore format + optional vector sidecar).
export {
  parsePortableKnowledgeSnapshot,
  serializePortableKnowledgeSnapshot,
  parseHostPortableKnowledgeVectors,
  serializeHostPortableKnowledgeVectors,
  exportPortableKnowledge,
  importPortableKnowledge,
} from './portable'

export { chunkText } from '@upstream/embedding'
export { knowledgeTerms, textKnowledgeQuery, writingKnowledgeQuery, knowledgeQueryText } from '@upstream/knowledge-query'
export { fuseRecall, RECIPROCAL_RANK_K } from '@upstream/knowledge-recall'
export { knowledgeDocumentRole, isKnowledgeMaterialRole, KNOWLEDGE_MATERIAL_ROLES } from '@upstream/knowledge-document-role'
export { knowledgeLaneOf } from '@upstream/generation-knowledge'
export { hasRequiredApiKey } from '@upstream/provider-presets'
export { knowledgeFailureCode } from '@upstream/knowledge-base-failure'

export type * from './types'
