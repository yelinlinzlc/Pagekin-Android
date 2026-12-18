import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadDatabase, loadKnowledge, useTempDb, axisEmbedder,
} from './support/helpers.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()
const {
  createSqliteKnowledgeStore, encodeVector, decodeVector, readVectorInto, cosineSimilarity, scoreFromCosine,
  scanTopK, TopK, createHttpReranker, RerankError, sha256Hex,
} = kb

function open(ctx, options = {}) {
  const db = new Database(ctx.file)
  ctx.db = db
  const store = createSqliteKnowledgeStore({ db, ...options })
  ctx.store = store
  return { db, store }
}

const SPACE = { modelFingerprint: 'test|vec|small', distanceMetric: 'l2' }
const near = [1, 0, 0]
const close = [0.8, 0.6, 0]
const ortho = [0, 1, 0]
const far = [-1, 0, 0]

test('vector math: Float32 encode/decode, cosine similarity, score mapping, TopK tie-break', () => {
  const encoded = encodeVector([1, 0.1, -0.5])
  assert.equal(encoded.byteLength, 12)
  const decoded = decodeVector(encoded, 3)
  assert.equal(decoded.length, 3)
  assert.equal(decoded[0], 1)
  assert.ok(Math.abs(decoded[1] - 0.1) < 1e-6)
  // unaligned BLOB view decodes correctly via DataView fallback
  const shifted = new Uint8Array(encoded.byteLength + 1)
  shifted.set(encoded, 1)
  const unaligned = new Float32Array(3)
  assert.equal(readVectorInto(shifted.subarray(1), 3, unaligned, 0), true)
  assert.deepEqual(Array.from(unaligned), Array.from(decoded))
  assert.equal(readVectorInto(shifted.subarray(1, 5), 3, unaligned, 0), false)

  assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [0.8, 0.6, 0]) - 0.8) < 1e-12)
  assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [0, 1, 0])) < 1e-12)
  assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [-1, 0, 0]) + 1) < 1e-12)
  assert.equal(cosineSimilarity([0, 0, 0], [1, 0, 0]), 0)
  assert.equal(scoreFromCosine(1), 1)
  assert.equal(scoreFromCosine(0.8), 1 / 1.2)
  assert.equal(scoreFromCosine(0), 0.5)
  assert.equal(scoreFromCosine(-1), 1 / 3)

  // TopK keeps the best k, ties broken by ascending id
  const ids = ['b', 'a', 'c', 'd']
  const heap = new TopK(2, ids)
  heap.offer(0, 0.5)
  heap.offer(1, 0.9)
  heap.offer(2, 0.9)
  heap.offer(3, 0.1)
  assert.deepEqual(heap.result().map(item => [ids[item.index], item.cosine]), [['a', 0.9], ['c', 0.9]])

  // scanTopK over a tiny matrix equals direct cosine computation
  const matrix = new Float32Array([...near, ...close, ...ortho, ...far])
  const invNorms = new Float32Array([1, 1, 1, 1])
  const scored = scanTopK({ matrix, invNorms, dim: 3, count: 4 }, new Float32Array([1, 0, 0]), 1, 4, null, ['a', 'b', 'c', 'd'])
  assert.deepEqual(scored.map(item => item.index), [0, 1, 2, 3])
  assert.ok(Math.abs(scored[1].cosine - 0.8) < 1e-6)
  assert.ok(Math.abs(scored[3].cosine + 1) < 1e-6)
})

test('vector search: hand-computed cosine ordering and scores, BLOB persistence, explicit query vector', async (t) => {
  const ctx = useTempDb(t, 'vector-order')
  const { db, store } = open(ctx)
  const embeddings = { vectors: [near, close, ortho, far].map(vector => vector.map(value => Math.fround(value))), embeddingSpace: SPACE }
  const added = await store.addChunks('doc-vec', 'vectors.txt', ['alpha', 'beta', 'gamma', 'delta'], { embedding: embeddings, corpusKind: 'project-knowledge' })
  assert.deepEqual(added, { success: true, chunkCount: 4 })
  assert.deepEqual(store.getEmbeddingSpaces().spaces.map(s => [s.generation, s.status, s.vectorDimension, s.modelFingerprint]), [[1, 'active', 3, 'test|vec|small']])

  const hits = await store.search('semantic-only', {
    topK: 10, mode: 'vector', queryVector: [1, 0, 0], embeddingSpace: SPACE,
  })
  assert.deepEqual(hits.map(hit => hit.text), ['alpha', 'beta', 'gamma', 'delta'])
  assert.ok(Math.abs(hits[0].similarity - 1) < 1e-6)
  assert.ok(Math.abs(hits[0].score - 1) < 1e-6)
  assert.ok(Math.abs(hits[1].similarity - 0.8) < 1e-6)
  assert.ok(Math.abs(hits[1].score - 1 / 1.2) < 1e-6)
  assert.ok(Math.abs(hits[2].similarity) < 1e-6)
  assert.ok(Math.abs(hits[2].score - 0.5) < 1e-6)
  assert.ok(Math.abs(hits[3].similarity + 1) < 1e-6)
  assert.ok(Math.abs(hits[3].score - 1 / 3) < 1e-6)
  assert.equal(hits[0].documentId, 'doc-vec')
  assert.equal(hits[0].docId, 'doc-vec')
  assert.equal(hits[0].chunkIndex, 0)
  assert.equal(hits[0].ordinal, 0)
  assert.equal(hits[0].totalChunks, 4)
  assert.equal(hits[0].quote, 'alpha')
  assert.equal(hits[0].fileName, 'vectors.txt')
  assert.equal(hits[0].corpusKind, 'project-knowledge')
  assert.equal(hits[0].sourceType, 'legacy')
  assert.equal(hits[0].role, 'author-material')
  assert.equal(hits[0].matchedBy, 'meaning')
  assert.equal(hits[0].ranking, 'vector')
  assert.equal(hits[0].metadata.text, undefined)
  assert.equal(hits[0].metadata.fileName, 'vectors.txt')
  assert.equal(hits[0].metadata.revision, 1)

  // topK truncation respects cosine order
  const top2 = await store.search('semantic-only', { topK: 2, mode: 'vector', queryVector: [1, 0, 0], embeddingSpace: SPACE })
  assert.deepEqual(top2.map(hit => hit.text), ['alpha', 'beta'])
  // reversed query vector flips the order
  const reversed = await store.search('semantic-only', { topK: 2, mode: 'vector', queryVector: [-1, 0, 0], embeddingSpace: SPACE })
  assert.deepEqual(reversed.map(hit => hit.text), ['delta', 'gamma'])

  // BLOB in kb_chunks is Float32 little-endian, length dim*4, model fingerprint stored
  const rows = db.prepare('SELECT text, embedding, dim, embedding_model, vector_state FROM kb_chunks ORDER BY ordinal').all()
  assert.equal(rows.length, 4)
  for (const row of rows) {
    assert.equal(row.dim, 3)
    assert.equal(row.embedding.byteLength, 12)
    assert.equal(row.embedding_model, 'test|vec|small')
    assert.equal(row.vector_state, 'embedded')
  }
  assert.ok(Math.abs(decodeVector(rows[1].embedding, 3)[0] - 0.8) < 1e-6)

  // mismatched query vector dimension or space identity yields no vector hits (falls back to FTS)
  const wrongDim = await store.search('alpha', { topK: 5, queryVector: [1, 0], embeddingSpace: SPACE })
  assert.deepEqual(wrongDim.map(hit => [hit.text, hit.score, hit.similarity]), [['alpha', 0.5, undefined]])
  const wrongSpace = await store.search('alpha', { topK: 5, queryVector: [1, 0, 0], embeddingSpace: { modelFingerprint: 'other|model', distanceMetric: 'l2' } })
  assert.deepEqual(wrongSpace.map(hit => [hit.text, hit.score]), [['alpha', 0.5]])
})

test('injected embedder drives query embedding; failures and identity mismatch fall back to full-text', async (t) => {
  const ctx = useTempDb(t, 'embedder')
  const calls = []
  const base = axisEmbedder({ fingerprint: 'test|fake|query' })
  const embedder = {
    ...base,
    async embed(texts, options) {
      calls.push({ texts: [...texts], hadSignal: Boolean(options?.signal) })
      return base.embed(texts)
    },
  }
  const { store } = open(ctx, { embedder })
  await store.importText({ text: '海岬上有一座灯塔。', fileName: '灯塔.txt', materialRole: 'author-material' })
  await store.importText({ text: '渡口开着一家茶馆。', fileName: '茶馆.txt', materialRole: 'author-material' })
  calls.length = 0

  const hits = await store.search('夜航照明', { topK: 1 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].texts, ['夜航照明'])
  assert.equal(hits[0].text, '海岬上有一座灯塔。')
  assert.ok(hits[0].score > 0.9)
  assert.equal(hits[0].documentId, hits[0].docId)

  // whitespace query does not call the embedder; with no terms the word path returns every scoped row (upstream quirk)
  calls.length = 0
  const blank = await store.search('   ', { topK: 5 })
  assert.equal(calls.length, 0)
  assert.equal(blank.length, 2)
  assert.ok(blank.every(hit => hit.score === 0.5))

  // mode 'fts' never calls the embedder; score is always 0.5 and no similarity
  calls.length = 0
  const fts = await store.search('灯塔', { topK: 5, mode: 'fts' })
  assert.equal(calls.length, 0)
  assert.equal(fts.length, 1)
  assert.equal(fts[0].score, 0.5)
  assert.equal(fts[0].similarity, undefined)
  assert.equal(fts[0].ranking, 'fts')

  // embedder failure -> full-text fallback, padded score 0.5
  const failing = { ...embedder, embed: async () => { throw new Error('network down') } }
  store.setEmbedder(failing)
  const fallback = await store.search('灯塔', { topK: 5 })
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].text, '海岬上有一座灯塔。')
  assert.equal(fallback[0].score, 0.5)

  // different embedder identity (model changed, index still on old model) -> FTS only, no embed call
  let mismatchCalls = 0
  const other = { modelFingerprint: 'test|fake|other', distanceMetric: 'l2', embed: async (texts) => { mismatchCalls += 1; return texts.map(() => [1, 0, 0, 0]) } }
  store.setEmbedder(other)
  const staleModel = await store.search('灯塔', { topK: 5 })
  assert.equal(staleModel.length, 1)
  assert.equal(staleModel[0].score, 0.5)
  assert.equal(mismatchCalls, 1) // query embedding attempted once, rejected by fingerprint mismatch

  // explicit queryVector+space still works even with mismatched injected embedder
  const vector = await store.search('x', { topK: 1, mode: 'vector', queryVector: [1, 0.1, 0.1, 0.1], embeddingSpace: { modelFingerprint: 'test|fake|query', distanceMetric: 'l2' } })
  assert.equal(vector[0].fileName, '灯塔.txt')
})

test('rerank hook: reorders recalled candidates, falls back to original order on failure, HTTP client matches upstream contract', async (t) => {
  const ctx = useTempDb(t, 'rerank')
  const embedder = axisEmbedder({ fingerprint: 'test|fake|rerank' })
  const { store } = open(ctx, { embedder })
  for (let index = 1; index <= 5; index += 1) {
    await store.importText({ text: `第${index}章：林岚在旧港核对潮位表，记下第${index}次涨潮。`, fileName: `第${index}章.md`, materialRole: 'finalized-chapter', chapterNumber: index })
  }
  const base = await store.search('潮位表', { topK: 3, mode: 'fts' })
  assert.equal(base.length, 3)

  // reranker sees up to 40 recalled candidates and returns the new order
  let seenCandidates = 0
  store.setReranker(async (query, hits, topK) => {
    seenCandidates = hits.length
    assert.equal(query, '潮位表')
    assert.equal(topK, 3)
    return hits.slice().reverse().slice(0, topK)
  })
  const reranked = await store.search('潮位表', { topK: 3, mode: 'fts' })
  assert.equal(seenCandidates, 5)
  assert.deepEqual(reranked.map(hit => hit.fileName), ['第5章.md', '第4章.md', '第3章.md'])

  // failing hook -> original order, each hit carries rerankFallback reason
  store.setReranker(async () => { throw new RerankError('http-error', undefined, { status: 500, body: '{}' }) })
  const fallback = await store.search('潮位表', { topK: 3, mode: 'fts' })
  assert.deepEqual(fallback.map(hit => hit.fileName), base.map(hit => hit.fileName))
  assert.ok(fallback.every(hit => hit.rerankFallback === 'http-error'))

  // generic error -> request-failed; rerank:false disables hook
  store.setReranker(async () => { throw new Error('boom') })
  const generic = await store.search('潮位表', { topK: 3, mode: 'fts' })
  assert.ok(generic.every(hit => hit.rerankFallback === 'request-failed'))
  const disabled = await store.search('潮位表', { topK: 3, mode: 'fts', rerank: false })
  assert.ok(disabled.every(hit => hit.rerankFallback === undefined))

  // topK > 40 skips rerank (upstream RERANK_CANDIDATE_COUNT guard)
  let called = false
  store.setReranker(async (q, hits) => { called = true; return hits })
  await store.search('潮位表', { topK: 41, mode: 'fts' })
  assert.equal(called, false)

  // createHttpReranker: request shape + response ordering
  const requests = []
  const httpReranker = createHttpReranker(
    { baseUrl: 'https://rerank.example/v1/', apiKey: 'sk-test', modelName: 'reranker-a' },
    {
      fetchImpl: async (url, init) => {
        requests.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) })
        return new Response(JSON.stringify({ results: [
          { index: 2, relevance_score: 0.1 },
          { index: 0, relevance_score: 0.9 },
          { index: 1, relevance_score: 0.5 },
        ] }), { status: 200 })
      },
    },
  )
  const reordered = await httpReranker('潮位表', base, 3)
  assert.equal(requests[0].url, 'https://rerank.example/v1/rerank')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].headers.Authorization, 'Bearer sk-test')
  assert.equal(requests[0].body.model, 'reranker-a')
  assert.equal(requests[0].body.top_n, 3)
  assert.deepEqual(requests[0].body.documents, base.map(hit => hit.text))
  assert.deepEqual(reordered.map(hit => hit.fileName), [base[0].fileName, base[1].fileName, base[2].fileName])

  // HTTP error -> RerankError('http-error') -> search falls back
  store.setReranker(createHttpReranker(
    { baseUrl: 'https://rerank.example/v1', apiKey: '', modelName: 'r' },
    { fetchImpl: async () => new Response('nope', { status: 502 }) },
  ))
  const httpFallback = await store.search('潮位表', { topK: 2, mode: 'fts' })
  assert.deepEqual(httpFallback.map(hit => hit.fileName), base.slice(0, 2).map(hit => hit.fileName))
  assert.ok(httpFallback.every(hit => hit.rerankFallback === 'http-error'))

  // invalid response body -> invalid-response
  store.setReranker(createHttpReranker(
    { baseUrl: 'https://rerank.example/v1', apiKey: '', modelName: 'r' },
    { fetchImpl: async () => new Response(JSON.stringify({ results: 'bad' }), { status: 200 }) },
  ))
  const invalid = await store.search('潮位表', { topK: 2, mode: 'fts' })
  assert.ok(invalid.every(hit => hit.rerankFallback === 'invalid-response'))
})

test('fusion: vector + word recall (unique term kept, punctuation-only query uses vectors, text-only doc searchable)', async (t) => {
  const ctx = useTempDb(t, 'fusion')
  const { store } = open(ctx)
  const add = (docId, text, vector) => store.addChunks(docId, `${docId}.md`, [text], {
    ...(vector ? { embedding: { vectors: [vector], embeddingSpace: SPACE } } : {}),
    corpusKind: 'project-knowledge',
  })
  await add('near', '码头的早市', near)
  await add('close', '码头的晚市', close)
  await add('named', '星砂港的潮汐表', far)

  const results = await store.search('星砂港', { topK: 2, queryVector: near, embeddingSpace: SPACE })
  assert.equal(results.length, 2)
  assert.ok(results.some(hit => hit.fileName === 'named.md'), 'unique word match must survive vector candidates filling topK')
  const named = results.find(hit => hit.fileName === 'named.md')
  assert.equal(named.score, 0.5)
  assert.equal(named.matchedBy, 'words')
  const nearHit = results.find(hit => hit.fileName === 'near.md')
  assert.ok(nearHit.score > 0.9)
  assert.equal(nearHit.matchedBy, 'meaning')
  assert.equal(nearHit.ranking, 'vector')

  const onlyVectors = await store.search('……', { topK: 2, queryVector: near, embeddingSpace: SPACE })
  assert.deepEqual(onlyVectors.map(hit => hit.fileName), ['near.md', 'close.md'])

  // a document without vectors is still found by words, and a vector doc by meaning
  await add('plain', '星砂港的潮汐表', null)
  await store.removeDocument('named')
  const mixed = await store.search('星砂港', { topK: 5, queryVector: near, embeddingSpace: SPACE })
  assert.deepEqual(mixed.map(hit => hit.fileName).sort(), ['close.md', 'near.md', 'plain.md'])
  assert.equal(mixed.find(hit => hit.fileName === 'plain.md').score, 0.5)
  assert.ok(mixed.find(hit => hit.fileName === 'near.md').score > 0.9)

  // a hit present in both rankings is returned once with the vector score and matchedBy both
  await add('both', '码头的早市', near)
  const both = await store.search('码头', { topK: 5, queryVector: near, embeddingSpace: SPACE })
  const bothHit = both.find(hit => hit.fileName === 'both.md')
  assert.ok(bothHit)
  assert.equal(bothHit.matchedBy, 'both')
  assert.equal(bothHit.ranking, 'fused')
  assert.ok(bothHit.score > 0.9, 'fused item keeps the meaning hit (and its score), like upstream fuseRecall')
})

test('embedding model conflict: addChunks rejects mixing spaces; new model imports stay text-only; rebuild switches active', async (t) => {
  const ctx = useTempDb(t, 'space-conflict')
  const modelA = axisEmbedder({ fingerprint: 'test|fake|model-a' })
  const modelB = axisEmbedder({ fingerprint: 'test|fake|model-b' })
  const { store } = open(ctx, { embedder: modelA })
  const first = await store.importText({ text: '海岬上有一座灯塔。', fileName: '地点.txt', materialRole: 'author-material' })
  assert.equal(first.success, true)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)

  // direct addChunks with a different space is rejected and leaves existing data intact
  const before = store.getEmbeddingSpaces()
  const rejected = await store.addChunks('conflict', 'conflict.txt', ['模型 B 正文'], {
    embedding: { vectors: [[1, 0, 0, 0]], embeddingSpace: { modelFingerprint: 'test|fake|model-b', distanceMetric: 'l2' } },
  })
  assert.deepEqual(rejected, { success: false, chunkCount: 0, error: 'EMBEDDING_SPACE_REINDEX_REQUIRED' })
  assert.deepEqual(store.getEmbeddingSpaces(), before)
  assert.equal(await store.getDocument('conflict'), null)

  // importText with model B: planIncrementalEmbedding says text-only, no embed call, text still searchable
  let embedCalls = 0
  const countingB = { ...modelB, embed: async (texts) => { embedCalls += 1; return modelB.embed(texts) } }
  const plan = store.planIncrementalEmbedding(countingB)
  assert.deepEqual(plan, { mode: 'text-only' })
  const second = await store.importText({ text: '渡口开着一家茶馆。', fileName: '茶馆.txt', materialRole: 'author-material', embedder: countingB })
  assert.equal(second.success, true)
  assert.equal(embedCalls, 0)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getVectorlessCount(countingB).count, 2)
  // the new chunk sits in the active space without a vector, so model A now has 1 missing chunk too
  assert.equal(store.getVectorlessCount(modelA).count, 1)
  // search with B falls back to FTS while A is still active
  const byB = await store.search('茶馆', { topK: 5, embedder: countingB })
  assert.equal(byB[0].text, '渡口开着一家茶馆。')
  assert.equal(byB[0].score, 0.5)
  // A still serves vector search
  const byA = await store.search('夜航照明', { topK: 1, embedder: modelA })
  assert.ok(byA[0].score > 0.9)

  // rebuild with model B creates generation 2 and activates it; generation 1 becomes inactive
  const rebuilt = await store.backfillVectors(countingB)
  assert.deepEqual(rebuilt, { success: true, processed: 2, failed: 0 })
  const registry = store.getEmbeddingSpaces()
  assert.equal(registry.activeGeneration, 2)
  assert.deepEqual(registry.spaces.map(space => [space.generation, space.status, space.modelFingerprint, space.vectorDimension]), [
    [1, 'inactive', 'test|fake|model-a', 4],
    [2, 'active', 'test|fake|model-b', 4],
  ])
  assert.equal(store.getVectorlessCount(countingB).count, 0)
  assert.equal(store.getVectorlessCount(modelA).count, 2)
  const byBAfter = await store.search('歇脚饮水', { topK: 1, embedder: countingB })
  assert.equal(byBAfter[0].text, '渡口开着一家茶馆。')
  assert.ok(byBAfter[0].score > 0.9)
  // search with old model falls back to FTS (not active anymore)
  const byAAfter = await store.search('灯塔', { topK: 5, embedder: modelA })
  assert.equal(byAAfter[0].score, 0.5)
})
