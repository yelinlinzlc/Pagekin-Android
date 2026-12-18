// Pagekin Android host entry — buildable CLI / smoke entry.
//
// Bundle: `node scripts/build.mjs` → `dist/pagekin-host.mjs` (single ESM file, Node >= 24.5 target baseline).
// Smoke:  `node dist/pagekin-host.mjs --smoke` starts a real runtime in a temp dataDir, exercises real
//         upstream controllers + repositories through the P1-2 bridge protocol, closes, and prints JSON.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createHostRuntime } from './host-runtime'
import { CURRENT_DESKTOP_SCHEMA_VERSION } from '../../../../electron/migrations/desktop-registry'
import {
  HOST_BRIDGE_PROTOCOL,
  HOST_BRIDGE_VERSION,
  type HostRuntime,
} from './types'
import {
  TEST_KEYSTORE_BACKEND,
  createAesGcmKeystore,
  createDeterministicTestKeystore,
} from './keystore'
import { MODEL_ENDPOINT_INSECURE } from './model-endpoint-policy'
import { MODEL_CREDENTIAL_CIPHER_PREFIX } from './model-credential-crypto'

export { createHostRuntime }
export { HOST_BRIDGE_PROTOCOL, HOST_BRIDGE_VERSION, CURRENT_DESKTOP_SCHEMA_VERSION }
export { TEST_KEYSTORE_BACKEND, createDeterministicTestKeystore, createAesGcmKeystore }
export { ensureHttpProxyFromEnvSupport } from './node-compat'
export { ensureWritableTempEnvironment } from './temp-env'
// P2-14: pure policy helpers exported for unit tests / acceptance reports.
export {
  MODEL_ENDPOINT_INSECURE,
  MODEL_ENDPOINT_INVALID,
  evaluateModelEndpoint,
  isAllowedModelEndpoint,
  isLocalOrPrivateModelHost,
  installModelEndpointFetchPolicy,
  createPolicedFetch,
} from './model-endpoint-policy'
export {
  MODEL_CREDENTIAL_CIPHER_PREFIX,
  MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE,
  MODEL_CREDENTIAL_DECRYPT_FAILED,
  MODEL_CREDENTIAL_ENCRYPT_FAILED,
  encryptModelApiKey,
  decryptModelApiKey,
  isEncryptedModelCredential,
} from './model-credential-crypto'
export {
  SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION,
  inspectProjectVersion,
  detectStartupVersionGate,
} from './startup-version-gate'
export type * from './types'
export type { HostKeystoreHooks } from './keystore'

interface WireEnvelope {
  id: unknown
  value?: unknown
  error?: { code?: string; message?: string; remoteName?: string; data?: unknown }
}

/** Sends the same JSON-only P1-2 messages the WebView bridge sends (`JSON.stringify` → parse). */
export function createRendererClient(runtime: HostRuntime) {
  let nextId = 1
  const client = {
    async invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
      const id = nextId++
      const message = JSON.parse(JSON.stringify({ eventName: 'ipc:invoke', args: [id, channel, args] }))
      const envelope = await runtime.handleMessage(message) as WireEnvelope
      if (envelope && typeof envelope === 'object' && 'id' in envelope) {
        if (envelope.id !== id) throw new Error(`ipc:result id mismatch: sent ${id}, got ${String(envelope.id)}`)
        if (envelope.error) {
          const error = new Error(envelope.error.message || 'HANDLER_ERROR') as Error & { code?: string }
          if (envelope.error.code) error.code = envelope.error.code
          throw error
        }
        return envelope.value as T
      }
      throw new Error('unexpected handleMessage response: ' + JSON.stringify(envelope))
    },
    async invokeEnvelope(channel: string, ...args: unknown[]): Promise<WireEnvelope> {
      const id = nextId++
      return await runtime.handleMessage(JSON.parse(JSON.stringify({ eventName: 'ipc:invoke', args: [id, channel, args] }))) as WireEnvelope
    },
    handshake(clientInfo: unknown = null) {
      return runtime.handleMessage({ eventName: 'ipc:handshake', args: [clientInfo] })
    },
    send(channel: string, ...args: unknown[]) {
      return runtime.handleMessage({ eventName: 'ipc:send', args: [channel, args] })
    },
  }
  return client
}

// P2-6b smoke: tiny loopback OpenAI-compatible mock (JSON generate for llm:test-connection, SSE syntax for
// generation:execute, GET /v1/models for llm:discover-models). Mirrors host/llm/support/mock-server.mjs minimal subset.
const SMOKE_DRAFT_TEXT = [
  '雪夜沉沉，青石镇的灯火一盏盏熄了。沈青推开药铺的门，风卷着碎雪扑进来，像有人在暗处翻动一页旧书。',
  '他摸出怀里的旧铜镜，镜面映着残灯，却多了一道陌生的影子。窗外更夫的梆子敲了三下，雪落得更急了。',
].join('\n\n')

function splitSmokeChunks(text: string, parts: number): string[] {
  const chars = Array.from(text)
  const chunks: string[] = []
  for (let i = 0; i < parts; i++) {
    const start = Math.floor(chars.length * i / parts)
    const end = Math.floor(chars.length * (i + 1) / parts)
    chunks.push(chars.slice(start, end).join(''))
  }
  return chunks
}

async function startSmokeLlmServer() {
  const requests: Array<{ method: string; path: string; stream: boolean; body: unknown; chunksWritten: number; closedEarly: boolean; finished: boolean }> = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body: any = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = null }
      const pathname = String(req.url ?? '/').split('?')[0]
      const record = { method: String(req.method), path: pathname, stream: body?.stream === true, body, chunksWritten: 0, closedEarly: false, finished: false }
      requests.push(record)
      res.on('close', () => { if (!record.finished) record.closedEarly = true })
      if (req.method === 'GET' && /\/models$/.test(pathname)) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'smoke-writer', object: 'model', created: 1766000000, owned_by: 'smoke' }] }))
        record.finished = true
        return
      }
      if (req.method === 'POST' && /\/chat\/completions$/.test(pathname)) {
        if (body?.stream === true) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
          const base = { id: 'chatcmpl-smoke', object: 'chat.completion.chunk', created: 1766000000, model: 'smoke-writer' }
          const chunks = splitSmokeChunks(SMOKE_DRAFT_TEXT, 6)
          let index = 0
          res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`)
          const timer = setInterval(() => {
            if (res.destroyed || res.writableEnded) { clearInterval(timer); return }
            if (index < chunks.length) {
              res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: chunks[index] }, finish_reason: null }] })}\n\n`)
              index += 1
              record.chunksWritten = index
              return
            }
            clearInterval(timer)
            res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
            res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 60, completion_tokens: 90, total_tokens: 150 } })}\n\n`)
            res.write('data: [DONE]\n\n')
            record.finished = true
            res.end()
          }, 35)
          res.on('close', () => clearInterval(timer))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({
          id: 'chatcmpl-smoke', object: 'chat.completion', created: 1766000000, model: 'smoke-writer',
          choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 },
        }))
        record.finished = true
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: 'not found' } }))
      record.finished = true
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    async close() {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export interface SmokeOptions {
  dataDir?: string
  keep?: boolean
  consoleWarnings?: boolean
}

export async function runSmoke(options: SmokeOptions = {}) {
  const startedAt = Date.now()
  const createdTempDir = !options.dataDir
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-host-smoke-'))
  fs.mkdirSync(dataDir, { recursive: true })
  const t0 = performance.now()
  const bundlePath = fileURLToPath(import.meta.url)
  const bundleBytes = fs.existsSync(bundlePath) ? fs.statSync(bundlePath).size : 0
  const events: Array<{ channel: string; payload: unknown }> = []

  const runtime = createHostRuntime({
    dataDir,
    transport: {
      // Only `sendToRenderer` is provided: results are returned from handleMessage (transport fallback mode).
      sendToRenderer: (channel, payload) => { events.push({ channel, payload }) },
    },
    // Smoke is a local test harness: it explicitly opts into the deterministic test keystore + host:* test channels.
    allowTestKeystore: true,
    testChannels: true,
    consoleWarnings: options.consoleWarnings ?? false,
  })

  const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = []
  const check = (name: string, ok: boolean, detail?: unknown) => {
    checks.push(detail === undefined ? { name, ok } : { name, ok, detail })
    if (!ok) throw new Error(`smoke check failed: ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`)
  }

  let report: Record<string, unknown> = {}
  let failure: string | null = null
  let generationSlice: Record<string, unknown> | null = null
  let kbSlice: Record<string, unknown> | null = null
  try {
    const info = await runtime.start()
    const startMs = Math.round((performance.now() - t0) * 1000) / 1000
    const client = createRendererClient(runtime)

    const readyEvents = events.filter((event) => event.channel === 'bridge:ready')
    check('bridge:ready event on boot', readyEvents.length === 1 && (readyEvents[0]!.payload as { reason?: string }).reason === 'boot')

    const state = await client.invoke<{ state: string; globalGeneration?: string; launchId?: string; versionGate?: unknown }>('startup:get-state')
    check('startup:get-state ready', state.state === 'ready' && typeof state.globalGeneration === 'string' && state.globalGeneration.length > 0 && state.versionGate === undefined, state.state)

    const cfgDefault = await client.invoke<Record<string, unknown>>('config:get')
    check('config:get default theme', cfgDefault.theme === 'dark', cfgDefault.theme)
    const cfgSet = await client.invoke<{ success: boolean }>('config:set', { theme: 'light', editorFontSize: 18, custom: { from: 'smoke', 中文: '书童' } })
    check('config:set success', cfgSet.success === true)
    const cfgAfter = await client.invoke<Record<string, unknown>>('config:get')
    check('config:get persisted', cfgAfter.theme === 'light' && cfgAfter.editorFontSize === 18 && (cfgAfter.custom as { 中文?: string })?.中文 === '书童')

    const project = await client.invoke<{
      success: boolean; projectId: string; projectPath: string; databasePath: string
      timings: { createDatabaseMs: number; initDatabaseMs: number; totalMs: number }
    }>('host:create-project', { name: '烟雨楼', genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' })
    check('host:create-project', project.success === true && typeof project.projectId === 'string' && fs.existsSync(project.databasePath), project.projectPath)

    const dbInfo = await client.invoke<{
      schemaVersion: number; userVersion: number; tableCount: number; tables: string[]; views: string[]; hasGenerationRuns: boolean
      hasProjectCore: boolean; hasDrafts: boolean; hasDraftsView: boolean; hasContents: boolean
      journalMode: string; integrity: string; foreignKeyCheckCount: number
    }>('host:db-info')
    check('db schema version', dbInfo.schemaVersion === CURRENT_DESKTOP_SCHEMA_VERSION && dbInfo.userVersion === CURRENT_DESKTOP_SCHEMA_VERSION, {
      schemaVersion: dbInfo.schemaVersion, userVersion: dbInfo.userVersion,
    })
    check('db tables', dbInfo.hasGenerationRuns && dbInfo.hasProjectCore && dbInfo.hasDrafts && dbInfo.hasContents && dbInfo.tableCount > 0, {
      tableCount: dbInfo.tableCount, viewCount: dbInfo.views.length,
    })
    check('db integrity', dbInfo.integrity === 'ok' && dbInfo.foreignKeyCheckCount === 0 && dbInfo.journalMode.toLowerCase() === 'wal', {
      integrity: dbInfo.integrity, fk: dbInfo.foreignKeyCheckCount, journalMode: dbInfo.journalMode,
    })

    const coreUpdated = await client.invoke<{ projectName: string; writingStyle: string; coreOutline: string; genre: string }>('host:project-core-update', {
      writingStyle: '冷峻紧凑，白描为主',
      coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
    })
    check('ProjectCoreRepository update/get', coreUpdated.projectName === '烟雨楼' && coreUpdated.genre === '仙侠' && coreUpdated.writingStyle === '冷峻紧凑，白描为主')

    const draftContent = '第一章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。'
    const draftCreated = await client.invoke<{ id: number; draft: { id: number; chapterNumber: number; version: number; content: string; wordCount: number } }>('host:draft-create', {
      chapterNumber: 1, source: 'write', content: draftContent, wordCount: Array.from(draftContent).length,
    })
    check('DraftRepository.create', typeof draftCreated.id === 'number' && draftCreated.draft?.content === draftContent && draftCreated.draft?.version === 1, draftCreated.id)
    const draftFull = await client.invoke<{ id: number; content: string }>('host:draft-get', draftCreated.id)
    check('DraftRepository.getFull', draftFull.id === draftCreated.id && draftFull.content === draftContent)

    // P2-5a: real upstream work-lifecycle + project-data vertical slice
    // dialog:select-folder (preset parent dir) → project:create → project:open → db:* / fs:* / unsaved-edits:* / overview.
    runtime.queueDialogResult('pickDirectory', dataDir)
    const folderGrant = await client.invoke<{ grantId: string; displayName: string }>('dialog:select-folder', 'project-create')
    check('dialog:select-folder grant', typeof folderGrant.grantId === 'string' && folderGrant.grantId.length > 0, folderGrant.displayName)
    const upstreamCreated = await client.invoke<{
      success: boolean; projectId: string; projectPath: string; requestToken: string; dbReady: boolean; databaseRestored: boolean
    }>('project:create', {
      name: '书童·上游切片', parentGrantId: folderGrant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
    }, 'smoke-create-1')
    check('project:create', upstreamCreated.success === true && typeof upstreamCreated.projectId === 'string'
      && fs.existsSync(path.join(upstreamCreated.projectPath, '.ai-novel', 'project.db')), upstreamCreated.projectPath)
    const upstreamOpened = await client.invoke<{
      success: boolean; requestToken: string; dbReady: boolean
      project: { id: string; name: string; path: string; sessionLease?: string; novelConfig: { genre: string; writingStyle: string } }
    }>('project:open', upstreamCreated.projectPath, 'smoke-open-1')
    check('project:open', upstreamOpened.success === true && upstreamOpened.project.id === upstreamCreated.projectId
      && typeof upstreamOpened.project.sessionLease === 'string' && upstreamOpened.dbReady === true, upstreamOpened.project.name)
    const upstreamContext = {
      projectId: upstreamOpened.project.id,
      leaseId: upstreamOpened.project.sessionLease!,
      projectPath: upstreamOpened.project.path,
    }
    const upstreamPath = upstreamOpened.project.path

    await client.invoke('db:project-core-update', {
      writingStyle: '上游真实 db 通道', coreOutline: '雪夜拾镜，江湖旧案。', synopsis: '一枚铜镜。',
    }, upstreamPath, upstreamContext)
    const upstreamCore = await client.invoke<{ projectName: string; genre: string; writingStyle: string; coreOutline: string }>(
      'db:project-core-get', upstreamPath, upstreamContext,
    )
    check('db:project-core-update/get', upstreamCore.writingStyle === '上游真实 db 通道' && upstreamCore.genre === '仙侠'
      && upstreamCore.coreOutline === '雪夜拾镜，江湖旧案。', upstreamCore.projectName)

    const blueprint = {
      chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
      suspenseHook: '镜中多了一道影子', userGuidance: '', notes: '', notesUpdatedAt: '',
      startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
    }
    await client.invoke('db:blueprint-upsert', blueprint, upstreamPath, upstreamContext)
    const blueprints = await client.invoke<Array<{ chapterNumber: number; title: string; characters: string[] }>>(
      'db:blueprint-get-all', upstreamPath, upstreamContext,
    )
    check('db:blueprint-upsert/get-all', blueprints.length === 1 && blueprints[0]!.title === '雪夜归人' && blueprints[0]!.characters[0] === '沈青', blueprints.length)

    const upstreamContent = '第一章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。'
    const upstreamDraft = await client.invoke<{ success: boolean; id: number }>('db:draft-create', {
      chapterNumber: 1, version: 1, source: 'write', content: upstreamContent, wordCount: Array.from(upstreamContent).length,
    }, upstreamPath, upstreamContext)
    check('db:draft-create', upstreamDraft.success === true && typeof upstreamDraft.id === 'number', upstreamDraft.id)
    const upstreamRevised = '第一章 雪夜归人（修订）\n\n雪停时，铜镜里多了一道影子。'
    await client.invoke('db:draft-update-content', upstreamDraft.id, upstreamRevised, Array.from(upstreamRevised).length, upstreamPath, upstreamContext)
    const upstreamFull = await client.invoke<{ id: number; content: string; wordCount: number }>('db:draft-get-full', upstreamDraft.id, upstreamPath, upstreamContext)
    check('db:draft-update-content/get-full', upstreamFull.content === upstreamRevised && upstreamFull.wordCount === Array.from(upstreamRevised).length, upstreamFull.id)

    const upstreamCharacters = await client.invoke<unknown[]>('db:character-get-all', upstreamPath, upstreamContext)
    check('db:character-get-all', Array.isArray(upstreamCharacters), upstreamCharacters.length)

    const upstreamNotePath = path.join(upstreamPath, 'notes', 'smoke-note.json')
    const wroteNote = await client.invoke<{ success: boolean }>('fs:write-json', upstreamNotePath, { 书童: '上游 fs 通道', n: 1 }, upstreamPath, upstreamContext)
    const readNote = await client.invoke<{ success: boolean; data: { 书童?: string; n?: number } }>('fs:read-json', upstreamNotePath, upstreamPath, upstreamContext)
    check('fs:write-json/read-json', wroteNote.success === true && readNote.success === true && readNote.data.书童 === '上游 fs 通道' && readNote.data.n === 1)
    const fsOutside = await client.invoke<{ success: boolean; failure?: { code?: string } }>('fs:read-file', path.join(dataDir, 'outside.txt'), upstreamPath, upstreamContext)
    check('fs:read-file outside project rejected', fsOutside.success === false && fsOutside.failure?.code === 'PROJECT_FILE_OUTSIDE_PROJECT', fsOutside.failure)

    const upstreamRecent = await client.invoke<Array<{ path: string; previewCapabilityId?: string; projectId?: string }>>('project:recent-list')
    const recentEntry = upstreamRecent.find((item) => item.path === upstreamCreated.projectPath)
    check('project:recent-list', Boolean(recentEntry) && recentEntry?.projectId === upstreamCreated.projectId && typeof recentEntry?.previewCapabilityId === 'string', upstreamRecent.length)
    const upstreamOverview = await client.invoke<{ state: string; projectId?: string; name?: string }>('project:overview-current', upstreamContext)
    check('project:overview-current', upstreamOverview.state === 'ready' && upstreamOverview.projectId === upstreamCreated.projectId, upstreamOverview.state)
    const upstreamPeek = await client.invoke<{ state: string; projectId?: string }>('project:peek-overview', recentEntry!.previewCapabilityId!)
    check('project:peek-overview', upstreamPeek.state === 'ready' && upstreamPeek.projectId === upstreamCreated.projectId, upstreamPeek.state)

    const stats = await client.invoke<Record<string, unknown>>('writing-stats:read')
    check('writing-stats:read', stats !== null && typeof stats === 'object' && 'today' in stats, Object.keys(stats).slice(0, 6))
    const activeDialect = await client.invoke<unknown>('llm:get-default-model')
    check('llm:get-default-model', activeDialect === null, activeDialect)

    // P2-6b: LLM model config + generation runtime vertical slice through real upstream controllers
    // (registerLLMController → registerGenerationController → main-generation-owner / run-service / repository).
    const smokeLlm = await startSmokeLlmServer()
    try {
      const smokeModel = {
        id: 'smoke-local-writer', name: 'Smoke 本地 Mock 模型', provider: 'custom', protocol: 'openai',
        modelName: 'smoke-writer', apiKey: 'sk-local-smoke-key', baseUrl: `${smokeLlm.origin}/v1`,
        temperature: 0.7, maxTokens: 2048,
        capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: false },
        purposes: ['generation'],
      }
      const savedModel = await client.invoke<{ success: boolean }>('llm:save-model', smokeModel)
      check('llm:save-model', savedModel.success === true)
      const setDefault = await client.invoke<{ success: boolean }>('llm:set-default-model', smokeModel.id)
      check('llm:set-default-model', setDefault.success === true)
      const listedModels = await client.invoke<Array<{ id: string; apiKey?: string }>>('llm:list-models')
      check('llm:list-models', listedModels.length === 1 && listedModels[0]!.id === smokeModel.id, listedModels.map((m) => m.id))
      // P2-14 (M-06): models.json apiKey encrypted at rest (`enc:v1:`), list-models still returns plaintext key.
      const modelsPath = path.join(runtime.getPaths().velaHome ?? dataDir, 'models.json')
      const rawModelsText = fs.existsSync(modelsPath) ? fs.readFileSync(modelsPath, 'utf8') : ''
      const storedModels = rawModelsText ? JSON.parse(rawModelsText) as Array<{ id: string; apiKey?: string }> : []
      check('models.json apiKey encrypted at rest (enc:v1:)',
        rawModelsText.length > 0 && !rawModelsText.includes('sk-local-smoke-key')
          && storedModels.length === 1 && typeof storedModels[0]!.apiKey === 'string'
          && storedModels[0]!.apiKey!.startsWith(MODEL_CREDENTIAL_CIPHER_PREFIX),
        { modelsPath, cipherPrefix: typeof storedModels[0]?.apiKey === 'string' ? storedModels[0]!.apiKey!.slice(0, 7) : null })
      check('llm:list-models returns decrypted apiKey', listedModels[0]!.apiKey === smokeModel.apiKey)
      const connection = await client.invoke<{ success: boolean }>('llm:test-connection', smokeModel)
      check('llm:test-connection', connection.success === true, connection)
      const discovery = await client.invoke<{ success: boolean; models: Array<{ id: string }> }>('llm:discover-models', smokeModel)
      check('llm:discover-models', discovery.success === true && discovery.models.length === 1 && discovery.models[0]!.id === 'smoke-writer', discovery.models?.length)
      // P2-14 (M-05/SYS-03): public plaintext http model endpoint rejected with MODEL_ENDPOINT_INSECURE (no network).
      const insecureModel = { ...smokeModel, id: 'smoke-insecure-endpoint', baseUrl: 'http://example.com/v1' }
      const insecureTest = await client.invoke<{ success: boolean; failure?: { code?: string } }>('llm:test-connection', insecureModel)
      check('model endpoint policy rejects public http', insecureTest.success === false && insecureTest.failure?.code === MODEL_ENDPOINT_INSECURE, insecureTest.failure)

      const authorInputs = [
        { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
        { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 100, wordsPerChapter: 3000 }) },
        { id: 'draft:target-units', text: '100' },
      ]
      const smokeQuery = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] }
      const smokePrompt = ['第1章 雪夜归人：雪夜拾得铜镜；人物：沈青。', '仙侠；冷峻紧凑，白描为主。请写约100字中文正文，分两段。'].join('\n\n')
      const smokeSystem = '你是一位中文小说写作助手。'
      const authorUnits = Buffer.byteLength('作者材料', 'utf8')
      const smokeDecision = {
        version: 1, verdict: 'admitted', promptHash: sha256Hex(smokePrompt),
        capacity: { maxInputUnits: 8 * 1024 * 1024, methodVersion: 'utf8-bytes-v1', admittedUnits: authorUnits },
        coverage: { required: 1, included: 1, complete: true },
        included: [{ sourceId: 'author:required', revision: 1, contentHash: sha256Hex('作者材料'), category: 'author', required: true, units: authorUnits }],
        omitted: [],
      }
      const smokePrepReq = { chapterNumber: 1, modelId: smokeModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs, query: smokeQuery, selectedDraftIds: [] }
      const prepared = await client.invoke<{ preparationId: string; knowledgeSnapshot: { version: number; outcome: { kind: string } }; materialBudget: { contextWindowTokens: number } }>('generation:prepare-draft-context', smokePrepReq, upstreamContext)
      check('generation:prepare-draft-context', typeof prepared.preparationId === 'string' && prepared.preparationId.length > 0
        && prepared.knowledgeSnapshot?.version === 2 && prepared.knowledgeSnapshot.outcome?.kind === 'searched'
        && prepared.materialBudget?.contextWindowTokens === 32768, { knowledge: prepared.knowledgeSnapshot?.outcome, budget: prepared.materialBudget?.contextWindowTokens })
      const beginSmokeRun = async (prepId: string, nonce: string) => await client.invoke<{ handle: { projectId: string; epoch: string; rootActionId: string; runId: string }; status: string; nonReplayable: boolean }>('generation:begin', {
        operation: 'chapter-draft', uiActionNonce: nonce, modelId: smokeModel.id, chapterNumber: 1,
        selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs,
        output: 'visible-text', preparationId: prepId, materialDecision: smokeDecision,
      }, upstreamContext)
      const execTask = {
        purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
        budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 100, segmentable: false },
        messages: [{ role: 'system', content: smokeSystem }, { role: 'user', content: smokePrompt }],
      }
      const view = await beginSmokeRun(prepared.preparationId, 'smoke-gen-nonce-1')
      check('generation:begin', view.status === 'running' && view.nonReplayable === false && typeof view.handle.runId === 'string', view.handle.runId)
      const eventsBeforeExec = events.length
      const execStartedAt = performance.now()
      const receipt = await client.invoke<{ outcome: { status: string; finishReason: string; content: string; receipt: { visibleArtifact: { artifactId: string } } }; run: { status: string } }>(
        'generation:execute', { handle: view.handle, invocationNonce: 'smoke-gen-exec-1', task: execTask }, upstreamContext,
      )
      const execMs = Math.round((performance.now() - execStartedAt) * 1000) / 1000
      const runEvents = events.slice(eventsBeforeExec).filter((event) => event.channel === 'generation:snapshot').map((event) => event.payload as { status: string; text: string; revision: number })
      const completedEvent = runEvents.find((payload) => payload.status === 'completed' && payload.text === SMOKE_DRAFT_TEXT)
      check('generation:execute', receipt.outcome.status === 'completed' && receipt.outcome.finishReason === 'stop' && receipt.outcome.content === SMOKE_DRAFT_TEXT, { ms: execMs, len: receipt.outcome.content.length })
      check('generation:snapshot events', runEvents.length >= 2 && Boolean(completedEvent) && runEvents.some((payload) => payload.status === 'running'), { events: runEvents.length, statuses: [...new Set(runEvents.map((e) => e.status))] })
      const streamRequest = smokeLlm.requests.find((request) => request.stream)
      check('mock LLM stream request', Boolean(streamRequest) && streamRequest!.path === '/v1/chat/completions' && (streamRequest!.body as { model?: string })?.model === 'smoke-writer', streamRequest?.path)
      const composition = await client.invoke<{ algorithm: string; text: string; textHash: string; artifactIds: string[] }>(
        'generation:compose-visible', view.handle, [receipt.outcome.receipt.visibleArtifact.artifactId], sha256Hex(SMOKE_DRAFT_TEXT), 'draft-visible-v3', upstreamContext,
      )
      check('generation:compose-visible', composition.text === SMOKE_DRAFT_TEXT && composition.textHash === sha256Hex(SMOKE_DRAFT_TEXT) && composition.algorithm === 'draft-visible-v3')
      const committed = await client.invoke<{ success: boolean; id: number; version: number; content: string; contentHash: string }>(
        'generation:commit-draft', { handle: view.handle, chapterNumber: 1, source: 'write', expectedCompositionHash: sha256Hex(SMOKE_DRAFT_TEXT) }, upstreamContext,
      )
      const committedFull = await client.invoke<{ id: number; content: string; source: string }>('db:draft-get-full', committed.id, upstreamPath, upstreamContext)
      check('generation:commit-draft', committed.success === true && committed.content === SMOKE_DRAFT_TEXT && committed.contentHash === sha256Hex(SMOKE_DRAFT_TEXT)
        && committedFull.content === SMOKE_DRAFT_TEXT && committedFull.source === 'write', { id: committed.id, version: committed.version })
      const replayCommitted = await client.invoke<{ id: number; version: number }>('generation:commit-draft', { handle: view.handle, chapterNumber: 1, source: 'write', expectedCompositionHash: sha256Hex(SMOKE_DRAFT_TEXT) }, upstreamContext)
      check('generation:commit-draft replay idempotent', replayCommitted.id === committed.id && replayCommitted.version === committed.version)

      // Cancel run: mid-stream cancel closes stream, returns cancelled view, leaves drafts untouched.
      const prepared2 = await client.invoke<{ preparationId: string }>('generation:prepare-draft-context', smokePrepReq, upstreamContext)
      const view2 = await beginSmokeRun(prepared2.preparationId, 'smoke-gen-nonce-2')
      const eventsBeforeCancelRun = events.length
      const streamCountBeforeCancelRun = smokeLlm.requests.filter((request) => request.stream).length
      const execPromise = client.invoke<{ outcome: { status: string; finishReason: string }; run: { status: string } }>(
        'generation:execute', { handle: view2.handle, invocationNonce: 'smoke-gen-exec-2', task: execTask }, upstreamContext,
      )
      const waitDeadline = Date.now() + 3000
      while (Date.now() < waitDeadline) {
        const snapshotCount = events.slice(eventsBeforeCancelRun).filter((event) => event.channel === 'generation:snapshot').length
        const liveStreams = smokeLlm.requests.filter((request) => request.stream)
        const liveStream = liveStreams[liveStreams.length - 1]
        if (snapshotCount >= 2 && liveStreams.length > streamCountBeforeCancelRun && liveStream && liveStream.chunksWritten >= 1) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const cancelledView = await client.invoke<{ status: string; artifacts: Array<{ status: string }> }>('generation:cancel', view2.handle, upstreamContext)
      const cancelledRun = await execPromise
      const streamRequests = smokeLlm.requests.filter((request) => request.stream)
      const cancelledStream = streamRequests[streamRequests.length - 1]!
      const closeDeadline = Date.now() + 500
      while (Date.now() < closeDeadline && !cancelledStream.closedEarly) await new Promise((resolve) => setTimeout(resolve, 10))
      const latestAfterCancel = await client.invoke<{ id: number }>('db:draft-get-latest', 1, upstreamPath, upstreamContext)
      check('generation:cancel', cancelledView.status === 'cancelled' && cancelledRun.outcome.finishReason === 'error' && cancelledRun.run.status === 'cancelled'
        && cancelledStream.closedEarly === true && latestAfterCancel.id === committed.id, { streamChunks: cancelledStream.chunksWritten, closedEarly: cancelledStream.closedEarly, latestDraftId: latestAfterCancel.id })
      const listedRuns = await client.invoke<Array<{ handle: { runId: string }; status: string }>>('generation:list', ['chapter-draft'], upstreamContext)
      check('generation:list', listedRuns.length === 2 && listedRuns.some((run) => run.handle.runId === view.handle.runId) && listedRuns.some((run) => run.handle.runId === view2.handle.runId && run.status === 'cancelled'), listedRuns.map((run) => run.status))
      generationSlice = {
        modelId: smokeModel.id,
        preparationId: prepared.preparationId,
        runId: view.handle.runId,
        draftId: committed.id,
        draftVersion: committed.version,
        draftUnits: committedFull.content.length,
        executeMs: execMs,
        snapshotEvents: runEvents.length,
        cancelRunId: view2.handle.runId,
        cancelledChunks: cancelledStream.chunksWritten,
        listedRuns: listedRuns.map((run) => ({ runId: run.handle.runId, status: run.status })),
        mockRequests: smokeLlm.requests.map((request) => ({ method: request.method, path: request.path, stream: request.stream })),
      }
    } finally {
      await smokeLlm.close()
    }

    // P2-7b: knowledge base (SQLite kb_* tables via host/knowledge adapter, upstream registerKBController).
    // No embedding model is configured (the smoke LLM model only has purpose 'generation'), so imports stay
    // text-only and kb:search falls back to full-text retrieval (score 0.5).
    const kbFinalizedText = '第1章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。沈青在药铺柜台后发现一枚旧铜镜，镜背云纹里藏着一张渡口的账本。'
    const kbFinalizedFile = '第1章 雪夜归人 正文.md'
    const kbPlanText = '人物小传：沈青，青石镇药铺学徒，雪夜拾得旧铜镜，与渡口账本旧案有关。'
    const kbImport = await client.invoke<{ success: boolean; docId?: string; chunkCount?: number; replaced?: string[] }>(
      'kb:import-text', kbFinalizedText, kbFinalizedFile, upstreamPath, upstreamContext,
    )
    check('kb:import-text', kbImport.success === true && typeof kbImport.docId === 'string' && (kbImport.chunkCount ?? 0) >= 1,
      { docId: kbImport.docId, chunkCount: kbImport.chunkCount })
    const kbDocs = await client.invoke<Array<{ id: string; fileName: string; chunkCount: number; materialRole?: string; role?: string; finalizeChapter?: number }>>(
      'kb:list-documents', upstreamPath, upstreamContext,
    )
    const kbDoc = kbDocs.find((doc) => doc.id === kbImport.docId)
    check('kb:list-documents', kbDocs.length === 1 && Boolean(kbDoc) && kbDoc!.fileName === kbFinalizedFile
      && kbDoc!.chunkCount === kbImport.chunkCount && kbDoc!.materialRole === 'finalized-chapter' && kbDoc!.role === 'finalized-chapter', kbDocs.length)
    const kbStats1 = await client.invoke<{ documentCount: number; totalChunks: number; vectorDimension: number }>('kb:stats', upstreamPath, upstreamContext)
    check('kb:stats', kbStats1.documentCount === 1 && kbStats1.totalChunks === kbImport.chunkCount && kbStats1.vectorDimension === 0, kbStats1)
    const kbCopy = await client.invoke<{ available: boolean; content?: string; indexStatus: string }>('kb:read-document-copy', kbImport.docId!, upstreamPath, upstreamContext)
    check('kb:read-document-copy', kbCopy.available === true && kbCopy.content === kbFinalizedText && kbCopy.indexStatus === 'current', kbCopy.indexStatus)
    const kbSearch = await client.invoke<Array<{ text: string; score: number; fileName: string; docId: string; role?: string }>>(
      'kb:search', '铜镜 账本', 5, upstreamPath, upstreamContext,
    )
    check('kb:search (fts fallback)', kbSearch.length >= 1 && kbSearch[0]!.score === 0.5 && kbSearch[0]!.docId === kbImport.docId
      && kbSearch[0]!.text.includes('铜镜') && kbSearch[0]!.role === 'finalized-chapter', { hits: kbSearch.length, score: kbSearch[0]?.score })
    const kbWriting = await client.invoke<Array<{ text: string; score: number; docId: string }>>(
      'kb:search-writing-context', '铜镜 账本', 5, upstreamPath, upstreamContext,
    )
    check('kb:search-writing-context', kbWriting.length >= 1 && kbWriting[0]!.docId === kbImport.docId, kbWriting.length)
    const kbPlanning = await client.invoke<{ success: boolean; docId?: string; chunkCount?: number; replaced?: string[] }>(
      'kb:import-planning-text', kbPlanText, '人物小传.md', upstreamPath, [], 'smoke-kb-import-1', upstreamContext,
    )
    check('kb:import-planning-text', kbPlanning.success === true && typeof kbPlanning.docId === 'string' && (kbPlanning.chunkCount ?? 0) >= 1, kbPlanning)
    const kbDocs2 = await client.invoke<Array<{ id: string; role?: string; fileName: string }>>('kb:list-documents', upstreamPath, upstreamContext)
    const kbPlanDoc = kbDocs2.find((doc) => doc.id === kbPlanning.docId)
    check('kb:list-documents (planning)', kbDocs2.length === 2 && Boolean(kbPlanDoc) && kbPlanDoc!.role === 'author-material' && kbPlanDoc!.fileName === '人物小传.md', kbDocs2.length)
    const kbConflicts = await client.invoke<unknown[]>('kb:planning-import-conflicts', [{ fileName: '人物小传.md', text: '另一份不同的资料' }], upstreamPath, upstreamContext)
    check('kb:planning-import-conflicts', Array.isArray(kbConflicts) && kbConflicts.length <= 1, kbConflicts.length)
    const kbAuthorInputs = [
      { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
      { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 100, wordsPerChapter: 3000 }) },
      { id: 'draft:target-units', text: '100' },
    ]
    const kbQuery = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] }
    const kbPrep = await client.invoke<{
      preparationId: string; knowledgeSnapshot: { version: number; outcome: { kind: string }; lanes: Array<{ lane: string; documents: number }>; passages: Array<{ lane: string; documentId: string; matchedBy: string; fileName: string }> }
    }>('generation:prepare-draft-context', {
      chapterNumber: 1, modelId: 'smoke-local-writer', promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
      authorInputs: kbAuthorInputs, query: kbQuery, selectedDraftIds: [],
    }, upstreamContext)
    const kbPrepAuthorLane = kbPrep.knowledgeSnapshot.lanes.find((lane) => lane.lane === 'author')
    const kbPrepHistoryLane = kbPrep.knowledgeSnapshot.lanes.find((lane) => lane.lane === 'history')
    check('generation:prepare-draft-context uses kb passages', kbPrep.knowledgeSnapshot.version === 2 && kbPrep.knowledgeSnapshot.outcome.kind === 'searched'
      && kbPrepAuthorLane?.documents === 1 && kbPrepHistoryLane?.documents === 0
      && kbPrep.knowledgeSnapshot.passages.length >= 1
      && kbPrep.knowledgeSnapshot.passages.some((passage) => passage.lane === 'author' && passage.documentId === kbPlanning.docId && passage.fileName === '人物小传.md'),
      { lanes: kbPrep.knowledgeSnapshot.lanes, passages: kbPrep.knowledgeSnapshot.passages.length, matchedBy: kbPrep.knowledgeSnapshot.passages.map((p) => p.matchedBy) })
    const kbVectorless = await client.invoke<{ success: boolean; errorCode?: string }>('kb:get-vectorless-count', upstreamPath, upstreamContext)
    check('kb:get-vectorless-count unconfigured', kbVectorless.success === false && kbVectorless.errorCode === 'EMBEDDING_MODEL_NOT_CONFIGURED', kbVectorless)
    const kbStatus = await client.invoke<{ embeddingConfigured: boolean; canRebuild: boolean; totalChunks: number; vectorlessCount: number }>('kb:get-vector-rebuild-status', upstreamPath, upstreamContext)
    check('kb:get-vector-rebuild-status unconfigured', kbStatus.embeddingConfigured === false && kbStatus.canRebuild === false && kbStatus.totalChunks === 0, kbStatus)
    const kbStop = await client.invoke<{ success: boolean }>('kb:rebuild-stop', upstreamPath, upstreamContext)
    const kbTidyStop = await client.invoke<{ success: boolean }>('kb:tidy-stop', upstreamPath, upstreamContext)
    check('kb:rebuild-stop / kb:tidy-stop', kbStop.success === true && kbTidyStop.success === true)
    const kbCleared = await client.invoke<{ success: boolean }>('kb:clear-all', upstreamPath, upstreamContext)
    const kbStatsAfter = await client.invoke<{ documentCount: number; totalChunks: number; vectorDimension: number }>('kb:stats', upstreamPath, upstreamContext)
    const kbSearchAfter = await client.invoke<unknown[]>('kb:search', '铜镜 账本', 5, upstreamPath, upstreamContext)
    check('kb:clear-all', kbCleared.success === true && kbStatsAfter.documentCount === 0 && kbStatsAfter.totalChunks === 0 && kbSearchAfter.length === 0, { stats: kbStatsAfter, hits: kbSearchAfter.length })
    kbSlice = {
      importText: { docId: kbImport.docId, chunkCount: kbImport.chunkCount },
      stats: kbStats1,
      searchHits: kbSearch.length,
      searchTop: kbSearch[0] ? { score: kbSearch[0].score, fileName: kbSearch[0].fileName, role: kbSearch[0].role } : null,
      writingContextHits: kbWriting.length,
      planningDocId: kbPlanning.docId,
      planningDocuments: kbDocs2.length,
      planningConflicts: kbConflicts.length,
      generationSnapshot: {
        outcome: kbPrep.knowledgeSnapshot.outcome.kind,
        lanes: kbPrep.knowledgeSnapshot.lanes,
        passages: kbPrep.knowledgeSnapshot.passages.length,
        matchedBy: kbPrep.knowledgeSnapshot.passages.map((passage) => passage.matchedBy),
      },
      vectorlessUnconfigured: kbVectorless.errorCode,
      clearedStats: kbStatsAfter,
    }

    const unknown = await client.invokeEnvelope('no:such:channel')
    check('unknown channel error', unknown.error?.code === 'UNKNOWN_CHANNEL', unknown.error)

    // P2-11: SAF dialog/file-grant/import/avatar channels are registered (host:saf-probe is the raw bridge probe).
    const infoBefore = runtime.getInfo()
    const p211Upstream = ['dialog:select-export-directory', 'dialog:select-novel-files', 'fs:grant-read-file', 'fs:grant-write-file', 'fs:grant-mkdir', 'character-avatar:choose', 'character-avatar:commit', 'character-avatar:read-batch', 'character-avatar:remove']
    check('P2-11 SAF channels registered', p211Upstream.every((name) => infoBefore.channels.upstreamChannels.includes(name)) && infoBefore.channels.testChannels.includes('host:saf-probe'), { total: infoBefore.channels.total, upstream: infoBefore.channels.upstream, test: infoBefore.channels.test })
    // P2-12: archive (5) + cloud-backup (8) + update (6) channels; P2-13 adds 4 production + 1 host test probe
    // = 328 total (305 production/upstream + 23 host/test).
    const p212Upstream = [
      'dialog:select-project-archive-export', 'dialog:select-project-archive', 'dialog:select-project-restore-target',
      'project:archive-export', 'project:archive-restore',
      'cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup',
      'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential',
      'update:get-state', 'update:check', 'update:download', 'update:open-release', 'update:defer-reminder', 'update:quit-and-install',
    ]
    check('P2-12 archive/cloud-backup/update channels registered', p212Upstream.every((name) => infoBefore.channels.upstreamChannels.includes(name)) && infoBefore.channels.total === 328 && infoBefore.channels.upstream === 305 && infoBefore.channels.test === 23, { total: infoBefore.channels.total, upstream: infoBefore.channels.upstream, test: infoBefore.channels.test })
    // P2-12: update:get-state must be registered and resolve a sane disabled state when native bridge is off.
    const updateState = await client.invoke<{ status: string; currentVersion: string }>('update:get-state')
    check('update:get-state disabled fallback', updateState.status === 'disabled' && typeof updateState.currentVersion === 'string', updateState)
    // P2-13 G-12: 4 production storage/app channels + 1 host:notify-probe test channel
    // = 328 total (305 production/upstream + 23 host:* test/adaptation).
    const p213Channels = ['storage:get-usage', 'storage:clear-cache', 'storage:get-data-version', 'app:get-info']
    check('P2-13 storage/app channels registered', p213Channels.every((name) => infoBefore.channels.upstreamChannels.includes(name)) && infoBefore.channels.total === 328 && infoBefore.channels.upstream === 305 && infoBefore.channels.test === 23, { total: infoBefore.channels.total, upstream: infoBefore.channels.upstream, test: infoBefore.channels.test })
    const usage = await client.invoke<{ success: boolean; totalBytes: number; categories: Record<string, number>; computedAt?: string }>('storage:get-usage')
    const usageSum = usage.categories ? Object.values(usage.categories).reduce((sum, n) => sum + Number(n || 0), 0) : -1
    check('storage:get-usage categories sum to totalBytes', usage.success === true && typeof usage.totalBytes === 'number' && usageSum === usage.totalBytes && typeof usage.computedAt === 'string', { totalBytes: usage.totalBytes, categories: usage.categories })
    fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true })
    fs.writeFileSync(path.join(dataDir, 'tmp', 'p2-13-smoke.tmp'), Buffer.alloc(4096, 7))
    const cleared = await client.invoke<{ success: boolean; freedBytes: number; cleared: Array<{ path: string }> }>('storage:clear-cache')
    check('storage:clear-cache frees tmp cache only', cleared.success === true && cleared.freedBytes >= 4096 && cleared.cleared.some((c) => c.path === 'tmp') && !fs.existsSync(path.join(dataDir, 'tmp', 'p2-13-smoke.tmp')) && fs.existsSync(project.databasePath), cleared)
    const dataVersion = await client.invoke<{ success: boolean; schemaVersion: number; supportedSchema: number }>('storage:get-data-version')
    check('storage:get-data-version reports schema', dataVersion.success === true && dataVersion.schemaVersion === CURRENT_DESKTOP_SCHEMA_VERSION && dataVersion.supportedSchema === CURRENT_DESKTOP_SCHEMA_VERSION, dataVersion)
    const appInfo = await client.invoke<{ success: boolean; versionName: string; versionCode: number; channel: string; protocol: number; schemaVersion: number; node: string }>('app:get-info')
    check('app:get-info reports app/runtime info', appInfo.success === true && typeof appInfo.versionName === 'string' && typeof appInfo.versionCode === 'number' && typeof appInfo.channel === 'string' && appInfo.protocol === HOST_BRIDGE_PROTOCOL && appInfo.schemaVersion === CURRENT_DESKTOP_SCHEMA_VERSION && appInfo.node === process.version, appInfo)

    const diagnostics = runtime.getDiagnostics()
    const infoAfter = runtime.getInfo()
    check('global data generation', typeof diagnostics.globalGeneration === 'string' && diagnostics.globalGeneration.length > 0)
    check('config.json on disk', diagnostics.paths.globalConfigPath !== null && fs.existsSync(diagnostics.paths.globalConfigPath))
    check('keystore backend is test keystore', diagnostics.safeStorage.available === true && diagnostics.safeStorage.backend === TEST_KEYSTORE_BACKEND, diagnostics.safeStorage)

    const channelCounts = infoAfter.channels

    await runtime.close()
    const closeDiag = runtime.getDiagnostics()
    check('close releases project DB & window', closeDiag.project.open === false && closeDiag.windowCount === 0 && closeDiag.slowCallLogInstalled === false)
    check('closed runtime has no project open', runtime.closed === true)

    const totalMs = Math.round((performance.now() - t0) * 1000) / 1000
    report = {
      ok: checks.every((c) => c.ok),
      smokeAt: new Date(startedAt).toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      sqliteVersion: process.versions.sqlite ?? null,
      protocol: HOST_BRIDGE_PROTOCOL,
      hostVersion: HOST_BRIDGE_VERSION,
      dataDir,
      bundlePath,
      bundleBytes,
      schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
      timings: {
        startMs,
        globalMigrationMs: info.timings.globalMigrationMs,
        controllerRegisterMs: info.timings.controllerRegisterMs,
        windowSetupMs: info.timings.windowSetupMs,
        projectCreateMs: project.timings.totalMs,
        projectMigrationMs: project.timings.createDatabaseMs,
        projectInitMs: project.timings.initDatabaseMs,
        closeMs: closeDiag.timings.closeMs,
        totalMs,
      },
      globalGeneration: diagnostics.globalGeneration,
      paths: {
        dataDir: info.paths.dataDir,
        appData: info.paths.appData,
        userData: info.paths.userData,
        velaHome: info.paths.velaHome,
        globalConfigPath: info.paths.globalConfigPath,
        projectsDir: info.paths.projectsDir,
      },
      db: {
        schemaVersion: dbInfo.schemaVersion,
        userVersion: dbInfo.userVersion,
        tableCount: dbInfo.tableCount,
        viewCount: dbInfo.views.length,
        journalMode: dbInfo.journalMode,
        integrity: dbInfo.integrity,
        foreignKeyCheckCount: dbInfo.foreignKeyCheckCount,
        hasGenerationRuns: dbInfo.hasGenerationRuns,
        hasProjectCore: dbInfo.hasProjectCore,
        hasDraftsAll: dbInfo.hasDrafts,
        hasDraftsView: dbInfo.hasDraftsView,
        hasContents: dbInfo.hasContents,
      },
      project: {
        projectId: project.projectId,
        projectPath: project.projectPath,
        databasePath: project.databasePath,
        core: { projectName: coreUpdated.projectName, genre: coreUpdated.genre, writingStyle: coreUpdated.writingStyle },
        draft: { id: draftCreated.id, chapterNumber: draftCreated.draft.chapterNumber, version: draftCreated.draft.version, wordCount: draftCreated.draft.wordCount },
      },
      upstreamSlice: {
        projectId: upstreamCreated.projectId,
        projectPath: upstreamCreated.projectPath,
        sessionLease: upstreamOpened.project.sessionLease,
        draftId: upstreamDraft.id,
        blueprintCount: blueprints.length,
        characterCount: upstreamCharacters.length,
        recentCount: upstreamRecent.length,
        overviewState: upstreamOverview.state,
        peekState: upstreamPeek.state,
      },
      generationSlice,
      kbSlice,
      channels: {
        total: channelCounts.total,
        upstream: channelCounts.upstream,
        test: channelCounts.test,
        upstreamChannels: channelCounts.upstreamChannels,
        testChannels: channelCounts.testChannels,
      },
      events: events.map((event) => ({ channel: event.channel })),
      shimWarnings: closeDiag.shimWarnings.length,
      checks,
    }
  } catch (error) {
    failure = error instanceof Error ? `${error.message}` : String(error)
    report = { ok: false, error: failure, checks, dataDir, bundlePath, bundleBytes }
    try { await runtime.close() } catch { /* ignore */ }
  } finally {
    if (createdTempDir && !options.keep) {
      try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* best effort */ }
    }
  }
  return report
}

function usage(): string {
  return [
    'Pagekin host entry (P2-2 vertical slice)',
    '',
    'Usage:',
    '  node dist/pagekin-host.mjs --smoke [--data-dir <dir>] [--keep]',
    '  node dist/pagekin-host.mjs --version',
    '',
    'Flags:',
    '  --smoke            Start a real runtime in a temp dataDir, run real upstream controllers/repositories',
    '                     through the P1-2 bridge protocol, print a JSON report and exit 0/1.',
    '  --data-dir <dir>   Use an explicit dataDir for the smoke run (implies --keep).',
    '  --keep             Keep the temp dataDir after smoke.',
  ].join('\n')
}

async function cli(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage())
    return 0
  }
  if (argv.includes('--version')) {
    console.log(`@pagekin/host-entry ${HOST_BRIDGE_VERSION} (protocol ${HOST_BRIDGE_PROTOCOL}, upstream schema ${CURRENT_DESKTOP_SCHEMA_VERSION})`)
    return 0
  }
  const smokeIndex = argv.indexOf('--smoke')
  if (smokeIndex >= 0) {
    const dataDirIndex = argv.indexOf('--data-dir')
    const dataDir = dataDirIndex >= 0 ? argv[dataDirIndex + 1] : undefined
    const keep = argv.includes('--keep') || Boolean(dataDir)
    const report = await runSmoke({ dataDir, keep, consoleWarnings: argv.includes('--verbose-warnings') })
    const text = JSON.stringify(report, null, 2)
    if (report.ok) console.log(text)
    else console.error(text)
    return report.ok ? 0 : 1
  }
  console.error(usage())
  return 2
}

function isInvokedAsMain(): boolean {
  try {
    const entry = process.argv[1]
    if (!entry) return false
    const selfPath = fileURLToPath(import.meta.url)
    return path.resolve(entry).toLowerCase() === path.resolve(selfPath).toLowerCase()
  } catch {
    return false
  }
}

if (isInvokedAsMain()) {
  cli(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    (error) => {
      console.error(error instanceof Error ? error.stack || error.message : String(error))
      process.exitCode = 1
    },
  )
}

// Keep `createHash` referenced in type-level helpers usable from consumers that inspect smoke digests.
export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}
