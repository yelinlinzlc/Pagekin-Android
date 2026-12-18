// Embedding space identity + embedder adapters. Identity strings match upstream `electron/knowledge-base.ts`
// `embeddingSpaceFor(protocol, model)`; generation defaults to upstream `generateEmbeddings` (bundled from
// `electron/embedding.ts`) so remote OpenAI/Gemini HTTP behaviour stays identical, and can be overridden with a
// deterministic fake in tests or a custom transport in other hosts.
import { generateEmbeddings } from '@upstream/embedding'
import { normalizeEmbeddingOptions } from '@upstream/embedding-options'
import { hasRequiredApiKey } from '@upstream/provider-presets'
import type {
  EmbeddingModel,
  EmbeddingSpaceIdentity,
  KnowledgeEmbedder,
  KnownEmbeddingSpace,
} from './types'

export const DEFAULT_DISTANCE_METRIC = 'l2'

export function embeddingSpaceFor(protocol: 'openai' | 'gemini', model: Pick<EmbeddingModel, 'baseUrl' | 'modelName'>): KnownEmbeddingSpace {
  return {
    modelFingerprint: `${protocol}|${model.baseUrl.trim().replace(/\/+$/, '')}|${model.modelName?.trim() || 'default'}`,
    distanceMetric: DEFAULT_DISTANCE_METRIC,
  }
}

export function normalizeIdentity(identity: EmbeddingSpaceIdentity): KnownEmbeddingSpace {
  const modelFingerprint = (identity.modelFingerprint ?? '').trim()
  if (!modelFingerprint) throw new Error('EMBEDDING_MODEL_NOT_CONFIGURED')
  return {
    modelFingerprint,
    distanceMetric: identity.distanceMetric?.trim().toLowerCase() || DEFAULT_DISTANCE_METRIC,
  }
}

export function embedderIdentity(embedder: KnowledgeEmbedder): KnownEmbeddingSpace {
  return normalizeIdentity({ modelFingerprint: embedder.modelFingerprint, distanceMetric: embedder.distanceMetric })
}

export function isEmbedderConfigured(embedder: KnowledgeEmbedder | null | undefined): boolean {
  if (!embedder) return false
  if (typeof embedder.configured === 'function') {
    try { return Boolean(embedder.configured()) } catch { return false }
  }
  return Boolean(embedder.modelFingerprint && embedder.modelFingerprint.trim())
}

export interface VectorValidation {
  vectors?: number[][]
  dimension?: number
  error?: string
}

/** Port of upstream `validateVectorsForChunks` (electron/vector-store.ts): finite float32 values only. */
export function validateVectorsForChunks(chunks: readonly unknown[], vectors: unknown): VectorValidation {
  if (vectors === undefined) return {}
  if (!Array.isArray(vectors)) return { error: 'EMBEDDING_RESPONSE_INVALID' }
  if (vectors.length !== chunks.length) return { error: 'EMBEDDING_RESPONSE_INVALID' }
  if (vectors.length === 0) return { error: 'EMBEDDING_RESPONSE_INVALID' }

  let dimension: number | undefined
  const normalized: number[][] = []
  for (let index = 0; index < vectors.length; index += 1) {
    const vector = vectors[index] as unknown
    if (!Array.isArray(vector) || vector.length === 0) return { error: 'EMBEDDING_RESPONSE_INVALID' }
    if (dimension === undefined) dimension = vector.length
    else if (vector.length !== dimension) return { error: 'EMBEDDING_RESPONSE_INVALID' }
    const values: number[] = []
    for (const value of vector as unknown[]) {
      if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) return { error: 'EMBEDDING_RESPONSE_INVALID' }
      values.push(value)
    }
    normalized.push(values)
  }
  return { vectors: normalized, dimension }
}

export function usableVectors(texts: readonly string[], vectors: unknown, dimension?: number): number[][] {
  const validation = validateVectorsForChunks(texts, vectors)
  if (!validation.vectors || (dimension !== undefined && validation.dimension !== dimension)) {
    throw new Error('EMBEDDING_RESPONSE_INVALID')
  }
  return validation.vectors
}

export interface CreateModelEmbedderInput {
  protocol: 'openai' | 'gemini'
  model: EmbeddingModel
  /** Custom transport, e.g. a stub in tests. Defaults to upstream `generateEmbeddings` (OpenAI/Gemini HTTP). */
  generate?: typeof generateEmbeddings
  /** Defaults to `hasRequiredApiKey(model) && Boolean(model.baseUrl.trim())`. */
  configured?: () => boolean
}

export function createModelEmbedder(input: CreateModelEmbedderInput): KnowledgeEmbedder {
  const { protocol, model } = input
  const options = normalizeEmbeddingOptions(model.embeddingOptions)
  const identity = embeddingSpaceFor(protocol, model)
  const generate = input.generate ?? generateEmbeddings
  return {
    modelFingerprint: identity.modelFingerprint,
    distanceMetric: identity.distanceMetric,
    modelName: model.modelName?.trim() || identity.modelFingerprint,
    chunkSize: options.chunkSize,
    chunkOverlap: options.chunkOverlap,
    batchSize: options.batchSize,
    configured: input.configured ?? (() => hasRequiredApiKey(model) && Boolean(model.baseUrl.trim())),
    async embed(texts, embedOptions) {
      if (texts.length === 0) return []
      const vectors = await generate(
        texts,
        protocol,
        model,
        model.embeddingOptions?.batchSize,
        undefined,
        embedOptions?.signal,
      )
      const validation = validateVectorsForChunks(texts, vectors)
      if (validation.error || !validation.vectors) throw new Error(validation.error ?? 'EMBEDDING_RESPONSE_INVALID')
      return validation.vectors
    },
  }
}
