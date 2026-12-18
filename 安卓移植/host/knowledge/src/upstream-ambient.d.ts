// Type declarations for upstream pure-TS modules bundled via esbuild aliases (see scripts/build.mjs).
// Runtime resolution happens at build time: `@upstream/<name>` -> ../../../src/shared or ../../../electron.

declare module '@upstream/knowledge-query' {
  export type KnowledgeQueryFieldKind = 'author-hint' | 'names' | 'title' | 'events' | 'author-request'
  export interface KnowledgeQueryField {
    readonly kind: KnowledgeQueryFieldKind
    readonly text: string
  }
  export interface KnowledgeQuery {
    readonly version: 2
    readonly fields: readonly KnowledgeQueryField[]
  }
  export function textKnowledgeQuery(text: string): KnowledgeQuery
  export function knowledgeQueryText(query: KnowledgeQuery): string
  export function knowledgeTerms(query: KnowledgeQuery): string[]
  export function writingKnowledgeQuery(chapter: {
    knowledgeQueryHint?: string
    title: string
    keyEvents: string
    characters: readonly string[]
  }): KnowledgeQuery
}

declare module '@upstream/knowledge-recall' {
  export const RECIPROCAL_RANK_K: number
  export function fuseRecall<T>(meaning: readonly T[], words: readonly T[], identity: (item: T) => string): T[]
}

declare module '@upstream/full-text-search' {
  export interface WordStatistics {
    readonly idf: readonly number[]
    readonly averageLength: number
  }
  export interface RankedText<T> {
    row: T
    score: number
  }
  export function occurrences(text: string, term: string): number
  export function wordStatistics(rowsWithTerm: readonly number[], totalRows: number, averageLength: number): WordStatistics
  export function wordScore(stats: WordStatistics, length: number, countOf: (term: number) => number): number
  export function byRank<T extends { text: string; fileName: string }>(left: RankedText<T>, right: RankedText<T>): number
  export function firstOfEach<T>(items: readonly T[], key: (item: T) => string): T[]
}

declare module '@upstream/knowledge-document-role' {
  export const KNOWLEDGE_MATERIAL_ROLES: readonly ['author-material', 'finalized-chapter']
  export type KnowledgeMaterialRole = 'author-material' | 'finalized-chapter'
  export type KnowledgeDocumentRole = KnowledgeMaterialRole | 'reference'
  export interface KnowledgeRoleEvidence {
    id: string
    corpusKind: 'reference' | 'project-knowledge' | 'unknown'
    materialRole?: KnowledgeMaterialRole | null
  }
  export function isKnowledgeMaterialRole(value: unknown): value is KnowledgeMaterialRole
  export function knowledgeDocumentRole(document: KnowledgeRoleEvidence, linkedChapters: ReadonlyMap<string, number>): KnowledgeDocumentRole
}

declare module '@upstream/generation-knowledge' {
  export type KnowledgeLane = 'author' | 'history'
  export function knowledgeLaneOf(
    document: { id: string; corpusKind: 'reference' | 'project-knowledge' | 'unknown'; materialRole?: 'author-material' | 'finalized-chapter' | null },
    linkedChapters: ReadonlyMap<string, number>,
    chapterNumber: number,
  ): KnowledgeLane | null
}

declare module '@upstream/embedding' {
  export interface EmbeddingModelLike {
    provider: string
    baseUrl: string
    apiKey: string
    modelName?: string
  }
  export function chunkText(text: string, maxChars?: number, overlap?: number): string[]
  export function generateEmbeddings(
    texts: string[],
    protocol: 'openai' | 'gemini',
    model: EmbeddingModelLike,
    configuredBatchSize?: number,
    assertActive?: () => void,
    signal?: AbortSignal,
  ): Promise<number[][]>
}

declare module '@upstream/embedding-options' {
  export interface EmbeddingOptions {
    chunkSize: number
    chunkOverlap: number
    batchSize: number
  }
  export const DEFAULT_EMBEDDING_OPTIONS: EmbeddingOptions
  export function normalizeEmbeddingOptions(options?: Partial<EmbeddingOptions> | null): EmbeddingOptions
  export function embeddingBatchSize(configured: number | undefined): number
}

declare module '@upstream/provider-presets' {
  export function hasRequiredApiKey(model: { provider: string; baseUrl: string; apiKey: string }): boolean
}

declare module '@upstream/knowledge-base-failure' {
  export function knowledgeFailureCode(error: unknown): string
}
