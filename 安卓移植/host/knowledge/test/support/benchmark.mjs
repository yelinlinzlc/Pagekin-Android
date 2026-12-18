// Shared benchmark scenario used by scripts/bench.mjs and test/06-benchmark.test.mjs.
import fs from 'node:fs'
import path from 'node:path'

export function percentile(values, p) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank]
}

export function summarize(values) {
  if (!values.length) return { n: 0, min: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const sum = sorted.reduce((total, value) => total + value, 0)
  return {
    n: sorted.length,
    min: round(sorted[0]),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sum / sorted.length),
  }
}

function round(value) {
  return Math.round(value * 100) / 100
}

const POOL = ['渡口', '灯塔', '账本', '旧船', '盐引', '茶馆', '铁匠', '钟楼', '潮位', '雾', '守夜人', '林岚', '沈渡', '旧港', '木箱', '钥匙', '山路', '雨夜', '船夫', '灯火']

function prng(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

/** Hash-seeded vector generation (inlined to keep the benchmark independent of dist internals). */
function hashVector(text, dim) {
  const out = new Array(dim)
  let state = 2166136261
  for (let index = 0; index < text.length; index += 1) state = Math.imul(state ^ text.charCodeAt(index), 16777619) >>> 0
  let norm = 0
  for (let index = 0; index < dim; index += 1) {
    state = Math.imul(state ^ (index + 1), 16777619) >>> 0
    const value = Math.fround((state / 0xffffffff) * 2 - 1)
    out[index] = value
    norm += value * value
  }
  norm = Math.sqrt(norm) || 1
  for (let index = 0; index < dim; index += 1) out[index] = Math.fround(out[index] / norm)
  return out
}

export async function runBenchmarkScenario({
  Database,
  kb,
  dir,
  label,
  chunks = 10_000,
  dim = 384,
  docs = 100,
  topK = 5,
  warmIterations = 50,
  coldIterations = 5,
  ftsIterations = 12,
  memorySample = true,
}) {
  const { createSqliteKnowledgeStore, createModelEmbedder } = kb
  const file = path.join(dir, `${label}.db`)
  const fingerprint = `bench|hash|dim${dim}`
  const space = { modelFingerprint: fingerprint, distanceMetric: 'l2' }
  const random = prng(20261218 + dim)
  const perDoc = Math.ceil(chunks / docs)
  const docSpecs = []
  const texts = []
  for (let docIndex = 0; docIndex < docs; docIndex += 1) {
    const docTexts = []
    for (let ordinal = 0; ordinal < perDoc; ordinal += 1) {
      const count = 16 + Math.floor(random() * 14)
      const words = Array.from({ length: count }, () => POOL[Math.floor(random() * POOL.length)])
      const text = `第${docIndex}-${ordinal}段 ` + words.join('，') + `。Lantern ${docIndex * perDoc + ordinal}`
      docTexts.push(text)
    }
    docSpecs.push({ docIndex, texts: docTexts, finalized: docIndex < 30 })
    texts.push(...docTexts)
  }
  const totalChunks = docSpecs.reduce((sum, doc) => sum + doc.texts.length, 0)

  if (globalThis.gc) globalThis.gc()
  const memStart = process.memoryUsage()
  const t0 = performance.now()
  const embedder = {
    modelFingerprint: fingerprint,
    modelName: `bench-hash-${dim}`,
    distanceMetric: 'l2',
    dimension: dim,
    batchSize: 50,
    async embed(input) { return input.map(text => hashVector(text, dim)) },
  }
  // Precompute vectors outside import timing; import timing covers SQLite writes + BLOB encoding.
  const vectorGenStart = performance.now()
  const prepared = docSpecs.map(doc => doc.texts.map(text => hashVector(text, dim)))
  const vectorGenMs = performance.now() - vectorGenStart

  let db = new Database(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
  let store = createSqliteKnowledgeStore({ db, embedder })
  const importStart = performance.now()
  let chunkCursor = 0
  for (let docIndex = 0; docIndex < docSpecs.length; docIndex += 1) {
    const spec = docSpecs[docIndex]
    const docId = `doc-${docIndex}`
    const result = await store.addChunks(docId, `${docId}.txt`, spec.texts, {
      embedding: { vectors: prepared[docIndex], embeddingSpace: space },
      corpusKind: 'project-knowledge',
      materialRole: spec.finalized ? 'finalized-chapter' : 'author-material',
      sourceType: spec.finalized ? 'finalized' : 'planning',
      chapterNumber: spec.finalized ? docIndex + 1 : undefined,
      title: docId,
    })
    if (!result.success) throw new Error(`benchmark import failed: ${result.error}`)
    chunkCursor += spec.texts.length
  }
  const importMs = performance.now() - importStart
  if (chunkCursor !== totalChunks) throw new Error('chunk count mismatch')
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const fileBytes = fs.statSync(file).size

  // deterministic query vectors
  const queryVectors = Array.from({ length: 32 }, (_, index) => hashVector(`benchmark-query-${index}`, dim))
  const querySpace = { modelFingerprint: fingerprint, distanceMetric: 'l2' }
  // Cold cache (same connection, empty in-memory vector cache)
  const coldCache = []
  for (let index = 0; index < coldIterations; index += 1) {
    store.clearVectorCache()
    const start = performance.now()
    const hits = await store.search('无关查询词', { topK, mode: 'vector', queryVector: queryVectors[index % queryVectors.length], embeddingSpace: querySpace })
    const elapsed = performance.now() - start
    if (hits.length !== topK) throw new Error(`cold search returned ${hits.length} hits`)
    coldCache.push(elapsed)
  }
  const cacheStats = store.getVectorCacheStats()

  // Warm vector search (unfiltered)
  const warm = []
  for (let index = 0; index < warmIterations; index += 1) {
    const start = performance.now()
    const hits = await store.search('无关查询词', { topK, mode: 'vector', queryVector: queryVectors[index % queryVectors.length], embeddingSpace: querySpace })
    warm.push(performance.now() - start)
    if (hits.length !== topK) throw new Error('warm search hit count mismatch')
  }

  // Warm filtered vector search (timeline isolation: beforeChapter + lanes)
  const filtered = []
  for (let index = 0; index < warmIterations; index += 1) {
    const start = performance.now()
    const hits = await store.search('无关查询词', {
      topK, mode: 'vector', queryVector: queryVectors[index % queryVectors.length], embeddingSpace: querySpace,
      filters: { beforeChapter: 15, lanes: ['author', 'history'] },
    })
    filtered.push(performance.now() - start)
    if (hits.length !== topK) throw new Error('filtered search hit count mismatch')
    if (hits.some(hit => hit.chapterNumber !== undefined && hit.chapterNumber >= 15 && hit.materialRole === 'finalized-chapter')) {
      throw new Error('timeline isolation violated in benchmark')
    }
  }

  // Warm hybrid search through the injected embedder (query embedding + vector + FTS + fusion)
  const hybrid = []
  for (let index = 0; index < Math.max(8, Math.floor(warmIterations / 5)); index += 1) {
    const start = performance.now()
    const hits = await store.search('渡口 灯塔', { topK })
    hybrid.push(performance.now() - start)
    if (hits.length !== topK) throw new Error('hybrid search hit count mismatch')
  }

  // FTS only: typical term pair + worst-case six common terms
  const ftsTypical = []
  for (let index = 0; index < ftsIterations; index += 1) {
    const start = performance.now()
    const hits = await store.searchKnowledgeFTS('渡口 灯塔', { topK })
    ftsTypical.push(performance.now() - start)
    if (hits.length !== topK) throw new Error('fts search hit count mismatch')
  }
  const ftsWorst = []
  for (let index = 0; index < Math.max(3, Math.floor(ftsIterations / 3)); index += 1) {
    const start = performance.now()
    const hits = await store.searchKnowledgeFTS('渡口 灯塔 账本 旧船 盐引 茶馆', { topK })
    ftsWorst.push(performance.now() - start)
    if (hits.length !== topK) throw new Error('fts worst-case hit count mismatch')
  }

  const memAfter = process.memoryUsage()
  const cacheAfter = store.getVectorCacheStats()
  store.close()
  db.close()

  // Cold reopen: new connection + new store, first vector search pays SQLite page reads + cache build
  const reopenStart = performance.now()
  db = new Database(file)
  store = createSqliteKnowledgeStore({ db, embedder })
  const reopenMs = performance.now() - reopenStart
  const coldReopenStart = performance.now()
  const reopenedHits = await store.search('无关查询词', { topK, mode: 'vector', queryVector: queryVectors[0], embeddingSpace: querySpace })
  const coldReopenMs = performance.now() - coldReopenStart
  if (reopenedHits.length !== topK) throw new Error('reopen search hit count mismatch')
  // Warm after reopen
  const warmAfterReopen = []
  for (let index = 0; index < Math.max(10, Math.floor(warmIterations / 2)); index += 1) {
    const start = performance.now()
    await store.search('无关查询词', { topK, mode: 'vector', queryVector: queryVectors[index % queryVectors.length], embeddingSpace: querySpace })
    warmAfterReopen.push(performance.now() - start)
  }
  const stats = await store.getKnowledgeStats()
  store.close()
  db.close()

  return {
    label,
    chunks: stats.totalChunks,
    dim,
    docs: stats.documentCount,
    topK,
    import: {
      ms: round(importMs),
      chunksPerSecond: Math.round(stats.totalChunks / (importMs / 1000)),
      vectorGenMs: round(vectorGenMs),
      fileBytes,
      fileMB: round(fileBytes / (1024 * 1024)),
      bytesPerVector: Math.round((fileBytes) / Math.max(1, stats.totalChunks)),
    },
    reopenMs: round(reopenMs),
    coldCacheSearch: summarize(coldCache),
    coldReopenSearchMs: round(coldReopenMs),
    warmVectorSearch: summarize(warm),
    warmVectorAfterReopen: summarize(warmAfterReopen),
    warmFilteredVectorSearch: summarize(filtered),
    warmHybridSearch: summarize(hybrid),
    ftsTypical: summarize(ftsTypical),
    ftsWorstCase: summarize(ftsWorst),
    memory: {
      cacheRows: cacheAfter.rows,
      cacheDim: cacheAfter.dim,
      cacheMatrixMB: round(cacheAfter.bytes / (1024 * 1024)),
      cacheBytes: cacheAfter.bytes,
      heapDeltaMB: round((memAfter.heapUsed - memStart.heapUsed) / (1024 * 1024)),
      externalDeltaMB: round((memAfter.external - memStart.external) / (1024 * 1024)),
      arrayBuffersDeltaMB: round((memAfter.arrayBuffers - memStart.arrayBuffers) / (1024 * 1024)),
      totalJsDeltaMB: round(((memAfter.heapUsed + memAfter.external) - (memStart.heapUsed + memStart.external)) / (1024 * 1024)),
      rssDeltaMB: round((memAfter.rss - memStart.rss) / (1024 * 1024)),
      heapUsedMB: round(memAfter.heapUsed / (1024 * 1024)),
      rssMB: round(memAfter.rss / (1024 * 1024)),
      externalMB: round(memAfter.external / (1024 * 1024)),
      arrayBuffersMB: round(memAfter.arrayBuffers / (1024 * 1024)),
      memorySampled: Boolean(memorySample),
    },
  }
}
