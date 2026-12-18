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
  sha256,
  listFiles,
  anyFileContains,
  readJson,
  UUID_A,
  UUID_B,
  UUID_C,
  OP_A,
  OP_B,
  OP_C,
  BOOK,
  PARENT_A,
  PARENT_B,
  randomUUID,
} from './helpers.mjs'

const api = await loadApi()
const servers = []
const projects = []
async function server(options) {
  const dav = await startMockWebDav(options)
  servers.push(dav)
  return dav
}
async function project(base, name = '铜钥匙', extra = {}) {
  const info = await createFixtureProject(path.join(base, 'projects'), name, extra)
  projects.push(info)
  return info
}
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

const FIXED_NOW = () => new Date('2026-12-18T10:00:00.000Z')

test('direct-mode backup uploads archive.ainovel/manifest.json/completion.json to the upstream generation layout', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await project(base)
  const dav = await server()
  const keys = testKeystore(api)
  const progress = []
  api.configureWebdavHost({ dataDir, keystore: keys.hooks, onProgress: event => progress.push(event) })
  const callProgress = []
  const account = accountOf(dav)
  const startedAt = performance.now()

  const result = await api.backupProject({
    projectPath: info.root,
    config: { ...account, cloudBookId: BOOK, parentGenerationIds: [PARENT_A] },
    disclosureConfirmed: true,
    operationId: OP_A,
    generationIdFactory: () => UUID_A,
    now: FIXED_NOW,
    onProgress: event => callProgress.push(event),
  })
  const wallMs = performance.now() - startedAt

  // ---- result shape
  assert.equal(result.state, 'backup-complete')
  assert.equal(result.mode, 'direct')
  assert.equal(result.operationId, OP_A)
  assert.equal(result.bindingSaved, false)
  assert.equal(result.binding, null)
  assert.equal(typeof result.backupPoint, 'string')
  assert.ok(result.backupPoint.length > 0)
  assert.ok(result.archiveByteSize > 500_000, `archive ${result.archiveByteSize}B looks too small for a real fixture export`)
  assert.match(result.archiveSha256, /^[a-f0-9]{64}$/u)
  assert.ok(result.elapsedMs >= 0)
  assert.deepEqual(result.generation, {
    cloudBookId: BOOK,
    generationId: UUID_A,
    parentGenerationIds: [PARENT_A],
    createdAt: '2026-12-18T10:00:00.000Z',
    originProjectId: info.projectId,
    portableSnapshotGeneration: result.backupPoint,
    archiveSha256: result.archiveSha256,
    archiveByteSize: result.archiveByteSize,
    hasSibling: false,
    siblingGenerationIds: [],
  })
  assert.equal(JSON.stringify(result).includes(account.secret), false)

  // ---- WebDAV requests: MKCOL chain, then PUT archive -> manifest -> completion (each If-None-Match: *)
  const collectionPrefix = `/dav/books/${BOOK}/generations/${UUID_A}/`
  const mkcols = dav.requestsOf('MKCOL')
  assert.deepEqual(mkcols.map(item => item.path), [
    '/dav/books',
    `/dav/books/${BOOK}`,
    `/dav/books/${BOOK}/generations`,
    `/dav/books/${BOOK}/generations/${UUID_A}`,
  ])
  assert.ok(mkcols.every(item => item.headers['if-none-match'] === '*'))
  const generationPuts = dav.puts.filter(item => item.path.startsWith(collectionPrefix))
  assert.deepEqual(generationPuts.map(item => item.path.slice(collectionPrefix.length)),
    ['archive.ainovel', 'manifest.json', 'completion.json'])
  for (const put of generationPuts) {
    assert.equal(put.headers['if-none-match'], '*')
    assert.equal(put.headers['content-length'], String(put.bytes.length))
    assert.equal(put.headers.authorization, `Basic ${Buffer.from(`${account.username}:${account.secret}`).toString('base64')}`)
    assert.equal(put.sha256, sha256(put.bytes))
  }
  assert.ok(dav.requests.some(item => item.url.includes('latest')) === false, 'upstream protocol never uses latest')
  assert.equal(dav.deleteCalls, 0)

  // ---- stored bytes & metadata descriptors
  const storedArchive = dav.files.get(`${collectionPrefix}archive.ainovel`)
  const storedManifest = dav.files.get(`${collectionPrefix}manifest.json`)
  const storedCompletion = dav.files.get(`${collectionPrefix}completion.json`)
  assert.ok(storedArchive && storedManifest && storedCompletion)
  assert.equal(storedArchive.subarray(0, 4).toString('hex'), '504b0304', 'uploaded archive is a real .ainovel (ZIP)')
  assert.equal(sha256(storedArchive), result.archiveSha256)
  assert.equal(storedArchive.length, result.archiveByteSize)
  const manifest = JSON.parse(storedManifest.toString('utf8'))
  assert.deepEqual(manifest, {
    version: 1,
    cloudBookId: BOOK,
    generationId: UUID_A,
    parentGenerationIds: [PARENT_A],
    createdAt: '2026-12-18T10:00:00.000Z',
    originProjectId: info.projectId,
    portableSnapshotGeneration: result.backupPoint,
    archive: { file: 'archive.ainovel', sha256: sha256(storedArchive), byteSize: storedArchive.length },
  })
  const completion = JSON.parse(storedCompletion.toString('utf8'))
  assert.deepEqual(completion, {
    version: 1,
    cloudBookId: BOOK,
    generationId: UUID_A,
    manifest: { file: 'manifest.json', sha256: sha256(storedManifest), byteSize: storedManifest.length },
    archive: { file: 'archive.ainovel', sha256: sha256(storedArchive), byteSize: storedArchive.length },
    completedAt: '2026-12-18T10:00:00.000Z',
  })

  // ---- uploaded archive is a valid, verifiable Pagekin portable archive (desktop-compatible)
  const checkArchive = path.join(base, 'uploaded-check.ainovel')
  fs.writeFileSync(checkArchive, storedArchive)
  const verified = await api.verifyArchive(checkArchive)
  assert.equal(verified.projectName, '铜钥匙')
  assert.equal(verified.sourceSchemaVersion, 13)

  // ---- staging cleaned, no plaintext secret anywhere in dataDir, progress events delivered
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
  assert.equal(anyFileContains(dataDir, account.secret).length, 0)
  assert.deepEqual(progress.map(event => event.phase).filter((phase, index, all) => all.indexOf(phase) === index).slice(0, 4),
    ['staging', 'export', 'upload', 'cleanup'])
  const exportPhases = progress.filter(event => event.phase === 'export').map(event => event.exportPhase)
  for (const phase of ['snapshot', 'check', 'tidy', 'package']) assert.ok(exportPhases.includes(phase), `export phase ${phase}`)
  assert.deepEqual(callProgress.map(event => `${event.phase}:${event.state ?? ''}`), progress.map(event => `${event.phase}:${event.state ?? ''}`))
  assert.ok(!JSON.stringify(progress).includes(account.secret))
  assert.equal(progress.at(-1).phase, 'done')
  console.log(`[bench] direct backup: archive ${result.archiveByteSize} B, backupProject ${Math.round(wallMs * 10) / 10} ms (elapsedMs ${result.elapsedMs})`)
})

test('generations chain via parentGenerationIds, siblings group by parent set, and old generations are retained (no DELETE)', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await project(base)
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const account = accountOf(dav)

  const first = await api.backupProject({
    projectPath: info.root,
    config: { ...account, cloudBookId: BOOK, parentGenerationIds: [PARENT_A] },
    disclosureConfirmed: true, operationId: OP_A, generationIdFactory: () => UUID_A, now: FIXED_NOW,
  })
  // Second and third backups share the same parent set -> siblings (no CAS / no "latest" pointer upstream).
  const second = await api.backupProject({
    projectPath: info.root,
    config: { ...account, cloudBookId: BOOK, parentGenerationIds: [PARENT_A, PARENT_B] },
    disclosureConfirmed: true, operationId: OP_B, generationIdFactory: () => UUID_B, now: FIXED_NOW,
  })
  const third = await api.backupProject({
    projectPath: info.root,
    config: { ...account, cloudBookId: BOOK, parentGenerationIds: [PARENT_B, PARENT_A] },
    disclosureConfirmed: true, operationId: OP_C, generationIdFactory: () => UUID_C, now: FIXED_NOW,
  })
  assert.deepEqual(first.generation.parentGenerationIds, [PARENT_A])
  assert.deepEqual(second.generation.parentGenerationIds, [PARENT_A, PARENT_B])
  // Stored order is preserved (deduped, never sorted) even though sibling grouping ignores order.
  assert.deepEqual(third.generation.parentGenerationIds, [PARENT_B, PARENT_A])

  const listed = await api.listBackups({ config: account, cloudBookId: BOOK })
  const byId = id => listed.find(item => item.generationId === id)
  assert.deepEqual(listed.map(item => item.generationId).sort(), [UUID_A, UUID_B, UUID_C])
  assert.equal(byId(UUID_A).hasSibling, false)
  assert.deepEqual(byId(UUID_A).siblingGenerationIds, [])
  assert.equal(byId(UUID_B).hasSibling, true)
  assert.deepEqual(byId(UUID_B).siblingGenerationIds, [UUID_C])
  assert.equal(byId(UUID_C).hasSibling, true)
  assert.deepEqual(byId(UUID_C).siblingGenerationIds, [UUID_B])

  // Upstream retention rule: nothing is pruned — all 3 generations keep archive/manifest/completion and no DELETE is sent.
  for (const id of [UUID_A, UUID_B, UUID_C]) {
    for (const file of ['archive.ainovel', 'manifest.json', 'completion.json']) {
      assert.equal(dav.files.has(`/dav/books/${BOOK}/generations/${id}/${file}`), true, `${id}/${file}`)
    }
  }
  assert.equal(dav.deleteCalls, 0)
  assert.equal(dav.requests.filter(item => item.method === 'DELETE').length, 0)
  assert.equal(dav.requests.some(item => item.url.includes('latest')), false)
  // Listing verifies every archive by GET (content hash) through the real upstream service.
  assert.equal(dav.gets.filter(item => item.method === 'GET' && item.path.endsWith('/archive.ainovel')).length >= 3, true)

  // 404 on the generations collection means "new empty book" (list returns []).
  const missing = await api.listBackups({ config: account, cloudBookId: 'brand-new-book' })
  assert.deepEqual(missing, [])

  console.log(`[bench] 3 backups: sizes ${first.archiveByteSize}/${second.archiveByteSize}/${third.archiveByteSize} B; list ${listed.length} generations`)
})

test('binding-mode backup advances the writable binding with revision CAS, requires disclosure, and chains parents', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await project(base, '绑定书')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()

  const saved = api.saveCredential({ accountId, ...accountOf(dav) })
  assert.equal(saved.metadata.persistence, 'os-backed')
  const confirmed = api.confirmBinding({
    localProjectId: info.projectId,
    localEndpointAccountId: accountId,
    cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_A],
    expectedRevision: null,
  })
  assert.deepEqual(confirmed.binding, {
    localProjectId: info.projectId,
    cloudBookId: BOOK,
    localEndpointAccountId: accountId,
    lastSelectedParentGenerationIds: [PARENT_A],
    mode: 'writable',
    revision: 1,
  })
  const bindingFile = path.join(dataDir, 'cloud-backup-bindings.json')
  assert.deepEqual(readJson(bindingFile), { version: 1, bindings: [confirmed.binding] })

  // Disclosure confirmation is mandatory, and nothing is exported/uploaded/staged without it.
  await assert.rejects(() => api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    operationId: OP_A,
  }), expectCode('CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED'))
  assert.equal(dav.requests.length, 0)
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])

  const progress = []
  const first = await api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    disclosureConfirmed: true,
    operationId: OP_A,
    generationIdFactory: () => UUID_A,
    now: FIXED_NOW,
    onProgress: event => progress.push(event),
  })
  assert.equal(first.state, 'backup-complete')
  assert.equal(first.mode, 'binding')
  assert.equal(first.bindingSaved, true)
  assert.equal(first.bindingSaved && first.binding.revision, 2)
  assert.deepEqual(first.binding.lastSelectedParentGenerationIds, [UUID_A])
  assert.deepEqual(first.generation.parentGenerationIds, [PARENT_A])
  assert.equal(api.getBinding(info.projectId).revision, 2)
  assert.deepEqual(readJson(bindingFile).bindings[0].lastSelectedParentGenerationIds, [UUID_A])
  assert.deepEqual(progress.map(event => `${event.phase}${event.state ? `:${event.state}` : ''}`).filter((item, index, all) => {
    if (item.startsWith('export')) return false // export progress phases asserted separately
    return all.indexOf(item) === index
  }), ['staging', 'upload:start', 'upload:done', 'binding', 'cleanup', 'done:backup-complete'])
  assert.ok(progress.some(event => event.phase === 'export' && event.exportPhase === 'snapshot'))
  assert.ok(progress.some(event => event.phase === 'upload' && event.state === 'done' && event.generationId === UUID_A))

  const second = await api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    disclosureConfirmed: true,
    operationId: OP_B,
    generationIdFactory: () => UUID_B,
    now: FIXED_NOW,
  })
  assert.equal(second.state, 'backup-complete')
  assert.equal(second.binding.revision, 3)
  assert.deepEqual(second.binding.lastSelectedParentGenerationIds, [UUID_B])
  assert.deepEqual(second.generation.parentGenerationIds, [UUID_A], 'second backup chains the first generation as parent')
  assert.deepEqual(api.listBindings().map(item => item.revision), [3])

  // list via the stored credential id (the channel path)
  const listed = await api.listBackups({ accountId, cloudBookId: BOOK })
  assert.deepEqual(listed.map(item => item.generationId).sort(), [UUID_A, UUID_B])
  assert.deepEqual(listed.map(item => item.parentGenerationIds), listed[0].generationId === UUID_A ? [[PARENT_A], [UUID_A]] : [[PARENT_A], [UUID_A]])
  assert.equal(dav.deleteCalls, 0, 'old generation is retained, never deleted')
  assert.equal(api.getBackupView(info.projectId).state, 'configured')
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
})

test('binding changed during export aborts before upload with CLOUD_BACKUP_BINDING_CONFLICT', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await project(base, '冲突书')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  api.confirmBinding({
    localProjectId: info.projectId, localEndpointAccountId: accountId, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_A], expectedRevision: null,
  })
  // Simulate a concurrent rebind (revision 1 -> 2) while the export is running.
  const store = new api.CloudProjectBindingStore(dataDir)
  let rebound = false
  await assert.rejects(() => api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    disclosureConfirmed: true,
    operationId: OP_A,
    onProgress: event => {
      if (!rebound && event.phase === 'export' && event.exportPhase === 'snapshot') {
        rebound = true
        store.saveWritable({
          localProjectId: info.projectId, cloudBookId: BOOK, localEndpointAccountId: accountId,
          lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: 1,
        })
      }
    },
  }), expectCode('CLOUD_BACKUP_BINDING_CONFLICT'))
  assert.equal(rebound, true)
  assert.equal(dav.requests.length, 0, 'no network request (no MKCOL/PUT) after the binding conflict')
  assert.equal(api.getBinding(info.projectId).revision, 2)
  assert.deepEqual(api.getBinding(info.projectId).lastSelectedParentGenerationIds, [PARENT_B])
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
})

test('binding save conflict after a successful upload keeps the remote generation and reports binding-not-saved', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await project(base, '先传后冲突')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const accountId = randomUUID()
  api.saveCredential({ accountId, ...accountOf(dav) })
  api.confirmBinding({
    localProjectId: info.projectId, localEndpointAccountId: accountId, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_A], expectedRevision: null,
  })
  const store = new api.CloudProjectBindingStore(dataDir)
  let mutated = false
  const result = await api.backupProject({
    projectPath: info.root,
    localProjectId: info.projectId,
    disclosureConfirmed: true,
    operationId: OP_A,
    generationIdFactory: () => UUID_A,
    now: FIXED_NOW,
    onProgress: event => {
      // Upload finished; bump the binding revision before the core saves the advanced binding.
      if (!mutated && event.phase === 'upload' && event.state === 'done') {
        mutated = true
        store.saveWritable({
          localProjectId: info.projectId, cloudBookId: BOOK, localEndpointAccountId: accountId,
          lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: 1,
        })
      }
    },
  })
  assert.equal(mutated, true)
  assert.equal(result.state, 'binding-not-saved')
  assert.equal(result.bindingSaved, false)
  assert.equal(result.binding, null)
  assert.equal(result.generation.generationId, UUID_A)
  assert.equal(result.mode, 'binding')
  // Remote generation is complete and retained.
  const prefix = `/dav/books/${BOOK}/generations/${UUID_A}/`
  assert.equal(dav.files.has(`${prefix}archive.ainovel`), true)
  assert.equal(dav.files.has(`${prefix}manifest.json`), true)
  assert.equal(dav.files.has(`${prefix}completion.json`), true)
  // Local binding was NOT overwritten by the stale upload completion.
  const current = api.getBinding(info.projectId)
  assert.equal(current.revision, 2)
  assert.deepEqual(current.lastSelectedParentGenerationIds, [PARENT_B])
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
})
