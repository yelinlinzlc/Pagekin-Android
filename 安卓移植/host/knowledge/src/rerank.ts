// Optional rerank hook + upstream-compatible HTTP reranker client (mirrors electron/rerank.ts).
// Any reranker failure falls back to the original hit order (knowledge-base search semantics).
import type { KnowledgeReranker, KnowledgeSearchHit, RerankEndpoint, RerankFailure } from './types'

export const RERANK_CANDIDATE_COUNT = 40
const RERANK_TIMEOUT_MS = 10_000
const RERANK_FAILURES: readonly RerankFailure[] = ['timeout', 'request-failed', 'http-error', 'invalid-response']

export class RerankError extends Error {
  readonly reason: RerankFailure
  readonly reply?: { status: number; body: string }

  constructor(reason: RerankFailure, options?: ErrorOptions, reply?: { status: number; body: string }) {
    super(`RERANK_${reason}`, options)
    this.name = 'RerankError'
    this.reason = reason
    this.reply = reply
  }
}

export function isRerankFailure(reason: unknown): reason is RerankFailure {
  return typeof reason === 'string' && (RERANK_FAILURES as readonly string[]).includes(reason)
}

function failureReason(error: unknown): RerankFailure {
  if (error instanceof RerankError) return error.reason
  const candidate = (error as { reason?: unknown } | null)?.reason
  if (isRerankFailure(candidate)) return candidate
  const message = error instanceof Error ? error.message : ''
  if (message.startsWith('RERANK_') && isRerankFailure(message.slice('RERANK_'.length))) {
    return message.slice('RERANK_'.length) as RerankFailure
  }
  const name = error instanceof Error ? error.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return 'request-failed'
}

/** Upstream `rerankRecallCount`: recall 40 candidates before rerank when the requested topK fits the window. */
export function rerankRecallCount(hasReranker: boolean, limit: number): number {
  return hasReranker && limit >= 1 && limit <= RERANK_CANDIDATE_COUNT ? RERANK_CANDIDATE_COUNT : limit
}

export function rerankUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  return base.endsWith('/rerank') ? base : `${base}/rerank`
}

/** Parses `{ results: [{ index, relevance_score }] }` like upstream `parseOrder`. */
export function parseRerankOrder(body: unknown, documentCount: number, topN: number): number[] {
  const results = (body as { results?: unknown } | null)?.results
  if (!Array.isArray(results) || results.length < topN) throw new RerankError('invalid-response')
  const seen = new Set<number>()
  const scored = results.map((result: { index?: unknown; relevance_score?: unknown } | null) => {
    const index = result?.index
    const score = result?.relevance_score
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= documentCount || seen.has(index)
      || typeof score !== 'number' || !Number.isFinite(score)) throw new RerankError('invalid-response')
    seen.add(index)
    return { index, score }
  })
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, topN).map(item => item.index)
}

export interface HttpRerankerOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/**
 * Creates a reranker that POSTs `{ model, query, documents, top_n }` to `<baseUrl>/rerank` and reorders hits
 * using `results[].index` / `relevance_score`. Throws RerankError; `applyReranker` turns that into a fallback.
 */
export function createHttpReranker(endpoint: RerankEndpoint, options: HttpRerankerOptions = {}): KnowledgeReranker {
  const timeoutMs = options.timeoutMs ?? RERANK_TIMEOUT_MS
  return async (query, hits, topK) => {
    if (hits.length === 0) return hits
    const topN = Math.min(Math.max(1, topK), hits.length)
    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    let body: unknown
    try {
      const response = await fetchImpl(rerankUrl(endpoint.baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}) },
        body: JSON.stringify({ model: endpoint.modelName, query, documents: hits.map(hit => hit.text), top_n: topN }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) {
        const status = response.status
        throw new RerankError('http-error', undefined, { status, body: await response.text().catch(() => '') })
      }
      body = await response.json().catch((error: unknown) => {
        if (error instanceof Error && error.name === 'TimeoutError') throw error
        throw new RerankError('invalid-response')
      })
    } catch (error) {
      if (error instanceof RerankError) throw error
      const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      throw new RerankError(timeout ? 'timeout' : 'request-failed', { cause: error })
    }
    const order = parseRerankOrder(body, hits.length, topN)
    return order.map(index => hits[index]!)
  }
}

export interface RerankOutcome {
  hits: KnowledgeSearchHit[]
  method: 'rerank' | 'original'
  candidateCount: number
  reason?: RerankFailure
}

/** Applies a reranker hook; on any failure returns the original order with `rerankFallback` attached. */
export async function applyReranker(
  reranker: KnowledgeReranker,
  query: string,
  hits: readonly KnowledgeSearchHit[],
  topK: number,
): Promise<RerankOutcome> {
  if (hits.length === 0 || topK < 1) {
    return { hits: hits.slice(0, Math.max(0, topK)), method: 'original', candidateCount: hits.length, reason: 'request-failed' }
  }
  try {
    const ranked = await reranker(query, [...hits], topK)
    if (!Array.isArray(ranked)) throw new RerankError('invalid-response')
    return { hits: ranked.slice(0, topK), method: 'rerank', candidateCount: hits.length }
  } catch (error) {
    const reason = failureReason(error)
    console.warn(`[pagekin-host-knowledge] rerank fallback (${reason}); keeping original order`)
    return {
      hits: hits.slice(0, topK).map(hit => ({ ...hit, rerankFallback: reason })),
      method: 'original',
      candidateCount: hits.length,
      reason,
    }
  }
}
