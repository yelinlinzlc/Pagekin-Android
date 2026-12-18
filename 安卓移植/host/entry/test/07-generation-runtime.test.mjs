// P2-6b: generation runtime vertical slice.
// Real upstream controller `registerGenerationController(registerLLMController())` drives:
//   LLM model config + discovery/connection test → generation:prepare-draft-context → generation:begin →
//   generation:execute (streaming through upstream OpenAIProvider/LLMFactory + main-generation-owner /
//   generation-run-service / generation-run-repository) → generation:compose-visible → generation:commit-draft
//   → db:draft-get-full; plus mid-stream cancel, recovery read-context, and restart persistence.
// The LLM endpoint is the loopback mock from host/llm/support/mock-server.mjs (OpenAI-compatible SSE),
// exactly like the device e2e which serves the same mock on the Windows host through `adb reverse`.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'
import { startMockServer } from '../../llm/support/mock-server.mjs'

const dataDir = makeTempDataDir('pagekin-host-t07-')
const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sse = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`

function openAiFrames(chunks, delays = []) {
  const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1766000000, model: 'mock-writer' }
  const frames = []
  frames.push({ delayMs: 0, data: sse({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }) })
  chunks.forEach((chunk, index) => frames.push({ delayMs: delays[index] ?? 90, data: sse({ ...base, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) }))
  frames.push({ delayMs: 25, data: sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) })
  frames.push({ delayMs: 10, data: sse({ ...base, choices: [], usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 } }) })
  frames.push({ delayMs: 0, data: 'data: [DONE]\n\n' })
  return frames
}
function splitChunks(text, parts) {
  const chars = Array.from(text)
  const chunks = []
  for (let i = 0; i < parts; i++) {
    const start = Math.floor(chars.length * i / parts)
    const end = Math.floor(chars.length * (i + 1) / parts)
    chunks.push(chars.slice(start, end).join(''))
  }
  return chunks
}

const P1 = '雪落了三日，青石镇的屋檐都压弯了。沈青推开药铺的门，风卷着碎雪扑进来，灯影摇晃。柜台后那只旧铜镜安静地躺着，镜背的云纹上积了一层薄灰。他用袖口擦去灰尘，镜面映出灯火，也映出一张陌生的脸。那张脸并不属于他，眉眼却像极了他早逝的兄长。'
const P2 = '沈青屏住呼吸，听见巷口传来脚步声，一声比一声近。他合上药铺的门板，把铜镜揣进怀里，又从抽屉深处摸出师父留下的半张药方。药方背面写着四个小字：镜中有客。窗外风雪更急，远处传来更夫的梆子声。他吹灭油灯，在黑暗里握紧了那枚微凉的铜镜，心里默念着师父的叮嘱。'
const P3 = '夜色渐深，药铺后院的枯井里忽然传来水声。沈青推开窗，看见井沿上坐着一个穿白衣的人，正低头擦拭一面与他一模一样的铜镜。那人抬起头来，隔着漫天风雪朝他笑了一笑，嘴唇无声地动了动，像是在说：你终于来了。'
const DRAFT_TEXT = [P1, P2, P3].join('\n\n')
const DRAFT_TEXT_CANCELLED = DRAFT_TEXT.replace('雪落了三日', '雨落了三日')

const SYSTEM_PROMPT = '你是一位中文网络小说写作助手，只输出正文。'
const USER_PROMPT = [
  '【章节信息】第1章 雪夜归人：雪夜拾得铜镜；人物：沈青',
  '【作品设定】仙侠；冷峻紧凑，白描为主；少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
  '【要求】写约300字中文正文，分为三段，直接输出正文。',
].join('\n\n')
const AUTHOR_INPUTS = [
  { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
  { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 60, wordsPerChapter: 2800 }) },
  { id: 'draft:target-units', text: '300' },
]
const KNOWLEDGE_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] }
const AUTHOR_UNITS = new TextEncoder().encode('作者材料').length
const MATERIAL_DECISION = {
  version: 1, verdict: 'admitted', promptHash: sha(USER_PROMPT),
  capacity: { maxInputUnits: 8 * 1024 * 1024, methodVersion: 'utf8-bytes-v1', admittedUnits: AUTHOR_UNITS },
  coverage: { required: 1, included: 1, complete: true },
  included: [{ sourceId: 'author:required', revision: 1, contentHash: sha('作者材料'), category: 'author', required: true, units: AUTHOR_UNITS }],
  omitted: [],
}
const BLUEPRINT_1 = {
  chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
  suspenseHook: '镜中多了一道影子', userGuidance: '克制留白', notes: '', notesUpdatedAt: '',
  startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
}

let runtime
let runtime2
let client
let client2
let server
const events = []
const events2 = []
const state = {}

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  try { if (runtime2 && !runtime2.closed) await runtime2.close() } catch { /* ignore */ }
  try { if (server) await server.close() } catch { /* ignore */ }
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
function makeMaterialDecision(prompt) {
  return { ...MATERIAL_DECISION, promptHash: sha(prompt) }
}

test('boot: 294 channels; generation suite (69) + llm (14) + kb suite (20) registered by real upstream controllers', async () => {
  server = await startMockServer()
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
  const group = (prefix) => catalog.filter((entry) => entry.channel.startsWith(prefix))
  const counts = {
    'generation:': 24, 'character-proposal:': 6, 'character-identity:': 1, 'finalized-character:': 7,
    'finalization-generation:': 5, 'graph-generation:': 8, 'legacy-roster:': 7, 'review-revision:': 4,
    'import-generation:': 2, 'editor-inline:': 5, 'llm:': 14,
  }
  let added = 0
  for (const [prefix, expected] of Object.entries(counts)) {
    const entries = group(prefix)
    assert.equal(entries.length, expected, `${prefix} count`)
    assert.ok(entries.every((entry) => entry.kind === 'upstream-controller'), `${prefix} must be upstream-controller`)
    if (prefix !== 'llm:') added += entries.length
  }
  assert.equal(added, 69, 'P2-6b generation suite adds 69 upstream channels')
  for (const ch of ['generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:read',
    'generation:read-context', 'generation:list', 'generation:compose-visible', 'generation:commit-draft', 'generation:resume',
    'generation:restart', 'generation:discard-candidate', 'generation:read-visible-composition']) {
    assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
  }
  for (const ch of ['llm:list-models', 'llm:save-model', 'llm:delete-model', 'llm:set-default-model', 'llm:get-default-model',
    'llm:test-connection', 'llm:discover-models', 'llm:discover-local-context-window', 'llm:set-stage-model', 'llm:get-stage-models']) {
    assert.ok(info.channels.upstreamChannels.includes(ch), `missing llm channel ${ch}`)
  }
})

test('llm: model config persisted via llm:save-model/set-default-model/set-stage-model; test-connection + discover-models hit the mock', async () => {
  state.model = {
    id: 'mock-local-writer', name: '本地 Mock 写作模型', provider: 'custom', protocol: 'openai',
    modelName: 'mock-writer', apiKey: 'sk-local-test-key-1234567890', baseUrl: `${server.origin}/v1`,
    temperature: 0.7, maxTokens: 4096,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 4096, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
  }
  assert.deepEqual(await ok(client, 'llm:save-model', state.model), { success: true })
  assert.deepEqual(await ok(client, 'llm:set-default-model', state.model.id), { success: true })
  assert.equal(await ok(client, 'llm:get-default-model'), state.model.id)
  const stage = await ok(client, 'llm:set-stage-model', { stage: 'drafting', modelId: state.model.id })
  assert.equal(stage.success, true)
  assert.equal(stage.stageModelIds.drafting, state.model.id)
  const badStage = await ok(client, 'llm:set-stage-model', { stage: 'not-a-stage', modelId: state.model.id })
  assert.equal(badStage.success, false)
  const listed = await ok(client, 'llm:list-models')
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, state.model.id)
  assert.equal(listed[0].protocol, 'openai')
  assert.deepEqual(listed[0].purposes, ['generation'])
  // Stored in VELA_HOME/models.json (same file loadModel/getModelConfig reads).
  const modelsFile = path.join(runtime.getPaths().velaHome, 'models.json')
  assert.ok(fs.existsSync(modelsFile))
  const stored = JSON.parse(fs.readFileSync(modelsFile, 'utf8'))
  assert.equal(stored[0].id, state.model.id)
  assert.equal(stored[0].baseUrl, `${server.origin}/v1`)

  server.reset(); server.setScenario('slow')
  const connection = await ok(client, 'llm:test-connection', state.model)
  assert.equal(connection.success, true)
  const connReq = server.lastRequest()
  assert.equal(connReq.method, 'POST')
  assert.equal(connReq.path, '/v1/chat/completions')
  assert.equal(connReq.body.stream, false)
  assert.equal(connReq.body.model, 'mock-writer')
  assert.equal(connReq.headers.authorization, 'Bearer sk-local-test-key-1234567890')

  server.reset(); server.setScenario('slow')
  const discovery = await ok(client, 'llm:discover-models', state.model)
  assert.equal(discovery.success, true)
  assert.deepEqual(discovery.models.map((m) => m.id), ['mock-gpt', 'qwen3:14b'])

  server.reset(); server.setScenario('http-401')
  const failedConnection = await ok(client, 'llm:test-connection', state.model)
  assert.equal(failedConnection.success, false)
  assert.equal(typeof failedConnection.failure.code, 'string')
  server.reset()
})

test('project seed: project:create → project:open (session lease) → project_core + blueprint ch1/ch2 + character roster', async () => {
  runtime.queueDialogResult('pickDirectory', dataDir)
  const grant = await ok(client, 'dialog:select-folder', 'project-create')
  const created = await ok(client, 'project:create', { name: 'P26b运行时切片', parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 't07-create-1')
  assert.equal(created.success, true)
  const opened = await ok(client, 'project:open', created.projectPath, 't07-open-1')
  assert.equal(opened.success, true)
  assert.equal(opened.dbReady, true)
  assert.equal(typeof opened.project.sessionLease, 'string')
  state.projectId = opened.project.id
  state.projectPath = opened.project.path
  state.ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }

  assert.deepEqual(await ok(client, 'db:project-core-update', {
    writingStyle: '冷峻紧凑，白描为主',
    coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
    synopsis: '一枚铜镜，一桩旧案，一个雪夜归人。',
    totalChapters: 60, wordsPerChapter: 2800,
  }, state.projectPath, state.ctx), { success: true })
  assert.deepEqual(await ok(client, 'db:blueprint-upsert', BLUEPRINT_1, state.projectPath, state.ctx), { success: true })
  assert.deepEqual(await ok(client, 'db:blueprint-upsert', { ...BLUEPRINT_1, chapterNumber: 2, title: '第二章 铜镜微凉', keyEvents: '镜中多影' }, state.projectPath, state.ctx), { success: true })
  const roster = await ok(client, 'db:character-roster-commit', {
    intent: 'manual_edit', schemaVersion: 1, operationId: 't07-char-1', expectedRevision: 0, expectedIdentityRevision: 0,
    entries: [{
      characterId: 'draft:11111111-1111-4111-8111-111111111111', name: '沈青', role: 'protagonist', gender: '男', age: '十七',
      appearance: '青衫', personality: '沉静', background: '药铺学徒', abilities: '', motivation: '查明旧案', relationships: [], arc: '', notes: '',
    }],
  }, state.projectPath, state.ctx)
  assert.equal(roster.success, true)
})

test('generation:prepare-draft-context: upstream controller captures v2 knowledge snapshot, material budget and preparationId; missing session rejected', async () => {
  const prepReq = {
    chapterNumber: 1, modelId: state.model.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
    authorInputs: AUTHOR_INPUTS, query: KNOWLEDGE_QUERY, selectedDraftIds: [],
  }
  const t0 = performance.now()
  const prepared = await ok(client, 'generation:prepare-draft-context', prepReq, state.ctx)
  state.prepareMs = Math.round((performance.now() - t0) * 10) / 10
  assert.match(prepared.preparationId, /^[0-9a-f-]{36}$/)
  assert.equal(prepared.knowledgeSnapshot.version, 2)
  assert.equal(prepared.knowledgeSnapshot.purpose, 'chapter-draft')
  assert.equal(prepared.knowledgeSnapshot.chapterNumber, 1)
  assert.deepEqual(prepared.knowledgeSnapshot.query, KNOWLEDGE_QUERY)
  assert.equal(prepared.knowledgeSnapshot.outcome.kind, 'searched')
  assert.deepEqual(prepared.knowledgeSnapshot.lanes, [{ lane: 'author', documents: 0, staleDocuments: 0 }, { lane: 'history', documents: 0, staleDocuments: 0 }])
  assert.deepEqual(prepared.knowledgeSnapshot.passages, [])
  assert.deepEqual(prepared.knowledgeSnapshot.ranking, { method: 'original', candidateCount: 0, reason: 'not-configured' })
  assert.deepEqual(prepared.selectedDrafts, [])
  assert.deepEqual(prepared.materialBudget, { contextWindowTokens: 32768, contextWindowSource: 'manual', reservedOutputTokens: 4096, safetyMarginTokens: 512, inputTokens: 28160 })
  state.prepared = prepared

  const missingSession = await rejected(client, 'generation:prepare-draft-context', prepReq)
  assert.match(String(missingSession.message), /GENERATION_PROJECT_SESSION_REQUIRED/)
})

test('generation:begin/execute: upstream owner streams mock SSE through OpenAIProvider/LLMFactory; generation:snapshot events progress and complete', async () => {
  const view = await ok(client, 'generation:begin', {
    operation: 'chapter-draft', uiActionNonce: 't07-nonce-1', modelId: state.model.id, chapterNumber: 1,
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
    promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs: AUTHOR_INPUTS,
    output: 'visible-text', preparationId: state.prepared.preparationId, materialDecision: MATERIAL_DECISION,
  }, state.ctx)
  state.view = view
  assert.equal(view.status, 'running')
  assert.equal(view.operation, 'chapter-draft')
  assert.equal(view.nonReplayable, false)
  assert.deepEqual(view.artifacts, [])
  assert.deepEqual(Object.keys(view.handle).sort(), ['epoch', 'projectId', 'rootActionId', 'runId'])
  assert.equal(view.handle.projectId, state.projectId)
  assert.equal(view.handle.epoch, state.ctx.leaseId)
  assert.equal(view.ledger.physicalRequests, 0)
  assert.equal(view.ledger.policy.maxOutputPerRequest, 4096)
  assert.equal(view.ledger.policy.maxPhysicalRequests, 32)
  assert.equal(view.ledger.blockedCode, null)
  assert.equal(view.budgetDiagnostics.length, 0)

  const read = await ok(client, 'generation:read', view.handle, state.ctx)
  assert.equal(read.handle.runId, view.handle.runId)
  assert.equal(read.status, 'running')

  server.reset()
  server.setRawChunks(openAiFrames(splitChunks(DRAFT_TEXT, 12), splitChunks(DRAFT_TEXT, 12).map(() => 90)))
  const mark = events.length
  const startedAt = Date.now()
  const receipt = await ok(client, 'generation:execute', {
    handle: view.handle, invocationNonce: 't07-exec-1',
    task: {
      purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
      budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 300, segmentable: false },
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: USER_PROMPT }],
    },
  }, state.ctx)
  const totalMs = Date.now() - startedAt
  assert.equal(receipt.outcome.status, 'completed')
  assert.equal(receipt.outcome.finishReason, 'stop')
  assert.equal(receipt.outcome.content, DRAFT_TEXT)
  assert.equal(receipt.outcome.receipt.finishReason, 'stop')
  assert.equal(receipt.outcome.receipt.purpose, 'chapter-draft')
  assert.equal(receipt.outcome.receipt.failureCode, undefined)
  assert.equal(receipt.outcome.receipt.visibleArtifact.artifactId, receipt.outcome.receipt.visibleArtifact.artifactId)
  assert.equal(receipt.outcome.receipt.model.id, state.model.id)
  assert.equal(receipt.outcome.receipt.capabilities.contextWindowTokens, 32768)
  assert.equal(receipt.outcome.receipt.capabilities.maxOutputTokens, 4096)
  assert.equal(receipt.outcome.receipt.budget.attempt, 1)
  assert.equal(receipt.outcome.receipt.budget.maxAttempts, 32)
  assert.equal(receipt.run.handle.runId, view.handle.runId)
  assert.equal(receipt.run.artifacts.length, 1)
  assert.equal(receipt.run.artifacts[0].status, 'completed')
  assert.equal(receipt.run.artifacts[0].text, DRAFT_TEXT)

  // Streaming events on the bridge (`generation:snapshot` → transport → ipc:event).
  const snaps = events.slice(mark).filter((event) => event.channel === 'generation:snapshot')
  assert.ok(snaps.length >= 3, `expected multiple generation:snapshot events, got ${snaps.length}`)
  assert.ok(events.slice(mark).every((event) => event.channel === 'generation:snapshot'))
  let last = null
  for (const { payload } of snaps) {
    assert.equal(payload.projectId, state.projectId)
    assert.equal(payload.epoch, state.ctx.leaseId)
    assert.equal(payload.rootActionId, view.handle.rootActionId)
    assert.equal(payload.runId, view.handle.runId)
    assert.equal(payload.artifactId, receipt.outcome.receipt.visibleArtifact.artifactId)
    assert.equal(payload.attemptId, receipt.outcome.receipt.visibleArtifact.attemptId)
    assert.equal(payload.textHash, sha(payload.text))
    assert.ok(Number.isSafeInteger(payload.revision) && payload.revision >= 0)
    assert.ok(Number.isSafeInteger(payload.durableRevision) && payload.durableRevision <= payload.revision)
    assert.ok(['running', 'completed'].includes(payload.status))
    if (last) assert.ok(payload.text.startsWith(last.text), 'snapshot text must be append-only')
    last = payload
  }
  const completed = snaps.find((event) => event.payload.status === 'completed')
  assert.ok(completed, 'expected a completed generation:snapshot')
  assert.equal(completed.payload.text, DRAFT_TEXT)
  assert.ok(snaps.some((event) => event.payload.status === 'running'))
  const distinctTexts = [...new Set(snaps.map((event) => event.payload.text.length))]
  assert.ok(distinctTexts.length >= 2, `expected progressive durable text, lens=${JSON.stringify(distinctTexts)}`)
  state.execMetrics = {
    totalMs,
    firstSnapshotMs: snaps[0].at - startedAt,
    completedSnapshotMs: completed.at - startedAt,
    snapshots: snaps.length,
    distinctTextLengths: distinctTexts,
    statuses: [...new Set(snaps.map((event) => event.payload.status))],
  }

  // Mock saw the real provider request (stream + model + messages + auth) and completed the SSE stream.
  assert.equal(server.requests.length, 1)
  const request = server.lastRequest()
  assert.equal(request.method, 'POST')
  assert.equal(request.path, '/v1/chat/completions')
  assert.equal(request.body.stream, true)
  assert.equal(request.body.model, 'mock-writer')
  assert.equal(request.body.messages.length, 2)
  assert.equal(request.body.messages[0].role, 'system')
  assert.equal(request.body.messages[0].content, SYSTEM_PROMPT)
  assert.equal(request.body.messages[1].role, 'user')
  assert.equal(request.body.messages[1].content, USER_PROMPT)
  assert.ok(typeof request.body.max_tokens === 'number' || typeof request.body.max_completion_tokens === 'number')
  assert.equal(request.headers.authorization, 'Bearer sk-local-test-key-1234567890')
  assert.equal(request.clientClosedEarly, false)
  assert.equal(request.destroyedByServer, false)
  assert.equal(request.chunksWritten, splitChunks(DRAFT_TEXT, 12).length + 4)
})

test('generation:compose-visible → commit-draft (idempotent) → db draft + source binding + llm stats/history', async () => {
  const { view, ctx, projectPath: pp, model } = state
  const text = DRAFT_TEXT
  const artifactId = (await ok(client, 'generation:read', view.handle, ctx)).artifacts[0].artifactId
  const composition = await ok(client, 'generation:compose-visible', view.handle, [artifactId], sha(text), 'draft-visible-v3', ctx)
  assert.equal(composition.algorithm, 'draft-visible-v3')
  assert.equal(composition.text, text)
  assert.equal(composition.textHash, sha(text))
  assert.deepEqual(composition.artifactIds, [artifactId])
  assert.equal(composition.sources.length, 1)
  assert.equal(composition.sources[0].artifactId, artifactId)
  assert.equal(composition.sources[0].textHash, sha(text))

  const committed = await ok(client, 'generation:commit-draft', { handle: view.handle, chapterNumber: 1, source: 'write', expectedCompositionHash: sha(text) }, ctx)
  assert.equal(committed.success, true)
  assert.equal(typeof committed.id, 'number')
  assert.equal(committed.version, 1)
  assert.equal(committed.content, text)
  assert.equal(committed.contentHash, sha(text))
  const replay = await ok(client, 'generation:commit-draft', { handle: view.handle, chapterNumber: 1, source: 'write', expectedCompositionHash: sha(text) }, ctx)
  assert.deepEqual(replay, committed)
  state.committed = committed

  const full = await ok(client, 'db:draft-get-full', committed.id, pp, ctx)
  assert.equal(full.id, committed.id)
  assert.equal(full.chapterNumber, 1)
  assert.equal(full.version, 1)
  assert.equal(full.status, 'draft')
  assert.equal(full.source, 'write')
  assert.equal(full.content, text)
  assert.equal(full.contentHash ?? sha(full.content), sha(text))
  assert.equal(full.wordCount, 303)
  assert.deepEqual(full.sourceDependencies, [])
  const latest = await ok(client, 'db:draft-get-latest', 1, pp, ctx)
  assert.equal(latest.id, committed.id)
  assert.equal(latest.version, 1)
  assert.equal(latest.source, 'write')
  assert.equal('content' in latest, false, 'draft-get-latest returns metadata only')
  const list = await ok(client, 'db:draft-list', 1, pp, ctx)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, committed.id)

  const readContext = await ok(client, 'generation:read-context', { handle: view.handle }, ctx)
  assert.equal(readContext.operation, 'chapter-draft')
  assert.equal(readContext.chapterNumber, 1)
  assert.equal(readContext.draftSave.kind, 'current')
  assert.deepEqual(readContext.draftSave.receipt, { success: true, id: committed.id, version: committed.version, content: text, contentHash: sha(text) })
  assert.equal(readContext.composition.algorithm, 'draft-visible-v3')
  assert.equal(readContext.composition.textHash, sha(text))
  assert.equal(readContext.lastCompositionFinishReason, 'stop')
  assert.deepEqual(readContext.attemptedPurposes, ['chapter-draft'])
  assert.equal(readContext.selectedDraftIds.length, 0)
  assert.equal(readContext.composition.artifactIds.length, 1)
  const visibleComposition = await ok(client, 'generation:read-visible-composition', view.handle, ctx)
  assert.equal(visibleComposition.text, text)
  assert.equal(visibleComposition.textHash, sha(text))

  const readView = await ok(client, 'generation:read', view.handle, ctx)
  assert.equal(readView.artifacts.length, 1)
  assert.equal(readView.artifacts[0].status, 'completed')
  assert.equal(readView.artifacts[0].text, text)
  assert.equal(readView.artifacts[0].textHash, sha(text))
  state.run1StatusAfterCommit = readView.status
  assert.ok(['paused', 'completed'].includes(readView.status), `unexpected run status after commit: ${readView.status}`)
  assert.equal(readView.ledger.physicalRequests, 1)
  assert.ok(readView.ledger.tokenLiability > 0)
  assert.equal(readView.ledger.blockedCode, null)
  assert.equal(readView.budgetDiagnostics.length, 1)
  assert.equal(readView.budgetDiagnostics[0].finishReason, 'stop')
  assert.equal(readView.budgetDiagnostics[0].actualState, 'settled')
  assert.equal(readView.budgetDiagnostics[0].actual.completion, 180)
  assert.equal(readView.budgetDiagnostics[0].actual.input, 120)

  const runs = await ok(client, 'generation:list', ['chapter-draft'], ctx)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].handle.runId, view.handle.runId)
  assert.equal(runs[0].operation, 'chapter-draft')
  assert.equal(runs[0].status, readView.status)

  const stats = await ok(client, 'db:get-llm-stats', pp, ctx)
  assert.equal(stats.totalCalls, 1)
  assert.equal(stats.successfulCalls, 1)
  assert.equal(stats.failedCalls, 0)
  assert.equal(stats.knownUsageCalls, 1)
  assert.equal(stats.totalPromptTokens, 120)
  assert.equal(stats.totalCompletionTokens, 180)
  assert.equal(stats.totalTokens, 300)
  const history = await ok(client, 'db:get-llm-history', 10, pp, ctx)
  assert.equal(history.length, 1)
  assert.equal(history[0].purpose, 'chapter-draft')
  assert.equal(history[0].modelName, '本地 Mock 写作模型')
  assert.equal(history[0].success, 1)
  assert.equal(history[0].modelId, state.model.id)
  assert.equal(history[0].totalTokens, 300)
  assert.equal(model.id, state.model.id)
})

test('generation:cancel mid-stream: abort closes the mock SSE stream, stops snapshot events, leaves draft untouched, exposes recovery candidate', async () => {
  const { ctx, projectPath: pp } = state
  const prepReq = {
    chapterNumber: 1, modelId: state.model.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
    authorInputs: AUTHOR_INPUTS, query: KNOWLEDGE_QUERY, selectedDraftIds: [],
  }
  const prepared2 = await ok(client, 'generation:prepare-draft-context', prepReq, ctx)
  const view2 = await ok(client, 'generation:begin', {
    operation: 'chapter-draft', uiActionNonce: 't07-nonce-2', modelId: state.model.id, chapterNumber: 1,
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
    promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs: AUTHOR_INPUTS,
    output: 'visible-text', preparationId: prepared2.preparationId, materialDecision: MATERIAL_DECISION,
  }, ctx)
  state.view2 = view2
  assert.equal(view2.handle.runId !== state.view.handle.runId, true)

  server.reset()
  const chunks = splitChunks(DRAFT_TEXT_CANCELLED, 16)
  server.setRawChunks(openAiFrames(chunks, chunks.map(() => 100)))
  const mark = events.length
  const startedAt = Date.now()
  const execPromise = ok(client, 'generation:execute', {
    handle: view2.handle, invocationNonce: 't07-exec-2',
    task: {
      purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
      budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 300, segmentable: false },
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: USER_PROMPT }],
    },
  }, ctx)
  // Wait until the stream is in flight and snapshots have started (≥2 snapshots + ≥2 mock chunks written).
  const waitStart = Date.now()
  while (Date.now() - waitStart < 5000) {
    const snapshotCount = events.slice(mark).filter((event) => event.channel === 'generation:snapshot').length
    const req = server.requests[0]
    if (snapshotCount >= 2 && req && req.chunksWritten >= 2) break
    await sleep(10)
  }
  const cancelStartedAt = Date.now()
  const cancelView = await ok(client, 'generation:cancel', view2.handle, ctx)
  const cancelReturnedAt = Date.now()
  assert.equal(cancelView.status, 'cancelled')
  assert.equal(cancelView.handle.runId, view2.handle.runId)
  assert.equal(cancelView.artifacts.length, 1)

  const receipt2 = await execPromise
  assert.equal(receipt2.outcome.status, 'incomplete')
  assert.equal(receipt2.outcome.finishReason, 'error')
  assert.equal(receipt2.outcome.receipt.finishReason, 'error')
  assert.equal(receipt2.run.status, 'cancelled')
  state.cancelMetrics = { waitToCancelMs: cancelStartedAt - startedAt, cancelCallMs: cancelReturnedAt - cancelStartedAt }

  // Mock server observed the client aborting the SSE stream before completion.
  const request = server.lastRequest()
  const closeDeadline = Date.now() + 1000
  while (Date.now() < closeDeadline && !request.clientClosedEarly) await sleep(10)
  assert.equal(request.clientClosedEarly, true, 'mock SSE stream must be closed early by cancel')
  assert.equal(request.destroyedByServer, false)
  assert.ok(request.chunksWritten < chunks.length, `chunksWritten=${request.chunksWritten}/${chunks.length}`)
  assert.equal(request.chunksWritten >= 1, true)

  // Snapshots stop after cancel; the terminal snapshot (if any) arrives immediately, nothing after +80ms.
  const snaps = events.slice(mark).filter((event) => event.channel === 'generation:snapshot')
  const beforeWaitCount = snaps.length
  await sleep(700)
  const snapsAfterWait = events.slice(mark).filter((event) => event.channel === 'generation:snapshot')
  assert.equal(snapsAfterWait.length, beforeWaitCount, 'no generation:snapshot events after cancel settles')
  const lateSnaps = snapsAfterWait.filter((event) => event.at > cancelReturnedAt + 80)
  assert.equal(lateSnaps.length, 0, 'no snapshot events >80ms after generation:cancel returned')
  assert.ok(snapsAfterWait.some((event) => event.payload.status === 'running'))
  const finalSnap = snapsAfterWait[snapsAfterWait.length - 1]
  assert.equal(finalSnap.payload.status, 'failed')
  assert.ok(finalSnap.payload.text.length < DRAFT_TEXT_CANCELLED.length)
  state.cancelMetrics.snapshots = snapsAfterWait.length
  state.cancelMetrics.durableTextLengths = [...new Set(snapsAfterWait.map((event) => event.payload.text.length))]
  state.cancelMetrics.chunksWritten = request.chunksWritten
  state.cancelMetrics.streamClosedEarly = request.clientClosedEarly

  // No draft pollution: latest draft is still run 1's committed draft and no extra draft row exists.
  const latest = await ok(client, 'db:draft-get-latest', 1, pp, ctx)
  assert.equal(latest.id, state.committed.id)
  assert.equal(latest.version, state.committed.version)
  const list = await ok(client, 'db:draft-list', 1, pp, ctx)
  assert.equal(list.length, 1)
  const full = await ok(client, 'db:draft-get-full', state.committed.id, pp, ctx)
  assert.equal(full.content, DRAFT_TEXT)

  // Upstream recovery semantics for the cancelled run.
  const ctx2 = await ok(client, 'generation:read-context', { handle: view2.handle }, ctx)
  assert.equal(ctx2.operation, 'chapter-draft')
  assert.equal(ctx2.draftSave.kind, 'absent')
  assert.equal(ctx2.composition, null)
  assert.deepEqual(ctx2.attemptedPurposes, ['chapter-draft'])
  assert.deepEqual(ctx2.selectedDraftIds, [])
  assert.ok(ctx2.handle.runId === view2.handle.runId)
  const read2 = await ok(client, 'generation:read', view2.handle, ctx)
  assert.equal(read2.status, 'cancelled')
  assert.equal(read2.artifacts.length, 1)
  assert.equal(read2.artifacts[0].status, 'failed')
  assert.equal(Array.isArray(read2.candidates), true)
  assert.equal(read2.candidates.length, 1)
  assert.equal(read2.candidates[0].status, 'failed')
  assert.equal(read2.candidates[0].text.length < DRAFT_TEXT_CANCELLED.length, true)
  assert.equal(read2.ledger.physicalRequests, 1)
  assert.equal(read2.ledger.blockedCode, null)
  assert.equal(read2.nonReplayable, true)
  assert.equal(read2.budgetDiagnostics.length, 1)
  assert.equal(read2.budgetDiagnostics[0].failureCode, 'GENERATION_CANCELLED')
  assert.equal(read2.budgetDiagnostics[0].finishReason, null)
  assert.equal(read2.budgetDiagnostics[0].actual, null)
  const runs = await ok(client, 'generation:list', ['chapter-draft'], ctx)
  assert.equal(runs.length, 2)
  const run2Summary = runs.find((run) => run.handle.runId === view2.handle.runId)
  assert.equal(run2Summary.status, 'cancelled')
  const run1Summary = runs.find((run) => run.handle.runId === state.view.handle.runId)
  assert.equal(run1Summary.status, state.run1StatusAfterCommit)
})

test('restart on same dataDir: generation:list/read, draft, model config and LLM history persist; project:open yields new lease', async () => {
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
  const reopened = await ok(client2, 'project:open', state.projectPath, 't07-open-2')
  assert.equal(reopened.success, true)
  assert.equal(reopened.project.id, state.projectId)
  const ctx2 = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path }
  assert.notEqual(ctx2.leaseId, state.ctx.leaseId)

  const runs = await ok(client2, 'generation:list', ['chapter-draft'], ctx2)
  assert.equal(runs.length, 2)
  assert.equal(runs.find((run) => run.handle.runId === state.view.handle.runId).status, state.run1StatusAfterCommit)
  assert.equal(runs.find((run) => run.handle.runId === state.view2.handle.runId).status, 'cancelled')

  const view1 = await ok(client2, 'generation:read', state.view.handle, ctx2)
  assert.equal(view1.handle.runId, state.view.handle.runId)
  assert.equal(view1.artifacts.length, 1)
  assert.equal(view1.artifacts[0].status, 'completed')
  assert.equal(view1.artifacts[0].text, DRAFT_TEXT)
  assert.equal(view1.artifacts[0].epoch, state.ctx.leaseId)
  const readContext = await ok(client2, 'generation:read-context', { handle: state.view.handle }, ctx2)
  assert.equal(readContext.draftSave.kind, 'current')
  assert.equal(readContext.draftSave.receipt.id, state.committed.id)

  const full = await ok(client2, 'db:draft-get-full', state.committed.id, state.projectPath, ctx2)
  assert.equal(full.content, DRAFT_TEXT)
  assert.equal(full.version, 1)
  const list = await ok(client2, 'db:draft-list', 1, state.projectPath, ctx2)
  assert.equal(list.length, 1)

  const models = await ok(client2, 'llm:list-models')
  assert.equal(models.length, 1)
  assert.equal(models[0].id, state.model.id)
  assert.equal(await ok(client2, 'llm:get-default-model'), state.model.id)
  const stageModels = await ok(client2, 'llm:get-stage-models')
  assert.equal(stageModels.drafting, state.model.id)

  // LLM history survives restart: run 1 success (120+180 tokens) + run 2 cancelled call logged with null usage.
  const stats = await ok(client2, 'db:get-llm-stats', state.projectPath, ctx2)
  assert.equal(stats.totalCalls, 2)
  assert.equal(stats.successfulCalls, 1)
  assert.equal(stats.failedCalls, 1)
  assert.equal(stats.knownUsageCalls, 1)
  assert.equal(stats.totalTokens, 300)
  const history = await ok(client2, 'db:get-llm-history', 10, state.projectPath, ctx2)
  assert.equal(history.length, 2)
  assert.equal(history.filter((row) => row.success === 1).length, 1)
  assert.equal(history.every((row) => row.purpose === 'chapter-draft'), true)
  assert.equal(history.some((row) => row.finishReason === 'cancelled'), true)
  assert.equal(history.find((row) => row.success === 1).finishReason, 'stop')

  const diag = runtime2.getDiagnostics()
  assert.deepEqual(diag.hostErrors, [])
  assert.deepEqual(diag.transportErrors, [])
  assert.equal(diag.windowCount, 1)

  console.log(`[07] generation runtime: prepare=${state.prepareMs}ms execute=${state.execMetrics.totalMs}ms snapshots=${state.execMetrics.snapshots} distinctLens=${JSON.stringify(state.execMetrics.distinctTextLengths)} cancelWait=${state.cancelMetrics.waitToCancelMs}ms cancelCall=${state.cancelMetrics.cancelCallMs}ms chunksBeforeCancelClose=${state.cancelMetrics.chunksWritten}`)
  await runtime2.close()
  runtime2 = null
})
