// P2-7b: knowledge base integration over the SQLite knowledge store (`host/knowledge` dist).
// Upstream `registerKBController()` registers kb:* channels + dialog:select-knowledge-files; the esbuild plugin
// redirects `../knowledge-base` (knowledge-base-loader) and `../services/generation-knowledge-source`
// (generation-controller) to src/adapters/*. Real upstream kb-controller → adapter → @pagekin/host-knowledge
// (kb_* tables in the project DB), with upstream HTTP embeddings (loopback OpenAI-compatible mock).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import crypto from 'node:crypto'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'

const dataDir = makeTempDataDir('pagekin-host-t08-')
const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------------------------------------
// Deterministic loopback OpenAI-compatible embedding mock (POST /v1/embeddings)
//   - 64-dim bag-of-Han-characters (+ lowercase latin/digit words) hashed into 2 buckets per token,
//     L2-normalised: documents sharing characters with the query get higher cosine similarity even when
//     no Chinese bigram term matches (semantic-only hit), and vectors are fully deterministic.
// ---------------------------------------------------------------------------------------------
const EMBED_DIM = 64
function tokenize(text) {
  const tokens = []
  for (const match of String(text).toLowerCase().matchAll(/\p{Script=Han}|[a-z0-9]+/gu)) tokens.push(match[0])
  return tokens
}
function fnv1a(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}
function embedText(text) {
  const vec = new Array(EMBED_DIM).fill(0)
  for (const token of tokenize(text)) {
    const h = fnv1a(token)
    vec[h % EMBED_DIM] += 1
    vec[(h >>> 11) % EMBED_DIM] += 0.5
  }
  let norm = Math.sqrt(vec.reduce((sum, value) => sum + value * value, 0))
  if (norm === 0) norm = 1
  return vec.map((value) => value / norm)
}
async function startMockEmbeddingServer() {
  const requests = []
  let delayMs = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', async () => {
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = null }
      const pathname = String(req.url ?? '/').split('?')[0]
      const inputs = Array.isArray(body?.input) ? body.input : (typeof body?.input === 'string' ? [body.input] : [])
      const record = {
        method: req.method,
        path: pathname,
        authorization: req.headers.authorization ?? null,
        model: body?.model ?? null,
        inputs,
      }
      requests.push(record)
      if (req.method !== 'POST' || !/\/embeddings$/.test(pathname)) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: { message: 'not found' } }))
        return
      }
      if (delayMs > 0) await sleep(delayMs)
      const model = String(body?.model || 'mock-embed-small')
      const data = inputs.map((text, index) => ({ object: 'embedding', index, embedding: embedText(text) }))
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ object: 'list', data, model, usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 } }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    requests,
    setDelay(ms) { delayMs = ms },
    reset() { requests.length = 0 },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Runtime helpers
// ---------------------------------------------------------------------------------------------
let runtime
let runtime2
let client
let client2
let mock
const events = []
const events2 = []
const state = {}

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  try { if (runtime2 && !runtime2.closed) await runtime2.close() } catch { /* ignore */ }
  try { if (mock) await mock.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

async function envelope(c, name, ...args) {
  return await c.invokeEnvelope(name, ...args)
}
async function ok(c, name, ...args) {
  const result = await envelope(c, name, ...args)
  assert.equal(result.error, undefined, `${name} must resolve, got ${JSON.stringify(result.error)}`)
  return result.value
}
async function rejected(c, name, ...args) {
  const result = await envelope(c, name, ...args)
  assert.ok(result.error, `${name} must reject, got value ${JSON.stringify(result.value)}`)
  return result.error
}

const A1_TEXT = '清晨的渡口雾气未散，船夫整理着账本，记下昨夜的潮位。'
const A2_TEXT = '老船夫把渡船停在港口，翻开旧账，数着那本册子里的银两。'
const PLAN_TEXT = '人物小传：沈青，青石镇药铺学徒，雪夜拾得旧铜镜。'
const KB_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] }
const AUTHOR_INPUTS = [
  { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
  { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 60, wordsPerChapter: 2800 }) },
  { id: 'draft:target-units', text: '300' },
]

test('boot: 294 channels = 273 upstream + 21 host:*; kb:* 19 + dialog:select-knowledge-files registered by registerKBController', async () => {
  runtime = createHostRuntime({
    dataDir,
    consoleWarnings: false,
    transport: { sendToRenderer: (channel, payload) => events.push({ channel, payload, at: Date.now() }) },
  })
  client = createRendererClient(runtime)
  const info = await runtime.start()
  assert.equal(info.channels.total, 328)
  assert.equal(info.channels.upstream, 305)
  assert.equal(info.channels.test, 23)
  const catalog = runtime.router.getChannelCatalog()
  const kb = catalog.filter((entry) => entry.channel.startsWith('kb:'))
  assert.equal(kb.length, 19)
  assert.ok(kb.every((entry) => entry.kind === 'upstream-controller'))
  assert.ok(catalog.some((entry) => entry.channel === 'dialog:select-knowledge-files' && entry.kind === 'upstream-controller'))
  for (const ch of ['kb:stats', 'kb:list-documents', 'kb:import-text', 'kb:import-reference-text', 'kb:search', 'kb:search-writing-context',
    'kb:clear-all', 'kb:backfill-vectors', 'kb:fill-document-vectors', 'kb:get-vector-rebuild-status', 'kb:rebuild-stop', 'kb:get-vectorless-count']) {
    assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
  }
})

test('project A seed: dialog:select-folder → project:create → project:open (session lease) → blueprint ch1', async () => {
  runtime.queueDialogResult('pickDirectory', dataDir)
  const grant = await ok(client, 'dialog:select-folder', 'project-create')
  const created = await ok(client, 'project:create', { name: 'P27b知识库切片', parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 't08-create-A')
  assert.equal(created.success, true)
  const opened = await ok(client, 'project:open', created.projectPath, 't08-open-A')
  assert.equal(opened.success, true)
  assert.equal(opened.dbReady, true)
  assert.equal(typeof opened.project.sessionLease, 'string')
  state.projectA = { id: opened.project.id, path: opened.project.path }
  state.ctxA = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
  assert.deepEqual(await ok(client, 'db:project-core-update', {
    writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
    synopsis: '一枚铜镜，一桩旧案。', totalChapters: 60, wordsPerChapter: 2800,
  }, state.projectA.path, state.ctxA), { success: true })
  assert.deepEqual(await ok(client, 'db:blueprint-upsert', {
    chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
    suspenseHook: '镜中多了一道影子', userGuidance: '', notes: '', notesUpdatedAt: '',
    startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
  }, state.projectA.path, state.ctxA), { success: true })
})

test('kb without embedding model: import-text / list-documents / stats / copy / FTS fallback partial Chinese terms / planning import / conflicts / cancel', async () => {
  const pp = state.projectA.path
  const ctx = state.ctxA
  // Empty text rejected with upstream error code.
  const empty = await ok(client, 'kb:import-text', '   ', '空白.txt', pp, ctx)
  assert.deepEqual(empty, { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' })

  const a1 = await ok(client, 'kb:import-text', A1_TEXT, '第1章 渡口 正文.md', pp, ctx)
  assert.equal(a1.success, true)
  assert.match(a1.docId, /^[0-9a-f-]{36}$/)
  assert.equal(a1.chunkCount, 1)
  assert.deepEqual(a1.replaced, [])
  const a2 = await ok(client, 'kb:import-text', A2_TEXT, '第2章 清账 正文.md', pp, ctx)
  assert.equal(a2.success, true)
  assert.equal(a2.chunkCount, 1)
  state.docA1 = a1.docId
  state.docA2 = a2.docId

  let docs = await ok(client, 'kb:list-documents', pp, ctx)
  assert.equal(docs.length, 2)
  const d1 = docs.find((doc) => doc.id === a1.docId)
  const d2 = docs.find((doc) => doc.id === a2.docId)
  assert.equal(d1.fileName, '第1章 渡口 正文.md')
  assert.equal(d1.materialRole, 'finalized-chapter')
  assert.equal(d1.role, 'finalized-chapter')
  assert.equal(d1.chapterNumber, 1)
  assert.equal(d1.chapterTitle, '渡口')
  assert.equal(d1.chunkCount, 1)
  assert.equal(d2.chapterNumber, 2)
  assert.equal(d2.role, 'finalized-chapter')
  assert.equal(await ok(client, 'kb:list-stale-documents', pp, ctx).then((list) => list.length), 0)

  const stats = await ok(client, 'kb:stats', pp, ctx)
  assert.deepEqual(stats, { documentCount: 2, totalChunks: 2, vectorDimension: 0 })

  const copy = await ok(client, 'kb:read-document-copy', a1.docId, pp, ctx)
  assert.equal(copy.available, true)
  assert.equal(copy.content, A1_TEXT)
  assert.equal(copy.contentHash, sha(A1_TEXT))
  assert.equal(copy.indexStatus, 'current')
  assert.equal(copy.edited, false)

  // Full-text fallback: "渡口账本" → knowledgeTerms bigrams [渡口, 口账, 账本]; doc A1 matches 渡口 & 账本.
  const hits = await ok(client, 'kb:search', '渡口账本', 5, pp, ctx)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].docId, a1.docId)
  assert.equal(hits[0].fileName, '第1章 渡口 正文.md')
  assert.equal(hits[0].score, 0.5)
  assert.equal(hits[0].role, 'finalized-chapter')
  assert.equal(hits[0].matchedBy, 'words')
  assert.ok(hits[0].text.includes('渡口') && hits[0].text.includes('账本'))
  // Partial Chinese word ("渡船" 2 chars) hits A2 only; no embeddings → semantic-only query "账银" hits nothing.
  const hits2 = await ok(client, 'kb:search', '渡船', 5, pp, ctx)
  assert.equal(hits2.length, 1)
  assert.equal(hits2[0].docId, a2.docId)
  assert.equal(hits2[0].score, 0.5)
  assert.equal((await ok(client, 'kb:search', '账银', 5, pp, ctx)).length, 0)
  const writing = await ok(client, 'kb:search-writing-context', '渡口', 5, pp, ctx)
  assert.equal(writing.length, 1)
  assert.equal(writing[0].docId, a1.docId)

  // save-document-copy: bad hash rejected; edited copy re-chunked/indexed; search sees new text.
  const badCopy = await ok(client, 'kb:save-document-copy', a1.docId, `${A1_TEXT}补记`, sha('wrong'), pp, ctx)
  assert.equal(badCopy.success, false)
  assert.equal(badCopy.error, 'KNOWLEDGE_BASE_COPY_CHANGED')
  const A1_EDITED = `${A1_TEXT}\n\n补记：当夜潮水涨了三寸。`
  const saved = await ok(client, 'kb:save-document-copy', a1.docId, A1_EDITED, sha(A1_TEXT), pp, ctx)
  assert.equal(saved.success, true)
  assert.equal(saved.copy.available, true)
  assert.equal(saved.copy.edited, true)
  assert.equal(saved.copy.indexStatus, 'current')
  assert.equal(saved.copy.contentHash, sha(A1_EDITED))
  const copyAfter = await ok(client, 'kb:read-document-copy', a1.docId, pp, ctx)
  assert.equal(copyAfter.content, A1_EDITED)
  assert.equal(copyAfter.indexStatus, 'current')
  const hits3 = await ok(client, 'kb:search', '三寸', 5, pp, ctx)
  assert.equal(hits3.length, 1)
  assert.equal(hits3[0].docId, a1.docId)
  assert.ok(hits3[0].text.includes('三寸'))
  state.textA1Edited = A1_EDITED

  // Planning material import: conflicts + idempotent same text + numbered copy on different text.
  const conflicts0 = await ok(client, 'kb:planning-import-conflicts', [{ fileName: '人物小传.md', text: PLAN_TEXT }], pp, ctx)
  assert.deepEqual(conflicts0, [])
  const plan = await ok(client, 'kb:import-planning-text', PLAN_TEXT, '人物小传.md', pp, [], 't08-plan-1', ctx)
  assert.equal(plan.success, true)
  assert.equal(plan.chunkCount, 1)
  state.docPlan = plan.docId
  const conflicts1 = await ok(client, 'kb:planning-import-conflicts', [{ fileName: '人物小传.md', text: '另一份不同的资料' }], pp, ctx)
  assert.equal(conflicts1.length, 1)
  assert.equal(conflicts1[0].fileName, '人物小传.md')
  assert.equal(conflicts1[0].documents.length, 1)
  assert.equal(conflicts1[0].documents[0].id, plan.docId)
  assert.equal(conflicts1[0].documents[0].contentHash, sha(PLAN_TEXT))
  assert.equal(conflicts1[0].documents[0].edited, false)
  assert.deepEqual(await ok(client, 'kb:planning-import-conflicts', [{ fileName: '人物小传.md', text: PLAN_TEXT }], pp, ctx), [])
  const planIdem = await ok(client, 'kb:import-planning-text', PLAN_TEXT, '人物小传.md', pp, [], 't08-plan-2', ctx)
  assert.equal(planIdem.success, true)
  assert.equal(planIdem.docId, plan.docId)
  assert.deepEqual(planIdem.replaced, [])
  assert.deepEqual(await ok(client, 'kb:cancel-planning-import', pp, 'no-such-import', ctx), { success: true })

  docs = await ok(client, 'kb:list-documents', pp, ctx)
  assert.equal(docs.length, 3)
  const planDoc = docs.find((doc) => doc.id === plan.docId)
  assert.equal(planDoc.fileName, '人物小传.md')
  assert.equal(planDoc.materialRole, 'author-material')
  assert.equal(planDoc.role, 'author-material')
  assert.equal((await ok(client, 'kb:stats', pp, ctx)).documentCount, 3)

  // No embedding model configured → rebuild/fill/vectorless endpoints report unconfigured.
  assert.deepEqual(await ok(client, 'kb:fill-document-vectors', a1.docId, pp, ctx), { success: true })
  const backfillUnconfigured = await ok(client, 'kb:backfill-vectors', pp, ctx)
  assert.equal(backfillUnconfigured.success, false)
  assert.equal(backfillUnconfigured.errorCode, 'EMBEDDING_MODEL_NOT_CONFIGURED')
  const vectorlessUnconfigured = await ok(client, 'kb:get-vectorless-count', pp, ctx)
  assert.equal(vectorlessUnconfigured.success, false)
  assert.equal(vectorlessUnconfigured.errorCode, 'EMBEDDING_MODEL_NOT_CONFIGURED')
  const statusUnconfigured = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(statusUnconfigured.embeddingConfigured, false)
  assert.equal(statusUnconfigured.canRebuild, false)
  assert.equal(statusUnconfigured.totalChunks, 0)
  assert.equal(statusUnconfigured.activeVectorDimension, 0)
  assert.deepEqual(await ok(client, 'kb:tidy-stop', pp, ctx), { success: true })
  assert.deepEqual(await ok(client, 'kb:rebuild-stop', pp, ctx), { success: true })
  // kb:search-writing-context also falls back to FTS when embedding config is absent.
  const writingPlan = await ok(client, 'kb:search-writing-context', '铜镜', 5, pp, ctx)
  assert.equal(writingPlan.length, 1)
  assert.equal(writingPlan[0].docId, plan.docId)
  const plan2 = await ok(client, 'kb:import-planning-text', '人物小传二：配角陆沉，沉默寡言，擅长修伞。', '人物小传.md', pp, [], 't08-plan-3', ctx)
  assert.equal(plan2.success, true)
  assert.notEqual(plan2.docId, plan.docId)
  const docsAfterNumbering = await ok(client, 'kb:list-documents', pp, ctx)
  assert.equal(docsAfterNumbering.find((doc) => doc.id === plan2.docId).fileName, '人物小传 (2).md')
  state.docPlan2 = plan2.docId
})

test('generation:prepare-draft-context captures v2 knowledge snapshot from kb (author lane passages, verified via guardKnowledge)', async () => {
  const genModel = {
    id: 'kb-test-gen-model', name: 'KB 测试写作模型', provider: 'custom', protocol: 'openai',
    modelName: 'mock-writer', apiKey: 'sk-local-test-key-1234567890', baseUrl: 'http://127.0.0.1:9/v1',
    temperature: 0.7, maxTokens: 2048,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
  }
  assert.deepEqual(await ok(client, 'llm:save-model', genModel), { success: true })
  state.genModel = genModel
  const prepReq = {
    chapterNumber: 1, modelId: genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
    authorInputs: AUTHOR_INPUTS, query: KB_QUERY, selectedDraftIds: [],
  }
  const prepared = await ok(client, 'generation:prepare-draft-context', prepReq, state.ctxA)
  assert.match(prepared.preparationId, /^[0-9a-f-]{36}$/)
  const snap = prepared.knowledgeSnapshot
  assert.equal(snap.version, 2)
  assert.equal(snap.purpose, 'chapter-draft')
  assert.equal(snap.chapterNumber, 1)
  assert.deepEqual(snap.query, KB_QUERY)
  assert.equal(snap.outcome.kind, 'searched')
  const authorLane = snap.lanes.find((lane) => lane.lane === 'author')
  const historyLane = snap.lanes.find((lane) => lane.lane === 'history')
  assert.equal(authorLane.documents, 2)
  assert.equal(authorLane.staleDocuments, 0)
  assert.equal(historyLane.documents, 0)
  assert.ok(snap.passages.length >= 1, `expected kb passages, got ${JSON.stringify(snap.passages)}`)
  const planPassage = snap.passages.find((passage) => passage.documentId === state.docPlan)
  assert.ok(planPassage, 'planning document passage missing from snapshot')
  assert.equal(planPassage.lane, 'author')
  assert.equal(planPassage.fileName, '人物小传.md')
  assert.ok(planPassage.text.includes('沈青'))
  assert.equal(planPassage.contentHash, sha(planPassage.text))
  assert.equal(planPassage.documentChunkCount, 1)
  assert.equal(planPassage.documentChunkSetHash, sha(JSON.stringify([planPassage.text])))
  assert.equal(planPassage.matchedBy, 'words')
  assert.ok(snap.passages.every((passage) => passage.lane === 'author'))
  assert.ok(snap.passages.some((passage) => passage.documentId === state.docPlan2 && passage.matchedBy === 'whole-library'))
  // Rerank not configured → original order with reason not-configured.
  assert.equal(snap.ranking.method, 'original')
  assert.equal(snap.ranking.reason, 'not-configured')
  state.prepared = prepared
})

test('mock embedding server: configure model → vectorless count → backfill-vectors → rebuild status → semantic search ranking → copy edit + fill-document-vectors', async () => {
  const pp = state.projectA.path
  const ctx = state.ctxA
  mock = await startMockEmbeddingServer()
  const embedModel = {
    id: 'kb-mock-embed', name: 'Mock Embedding 小模型', provider: 'custom', protocol: 'openai',
    modelName: 'mock-embed-small', apiKey: 'sk-mock-embed-key', baseUrl: `${mock.origin}/v1`,
    embeddingOptions: { chunkSize: 100, chunkOverlap: 10, batchSize: 2 },
    capabilities: { contextWindowTokens: 8192, maxOutputTokens: 0, reasoning: false, structuredOutput: false, usage: true },
    purposes: ['embedding'],
  }
  assert.deepEqual(await ok(client, 'llm:save-model', embedModel), { success: true })
  assert.deepEqual(await ok(client, 'llm:set-default-embedding-model', embedModel.id), { success: true })
  assert.equal(await ok(client, 'llm:get-default-embedding-model'), embedModel.id)
  state.embedModel = embedModel

  const stats0 = await ok(client, 'kb:stats', pp, ctx)
  assert.equal(stats0.documentCount, 4)
  assert.equal(stats0.totalChunks, 4)
  assert.equal(stats0.vectorDimension, 0)
  const vectorless0 = await ok(client, 'kb:get-vectorless-count', pp, ctx)
  assert.equal(vectorless0.count, 4)
  assert.equal(vectorless0.resumable, undefined)
  const status0 = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(status0.embeddingConfigured, true)
  assert.equal(status0.canRebuild, true)
  assert.equal(status0.totalChunks, 4)
  assert.equal(status0.vectorlessCount, 4)
  assert.equal(status0.activeVectorDimension, 0)

  mock.reset()
  const backfill = await ok(client, 'kb:backfill-vectors', pp, ctx)
  assert.equal(backfill.success, true)
  assert.equal(backfill.processed, 4)
  assert.equal(backfill.failed, 0)
  assert.equal(backfill.stopped, undefined)
  assert.ok(mock.requests.length >= 1, 'embedding mock should have been called')
  assert.ok(mock.requests.every((request) => request.method === 'POST' && request.path === '/v1/embeddings'))
  assert.ok(mock.requests.every((request) => request.authorization === 'Bearer sk-mock-embed-key'))
  assert.ok(mock.requests.every((request) => request.model === 'mock-embed-small'))
  const embeddedInputs = mock.requests.reduce((sum, request) => sum + request.inputs.length, 0)
  // Probe chunk is embedded first and reused (no second request); the remaining chunks are batched (batchSize 2).
  assert.equal(embeddedInputs, 4, `expected probe + remaining 3 chunks = 4 embedded inputs, got ${embeddedInputs} inputs in ${mock.requests.length} requests`)
  assert.ok(mock.requests.length >= 2, `expected multiple batched embedding requests, got ${mock.requests.length}`)

  const status1 = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(status1.embeddingConfigured, true)
  assert.equal(status1.canRebuild, true)
  assert.equal(status1.totalChunks, 4)
  assert.equal(status1.vectorlessCount, 0)
  assert.equal(status1.activeVectorDimension, EMBED_DIM)
  assert.equal(status1.resumable, undefined)
  assert.equal(status1.rebuilding, undefined)
  assert.equal((await ok(client, 'kb:get-vectorless-count', pp, ctx)).count, 0)
  const stats1 = await ok(client, 'kb:stats', pp, ctx)
  assert.equal(stats1.vectorDimension, EMBED_DIM)

  // Semantic-only query: "账银" has bigram term 账银 (no doc contains it → FTS empty) but shares characters
  // 账 + 银 with doc A2 (2 tokens) vs doc A1 (1 token) → vector search must rank A2 first with score > 0.5.
  const semantic = await ok(client, 'kb:search', '账银', 5, pp, ctx)
  assert.ok(semantic.length >= 1, 'semantic search should hit via vectors')
  assert.equal(semantic[0].docId, state.docA2)
  assert.ok(semantic[0].score > 0.5, `vector score should exceed 0.5, got ${semantic[0].score}`)
  assert.ok(semantic[0].similarity > 0, `similarity should be positive, got ${semantic[0].similarity}`)
  assert.equal(semantic[0].matchedBy, 'meaning')
  assert.equal(semantic[0].ranking, 'vector')
  assert.equal(semantic[0].role, 'finalized-chapter')
  assert.ok(semantic[0].text.includes('银两'))
  // Hybrid query with both words & vectors: A1 still ranks (score from vector/word fusion).
  const hybrid = await ok(client, 'kb:search', '渡口账本', 5, pp, ctx)
  assert.ok(hybrid.length >= 1)
  assert.ok(hybrid.some((hit) => hit.docId === state.docA1))
  // vectorless count / stats after backfill are persisted in the dedicated knowledge.db (`kb_*` tables),
  // NOT in project.db (upstream schema fingerprint verification rejects extra tables in project.db).
  const kbDbPath = path.join(pp, '.ai-novel', 'knowledge.db')
  assert.ok(fs.existsSync(kbDbPath) && fs.statSync(kbDbPath).size > 0, 'knowledge.db should exist with kb_* tables')
  assert.equal(fs.readFileSync(kbDbPath).subarray(0, 15).toString('utf8'), 'SQLite format 3')

  // Edit A2 copy → new chunk text is pending in active space → kb:fill-document-vectors embeds it.
  const A2_EDITED = `${A2_TEXT}\n\n补记：三更时分，银两清点完毕，渡船离港。`
  const saved2 = await ok(client, 'kb:save-document-copy', state.docA2, A2_EDITED, sha(A2_TEXT), pp, ctx)
  assert.equal(saved2.success, true)
  assert.equal(saved2.copy.edited, true)
  assert.equal(saved2.copy.indexStatus, 'current')
  assert.equal((await ok(client, 'kb:get-vectorless-count', pp, ctx)).count, 1)
  mock.reset()
  assert.deepEqual(await ok(client, 'kb:fill-document-vectors', state.docA2, pp, ctx), { success: true })
  assert.ok(mock.requests.length >= 1, 'fill-document-vectors should call the embedding endpoint')
  assert.ok(mock.requests.every((request) => request.path === '/v1/embeddings'))
  assert.equal((await ok(client, 'kb:get-vectorless-count', pp, ctx)).count, 0)
  assert.equal((await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)).vectorlessCount, 0)
  const semantic2 = await ok(client, 'kb:search', '账银', 5, pp, ctx)
  assert.equal(semantic2[0].docId, state.docA2)
  assert.ok(semantic2[0].score > 0.5)
  state.textA2Edited = A2_EDITED
})

test('project B: slow rebuild progress events, kb:rebuild-stop keeps partial vectors (resumable), resume backfill completes; legacy vectors.json barrier', async () => {
  // Switch to a second project so A stays intact for the restart test.
  runtime.queueDialogResult('pickDirectory', dataDir)
  const grant = await ok(client, 'dialog:select-folder', 'project-create')
  const created = await ok(client, 'project:create', { name: 'P27b重建进度', parentGrantId: grant.grantId, genre: '都市', targetAudience: '青年', writingLanguage: 'zh-CN' }, 't08-create-B')
  assert.equal(created.success, true, `project:create B failed: ${JSON.stringify(created)}`)
  const opened = await ok(client, 'project:open', created.projectPath, 't08-open-B')
  assert.equal(opened.success, true, `project:open B failed: ${JSON.stringify(opened)}`)
  state.projectB = { id: opened.project.id, path: opened.project.path }
  state.ctxB = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
  const pp = state.projectB.path
  const ctx = state.ctxB

  // Independent store: project B starts with empty kb.
  assert.deepEqual(await ok(client, 'kb:stats', pp, ctx), { documentCount: 0, totalChunks: 0, vectorDimension: 0 })

  // Disable embedding config temporarily so import stays text-only.
  assert.deepEqual(await ok(client, 'llm:set-default-embedding-model', null), { success: true })
  const baseParagraphs = [
    '回廊尽头的灯影摇摇晃晃，少年把油纸伞靠在斑驳的墙边，听见雨点敲打青瓦的声音。',
    '老管家端来一盏热茶，茶香里混着淡淡的药味，他说起二十年前那场大火与失落的账册。',
    '后院的石阶上生满青苔，月光照见井沿的水痕，像有人刚刚从这里走过，留下一串湿脚印。',
    '少女从袖中取出碎银放在桌上，低声问他是否愿意带她离开这座被雾气包围的古城。',
    '远处的钟楼敲了十二下，渡船在江面缓缓靠岸，船头的灯笼映出水面上一道细长的倒影。',
    '他终于点头，把碎银收进怀里，转身推开吱呀作响的木门，夜风裹着细雨扑面而来。',
  ]
  // ~2.4k chars → 5–6 chunks at default chunkSize 500/overlap 50 (text-only import without embedding model).
  const paragraphs = Array.from({ length: 24 }, (_, index) => `第${index + 1}段：${baseParagraphs[index % baseParagraphs.length]}${baseParagraphs[(index + 2) % baseParagraphs.length]}`)
  const longText = paragraphs.join('\n\n')
  const imported = await ok(client, 'kb:import-text', longText, '第3章 雨夜回廊 正文.md', pp, ctx)
  assert.equal(imported.success, true)
  assert.ok(imported.chunkCount >= 4, `expected several chunks, got ${imported.chunkCount}`)
  assert.ok(longText.length > 1500, `long text length ${longText.length}`)
  state.docB = imported.docId
  state.chunksB = imported.chunkCount
  assert.equal((await ok(client, 'kb:stats', pp, ctx)).totalChunks, imported.chunkCount)
  assert.equal((await ok(client, 'kb:get-vectorless-count', pp, ctx)).success, false)

  // Slow embedding mock: batchSize 1 + 350ms per request, quiet window 1s → kb:rebuild-progress event.
  const slowModel = { ...state.embedModel, id: 'kb-mock-embed-slow', modelName: 'mock-embed-slow', embeddingOptions: { chunkSize: 100, chunkOverlap: 10, batchSize: 1 } }
  assert.deepEqual(await ok(client, 'llm:save-model', slowModel), { success: true })
  assert.deepEqual(await ok(client, 'llm:set-default-embedding-model', slowModel.id), { success: true })
  mock.reset()
  mock.setDelay(350)
  const mark = events.length
  const backfillPromise = ok(client, 'kb:backfill-vectors', pp, ctx)
  let progressEvent = null
  const deadline = Date.now() + 8000
  while (Date.now() < deadline && !progressEvent) {
    await sleep(40)
    progressEvent = events.slice(mark).find((event) => event.channel === 'kb:rebuild-progress'
      && event.payload && event.payload.ended !== true && typeof event.payload.total === 'number' && event.payload.total > 0
      && event.payload.projectPath === pp)?.payload ?? null
  }
  assert.ok(progressEvent, 'expected kb:rebuild-progress event while backfill is running')
  assert.equal(progressEvent.total, imported.chunkCount)
  assert.ok(typeof progressEvent.done === 'number' && progressEvent.done >= 0)
  const statusDuring = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(statusDuring.embeddingConfigured, true)
  assert.equal(statusDuring.totalChunks, imported.chunkCount)
  assert.ok(statusDuring.rebuilding && statusDuring.rebuilding.total === imported.chunkCount, `expected rebuilding progress, got ${JSON.stringify(statusDuring.rebuilding)}`)

  // Stop mid-rebuild: abort current request, keep written vectors, report stopped/processed/failed.
  assert.deepEqual(await ok(client, 'kb:rebuild-stop', pp, ctx), { success: true })
  const stopped = await backfillPromise
  assert.equal(stopped.success, true)
  assert.equal(stopped.stopped, true)
  assert.ok(stopped.processed >= 1, `expected at least one stored vector, got ${JSON.stringify(stopped)}`)
  assert.ok(stopped.failed >= 1, `expected remaining chunks, got ${JSON.stringify(stopped)}`)
  assert.equal(stopped.processed + stopped.failed, imported.chunkCount)
  const vectorlessStopped = await ok(client, 'kb:get-vectorless-count', pp, ctx)
  assert.equal(vectorlessStopped.count, stopped.failed)
  assert.equal(vectorlessStopped.resumable, true)
  const statusStopped = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(statusStopped.vectorlessCount, stopped.failed)
  assert.equal(statusStopped.resumable, true)
  assert.equal(statusStopped.rebuilding, undefined)
  // ended event after stop.
  await sleep(50)
  const endedEvent = events.slice(mark).find((event) => event.channel === 'kb:rebuild-progress' && event.payload && event.payload.ended === true && event.payload.projectPath === pp)
  assert.ok(endedEvent, 'expected kb:rebuild-progress ended event after rebuild-stop')

  // Resume with fast mock: completes remaining chunks and activates the space.
  mock.reset()
  mock.setDelay(0)
  const resumed = await ok(client, 'kb:backfill-vectors', pp, ctx)
  assert.equal(resumed.success, true)
  assert.equal(resumed.processed, stopped.failed)
  assert.equal(resumed.failed, 0)
  assert.equal(resumed.stopped, undefined)
  const statusResumed = await ok(client, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(statusResumed.vectorlessCount, 0)
  assert.equal(statusResumed.activeVectorDimension, EMBED_DIM)
  assert.equal(statusResumed.resumable, undefined)
  const hitsB = await ok(client, 'kb:search', '渡船', 5, pp, ctx)
  assert.ok(hitsB.length >= 1)
  assert.equal(hitsB[0].docId, state.docB)
  assert.ok(hitsB[0].score >= 0.5)

  // Legacy migration barrier: vectors.json / journal block all kb operations with LEGACY_VECTOR_MIGRATION_BLOCKED.
  const legacyFile = path.join(pp, '.ai-novel', 'vectors.json')
  fs.writeFileSync(legacyFile, '{"legacy":true}')
  try {
    const blocked = await ok(client, 'kb:stats', pp, ctx)
    assert.equal(blocked.success, false)
    assert.equal(blocked.errorCode, 'LEGACY_VECTOR_MIGRATION_BLOCKED')
    assert.equal(blocked.failure.code, 'LEGACY_VECTOR_MIGRATION_BLOCKED')
    fs.writeFileSync(path.join(pp, '.ai-novel', 'vectors.json.migration-journal.json'), '{}')
    const blockedSearch = await ok(client, 'kb:search', '渡船', 5, pp, ctx)
    assert.equal(blockedSearch.success, false)
    assert.equal(blockedSearch.errorCode, 'LEGACY_VECTOR_MIGRATION_BLOCKED')
  } finally {
    fs.rmSync(legacyFile, { force: true })
    fs.rmSync(path.join(pp, '.ai-novel', 'vectors.json.migration-journal.json'), { force: true })
  }
  assert.equal((await ok(client, 'kb:stats', pp, ctx)).documentCount, 1)
  // Restore project A's embedding model as the default so its persisted vectors match after restart.
  assert.deepEqual(await ok(client, 'llm:set-default-embedding-model', state.embedModel.id), { success: true })
})

test('restart on same dataDir: project A kb docs/copies/vectors persist (kb_* tables in .ai-novel/knowledge.db), semantic search works after project:open', async () => {
  await runtime.close()
  runtime = null
  runtime2 = createHostRuntime({
    dataDir,
    consoleWarnings: false,
    transport: { sendToRenderer: (channel, payload) => events2.push({ channel, payload, at: Date.now() }) },
  })
  client2 = createRendererClient(runtime2)
  const info = await runtime2.start()
  assert.equal(info.channels.total, 328)
  assert.equal(info.channels.upstream, 305)
  assert.equal(info.channels.test, 23)
  const opened = await ok(client2, 'project:open', state.projectA.path, 't08-open-A2')
  assert.equal(opened.success, true)
  const ctx2 = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
  assert.notEqual(ctx2.leaseId, state.ctxA.leaseId)
  state.ctxA2 = ctx2
  const pp = opened.project.path

  const stats = await ok(client2, 'kb:stats', pp, ctx2)
  assert.deepEqual(stats, { documentCount: 4, totalChunks: 4, vectorDimension: EMBED_DIM })
  const docs = await ok(client2, 'kb:list-documents', pp, ctx2)
  assert.equal(docs.length, 4)
  const a1 = docs.find((doc) => doc.id === state.docA1)
  const a2 = docs.find((doc) => doc.id === state.docA2)
  assert.equal(a1.chunkCount, 1)
  assert.equal(a2.chunkCount, 1)
  assert.ok(docs.some((doc) => doc.id === state.docPlan && doc.role === 'author-material'))
  assert.ok(docs.some((doc) => doc.id === state.docPlan2 && doc.fileName === '人物小传 (2).md'))
  const copyA1 = await ok(client2, 'kb:read-document-copy', state.docA1, pp, ctx2)
  assert.equal(copyA1.available, true)
  assert.equal(copyA1.content, state.textA1Edited)
  assert.equal(copyA1.edited, true)
  assert.equal(copyA1.indexStatus, 'current')
  const copyA2 = await ok(client2, 'kb:read-document-copy', state.docA2, pp, ctx2)
  assert.equal(copyA2.content, state.textA2Edited)
  assert.equal(copyA2.indexStatus, 'current')
  const status = await ok(client2, 'kb:get-vector-rebuild-status', pp, ctx2)
  assert.equal(status.embeddingConfigured, true)
  assert.equal(status.totalChunks, 4)
  assert.equal(status.vectorlessCount, 0)
  assert.equal(status.activeVectorDimension, EMBED_DIM)
  assert.equal(status.canRebuild, true)

  // Query embedding still hits the loopback mock (config persisted in VELA_HOME); vectors persisted in DB.
  mock.reset()
  const semantic = await ok(client2, 'kb:search', '账银', 5, pp, ctx2)
  assert.ok(mock.requests.length >= 1, 'query embedding should call the mock after restart')
  assert.equal(mock.requests[0].path, '/v1/embeddings')
  assert.ok(semantic.length >= 1)
  assert.equal(semantic[0].docId, state.docA2)
  assert.ok(semantic[0].score > 0.5)
  assert.equal(semantic[0].matchedBy, 'meaning')
  const fts = await ok(client2, 'kb:search', '渡口', 5, pp, ctx2)
  assert.ok(fts.some((hit) => hit.docId === state.docA1))

  // Generation snapshot still captured from persisted kb after restart (guardKnowledge verifies it).
  const prepared = await ok(client2, 'generation:prepare-draft-context', {
    chapterNumber: 1, modelId: state.genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
    authorInputs: AUTHOR_INPUTS, query: KB_QUERY, selectedDraftIds: [],
  }, ctx2)
  assert.equal(prepared.knowledgeSnapshot.outcome.kind, 'searched')
  assert.equal(prepared.knowledgeSnapshot.lanes.find((lane) => lane.lane === 'author').documents, 2)
  assert.ok(prepared.knowledgeSnapshot.passages.length >= 1)
})

test('kb:clear-all empties kb_* tables/spaces for the project; generation snapshot falls back to empty lanes', async () => {
  const pp = state.projectA.path
  const ctx = state.ctxA2
  const cleared = await ok(client2, 'kb:clear-all', pp, ctx)
  assert.deepEqual(cleared, { success: true })
  assert.deepEqual(await ok(client2, 'kb:stats', pp, ctx), { documentCount: 0, totalChunks: 0, vectorDimension: 0 })
  assert.deepEqual(await ok(client2, 'kb:list-documents', pp, ctx), [])
  assert.deepEqual(await ok(client2, 'kb:search', '渡口', 5, pp, ctx), [])
  assert.equal((await ok(client2, 'kb:get-vectorless-count', pp, ctx)).count, 0)
  const status = await ok(client2, 'kb:get-vector-rebuild-status', pp, ctx)
  assert.equal(status.embeddingConfigured, true)
  assert.equal(status.canRebuild, false)
  assert.equal(status.totalChunks, 0)
  assert.equal(status.vectorlessCount, 0)
  assert.equal(status.activeVectorDimension, 0)

  const prepared = await ok(client2, 'generation:prepare-draft-context', {
    chapterNumber: 1, modelId: state.genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
    authorInputs: AUTHOR_INPUTS, query: KB_QUERY, selectedDraftIds: [],
  }, ctx)
  assert.equal(prepared.knowledgeSnapshot.outcome.kind, 'searched')
  assert.deepEqual(prepared.knowledgeSnapshot.lanes, [
    { lane: 'author', documents: 0, staleDocuments: 0 },
    { lane: 'history', documents: 0, staleDocuments: 0 },
  ])
  assert.deepEqual(prepared.knowledgeSnapshot.passages, [])
  // Embedding model is configured (custom mock, not SiliconFlow) → rerank stays unconfigured with upstream reason.
  assert.deepEqual(prepared.knowledgeSnapshot.ranking, { method: 'original', candidateCount: 0, reason: 'embedding-not-siliconflow' })

  // Re-import after clear works (tables reusable, spaces reset); embedding model is configured → auto-embedded.
  const again = await ok(client2, 'kb:import-text', '新的开始：渡口重新开张，账本焕然一新。', '第1章 重开 正文.md', pp, ctx)
  assert.equal(again.success, true)
  assert.equal(again.chunkCount, 1)
  assert.deepEqual(await ok(client2, 'kb:stats', pp, ctx), { documentCount: 1, totalChunks: 1, vectorDimension: EMBED_DIM })
  assert.equal((await ok(client2, 'kb:get-vectorless-count', pp, ctx)).count, 0)
  assert.equal((await ok(client2, 'kb:clear-all', pp, ctx)).success, true)
  assert.deepEqual(await ok(client2, 'kb:stats', pp, ctx), { documentCount: 0, totalChunks: 0, vectorDimension: 0 })
})
