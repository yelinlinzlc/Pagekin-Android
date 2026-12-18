// 外部链接桥 local tests: host shell.openExternal ↔ host:open-external-request ↔ open-external:response.
// 默认（本地测试/未启用 externalLinks）保持仅记录 URL 并返回 true；设备入口开启后等待原生 PagekinPlatform.openExternalUrl 结果。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'

const sharedDataDir = makeTempDataDir('pagekin-host-t13-')
const runtimes = []
function makeRuntime(options) {
  const rt = createHostRuntime({ consoleWarnings: false, ...options })
  runtimes.push(rt)
  return rt
}
async function closeAll() {
  for (const rt of runtimes.splice(0).reverse()) {
    try { if (!rt.closed) await rt.close() } catch { /* ignore */ }
  }
}
after(async () => {
  await closeAll()
  rmDir(sharedDataDir)
})
const tick = () => new Promise((resolve) => setTimeout(resolve, 15))

async function waitForRequest(events) {
  for (let i = 0; i < 80; i++) {
    const req = events.filter((e) => e.channel === 'host:open-external-request').pop()
    if (req) return req
    await tick()
  }
  return null
}

test('openExternal 默认未启用桥：记录 URL 并同步返回 true，不下发 host:open-external-request', async () => {
  await closeAll()
  const events = []
  const runtime = makeRuntime({ dataDir: sharedDataDir, transport: (channel, payload) => events.push({ channel, payload }) })
  const client = createRendererClient(runtime)
  await runtime.start()
  assert.deepEqual(await client.invoke('official-homepage:open'), { success: true })
  const diag = runtime.getDiagnostics()
  assert.equal(diag.openExternalCalls.at(-1).url, 'https://github.com/yelinlinzlc/Pagekin-Android')
  assert.equal(diag.openExternalBridge.enabled, false)
  assert.equal(diag.openExternalBridge.requests, 0)
  assert.equal(events.filter((e) => e.channel === 'host:open-external-request').length, 0)
  await runtime.close()
})

test('openExternal 启用原生桥：等待 open-external:response，成功后 IPC success 并记诊断；迟到响应计 late', async () => {
  await closeAll()
  const events = []
  const runtime = makeRuntime({
    dataDir: sharedDataDir,
    externalLinks: { enabled: true },
    transport: (channel, payload) => events.push({ channel, payload }),
  })
  const client = createRendererClient(runtime)
  await runtime.start()
  const pending = client.invoke('official-homepage:open')
  const req = await waitForRequest(events)
  assert.ok(req, 'host:open-external-request should be emitted')
  assert.equal(req.payload.url, 'https://github.com/yelinlinzlc/Pagekin-Android')
  assert.match(req.payload.requestId, /^ext-/)
  const diagPending = runtime.getDiagnostics()
  assert.equal(diagPending.openExternalBridge.enabled, true)
  assert.equal(diagPending.openExternalBridge.requests, 1)
  assert.equal(diagPending.openExternalBridge.ok, 0)

  assert.deepEqual(
    await runtime.handleMessage('open-external:response', { requestId: req.payload.requestId, ok: true, result: { opened: true, url: req.payload.url } }),
    { ok: true, matched: true },
  )
  assert.deepEqual(await pending, { success: true })
  const diag = runtime.getDiagnostics()
  assert.equal(diag.openExternalBridge.ok, 1)
  assert.equal(diag.openExternalBridge.errors, 0)
  assert.equal(diag.openExternalBridge.lastUrl, 'https://github.com/yelinlinzlc/Pagekin-Android')
  assert.deepEqual(
    await runtime.handleMessage('open-external:response', { requestId: req.payload.requestId, ok: true }),
    { ok: false, matched: false },
  )
  assert.equal(runtime.getDiagnostics().openExternalBridge.lateResponses, 1)
  await runtime.close()
})

test('openExternal 原生桥失败：上游控制器返回 success:false（不误报成功），诊断记录错误码', async () => {
  await closeAll()
  const events = []
  const runtime = makeRuntime({
    dataDir: sharedDataDir,
    externalLinks: { enabled: true },
    transport: (channel, payload) => events.push({ channel, payload }),
  })
  const client = createRendererClient(runtime)
  await runtime.start()

  const pending = client.invoke('official-homepage:open')
  let req = await waitForRequest(events)
  assert.ok(req)
  await runtime.handleMessage('open-external:response', {
    requestId: req.payload.requestId,
    ok: false,
    error: { code: 'OPEN_EXTERNAL_URL_NO_BROWSER', message: '没有可用浏览器' },
  })
  assert.deepEqual(await pending, { success: false, failure: { code: 'OFFICIAL_HOMEPAGE_OPEN_FAILED' } })
  let diag = runtime.getDiagnostics()
  assert.equal(diag.openExternalBridge.requests, 1)
  assert.equal(diag.openExternalBridge.ok, 0)
  assert.equal(diag.openExternalBridge.errors, 1)
  assert.ok(diag.openExternalBridge.lastError.includes('OPEN_EXTERNAL_URL_NO_BROWSER'))

  // model-provider-resource / user-survey 走同一桥：成功响应后 success:true，请求 URL 正确
  const providerPending = client.invoke('model-provider-resource:open', 'deepseek-keys')
  req = await waitForRequest(events)
  assert.equal(req.payload.url, 'https://platform.deepseek.com/api_keys')
  await runtime.handleMessage('open-external:response', { requestId: req.payload.requestId, ok: true, result: { opened: true } })
  assert.deepEqual(await providerPending, { success: true })

  const surveyPending = client.invoke('user-survey:open')
  req = await waitForRequest(events)
  assert.equal(req.payload.url, 'https://wj.qq.com/s2/29043482/56dj')
  await runtime.handleMessage('open-external:response', { requestId: req.payload.requestId, ok: true, result: { opened: true } })
  assert.deepEqual(await surveyPending, { success: true })

  diag = runtime.getDiagnostics()
  assert.equal(diag.openExternalBridge.requests, 3)
  assert.equal(diag.openExternalBridge.ok, 2)
  assert.equal(diag.openExternalBridge.errors, 1)
  await runtime.close()
})
