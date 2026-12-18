import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  loadHostSqlite,
  workspace,
  testKeystore,
  createFixtureProject,
  accountOf,
  expectCode,
  treeFingerprint,
  listFiles,
  readJson,
  UUID_A,
  UUID_B,
  UUID_C,
  OP_A,
  OP_B,
  OP_C,
  BOOK,
  PARENT_A,
  randomUUID,
} from './helpers.mjs'

const api = await loadApi()
const Database = await loadHostSqlite()
const servers = []
async function server(options) {
  const dav = await startMockWebDav(options)
  servers.push(dav)
  return dav
}
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

function openReadonly(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  return {
    get(sql, ...params) { return db.prepare(sql).get(...params) },
    all(sql, ...params) { return db.prepare(sql).all(...params) },
    pragma(sql, options) { return db.pragma(sql, options) },
    close() { db.close() },
  }
}

test('backup -> restore as new copy through real host/archive: new projectId, data preserved, original untouched, origin-readonly binding', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await createFixtureProject(path.join(base, 'projects'), '铜钥匙')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  api.confirmBinding({
    localProjectId: info.projectId, localEndpointAccountId: accountId, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  })
  const uploaded = await api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    disclosureConfirmed: true,
    operationId: OP_A,
    generationIdFactory: () => UUID_A,
    now: () => new Date('2026-12-18T10:00:00.000Z'),
  })
  assert.equal(uploaded.state, 'backup-complete')
  const originalBefore = treeFingerprint(info.root)

  const restoreDir = path.join(base, 'restores')
  const progress = []
  const startedAt = performance.now()
  const result = await api.restoreBackupAsCopy({
    accountId,
    cloudBookId: BOOK,
    generationId: UUID_A,
    targetParentDir: restoreDir,
    operationId: OP_B,
    onProgress: event => progress.push(event),
  })
  const wallMs = performance.now() - startedAt

  // ---- result + receipt
  assert.equal(result.state, 'restore-complete')
  assert.equal(result.operationId, OP_B)
  assert.equal(result.bindingSaved, true)
  const targetRoot = path.join(restoreDir, '铜钥匙')
  assert.equal(result.receipt.targetProjectRoot, targetRoot)
  assert.equal(result.receipt.originProjectId, info.projectId)
  assert.notEqual(result.receipt.targetProjectId, info.projectId)
  assert.match(result.receipt.targetProjectId, /^[0-9a-f-]{36}$/u)
  assert.equal(result.receipt.requiresRuntimeFreezeGuard, true)
  assert.equal(result.receipt.snapshotGeneration, uploaded.backupPoint)
  assert.equal(result.download.archiveSha256, uploaded.archiveSha256)
  assert.equal(result.download.archiveByteSize, uploaded.archiveByteSize)
  assert.ok(result.download.elapsedMs >= 0 && result.elapsedMs >= 0)
  assert.deepEqual(result.binding, {
    localProjectId: result.receipt.targetProjectId,
    cloudBookId: BOOK,
    localEndpointAccountId: accountId,
    lastSelectedParentGenerationIds: [UUID_A],
    mode: 'origin-readonly',
    revision: 1,
  })

  // ---- new copy on disk: canonical manifest + schema 13 DB with the author's data
  const manifest = readJson(path.join(targetRoot, '.ai-novel', 'project.json'))
  assert.equal(manifest.projectId, result.receipt.targetProjectId)
  const copyDb = openReadonly(path.join(targetRoot, '.ai-novel', 'project.db'))
  try {
    assert.equal(copyDb.pragma('user_version', { simple: true }), 13)
    assert.equal(copyDb.pragma('integrity_check', { simple: true }), 'ok')
    assert.deepEqual(copyDb.pragma('foreign_key_check'), [])
    const core = copyDb.get("SELECT project_name, genre, total_chapters FROM project_core WHERE id='main'")
    assert.equal(core.project_name, '铜钥匙')
    assert.equal(core.total_chapters, 20)
    const draft = copyDb.get(`SELECT c.body FROM drafts_all d JOIN contents c ON c.id = d.content_id WHERE d.chapter_number = 1`)
    assert.equal(draft.body, info.seed.body)
    assert.deepEqual(copyDb.all('SELECT name FROM characters ORDER BY name'), [{ name: '林澈' }, { name: '苏晚' }])
    assert.equal(copyDb.get('SELECT COUNT(*) AS n FROM generation_runs').n, 1)
  } finally {
    copyDb.close()
  }
  assert.equal(listFiles(targetRoot).every(rel => !rel.includes('secret')), true)

  // ---- original project fully untouched (byte-for-byte tree fingerprint, including DB family bytes)
  assert.deepEqual(treeFingerprint(info.root), originalBefore, 'source project must not be modified by restore')
  // Original binding stays writable (advanced to revision 2 by backup); restored copy binding is origin-readonly.
  assert.equal(api.getBinding(info.projectId).mode, 'writable')
  assert.equal(api.getBinding(info.projectId).revision, 2)
  assert.equal(api.getBinding(result.receipt.targetProjectId).mode, 'origin-readonly')
  assert.equal(api.listBindings().length, 2)
  assert.deepEqual(readJson(path.join(dataDir, 'cloud-backup-bindings.json')).bindings
    .map(item => `${item.localProjectId}:${item.mode}:${item.revision}`).sort(),
  [`${info.projectId}:writable:2`, `${result.receipt.targetProjectId}:origin-readonly:1`].sort())

  // ---- staging cleaned, no downloaded archive left in dataDir
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])

  // ---- progress phases
  const phases = progress.map(event => event.phase === 'restore'
    ? `restore:${event.restorePhase}`
    : event.state ? `${event.phase}:${event.state}` : event.phase)
  assert.deepEqual(phases, [
    'staging',
    'download:start',
    'download:done',
    'restore:start',
    'restore:extracted',
    'restore:installing',
    'restore:reserved',
    'restore:committed',
    'restore:done',
    'binding',
    'cleanup',
    'done:restore-complete',
  ])
  assert.equal(progress.find(event => event.phase === 'binding').bindingSaved, true)
  assert.equal(progress.at(-1).state, 'restore-complete')

  console.log(`[bench] restore-copy: archive ${result.download.archiveByteSize} B; download ${result.download.elapsedMs} ms; download+restore ${result.elapsedMs} ms; wall ${Math.round(wallMs * 10) / 10} ms`)
  return { base, dataDir, info, dav, accountId, result, originalBefore, restoreDir }
})

test('restore never overwrites an existing project: same-name parent picks -2, occupied targetRoot fails, same archive replays idempotently', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await createFixtureProject(path.join(base, 'projects'), '铜钥匙')
  const dav = await server()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  await api.backupProject({
    projectPath: info.root,
    config: { accountId, cloudBookId: BOOK, parentGenerationIds: [PARENT_A] },
    disclosureConfirmed: true, operationId: OP_A, generationIdFactory: () => UUID_A,
  })
  const originalBefore = treeFingerprint(info.root)

  // targetParentDir = the parent that already contains the original "铜钥匙" project -> picks "铜钥匙-2".
  const first = await api.restoreBackupAsCopy({
    accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: path.dirname(info.root), operationId: OP_B,
  })
  assert.equal(first.receipt.targetProjectRoot, path.join(path.dirname(info.root), '铜钥匙-2'))
  assert.equal(first.state, 'restore-complete')
  assert.deepEqual(treeFingerprint(info.root), originalBefore, 'original project untouched when restoring next to it')
  const firstCopyBefore = treeFingerprint(first.receipt.targetProjectRoot)

  // Same parent again -> "铜钥匙-3"; neither original nor first copy is touched.
  const second = await api.restoreBackupAsCopy({
    accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: path.dirname(info.root), operationId: OP_C,
  })
  assert.equal(second.receipt.targetProjectRoot, path.join(path.dirname(info.root), '铜钥匙-3'))
  assert.notEqual(second.receipt.targetProjectId, first.receipt.targetProjectId)
  assert.deepEqual(treeFingerprint(info.root), originalBefore)
  assert.deepEqual(treeFingerprint(first.receipt.targetProjectRoot), firstCopyBefore)

  // Occupied explicit targetRoot with unrelated content -> CLOUD_BACKUP_RESTORE_FAILED, directory untouched.
  const occupied = path.join(base, 'occupied')
  fs.mkdirSync(occupied)
  fs.writeFileSync(path.join(occupied, 'keep.txt'), 'do not overwrite')
  await assert.rejects(() => api.restoreBackupAsCopy({
    accountId, cloudBookId: BOOK, generationId: UUID_A, targetRoot: occupied,
    operationId: randomUUID(),
  }), expectCode('CLOUD_BACKUP_RESTORE_FAILED'))
  assert.deepEqual(fs.readdirSync(occupied), ['keep.txt'])
  assert.equal(fs.readFileSync(path.join(occupied, 'keep.txt'), 'utf8'), 'do not overwrite')

  // Same archive replayed to the exact same targetRoot -> upstream idempotent receipt (same targetProjectId).
  const replay = await api.restoreBackupAsCopy({
    accountId, cloudBookId: BOOK, generationId: UUID_A, targetRoot: first.receipt.targetProjectRoot,
    operationId: randomUUID(),
  })
  assert.equal(replay.receipt.targetProjectId, first.receipt.targetProjectId)
  assert.deepEqual(treeFingerprint(first.receipt.targetProjectRoot), firstCopyBefore)
  // saveOriginReadonly is idempotent for identical restored binding (no duplicate binding row).
  assert.equal(replay.bindingSaved, true)
  assert.equal(api.listBindings().length, 2)
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
})

test('restore rejects a damaged remote archive (CLOUD_BACKUP_GENERATION_DAMAGED) and leaves no target or temp files', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const dav = await server()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  // Seed a valid generation through the low-level service (tiny synthetic archive bytes are fine here).
  const srcDir = workspace('pk-webdav-src-')
  const srcFile = path.join(srcDir, 'a.ainovel')
  fs.writeFileSync(srcFile, Buffer.from('synthetic-archive-payload-0123456789'))
  await new api.WebDavBackupService({ generationIdFactory: () => UUID_A })
    .appendGeneration({
      account: accountOf(dav), cloudBookId: BOOK, archivePath: srcFile,
      originProjectId: infoProjectId(), portableSnapshotGeneration: 'snap-a', parentGenerationIds: [],
    })
  // Corrupt the stored archive on the server (flip the last byte).
  const storedPath = `/dav/books/${BOOK}/generations/${UUID_A}/archive.ainovel`
  const stored = dav.files.get(storedPath)
  dav.files.set(storedPath, Buffer.concat([stored.subarray(0, -1), Buffer.from([stored[stored.length - 1] ^ 0xff])]))
  const restoreDir = path.join(base, 'restores')
  const progress = []
  await assert.rejects(() => api.restoreBackupAsCopy({
    accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreDir, operationId: OP_B,
    onProgress: event => progress.push(event),
  }), expectCode('CLOUD_BACKUP_GENERATION_DAMAGED'))
  assert.deepEqual(progress.map(event => event.phase), ['staging', 'download'])
  assert.equal(fs.existsSync(restoreDir), false, 'restore target parent never created')
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [], 'staging + .webdav-download temp cleaned')
  assert.deepEqual(api.listBindings(), [])
})

function infoProjectId() {
  return '11111111-1111-4111-8111-111111111111'
}

test('restore/backup option validation and archive error mapping (injected adapter)', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  // Seed one valid generation on the server for download-then-failing-restore cases.
  const srcDir = workspace('pk-webdav-src-')
  const srcFile = path.join(srcDir, 'a.ainovel')
  fs.writeFileSync(srcFile, Buffer.from('synthetic-archive'))
  await new api.WebDavBackupService({ generationIdFactory: () => UUID_A })
    .appendGeneration({
      account: accountOf(dav), cloudBookId: BOOK, archivePath: srcFile,
      originProjectId: infoProjectId(), portableSnapshotGeneration: 'snap-a', parentGenerationIds: [],
    })
  const restoreParent = path.join(base, 'restores')
  const noAdapter = { async exportProjectArchive() { throw new Error('export should not be called') }, async restoreProjectArchive() { throw new Error('restore should not be called') } }

  // ---- option validation (before any network/staging)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks, archive: noAdapter })
  for (const bad of [
    { cloudBookId: BOOK, generationId: UUID_A }, // neither target
    { cloudBookId: BOOK, generationId: UUID_A, targetRoot: path.join(base, 'x'), targetParentDir: restoreParent }, // both
    { cloudBookId: '', generationId: UUID_A, targetParentDir: restoreParent },
    { cloudBookId: BOOK, generationId: '', targetParentDir: restoreParent },
    { cloudBookId: BOOK, generationId: UUID_A, targetParentDir: '   ' },
  ]) {
    await assert.rejects(() => api.restoreBackupAsCopy({ accountId, ...bad }), expectCode('CLOUD_BACKUP_INPUT_INVALID'))
  }
  await assert.rejects(() => api.restoreBackupAsCopy({
    accountId: 'unknown-account', cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreParent,
  }), expectCode('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE'))
  await assert.rejects(() => api.restoreBackupAsCopy({
    config: { endpoint: 'http://example.com/dav/', username: 'w', secret: 's' }, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreParent,
  }), expectCode('CLOUD_BACKUP_ENDPOINT_INVALID'))
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])

  // ---- export error mapping via injected adapter
  const exportErrors = [
    [new api.ProjectArchiveServiceError('PORTABLE_EXPORT_SOURCE_CHANGED'), 'CLOUD_BACKUP_SOURCE_CHANGED'],
    [new api.ProjectArchiveServiceError('PORTABLE_EXPORT_AVATAR_DAMAGED'), 'CLOUD_BACKUP_AVATAR_DAMAGED'],
    [Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }), 'CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED'],
    [new Error('boom'), 'CLOUD_BACKUP_ARCHIVE_FAILED'],
  ]
  for (const [thrown, expected] of exportErrors) {
    api.configureWebdavHost({ dataDir, keystore: keys.hooks, archive: { ...noAdapter, async exportProjectArchive() { throw thrown } } })
    dav.requests.length = 0
    await assert.rejects(() => api.backupProject({
      projectPath: infoProjectDir(base), config: { accountId, cloudBookId: BOOK }, disclosureConfirmed: true, operationId: OP_A,
    }), expectCode(expected))
    assert.equal(dav.requests.length, 0, `no upload attempted for ${expected}`)
    assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
  }
  // Real upstream SchemaMigrationError carries the damaged review cycle into the host error.
  const damagedCycle = { chapterNumber: 2, chapterTitle: '沉船', inTrash: false }
  api.configureWebdavHost({
    dataDir, keystore: keys.hooks,
    archive: { ...noAdapter, async exportProjectArchive() {
      throw new api.SchemaMigrationError('MIGRATION_VERIFICATION_FAILED', damagedCycle)
    } },
  })
  const damaged = await api.backupProject({
    projectPath: infoProjectDir(base), config: { accountId, cloudBookId: BOOK }, disclosureConfirmed: true, operationId: OP_A,
  }).catch(error => error)
  assert.equal(damaged.code, 'CLOUD_BACKUP_ARCHIVE_FAILED')
  assert.deepEqual(damaged.damagedReviewCycle, damagedCycle)
  const mappedFailure = api.cloudBackupFailure(damaged, OP_A)
  assert.equal(mappedFailure.errorCode, 'CLOUD_BACKUP_ARCHIVE_FAILED')
  assert.deepEqual(mappedFailure.damagedReviewCycle, damagedCycle)

  // ---- restore error mapping via injected adapter (download succeeds from the mock, restore then fails)
  const restoreErrors = [
    [new api.ProjectRestoreServiceError('PORTABLE_SCHEMA_UNSUPPORTED'), 'CLOUD_BACKUP_RESTORE_ARCHIVE_NEWER'],
    [new api.ProjectRestoreServiceError('PORTABLE_ARCHIVE_TARGET_UNWRITABLE'), 'CLOUD_BACKUP_RESTORE_TARGET_UNWRITABLE'],
    [Object.assign(new Error('EACCES'), { code: 'EACCES', path: path.join(base, 'unwritable-target', 'x') }), 'CLOUD_BACKUP_RESTORE_TARGET_UNWRITABLE'],
    [new Error('boom'), 'CLOUD_BACKUP_RESTORE_FAILED'],
    [new api.ProjectRestoreServiceError('PORTABLE_RESTORE_CANCELLED'), 'CLOUD_BACKUP_CANCELLED'],
  ]
  for (const [thrown, expected] of restoreErrors) {
    api.configureWebdavHost({ dataDir, keystore: keys.hooks, archive: { ...noAdapter, async restoreProjectArchive() { throw thrown } } })
    await assert.rejects(() => api.restoreBackupAsCopy({
      accountId, cloudBookId: BOOK, generationId: UUID_A, targetParentDir: restoreParent, operationId: OP_B,
    }), error => {
      assert.equal(error.code, expected)
      return true
    })
    assert.equal(fs.existsSync(restoreParent), false, 'no target directory created by failing restore')
    assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [], 'staging cleaned even when restore fails')
  }
})

function infoProjectDir(base) {
  // Any existing directory works for the fake export adapter (it never reads the project).
  const dir = path.join(base, 'fake-project')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
