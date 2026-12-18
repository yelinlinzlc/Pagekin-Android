// P2-13 local tests: F-02 stage notification bridge + G-12 host production storage/app-info channels.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'
import { CURRENT_DESKTOP_SCHEMA_VERSION, HOST_BRIDGE_PROTOCOL } from '../dist/pagekin-host.mjs'

const tempDirs = []
const runtimes = []
// Upstream app-data-locator keeps the global data root process-wide (GLOBAL_DATA_ALREADY_ACTIVE when switching),
// so every runtime in this file shares one dataDir (same pattern as test/10).
const sharedDataDir = makeTempDataDir('pagekin-host-t11-')
tempDirs.push(sharedDataDir)
function newDataDir(prefix) {
  const dir = makeTempDataDir(prefix)
  tempDirs.push(dir)
  return dir
}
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
  for (const dir of tempDirs.splice(0)) rmDir(dir)
})

function writeFile(root, rel, bytes) {
  const abs = path.join(root, ...rel.split('/'))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, Buffer.alloc(bytes, 7))
  return abs
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 15))

// ---------------------------------------------------------------------------
// G-12 storage:get-usage
// ---------------------------------------------------------------------------
test('G-12 storage:get-usage: 5 exclusive categories sum to totalBytes, missing dirs are 0, scoped projectPath works', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const cacheDir = newDataDir('pagekin-host-t11-cache-')
  const runtime = makeRuntime({ dataDir, cacheDir, testChannels: true })
  const client = createRendererClient(runtime)
  await runtime.start()
  // Seed after start (pre-seeding the global data tree before migration would block global data).
  const baseline = await client.invoke('storage:get-usage')
  assert.equal(baseline.success, true)
  // projectData: project db/wal + files + global generations/logs
  writeFile(dataDir, 'projects/demo/.ai-novel/project.db', 100)
  writeFile(dataDir, 'projects/demo/.ai-novel/project.db-wal', 20)
  writeFile(dataDir, 'projects/demo/.ai-novel/prompts/a.txt', 10)
  writeFile(dataDir, 'projects/demo/chapter1.txt', 5)
  writeFile(dataDir, 'ai-novel-writer-data/generations/g/logs/l.log', 9)
  // attachments: character avatar + attachments dir
  writeFile(dataDir, 'projects/demo/.ai-novel/avatars/c1/hash.png', 40)
  writeFile(dataDir, 'projects/demo/attachments/cover.bin', 6)
  // searchIndex: knowledge.db + -wal + -shm
  writeFile(dataDir, 'projects/demo/.ai-novel/knowledge.db', 30)
  writeFile(dataDir, 'projects/demo/.ai-novel/knowledge.db-wal', 7)
  writeFile(dataDir, 'projects/demo/.ai-novel/knowledge.db-shm', 3)
  // fontsRuntime: runtime resources + fonts
  writeFile(dataDir, 'capawesome_nodejs/x.js', 60)
  writeFile(dataDir, 'fonts/f.ttf', 15)
  // cacheTemp: tmp / saf-inbox / saf-saves / cache + external <cacheDir>/updates
  writeFile(dataDir, 'tmp/a.tmp', 12)
  writeFile(dataDir, 'saf-inbox/s1/f.txt', 13)
  writeFile(dataDir, 'saf-saves/d1/o.ainovel', 14)
  writeFile(dataDir, 'cache/updates/u.apk', 16)
  writeFile(cacheDir, 'updates/u2.apk', 17)
  writeFile(cacheDir, 'other-not-counted.bin', 999)

  const usage = await client.invoke('storage:get-usage')
  assert.equal(usage.success, true, JSON.stringify(usage))
  assert.equal(usage.dataDir, dataDir)
  assert.equal(usage.appCacheDir, cacheDir)
  assert.equal(typeof usage.computedAt, 'string')
  assert.equal(usage.scoped, false)
  const seeded = {
    projectData: 100 + 20 + 10 + 5 + 9,
    attachments: 40 + 6,
    searchIndex: 30 + 7 + 3,
    fontsRuntime: 60 + 15,
    cacheTemp: 12 + 13 + 14 + 16 + 17,
  }
  const expected = {}
  for (const key of Object.keys(seeded)) expected[key] = baseline.categories[key] + seeded[key]
  assert.deepEqual(usage.categories, expected)
  const sum = Object.values(usage.categories).reduce((a, b) => a + b, 0)
  assert.equal(sum, usage.totalBytes)
  assert.equal(usage.totalBytes, baseline.totalBytes + Object.values(seeded).reduce((a, b) => a + b, 0))
  assert.equal(usage.notes.fontsRuntime.length > 0, true)

  // Scoped projectPath: only files under that project, still exclusive buckets.
  const scoped = await client.invoke('storage:get-usage', { projectPath: path.join(dataDir, 'projects', 'demo') })
  assert.equal(scoped.success, true, JSON.stringify(scoped))
  assert.equal(scoped.scoped, true)
  assert.deepEqual(scoped.categories, {
    projectData: 100 + 20 + 10 + 5,
    attachments: 40 + 6,
    searchIndex: 40,
    fontsRuntime: 0,
    cacheTemp: 0,
  })
  assert.equal(scoped.totalBytes, 135 + 46 + 40)

  // Missing projectPath inside dataDir → zeros (not an error); outside dataDir → explicit failure envelope.
  const missing = await client.invoke('storage:get-usage', { projectPath: path.join(dataDir, 'projects', 'nope') })
  assert.equal(missing.success, true)
  assert.equal(missing.exists, false)
  assert.equal(missing.totalBytes, 0)
  assert.deepEqual(missing.categories, { projectData: 0, attachments: 0, searchIndex: 0, fontsRuntime: 0, cacheTemp: 0 })
  const denied = await client.invoke('storage:get-usage', { projectPath: newDataDir('pagekin-host-t11-outside-') })
  assert.equal(denied.success, false)
  assert.equal(denied.failure.code, 'STORAGE_PATH_DENIED')
  assert.equal(denied.totalBytes, undefined)

  // Missing category dirs → 0 (a scoped dir containing only one project file reports 0 for every other bucket).
  const onlyOne = path.join(dataDir, 'projects', 'only-one')
  writeFile(onlyOne, 'note.txt', 42)
  const single = await runtime.invoke('storage:get-usage', { projectPath: onlyOne })
  assert.equal(single.success, true)
  assert.equal(single.totalBytes, 42)
  assert.deepEqual(single.categories, { projectData: 42, attachments: 0, searchIndex: 0, fontsRuntime: 0, cacheTemp: 0 })
  await runtime.close()
  // Cleanup seeded fixture files so later tests start from a clean cache/data layout.
  for (const rel of ['projects/demo', 'projects/only-one', 'capawesome_nodejs', 'fonts', 'tmp/a.tmp', 'saf-inbox/s1', 'saf-saves/d1', 'cache/updates', 'ai-novel-writer-data/generations/g']) {
    fs.rmSync(path.join(dataDir, ...rel.split('/')), { recursive: true, force: true })
  }
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// G-12 storage:clear-cache
// ---------------------------------------------------------------------------
test('G-12 storage:clear-cache: clears only regenerable caches, protects works/knowledge/unsaved-edits/credentials/logs/saf-trees', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const cacheDir = newDataDir('pagekin-host-t11-clear-cache-')
  const runtime = makeRuntime({ dataDir, cacheDir, testChannels: true })
  await runtime.start()
  // Seed data after startup (pre-seeding the global data tree before migration would block global data).
  const baseline = await runtime.invoke('storage:get-usage')
  assert.equal(baseline.success, true)
  const protectedFiles = {
    projectDb: writeFile(dataDir, 'projects/p1/.ai-novel/project.db', 64),
    knowledge: writeFile(dataDir, 'projects/p1/.ai-novel/knowledge.db', 48),
    knowledgeWal: writeFile(dataDir, 'projects/p1/.ai-novel/knowledge.db-wal', 8),
    avatar: writeFile(dataDir, 'projects/p1/.ai-novel/avatars/c1/a.png', 24),
    unsaved: writeFile(dataDir, 'ai-novel-writer-data/unsaved-edits/p1.json', 11),
    generation: writeFile(dataDir, 'ai-novel-writer-data/generations/g1/config.json', 19),
    logs: writeFile(dataDir, 'ai-novel-writer-data/generations/g1/logs/run.log', 22),
    credential: writeFile(dataDir, 'ai-novel-writer-data/cloud-backup-credentials.json', 33),
    safTreeProject: writeFile(dataDir, 'saf-trees/abc/Download/Book/.ai-novel/project.db', 77),
    bootKeyDir: writeFile(dataDir, '.pk-boot/readme.txt', 5),
  }
  writeFile(dataDir, 'tmp/scratch.bin', 10)
  writeFile(dataDir, 'tmp/nested/deep.bin', 20)
  writeFile(dataDir, 'saf-inbox/s1/a.txt', 30)
  writeFile(dataDir, 'saf-saves/d1/out.ainovel', 40)
  writeFile(dataDir, 'cache/updates/pagekin.apk', 50)
  writeFile(cacheDir, 'updates/old.apk', 60)
  const cacheKeep = writeFile(cacheDir, 'webview/keep.bin', 70)
  const before = await runtime.invoke('storage:get-usage')
  assert.equal(before.success, true)
  const seededCache = 10 + 20 + 30 + 40 + 50 + 60
  assert.equal(before.categories.cacheTemp, baseline.categories.cacheTemp + seededCache)
  const cleared = await runtime.invoke('storage:clear-cache')
  assert.equal(cleared.success, true, JSON.stringify(cleared))
  assert.equal(cleared.freedBytes, baseline.categories.cacheTemp + seededCache)
  const clearedPaths = cleared.cleared.map((c) => c.path).sort()
  assert.deepEqual(clearedPaths, ['app-cache/updates', 'cache', 'saf-inbox', 'saf-saves', 'tmp'])
  for (const rel of ['tmp/scratch.bin', 'tmp/nested/deep.bin', 'saf-inbox/s1/a.txt', 'saf-saves/d1/out.ainovel', 'cache/updates/pagekin.apk']) {
    assert.equal(fs.existsSync(path.join(dataDir, ...rel.split('/'))), false, `${rel} should be cleared`)
  }
  assert.equal(fs.existsSync(path.join(cacheDir, 'updates', 'old.apk')), false)
  // Root cache directories stay (tmp must remain writable for TMPDIR).
  for (const dir of ['tmp', 'saf-inbox', 'saf-saves', 'cache']) {
    assert.equal(fs.existsSync(path.join(dataDir, dir)), true, `${dir} root directory should remain`)
  }
  for (const [name, abs] of Object.entries(protectedFiles)) {
    assert.equal(fs.existsSync(abs), true, `protected file ${name} must remain`)
  }
  assert.equal(fs.existsSync(cacheKeep), true, 'cacheDir outside updates/ must not be touched')
  const afterUsage = await runtime.invoke('storage:get-usage')
  assert.equal(afterUsage.success, true)
  assert.equal(afterUsage.categories.cacheTemp, 0, 'all cacheTemp buckets cleared')
  const protectedSum = Object.values(protectedFiles).length * 0 + [64, 48, 8, 24, 11, 19, 22, 33, 77, 5].reduce((a, b) => a + b, 0)
  assert.equal(afterUsage.totalBytes, baseline.totalBytes + protectedSum)

  // Second run: roots are empty → success with 0 freed and skipped entries with reasons.
  const again = await runtime.invoke('storage:clear-cache')
  assert.equal(again.success, true)
  assert.equal(again.freedBytes, 0)
  assert.equal(again.cleared.length, 0)
  assert.ok(again.skipped.some((s) => s.path === 'tmp' && s.reason === 'EMPTY'))
  assert.ok(again.skipped.some((s) => s.path === 'app-cache/updates' && s.reason === 'EMPTY'))
  await runtime.close()
  // Cleanup seeded protected fixtures (keep runtime global data intact) for later tests.
  for (const rel of ['projects/p1', 'saf-trees/abc', '.pk-boot', 'ai-novel-writer-data/unsaved-edits', 'ai-novel-writer-data/generations/g1', 'ai-novel-writer-data/cloud-backup-credentials.json']) {
    fs.rmSync(path.join(dataDir, ...rel.split('/')), { recursive: true, force: true })
  }
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

test('G-12 storage:clear-cache: active SAF/temp task rejects with TASK_USING_TEMP_FILES and leaves cache intact', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const events = []
  const runtime = makeRuntime({
    dataDir,
    testChannels: true,
    saf: { enabled: true },
    transport: (channel, payload) => events.push({ channel, payload }),
  })
  await runtime.start()
  const tmpFile = writeFile(dataDir, 'tmp/in-use.bin', 25)
  const pending = runtime.safRequest('getSafState', {}, { timeoutMs: 5000 })
  const request = events.filter((e) => e.channel === 'host:saf-request').pop()
  assert.ok(request && request.payload.requestId, 'saf request event should be emitted')
  const rejected = await runtime.invoke('storage:clear-cache')
  assert.equal(rejected.success, false)
  assert.equal(rejected.failure.code, 'TASK_USING_TEMP_FILES')
  assert.equal(rejected.freedBytes, 0)
  assert.equal(rejected.cleared.length, 0)
  assert.ok(rejected.activeOperations.includes('saf:getSafState'))
  assert.equal(fs.existsSync(tmpFile), true, 'cache files untouched while task active')
  // Resolve the SAF request → clear-cache works again.
  assert.deepEqual(runtime.handleSafResponse({ requestId: request.payload.requestId, ok: true, result: { ok: true } }), { ok: true, matched: true })
  await pending
  const cleared = await runtime.invoke('storage:clear-cache')
  assert.equal(cleared.success, true)
  assert.equal(cleared.freedBytes >= 25, true)
  assert.ok(cleared.cleared.some((c) => c.path === 'tmp' && c.bytes >= 25))
  assert.equal(fs.existsSync(tmpFile), false)
  const after = await runtime.invoke('storage:get-usage')
  assert.equal(after.categories.cacheTemp, 0)
  await runtime.close()
})

// ---------------------------------------------------------------------------
// G-12 storage:get-data-version + app:get-info
// ---------------------------------------------------------------------------
test('G-12 storage:get-data-version: supported schema before project open, project user_version when open', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const runtime = makeRuntime({ dataDir, testChannels: true })
  const client = createRendererClient(runtime)
  await runtime.start()
  const before = await client.invoke('storage:get-data-version')
  assert.equal(before.success, true)
  assert.equal(before.supportedSchema, CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(before.schemaVersion, CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(before.source, 'supported')
  assert.equal(before.openProject, false)
  assert.equal(before.projectSchemaVersion, null)

  const created = await client.invoke('host:create-project', { name: '版本检查', genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' })
  assert.equal(created.success, true)
  const after = await client.invoke('storage:get-data-version')
  assert.equal(after.success, true)
  assert.equal(after.supportedSchema, CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(after.schemaVersion, CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(after.source, 'project')
  assert.equal(after.openProject, true)
  assert.equal(after.projectPath, created.projectPath)
  assert.equal(after.projectSchemaVersion, CURRENT_DESKTOP_SCHEMA_VERSION)
  await runtime.close()
})

test('P2-13 app:get-info: values come from boot config / appInfo (and env fallback)', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const runtime = makeRuntime({
    dataDir,
    testChannels: true,
    appInfo: { versionName: '9.8.7', versionCode: 42, channel: 'play' },
  })
  const client = createRendererClient(runtime)
  await runtime.start()
  const info = await client.invoke('app:get-info')
  assert.deepEqual(info, {
    success: true,
    versionName: '9.8.7',
    versionCode: 42,
    channel: 'play',
    protocol: HOST_BRIDGE_PROTOCOL,
    schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
    node: process.version,
    platform: process.platform,
  })
  await runtime.close()

  // env fallback (bridge-shim passes PAGEKIN_APP_* to the Node entry on device)
  const saved = { name: process.env.PAGEKIN_APP_VERSION_NAME, code: process.env.PAGEKIN_APP_VERSION_CODE, channel: process.env.PAGEKIN_APP_CHANNEL }
  try {
    process.env.PAGEKIN_APP_VERSION_NAME = '1.0'
    process.env.PAGEKIN_APP_VERSION_CODE = '1'
    process.env.PAGEKIN_APP_CHANNEL = 'github'
    const rt2 = makeRuntime({ dataDir, testChannels: true })
    await rt2.start()
    const info2 = await rt2.invoke('app:get-info')
    assert.equal(info2.versionName, '1.0')
    assert.equal(info2.versionCode, 1)
    assert.equal(info2.channel, 'github')
    await rt2.close()
  } finally {
    for (const [key, value] of [['PAGEKIN_APP_VERSION_NAME', saved.name], ['PAGEKIN_APP_VERSION_CODE', saved.code], ['PAGEKIN_APP_CHANNEL', saved.channel]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  // defaults when neither option nor env exists
  const rt3 = makeRuntime({ dataDir, testChannels: true })
  await rt3.start()
  const info3 = await rt3.invoke('app:get-info')
  assert.equal(info3.versionName, '1.5.6')
  assert.equal(info3.versionCode, 0)
  assert.equal(info3.channel, 'unknown')
  await rt3.close()
})

// ---------------------------------------------------------------------------
// Channel catalog
// ---------------------------------------------------------------------------
test('P2-13 channels: 328 = 305 production/upstream + 23 host test; 4 storage/app channels are production (no testChannels needed)', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const runtime = makeRuntime({ dataDir, testChannels: false, allowTestKeystore: false })
  await runtime.start()
  const info = runtime.getInfo()
  assert.equal(info.channels.total, 305)
  assert.equal(info.channels.upstream, 305)
  assert.equal(info.channels.test, 0)
  for (const ch of ['storage:get-usage', 'storage:clear-cache', 'storage:get-data-version', 'app:get-info']) {
    assert.ok(info.channels.upstreamChannels.includes(ch), `missing production channel ${ch}`)
  }
  assert.equal(info.channels.upstreamChannels.includes('host:notify-probe'), false)
  // Production channel works without host:* test channels.
  const usage = await runtime.invoke('storage:get-usage')
  assert.equal(usage.success, true)
  const appInfo = await runtime.invoke('app:get-info')
  assert.equal(appInfo.success, true)
  await runtime.close()

  const runtime2 = makeRuntime({ dataDir, testChannels: true })
  await runtime2.start()
  const info2 = runtime2.getInfo()
  assert.equal(info2.channels.total, 328)
  assert.equal(info2.channels.upstream, 305)
  assert.equal(info2.channels.test, 23)
  assert.ok(info2.channels.testChannels.includes('host:notify-probe'))
  await runtime2.close()
})

// ---------------------------------------------------------------------------
// F-02 host notification hook + native bridge (synthetic responses)
// ---------------------------------------------------------------------------
test('F-02 notify hook: window:notify-stage → memory record + host:notify-request (channel/route/severity inferred) + response diagnostics', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const events = []
  const runtime = makeRuntime({
    dataDir,
    testChannels: true,
    notify: { enabled: true },
    transport: (channel, payload) => events.push({ channel, payload }),
  })
  const client = createRendererClient(runtime)
  await runtime.start()

  const shown = await client.invoke('window:notify-stage', { title: '第 3 章审稿完成', body: '回到书童查看结果。' })
  assert.deepEqual(shown, { shown: true })
  let req = events.filter((e) => e.channel === 'host:notify-request').pop()
  assert.ok(req, 'host:notify-request should be emitted')
  assert.equal(req.payload.action, 'show')
  assert.equal(req.payload.params.channel, 'generation_done')
  assert.equal(req.payload.params.title, '第 3 章审稿完成')
  assert.equal(req.payload.params.text, '回到书童查看结果。')
  assert.equal(req.payload.params.id, 'stage-1')
  assert.deepEqual(req.payload.params.route, { kind: 'chapter', chapterNumber: 3, view: 'review' })
  assert.equal(req.payload.params.routeInferred, true)
  assert.equal(req.payload.params.chapterNumber, 3)
  // Memory record exists before the native response arrives.
  let diag = runtime.getDiagnostics()
  assert.equal(diag.notifications.length, 1)
  assert.equal(diag.notifications[0].channel, 'generation_done')
  assert.equal(diag.notifications[0].route.chapterNumber, 3)
  // Native response → diagnostics updated.
  assert.deepEqual(await runtime.handleMessage('notify:response', { requestId: req.payload.requestId, ok: true, result: { shown: true, delivered: true, notificationId: 4301, channelId: 'generation_done', notificationKey: 'stage-1' } }), { ok: true, matched: true })
  await tick()
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifications[0].delivered, true)
  assert.equal(diag.notifications[0].native.notificationId, 4301)
  assert.equal(diag.notifyBridge.delivered, 1)
  assert.equal(diag.notifyBridge.ok, 1)
  assert.equal(diag.notifyBridge.lastResult.action, 'show')
  // duplicate/late response is counted as late, not applied.
  assert.deepEqual(await runtime.handleMessage('notify:response', { requestId: req.payload.requestId, ok: true, result: { shown: true } }), { ok: false, matched: false })
  assert.equal(runtime.getDiagnostics().notifyBridge.lateResponses, 1)

  // Failed run → generation_failed channel + run route; denied result recorded as structured fallback reason.
  await client.invoke('window:notify-stage', { title: '第 5 章修稿没完成', body: '回到书童查看原因。' })
  req = events.filter((e) => e.channel === 'host:notify-request').pop()
  assert.equal(req.payload.params.channel, 'generation_failed')
  assert.deepEqual(req.payload.params.route, { kind: 'run', facet: 'output' })
  await runtime.handleMessage('notify:response', { requestId: req.payload.requestId, ok: true, result: { shown: false, delivered: false, reason: 'NOTIFICATION_PERMISSION_DENIED', permissionGranted: false, fallback: 'memory_only' } })
  await tick()
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifications[1].delivered, false)
  assert.equal(diag.notifyBridge.denied, 1)
  assert.equal(diag.notifyBridge.fallback, 1)
  assert.equal(diag.notifyBridge.lastDeniedReason, 'NOTIFICATION_PERMISSION_DENIED')
  assert.equal(diag.notifications[1].native.reason, 'NOTIFICATION_PERMISSION_DENIED')

  // Batch / finalize-gap / English titles → route inference variants.
  const cases = [
    { notice: { title: '第 5 至 7 章批量创作完成', body: '回到书童查看结果。' }, channel: 'generation_done', route: { kind: 'run', facet: 'tasks' } },
    { notice: { title: '批量创作停在第 6 章', body: '已完成 1 章，回到书童查看原因。' }, channel: 'generation_failed', route: { kind: 'run', facet: 'tasks' } },
    { notice: { title: '第 4 章已定稿，有 2 步没完成', body: '回到书童查看并重试。' }, channel: 'generation_failed', route: { kind: 'chapter', chapterNumber: 4, postProcess: true, view: 'finalize-gap' } },
    { notice: { title: 'Chapter 2 draft finished', body: 'Return to Pagekin to see the result.' }, channel: 'generation_done', route: { kind: 'chapter', chapterNumber: 2, view: 'draft' } },
    { notice: { title: 'Chapter 2 review didn\'t finish', body: 'Return to Pagekin to see why.' }, channel: 'generation_failed', route: { kind: 'run', facet: 'output' } },
    { notice: { title: 'Batch writing finished for chapters 5–7', body: 'Return to Pagekin to see the result.' }, channel: 'generation_done', route: { kind: 'run', facet: 'tasks' } },
  ]
  for (const item of cases) {
    await client.invoke('window:notify-stage', item.notice)
    req = events.filter((e) => e.channel === 'host:notify-request').pop()
    assert.equal(req.payload.params.channel, item.channel, `channel for ${item.notice.title}`)
    assert.deepEqual(req.payload.params.route, item.route, `route for ${item.notice.title}`)
    await runtime.handleMessage('notify:response', { requestId: req.payload.requestId, ok: true, result: { shown: true, delivered: true, notificationId: 4302 } })
    await tick()
  }

  // D3 structured StageNotice fields pass through without inference; invalid explicit route falls back to inference.
  const explicit = {
    title: '第 7 章定稿完成',
    body: '回到书童查看结果。',
    route: { kind: 'chapter', chapterNumber: 7, postProcess: true },
    runId: 'run-77',
    channel: 'generation_failed',
    actions: [{ id: 'stop', label: '停止' }, { id: 'bogus' }],
  }
  await client.invoke('window:notify-stage', explicit)
  req = events.filter((e) => e.channel === 'host:notify-request').pop()
  assert.equal(req.payload.params.channel, 'generation_failed')
  assert.deepEqual(req.payload.params.route, { kind: 'chapter', chapterNumber: 7, postProcess: true })
  assert.equal(req.payload.params.routeInferred, false)
  assert.equal(req.payload.params.runId, 'run-77')
  assert.equal(req.payload.params.chapterNumber, 7)
  assert.deepEqual(req.payload.params.actions, [{ id: 'stop', label: '停止' }])
  const lastReq = req
  await runtime.handleMessage('notify:response', { requestId: lastReq.payload.requestId, ok: false, error: { code: 'NOTIFY_NATIVE_ERROR', message: 'boom' } })
  await tick()
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifyBridge.errors >= 1, true)
  assert.equal(diag.notifications[diag.notifications.length - 1].delivered, false)
  assert.equal(diag.notifyBridge.lastError.includes('NOTIFY_NATIVE_ERROR'), true)

  // host:notify-probe: synthetic show + timeout fallback.
  const probePromise = client.invoke('host:notify-probe', { action: 'show', params: { title: '探针', text: '正文', actions: [{ id: 'stop' }] } })
  let probeReq = null
  for (let i = 0; i < 40 && !probeReq; i++) {
    probeReq = events.filter((e) => e.channel === 'host:notify-request').pop()
    if (!probeReq) await tick()
  }
  assert.ok(probeReq && probeReq.payload.params.title === '探针')
  await runtime.handleMessage('notify:response', { requestId: probeReq.payload.requestId, ok: true, result: { shown: true, notificationId: 4999, channelId: 'generation_done' } })
  const probeResult = await probePromise
  assert.equal(probeResult.ok, true)
  assert.equal(probeResult.result.notificationId, 4999)
  const timeoutResult = await client.invoke('host:notify-probe', { action: 'show', params: { title: '超时' }, timeoutMs: 80 })
  assert.equal(timeoutResult.ok, false)
  assert.equal(timeoutResult.error.code, 'NOTIFY_BRIDGE_TIMEOUT')
  assert.equal(runtime.getDiagnostics().notifyBridge.timeouts >= 1, true)

  // Native click/stop actions forwarded by bridge-shim (`notify:action`) are recorded in diagnostics.
  const recorded = await runtime.handleMessage('notify:action', { action: 'stop', runId: 'run-77', notificationKey: 'stage-run-77', notificationId: 4321, chapterNumber: 7, route: { kind: 'chapter', chapterNumber: 7 }, deliveryId: 'dlv-1', source: 'action_receiver', at: 1700000000000 })
  assert.deepEqual(recorded, { ok: true, recorded: true })
  diag = runtime.getDiagnostics()
  assert.equal(diag.notifyActions.length, 1)
  assert.equal(diag.notifyActions[0].action, 'stop')
  assert.equal(diag.notifyActions[0].runId, 'run-77')
  assert.equal(diag.notifyActions[0].chapterNumber, 7)
  assert.deepEqual(diag.notifyActions[0].route, { kind: 'chapter', chapterNumber: 7 })
  await runtime.close()
})

test('F-02 notify disabled (local default): memory-only record with skipped reason, no native bridge event', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const events = []
  const runtime = makeRuntime({ dataDir, testChannels: true, transport: (channel, payload) => events.push({ channel, payload }) })
  const client = createRendererClient(runtime)
  await runtime.start()
  assert.deepEqual(await client.invoke('window:notify-stage', { title: '第 1 章写作完成', body: '回到书童查看结果。' }), { shown: true })
  const diag = runtime.getDiagnostics()
  assert.equal(diag.notifications.length, 1)
  assert.equal(diag.notifyBridge.enabled, false)
  assert.equal(diag.notifications[0].native.skipped, true)
  assert.equal(diag.notifications[0].native.reason, 'NOTIFY_BRIDGE_DISABLED')
  assert.equal(events.filter((e) => e.channel === 'host:notify-request').length, 0)
  const probe = await client.invoke('host:notify-probe', { action: 'show', params: { title: 'x' } })
  assert.equal(probe.ok, false)
  assert.equal(probe.error.code, 'NOTIFY_BRIDGE_DISABLED')
  await runtime.close()
})
