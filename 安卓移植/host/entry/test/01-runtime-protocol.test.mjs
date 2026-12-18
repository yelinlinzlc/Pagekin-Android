import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'
import {
  CURRENT_DESKTOP_SCHEMA_VERSION,
  HOST_BRIDGE_PROTOCOL,
  HOST_BRIDGE_VERSION,
  TEST_KEYSTORE_BACKEND,
} from '../dist/pagekin-host.mjs'

const dataDir = makeTempDataDir('pagekin-host-t01-')
const events = []
let runtime
let client

before(async () => {
  runtime = createHostRuntime({
    dataDir,
    // Function transport: events arrive as (channel, payload); results come back from handleMessage().
    transport: (channel, payload) => { events.push({ channel, payload }) },
    consoleWarnings: false,
  })
  client = createRendererClient(runtime)
  await runtime.start()
})

after(async () => {
  if (runtime) await runtime.close()
  rmDir(dataDir)
})

test('packaged bundle exports and runtime start expose real upstream global data roots', () => {
  const info = runtime.getInfo()
  assert.equal(info.ok, true)
  assert.equal(info.protocol, HOST_BRIDGE_PROTOCOL)
  assert.equal(info.version, HOST_BRIDGE_VERSION)
  assert.equal(info.schemaVersion, CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(CURRENT_DESKTOP_SCHEMA_VERSION, 13)
  assert.equal(info.node, process.version)
  assert.equal(info.blockedCode, null)
  assert.match(info.globalGeneration, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

  // Upstream main.ts: appData = dataDir; userData = resolveDefaultUserData(appData) = dataDir/ai-novel-writer;
  // canonical global data target = dataDir/ai-novel-writer-data; VELA_HOME = <target>/generations/<uuid>.
  assert.equal(info.paths.dataDir, dataDir)
  assert.equal(info.paths.appData, dataDir)
  assert.equal(info.paths.userData, path.join(dataDir, 'ai-novel-writer'))
  assert.equal(info.paths.canonicalTargetDir, path.join(dataDir, 'ai-novel-writer-data'))
  assert.equal(info.paths.velaHome, path.join(dataDir, 'ai-novel-writer-data', 'generations', info.globalGeneration))
  assert.equal(info.paths.globalConfigPath, path.join(info.paths.velaHome, 'config.json'))
  assert.ok(fs.existsSync(info.paths.velaHome))
  assert.ok(fs.existsSync(path.join(info.paths.velaHome, 'prompts')))
  assert.ok(fs.existsSync(path.join(info.paths.velaHome, 'logs')))
  assert.ok(fs.existsSync(path.join(dataDir, 'ai-novel-writer-data', '.migration', 'receipt.json')))

  // Channel catalog: P2-2 37 upstream + P2-5a 128 upstream (project 15 / db 102 / fs 8 / unsaved-edits 3)
  // + P2-6b 69 upstream (registerGenerationController: generation 24, character-proposal 6, character-identity 1,
  // finalized-character 7, finalization-generation 5, graph-generation 8, legacy-roster 7, review-revision 4,
  // import-generation 2, editor-inline 5) = 234
  // + P2-7b 20 upstream kb channels (kb:* 19 + dialog:select-knowledge-files) = 273 real upstream controller channels
  // + 21 `host:*` test/adaptation channels = 294.
  assert.equal(info.channels.upstream, 305)
  assert.equal(info.channels.test, 23)
  assert.equal(info.channels.total, 328)
  assert.equal(runtime.router.listChannels().length, 328)
  assert.equal(runtime.router.hasChannel('config:get'), true)
  assert.equal(runtime.router.hasChannel('no:such:channel'), false)
  const catalog = runtime.router.getChannelCatalog()
  assert.equal(catalog.filter((entry) => entry.kind === 'upstream-controller').length, 305)
  assert.equal(catalog.filter((entry) => entry.kind === 'test-adapter').length, 23)
  for (const expected of ['config:get', 'config:set', 'startup:get-state', 'prompt:load-global', 'skills:pick-local', 'writing-stats:read', 'window:notify-stage', 'window:resolve-close', 'llm:list-models', 'llm:test-connection', 'official-homepage:open']) {
    assert.ok(info.channels.upstreamChannels.includes(expected), `missing upstream channel ${expected}`)
  }
  // P2-5a upstream channels (project lifecycle, db core read/write, fs boundary, unsaved edits).
  for (const expected of [
    'dialog:select-folder', 'project:create', 'project:open', 'project:save', 'project:update-config',
    'project:overview-current', 'project:get-runtime-context', 'project:recent-list', 'project:recent-remove',
    'project:delete', 'project:peek-overview',
    'db:close', 'db:project-core-get', 'db:project-core-update', 'db:project-core-commit-generated',
    'db:blueprint-get', 'db:blueprint-get-all', 'db:blueprint-upsert', 'db:blueprint-upsert-many',
    'db:blueprint-commit-range', 'db:blueprint-delete', 'db:blueprint-clear-all',
    'db:character-get-all', 'db:character-roster-read', 'db:character-roster-commit', 'db:character-continuity-timeline',
    'db:draft-get-full', 'db:draft-get-latest', 'db:draft-get-meta', 'db:draft-list', 'db:draft-list-all',
    'db:draft-create', 'db:draft-update-content', 'db:draft-update-status', 'db:draft-delete',
    'db:review-create', 'db:review-get-latest', 'db:review-list', 'db:review-get-full',
    'db:revision-list', 'db:revision-merge', 'db:revision-mark-discarded', 'db:narrative-thread-list',
    'fs:read-json', 'fs:write-json', 'fs:read-file', 'fs:write-file', 'fs:check-exists', 'fs:mkdir', 'fs:list-dir',
    'unsaved-edits:read', 'unsaved-edits:set-aside', 'unsaved-edits:write',
  ]) {
    assert.ok(info.channels.upstreamChannels.includes(expected), `missing P2-5a upstream channel ${expected}`)
  }
  // P2-6b upstream channels (registerGenerationController, real upstream controller).
  for (const expected of [
    'generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:read',
    'generation:read-context', 'generation:list', 'generation:compose-visible', 'generation:commit-draft',
    'generation:resume', 'generation:restart', 'generation:discard-candidate', 'generation:read-visible-composition',
    'character-proposal:stage', 'character-identity:read', 'finalized-character:read-context',
    'finalization-generation:begin', 'graph-generation:begin', 'legacy-roster:begin',
    'review-revision:prepare', 'import-generation:execute', 'editor-inline:begin',
  ]) {
    assert.ok(info.channels.upstreamChannels.includes(expected), `missing P2-6b upstream channel ${expected}`)
  }
  for (const host of ['host:ping', 'host:create-project', 'host:open-project', 'host:close-project', 'host:draft-create']) {
    assert.ok(info.channels.testChannels.includes(host), `missing host:* test channel ${host}`)
  }

  // bridge:ready announced on boot via host.sendToRenderer (function transport).
  const ready = events.filter((event) => event.channel === 'bridge:ready')
  assert.equal(ready.length, 1)
  assert.equal(ready[0].payload.reason, 'boot')
  assert.equal(ready[0].payload.protocol, 1)
  assert.equal(ready[0].payload.datadir, dataDir)
  assert.equal(ready[0].payload.globalGeneration, info.globalGeneration)
  assert.equal(ready[0].payload.channels, 328)
  assert.equal(ready[0].payload.upstreamChannels, 305)
  assert.equal(ready[0].payload.testChannels, 23)
  assert.equal(ready[0].payload.schemaVersion, 13)
})

test('config:get / config:set round-trip through ipc:invoke persists real JSON in VELA_HOME', async () => {
  const defaultsEnvelope = await client.invokeEnvelope('config:get')
  assert.equal(typeof defaultsEnvelope.id, 'number')
  assert.equal(defaultsEnvelope.error, undefined)
  assert.equal(defaultsEnvelope.value.theme, 'dark')
  assert.equal(defaultsEnvelope.value.editorFontSize, 16)
  assert.equal(defaultsEnvelope.value.autoSaveInterval, 30)
  assert.equal(defaultsEnvelope.value.defaultModelId, null)
  assert.deepEqual(defaultsEnvelope.value.proxy, { enabled: false, type: 'http', host: '', port: 7890 })

  const patch = { theme: 'light', editorFontSize: 20, nested: { a: 1, 中文: '书童', emoji: '🖋️📖' } }
  const setResult = await client.invoke('config:set', patch)
  assert.deepEqual(setResult, { success: true })

  const after = await client.invoke('config:get')
  assert.equal(after.theme, 'light')
  assert.equal(after.editorFontSize, 20)
  assert.deepEqual(after.nested, patch.nested)
  assert.equal(after.autoSaveInterval, 30) // defaults merged in

  const configPath = runtime.getPaths().globalConfigPath
  const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  assert.equal(onDisk.theme, 'light')
  assert.equal(onDisk.nested.中文, '书童')
  const leftovers = fs.readdirSync(path.dirname(configPath)).filter((name) => name.includes('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('upstream startup controller: trust check, appearance ack, file-helper guide via openExternal', async () => {
  const state = await client.invoke('startup:get-state')
  assert.equal(state.state, 'ready')
  assert.equal(state.globalGeneration, runtime.getInfo().globalGeneration)
  assert.match(state.launchId, /^[0-9a-f-]{36}$/i)

  assert.equal(await client.invoke('startup:appearance-ack', {}), false)
  assert.equal(await client.invoke('startup:appearance-ack', { storageKey: 'x', profileRevision: 1, globalGeneration: 'nope' }), false)

  const opened = await client.invoke('startup:open-file-helper-guide', 'zh-CN')
  assert.equal(opened, true)
  const calls = runtime.getDiagnostics().openExternalCalls
  assert.equal(calls.length, 1)
  assert.ok(calls[0].url.startsWith('https://github.com/EthanYoQ/Pagekin/blob/master/docs/guide/install.zh.md#'))
})

test('damaged config.json: upstream failure envelope {success:false,failure} passes through untouched', async () => {
  const configPath = runtime.getPaths().globalConfigPath
  fs.writeFileSync(configPath, '{bad json', 'utf8')

  const getEnvelope = await client.invokeEnvelope('config:get')
  assert.equal(getEnvelope.error, undefined)
  assert.equal(getEnvelope.value.theme, 'dark') // readJsonFile fallback
  assert.equal(fs.readFileSync(configPath, 'utf8'), '{bad json') // never overwritten by read

  const setEnvelope = await client.invokeEnvelope('config:set', { theme: 'light' })
  assert.equal(setEnvelope.error, undefined, 'business failure must resolve, not reject')
  assert.deepEqual(setEnvelope.value, { success: false, failure: { code: 'CONFIG_FILE_DAMAGED' } })
  assert.equal(fs.readFileSync(configPath, 'utf8'), '{bad json') // corrupt file preserved

  // Recovery: remove corrupt file, config:set writes a fresh real config again.
  fs.unlinkSync(configPath)
  const recovered = await client.invoke('config:set', { theme: 'light', editorFontSize: 20 })
  assert.deepEqual(recovered, { success: true })
  assert.equal((await client.invoke('config:get')).theme, 'light')
})

test('protocol errors: unknown/invalid channel, id preserved, upstream handle() sanitization', async () => {
  const raw = await runtime.handleMessage({ eventName: 'ipc:invoke', args: [4242, 'no:such:channel', []] })
  assert.equal(raw.id, 4242)
  assert.equal(raw.value, undefined)
  assert.equal(raw.error.code, 'UNKNOWN_CHANNEL')
  assert.match(raw.error.message, /no:such:channel/)

  const reserved = await client.invokeEnvelope('ipc:invoke')
  assert.equal(reserved.error.code, 'UNKNOWN_CHANNEL')
  const doubleReserved = await client.invokeEnvelope('__internal')
  assert.equal(doubleReserved.error.code, 'UNKNOWN_CHANNEL')
  const empty = await client.invokeEnvelope('')
  assert.equal(empty.error.code, 'INVALID_CHANNEL')
  const nonString = await runtime.handleMessage({ eventName: 'ipc:invoke', args: [7, 123, []] })
  assert.equal(nonString.id, 7)
  assert.equal(nonString.error.code, 'INVALID_CHANNEL')

  // Real upstream handle() sanitizes unregistered thrown errors to IPC_HANDLER_FAILED.
  const thrown = await client.invokeEnvelope('host:throw')
  assert.equal(thrown.error.message, 'IPC_HANDLER_FAILED')
  assert.equal(thrown.error.code, 'HANDLER_ERROR')
  assert.ok(!JSON.stringify(thrown).includes('SECRET_DETAIL'))

  // Registered code carried only in the error message is preserved as sanitized message.
  const registered = await client.invokeEnvelope('host:throw-registered')
  assert.equal(registered.error.message, 'PROJECT_NOT_OPEN')
  assert.equal(registered.error.code, 'HANDLER_ERROR')

  // Coded upstream error instance keeps its `.code` through handle() and reaches the wire error code.
  const coded = await client.invokeEnvelope('host:throw-coded')
  assert.equal(coded.error.code, 'PROJECT_NOT_OPEN')
  assert.equal(coded.error.message, 'PROJECT_NOT_OPEN')

  // Direct runtime.invoke / client.invoke reject with coded Error for unknown channels.
  await assert.rejects(() => runtime.invoke('no:such:channel'), (error) => error.code === 'UNKNOWN_CHANNEL')
  await assert.rejects(() => client.invoke('no:such:channel'), (error) => error.code === 'UNKNOWN_CHANNEL')
})

test('invalid bridge messages are answered without throwing', async () => {
  assert.deepEqual(await runtime.handleMessage(null), { ok: false, error: { code: 'INVALID_MESSAGE', message: '消息必须是 { eventName, args } 或事件名字符串' } })
  assert.equal((await runtime.handleMessage({ eventName: 'ipc:result', args: [{}] })).error.code, 'UNSUPPORTED_DIRECTION')
  assert.equal((await runtime.handleMessage({ eventName: 'ipc:event', args: [{}] })).error.code, 'UNSUPPORTED_DIRECTION')
  assert.equal((await runtime.handleMessage({ eventName: 'not:a:bridge:message' })).error.code, 'UNKNOWN_MESSAGE')
  assert.deepEqual(await client.send('test:no-listener', []), { ok: true, channel: 'test:no-listener', delivered: false })
})

test('ipc:send reaches ipcMain.on listeners registered on the shim', async () => {
  const received = []
  runtime.router.ipcMain.on('test:ping', (_event, a, b) => { received.push([a, b]) })
  const ack = await client.send('test:ping', 'hello', { n: 2 })
  assert.equal(ack.ok, true)
  assert.equal(ack.delivered, true)
  assert.deepEqual(received, [['hello', { n: 2 }]])
})

test('ipc:handshake re-emits bridge:ready with client info', async () => {
  const before = events.length
  const ack = await client.handshake({ version: '0.1.0', protocol: 1, reason: 'unit-test' })
  assert.deepEqual(ack, { ok: true, event: 'bridge:ready', reason: 'handshake' })
  assert.equal(events.length, before + 1)
  const ready = events[events.length - 1]
  assert.equal(ready.channel, 'bridge:ready')
  assert.equal(ready.payload.reason, 'handshake')
  assert.deepEqual(ready.payload.client, { version: '0.1.0', protocol: 1, reason: 'unit-test' })
  assert.equal(ready.payload.protocol, 1)
})

test('1MB Chinese payload round-trips over the JSON P1-2 ipc:invoke/ipc:result envelope', async () => {
  const big = '书'.repeat(1024 * 1024)
  const digestIn = createHash('sha256').update(big, 'utf8').digest('hex')
  const t0 = performance.now()
  const message = JSON.parse(JSON.stringify({ eventName: 'ipc:invoke', args: [9001, 'host:echo', [big]] }))
  const envelope = await runtime.handleMessage(message)
  const outbound = JSON.parse(JSON.stringify(envelope))
  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100
  assert.equal(outbound.id, 9001)
  assert.equal(outbound.error, undefined)
  assert.equal(outbound.value.length, big.length)
  assert.equal(outbound.value, big)
  assert.equal(createHash('sha256').update(outbound.value, 'utf8').digest('hex'), digestIn)
  assert.ok(elapsedMs < 5000, `1MB echo took ${elapsedMs}ms`)
  console.log(`[01] 1MB echo round-trip ${elapsedMs}ms (JSON stringify inbound + handleMessage + JSON stringify outbound)`)
})

test('real upstream controllers respond: app-data, writing-stats, llm, window, official-homepage, model-provider', async () => {
  // app-data-controller (prompts)
  assert.deepEqual(await client.invoke('prompt:load-global'), { templates: [], diagnostics: [] })
  const badPrompt = await client.invokeEnvelope('prompt:save-global', {})
  assert.equal(badPrompt.error, undefined)
  assert.deepEqual(badPrompt.value, { success: false, failure: { code: 'IPC_HANDLER_FAILED' } })

  // writing-stats-controller (real WritingStatsLedger backed by VELA_HOME/writing-stats.json)
  const stats = await client.invoke('writing-stats:read')
  assert.match(stats.today, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(stats.recent.length, 14)

  // llm-controller (real models.json / config.json access)
  assert.deepEqual(await client.invoke('llm:list-models'), [])
  assert.equal(await client.invoke('llm:get-default-model'), null)
  assert.deepEqual(await client.invoke('llm:set-default-model', 'model-smoke-1'), { success: true })
  assert.equal(await client.invoke('llm:get-default-model'), 'model-smoke-1')
  assert.equal((await client.invoke('config:get')).defaultModelId, 'model-smoke-1')
  const stages = await client.invoke('llm:get-stage-models')
  assert.equal(typeof stages, 'object')

  // window-controller
  assert.deepEqual(await client.invoke('window:minimize'), { success: true })
  assert.deepEqual(await client.invoke('window:toggle-maximize'), { success: true, maximized: true })
  assert.deepEqual(await client.invoke('window:hold-session-end', 'unit-test'), { success: true })

  // stage-notification-controller → shim Notification → host notify hook
  assert.deepEqual(await client.invoke('window:notify-stage', { title: '生成完成', body: '第 1 章已完成' }), { shown: true })
  const notifications = runtime.getDiagnostics().notifications
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].title, '生成完成')
  assert.equal(notifications[0].body, '第 1 章已完成')
  assert.equal(typeof notifications[0].id, 'number')

  // official-homepage-controller / model-provider-resource-controller → shell.openExternal host hook
  const beforeOpen = runtime.getDiagnostics().openExternalCalls.length
  assert.deepEqual(await client.invoke('official-homepage:open'), { success: true })
  const calls = runtime.getDiagnostics().openExternalCalls
  assert.equal(calls.length, beforeOpen + 1)
  assert.equal(calls[calls.length - 1].url, 'https://github.com/yelinlinzlc/Pagekin-Android')

  const invalidResource = await client.invokeEnvelope('model-provider-resource:open', 'not-a-resource')
  assert.equal(invalidResource.error, undefined)
  assert.deepEqual(invalidResource.value, { success: false, failure: { code: 'MODEL_PROVIDER_RESOURCE_OPEN_FAILED' } })
})

test('safeStorage uses injected synchronous keystore hooks (deterministic test keystore)', async () => {
  const text = '书童·测试密钥 🖋️📖 𠮷𠀀 mixed ASCII 123!'
  const result = await client.invoke('host:keystore-roundtrip', text)
  assert.equal(result.available, true)
  assert.equal(result.backend, TEST_KEYSTORE_BACKEND)
  assert.equal(result.decrypted, text)
  assert.equal(result.roundtripOk, true)
  assert.equal(result.randomizedIv, true)
  assert.equal(result.containsPlaintext, false)
  assert.equal(result.formatPrefix, 'pkks1:')
  assert.ok(result.encryptedBytes > Buffer.byteLength(text, 'utf8'))
  const diag = runtime.getDiagnostics()
  assert.equal(diag.safeStorage.available, true)
  assert.equal(diag.safeStorage.backend, TEST_KEYSTORE_BACKEND)
  assert.equal(diag.httpProxyCompat, 'native') // Node 26.13 has http.setGlobalProxyFromEnv (added in 24.14/25.4)
  assert.deepEqual(diag.transportErrors, [])
  assert.deepEqual(diag.hostErrors, [])
})

test('config:set with proxy enabled exercises upstream network-proxy applyNetworkProxy and restores', async () => {
  const enabled = { enabled: true, type: 'http', host: '127.0.0.1', port: 7890 }
  assert.deepEqual(await client.invoke('config:set', { proxy: enabled }), { success: true })
  assert.deepEqual((await client.invoke('config:get')).proxy, enabled)
  const disabled = { enabled: false, type: 'http', host: '', port: 7890 }
  assert.deepEqual(await client.invoke('config:set', { proxy: disabled }), { success: true })
  assert.deepEqual((await client.invoke('config:get')).proxy, disabled)
})

test('dialog presets: fallback canceled and queued pickFiles drive upstream skills:pick-local', async () => {
  // Fallback: no preset → canceled.
  assert.deepEqual(await client.invoke('skills:pick-local', 'file'), { success: true, cancelled: true })

  // Queue a missing path → upstream reads it through the real dialog + writing-skill package path.
  const missing = path.join(dataDir, 'missing-skill.md')
  runtime.queueDialogResult('open', [missing])
  const rejected = await client.invokeEnvelope('skills:pick-local', 'file')
  assert.equal(rejected.error, undefined)
  assert.deepEqual(rejected.value, {
    success: false,
    failure: { code: 'WRITING_SKILL_REJECTED', note: { key: 'error.writingSkillSourceUnreadable' } },
  })
  assert.ok(runtime.getDiagnostics().dialogCalls.some((call) => call.kind === 'pickFiles'))

  // upstream skills:list-user / uninstall-user
  assert.deepEqual(await client.invoke('skills:list-user'), [])
  const badUninstall = await client.invokeEnvelope('skills:uninstall-user', '..')
  assert.equal(badUninstall.value.success, false)
  assert.equal(badUninstall.value.failure.code, 'WRITING_SKILL_REJECTED')
})
