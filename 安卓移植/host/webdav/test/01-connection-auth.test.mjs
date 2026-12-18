import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { MockWebDavServer, startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  workspace,
  testKeystore,
  accountOf,
  expectCode,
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

function configure(dataDir, keys = testKeystore(api), extra = {}) {
  return api.configureWebdavHost({ dataDir, keystore: keys.hooks, ...extra })
}

test('host starts unconfigured; persistence APIs fail closed and testConnection still works', async () => {
  const dav = await server()
  assert.equal(api.getWebdavHostState().configured, false)
  assert.throws(() => api.listCredentials(), expectCode('WEBDAV_HOST_NOT_CONFIGURED'))
  await assert.rejects(() => api.connect({ endpoint: dav.baseUrl, username: 'writer', secret: 'x' }),
    expectCode('WEBDAV_HOST_NOT_CONFIGURED'))
  // testConnection does not need a configured dataDir and sends exactly one PROPFIND Depth:0 with Basic auth.
  assert.deepEqual(await api.testConnection(accountOf(dav)), { connected: true })
  assert.equal(dav.requests.length, 1)
  const request = dav.requests[0]
  assert.equal(request.method, 'PROPFIND')
  assert.equal(request.url, '/dav/')
  assert.equal(request.headers.depth, '0')
  assert.equal(request.headers.accept, 'application/xml')
  assert.equal(request.headers.authorization, `Basic ${Buffer.from('writer:loopback-secret').toString('base64')}`)
})

test('testConnection maps 401/403 to WEBDAV_AUTH, 404 to WEBDAV_NOT_FOUND, 500 to WEBDAV_NETWORK', async () => {
  const dav = await server()
  await assert.rejects(() => api.testConnection(accountOf(dav, { secret: 'wrong-password' })), error => {
    assert.ok(error instanceof api.WebDavBackupError)
    assert.equal(error.code, 'WEBDAV_AUTH')
    assert.equal(error.message, 'WEBDAV_AUTH')
    assert.equal(JSON.stringify(error.message).includes('wrong-password'), false)
    return true
  })
  dav.forbidden = true
  await assert.rejects(() => api.testConnection(accountOf(dav)), expectCode('WEBDAV_AUTH'))
  dav.forbidden = false
  dav.statusOverride = { PROPFIND: 404 }
  await assert.rejects(() => api.testConnection(accountOf(dav)), expectCode('WEBDAV_NOT_FOUND'))
  dav.statusOverride = { PROPFIND: 500 }
  await assert.rejects(() => api.testConnection(accountOf(dav)), expectCode('WEBDAV_NETWORK'))
  dav.statusOverride = {}
})

test('testConnection reports unreachable servers and timeouts as WEBDAV_NETWORK', async () => {
  // Unreachable: bind then immediately close so the loopback port refuses connections.
  const closed = new MockWebDavServer()
  await closed.start()
  const deadUrl = closed.baseUrl
  await closed.stop()
  const started = performance.now()
  await assert.rejects(() => api.testConnection({ endpoint: deadUrl, username: 'writer', secret: 'loopback-secret' }),
    expectCode('WEBDAV_NETWORK'))
  assert.ok(performance.now() - started < 5000)

  // Timeout: configured host service timeoutMs applies to metadata requests.
  const dav = await server()
  dav.delayByMethod = { PROPFIND: 600 }
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, timeoutMs: 120 })
  const timedStart = performance.now()
  await assert.rejects(() => api.testConnection(accountOf(dav)), expectCode('WEBDAV_NETWORK'))
  const elapsed = performance.now() - timedStart
  assert.ok(elapsed >= 80 && elapsed < 3000, `timeout elapsed ${elapsed}ms`)
})

test('testConnection rejects malformed endpoints and credentials as WEBDAV_INPUT_INVALID without networking', async () => {
  const dav = await server()
  for (const bad of [
    { endpoint: 'http://example.com/dav/', username: 'writer', secret: 'x' },
    { endpoint: 'ftp://127.0.0.1/dav/', username: 'writer', secret: 'x' },
    { endpoint: `http://writer:pw@127.0.0.1:${dav.port}/dav/`, username: 'writer', secret: 'x' },
    { endpoint: `${dav.baseUrl}?token=1`, username: 'writer', secret: 'x' },
    { endpoint: 'not a url', username: 'writer', secret: 'x' },
    { endpoint: dav.baseUrl, username: '', secret: 'x' },
    { endpoint: dav.baseUrl, username: 'writer' },
    { endpoint: dav.baseUrl, username: 'writer\t', secret: 'x' },
    { endpoint: dav.baseUrl, username: 'writer', secret: 'x\u0007' },
    null,
  ]) {
    await assert.rejects(() => api.testConnection(bad), expectCode('WEBDAV_INPUT_INVALID'))
  }
  assert.equal(dav.requests.length, 0)
})

test('connect validates endpoint first, never saves after a failed check, and persists only encrypted secrets', async () => {
  const secret = 'correct-horse-battery-staple-密码'
  const dav = await server({ password: secret })
  const dataDir = workspace()
  const keys = testKeystore(api)
  const state = configure(dataDir, keys)
  assert.equal(state.configured, true)
  assert.equal(state.dataDir, path.resolve(dataDir))
  assert.equal(state.keystoreSource, 'injected')
  assert.equal(state.archiveSource, 'bundled')
  const credFile = path.join(dataDir, 'cloud-backup-credentials.json')

  // Endpoint validation mirrors upstream (#702): invalid endpoint → CLOUD_BACKUP_ENDPOINT_INVALID, no request.
  for (const endpoint of ['http://dav.example.test/root/', 'dav.example.test/root', `${dav.baseUrl}?token=1`,
    `http://writer:pw@127.0.0.1:${dav.port}/dav/`]) {
    await assert.rejects(() => api.connect({ endpoint, username: 'writer', secret: 'top-secret' }),
      expectCode('CLOUD_BACKUP_ENDPOINT_INVALID'))
  }
  assert.equal(dav.requests.length, 0)

  // Control character in pasted password → credential invalid (not endpoint invalid), no request.
  await assert.rejects(() => api.connect({ endpoint: dav.baseUrl, username: 'writer', secret: 'top-secret\t' }),
    expectCode('CLOUD_BACKUP_CREDENTIAL_INVALID'))
  assert.equal(dav.requests.length, 0)

  // Failed auth: nothing persisted, result/error never contains the secret.
  dav.password = secret
  dav.authEnabled = true
  await assert.rejects(() => api.connect({ endpoint: dav.baseUrl, username: 'writer', secret: 'top-secret-wrong' }),
    expectCode('CLOUD_BACKUP_AUTH_FAILED'))
  assert.equal(fs.existsSync(credFile), false)
  assert.deepEqual(api.listCredentials(), [])
  const requestsBeforeSuccess = dav.requests.length

  // Success: connection is checked BEFORE saving; only renderer-safe metadata returned.
  const accountId = randomUUID()
  const result = await api.connect({ accountId, endpoint: `  ${dav.baseUrl}  `, username: 'writer', secret })
  assert.deepEqual(result, {
    state: 'connected',
    account: { accountId, endpoint: dav.baseUrl, username: 'writer', persistence: 'os-backed' },
  })
  assert.equal(JSON.stringify(result).includes(secret), false)
  assert.equal(dav.requests.length, requestsBeforeSuccess + 1)
  assert.equal(dav.requests.at(-1).method, 'PROPFIND')

  const raw = fs.readFileSync(credFile, 'utf8')
  assert.equal(raw.includes(secret), false)
  const doc = JSON.parse(raw)
  assert.deepEqual(Object.keys(doc), ['version', 'accounts'])
  assert.equal(doc.version, 1)
  assert.equal(doc.accounts.length, 1)
  assert.deepEqual(Object.keys(doc.accounts[0]).sort(), ['accountId', 'encryptedSecretBase64', 'endpoint', 'username'])
  assert.equal(doc.accounts[0].endpoint, dav.baseUrl)
  assert.equal(doc.accounts[0].username, 'writer')
  assert.match(doc.accounts[0].encryptedSecretBase64, /^[A-Za-z0-9+/]+={0,2}$/u)
  assert.equal(Buffer.from(doc.accounts[0].encryptedSecretBase64, 'base64').subarray(0, 6).toString('utf8'), 'pkks1:')

  const resolved = api.resolveCredential(accountId)
  assert.equal(resolved.secret, secret)
  assert.deepEqual(resolved.metadata, result.account)
  assert.deepEqual(JSON.parse(JSON.stringify(api.listCredentials())), [result.account])

  // Rotation replaces the secret in place (still encrypted, old secret gone).
  const rotatedSecret = 'rotated-secret-第二版'
  dav.password = rotatedSecret
  const rotated = await api.connect({ accountId, endpoint: dav.baseUrl, username: 'writer', secret: rotatedSecret })
  assert.deepEqual(rotated.account, result.account)
  assert.equal(api.listCredentials().length, 1)
  assert.equal(api.resolveCredential(accountId).secret, rotatedSecret)
  const rotatedRaw = fs.readFileSync(credFile, 'utf8')
  assert.equal(rotatedRaw.includes(secret), false)
  assert.equal(rotatedRaw.includes(rotatedSecret), false)
})

test('connect degrades to session-only when the keystore is unavailable and never writes plaintext', async () => {
  const dav = await server()
  const dataDir = workspace()
  const keys = testKeystore(api)
  const credFile = path.join(dataDir, 'cloud-backup-credentials.json')

  // Session 1: keystore unavailable → session-only credential (memory only).
  configure(dataDir, { key: keys.key, hooks: { ...keys.hooks, available: false } })
  const accountId = randomUUID()
  dav.password = 'session-secret'
  const saved = await api.connect({ accountId, endpoint: dav.baseUrl, username: 'writer', secret: 'session-secret' })
  assert.equal(saved.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(saved.account.persistence, 'session-only')
  assert.equal(fs.existsSync(credFile), false)
  assert.deepEqual(api.resolveCredential(accountId).secret, 'session-secret')
  assert.equal(api.resolveCredential(accountId).warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')

  // Session 2 ("restart"): new host state with a working keystore → nothing persisted, memory secret gone.
  configure(dataDir, keys)
  assert.equal(api.resolveCredential(accountId), null)
  assert.deepEqual(api.listCredentials(), [])

  // Encrypt throwing → also session-only, nothing written.
  configure(dataDir, { key: keys.key, hooks: { ...keys.hooks, encrypt() { throw new Error('keychain locked') } } })
  dav.password = 'session-secret-2'
  const second = await api.connect({ accountId, endpoint: dav.baseUrl, username: 'writer', secret: 'session-secret-2' })
  assert.equal(second.warning, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(fs.existsSync(credFile), false)
})
