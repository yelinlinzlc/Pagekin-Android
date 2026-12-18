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
  treeFingerprint,
  listFiles,
  readJson,
  UUID_A,
  UUID_B,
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
async function server(options) {
  const dav = await startMockWebDav(options)
  servers.push(dav)
  return dav
}
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

const SESSION = (info) => ({ projectId: info.projectId, leaseId: 'lease-a', projectPath: info.root })

test('CloudProjectBindingStore semantics via host wrappers: CAS revisions, validation, rotation retirement, view states, persistence', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const dav = await server()
  const generatedBook = '55555555-5555-4555-8555-555555555555'
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks, idFactory: () => generatedBook })
  const accountA = randomUUID()
  const accountB = randomUUID()
  const project1 = randomUUID()
  const project2 = randomUUID()
  const bindingFile = path.join(dataDir, 'cloud-backup-bindings.json')

  // Empty store
  assert.equal(api.getBinding(project1), null)
  assert.deepEqual(api.listBindings(), [])
  assert.deepEqual(api.getBackupView(project1), { state: 'unconfigured', binding: null, account: null })

  // confirmBinding requires a resolvable credential first
  await assert.rejects(async () => api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  }), expectCode('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE'))
  assert.throws(() => api.confirmBinding({
    localProjectId: 'not-a-uuid', localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  }), expectCode('CLOUD_BACKUP_INPUT_INVALID'))

  api.saveCredential({ accountId: accountA, ...accountOf(dav) })
  api.saveCredential({ accountId: accountB, ...accountOf(dav) })

  // Invalid cloud book id -> CLOUD_BACKUP_BOOK_ID_INVALID (upstream #702 message mapping)
  for (const cloudBookId of ['我的书', '../outside', '-leading-symbol', 'has space']) {
    assert.throws(() => api.confirmBinding({
      localProjectId: project1, localEndpointAccountId: accountA, cloudBookId,
      lastSelectedParentGenerationIds: [], expectedRevision: null,
    }), expectCode('CLOUD_BACKUP_BOOK_ID_INVALID'), cloudBookId)
  }
  // Omitted cloudBookId gets a generated UUID; duplicate parents are deduped keeping first order.
  const first = api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA,
    lastSelectedParentGenerationIds: [PARENT_A, PARENT_A, PARENT_B], expectedRevision: null,
  })
  assert.deepEqual(first, {
    binding: {
      localProjectId: project1, cloudBookId: generatedBook, localEndpointAccountId: accountA,
      lastSelectedParentGenerationIds: [PARENT_A, PARENT_B], mode: 'writable', revision: 1,
    },
  })
  assert.deepEqual(readJson(bindingFile), { version: 1, bindings: [first.binding] })

  // CAS update with expectedRevision 1 -> revision 2; stale expectedRevision 1 -> CLOUD_BACKUP_BINDING_CONFLICT (file untouched).
  const second = api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: 1,
  })
  assert.equal(second.binding.revision, 2)
  assert.equal(second.binding.cloudBookId, BOOK)
  const beforeConflict = fs.readFileSync(bindingFile)
  assert.throws(() => api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: ['stale'], expectedRevision: 1,
  }), expectCode('CLOUD_BACKUP_BINDING_CONFLICT'))
  assert.deepEqual(fs.readFileSync(bindingFile), beforeConflict)
  // Type vs store validation precedence mirrors upstream: string revision -> INPUT_INVALID, numeric 0 -> store -> BOOK_ID_INVALID.
  assert.throws(() => api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: '1',
  }), expectCode('CLOUD_BACKUP_INPUT_INVALID'))
  assert.throws(() => api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: 0,
  }), expectCode('CLOUD_BACKUP_BOOK_ID_INVALID'))

  // Second project also bound to account A.
  const p2 = api.confirmBinding({
    localProjectId: project2, localEndpointAccountId: accountA, cloudBookId: 'cloud-book-b',
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  })
  assert.equal(p2.binding.revision, 1)
  // View: configured with binding + account metadata.
  assert.deepEqual(api.getBackupView(project1), { state: 'configured', binding: second.binding, account: api.resolveCredential(accountA).metadata })

  // Rotate project1 from A -> B while project2 still uses A: A's credential must be retained.
  const rotated = api.confirmBinding({
    localProjectId: project1, localEndpointAccountId: accountB, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: 2,
  })
  assert.equal(rotated.binding.revision, 3)
  assert.equal(rotated.binding.localEndpointAccountId, accountB)
  assert.equal(rotated.staleCredentialRetained, undefined)
  assert.ok(api.resolveCredential(accountA)?.secret, 'account A retained while another project references it')
  // Rotate project2 A -> B: now A is unreferenced and its credential is retired automatically.
  const p2Rotated = api.confirmBinding({
    localProjectId: project2, localEndpointAccountId: accountB, cloudBookId: 'cloud-book-b',
    lastSelectedParentGenerationIds: [], expectedRevision: 1,
  })
  assert.equal(p2Rotated.binding.revision, 2)
  assert.equal(api.resolveCredential(accountA), null, 'unreferenced previous credential cleared after rotation')
  assert.deepEqual(api.listCredentials().map(item => item.accountId), [accountB])

  // Restart: bindings survive, view stays configured with persisted credential.
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks, idFactory: () => generatedBook })
  // (New keystore has a different random key -> secret cannot be decrypted: view is unconfigured but keeps history.)
  const afterRestart = api.getBackupView(project1)
  assert.equal(afterRestart.state, 'unconfigured')
  assert.deepEqual(afterRestart.binding, rotated.binding)
  assert.equal(afterRestart.account.accountId, accountB)
  assert.equal(afterRestart.account.persistence, 'os-backed')

  // Origin-readonly binding (restored copies get a fresh project id) is stored as mode=origin-readonly.
  const project3 = randomUUID()
  const originOnly = new api.CloudProjectBindingStore(dataDir).saveOriginReadonly({
    localProjectId: project3, cloudBookId: 'cloud-book-c', localEndpointAccountId: accountB,
    lastSelectedParentGenerationIds: [UUID_A],
  })
  assert.equal(originOnly.mode, 'origin-readonly')
  assert.deepEqual(api.getBinding(project3), originOnly)

  // removeDeletedProjectBinding removes only the confirmed deleted project.
  assert.equal(api.removeDeletedProjectBinding(project2), true)
  assert.equal(api.getBinding(project2), null)
  assert.notEqual(api.getBinding(project1), null)
  assert.equal(api.removeDeletedProjectBinding(project2), false)
})

test('channel facade: 8 cloud-backup:* channels end-to-end with controller-compatible envelopes', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const project1 = await createFixtureProject(path.join(base, 'projects'), '通道书')
  const project2 = await createFixtureProject(path.join(base, 'projects'), '第二本')
  const dav = await server()
  const keys = testKeystore(api)
  const progressEvents = []
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })

  const asserted = []
  const restored = []
  const grants = new Map()
  const knownProjects = new Map()
  let failRecent = false
  const options = {
    assertProjectSession: async session => {
      asserted.push(session)
      if (session.leaseId !== 'lease-a') throw new api.CloudBackupHostError('CLOUD_BACKUP_INPUT_INVALID')
      const project = [project1, project2].find(item => item.projectId === session.projectId)
      if (project) return { projectId: project.projectId, rootPath: project.root }
      const restoredRoot = knownProjects.get(session.projectId)
      if (restoredRoot) return { projectId: session.projectId, rootPath: restoredRoot }
      throw new api.CloudBackupHostError('CLOUD_BACKUP_INPUT_INVALID')
    },
    resolveRestoreTarget: async request => {
      const target = grants.get(request.targetGrantId)
      if (!target) throw new Error('grant not found')
      grants.delete(request.targetGrantId)
      return target
    },
    onRestoredProject: async ({ receipt, request }) => {
      if (failRecent) throw new Error('recent list locked')
      knownProjects.set(receipt.targetProjectId, receipt.targetProjectRoot)
      restored.push({ targetProjectId: receipt.targetProjectId, targetProjectRoot: receipt.targetProjectRoot, grantId: request.targetGrantId })
    },
    onProgress: event => progressEvents.push(event),
  }
  const handlers = api.createCloudBackupChannelHandlers(options)
  assert.deepEqual(Object.keys(handlers).sort(), [...api.CLOUD_BACKUP_CHANNEL_NAMES].sort())
  assert.equal(api.CLOUD_BACKUP_CHANNEL_NAMES.length, 8)
  const ipcRegistered = []
  api.registerCloudBackupHostChannels({ handle: (channel, fn) => ipcRegistered.push(channel) }, options)
  assert.deepEqual(ipcRegistered.sort(), [...api.CLOUD_BACKUP_CHANNEL_NAMES].sort())

  const invoke = (channel, argument, event = { sender: { id: 1 } }) => handlers[channel](event, argument)
  const session1 = SESSION(project1)
  const session2 = SESSION(project2)

  // ---- view: unconfigured before binding
  const view0 = await invoke('cloud-backup:view', session1)
  assert.deepEqual(view0, { success: true, state: 'unconfigured', binding: null, account: null })
  // invalid session shape -> INPUT_INVALID without operationId
  assert.deepEqual(await invoke('cloud-backup:view', { projectId: project1.projectId, projectPath: project1.root }),
    { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' } })
  // wrong lease rejected by host callback
  assert.deepEqual(await invoke('cloud-backup:view', { ...session1, leaseId: 'other-lease' }),
    { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' } })

  // ---- connect: validation errors, failed auth leaves nothing behind, success saves encrypted
  for (const endpoint of ['http://dav.example.test/root/', 'dav.example.test', `${dav.baseUrl}?token=1`]) {
    const result = await invoke('cloud-backup:connect', { endpoint, username: 'writer', secret: 'top-secret' })
    assert.equal(result.errorCode, 'CLOUD_BACKUP_ENDPOINT_INVALID')
    assert.equal(JSON.stringify(result).includes('top-secret'), false)
  }
  const tabResult = await invoke('cloud-backup:connect', { endpoint: dav.baseUrl, username: 'writer', secret: 'top-secret\t' })
  assert.equal(tabResult.errorCode, 'CLOUD_BACKUP_CREDENTIAL_INVALID')
  assert.equal(dav.requests.length, 0)
  const badAuth = await invoke('cloud-backup:connect', { endpoint: dav.baseUrl, username: 'writer', secret: 'wrong-secret' })
  assert.deepEqual(badAuth, { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_AUTH_FAILED', failure: { code: 'CLOUD_BACKUP_AUTH_FAILED' } })
  assert.deepEqual(api.listCredentials(), [])

  const accountA = randomUUID()
  const secret = 'loopback-secret'
  const connected = await invoke('cloud-backup:connect', { accountId: accountA, endpoint: dav.baseUrl, username: 'writer', secret })
  assert.deepEqual(connected, {
    success: true, state: 'connected',
    account: { accountId: accountA, endpoint: dav.baseUrl, username: 'writer', persistence: 'os-backed' },
  })
  assert.equal(JSON.stringify(connected).includes(secret), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'cloud-backup-credentials.json')), true)

  // ---- confirm-binding: credential required, invalid book id, generated book id, CAS conflict
  const noCred = await invoke('cloud-backup:confirm-binding', {
    projectSession: session1, localEndpointAccountId: randomUUID(), cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  })
  assert.equal(noCred.errorCode, 'CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')
  const badBook = await invoke('cloud-backup:confirm-binding', {
    projectSession: session1, localEndpointAccountId: accountA, cloudBookId: '我的书',
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  })
  assert.equal(badBook.errorCode, 'CLOUD_BACKUP_BOOK_ID_INVALID')
  const boundGen = await invoke('cloud-backup:confirm-binding', {
    projectSession: session1, localEndpointAccountId: accountA,
    lastSelectedParentGenerationIds: [PARENT_A], expectedRevision: null,
  })
  assert.equal(boundGen.success, true)
  assert.equal(boundGen.state, 'configured')
  assert.match(boundGen.binding.cloudBookId, /^[0-9a-f-]{36}$/u)
  assert.equal(boundGen.binding.mode, 'writable')
  assert.equal(boundGen.binding.revision, 1)
  const rebound = await invoke('cloud-backup:confirm-binding', {
    projectSession: session1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_A], expectedRevision: 1,
  })
  assert.equal(rebound.binding.revision, 2)
  assert.equal(rebound.binding.cloudBookId, BOOK)
  const staleBind = await invoke('cloud-backup:confirm-binding', {
    projectSession: session1, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: 1,
  })
  assert.deepEqual(staleBind, { success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BINDING_CONFLICT', failure: { code: 'CLOUD_BACKUP_BINDING_CONFLICT' } })
  const view1 = await invoke('cloud-backup:view', session1)
  assert.deepEqual(view1, {
    success: true, state: 'configured', binding: rebound.binding,
    account: { accountId: accountA, endpoint: dav.baseUrl, username: 'writer', persistence: 'os-backed' },
  })

  // ---- backup: invalid ids / disclosure / not configured / read-only, then success
  dav.requests.length = 0 // ignore connect PROPFINDs above
  assert.deepEqual(await invoke('cloud-backup:backup', null), {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' },
  })
  assert.deepEqual(await invoke('cloud-backup:backup', { operationId: 'not-a-uuid', projectSession: session1, disclosureConfirmed: true }), {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' },
  })
  // session2 has no binding -> NOT_CONFIGURED
  const notConfigured = await invoke('cloud-backup:backup', { operationId: OP_C, projectSession: session2, disclosureConfirmed: true })
  assert.equal(notConfigured.errorCode, 'CLOUD_BACKUP_NOT_CONFIGURED')
  assert.equal(notConfigured.operationId, OP_C)
  // disclosure must be explicit true
  const noDisclosure = await invoke('cloud-backup:backup', { operationId: OP_A, projectSession: session1, disclosureConfirmed: false })
  assert.deepEqual(noDisclosure, {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED',
    failure: { code: 'CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED' }, operationId: OP_A,
  })
  assert.equal(dav.requests.length, 0, 'no network traffic before disclosure')

  // Success: assertProjectSession is called twice (before export + after export), binding advances 2 -> 3.
  asserted.length = 0
  progressEvents.length = 0
  const backedUp = await invoke('cloud-backup:backup', { operationId: OP_A, projectSession: session1, disclosureConfirmed: true })
  assert.equal(asserted.length, 2)
  assert.equal(backedUp.success, true)
  assert.equal(backedUp.state, 'backup-complete')
  assert.equal(backedUp.operationId, OP_A)
  assert.equal(backedUp.bindingSaved, true)
  assert.equal(backedUp.binding.revision, 3)
  assert.deepEqual(backedUp.binding.lastSelectedParentGenerationIds, [backedUp.generation.generationId])
  assert.deepEqual(backedUp.generation.parentGenerationIds, [PARENT_A])
  assert.equal(backedUp.generation.cloudBookId, BOOK)
  assert.equal(typeof backedUp.backupPoint, 'string')
  assert.ok(progressEvents.some(event => event.scope === 'backup' && event.phase === 'upload' && event.state === 'done'))
  assert.equal(progressEvents.at(-1).phase, 'done')
  assert.equal(JSON.stringify(backedUp).includes(secret), false)

  // ---- list
  const listed = await invoke('cloud-backup:list', { localEndpointAccountId: accountA, cloudBookId: BOOK })
  assert.equal(listed.success, true)
  assert.equal(listed.state, 'listed')
  assert.deepEqual(listed.generations.map(item => item.generationId), [backedUp.generation.generationId])
  const badListBook = await invoke('cloud-backup:list', { localEndpointAccountId: accountA, cloudBookId: '我的书' })
  assert.equal(badListBook.errorCode, 'CLOUD_BACKUP_BOOK_ID_INVALID')
  const badListCred = await invoke('cloud-backup:list', { localEndpointAccountId: 'missing', cloudBookId: BOOK })
  assert.equal(badListCred.errorCode, 'CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')

  // ---- restore-copy: grants only, raw renderer path ignored, recent registration, origin-readonly binding
  for (const bad of [
    { operationId: OP_B, localEndpointAccountId: accountA, cloudBookId: BOOK, generationId: backedUp.generation.generationId },
    { operationId: OP_B, localEndpointAccountId: accountA, cloudBookId: BOOK, generationId: backedUp.generation.generationId, targetGrantId: 'forged-grant', targetProjectRoot: path.join(base, 'attacker-copy') },
  ]) {
    const refused = await invoke('cloud-backup:restore-copy', bad)
    assert.deepEqual(refused, {
      success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID',
      failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' }, operationId: OP_B,
    })
  }
  assert.equal(fs.existsSync(path.join(base, 'attacker-copy')), false)
  // handlers without a resolver refuse restore-copy even with a grant id
  const noResolver = api.createCloudBackupChannelHandlers()
  const refusedNoResolver = await noResolver['cloud-backup:restore-copy'](null, {
    operationId: OP_B, localEndpointAccountId: accountA, cloudBookId: BOOK,
    generationId: backedUp.generation.generationId, targetGrantId: 'grant-1',
  })
  assert.equal(refusedNoResolver.errorCode, 'CLOUD_BACKUP_INPUT_INVALID')

  const originalBefore = treeFingerprint(project1.root)
  const target1 = path.join(base, 'channel-restore-1')
  grants.set('grant-1', target1)
  restored.length = 0
  const restoreCopy = await invoke('cloud-backup:restore-copy', {
    operationId: OP_B, localEndpointAccountId: accountA, cloudBookId: BOOK,
    generationId: backedUp.generation.generationId, targetGrantId: 'grant-1',
    targetProjectRoot: path.join(base, 'attacker-copy'), // must be ignored
  }, { sender: { id: 7 } })
  assert.equal(restoreCopy.success, true)
  assert.equal(restoreCopy.state, 'restore-complete')
  assert.equal(restoreCopy.operationId, OP_B)
  assert.equal(restoreCopy.receipt.targetProjectRoot, target1)
  assert.equal(restoreCopy.receipt.originProjectId, project1.projectId)
  assert.notEqual(restoreCopy.receipt.targetProjectId, project1.projectId)
  assert.equal(restoreCopy.bindingSaved, true)
  assert.deepEqual(restoreCopy.binding, {
    localProjectId: restoreCopy.receipt.targetProjectId,
    cloudBookId: BOOK,
    localEndpointAccountId: accountA,
    lastSelectedParentGenerationIds: [backedUp.generation.generationId],
    mode: 'origin-readonly',
    revision: 1,
  })
  assert.equal(restoreCopy.recentProjectUpdated, true)
  assert.deepEqual(restored, [{
    targetProjectId: restoreCopy.receipt.targetProjectId, targetProjectRoot: target1, grantId: 'grant-1',
  }])
  assert.equal(fs.existsSync(path.join(target1, '.ai-novel', 'project.json')), true)
  assert.equal(fs.existsSync(path.join(base, 'attacker-copy')), false)
  assert.deepEqual(treeFingerprint(project1.root), originalBefore, 'origin project untouched by restore-copy')
  assert.equal(fs.existsSync(path.join(dataDir, 'cloud-backup-staging')), true)
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])

  // Restored copy is origin-readonly: view shows it without upgrading, backup against it is refused.
  const restoredView = await invoke('cloud-backup:view', { projectId: restoreCopy.receipt.targetProjectId, leaseId: 'lease-a', projectPath: target1 })
  assert.equal(restoredView.success, true)
  assert.equal(restoredView.binding.mode, 'origin-readonly')
  assert.equal(restoredView.account.persistence, 'os-backed')
  dav.requests.length = 0
  const readonlyBackup = await invoke('cloud-backup:backup', {
    operationId: OP_C, projectSession: { projectId: restoreCopy.receipt.targetProjectId, leaseId: 'lease-a', projectPath: target1 }, disclosureConfirmed: true,
  })
  assert.equal(readonlyBackup.success, false)
  assert.equal(readonlyBackup.errorCode, 'CLOUD_BACKUP_BINDING_READ_ONLY')
  assert.equal(readonlyBackup.operationId, OP_C)
  assert.equal(dav.requests.length, 0, 'no export/upload for an origin-readonly restored copy')
  assert.equal(api.getBinding(restoreCopy.receipt.targetProjectId).mode, 'origin-readonly', 'view/backup never upgrade origin-readonly')

  // Second restore where recent-project registration throws: still success, recentProjectUpdated false.
  const target2 = path.join(base, 'channel-restore-2')
  grants.set('grant-2', target2)
  failRecent = true
  const restore2 = await invoke('cloud-backup:restore-copy', {
    operationId: OP_C, localEndpointAccountId: accountA, cloudBookId: BOOK,
    generationId: backedUp.generation.generationId, targetGrantId: 'grant-2',
  })
  failRecent = false
  assert.equal(restore2.success, true)
  assert.equal(restore2.state, 'restore-complete')
  assert.equal(restore2.recentProjectUpdated, false)

  // ---- cancel: invalid id, active operation, unknown id
  assert.deepEqual(await invoke('cloud-backup:cancel', 'not-a-uuid'), {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_INPUT_INVALID', failure: { code: 'CLOUD_BACKUP_INPUT_INVALID' },
  })
  assert.deepEqual(await invoke('cloud-backup:cancel', OP_C), { success: true, cancelled: false })
  let cancelInside = null
  const cancelHandlers = api.createCloudBackupChannelHandlers({
    ...options,
    onProgress: event => {
      progressEvents.push(event)
      if (event.phase === 'export' && event.exportPhase === 'snapshot' && cancelInside === null) {
        cancelInside = handlers['cloud-backup:cancel'](null, OP_A)
      }
    },
  })
  const cancelled = await cancelHandlers['cloud-backup:backup'](null, { operationId: OP_A, projectSession: session1, disclosureConfirmed: true })
  assert.deepEqual(await cancelInside, { success: true, cancelled: true })
  assert.deepEqual(cancelled, {
    success: false, state: 'cancelled', errorCode: 'CLOUD_BACKUP_CANCELLED',
    failure: { code: 'CLOUD_BACKUP_CANCELLED' }, operationId: OP_A,
  })
  assert.deepEqual(await invoke('cloud-backup:cancel', OP_A), { success: true, cancelled: false })

  // ---- clear-credential: marks bindings unconfigured BEFORE clearing, returns affected count
  const cleared = await invoke('cloud-backup:clear-credential', accountA)
  assert.equal(cleared.success, true)
  assert.equal(cleared.state, 'unconfigured')
  assert.ok(cleared.affectedBindings >= 2, `affectedBindings=${cleared.affectedBindings}`)
  assert.deepEqual(api.listCredentials(), [])
  const viewAfter = await invoke('cloud-backup:view', session1)
  assert.equal(viewAfter.success, true)
  assert.equal(viewAfter.state, 'unconfigured')
  assert.equal(viewAfter.binding.mode, 'unconfigured')
  assert.equal(viewAfter.account, null)
  // clear-credential with empty id -> INPUT_INVALID
  assert.equal((await invoke('cloud-backup:clear-credential', '')).errorCode, 'CLOUD_BACKUP_INPUT_INVALID')
})

test('channel facade: binding-rebind during export, credential cleared during download, damaged generation, progress', async () => {
  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const project = await createFixtureProject(path.join(base, 'projects'), '边界书')
  const dav = await server()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const session = SESSION(project)
  const accountA = randomUUID()
  api.saveCredential({ accountId: accountA, ...accountOf(dav) })
  api.confirmBinding({
    localProjectId: project.projectId, localEndpointAccountId: accountA, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [PARENT_A], expectedRevision: null,
  })
  const handlers = api.createCloudBackupChannelHandlers({ onRestoredProject: async () => {} })
  const invoke = (channel, argument) => handlers[channel](null, argument)

  // Binding mutated while export is in flight -> BINDING_CONFLICT, no upload.
  const store = new api.CloudProjectBindingStore(dataDir)
  let mutated = false
  const conflict = await invoke('cloud-backup:backup', {
    operationId: OP_A, projectSession: session, disclosureConfirmed: true,
    onProgress: undefined,
  })
  // (First backup succeeds and produces a generation to restore later.)
  assert.equal(conflict.success, true)
  const generationId = conflict.generation.generationId

  // Mutate during export via host config onProgress.
  let mutateOnce = true
  api.configureWebdavHost({
    dataDir, keystore: keys.hooks,
    onProgress: event => {
      if (mutateOnce && event.phase === 'export' && event.exportPhase === 'snapshot') {
        mutateOnce = false
        mutated = true
        store.saveWritable({
          localProjectId: project.projectId, cloudBookId: BOOK, localEndpointAccountId: accountA,
          lastSelectedParentGenerationIds: [PARENT_B], expectedRevision: conflict.binding.revision,
        })
      }
    },
  })
  dav.requests.length = 0
  const changed = await invoke('cloud-backup:backup', { operationId: OP_B, projectSession: session, disclosureConfirmed: true })
  assert.equal(mutated, true)
  assert.deepEqual(changed, {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_BINDING_CONFLICT',
    failure: { code: 'CLOUD_BACKUP_BINDING_CONFLICT' }, operationId: OP_B,
  })
  assert.equal(dav.requests.length, 0)
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])

  // Credential cleared mid-restore (after download): restore succeeds but origin-readonly binding is not saved.
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  const target = path.join(base, 'cleared-during-restore')
  const grants = new Map([['grant-clear', target]])
  const clearHandlers = api.createCloudBackupChannelHandlers({
    resolveRestoreTarget: async request => grants.get(request.targetGrantId),
    onRestoredProject: async () => {},
    onProgress: event => {
      if (event.phase === 'download' && event.state === 'done') api.clearCredential(accountA)
    },
  })
  const cleared = await clearHandlers['cloud-backup:restore-copy'](null, {
    operationId: OP_C, localEndpointAccountId: accountA, cloudBookId: BOOK, generationId, targetGrantId: 'grant-clear',
  })
  assert.equal(cleared.success, true, JSON.stringify(cleared))
  assert.equal(cleared.state, 'binding-not-saved')
  assert.equal(cleared.bindingSaved, false)
  assert.equal(cleared.binding, null)
  assert.equal(cleared.recentProjectUpdated, true)
  assert.equal(fs.existsSync(path.join(target, '.ai-novel', 'project.json')), true)
  assert.equal(api.getBinding(cleared.receipt.targetProjectId), null)

  // Damaged remote generation -> CLOUD_BACKUP_GENERATION_DAMAGED envelope with operationId.
  api.saveCredential({ accountId: accountA, ...accountOf(dav) })
  const archivePath = `/dav/books/${BOOK}/generations/${generationId}/archive.ainovel`
  const bytes = dav.files.get(archivePath)
  dav.files.set(archivePath, Buffer.concat([bytes.subarray(0, -1), Buffer.from([bytes[bytes.length - 1] ^ 0xff])]))
  const damagedTarget = path.join(base, 'damaged-target')
  const damagedHandlers = api.createCloudBackupChannelHandlers({
    resolveRestoreTarget: async () => damagedTarget,
    onRestoredProject: async () => {},
  })
  const damaged = await damagedHandlers['cloud-backup:restore-copy'](null, {
    operationId: OP_B, localEndpointAccountId: accountA, cloudBookId: BOOK, generationId, targetGrantId: 'g',
  })
  assert.deepEqual(damaged, {
    success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_GENERATION_DAMAGED',
    failure: { code: 'CLOUD_BACKUP_GENERATION_DAMAGED' }, operationId: OP_B,
  })
  assert.equal(fs.existsSync(damagedTarget), false)
  assert.deepEqual(listFiles(path.join(dataDir, 'cloud-backup-staging')), [])
})
