import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  createHostRuntime,
  createRendererClient,
  makeTempDataDir,
  rmDir,
} from '../scripts/test-helpers.mjs'

// P2-11 local SAF bridge tests: drive the real host-runtime SAF broker with synthetic WebView responses
// (the exact `saf:response` wire message bridge-shim.js sends after the Capacitor PagekinPlatform call).

const dataDir = makeTempDataDir('pagekin-host-t09-')
let current = null

after(async () => {
  try { if (current && !current.closed) await current.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

function createSafRuntime(options = {}) {
  const events = []
  const safRequests = []
  let responder = options.responder || (() => null)
  let rt
  const transport = {
    postMessage: (eventName, payload) => {
      events.push({ eventName, payload })
      if (eventName === 'ipc:event' && payload && payload.channel === 'host:saf-request') {
        const request = payload.payload
        safRequests.push(request)
        Promise.resolve()
          .then(() => responder(request, rt))
          .then((response) => {
            if (response !== null && response !== undefined) {
              return rt.handleMessage({ eventName: 'saf:response', args: [{ requestId: request.requestId, ...response }] })
            }
            return undefined
          })
          .catch(() => { /* response delivery errors surface through timeouts */ })
      }
    },
  }
  rt = createHostRuntime({
    dataDir,
    transport,
    consoleWarnings: false,
    saf: {
      enabled: true,
      pickerTimeoutMs: 2000,
      opTimeoutMs: 1000,
      ...(options.saf || {}),
    },
    ...(options.extra || {}),
  })
  return {
    runtime: rt,
    events,
    safRequests,
    setResponder(fn) { responder = fn },
  }
}

async function withRuntime(harness, fn) {
  current = harness.runtime
  const client = createRendererClient(harness.runtime)
  await harness.runtime.start()
  try {
    await fn(client, harness)
  } finally {
    await harness.runtime.close()
    current = null
  }
}

function stagedFile(name, content) {
  const dir = path.join(dataDir, 'staged-inbox', `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(file, content, 'utf8')
  return file
}

test('boot: 323 channels; P2-11 SAF channels + diagnostics.saf exposed; saf disabled by default', async () => {
  const defaultRuntime = createHostRuntime({ dataDir, consoleWarnings: false })
  current = defaultRuntime
  try {
    const info = await defaultRuntime.start()
    assert.equal(info.channels.total, 328)
    assert.equal(info.channels.upstream, 305)
    assert.equal(info.channels.test, 23)
    for (const ch of ['dialog:select-export-directory', 'dialog:select-novel-files', 'fs:grant-read-file', 'fs:grant-write-file', 'fs:grant-mkdir', 'character-avatar:choose', 'character-avatar:commit', 'character-avatar:read-batch', 'character-avatar:remove']) {
      assert.ok(info.channels.upstreamChannels.includes(ch), `missing ${ch}`)
    }
    assert.ok(info.channels.testChannels.includes('host:saf-probe'))
    const diag = defaultRuntime.getDiagnostics()
    assert.equal(diag.saf.enabled, false)
    const probe = await defaultRuntime.handleMessage({ eventName: 'ipc:invoke', args: [1, 'host:saf-probe', [{ action: 'pickFiles' }]] })
    assert.equal(probe.value.ok, false)
    assert.equal(probe.value.error.code, 'SAF_DISABLED')
    // With SAF disabled, dialogs keep the deterministic cancel fallback.
    const dialog = await defaultRuntime.handleMessage({ eventName: 'ipc:invoke', args: [2, 'host:dialog-probe', [{ kind: 'open' }]] })
    assert.deepEqual(dialog.value, { canceled: true, filePaths: [] })
  } finally {
    await defaultRuntime.close()
    current = null
  }
})

test('SAF pickFiles hook drives dialog:select-knowledge-files + fs:grant-read-file with real staged path; single-use grant', async () => {
  const knowledgeFile = stagedFile('守塔人小传.txt', '守塔人姓周，在灯塔守了三十年。\n第二行。')
  const harness = createSafRuntime({
    responder: (request) => {
      if (request.action === 'pickFiles') {
        assert.equal(request.params.multiple, true)
        assert.deepEqual(request.params.mimeTypes, ['*/*'])
        assert.equal(typeof request.params.title, 'string')
        return {
          ok: true,
          result: {
            canceled: false,
            files: [{ path: knowledgeFile, name: '守塔人小传.txt', size: fs.statSync(knowledgeFile).size, mime: 'text/plain', uri: 'content://test/document/1' }],
          },
        }
      }
      return null
    },
  })
  await withRuntime(harness, async (client) => {
    const grants = await client.invoke('dialog:select-knowledge-files')
    assert.equal(grants.length, 1)
    assert.match(grants[0].grantId, /^[0-9a-f-]{36}$/)
    assert.equal(grants[0].displayName, '守塔人小传.txt')
    const read = await client.invoke('fs:grant-read-file', grants[0].grantId)
    assert.equal(read.success, true)
    assert.equal(read.content, '守塔人姓周，在灯塔守了三十年。\n第二行。')
    const readAgain = await client.invoke('fs:grant-read-file', grants[0].grantId)
    assert.equal(readAgain.success, false)
    assert.equal(readAgain.failure.code, 'EXTERNAL_FILE_GRANT_EXPIRED')
    assert.equal(harness.safRequests.length, 1)
    const diag = harness.runtime.getDiagnostics()
    assert.equal(diag.saf.enabled, true)
    assert.equal(diag.saf.requests, 1)
    assert.equal(diag.saf.ok, 1)
    assert.equal(diag.saf.lastPick.kind, 'pickFiles')
    assert.equal(diag.saf.lastPick.files[0].path, knowledgeFile)

    // Preset queue still wins over SAF when present (P1-10 e2e compatibility).
    harness.runtime.queueDialogResult('pickFiles', { canceled: true, filePaths: [] })
    const queued = await client.invoke('dialog:select-knowledge-files')
    assert.equal(queued, null)
    assert.equal(harness.safRequests.length, 1)
  })
})

test('SAF cancel returns canceled:true for dialogs (upstream null) and does not poison later calls; native error is explicit', async () => {
  let mode = 'cancel'
  const harness = createSafRuntime({
    responder: (request) => {
      if (request.action !== 'pickFiles') return null
      if (mode === 'cancel') return { ok: true, result: { canceled: true, files: [] } }
      if (mode === 'error') return { ok: false, error: { code: 'SAF_PICKER_BUSY', message: '已有文件选择器进行中' } }
      return null
    },
  })
  await withRuntime(harness, async (client) => {
    assert.deepEqual(await client.invoke('host:dialog-probe', { kind: 'open', options: { title: '选择文件' } }), { canceled: true, filePaths: [] })
    assert.equal(await client.invoke('dialog:select-knowledge-files'), null)
    assert.equal(harness.runtime.getDiagnostics().saf.canceled >= 2, true)

    // Native plugin rejects → dialog hook throws an explicit error (not a fake cancel); raw probe keeps the precise code.
    mode = 'error'
    const envelope = await client.invokeEnvelope('host:dialog-probe', { kind: 'open' })
    assert.equal(envelope.value, undefined)
    assert.equal(envelope.error.message, 'IPC_HANDLER_FAILED')
    const probe = await client.invoke('host:saf-probe', { action: 'pickFiles', params: { multiple: false } })
    assert.equal(probe.ok, false)
    assert.equal(probe.error.code, 'SAF_PICKER_BUSY')
    const diag = harness.runtime.getDiagnostics()
    assert.equal(diag.saf.errors >= 2, true)
    assert.match(diag.saf.lastError, /SAF_PICKER_BUSY/)

    // Timeout: no response in time → raw probe returns SAF_BRIDGE_TIMEOUT, late response is counted and dropped.
    mode = 'none'
    const timeoutProbe = await client.invoke('host:saf-probe', { action: 'pickFiles', params: {}, timeoutMs: 120 })
    assert.equal(timeoutProbe.ok, false)
    assert.equal(timeoutProbe.error.code, 'SAF_BRIDGE_TIMEOUT')
    const late = await harness.runtime.handleMessage({ eventName: 'saf:response', args: [{ requestId: timeoutProbe.requestId, ok: true, result: { canceled: true, files: [] } }] })
    assert.equal(late.matched, false)
    const diag2 = harness.runtime.getDiagnostics()
    assert.equal(diag2.saf.timeouts >= 1, true)
    assert.equal(diag2.saf.lateResponses >= 1, true)
    assert.equal(diag2.saf.pending, 0)
  })
})

test('SAF pickDirectory → dialog:select-export-directory grant; fs:grant-write-file/mkdir mirrored to tree; mirror failure explicit', async () => {
  const stagedTree = path.join(dataDir, 'saf-trees-test', 'Download')
  fs.mkdirSync(stagedTree, { recursive: true })
  const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3ADownload'
  let mirrorMode = 'ok'
  const treeWrites = []
  const treeDirs = []
  const harness = createSafRuntime({
    responder: (request) => {
      if (request.action === 'pickDirectory') {
        assert.equal(request.params.copyContents, true)
        return {
          ok: true,
          result: {
            canceled: false, directoryPath: stagedTree, path: stagedTree, treeUri,
            displayName: 'Download', persisted: true, copiedFiles: 2, copiedBytes: 123, truncated: false,
          },
        }
      }
      if (request.action === 'writeTreeFile') {
        treeWrites.push(request.params)
        if (mirrorMode === 'fail') return { ok: false, error: { code: 'SAF_TREE_WRITE_FAILED', message: 'provider write failed' } }
        return { ok: true, result: { ok: true, bytes: fs.statSync(request.params.sourcePath).size } }
      }
      if (request.action === 'createTreeDirectory') {
        treeDirs.push(request.params)
        return { ok: true, result: { ok: true, uri: treeUri + '/dir' } }
      }
      return null
    },
  })
  await withRuntime(harness, async (client) => {
    const grant = await client.invoke('dialog:select-export-directory')
    assert.match(grant.grantId, /^[0-9a-f-]{36}$/)
    assert.equal(grant.displayName, 'Download')
    const diagPick = harness.runtime.getDiagnostics()
    assert.equal(diagPick.saf.lastPick.treeUri, treeUri)
    assert.equal(diagPick.saf.lastPick.persisted, true)
    assert.equal(diagPick.saf.grants.length, 1)
    assert.equal(diagPick.saf.grants[0].grantId, grant.grantId)
    assert.equal(diagPick.saf.grants[0].treeUri, treeUri)

    const write = await client.invoke('fs:grant-write-file', grant.grantId, '导出 测试.md', '# 标题\n正文内容')
    assert.deepEqual(write, { success: true })
    assert.equal(treeWrites.length, 1)
    assert.equal(treeWrites[0].treeUri, treeUri)
    assert.equal(treeWrites[0].relativePath, '导出 测试.md')
    assert.equal(path.dirname(treeWrites[0].sourcePath), stagedTree)
    assert.equal(fs.readFileSync(treeWrites[0].sourcePath, 'utf8'), '# 标题\n正文内容')

    const mkdir = await client.invoke('fs:grant-mkdir', grant.grantId, '分章目录')
    assert.deepEqual(mkdir, { success: true })
    assert.equal(treeDirs.length, 1)
    assert.equal(treeDirs[0].relativePath, '分章目录')

    // Nested relative path mirrors with the same relativePath; staged file is created by upstream secure fs.
    const nested = await client.invoke('fs:grant-write-file', grant.grantId, '分章目录/第 1 章.md', '第一章正文')
    assert.deepEqual(nested, { success: true })
    assert.equal(treeWrites.length, 2)
    assert.equal(treeWrites[1].relativePath, '分章目录/第 1 章.md')

    // Mirroring failure turns into upstream {success:false, commitState:'not_committed', failure:EXTERNAL_FILE_GRANT_FAILED}.
    mirrorMode = 'fail'
    const failed = await client.invoke('fs:grant-write-file', grant.grantId, '失败.md', 'x')
    assert.equal(failed.success, false)
    assert.equal(failed.commitState, 'not_committed')
    assert.equal(failed.failure.code, 'EXTERNAL_FILE_GRANT_FAILED')
    assert.equal(failed.failure.note.key, 'error.externalGrantFailed')
    const diag = harness.runtime.getDiagnostics()
    assert.match(diag.saf.lastError, /SAF_TREE_WRITE_FAILED/)
    // Traversal is rejected by upstream before mirroring.
    const traversal = await client.invoke('fs:grant-write-file', grant.grantId, '../逃逸.md', 'x')
    assert.equal(traversal.success, false)
    assert.equal(traversal.failure.code, 'EXTERNAL_FILE_GRANT_PATH_INVALID')
    assert.equal(treeWrites.length, 3)

    // Directory cancel → upstream returns null.
    harness.setResponder((request) => request.action === 'pickDirectory' ? { ok: true, result: { canceled: true } } : null)
    assert.equal(await client.invoke('dialog:select-export-directory'), null)
  })
})

let sharedState = null
test('SAF pickDirectory + dialog:select-folder drives project:create in staged tree; saveFile hook returns deferred staging path', async () => {
  const stagedDir = path.join(dataDir, 'saf-trees-test', 'Projects')
  fs.mkdirSync(stagedDir, { recursive: true })
  const harness = createSafRuntime({
    responder: (request) => {
      if (request.action === 'pickDirectory') {
        return {
          ok: true,
          result: {
            canceled: false, directoryPath: stagedDir, treeUri: 'content://com.android.externalstorage.documents/tree/primary%3AProjects',
            displayName: 'Projects', persisted: true, copiedFiles: 0, copiedBytes: 0, truncated: false,
          },
        }
      }
      if (request.action === 'saveFile') {
        assert.equal(request.params.defer, true)
        assert.equal(request.params.suggestedName, '我的作品.ainovel')
        return { ok: true, result: { canceled: false, deferred: true, saved: false, uri: 'content://test/document/archive-1', name: '我的作品.ainovel', bytes: 0 } }
      }
      return null
    },
  })
  await withRuntime(harness, async (client) => {
    const folderGrant = await client.invoke('dialog:select-folder', 'project-create')
    assert.equal(folderGrant.displayName, 'Projects')
    const created = await client.invoke('project:create', {
      name: 'SAF作品', parentGrantId: folderGrant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
    }, 'req-saf-create', null)
    assert.equal(created.success, true)
    assert.ok(created.projectPath.startsWith(stagedDir + path.sep))
    const opened = await client.invoke('project:open', created.projectPath, 'req-saf-open')
    assert.equal(opened.success, true)
    assert.equal(opened.project.name, 'SAF作品')
    sharedState = {
      projectPath: created.projectPath,
      ctx: { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path },
    }
    assert.equal(harness.runtime.getDiagnostics().saf.grants.some((g) => g.grantId === folderGrant.grantId && g.kind === 'project-folder'), true)

    // dialog.showSaveDialog → native saveFile(defer) → staging outbox path (file intentionally not created yet).
    const saveDialog = await client.invoke('host:dialog-probe', { kind: 'save', options: { defaultPath: '我的作品.ainovel' } })
    assert.equal(saveDialog.canceled, false)
    assert.equal(path.basename(saveDialog.filePath), '我的作品.ainovel')
    assert.ok(saveDialog.filePath.includes(`${path.sep}saf-saves${path.sep}`))
    assert.equal(fs.existsSync(saveDialog.filePath), false)
    assert.equal(fs.existsSync(path.dirname(saveDialog.filePath)), true)
    const diag = harness.runtime.getDiagnostics()
    assert.equal(diag.saf.saves.length, 1)
    assert.equal(diag.saf.saves[0].uri, 'content://test/document/archive-1')
    assert.equal(diag.saf.saves[0].stagingPath, saveDialog.filePath)
  })
})

test('SAF pickFiles drives dialog:select-novel-files (author-manuscript) through real import-controller', async () => {
  const stagedNovel = stagedFile('雪夜归人.txt', '第一章 雪夜\n风雪很大。\n第二章 归人\n灯还亮着。\n')
  const harness = createSafRuntime({
    responder: (request) => {
      if (request.action === 'pickFiles') {
        assert.equal(request.params.multiple, true)
        return {
          ok: true,
          result: { canceled: false, files: [{ path: stagedNovel, name: '雪夜归人.txt', size: fs.statSync(stagedNovel).size, mime: 'text/plain', uri: 'content://test/document/novel' }] },
        }
      }
      return null
    },
  })
  await withRuntime(harness, async (client) => {
    assert.ok(sharedState, 'previous test must set project state')
    const pp = sharedState.projectPath
    const ctx = sharedState.ctx
    // Re-open the project in this new runtime so projectAccess has a live session for the frozen context.
    const reopened = await client.invoke('project:open', pp, 'req-saf-open-2')
    assert.equal(reopened.success, true)
    const liveCtx = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path }
    const result = await client.invoke('dialog:select-novel-files', {
      runId: 'import-run-saf-1', purpose: 'author-manuscript', locale: 'zh-CN', expectedProjectPath: pp,
    }, ctx.projectPath === pp ? liveCtx : ctx)
    assert.equal(result.success, true)
    assert.equal(result.inspection.purpose, 'author-manuscript')
    assert.equal(result.inspection.sourceCount, 1)
    assert.equal(result.inspection.sourceDisplayNames[0], '雪夜归人.txt')
    assert.equal(result.inspection.chapterCount, 2)
    assert.equal(result.inspection.preview[0].title, '雪夜')
    assert.equal(result.inspection.preview[1].title, '归人')
    assert.equal(harness.safRequests.length, 1)
    assert.equal(harness.safRequests[0].action, 'pickFiles')
  })
})

test('saf hook timeout/close settle pending requests and diagnostics keep precise codes', async () => {
  const harness = createSafRuntime({
    responder: () => null,
  })
  current = harness.runtime
  const client = createRendererClient(harness.runtime)
  await harness.runtime.start()
  try {
    const pending = client.invokeEnvelope('host:dialog-probe', { kind: 'open' })
    const quick = await client.invoke('host:saf-probe', { action: 'pickFiles', params: {}, timeoutMs: 100 })
    assert.equal(quick.ok, false)
    assert.equal(quick.error.code, 'SAF_BRIDGE_TIMEOUT')
    const quick2 = await client.invoke('host:saf-probe', { action: 'pickFiles', params: {}, timeoutMs: 100 })
    assert.equal(quick2.error.code, 'SAF_BRIDGE_TIMEOUT')
    await harness.runtime.close()
    const envelope = await pending
    assert.equal(envelope.error.message, 'IPC_HANDLER_FAILED')
    const diag = harness.runtime.getDiagnostics()
    assert.ok(diag.hostErrors.some((e) => e.where === 'saf.pickFiles' && /SAF_BRIDGE_TIMEOUT/.test(e.message)))
    assert.equal(diag.saf.pending, 0)
  } finally {
    try { if (!harness.runtime.closed) await harness.runtime.close() } catch { /* ignore */ }
    current = null
  }
})
