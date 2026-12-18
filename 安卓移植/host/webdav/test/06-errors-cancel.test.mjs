import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  workspace,
  testKeystore,
  createFixtureProject,
  accountOf,
  expectCode,
  listFiles,
  UUID_A,
  UUID_B,
  OP_A,
  OP_B,
  BOOK,
  PARENT_A,
  randomUUID,
  sleep,
} from './helpers.mjs'

const api = await loadApi()
const servers = []
async function server(options) {
  const dav = await startMockWebDav(options)
  servers.push(dav)
  return dav
}
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

const GEN_PREFIX = `/dav/books/${BOOK}/generations/${UUID_A}/`

async function setupReal(options = {}) {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await createFixtureProject(path.join(base, 'projects'), options.name ?? '错误测试书')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks, ...(options.host ?? {}) })
  const account = accountOf(dav)
  const run = (extra = {}) => api.backupProject({
    projectPath: info.root,
    config: { ...account, cloudBookId: BOOK, parentGenerationIds: [PARENT_A] },
    disclosureConfirmed: true,
    operationId: OP_A,
    generationIdFactory: () => UUID_A,
    now: () => new Date('2026-12-18T10:00:00.000Z'),
    ...extra,
  })
  return { base, dataDir, info, dav, account, keys, run, staging: path.join(dataDir, 'cloud-backup-staging') }
}

test('server rejections on MKCOL/PUT map to controller error codes and never publish completion.json', async () => {
  // MKCOL failures happen before any PUT and leave the staging directory clean.
  for (const [status, expected] of [[403, 'CLOUD_BACKUP_AUTH_FAILED'], [500, 'CLOUD_BACKUP_NETWORK_FAILED'], [409, 'CLOUD_BACKUP_NETWORK_FAILED']]) {
    const f = await setupReal()
    f.dav.statusOverride = { MKCOL: status }
    await assert.rejects(() => f.run(), expectCode(expected), `MKCOL ${status}`)
    assert.equal(f.dav.puts.length, 0)
    assert.deepEqual(listFiles(f.staging), [])
  }

  // 507 on the archive PUT: uncertain result is GET-verified (404) -> REMOTE_INVALID, no completion.json.
  {
    const f = await setupReal()
    f.dav.statusOverride = { PUT: 507 }
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.equal(f.dav.files.has(`${GEN_PREFIX}manifest.json`), false)
    assert.ok(f.dav.gets.some(item => item.path === `${GEN_PREFIX}archive.ainovel` && item.found === false), 'uncertain PUT verified by GET')
    assert.deepEqual(listFiles(f.staging), [])
  }

  // 507 / 409 only on manifest PUT: archive exists but manifest/completion never published -> not listed.
  for (const status of [507, 409]) {
    const f = await setupReal()
    f.dav.overrideSuffixStatus = { [`PUT manifest.json`]: status }
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}archive.ainovel`), true)
    assert.equal(f.dav.files.has(`${GEN_PREFIX}manifest.json`), false)
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.deepEqual(await api.listBackups({ config: f.account, cloudBookId: BOOK }), [], 'half-written generation is invisible to list')
    assert.deepEqual(listFiles(f.staging), [])
  }

  // 401/403 on PUT -> AUTH_FAILED (not treated as uncertain conflict); nothing published.
  for (const [status, expected] of [[401, 'CLOUD_BACKUP_AUTH_FAILED'], [403, 'CLOUD_BACKUP_AUTH_FAILED']]) {
    const f = await setupReal()
    f.dav.overrideSuffixStatus = { [`PUT archive.ainovel`]: status }
    await assert.rejects(() => f.run(), expectCode(expected))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}archive.ainovel`), false)
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.deepEqual(listFiles(f.staging), [])
  }
})

test('unknown PUT results (socket dropped after persisting) are verified by GET: intact -> success, corrupted -> conflict', async () => {
  {
    const f = await setupReal()
    f.dav.dropAfterPutSuffix = 'archive.ainovel'
    const result = await f.run()
    assert.equal(result.state, 'backup-complete')
    const prefix = `/dav/books/${BOOK}/generations/${UUID_A}/`
    assert.equal(f.dav.files.has(`${prefix}completion.json`), true)
    assert.equal(f.dav.puts.filter(item => item.path === `${prefix}archive.ainovel`).length, 1)
    assert.ok(f.dav.gets.some(item => item.path === `${prefix}archive.ainovel` && item.found === true), 'GET verification after dropped PUT')
    assert.deepEqual(listFiles(f.staging), [])
  }
  {
    const f = await setupReal()
    f.dav.dropAfterPutSuffix = 'archive.ainovel'
    f.dav.corruptDroppedPut = true
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
    const prefix = `/dav/books/${BOOK}/generations/${UUID_A}/`
    assert.equal(f.dav.files.has(`${prefix}completion.json`), false)
    assert.equal(f.dav.files.has(`${prefix}manifest.json`), false)
    assert.deepEqual(listFiles(f.staging), [])
  }
})

test('stalled upload times out (transferTimeoutMs) or is cancelled without writing completion.json', async () => {
  // Timeout: transfer deadline expires, GET verification finds nothing -> REMOTE_INVALID.
  {
    const f = await setupReal({ host: { transferTimeoutMs: 150 } })
    f.dav.stallUpload = true
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.equal(f.dav.puts.length, 0)
    assert.deepEqual(listFiles(f.staging), [])
    assert.deepEqual(api.getActiveOperations(), [])
  }
  // Cancel while the archive PUT is stalled (mock onUpload triggers cancelBackup(OP_A)).
  {
    const f = await setupReal()
    f.dav.stallUpload = true
    f.dav.onUpload = () => { void api.cancelBackup(OP_A) }
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_CANCELLED'))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.equal(f.dav.files.has(`${GEN_PREFIX}manifest.json`), false)
    assert.deepEqual(listFiles(f.staging), [])
    assert.deepEqual(api.getActiveOperations(), [])
    assert.deepEqual(api.cancelBackup(OP_A), { success: true, cancelled: false })
  }
  // Cancel without an operation id aborts every active operation.
  {
    const f = await setupReal()
    f.dav.stallUpload = true
    f.dav.onUpload = () => { setTimeout(() => { void api.cancelBackup() }, 20) }
    await assert.rejects(() => f.run(), expectCode('CLOUD_BACKUP_CANCELLED'))
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), false)
    assert.deepEqual(listFiles(f.staging), [])
  }
})

test('cancel during export aborts before any network request; duplicate operation id conflicts', async () => {
  {
    const f = await setupReal()
    await assert.rejects(() => f.run({
      onProgress: event => {
        if (event.phase === 'export' && event.exportPhase === 'snapshot') void api.cancelBackup(OP_A)
      },
    }), expectCode('CLOUD_BACKUP_CANCELLED'))
    assert.equal(f.dav.requests.length, 0, 'no MKCOL/PUT/GET after cancellation during export')
    assert.deepEqual(listFiles(f.staging), [])
    assert.deepEqual(api.getActiveOperations(), [])
  }
  {
    const f = await setupReal()
    let conflictPromise = null
    const result = await f.run({
      operationId: OP_A,
      onProgress: event => {
        if (!conflictPromise && event.phase === 'export' && event.exportPhase === 'snapshot') {
          conflictPromise = api.backupProject({
            projectPath: f.info.root,
            config: { ...f.account, cloudBookId: BOOK },
            disclosureConfirmed: true,
            operationId: OP_A,
          }).then(() => null, error => error)
        }
      },
    })
    assert.equal(result.state, 'backup-complete')
    const conflict = await conflictPromise
    assert.equal(conflict.code, 'CLOUD_BACKUP_OPERATION_CONFLICT')
    // The second call never emitted staging/network work for itself; only one generation exists.
    assert.equal(f.dav.files.has(`${GEN_PREFIX}completion.json`), true)
    assert.equal((await api.listBackups({ config: f.account, cloudBookId: BOOK })).length, 1)
  }
  assert.throws(() => api.cancelBackup('not-a-uuid'), expectCode('CLOUD_BACKUP_INPUT_INVALID'))
  assert.deepEqual(api.cancelBackup(UUID_B), { success: true, cancelled: false })
})

test('download failures and mid-stream cancellation map correctly, clean temp/restore files, and never create target dirs', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  // Seed a valid generation through the low-level service with synthetic bytes (no real archive needed for
  // download-stage failures).
  const payload = Buffer.alloc(64 * 1024, 0x5a)
  const srcDir = workspace('pk-webdav-src-')
  const srcFile = path.join(srcDir, 'a.ainovel')
  fs.writeFileSync(srcFile, payload)
  await new api.WebDavBackupService({ generationIdFactory: () => UUID_A })
    .appendGeneration({
      account: accountOf(dav), cloudBookId: BOOK, archivePath: srcFile,
      originProjectId: '11111111-1111-4111-8111-111111111111', portableSnapshotGeneration: 'snap-a', parentGenerationIds: [],
    })
  const staging = path.join(dataDir, 'cloud-backup-staging')

  // ---- connection dropped mid-download: temp file + staging cleaned, no target created.
  {
    const restoreRoot = path.join(base, 'restore-drop')
    dav.dropDownloadAfterBytes = 1024
    await assert.rejects(() => api.restoreBackupAsCopy({
      accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreRoot, operationId: OP_B,
    }), expectCode('CLOUD_BACKUP_NETWORK_FAILED'))
    assert.equal(fs.existsSync(restoreRoot), false)
    assert.deepEqual(listFiles(staging), [])
    assert.deepEqual(api.getActiveOperations(), [])
    dav.dropDownloadAfterBytes = null
  }

  // ---- stalled download cancelled mid-stream -> CLOUD_BACKUP_CANCELLED, no half file/target left.
  {
    const restoreRoot = path.join(base, 'restore-cancel')
    dav.stallDownload = true
    dav.onDownload = () => { setTimeout(() => { void api.cancelBackup(OP_B) }, 30) }
    const progress = []
    await assert.rejects(() => api.restoreBackupAsCopy({
      accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreRoot, operationId: OP_B,
      onProgress: event => progress.push(event.phase),
    }), expectCode('CLOUD_BACKUP_CANCELLED'))
    assert.equal(fs.existsSync(restoreRoot), false)
    assert.deepEqual(listFiles(staging), [])
    assert.deepEqual(progress, ['staging', 'download'])
    assert.deepEqual(api.getActiveOperations(), [])
    dav.stallDownload = false
    dav.onDownload = null
  }

  // ---- HTTP-level failures during download.
  for (const [override, expected] of [[{ GET: 401 }, 'CLOUD_BACKUP_AUTH_FAILED'], [{ GET: 500 }, 'CLOUD_BACKUP_NETWORK_FAILED']]) {
    const restoreRoot = path.join(base, `restore-${expected}`)
    dav.statusOverride = override
    await assert.rejects(() => api.restoreBackupAsCopy({
      accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreRoot, operationId: OP_B,
    }), expectCode(expected))
    assert.equal(fs.existsSync(restoreRoot), false)
    assert.deepEqual(listFiles(staging), [])
    dav.statusOverride = {}
  }

  // ---- missing generation -> REMOTE_INVALID (completion.json 404).
  {
    const restoreRoot = path.join(base, 'restore-missing')
    await assert.rejects(() => api.restoreBackupAsCopy({
      accountId, cloudBookId: BOOK, generationId: UUID_B, targetParentDir: restoreRoot, operationId: OP_B,
    }), expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
    assert.equal(fs.existsSync(restoreRoot), false)
    assert.deepEqual(listFiles(staging), [])
  }
})

test('upstream WebDavBackupError -> CloudBackupErrorCode mapping table matches cloud-backup-controller', () => {
  const table = {
    WEBDAV_AUTH: 'CLOUD_BACKUP_AUTH_FAILED',
    WEBDAV_CANCELLED: 'CLOUD_BACKUP_CANCELLED',
    WEBDAV_NETWORK: 'CLOUD_BACKUP_NETWORK_FAILED',
    WEBDAV_PROXY_UNREACHABLE: 'CLOUD_BACKUP_PROXY_UNREACHABLE',
    WEBDAV_PROXY_LOGIN_REQUIRED: 'CLOUD_BACKUP_PROXY_LOGIN_REQUIRED',
    WEBDAV_NOT_FOUND: 'CLOUD_BACKUP_REMOTE_INVALID',
    WEBDAV_REMOTE_CONFLICT: 'CLOUD_BACKUP_REMOTE_INVALID',
    WEBDAV_REMOTE_INVALID: 'CLOUD_BACKUP_REMOTE_INVALID',
    WEBDAV_DAV_RESPONSE_INVALID: 'CLOUD_BACKUP_REMOTE_INVALID',
    WEBDAV_RESPONSE_TOO_LARGE: 'CLOUD_BACKUP_REMOTE_INVALID',
    WEBDAV_INPUT_INVALID: 'CLOUD_BACKUP_FAILED',
    WEBDAV_TARGET_EXISTS: 'CLOUD_BACKUP_FAILED',
    WEBDAV_TARGET_UNSAFE: 'CLOUD_BACKUP_FAILED',
    WEBDAV_PUBLISH_FAILED: 'CLOUD_BACKUP_FAILED',
  }
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    for (const [webdavCode, expected] of Object.entries(table)) {
      assert.equal(api.webDavFailure(webdavCode), expected, webdavCode)
      const failure = api.cloudBackupFailure(new api.WebDavBackupError(webdavCode), OP_A)
      assert.deepEqual(failure, {
        success: false,
        state: webdavCode === 'WEBDAV_CANCELLED' ? 'cancelled' : 'failed',
        errorCode: expected,
        failure: { code: expected },
        operationId: OP_A,
      })
    }
    // Unmapped codes log only sanitized name/code/syscall (never message/secret/path) like the upstream controller.
    for (const entry of warnings) {
      assert.equal(entry[0], '[cloud-backup] unmapped failure')
      assert.deepEqual(Object.keys(entry[1]).sort(), ['code', 'name', 'syscall'])
    }
    assert.ok(warnings.length > 0)
  } finally {
    console.warn = originalWarn
  }
  // Fixed envelope for a host-level coded error without operationId.
  assert.deepEqual(api.cloudBackupFailure(new api.CloudBackupHostError('CLOUD_BACKUP_BOOK_ID_INVALID')), {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BOOK_ID_INVALID', failure: { code: 'CLOUD_BACKUP_BOOK_ID_INVALID' },
  })
  assert.throws(() => api.normalizeWebDavEndpoint('http://example.com/dav'), expectCode('CLOUD_ENDPOINT_INVALID'))
  assert.equal(api.normalizeWebDavEndpoint(' HTTP://127.0.0.1:8080/dav '), 'http://127.0.0.1:8080/dav/')
})
