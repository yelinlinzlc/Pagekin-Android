import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadDatabase, loadKnowledge, useTempDb, axisEmbedder, sleep,
} from './support/helpers.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()
const { createSqliteKnowledgeStore, KB_META_KEYS } = kb

function open(ctx, options = {}) {
  const db = new Database(ctx.file)
  ctx.db = db
  const store = createSqliteKnowledgeStore({ db, ...options })
  ctx.store = store
  return { db, store }
}

function close(ctx) {
  try { ctx.store?.close() } catch { /* ignore */ }
  try { ctx.db?.close() } catch { /* ignore */ }
  ctx.store = null
  ctx.db = null
}

async function waitFor(check, timeoutMs = 4000, label = 'condition') {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await sleep(5)
  }
}

/** Axis embedder with a call log and optional async hook (can await a gate / inspect abort signal). */
function trackedAxis({ fingerprint, batchSize = 50, onCall, axes, ...rest } = {}) {
  const base = axisEmbedder({ fingerprint, axes, batchSize, ...rest })
  const calls = []
  const embedder = {
    ...base,
    modelName: `tracked-${fingerprint.split('|').pop()}`,
    batchSize,
    async embed(texts, options) {
      const index = calls.length
      calls.push([...texts])
      if (options?.signal?.aborted) throw options.signal.reason instanceof Error ? options.signal.reason : new Error('ABORTED')
      if (onCall) await onCall({ index, texts, signal: options?.signal })
      if (options?.signal?.aborted) throw options.signal.reason instanceof Error ? options.signal.reason : new Error('ABORTED')
      return base.embed(texts)
    },
  }
  return { embedder, calls }
}

function dimEmbedder(fingerprint, dim) {
  return {
    modelFingerprint: fingerprint,
    modelName: `dim-${dim}`,
    distanceMetric: 'l2',
    dimension: dim,
    async embed(texts) {
      return texts.map((text) => {
        const vector = new Array(dim).fill(0.01)
        vector[0] = text.includes('灯塔') ? 1 : 0.01
        vector[1] = text.includes('茶馆') ? 1 : 0.01
        return vector
      })
    },
  }
}

async function addTextDocs(store, count, prefix = '资料') {
  const ids = []
  const texts = ['海岬上有一座灯塔。', '渡口开着一家茶馆。', '铁匠在铺子里锻造兵刃。', '山里的灯塔照着夜路。', '茶馆里坐着赶路的铁匠。', '旧港的造船匠在补船。']
  for (let index = 0; index < count; index += 1) {
    const result = await store.importText({ text: `第${index}份${texts[index % texts.length]}`, fileName: `${prefix}${index}.txt`, materialRole: 'author-material', embed: false })
    assert.equal(result.success, true)
    ids.push(result.docId)
  }
  return ids
}

test('text-only library: probe/plan semantics, backfill creates and activates a generation, repeat backfill is a no-op probe', async (t) => {
  const ctx = useTempDb(t, 'rb-basic')
  let { store } = open(ctx)
  await addTextDocs(store, 3)
  assert.deepEqual(store.getEmbeddingSpaces(), { version: 1, activeGeneration: null, spaces: [] })
  let stats = await store.getKnowledgeStats()
  assert.equal(stats.totalChunks, 3)
  assert.equal(stats.vectorDimension, 0)
  assert.equal(stats.vectorlessCount, 3)

  const a = trackedAxis({ fingerprint: 'test|rb|A' })
  assert.deepEqual(store.planIncrementalEmbedding(a.embedder), { mode: 'text-only' })
  const probe = store.getEmbeddingProbe(a.embedder)
  assert.equal(probe.total, 3)
  assert.equal(probe.missing, 3)
  assert.equal(typeof probe.chunk.text, 'string')

  // new import with an embedder while only text exists stays text-only (upstream: explicit rebuild required)
  const extra = await store.importText({ text: '另一座灯塔。', fileName: '资料9.txt', materialRole: 'author-material', embedder: a.embedder })
  assert.equal(extra.success, true)
  assert.equal(a.calls.length, 0)
  assert.equal(store.getEmbeddingSpaces().spaces.length, 0)
  assert.equal((await store.getKnowledgeStats()).totalChunks, 4)
  assert.deepEqual(store.getVectorlessCount(a.embedder), { count: 4 })

  const rebuilt = await store.backfillVectors(a.embedder)
  assert.deepEqual(rebuilt, { success: true, processed: 4, failed: 0 })
  assert.equal(a.calls.length, 2, 'one probe request + one batch request')
  assert.equal(a.calls[0].length, 1)
  assert.equal(a.calls[1].length, 3)
  const registry = store.getEmbeddingSpaces()
  assert.equal(registry.activeGeneration, 1)
  assert.equal(registry.spaces.length, 1)
  assert.equal(registry.spaces[0].status, 'active')
  assert.equal(registry.spaces[0].vectorDimension, 4)
  assert.equal(registry.spaces[0].modelFingerprint, 'test|rb|A')
  assert.deepEqual(store.getVectorlessCount(a.embedder), { count: 0 })
  stats = await store.getKnowledgeStats()
  assert.equal(stats.vectorDimension, 4)
  assert.equal(stats.embeddedChunks, 4)
  assert.equal(stats.vectorlessCount, 0)
  assert.equal(store.planIncrementalEmbedding(a.embedder).mode, 'embed')
  assert.deepEqual(store.getRebuildProgress().status, 'completed')
  assert.equal(store.getRebuildProgress().processed, 4)

  // second backfill probes once and stores nothing
  a.calls.length = 0
  assert.deepEqual(await store.backfillVectors(a.embedder), { success: true, processed: 0, failed: 0 })
  assert.equal(a.calls.length, 1)
  assert.equal(a.calls[0].length, 1)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)

  // importing with the matching embedder now embeds immediately into the same generation
  a.calls.length = 0
  const embedded = await store.importText({ text: '渡口边新开了一家茶馆。', fileName: '资料10.txt', materialRole: 'author-material', embedder: a.embedder })
  assert.equal(embedded.success, true)
  assert.equal(a.calls.length, 1)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getVectorlessCount(a.embedder).count, 0)
  const semantic = await store.search('夜航照明', { topK: 1, embedder: a.embedder })
  assert.ok(semantic[0].score > 0.9)
  assert.equal((await store.getKnowledgeStats()).totalChunks, 5)

  // integrity reflects the single active generation
  const integrity = await store.getDocumentIntegrity(embedded.docId)
  assert.equal(integrity.complete, true)
  assert.equal(integrity.embeddingGenerations.length, 1)
  assert.equal(integrity.embeddingGenerations[0].status, 'active')
  assert.equal(integrity.embeddingGenerations[0].complete, true)
})

test('model switch: vectorless/stale counts, partial processPending, progress survives close/reopen, backfill resumes and switches back without re-embedding', async (t) => {
  const ctx = useTempDb(t, 'rb-switch')
  let { db, store } = open(ctx)
  const a = trackedAxis({ fingerprint: 'test|rb|A' })
  const ids = []
  for (let index = 0; index < 4; index += 1) {
    const result = await store.importText({ text: ['海岬上有一座灯塔。', '渡口开着一家茶馆。', '铁匠在铺子里锻造兵刃。', '山里的灯塔照着夜路。'][index], fileName: `第${index + 1}份.txt`, materialRole: 'author-material', embedder: a.embedder })
    assert.equal(result.success, true)
    ids.push(result.docId)
  }
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getVectorlessCount(a.embedder).count, 0)

  const b = trackedAxis({ fingerprint: 'test|rb|B', batchSize: 2 })
  store.setEmbedder(b.embedder)
  assert.deepEqual(store.getVectorlessCount(b.embedder), { count: 4 })
  assert.equal(store.getVectorlessCount(a.embedder).count, 0)
  assert.deepEqual(store.planIncrementalEmbedding(b.embedder), { mode: 'text-only' })

  // stale status per document: vector stale for B, copy still current
  const statusB = await store.getDocumentStatus(ids[0], { embedder: b.embedder })
  assert.equal(statusB.exists, true)
  assert.equal(statusB.copyStale, false)
  assert.equal(statusB.copyIndexStatus, 'current')
  assert.equal(statusB.vectorStale, true)
  assert.equal(statusB.stale, true)
  assert.ok(statusB.reasons.includes('vectors-missing'))
  // B has no embedding space yet, so the target space is null and every chunk counts as missing
  assert.equal(statusB.targetStatus, null)
  assert.equal(statusB.targetGeneration, null)
  assert.equal(statusB.missingVectors, 1)
  assert.equal(statusB.totalChunks, 1)
  assert.deepEqual((await store.listStaleDocuments({ includeVectorStale: true, embedder: b.embedder })).sort(), [...ids].sort())
  assert.deepEqual(await store.listStaleDocuments({ embedder: b.embedder }), [])
  assert.equal((await store.getDocumentStatus(ids[0], { embedder: a.embedder })).stale, false)

  // search with B falls back to FTS (score 0.5, no similarity) while A stays active
  const byB = await store.search('灯塔', { topK: 5, embedder: b.embedder })
  assert.ok(byB.length >= 1)
  assert.ok(byB.every(hit => hit.score === 0.5 && hit.similarity === undefined))
  const semanticA = await store.search('夜航照明', { topK: 1, embedder: a.embedder })
  assert.ok(semanticA[0].score > 0.9)

  // processPending limit=2: probe first chunk + 1 batch chunk (batchSize clamped by remaining limit)
  b.calls.length = 0
  const partial = await store.processPending({ embedder: b.embedder, limit: 2, batchSize: 2 })
  assert.equal(partial.processed, 2)
  assert.equal(partial.done, 2)
  assert.equal(partial.remaining, 2)
  assert.equal(partial.total, 4)
  assert.equal(partial.failed, 0)
  assert.equal(partial.status, 'pending')
  assert.equal(partial.activated, false)
  assert.equal(partial.generation, 2)
  assert.equal(partial.spaceStatus, 'building')
  assert.equal(partial.stopped, undefined)
  assert.equal(b.calls.length, 2)
  assert.equal(b.calls[0].length, 1)
  assert.equal(b.calls[1].length, 1)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)

  // progress is persisted in kb_meta
  const progress = store.getRebuildProgress()
  assert.equal(progress.status, 'running')
  assert.equal(progress.generation, 2)
  assert.equal(progress.modelFingerprint, 'test|rb|B')
  assert.equal(progress.total, 4)
  assert.equal(progress.done, 2)
  assert.equal(progress.processed, 2)
  assert.equal(progress.failed, 2)
  assert.equal(progress.stopRequested, false)
  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM kb_meta').all().map(row => [row.key, row.value]))
  assert.equal(meta[KB_META_KEYS.rebuildTotal], '4')
  assert.equal(meta[KB_META_KEYS.rebuildDone], '2')
  assert.equal(meta[KB_META_KEYS.rebuildProcessed], '2')
  assert.equal(meta[KB_META_KEYS.rebuildGeneration], '2')
  assert.equal(meta[KB_META_KEYS.rebuildStopRequested], '0')
  assert.equal(meta[KB_META_KEYS.embeddingFingerprint], 'test|rb|A')
  assert.deepEqual(store.getVectorlessCount(b.embedder), { count: 2, resumable: true })
  assert.equal(store.getVectorlessCount(a.embedder).count, 0)
  close(ctx)

  // reopen: progress + building generation + resumable count persist
  ;({ db, store } = open(ctx))
  const b2 = trackedAxis({ fingerprint: 'test|rb|B', batchSize: 2 })
  const reopened = store.getRebuildProgress()
  assert.equal(reopened.status, 'running')
  assert.equal(reopened.done, 2)
  assert.equal(reopened.processed, 2)
  assert.equal(reopened.generation, 2)
  assert.deepEqual(store.getVectorlessCount(b2.embedder), { count: 2, resumable: true })
  const spaces = store.getEmbeddingSpaces()
  assert.equal(spaces.activeGeneration, 1)
  assert.deepEqual(spaces.spaces.map(space => [space.generation, space.status, space.modelFingerprint]), [[1, 'active', 'test|rb|A'], [2, 'building', 'test|rb|B']])

  // another partial call of 1 continues without a probe request
  const partial2 = await store.processPending({ embedder: b2.embedder, limit: 1 })
  assert.equal(partial2.processed, 1)
  assert.equal(partial2.done, 3)
  assert.equal(partial2.remaining, 1)
  assert.equal(partial2.status, 'pending')
  assert.equal(b2.calls.length, 1)
  assert.equal(b2.calls[0].length, 1)

  // backfill finishes the last chunk: probe embeds the missing chunk, then it is stored and gen 2 activates
  b2.calls.length = 0
  const finished = await store.backfillVectors(b2.embedder)
  assert.deepEqual(finished, { success: true, processed: 1, failed: 0 })
  assert.equal(b2.calls.length, 1, 'only the probe request was needed; the probed vector is reused')
  assert.deepEqual(store.getEmbeddingSpaces().spaces.map(space => [space.generation, space.status]), [[1, 'inactive'], [2, 'active']])
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 2)
  assert.deepEqual(store.getVectorlessCount(b2.embedder), { count: 0 })
  assert.equal(store.getVectorlessCount(a.embedder).count, 4)
  const doneProgress = store.getRebuildProgress()
  assert.equal(doneProgress.status, 'completed')
  assert.equal(doneProgress.total, 4)
  assert.equal(doneProgress.done, 4)
  assert.equal(doneProgress.failed, 0)
  assert.equal(doneProgress.error, undefined)
  const semanticB = await store.search('歇脚饮水', { topK: 1, embedder: b2.embedder })
  assert.equal(semanticB[0].text, '渡口开着一家茶馆。')
  assert.ok(semanticB[0].score > 0.9)
  const ftsA = await store.search('灯塔', { topK: 5, embedder: a.embedder })
  assert.ok(ftsA.every(hit => hit.score === 0.5 && hit.similarity === undefined))

  // integrity lists both generations
  const integrity = await store.getDocumentIntegrity(ids[0])
  assert.equal(integrity.complete, true)
  assert.deepEqual(integrity.embeddingGenerations.map(g => [g.generation, g.status, g.complete]), [[1, 'inactive', true], [2, 'active', true]])

  // switching back to A activates the retained generation without regenerating vectors (single probe call)
  const a2 = trackedAxis({ fingerprint: 'test|rb|A' })
  assert.deepEqual(await store.backfillVectors(a2.embedder), { success: true, processed: 0, failed: 0 })
  assert.equal(a2.calls.length, 1)
  assert.deepEqual(store.getEmbeddingSpaces().spaces.map(space => [space.generation, space.status]), [[1, 'active'], [2, 'inactive']])
  assert.equal(store.getVectorlessCount(a2.embedder).count, 0)
  assert.equal(store.getVectorlessCount(b2.embedder).count, 4)
  const semanticBack = await store.search('夜航照明', { topK: 1, embedder: a2.embedder })
  assert.ok(semanticBack[0].score > 0.9)
  assert.ok(['海岬上有一座灯塔。', '山里的灯塔照着夜路。'].includes(semanticBack[0].text))
})

test('stop during backfill: cooperative abort keeps stored vectors, persists stop flag, resumes only the rest; clear stops a running rebuild', async (t) => {
  const ctx = useTempDb(t, 'rb-stop')
  let { db, store } = open(ctx)
  await addTextDocs(store, 4)
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  const c = trackedAxis({
    fingerprint: 'test|rb|C', batchSize: 2,
    onCall: async ({ index, signal }) => {
      if (index === 1) {
        await new Promise((resolve) => {
          signal?.addEventListener('abort', resolve, { once: true })
          gate.then(resolve)
        })
      }
    },
  })
  const running = store.backfillVectors(c.embedder)
  await waitFor(() => c.calls.length >= 2, 4000, 'second embed call')
  await store.stopRebuild()
  const stopped = await running
  assert.deepEqual(stopped, { success: true, stopped: true, processed: 1, failed: 3 })
  releaseGate()
  const progress = store.getRebuildProgress()
  assert.equal(progress.status, 'stopped')
  assert.equal(progress.stopRequested, true)
  assert.equal(progress.done, 1)
  assert.equal(progress.processed, 1)
  assert.equal(progress.failed, 3)
  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM kb_meta').all().map(row => [row.key, row.value]))
  assert.equal(meta[KB_META_KEYS.rebuildStopRequested], '1')
  assert.equal(meta[KB_META_KEYS.rebuildStatus], 'stopped')
  assert.deepEqual(store.getEmbeddingSpaces().spaces.map(s => [s.generation, s.status, s.vectorDimension]), [[1, 'building', 4]])
  assert.deepEqual(store.getVectorlessCount(c.embedder), { count: 3, resumable: true })

  // resume with a fresh embedder instance: stop flag cleared, only missing chunks embedded
  const c2 = trackedAxis({ fingerprint: 'test|rb|C', batchSize: 2 })
  const resumed = await store.backfillVectors(c2.embedder)
  assert.deepEqual(resumed, { success: true, processed: 3, failed: 0 })
  assert.equal(c2.calls.length, 2)
  assert.equal(c2.calls[0].length, 1, 'probe request')
  assert.equal(c2.calls[1].length, 2, 'remaining batch (two chunks deleted? no: 2 missing after probe reuse)')
  assert.equal(store.getRebuildProgress().stopRequested, false)
  assert.equal(store.getRebuildProgress().status, 'completed')
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getEmbeddingSpaces().spaces[0].status, 'active')
  assert.deepEqual(store.getVectorlessCount(c2.embedder), { count: 0 })

  // clearKnowledgeBase while a rebuild is running stops it and leaves an empty knowledge base
  const ctx2 = useTempDb(t, 'rb-clear')
  const second = open(ctx2)
  await addTextDocs(second.store, 4)
  let rejectAbort
  const d = trackedAxis({
    fingerprint: 'test|rb|D', batchSize: 1,
    onCall: async ({ index, signal }) => {
      if (index === 1) {
        await new Promise((_resolve, reject) => {
          rejectAbort = reject
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        }).catch((error) => { throw error })
      }
    },
  })
  const runningD = second.store.backfillVectors(d.embedder)
  await waitFor(() => d.calls.length >= 2, 4000, 'second embed call (D)')
  assert.equal(await second.store.clearKnowledgeBase(), true)
  const stoppedD = await runningD
  assert.equal(stoppedD.success, true)
  assert.equal(stoppedD.stopped, true)
  assert.equal(typeof rejectAbort, 'function')
  assert.equal((await second.store.getKnowledgeStats()).documentCount, 0)
  assert.equal((await second.store.getKnowledgeStats()).totalChunks, 0)
  assert.deepEqual(second.store.getEmbeddingSpaces(), { version: 1, activeGeneration: null, spaces: [] })
  assert.equal(second.db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors').get().n, 0)
  assert.equal(second.db.prepare('SELECT COUNT(*) AS n FROM kb_embedding_spaces').get().n, 0)
  const clearedProgress = second.store.getRebuildProgress()
  assert.equal(clearedProgress.status, 'idle')
  assert.equal(clearedProgress.stopRequested, false)
  second.store.close()
  second.db.close()
})

test('embedder that ignores abort: no batch is written after stop is requested', async (t) => {
  const ctx = useTempDb(t, 'rb-stop2')
  const { store } = open(ctx)
  await addTextDocs(store, 3)
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  let callIndex = 0
  let resolveSecond
  const secondStarted = new Promise(resolve => { resolveSecond = resolve })
  const base = axisEmbedder({ fingerprint: 'test|rb|ignore' })
  const ignoring = {
    ...base,
    batchSize: 50,
    async embed(texts) {
      callIndex += 1
      if (callIndex === 2) {
        resolveSecond()
        await gate // deliberately ignores AbortSignal
      }
      return base.embed(texts)
    },
  }
  const running = store.backfillVectors(ignoring)
  await secondStarted
  store.requestStopRebuild()
  releaseGate()
  const stopped = await running
  assert.deepEqual(stopped, { success: true, stopped: true, processed: 1, failed: 2 })
  assert.deepEqual(store.getVectorlessCount(ignoring), { count: 2, resumable: true })
  assert.equal(store.getEmbeddingSpaces().spaces[0].status, 'building')
})

test('failure modes: invalid embedding response, mid-run dimension error keeps partial vectors and active space, FTS remains usable', async (t) => {
  const ctx = useTempDb(t, 'rb-invalid')
  const { store } = open(ctx)
  await addTextDocs(store, 2)

  // invalid values rejected at probe time: no generation is created
  const invalid = { modelFingerprint: 'test|rb|bad', modelName: 'bad', distanceMetric: 'l2', async embed(texts) { return texts.map(() => [Number.NaN, 0, 0, 0]) } }
  const failed = await store.backfillVectors(invalid)
  assert.deepEqual(failed, { success: false, processed: 0, failed: 2, error: 'EMBEDDING_RESPONSE_INVALID' })
  assert.deepEqual(store.getEmbeddingSpaces(), { version: 1, activeGeneration: null, spaces: [] })
  assert.equal(store.getRebuildProgress().status, 'failed')
  assert.equal(store.getRebuildProgress().error, 'EMBEDDING_RESPONSE_INVALID')
  assert.equal((await store.searchKnowledgeFTS('灯塔', { topK: 5 })).length, 1)

  // build a valid active space, then add 2 text-only chunks and return a wrong dimension in a later batch
  const good = trackedAxis({ fingerprint: 'test|rb|good' })
  assert.equal((await store.backfillVectors(good.embedder)).success, true)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  await store.addChunks('late-1', 'late-1.txt', ['新来的灯塔。'])
  await store.addChunks('late-2', 'late-2.txt', ['新来的茶馆。'])
  assert.equal(store.getVectorlessCount(good.embedder).count, 2)

  let call = 0
  const flakyBase = axisEmbedder({ fingerprint: 'test|rb|good' })
  const flaky = {
    ...flakyBase,
    modelName: 'flaky',
    async embed(texts) {
      call += 1
      if (call === 1) return flakyBase.embed(texts) // probe: valid 4-dim vector
      return texts.map(() => [1, 0, 0]) // later batch: 3 dims -> invalid for the 4-dim space
    },
  }
  const broken = await store.backfillVectors(flaky)
  assert.equal(broken.success, false)
  assert.equal(broken.error, 'EMBEDDING_RESPONSE_INVALID')
  assert.equal(broken.processed, 1)
  assert.equal(broken.failed, 1)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getEmbeddingSpaces().spaces.length, 1)
  assert.equal(store.getVectorlessCount(good.embedder).count, 1)
  // old documents still served by vectors, new partial one searchable by words
  assert.ok((await store.search('夜航照明', { topK: 1, embedder: good.embedder }))[0].score > 0.9)
  assert.equal((await store.searchKnowledgeFTS('新来的茶馆', { topK: 5 }))[0].text, '新来的茶馆。')
  const failedProgress = store.getRebuildProgress()
  assert.equal(failedProgress.status, 'failed')
  assert.equal(failedProgress.error, 'EMBEDDING_RESPONSE_INVALID')
  assert.equal(failedProgress.processed, 1)
  assert.equal(failedProgress.failed, 1)

  // resuming with a healthy embedder finishes the remaining chunk in the active space
  const resumed = await store.backfillVectors(good.embedder)
  assert.deepEqual(resumed, { success: true, processed: 1, failed: 0 })
  assert.equal(store.getVectorlessCount(good.embedder).count, 0)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
})

test('mid-run model change via configured(): stops with EMBEDDING_SPACE_CHANGED, keeps partial generation, next model cleans up and activates', async (t) => {
  const ctx = useTempDb(t, 'rb-configured')
  const { store } = open(ctx)
  await addTextDocs(store, 5)
  const cfg = trackedAxis({ fingerprint: 'test|rb|cfg' })
  const other = dimEmbedder('test|rb|other', 4)
  let current = cfg.embedder
  const changed = {
    ...cfg.embedder,
    async embed(texts, options) {
      const vectors = await cfg.embedder.embed(texts, options)
      if (cfg.calls.length >= 2) current = other
      return vectors
    },
  }
  const result = await store.backfillVectors(changed, { configured: () => current })
  assert.equal(result.success, false)
  assert.equal(result.error, 'EMBEDDING_SPACE_CHANGED')
  assert.equal(result.processed, 1)
  assert.equal(result.failed, 4)
  const progress = store.getRebuildProgress()
  assert.equal(progress.status, 'failed')
  assert.equal(progress.error, 'EMBEDDING_SPACE_CHANGED')
  assert.deepEqual(store.getEmbeddingSpaces().spaces.map(s => [s.generation, s.status, s.modelFingerprint]), [[1, 'building', 'test|rb|cfg']])
  assert.equal(store.getEmbeddingSpaces().activeGeneration, null)

  // running the other model builds generation 2 and discards the unfinished building generation
  const next = await store.backfillVectors(other)
  assert.deepEqual(next, { success: true, processed: 5, failed: 0 })
  const registry = store.getEmbeddingSpaces()
  assert.equal(registry.activeGeneration, 2)
  assert.deepEqual(registry.spaces.map(s => [s.generation, s.status, s.modelFingerprint]), [[2, 'active', 'test|rb|other']])
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors').get().n, 0)
})

test('single-flight join for same fingerprint; different fingerprint aborts the running job and then runs', async (t) => {
  const ctx = useTempDb(t, 'rb-singleflight')
  const { store } = open(ctx)
  await addTextDocs(store, 4)
  let release
  const gate = new Promise(resolve => { release = resolve })
  const j = trackedAxis({ fingerprint: 'test|rb|J', batchSize: 2, onCall: async ({ index }) => { if (index === 1) await gate } })
  const first = store.backfillVectors(j.embedder)
  const second = store.backfillVectors(j.embedder)
  await waitFor(() => j.calls.length >= 2, 4000, 'gated call')
  release()
  const [r1, r2] = await Promise.all([first, second])
  assert.deepEqual(r1, { success: true, processed: 4, failed: 0 })
  assert.deepEqual(r2, r1)
  assert.equal(j.calls.length, 3, 'probe + 2 batches shared; not doubled by the joined call')

  // different fingerprint aborts the running job
  const ctx2 = useTempDb(t, 'rb-abort')
  const second2 = open(ctx2)
  await addTextDocs(second2.store, 3)
  let resolveStarted
  const started = new Promise(resolve => { resolveStarted = resolve })
  const g = trackedAxis({
    fingerprint: 'test|rb|G', batchSize: 10,
    onCall: async ({ index, signal }) => {
      if (index === 1) {
        resolveStarted()
        await new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
    },
  })
  const runningG = second2.store.backfillVectors(g.embedder)
  await started
  const h = dimEmbedder('test|rb|H', 4)
  const runningH = second2.store.backfillVectors(h)
  const [resG, resH] = await Promise.all([runningG, runningH])
  assert.equal(resG.success, false)
  assert.equal(resG.error, 'EMBEDDING_SPACE_CHANGED')
  assert.equal(resG.processed, 1)
  assert.deepEqual(resH, { success: true, processed: 3, failed: 0 })
  const registry = second2.store.getEmbeddingSpaces()
  assert.equal(registry.activeGeneration, 2)
  assert.deepEqual(registry.spaces.map(s => [s.generation, s.status, s.modelFingerprint]), [[2, 'active', 'test|rb|H']])
  second2.store.close()
  second2.db.close()
})

test('dimension drift under the same fingerprint: import stays text-only and falls back to FTS; rebuild creates a new dimension generation', async (t) => {
  const ctx = useTempDb(t, 'rb-dim')
  const { store } = open(ctx)
  const a4 = dimEmbedder('test|rb|drift', 4)
  await store.importText({ text: '海岬上有一座灯塔。', fileName: 'a.txt', materialRole: 'author-material', embedder: a4 })
  await store.importText({ text: '渡口开着一家茶馆。', fileName: 'b.txt', materialRole: 'author-material', embedder: a4 })
  assert.equal(store.getEmbeddingSpaces().spaces[0].vectorDimension, 4)

  // same fingerprint, 6-dim responses: plan says embed with dim 4; the response is rejected and text is stored only
  const a6 = dimEmbedder('test|rb|drift', 6)
  assert.deepEqual(store.planIncrementalEmbedding(a6), { mode: 'embed', vectorDimension: 4 })
  const imported = await store.importText({ text: '铁匠在铺子里锻造兵刃。', fileName: 'c.txt', materialRole: 'author-material', embedder: a6 })
  assert.equal(imported.success, true)
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
  assert.equal(store.getEmbeddingSpaces().spaces[0].vectorDimension, 4)
  assert.equal((await store.getKnowledgeStats()).vectorDimension, 4)
  assert.equal(store.getVectorlessCount(a6).count, 1)
  assert.equal((await store.getChunks(imported.docId))[0].vectorState, 'pending')

  // rebuild: probe learns 6 dims, builds generation 2, fills all 3 chunks, activates and retires generation 1
  const rebuilt = await store.backfillVectors(a6)
  assert.deepEqual(rebuilt, { success: true, processed: 3, failed: 0 })
  const registry = store.getEmbeddingSpaces()
  assert.equal(registry.activeGeneration, 2)
  assert.deepEqual(registry.spaces.map(s => [s.generation, s.status, s.vectorDimension, s.modelFingerprint]), [
    [1, 'inactive', 4, 'test|rb|drift'],
    [2, 'active', 6, 'test|rb|drift'],
  ])
  assert.equal((await store.getKnowledgeStats()).vectorDimension, 6)
  assert.equal(store.getVectorlessCount(a6).count, 0)
  const semantic = await store.search('锻造兵刃', { topK: 1, embedder: a6 })
  assert.equal(semantic[0].text, '铁匠在铺子里锻造兵刃。')
  assert.ok(semantic[0].score > 0.9)
  // 4-dim query no longer matches the active 6-dim space -> FTS fallback only
  const fallback = await store.search('灯塔', { topK: 5, embedder: a4 })
  assert.ok(fallback.length >= 1)
  assert.ok(fallback.every(hit => hit.score === 0.5 && hit.similarity === undefined))
  // integrity: old generation keeps its vectors, active generation complete
  const integrity = await store.getDocumentIntegrity(imported.docId)
  assert.equal(integrity.complete, true)
  assert.deepEqual(integrity.embeddingGenerations.map(g => [g.generation, g.status, g.chunkCount, g.complete]), [[1, 'inactive', 0, true], [2, 'active', 1, true]])
})

test('fillDocumentVectors: only fills missing chunks when active space matches embedder; wrong identity is a no-op; unchanged text reuses vectors on copy save', async (t) => {
  const ctx = useTempDb(t, 'rb-fill')
  const { store } = open(ctx)
  const a = trackedAxis({ fingerprint: 'test|rb|fill', chunkSize: 100, chunkOverlap: 0 })
  // three 60-char paragraphs; chunkSize is clamped to upstream minimum 100 by normalizeEmbeddingOptions
  const para1 = `海岬上有一座灯塔。${'甲'.repeat(51)}`
  const para2 = `渡口开着一家茶馆。${'乙'.repeat(51)}`
  const para3 = `铁匠在铺子里锻造兵刃。${'丙'.repeat(49)}`
  const longText = [para1, para2, para3].join('\n\n')
  const imported = await store.importText({ text: longText, fileName: '长篇.txt', materialRole: 'author-material', chunkSize: 100, chunkOverlap: 0, embedder: a.embedder })
  assert.equal(imported.success, true)
  assert.ok(imported.chunkCount >= 2)
  const before = await store.getChunks(imported.docId)
  assert.ok(before.every(chunk => chunk.vectorState === 'embedded'))

  // edit one character inside para2 (same length keeps chunk boundaries): unchanged chunk text keeps its vector
  const copy = await store.readDocumentCopy(imported.docId)
  const newText = longText.replace('乙', '丁')
  const saved = await store.saveDocumentCopy(imported.docId, newText, copy.contentHash, { embedder: a.embedder })
  assert.equal(saved.success, true)
  assert.equal(saved.copy.indexStatus, 'current')
  const after = await store.getChunks(imported.docId)
  assert.equal(after.length, before.length)
  let unchangedCount = 0
  for (let index = 0; index < after.length; index += 1) {
    if (after[index].text === before[index].text) {
      unchangedCount += 1
      assert.equal(after[index].vectorState, 'embedded', `unchanged chunk ${index} keeps its vector`)
    }
  }
  assert.ok(unchangedCount >= 1, 'at least the first chunk is unchanged and must keep its carried vector')
  const pendingIds = after.filter(chunk => chunk.vectorState === 'pending').map(chunk => chunk.text)
  assert.ok(pendingIds.length >= 1)
  assert.ok(pendingIds.every(text => text.includes('丁')))

  // wrong embedder identity does nothing
  const wrong = trackedAxis({ fingerprint: 'test|rb|fill-other' })
  const noop = await store.fillDocumentVectors(imported.docId, { embedder: wrong.embedder })
  assert.equal(noop.processed, 0)
  assert.equal(wrong.calls.length, 0)
  assert.equal(noop.remaining, pendingIds.length)

  // matching embedder fills exactly the pending chunks
  a.calls.length = 0
  const filled = await store.fillDocumentVectors(imported.docId, { embedder: a.embedder, batchSize: 1 })
  assert.equal(filled.processed, pendingIds.length)
  assert.equal(filled.remaining, 0)
  assert.equal(a.calls.length, pendingIds.length)
  assert.deepEqual(a.calls.flat().sort(), [...pendingIds].sort())
  assert.ok((await store.getChunks(imported.docId)).every(chunk => chunk.vectorState === 'embedded'))
  assert.equal(store.getEmbeddingSpaces().activeGeneration, 1)
})
