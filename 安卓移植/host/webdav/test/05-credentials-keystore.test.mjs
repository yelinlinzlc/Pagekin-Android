import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  loadElectronShim,
  workspace,
  testKeystore,
  accountOf,
  expectCode,
  anyFileContains,
  listFiles,
  readJson,
  randomKey,
  randomUUID,
  UUID_A,
  BOOK,
} from './helpers.mjs'

const api = await loadApi()
const shim = await loadElectronShim()
const servers = []
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

const ENDPOINT = 'https://dav.example.test/books'
const NORMALIZED_ENDPOINT = 'https://dav.example.test/books/'

test('createAesGcmKeystore: AES-256-GCM roundtrip, pkks1 format, random IV, wrong key/tamper/truncation rejected', () => {
  assert.throws(() => api.createAesGcmKeystore(Buffer.alloc(31)), expectCode('PAGEKIN_KEYSTORE_KEY_MUST_BE_32_BYTES'))
  const key = randomKey()
  const ks = api.createAesGcmKeystore(key, 'unit_test_backend')
  assert.equal(ks.backend, 'unit_test_backend')
  assert.equal(ks.available, true)
  const plain = 's3cr3t-密码-🔑'
  const first = ks.encrypt(plain)
  const second = ks.encrypt(plain)
  assert.ok(Buffer.isBuffer(first))
  assert.equal(first.subarray(0, 6).toString('utf8'), api.AES_GCM_KEYSTORE_PREFIX)
  assert.equal(first.includes(Buffer.from(plain, 'utf8')), false)
  assert.equal(first.equals(second), false, 'fresh random 12-byte IV per encryption')
  assert.equal(first.length, 6 + 12 + 16 + Buffer.byteLength(plain, 'utf8'))
  assert.equal(ks.decrypt(first), plain)
  assert.equal(ks.decrypt(second), plain)
  // wrong key
  const wrong = api.createAesGcmKeystore(randomKey())
  assert.throws(() => wrong.decrypt(first))
  // tampered auth tag / ciphertext
  const tampered = Buffer.from(first)
  tampered[6 + 12] ^= 0x01
  assert.throws(() => ks.decrypt(tampered))
  const tamperedBody = Buffer.from(first)
  tamperedBody[tamperedBody.length - 1] ^= 0x01
  assert.throws(() => ks.decrypt(tamperedBody))
  // wrong prefix / truncated
  assert.throws(() => ks.decrypt(Buffer.from('not-pkks1-ciphertext')), expectCode('PAGEKIN_KEYSTORE_CIPHERTEXT_INVALID'))
  assert.throws(() => ks.decrypt(first.subarray(0, 20)), expectCode('PAGEKIN_KEYSTORE_CIPHERTEXT_INVALID'))
})

test('safeStorageFromKeystore adapts Buffer/Uint8Array/base64 outputs and honours available=false', () => {
  const { hooks } = testKeystore(api)
  const plain = 'adapter-secret'
  const asBuffer = api.safeStorageFromKeystore({ ...hooks, backend: undefined }, 'buf_backend')
  assert.equal(asBuffer.isEncryptionAvailable(), true)
  assert.equal(asBuffer.getSelectedStorageBackend(), 'buf_backend')
  assert.equal(asBuffer.decryptString(asBuffer.encryptString(plain)), plain)

  const asUint8 = api.safeStorageFromKeystore({ ...hooks, encrypt: text => new Uint8Array(hooks.encrypt(text)) })
  const encryptedBytes = asUint8.encryptString(plain)
  assert.ok(Buffer.isBuffer(encryptedBytes))
  assert.equal(asUint8.decryptString(encryptedBytes), plain)

  const asBase64 = api.safeStorageFromKeystore({ ...hooks, encrypt: text => hooks.encrypt(text).toString('base64') })
  assert.equal(asBase64.decryptString(asBase64.encryptString(plain)), plain)

  assert.throws(() => api.safeStorageFromKeystore({ ...hooks, encrypt: () => 123 }).encryptString(plain), TypeError)

  const unavailable = api.safeStorageFromKeystore({ ...hooks, available: false })
  assert.equal(unavailable.isEncryptionAvailable(), false)
  assert.throws(() => unavailable.encryptString(plain), expectCode('HOST_KEYSTORE_UNAVAILABLE'))
  assert.throws(() => unavailable.decryptString(Buffer.alloc(4)), expectCode('HOST_KEYSTORE_UNAVAILABLE'))
})

test('credentials are encrypted at rest via injected keystore, survive restart, and never contain plaintext', async () => {
  const dataDir = workspace()
  const key = randomKey()
  const firstHooks = api.createAesGcmKeystore(key, 'test_keystore_aes256gcm_random_key')
  const state = api.configureWebdavHost({ dataDir, keystore: firstHooks })
  assert.equal(state.keystoreSource, 'injected')
  assert.equal(state.keystoreBackend, 'test_keystore_aes256gcm_random_key')

  const accountId = randomUUID()
  const secret = 'never-write-this-plaintext-密码-🔑'
  const saved = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret })
  assert.deepEqual(saved, {
    metadata: { accountId, endpoint: NORMALIZED_ENDPOINT, username: 'author', persistence: 'os-backed' },
  })
  const file = path.join(dataDir, 'cloud-backup-credentials.json')
  const raw = fs.readFileSync(file, 'utf8')
  assert.equal(raw.includes(secret), false)
  assert.equal(raw.includes('never-write-this-plaintext'), false)
  const doc = readJson(file)
  assert.deepEqual(Object.keys(doc), ['version', 'accounts'])
  assert.equal(doc.version, 1)
  assert.deepEqual(Object.keys(doc.accounts[0]).sort(), ['accountId', 'encryptedSecretBase64', 'endpoint', 'username'])
  const ciphertext = Buffer.from(doc.accounts[0].encryptedSecretBase64, 'base64')
  assert.equal(ciphertext.subarray(0, 6).toString('utf8'), 'pkks1:')
  assert.equal(ciphertext.includes(Buffer.from(secret, 'utf8')), false)
  assert.deepEqual(firstHooks.decrypt(ciphertext), secret, 'secret decrypts with the injected keystore key')

  // Re-saving with the same secret produces a different ciphertext (fresh IV) and still only one account.
  const again = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret })
  assert.equal(again.warning, undefined)
  const docAgain = readJson(file)
  assert.equal(docAgain.accounts.length, 1)
  assert.notEqual(docAgain.accounts[0].encryptedSecretBase64, doc.accounts[0].encryptedSecretBase64)
  assert.equal(api.resolveCredential(accountId).secret, secret)

  // Simulated restart: brand new host + new keystore object with the same cached master key reads the secret.
  const restarted = api.configureWebdavHost({ dataDir, keystore: api.createAesGcmKeystore(key) })
  assert.equal(restarted.configured, true)
  const resolved = api.resolveCredential(accountId)
  assert.equal(resolved.secret, secret)
  assert.deepEqual(resolved.metadata, saved.metadata)
  assert.equal(resolved.warning, undefined)
  assert.deepEqual(api.listCredentials(), [saved.metadata])
  assert.equal(JSON.stringify(api.listCredentials()).includes('encryptedSecret'), false)
  assert.equal(JSON.stringify(api.listCredentials()).includes(secret), false)

  // Rotation replaces in place; the old secret disappears from disk.
  const rotated = 'rotated-secret-第二版'
  api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author-2', secret: rotated })
  assert.equal(api.listCredentials().length, 1)
  assert.equal(api.resolveCredential(accountId).secret, rotated)
  assert.equal(api.resolveCredential(accountId).metadata.username, 'author-2')
  const rawRotated = fs.readFileSync(file, 'utf8')
  assert.equal(rawRotated.includes(secret), false)
  assert.equal(rawRotated.includes(rotated), false)
})

test('wrong master key or tampered ciphertext fails soft (secret:null + warning) and leaves the file untouched', () => {
  const dataDir = workspace()
  const key = randomKey()
  const accountId = randomUUID()
  const secret = 'persistent-secret-value'
  api.configureWebdavHost({ dataDir, keystore: api.createAesGcmKeystore(key) })
  api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret })
  const file = path.join(dataDir, 'cloud-backup-credentials.json')
  const originalBytes = fs.readFileSync(file)

  // Wrong key ("wrong password" / lost master key): resolve returns metadata + secret null + session-only warning.
  api.configureWebdavHost({ dataDir, keystore: api.createAesGcmKeystore(randomKey()) })
  const resolved = api.resolveCredential(accountId)
  assert.deepEqual(resolved, {
    metadata: { accountId, endpoint: NORMALIZED_ENDPOINT, username: 'author', persistence: 'os-backed' },
    secret: null,
    warning: 'CLOUD_CREDENTIAL_SESSION_ONLY',
  })
  assert.equal(JSON.stringify(resolved).includes('encryptedSecret'), false)
  assert.equal(JSON.stringify(resolved).includes(secret), false)
  assert.deepEqual(fs.readFileSync(file), originalBytes)
  // Metadata still listed; view-style consumers see os-backed but without a secret.
  assert.deepEqual(api.listCredentials().map(item => item.accountId), [accountId])

  // Tampered ciphertext (flip one byte inside the base64 payload, keeping valid base64): same fail-soft result.
  api.configureWebdavHost({ dataDir, keystore: api.createAesGcmKeystore(key) })
  const doc = readJson(file)
  const cipher = Buffer.from(doc.accounts[0].encryptedSecretBase64, 'base64')
  cipher[cipher.length - 2] ^= 0x40
  doc.accounts[0].encryptedSecretBase64 = cipher.toString('base64')
  fs.writeFileSync(file, JSON.stringify(doc, null, 2))
  const beforeTamperedRead = fs.readFileSync(file)
  const tampered = api.resolveCredential(accountId)
  assert.equal(tampered.secret, null)
  assert.equal(tampered.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(tampered.metadata.persistence, 'os-backed')
  assert.deepEqual(fs.readFileSync(file), beforeTamperedRead, 'tampered file is preserved for inspection, never overwritten')

  // A keychain that throws on decrypt also fails soft (secret null, warning).
  api.configureWebdavHost({
    dataDir,
    keystore: { ...api.createAesGcmKeystore(key), decrypt() { throw new Error('keychain locked') } },
  })
  assert.equal(api.resolveCredential(accountId).secret, null)
  assert.equal(api.resolveCredential(accountId).warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
})

test('invalid credential documents fail closed and are preserved byte-for-byte', () => {
  for (const invalid of [
    '{not-json',
    JSON.stringify({ version: 2, accounts: [] }),
    JSON.stringify({ version: 1, accounts: [{ accountId: randomUUID(), endpoint: NORMALIZED_ENDPOINT, username: 'author', secret: 'plaintext' }] }),
    JSON.stringify({ version: 1, accounts: [{ accountId: randomUUID(), endpoint: NORMALIZED_ENDPOINT, username: 'author', encryptedSecretBase64: '!!!not-base64!!!' }] }),
  ]) {
    const dataDir = workspace()
    const file = path.join(dataDir, 'cloud-backup-credentials.json')
    fs.writeFileSync(file, invalid)
    api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
    assert.throws(() => api.listCredentials(), expectCode('CLOUD_CREDENTIAL_STORE_INVALID'))
    assert.throws(() => api.resolveCredential(randomUUID()), expectCode('CLOUD_CREDENTIAL_STORE_INVALID'))
    assert.throws(() => api.saveCredential({ endpoint: ENDPOINT, username: 'author', secret: 'new-secret' }), expectCode('CLOUD_CREDENTIAL_STORE_INVALID'))
    assert.throws(() => api.clearCredential(randomUUID()), expectCode('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED'))
    assert.equal(fs.readFileSync(file, 'utf8'), invalid)
  }
})

test('unavailable keystore falls back to session-only; secrets stay in memory and are never written to disk', () => {
  const dataDir = workspace()
  const file = path.join(dataDir, 'cloud-backup-credentials.json')
  const hooks = testKeystore(api).hooks
  const accountId = randomUUID()
  api.configureWebdavHost({ dataDir, keystore: { ...hooks, available: false } })
  const saved = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'session-only-secret' })
  assert.equal(saved.metadata.persistence, 'session-only')
  assert.equal(saved.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(fs.existsSync(file), false)
  assert.equal(api.resolveCredential(accountId).secret, 'session-only-secret')
  assert.equal(api.resolveCredential(accountId).warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.deepEqual(api.listCredentials(), [saved.metadata])
  // No files at all were written under dataDir.
  assert.deepEqual(listFiles(dataDir), [])

  // Session rotation after an older persistent secret existed removes the old persistent record.
  const dataDir2 = workspace()
  api.configureWebdavHost({ dataDir: dataDir2, keystore: hooks })
  api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'old-persistent-secret' })
  const file2 = path.join(dataDir2, 'cloud-backup-credentials.json')
  assert.equal(fs.existsSync(file2), true)
  api.configureWebdavHost({ dataDir: dataDir2, keystore: { ...hooks, available: false } })
  const session = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'new-session-secret' })
  assert.equal(session.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(api.resolveCredential(accountId).secret, 'new-session-secret')
  assert.equal(readJson(file2).accounts.length, 0)
  const raw2 = fs.readFileSync(file2, 'utf8')
  assert.equal(raw2.includes('old-persistent-secret') || raw2.includes('new-session-secret'), false)
  // Restart with working keystore: old persistent secret is gone for good.
  api.configureWebdavHost({ dataDir: dataDir2, keystore: hooks })
  assert.equal(api.resolveCredential(accountId), null)
})

test('electron-shim safeStorage fallback path: refuses insecure plaintext fallback and accepts host keystore hooks', () => {
  const dataDir = workspace()
  const file = path.join(dataDir, 'cloud-backup-credentials.json')
  const accountId = randomUUID()

  // Shim configured with insecure dev fallback only (no real keystore hooks): upstream store must NOT persist.
  shim.resetHostForTests()
  shim.configureHost({ dataDir: workspace(), allowInsecureSafeStorageFallback: true })
  assert.equal(shim.safeStorage.isEncryptionAvailable(), true, 'shim thinks insecure fallback is available')
  const state = api.configureWebdavHost({ dataDir })
  assert.equal(state.keystoreSource, 'electron-shim')
  const fallback = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'insecure-fallback-secret' })
  assert.equal(fallback.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(fallback.metadata.persistence, 'session-only')
  assert.equal(fs.existsSync(file), false, 'insecure base64 fallback must never reach cloud-backup-credentials.json')
  assert.equal(api.resolveCredential(accountId).secret, 'insecure-fallback-secret')

  // Production-style: host/entry configures shim keystore hooks (sync encrypted/decrypt) before configure.
  const key = randomKey()
  const keys = api.createAesGcmKeystore(key, 'android_keystore')
  shim.configureHost({
    keystoreEncrypt: plain => keys.encrypt(plain),
    keystoreDecrypt: buf => keys.decrypt(buf),
    keystoreBackend: 'android_keystore',
    keystoreAvailable: true,
    allowInsecureSafeStorageFallback: false,
  })
  const configured = api.configureWebdavHost({ dataDir: workspace() })
  const dir2 = configured.dataDir
  assert.equal(configured.keystoreSource, 'electron-shim')
  assert.equal(configured.keystoreBackend, 'android_keystore')
  const persisted = api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'via-shim-hooks' })
  assert.equal(persisted.metadata.persistence, 'os-backed')
  assert.equal(persisted.warning, undefined)
  const file2 = path.join(dir2, 'cloud-backup-credentials.json')
  assert.equal(JSON.parse(fs.readFileSync(file2, 'utf8')).accounts[0].encryptedSecretBase64.startsWith('cGtrczE6'), true, 'base64 starts with pkks1:')
  assert.equal(api.resolveCredential(accountId).secret, 'via-shim-hooks')
  // Restart without injected keystore: shim hooks still decrypt the persisted secret.
  api.configureWebdavHost({ dataDir: dir2 })
  assert.equal(api.resolveCredential(accountId).secret, 'via-shim-hooks')
  shim.configureHost({ keystoreEncrypt: undefined, keystoreDecrypt: undefined, allowInsecureSafeStorageFallback: undefined })
})

test('clearCredential marks bindings unconfigured before removing the secret; no plaintext leaks to logs or disk', async () => {
  const dataDir = workspace()
  const dav = await startMockWebDav({ password: 'log-scan-secret-密码' })
  servers.push(dav)
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  const accountId = randomUUID()
  const projectId = randomUUID()
  const secret = 'log-scan-secret-密码'
  api.saveCredential({ accountId, endpoint: dav.baseUrl, username: 'writer', secret })
  api.confirmBinding({
    localProjectId: projectId, localEndpointAccountId: accountId, cloudBookId: BOOK,
    lastSelectedParentGenerationIds: [], expectedRevision: null,
  })
  assert.equal(api.getBackupView(projectId).state, 'configured')

  // Capture console output while exercising success + failure paths with the secret in play.
  const logged = []
  const original = { log: console.log, warn: console.warn, error: console.error, info: console.info }
  console.log = (...args) => logged.push(args)
  console.warn = (...args) => logged.push(args)
  console.error = (...args) => logged.push(args)
  console.info = (...args) => logged.push(args)
  try {
    dav.password = 'other-password'
    const failure = await api.connect({ endpoint: dav.baseUrl, username: 'writer', secret }).then(() => null, error => error)
    assert.equal(failure.code, 'CLOUD_BACKUP_AUTH_FAILED')
    // Wrong endpoint with embedded credentials must not echo the URL or password.
    const endpointFailure = await api.connect({ endpoint: 'http://writer:pw@example.com/dav/', username: 'writer', secret }).then(() => null, error => error)
    assert.equal(endpointFailure.code, 'CLOUD_BACKUP_ENDPOINT_INVALID')
    assert.equal(api.listCredentials().length, 1)
    assert.equal(api.resolveCredential(accountId).secret, secret)
  } finally {
    Object.assign(console, original)
  }
  const loggedText = JSON.stringify(logged)
  assert.equal(loggedText.includes(secret), false, 'no secret in console output')
  assert.equal(loggedText.includes(encodeURIComponent(secret)), false)
  // Whole dataDir scan: credential file, bindings file, staging — no plaintext secret bytes anywhere.
  assert.deepEqual(anyFileContains(dataDir, secret), [])
  assert.deepEqual(anyFileContains(dataDir, Buffer.from(secret, 'utf8').toString('base64')), [])

  // clearCredential: mark bindings unconfigured first (revision bumps 1 -> 2), then remove credential.
  const cleared = api.clearCredential(accountId)
  assert.deepEqual(cleared, { state: 'unconfigured', cleared: true, affectedBindings: 1 })
  assert.equal(api.resolveCredential(accountId), null)
  assert.deepEqual(api.listCredentials(), [])
  const binding = api.getBinding(projectId)
  assert.equal(binding.mode, 'unconfigured')
  assert.equal(binding.revision, 2)
  assert.deepEqual(binding.lastSelectedParentGenerationIds, [])
  assert.equal(api.getBackupView(projectId).state, 'unconfigured')
  assert.deepEqual(readJson(path.join(dataDir, 'cloud-backup-credentials.json')).accounts, [])
  assert.equal(api.clearCredential(accountId).cleared, false)
  assert.equal(api.clearCredential(accountId).affectedBindings, 0)

  // Binding store failure during clear: credential must stay intact (mark-first ordering).
  const dataDir2 = workspace()
  api.configureWebdavHost({ dataDir: dataDir2, keystore: testKeystore(api).hooks })
  api.saveCredential({ accountId, endpoint: ENDPOINT, username: 'author', secret: 'keep-me-secret' })
  fs.writeFileSync(path.join(dataDir2, 'cloud-backup-bindings.json'), '{broken-json')
  assert.throws(() => api.clearCredential(accountId), expectCode('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED'))
  assert.equal(api.resolveCredential(accountId).secret, 'keep-me-secret', 'credential was not cleared when binding update failed')
  assert.equal(fs.readFileSync(path.join(dataDir2, 'cloud-backup-bindings.json'), 'utf8'), '{broken-json')
  assert.equal(fs.readFileSync(path.join(dataDir2, 'cloud-backup-credentials.json'), 'utf8').includes('keep-me-secret'), false)
})
