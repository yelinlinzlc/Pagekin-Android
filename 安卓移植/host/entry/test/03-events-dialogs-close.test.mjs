import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import {
  createHostRuntime,
  createRendererClient,
  makeTempDataDir,
  rmDir,
  distBundle,
} from '../scripts/test-helpers.mjs'

const dataDir = makeTempDataDir('pagekin-host-t03-')
const posts = []
const renderedEvents = []
let runtime
let client
let globalGeneration

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

function eventsFromPosts() {
  return posts.filter((post) => post.eventName === 'ipc:event').map((post) => post.payload)
}

test('P1-2 raw postMessage transport receives bridge:ready, ipc:event and ipc:result envelopes', async () => {
  runtime = createHostRuntime({
    dataDir,
    transport: {
      postMessage: (eventName, payload) => { posts.push({ eventName, payload }) },
      sendToRenderer: (channel, payload) => { renderedEvents.push({ channel, payload }) },
    },
  })
  client = createRendererClient(runtime)
  const info = await runtime.start()
  globalGeneration = info.globalGeneration

  // Boot handshake goes out as raw `ipc:event` { channel:'bridge:ready', payload:{...} } (P1-2 §3.2).
  const boot = posts[0]
  assert.equal(boot.eventName, 'ipc:event')
  assert.equal(boot.payload.channel, 'bridge:ready')
  assert.equal(boot.payload.payload.reason, 'boot')
  assert.equal(boot.payload.payload.protocol, 1)
  assert.equal(boot.payload.payload.datadir, dataDir)
  assert.equal(boot.payload.payload.globalGeneration, globalGeneration)
  assert.equal(renderedEvents.length, 0, 'when postMessage exists it is the wire transport; sendToRenderer is not used')

  // Successful invoke: postMessage('ipc:result', { id, value }) + handleMessage resolves to same envelope.
  const setEnvelope = await runtime.handleMessage({ eventName: 'ipc:invoke', args: [501, 'config:set', [{ theme: 'light', persistedBy: 'runtime-A' }]] })
  assert.deepEqual(setEnvelope, { id: 501, value: { success: true } })
  const resultPost = posts.find((post) => post.eventName === 'ipc:result' && post.payload.id === 501)
  assert.ok(resultPost, 'ipc:result missing from transport')
  assert.deepEqual(resultPost.payload, setEnvelope)

  // Failure invoke: error envelope with id preserved.
  const errEnvelope = await runtime.handleMessage({ eventName: 'ipc:invoke', args: [502, 'no:such:channel', []] })
  assert.equal(errEnvelope.id, 502)
  assert.equal(errEnvelope.error.code, 'UNKNOWN_CHANNEL')
  const errPost = posts.find((post) => post.eventName === 'ipc:result' && post.payload.id === 502)
  assert.deepEqual(errPost.payload, errEnvelope)

  // Upstream failure envelope passes through as a value (not an error).
  const failEnvelope = await runtime.handleMessage({ eventName: 'ipc:invoke', args: [503, 'model-provider-resource:open', ['nope']] })
  assert.equal(failEnvelope.error, undefined)
  assert.deepEqual(failEnvelope.value, { success: false, failure: { code: 'MODEL_PROVIDER_RESOURCE_OPEN_FAILED' } })

  // Handshake reply.
  const beforeHandshake = posts.length
  await runtime.handleMessage({ eventName: 'ipc:handshake', args: [{ version: '0.1.0', protocol: 1, reason: 'page-reload' }] })
  assert.equal(posts.length, beforeHandshake + 1)
  const handshake = posts[posts.length - 1]
  assert.equal(handshake.eventName, 'ipc:event')
  assert.equal(handshake.payload.channel, 'bridge:ready')
  assert.equal(handshake.payload.payload.reason, 'handshake')
  assert.equal(handshake.payload.payload.client.reason, 'page-reload')
})

test('stage notification → host notify hook, click dispatch focuses window, window state controls', async () => {
  // Window exists, initially unfocused (show:false) → notification shown.
  assert.deepEqual(await client.invoke('window:notify-stage', { title: '生成完成', body: '第 3 章已完稿' }), { shown: true })
  let diag = runtime.getDiagnostics()
  assert.equal(diag.notifications.length, 1)
  assert.equal(diag.notifications[0].id, 1)
  assert.equal(diag.notifications[0].title, '生成完成')
  assert.equal(diag.notifications[0].body, '第 3 章已完稿')

  // Android notification tap → dispatchNotificationEvent(id, 'click') → upstream click handler focuses the window.
  assert.equal(runtime.dispatchNotification(1, 'click'), true)
  assert.deepEqual(await client.invoke('window:notify-stage', { title: '不应显示', body: '窗口已聚焦' }), { shown: false })
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifications.length, 1)

  // Minimize → window no longer focused → notification shown again.
  assert.deepEqual(await client.invoke('window:minimize'), { success: true })
  assert.deepEqual(await client.invoke('window:notify-stage', { title: '后台完成', body: '第 4 章已完稿' }), { shown: true })
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifications.length, 2)
  assert.equal(diag.notifications[1].id, 2)

  // Background stage notifications can be turned off via the real global config file.
  await client.invoke('config:set', { backgroundStageNotifications: false })
  assert.deepEqual(await client.invoke('window:notify-stage', { title: 'x', body: 'y' }), { shown: false })
  await client.invoke('config:set', { backgroundStageNotifications: true })
})

test('dialog presets: open/directory/save/messageBox defaults and queued values through shim dialog', async () => {
  // Fallbacks (no presets): cancel/empty, messageBox safe default = cancelId ?? defaultId ?? 0.
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'open' }), { canceled: true, filePaths: [] })
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'directory' }), { canceled: true, filePaths: [] })
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'save' }), { canceled: true, filePath: '' })
  assert.deepEqual(
    await client.invoke('host:dialog-probe', { kind: 'messageBox', options: { buttons: ['取消', '开始导入'], defaultId: 0, cancelId: 0 } }),
    { response: 0, checkboxChecked: false },
  )

  // Queue presets (FIFO) for each dialog kind.
  runtime.queueDialogResult('open', ['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'])
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'open' }), { canceled: false, filePaths: ['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'] })
  runtime.queueDialogResult('pickDirectory', 'C:\\tmp\\folder')
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'directory' }), { canceled: false, filePaths: ['C:\\tmp\\folder'] })
  runtime.queueDialogResult('save', 'C:\\tmp\\backup.pkarchive')
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'save' }), { canceled: false, filePath: 'C:\\tmp\\backup.pkarchive' })
  runtime.queueDialogResult('messageBox', { response: 1, checkboxChecked: true })
  assert.deepEqual(
    await client.invoke('host:dialog-probe', { kind: 'messageBox', options: { buttons: ['取消', '开始导入'], defaultId: 0, cancelId: 0 } }),
    { response: 1, checkboxChecked: true },
  )

  // Queue is empty again → back to fallback.
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'save' }), { canceled: true, filePath: '' })

  // clearDialogQueue works for both aliases.
  runtime.queueDialogResult('open', ['x'])
  runtime.clearDialogQueue('open')
  assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'open' }), { canceled: true, filePaths: [] })

  const calls = runtime.getDiagnostics().dialogCalls
  assert.ok(calls.filter((call) => call.kind === 'pickFiles').length >= 3)
  assert.ok(calls.some((call) => call.kind === 'pickDirectory'))
  assert.ok(calls.some((call) => call.kind === 'saveFile'))
  assert.ok(calls.some((call) => call.kind === 'messageBox'))
})

test('app.quit() close guard emits window:close-requested via P1-2 ipc:event; cancel/proceed resolves quit', async () => {
  const postCountBefore = posts.length
  runtime.requestQuit()
  let closeRequests = posts.slice(postCountBefore).filter((post) => post.eventName === 'ipc:event' && post.payload.channel === 'window:close-requested')
  assert.equal(closeRequests.length, 1)
  const firstRequestId = closeRequests[0].payload.payload.requestId
  assert.match(firstRequestId, /^\d+:1$/)
  assert.equal(runtime.getDiagnostics().quitCalls.length, 0, 'close guard must hold quit until renderer resolves')

  // Wrong request id / decision rejected by upstream window-controller.
  assert.deepEqual(await client.invoke('window:resolve-close', 'bogus', 'proceed'), { success: false })
  assert.deepEqual(await client.invoke('window:resolve-close', firstRequestId, 'maybe'), { success: false })

  // Cancel: window stays alive and quit is dropped.
  assert.deepEqual(await client.invoke('window:resolve-close', firstRequestId, 'cancel'), { success: true })
  assert.equal(runtime.getDiagnostics().quitCalls.length, 0)
  assert.equal(runtime.getDiagnostics().windowCount, 1)
  assert.deepEqual(await client.invoke('window:toggle-maximize'), { success: true, maximized: true })

  // Second quit request → new requestId → proceed destroys window and completes app.quit() → host.quit(0).
  const postCountBefore2 = posts.length
  runtime.requestQuit()
  closeRequests = posts.slice(postCountBefore2).filter((post) => post.eventName === 'ipc:event' && post.payload.channel === 'window:close-requested')
  assert.equal(closeRequests.length, 1)
  const secondRequestId = closeRequests[0].payload.payload.requestId
  assert.match(secondRequestId, /^\d+:2$/)
  assert.notEqual(secondRequestId, firstRequestId)

  assert.deepEqual(await client.invoke('window:resolve-close', secondRequestId, 'proceed'), { success: true })
  const diag = runtime.getDiagnostics()
  assert.deepEqual(diag.quitCalls, [{ kind: 'quit', code: 0 }])
  assert.equal(diag.windowCount, 0)

  // Sender is now a destroyed webContents: startup trust check rejects (blocked), window ops return false.
  assert.deepEqual(await client.invoke('startup:get-state'), { state: 'blocked' })
  assert.deepEqual(await client.invoke('window:minimize'), { success: false })
})

test('close(): DB/window/timers/handlers released; child process exits on its own with zero residual timers', async () => {
  await runtime.close()
  assert.equal(runtime.closed, true)
  const diag = runtime.getDiagnostics()
  assert.equal(diag.project.open, false)
  assert.equal(diag.windowCount, 0)
  assert.equal(diag.slowCallLogInstalled, false)
  assert.equal(runtime.router.listChannels().length, 0)
  await assert.rejects(() => runtime.invoke('config:get'), (error) => error.code === 'UNKNOWN_CHANNEL')
  // close() is idempotent.
  await runtime.close()

  const script = `
    import fs from 'node:fs'
    import os from 'node:os'
    import path from 'node:path'
    import { createHostRuntime, createRendererClient } from ${JSON.stringify(pathToFileURL(distBundle).href)}
    const childDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-host-child-'))
    const rt = createHostRuntime({ dataDir: childDataDir })
    await rt.start()
    const c = createRendererClient(rt)
    const project = await c.invoke('host:create-project', { name: 'child-proc' })
    await c.invoke('host:draft-create', { chapterNumber: 1, source: 'write', content: '子进程正文', wordCount: 5 })
    await rt.close()
    const residual = process.getActiveResourcesInfo().filter((name) => ['Timeout', 'Interval', 'Immediate', 'TCPWRAP', 'TCPSERVERWRAP', 'ChildProcess'].includes(name))
    fs.rmSync(childDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    console.log(JSON.stringify({ closed: rt.closed, projectOpen: rt.getDiagnostics().project.open, residual }))
  `
  const started = Date.now()
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  })
  const elapsedMs = Date.now() - started
  assert.equal(child.error, undefined, `child process did not exit cleanly: ${child.error?.message ?? ''}`)
  assert.equal(child.status, 0, `child stderr: ${child.stderr}`)
  const lines = child.stdout.trim().split(/\r?\n/).filter(Boolean)
  const result = JSON.parse(lines[lines.length - 1])
  assert.equal(result.closed, true)
  assert.equal(result.projectOpen, false)
  assert.deepEqual(result.residual, [])
  console.log(`[03] child process started runtime, created project + draft, closed and exited naturally in ${elapsedMs}ms (residual handles: 0)`)
})

test('reopen on the same dataDir (new runtime, sendToRenderer-only transport) keeps global generation & config', async () => {
  const events = []
  const results = []
  const runtime2 = createHostRuntime({
    dataDir,
    transport: {
      sendToRenderer: (channel, payload) => { events.push({ channel, payload }) },
      sendResult: (result) => { results.push(result) },
    },
    consoleWarnings: false,
  })
  try {
    const client2 = createRendererClient(runtime2)
    const info = await runtime2.start()
    assert.equal(info.globalGeneration, globalGeneration)
    assert.equal(info.blockedCode, null)
    assert.equal(info.channels.total, 328)
    assert.equal(info.channels.upstream, 305)
    assert.equal(info.channels.test, 23)

    // sendToRenderer-only mode: bridge:ready arrives as ipc:event payload via sendToRenderer.
    assert.equal(events.length, 1)
    assert.equal(events[0].channel, 'bridge:ready')
    assert.equal(events[0].payload.reason, 'boot')

    const cfg = await client2.invoke('config:get')
    assert.equal(cfg.theme, 'light')
    assert.equal(cfg.persistedBy, 'runtime-A')

    const state = await client2.invoke('startup:get-state')
    assert.equal(state.state, 'ready')
    assert.equal(state.globalGeneration, globalGeneration)

    // Results are returned from handleMessage; with sendResult present the runtime also forwards each envelope there.
    const resultCountBefore = results.length
    const envelope = await client2.invokeEnvelope('host:ping')
    assert.equal(envelope.error, undefined)
    assert.equal(envelope.value.ok, true)
    assert.equal(results.length, resultCountBefore + 1)
    assert.deepEqual(results[results.length - 1], envelope)

    const before = events.length
    runtime2.requestQuit()
    const closeRequested = events.slice(before).find((event) => event.channel === 'window:close-requested')
    assert.ok(closeRequested)
    const requestId = closeRequested.payload.requestId
    assert.deepEqual(await client2.invoke('window:resolve-close', requestId, 'proceed'), { success: true })
    assert.deepEqual(runtime2.getDiagnostics().quitCalls, [{ kind: 'quit', code: 0 }])
  } finally {
    await runtime2.close()
  }
})
