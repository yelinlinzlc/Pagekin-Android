// P2-12 local tests: ARM64-01 temp env, T1 keystore fail-closed, T3 test channel gating,
// archive channels (5), WebDAV cloud-backup channels (8) and update channels (6).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'
import { TEST_KEYSTORE_BACKEND, ensureWritableTempEnvironment } from '../dist/pagekin-host.mjs'
import { startMockWebDav } from '../../webdav/test/mock-webdav.mjs'

const tempDirs = []
const runtimes = []
const sharedDataDir = makeTempDataDir('pagekin-host-t10-')
tempDirs.push(sharedDataDir)
function newDataDir(prefix) {
  const dir = makeTempDataDir(prefix)
  tempDirs.push(dir)
  return dir
}

after(async () => {
  for (const rt of runtimes.splice(0).reverse()) {
    try { if (!rt.closed) await rt.close() } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) rmDir(dir)
})

function makeRuntime(options) {
  const rt = createHostRuntime({ consoleWarnings: false, ...options })
  runtimes.push(rt)
  return rt
}

async function closeAll() {
  for (const rt of runtimes.splice(0)) {
    try { if (!rt.closed) await rt.close() } catch { /* ignore */ }
  }
}

async function createProjectOn(runtime, client, dataDir, name = 'P2-12 测试作品') {
  const projectsDir = path.join(dataDir, 'projects')
  fs.mkdirSync(projectsDir, { recursive: true })
  runtime.queueDialogResult('pickDirectory', { canceled: false, filePaths: [projectsDir] })
  const grant = await client.invoke('dialog:select-folder', 'project-create')
  assert.ok(grant && typeof grant.grantId === 'string')
  const created = await client.invoke('project:create', {
    name, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
  }, `req-create-${Date.now()}`)
  assert.equal(created.success, true, JSON.stringify(created))
  const opened = await client.invoke('project:open', created.projectPath, `req-open-${Date.now()}`)
  assert.equal(opened.success, true, JSON.stringify(opened))
  const session = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
  // add some content so archive contains real data
  await client.invoke('db:project-core-update', { writingStyle: 'P2-12 冷峻', coreOutline: '存档测试大纲' }, created.projectPath, session)
  await client.invoke('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: '第一章 雪夜存档测试正文。', wordCount: 12 }, created.projectPath, session)
  return { projectPath: opened.project.path, projectId: opened.project.id, session }
}

// ---------------------------------------------------------------------------
// ARM64-01
// ---------------------------------------------------------------------------
test('ARM64-01: ensureWritableTempEnvironment overrides blocked LOCALAPPDATA/TMPDIR/TEMP/TMP and project create succeeds', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const blocker = path.join(dataDir, 'blocker-file')
  fs.writeFileSync(blocker, 'x')
  const saved = {}
  for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) saved[key] = process.env[key]
  try {
    for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) process.env[key] = path.join(blocker, 'not-a-dir', key)
    const result = ensureWritableTempEnvironment(dataDir)
    assert.equal(result.tmpDir, path.join(dataDir, 'tmp'))
    assert.deepEqual([...result.changed].sort(), ['LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'])
    for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) {
      assert.equal(process.env[key], path.join(dataDir, 'tmp'), `${key} should point to <dataDir>/tmp`)
    }
    fs.writeFileSync(path.join(process.env.LOCALAPPDATA, 'probe.txt'), 'ok')
    // Android platform always overrides even writable values.
    const androidEnv = { LOCALAPPDATA: dataDir, TMPDIR: dataDir, TEMP: dataDir, TMP: dataDir }
    ensureWritableTempEnvironment(dataDir, androidEnv, 'android')
    for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) assert.equal(androidEnv[key], path.join(dataDir, 'tmp'))

    // Full host:create-project with a blocked LOCALAPPDATA (simulates Android 15 /tmp EACCES).
    for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) process.env[key] = path.join(blocker, 'blocked', key)
    const runtime = makeRuntime({ dataDir, allowTestKeystore: true, testChannels: true })
    const client = createRendererClient(runtime)
    await runtime.start()
    const created = await client.invoke('host:create-project', { name: 'ARM64 修复验证', genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' })
    assert.equal(created.success, true, JSON.stringify(created))
    assert.ok(fs.existsSync(created.databasePath))
    assert.equal(process.env.LOCALAPPDATA, path.join(dataDir, 'tmp'))
    assert.equal(runtime.getInfo().paths.tmpDir, path.join(dataDir, 'tmp'))
    await runtime.close()
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
})

// ---------------------------------------------------------------------------
// T1 keystore fail-closed + T3 test channels
// ---------------------------------------------------------------------------
test('T1: missing keystore fails closed (safeStorage unavailable, no deterministic test keystore) unless explicit switch', async () => {
  await closeAll()
  const savedAllow = process.env.PAGEKIN_ALLOW_TEST_KEYSTORE
  try {
    delete process.env.PAGEKIN_ALLOW_TEST_KEYSTORE
    const dataDir = sharedDataDir
    const runtime = makeRuntime({ dataDir, testChannels: true })
    const client = createRendererClient(runtime)
    await runtime.start()
    const diag = runtime.getDiagnostics()
    assert.equal(diag.safeStorage.available, false)
    assert.notEqual(diag.safeStorage.backend, TEST_KEYSTORE_BACKEND)
    assert.equal(diag.safeStorage.real, false)
    assert.equal(diag.safeStorage.source, 'unavailable')
    const roundtrip = await client.invokeEnvelope('host:keystore-roundtrip', 'secret')
    assert.equal(roundtrip.value, undefined)
    assert.equal(roundtrip.error.message, 'IPC_HANDLER_FAILED')
    await runtime.close()

    // explicit allowTestKeystore:false wins even when env is set
    process.env.PAGEKIN_ALLOW_TEST_KEYSTORE = '1'
    const runtime2 = makeRuntime({ dataDir: sharedDataDir, allowTestKeystore: false, testChannels: true })
    await runtime2.start()
    assert.equal(runtime2.getDiagnostics().safeStorage.available, false)
    await runtime2.close()

    // explicit PAGEKIN_ALLOW_TEST_KEYSTORE=1 keeps local test/smoke keystore working
    const runtime3 = makeRuntime({ dataDir: sharedDataDir, testChannels: true })
    const client3 = createRendererClient(runtime3)
    await runtime3.start()
    const diag3 = runtime3.getDiagnostics()
    assert.equal(diag3.safeStorage.available, true)
    assert.equal(diag3.safeStorage.backend, TEST_KEYSTORE_BACKEND)
    assert.equal(diag3.safeStorage.real, false)
    assert.equal(diag3.safeStorage.source, 'deterministic_test_fallback')
    const rt3 = await client3.invoke('host:keystore-roundtrip', '书童')
    assert.equal(rt3.roundtripOk, true)
    await runtime3.close()
  } finally {
    if (savedAllow === undefined) delete process.env.PAGEKIN_ALLOW_TEST_KEYSTORE
    else process.env.PAGEKIN_ALLOW_TEST_KEYSTORE = savedAllow
  }
})

test('T3: host:* test channels are not registered by default (production) and only enabled by PAGEKIN_TEST_CHANNELS/testChannels', async () => {
  await closeAll()
  const saved = process.env.PAGEKIN_TEST_CHANNELS
  try {
    delete process.env.PAGEKIN_TEST_CHANNELS
    const runtime = makeRuntime({ dataDir: sharedDataDir, allowTestKeystore: true })
    const client = createRendererClient(runtime)
    const info = await runtime.start()
    assert.equal(info.channels.test, 0)
    assert.equal(info.channels.total, 305)
    assert.equal(info.channels.upstream, 305)
    assert.ok(!info.channels.upstreamChannels.includes('host:saf-probe'))
    const probe = await client.invokeEnvelope('host:saf-probe', { action: 'getSafState' })
    assert.equal(probe.error.code, 'UNKNOWN_CHANNEL')
    assert.equal(runtime.getDiagnostics().channels.test, 0)
    await runtime.close()

    process.env.PAGEKIN_TEST_CHANNELS = '1'
    const runtime2 = makeRuntime({ dataDir: sharedDataDir, allowTestKeystore: true })
    const info2 = await runtime2.start()
    assert.equal(info2.channels.test, 23)
    assert.equal(info2.channels.total, 328)
    assert.ok(info2.channels.testChannels.includes('host:saf-probe'))
    await runtime2.close()
  } finally {
    if (saved === undefined) delete process.env.PAGEKIN_TEST_CHANNELS
    else process.env.PAGEKIN_TEST_CHANNELS = saved
  }
})

// ---------------------------------------------------------------------------
// Archive channels
// ---------------------------------------------------------------------------
test('archive: 5 channels export .ainovel, restore as new copy, register recent, emit progress, map errors', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const events = []
  const runtime = makeRuntime({
    dataDir,
    allowTestKeystore: true,
    testChannels: true,
    transport: { sendToRenderer: (channel, payload) => events.push({ channel, payload }) },
  })
  const client = createRendererClient(runtime)
  const info = await runtime.start()
  for (const ch of ['dialog:select-project-archive-export', 'dialog:select-project-archive', 'dialog:select-project-restore-target', 'project:archive-export', 'project:archive-restore']) {
    assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
  }
  const project = await createProjectOn(runtime, client, dataDir, 'P212存档作品')

  // export
  const archivePath = path.join(dataDir, 'exports', '烟雨楼存档.ainovel')
  fs.mkdirSync(path.dirname(archivePath), { recursive: true })
  runtime.queueDialogResult('saveFile', { canceled: false, filePath: archivePath })
  const exportGrant = await client.invoke('dialog:select-project-archive-export', '烟雨楼')
  assert.ok(exportGrant && exportGrant.grantId && exportGrant.displayName === '烟雨楼存档.ainovel')
  const exported = await client.invoke('project:archive-export', {
    targetArchiveGrantId: exportGrant.grantId, projectSession: project.session, exportId: 'exp-p2-12',
  }, project.session)
  assert.equal(exported.success, true, JSON.stringify(exported))
  assert.equal(exported.receipt.originProjectId, project.projectId)
  assert.ok(fs.existsSync(archivePath) && fs.statSync(archivePath).size > 1000)
  const progressEvents = events.filter((e) => e.channel === 'portable-export:progress' && e.payload && e.payload.exportId === 'exp-p2-12')
  assert.ok(progressEvents.length >= 1, 'portable-export:progress events missing')
  assert.ok(progressEvents.some((e) => ['snapshot', 'check', 'tidy', 'package'].includes(e.payload.phase)))

  // restore as new copy into a chosen parent dir
  const restoreParent = path.join(dataDir, 'restore-target')
  fs.mkdirSync(restoreParent, { recursive: true })
  runtime.queueDialogResult('pickFiles', { canceled: false, filePaths: [archivePath] })
  const archiveGrant = await client.invoke('dialog:select-project-archive')
  assert.ok(archiveGrant && archiveGrant.grantId)
  runtime.queueDialogResult('pickDirectory', { canceled: false, filePaths: [restoreParent] })
  const targetGrant = await client.invoke('dialog:select-project-restore-target', '烟雨楼-恢复副本')
  assert.ok(targetGrant && targetGrant.grantId)
  const restored = await client.invoke('project:archive-restore', {
    archiveGrantId: archiveGrant.grantId, targetGrantId: targetGrant.grantId,
  }, project.session)
  assert.equal(restored.success, true, JSON.stringify(restored))
  assert.equal(restored.recentProjectUpdated, true)
  assert.equal(restored.receipt.originProjectId, project.projectId)
  assert.notEqual(restored.receipt.targetProjectId, project.projectId)
  assert.ok(restored.receipt.targetProjectRoot.startsWith(restoreParent + path.sep))
  assert.ok(fs.existsSync(path.join(restored.receipt.targetProjectRoot, '.ai-novel', 'project.db')))
  const recent = await client.invoke('project:recent-list')
  const recentEntry = recent.find((r) => r.projectId === restored.receipt.targetProjectId)
  assert.ok(recentEntry && recentEntry.path === restored.receipt.targetProjectRoot && recentEntry.name.length > 0, JSON.stringify(recent))

  // restored copy opens with real DB
  const openedCopy = await client.invoke('project:open', restored.receipt.targetProjectRoot, 'open-restored-copy')
  assert.equal(openedCopy.success, true, JSON.stringify(openedCopy))
  assert.equal(openedCopy.project.id, restored.receipt.targetProjectId)

  // invalid archive → failure envelope (no throw)
  const badArchive = path.join(dataDir, 'bad.ainovel')
  fs.writeFileSync(badArchive, 'not a zip archive')
  runtime.queueDialogResult('pickFiles', { canceled: false, filePaths: [badArchive] })
  const badGrant = await client.invoke('dialog:select-project-archive')
  runtime.queueDialogResult('pickDirectory', { canceled: false, filePaths: [restoreParent] })
  const badTarget = await client.invoke('dialog:select-project-restore-target', '坏包恢复')
  const failed = await client.invoke('project:archive-restore', {
    archiveGrantId: badGrant.grantId, targetGrantId: badTarget.grantId,
  }, project.session)
  assert.equal(failed.success, false)
  assert.equal(failed.failure.code, failed.error)
  assert.ok(['PORTABLE_ARCHIVE_INVALID', 'PORTABLE_RESTORE_INVALID'].includes(failed.error), JSON.stringify(failed))

  // cancel dialog paths return null
  runtime.queueDialogResult('saveFile', { canceled: true, filePath: '' })
  assert.equal(await client.invoke('dialog:select-project-archive-export', 'x'), null)
  runtime.queueDialogResult('pickFiles', { canceled: true, filePaths: [] })
  assert.equal(await client.invoke('dialog:select-project-archive'), null)
  await runtime.close()
})

// ---------------------------------------------------------------------------
// WebDAV cloud-backup channels
// ---------------------------------------------------------------------------
test('cloud-backup: 8 channels connect/bind/backup/list/restore-copy/cancel/clear-credential with encrypted credentials', async () => {
  await closeAll()
  const dav = await startMockWebDav()
  const dataDir = sharedDataDir
  const events = []
  const runtime = makeRuntime({
    dataDir,
    allowTestKeystore: true,
    testChannels: true,
    transport: { sendToRenderer: (channel, payload) => events.push({ channel, payload }) },
  })
  try {
    const client = createRendererClient(runtime)
    const info = await runtime.start()
    for (const ch of ['cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup', 'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential']) {
      assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
    }
    const project = await createProjectOn(runtime, client, dataDir, '云端测试作品')

    const view0 = await client.invoke('cloud-backup:view', project.session)
    assert.equal(view0.success, true)
    assert.equal(view0.state, 'unconfigured')
    assert.equal(view0.binding, null)
    assert.equal(view0.account, null)

    const connected = await client.invoke('cloud-backup:connect', { endpoint: dav.baseUrl, username: 'writer', secret: 'loopback-secret' })
    assert.equal(connected.success, true, JSON.stringify(connected))
    assert.equal(connected.state, 'connected')
    assert.equal(connected.account.endpoint, dav.baseUrl)
    assert.equal(connected.account.persistence, 'os-backed')
    assert.equal(connected.warning, undefined)
    const accountId = connected.account.accountId
    const credentialsFile = path.join(info.paths.velaHome, 'cloud-backup-credentials.json')
    assert.ok(fs.existsSync(credentialsFile), 'encrypted credentials file missing')
    const rawCreds = fs.readFileSync(credentialsFile, 'utf8')
    assert.ok(!rawCreds.includes('loopback-secret'), 'plaintext secret leaked to credentials file')
    const doc = JSON.parse(rawCreds)
    assert.equal(Buffer.from(doc.accounts[0].encryptedSecretBase64, 'base64').subarray(0, 6).toString('utf8'), 'pkks1:')

    const confirmed = await client.invoke('cloud-backup:confirm-binding', {
      projectSession: project.session, localEndpointAccountId: accountId, cloudBookId: 'p212-book',
      lastSelectedParentGenerationIds: [], expectedRevision: null,
    })
    assert.equal(confirmed.success, true, JSON.stringify(confirmed))
    assert.equal(confirmed.binding.mode, 'writable')

    const opId = randomUUID()
    const backup = await client.invoke('cloud-backup:backup', {
      operationId: opId, projectSession: project.session, disclosureConfirmed: true,
    })
    assert.equal(backup.success, true, JSON.stringify(backup))
    assert.equal(backup.state, 'backup-complete')
    assert.equal(backup.bindingSaved, true)
    assert.match(backup.generation.generationId, /^[0-9a-f-]{36}$/)
    assert.ok(dav.files.size >= 3, 'mock webdav should store archive/manifest/completion')

    const listed = await client.invoke('cloud-backup:list', { localEndpointAccountId: accountId, cloudBookId: 'p212-book' })
    assert.equal(listed.success, true, JSON.stringify(listed))
    assert.equal(listed.generations.length, 1)
    assert.equal(listed.generations[0].generationId, backup.generation.generationId)

    // restore as copy into a chosen target grant
    const restoreParent = path.join(dataDir, 'cloud-restore')
    fs.mkdirSync(restoreParent, { recursive: true })
    runtime.queueDialogResult('pickDirectory', { canceled: false, filePaths: [restoreParent] })
    const targetGrant = await client.invoke('dialog:select-project-restore-target', '云端测试作品-恢复副本')
    assert.ok(targetGrant && targetGrant.grantId)
    const restoreOp = randomUUID()
    const restored = await client.invoke('cloud-backup:restore-copy', {
      operationId: restoreOp, localEndpointAccountId: accountId, cloudBookId: 'p212-book',
      generationId: backup.generation.generationId, targetGrantId: targetGrant.grantId,
    })
    assert.equal(restored.success, true, JSON.stringify(restored))
    assert.equal(restored.state, 'restore-complete')
    assert.equal(restored.bindingSaved, true)
    assert.equal(restored.recentProjectUpdated, true)
    assert.ok(restored.receipt.targetProjectRoot.startsWith(restoreParent + path.sep))
    assert.ok(fs.existsSync(path.join(restored.receipt.targetProjectRoot, '.ai-novel', 'project.db')))
    const afterRestore = await client.invoke('cloud-backup:view', { projectId: restored.receipt.targetProjectId, leaseId: 'x', projectPath: restored.receipt.targetProjectRoot })
    assert.equal(afterRestore.success, false) // no such active session: shape passes, projectAccess rejects

    // raw target path is never trusted: unknown grant → CLOUD_BACKUP_INPUT_INVALID
    const badRestore = await client.invoke('cloud-backup:restore-copy', {
      operationId: randomUUID(), localEndpointAccountId: accountId, cloudBookId: 'p212-book',
      generationId: backup.generation.generationId, targetGrantId: randomUUID(),
    })
    assert.equal(badRestore.success, false)
    assert.equal(badRestore.errorCode, 'CLOUD_BACKUP_INPUT_INVALID')

    const cancelUnknown = await client.invoke('cloud-backup:cancel', randomUUID())
    assert.deepEqual(cancelUnknown, { success: true, cancelled: false })
    const cancelInvalid = await client.invoke('cloud-backup:cancel', 'not-a-uuid')
    assert.equal(cancelInvalid.success, false)
    assert.equal(cancelInvalid.errorCode, 'CLOUD_BACKUP_INPUT_INVALID')

    const cleared = await client.invoke('cloud-backup:clear-credential', accountId)
    assert.equal(cleared.success, true, JSON.stringify(cleared))
    assert.equal(cleared.state, 'unconfigured')
    assert.ok(cleared.affectedBindings >= 1)
    const viewAfter = await client.invoke('cloud-backup:view', project.session)
    assert.equal(viewAfter.success, true)
    assert.equal(viewAfter.state, 'unconfigured')
    // progress events may be delivered as ipc:event channel 'cloud-backup:progress' through transport? host uses deliverEvent('cloud-backup:progress')
    assert.ok(events.length > 0)
    await runtime.close()

    // T1 + WebDAV: without a real keystore, credentials degrade to session-only (never plaintext on disk)
    const savedAllow = process.env.PAGEKIN_ALLOW_TEST_KEYSTORE
    delete process.env.PAGEKIN_ALLOW_TEST_KEYSTORE
    try {
      const dataDir2 = sharedDataDir
      const runtime2 = makeRuntime({ dataDir: dataDir2, testChannels: true, allowTestKeystore: false })
      const client2 = createRendererClient(runtime2)
      const info2 = await runtime2.start()
      const connected2 = await client2.invoke('cloud-backup:connect', { endpoint: dav.baseUrl, username: 'writer', secret: 'loopback-secret' })
      assert.equal(connected2.success, true, JSON.stringify(connected2))
      assert.equal(connected2.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
      assert.equal(connected2.account.persistence, 'session-only')
      const creds2 = path.join(info2.paths.velaHome, 'cloud-backup-credentials.json')
      const accounts2 = fs.existsSync(creds2) ? (JSON.parse(fs.readFileSync(creds2, 'utf8')).accounts || []) : []
      assert.equal(accounts2.length, 0, 'session-only credential must not be persisted')
      assert.equal(fs.readFileSync(creds2, 'utf8').includes('loopback-secret'), false)
      await runtime2.close()
    } finally {
      if (savedAllow !== undefined) process.env.PAGEKIN_ALLOW_TEST_KEYSTORE = savedAllow
    }
  } finally {
    await dav.stop()
  }
})

// ---------------------------------------------------------------------------
// Update channels
// ---------------------------------------------------------------------------
function resetUpdatePrefs(runtime) {
  const file = runtime.getPaths().globalConfigPath
  if (!file || !fs.existsSync(file)) return
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (config.updatePreferences !== undefined) {
    delete config.updatePreferences
    fs.writeFileSync(file, JSON.stringify(config, null, 2))
  }
}

function makeUpdateRuntime({ responder, updateEnabled = true, dataDir }) {
  const events = []
  const requests = []
  const runtime = makeRuntime({
    dataDir,
    allowTestKeystore: true,
    testChannels: true,
    update: updateEnabled ? { enabled: true } : undefined,
    transport: {
      sendToRenderer: (channel, payload) => events.push({ channel, payload }),
      postMessage: (eventName, payload) => {
        if (eventName === 'ipc:event' && payload && payload.channel !== 'host:update-request') {
          events.push({ channel: payload.channel, payload: payload.payload })
          return
        }
        if (eventName === 'ipc:event' && payload && payload.channel === 'host:update-request') {
          const req = payload.payload
          requests.push(req)
          Promise.resolve().then(() => responder ? responder(req) : null).then((response) => {
            if (response) return runtime.handleMessage({ eventName: 'update:response', args: [{ requestId: req.requestId, ...response }] })
            return undefined
          }).catch(() => { /* timeouts surface through the adapter */ })
        }
      },
    },
  })
  return { runtime, events, requests }
}

test('update: 6 channels bridge to native updater (check/available/defer/download/install/open-release) and persist reminder', async () => {
  await closeAll()
  const dataDir = sharedDataDir
  const sha = 'a'.repeat(64)
  const seen = []
  const responder = (req) => {
    seen.push(req)
    if (req.action === 'get-state') return { ok: true, result: { versionName: '1.0', configuredChannel: 'github', state: 'idle' } }
    if (req.action === 'check') {
      return {
        ok: true,
        result: {
          updateAvailable: true, currentVersion: '1.0', latestVersion: '1.1.0', tagName: 'v1.1.0',
          releaseName: 'Pagekin 1.1.0', releaseUrl: 'https://github.com/EthanYoQ/Pagekin/releases/tag/v1.1.0',
          publishedAt: '2026-12-18T00:00:00Z', notes: '- 更新说明', assetName: 'pagekin-android-arm64-1.1.0.apk',
          assetUrl: 'https://example.invalid/pagekin-android-arm64-1.1.0.apk', sha256: sha, size: 12345,
        },
      }
    }
    if (req.action === 'download') return { ok: true, result: { needsInstallPermission: true, channel: 'github', fileName: req.params.fileName, sha256Verified: true, sha256: sha, size: 12345 } }
    if (req.action === 'install') return { ok: true, result: { installing: true, channel: 'github', fileName: 'pagekin-android-arm64-1.1.0.apk' } }
    if (req.action === 'open-release') return { ok: true, result: { opened: true, url: req.params.url } }
    return { ok: false, error: { code: 'UNEXPECTED', message: req.action } }
  }
  const { runtime, events } = makeUpdateRuntime({ responder, dataDir })
  try {
    const client = createRendererClient(runtime)
    const info = await runtime.start()
    resetUpdatePrefs(runtime)
    for (const ch of ['update:get-state', 'update:check', 'update:download', 'update:open-release', 'update:defer-reminder', 'update:quit-and-install']) {
      assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
    }
    const state0 = await client.invoke('update:get-state')
    assert.equal(state0.status, 'idle')
    assert.equal(state0.currentVersion, '1.0')
    assert.equal(state0.isReminderDeferred, false)

    const deferNoUpdate = await client.invoke('update:defer-reminder', 7)
    assert.equal(deferNoUpdate.success, false)
    assert.equal(deferNoUpdate.failure.code, 'REMINDER_NOT_AVAILABLE')

    const checked = await client.invoke('update:check')
    assert.equal(checked.success, true, JSON.stringify(checked))
    assert.equal(checked.checked, true)
    assert.equal(checked.updateAvailable, true)
    assert.equal(checked.state.status, 'available')
    assert.equal(checked.state.availableVersion, '1.1.0')
    assert.equal(checked.state.updateAction, 'download')
    assert.equal(checked.state.releaseName, 'Pagekin 1.1.0')
    assert.equal(checked.state.releaseNotes, '- 更新说明')
    assert.ok(events.some((e) => e.channel === 'update:state' && e.payload && e.payload.status === 'available'), 'update:state event missing')

    const badDefer = await client.invoke('update:defer-reminder', 8)
    assert.equal(badDefer.success, false)
    assert.equal(badDefer.failure.code, 'INVALID_REMINDER_DELAY')

    const deferred = await client.invoke('update:defer-reminder', 7)
    assert.equal(deferred.success, true, JSON.stringify(deferred))
    assert.equal(deferred.state.isReminderDeferred, true)
    const untilMs = Date.parse(deferred.state.reminderUntil)
    assert.ok(untilMs > Date.now() + 6.9 * 86400000 && untilMs < Date.now() + 7.1 * 86400000)
    const config = JSON.parse(fs.readFileSync(runtime.getPaths().globalConfigPath, 'utf8'))
    assert.equal(config.updatePreferences.reminder.version, '1.1.0')
    assert.equal(config.updatePreferences.reminder.until, deferred.state.reminderUntil)
    assert.equal(config.updatePreferences.availableUpdate.version, '1.1.0')

    const opened = await client.invoke('update:open-release')
    assert.equal(opened.success, true, JSON.stringify(opened))
    assert.ok(seen.some((r) => r.action === 'open-release' && r.params.url === 'https://github.com/EthanYoQ/Pagekin/releases/tag/v1.1.0'))

    const downloaded = await client.invoke('update:download')
    assert.equal(downloaded.success, true, JSON.stringify(downloaded))
    assert.equal(downloaded.state.status, 'downloaded')
    const downloadReq = seen.find((r) => r.action === 'download')
    assert.ok(downloadReq && downloadReq.params.url === 'https://example.invalid/pagekin-android-arm64-1.1.0.apk' && downloadReq.params.sha256 === sha && downloadReq.params.fileName === 'pagekin-android-arm64-1.1.0.apk')

    const installed = await client.invoke('update:quit-and-install')
    assert.equal(installed.success, true, JSON.stringify(installed))
    assert.ok(seen.some((r) => r.action === 'install'))
    await runtime.close()
  } finally {
    try { if (!runtime.closed) await runtime.close() } catch { /* ignore */ }
  }
})

test('update: error mapping, play storeManaged disable and default disabled state', async () => {
  await closeAll()
  // native check network error → CHECK_FAILED + retryable + state error
  {
    const dataDir = sharedDataDir
    const responder = (req) => {
      if (req.action === 'get-state') return { ok: true, result: { versionName: '1.0', configuredChannel: 'github', state: 'idle' } }
      if (req.action === 'check') return { ok: true, result: { error: '网络请求失败', code: 'NETWORK_ERROR' } }
      if (req.action === 'download') return { ok: true, result: { error: 'sha256 必须提供', code: 'UPDATE_SHA256_REQUIRED' } }
      return { ok: false, error: { code: 'UNEXPECTED' } }
    }
    const { runtime } = makeUpdateRuntime({ responder, dataDir })
    const client = createRendererClient(runtime)
    await runtime.start()
    resetUpdatePrefs(runtime)
    const state0 = await client.invoke('update:get-state')
    assert.equal(state0.status, 'idle')
    const checked = await client.invoke('update:check')
    assert.equal(checked.success, false)
    assert.equal(checked.checked, true)
    assert.equal(checked.failure.code, 'CHECK_FAILED')
    assert.equal(checked.retryable, true)
    assert.equal(checked.state.status, 'error')
    assert.equal(checked.state.error.code, 'CHECK_FAILED')
    assert.equal(checked.state.error.reason, 'network')
    assert.equal(checked.failure.note && typeof checked.failure.note.key === 'string', true)
    const dl = await client.invoke('update:download')
    assert.equal(dl.success, false)
    assert.equal(dl.failure.code, 'DOWNLOAD_NOT_READY')
    await runtime.close()
  }
  // play build → disabled / UPDATES_DISABLED
  {
    const dataDir = sharedDataDir
    const responder = (req) => req.action === 'get-state'
      ? { ok: true, result: { versionName: '1.0', configuredChannel: 'play', state: 'idle' } }
      : { ok: true, result: { channel: 'play', storeManaged: true } }
    const { runtime } = makeUpdateRuntime({ responder, dataDir })
    const client = createRendererClient(runtime)
    await runtime.start()
    const state = await client.invoke('update:get-state')
    assert.equal(state.status, 'disabled')
    const checked = await client.invoke('update:check')
    assert.equal(checked.success, false)
    assert.equal(checked.failure.code, 'UPDATES_DISABLED')
    const deferred = await client.invoke('update:defer-reminder', 7)
    assert.equal(deferred.success, false)
    assert.equal(deferred.failure.code, 'UPDATES_DISABLED')
    await runtime.close()
  }
  // native bridge disabled (local default) → disabled state without sending any request
  {
    const dataDir = sharedDataDir
    const { runtime, requests } = makeUpdateRuntime({ updateEnabled: false, dataDir })
    const client = createRendererClient(runtime)
    await runtime.start()
    const state = await client.invoke('update:get-state')
    assert.equal(state.status, 'disabled')
    assert.equal(state.currentVersion, '1.5.6')
    const checked = await client.invoke('update:check')
    assert.equal(checked.success, false)
    assert.equal(checked.failure.code, 'UPDATES_DISABLED')
    assert.equal(requests.length, 0)
    await runtime.close()
  }
})
