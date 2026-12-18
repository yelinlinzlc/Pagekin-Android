// P2-14 local tests:
//   M-06  models.json apiKey at-rest encryption (`enc:v1:` + AES-256-GCM keystore), lazy legacy migration,
//         tamper/wrong-key fail-soft, keystore-unavailable fail-closed (no plaintext write, KEYSTORE_UNAVAILABLE)
//   M-05  model endpoint HTTPS/private-network policy (pure function + global fetch wrapper + channel rejection)
//   A-01  startup:get-state version gate injection (higher project.db user_version / project.json schema)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'
import {
  createAesGcmKeystore,
  MODEL_ENDPOINT_INSECURE,
  MODEL_ENDPOINT_INVALID,
  isAllowedModelEndpoint,
  evaluateModelEndpoint,
  detectStartupVersionGate,
  inspectProjectVersion,
  SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION,
  MODEL_CREDENTIAL_CIPHER_PREFIX,
  MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE,
} from '../dist/pagekin-host.mjs'
import { startMockServer } from '../../llm/support/mock-server.mjs'

const tempDirs = []
const runtimes = []
// Upstream app-data-locator keeps the global data root process-wide → one shared dataDir per test file.
const sharedDataDir = makeTempDataDir('pagekin-host-t12-')
tempDirs.push(sharedDataDir)
const state = { velaHome: null }

function makeRuntime(options) {
  const rt = createHostRuntime({ consoleWarnings: false, ...options })
  runtimes.push(rt)
  return rt
}
async function startRuntime(options) {
  const rt = makeRuntime(options)
  const client = createRendererClient(rt)
  await rt.start()
  if (!state.velaHome) {
    const home = rt.getPaths().velaHome
    if (home) state.velaHome = home
  }
  return { rt, client }
}
async function closeRuntime(rt) {
  if (!rt) return
  try { if (!rt.closed) await rt.close() } catch { /* ignore */ }
  const index = runtimes.indexOf(rt)
  if (index >= 0) runtimes.splice(index, 1)
}
after(async () => {
  for (const rt of runtimes.splice(0).reverse()) {
    try { if (!rt.closed) await rt.close() } catch { /* ignore */ }
  }
  for (const dir of tempDirs.splice(0)) rmDir(dir)
})

function modelsFilePath() {
  assert.ok(state.velaHome, 'global data root must be known')
  return path.join(state.velaHome, 'models.json')
}

function makeModel(overrides = {}) {
  return {
    id: 'p2-14-model',
    name: 'P2-14 模型',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'mock-writer',
    apiKey: 'sk-p2-14-secret-key',
    baseUrl: 'http://127.0.0.1:9/v1',
    temperature: 0.7,
    maxTokens: 2048,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// M-05 / SYS-03: pure endpoint policy
// ---------------------------------------------------------------------------
test('M-05/SYS-03 policy: https allowed; http only loopback/private/.local; public http rejected MODEL_ENDPOINT_INSECURE', () => {
  const allowed = [
    'http://127.0.0.1:11434',
    'http://localhost:8080',
    'http://192.168.1.50:11434',
    'http://10.0.0.5',
    'http://172.16.3.2',
    'http://172.31.255.254:11434/v1',
    'http://printer.local',
    'http://[::1]:11434',
    'http://[fc00::1]/v1',
    'http://[fd12:3456::1]/v1',
    'http://[fe80::1]/v1',
    'http://169.254.10.20:11434',
    'http://127.1.2.3:11434',
    'http://app.localhost:8080',
    'http://[::ffff:192.168.1.10]:11434',
    'https://example.com/v1',
    'https://8.8.8.8/v1',
    'https://api.openai.com/v1',
  ]
  for (const url of allowed) {
    assert.equal(isAllowedModelEndpoint(url), true, `${url} should be allowed`)
    assert.equal(evaluateModelEndpoint(url).allowed, true, url)
  }
  const rejected = [
    'http://example.com/v1',
    'http://8.8.8.8',
    'http://172.32.0.1',
    'http://172.15.0.1',
    'http://192.169.0.1',
    'http://127.0.0.1.evil.com',
    'http://localhost.evil.com',
    'http://172.16.0.1.evil.example',
    'http://[2001:4860:4860::8888]/',
    'http://0.0.0.0:11434',
    'http://[::ffff:8.8.8.8]/v1',
  ]
  for (const url of rejected) {
    assert.equal(isAllowedModelEndpoint(url), false, `${url} should be rejected`)
    const verdict = evaluateModelEndpoint(url)
    assert.equal(verdict.code, MODEL_ENDPOINT_INSECURE, url)
    assert.equal(verdict.allowed, false, url)
  }
  assert.equal(evaluateModelEndpoint('not a url').code, MODEL_ENDPOINT_INVALID)
  assert.equal(isAllowedModelEndpoint(''), false)
  // WHATWG URL normalizes decimal/hex loopback spellings before policy evaluation
  assert.equal(isAllowedModelEndpoint('http://2130706433:11434'), true)
  assert.equal(isAllowedModelEndpoint('http://0x7f000001:11434'), true)
  // non-http(s) schemes are not model HTTP endpoints (left to upstream/fetch)
  assert.equal(evaluateModelEndpoint('data:text/plain,hi').allowed, true)
})

// ---------------------------------------------------------------------------
// M-06: save encrypts, list/connection decrypts, restart works
// ---------------------------------------------------------------------------
test('M-06: llm:save-model writes enc:v1: ciphertext (no sk- plaintext); restart decrypts; list-models + mock connection use original key', async () => {
  const server = await startMockServer()
  let rt1 = null
  let rt2 = null
  try {
    const first = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt1 = first.rt
    const secret = 'sk-p2-14-roundtrip-secret-0001'
    const model = makeModel({ id: 'roundtrip-model', apiKey: secret, baseUrl: `${server.origin}/v1` })
    assert.deepEqual(await first.client.invoke('llm:save-model', model), { success: true })

    const file = modelsFilePath()
    const rawText = fs.readFileSync(file, 'utf8')
    assert.equal(rawText.includes(secret), false, 'models.json must not contain the plaintext apiKey')
    assert.equal(rawText.includes('sk-'), false, 'models.json must not contain sk- plaintext')
    const stored = JSON.parse(rawText)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].id, 'roundtrip-model')
    assert.equal(stored[0].apiKey.startsWith(MODEL_CREDENTIAL_CIPHER_PREFIX), true)
    const cipherBuf = Buffer.from(stored[0].apiKey.slice(MODEL_CREDENTIAL_CIPHER_PREFIX.length), 'base64')
    assert.equal(cipherBuf.subarray(0, 6).toString('utf8'), 'pkks1:', 'enc:v1: wraps the AES-256-GCM pkks1: keystore ciphertext')

    const listed = await first.client.invoke('llm:list-models')
    assert.equal(listed.length, 1)
    assert.equal(listed[0].apiKey, secret, 'llm:list-models decrypts for UI editing')

    server.reset()
    server.setScenario('slow')
    const connection = await first.client.invoke('llm:test-connection', listed[0])
    assert.equal(connection.success, true, JSON.stringify(connection))
    assert.equal(server.lastRequest().headers.authorization, `Bearer ${secret}`, 'outbound request carries decrypted plaintext key')

    const diag = rt1.getDiagnostics()
    assert.equal(JSON.stringify(diag).includes(secret), false, 'diagnostics must not leak the apiKey')
    assert.ok(diag.modelCredentials.encryptedKeys >= 1)
    assert.equal(diag.modelCredentials.decryptFailures, 0)
    assert.equal(diag.modelCredentials.keystoreAvailable, true)
    await closeRuntime(rt1)
    rt1 = null

    // Fresh runtime on the same dataDir + same keystore decrypts the existing ciphertext.
    const second = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt2 = second.rt
    const listed2 = await second.client.invoke('llm:list-models')
    assert.equal(listed2.length, 1)
    assert.equal(listed2[0].apiKey, secret)
    server.reset()
    server.setScenario('slow')
    const connection2 = await second.client.invoke('llm:test-connection', listed2[0])
    assert.equal(connection2.success, true, JSON.stringify(connection2))
    assert.equal(server.lastRequest().headers.authorization, `Bearer ${secret}`)
    const diag2 = rt2.getDiagnostics()
    assert.equal(diag2.modelCredentials.decryptFailures, 0)
    assert.deepEqual(diag2.hostErrors, [])
    assert.equal(JSON.stringify(diag2).includes(secret), false)
    await closeRuntime(rt2)
    rt2 = null
  } finally {
    if (rt1) await closeRuntime(rt1)
    if (rt2) await closeRuntime(rt2)
    await server.close()
  }
})

// ---------------------------------------------------------------------------
// M-06: legacy plaintext migration on startup
// ---------------------------------------------------------------------------
test('M-06: legacy plaintext models.json is lazily migrated on startup and still decrypts via llm:list-models', async () => {
  const legacySecret = 'sk-legacy-plaintext-migrate-0002'
  const legacyModel = makeModel({ id: 'legacy-model', apiKey: legacySecret, baseUrl: 'https://example.com/v1' })
  const file = modelsFilePath()
  fs.writeFileSync(file, JSON.stringify([legacyModel], null, 2))
  assert.ok(fs.readFileSync(file, 'utf8').includes(legacySecret))

  let rt = null
  try {
    const started = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = started.rt
    const rawText = fs.readFileSync(file, 'utf8')
    assert.equal(rawText.includes(legacySecret), false, 'startup migration must remove plaintext key from disk')
    const stored = JSON.parse(rawText)
    assert.equal(stored[0].id, 'legacy-model')
    assert.equal(stored[0].apiKey.startsWith(MODEL_CREDENTIAL_CIPHER_PREFIX), true)
    const listed = await started.client.invoke('llm:list-models')
    assert.equal(listed.length, 1)
    assert.equal(listed[0].apiKey, legacySecret)
    const diag = rt.getDiagnostics()
    assert.equal(diag.modelCredentials.migrated, true)
    assert.equal(diag.modelCredentials.decryptFailures, 0)
    assert.deepEqual(diag.hostErrors, [])
    await closeRuntime(rt)
    rt = null
  } finally {
    if (rt) await closeRuntime(rt)
  }
})

// ---------------------------------------------------------------------------
// M-06: tampered ciphertext / wrong master key fail-soft
// ---------------------------------------------------------------------------
test('M-06: tampered ciphertext and wrong master key fail-soft (apiKey empty + diagnostic, no crash, valid keys unaffected)', async () => {
  const validSecret = 'sk-valid-tamper-0003'
  const file = modelsFilePath()
  let rt = null
  try {
    // Produce a valid ciphertext fixture.
    const first = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = first.rt
    const validModel = makeModel({ id: 'valid-model', apiKey: validSecret, baseUrl: 'https://example.com/v1' })
    assert.deepEqual(await first.client.invoke('llm:save-model', validModel), { success: true })
    const validStored = JSON.parse(fs.readFileSync(file, 'utf8')).find((m) => m.id === 'valid-model')
    assert.ok(validStored && validStored.apiKey.startsWith(MODEL_CREDENTIAL_CIPHER_PREFIX))
    await closeRuntime(rt)
    rt = null

    const validCipher = validStored.apiKey
    const flipped = validCipher.slice(0, -4) + (validCipher.endsWith('AAAA') ? 'BBBB' : 'AAAA')
    const tampered = [
      { ...validStored },
      { ...validModel, id: 'tampered-flip', apiKey: flipped },
      { ...validModel, id: 'tampered-short', apiKey: 'enc:v1:AAAA' },
      { ...validModel, id: 'tampered-garbage', apiKey: 'enc:v1:not-base64-%%%' },
    ]
    fs.writeFileSync(file, JSON.stringify(tampered, null, 2))

    const second = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = second.rt
    const listed = await second.client.invoke('llm:list-models')
    assert.equal(listed.length, 4)
    assert.equal(listed.find((m) => m.id === 'valid-model').apiKey, validSecret, 'valid ciphertext still decrypts')
    for (const id of ['tampered-flip', 'tampered-short', 'tampered-garbage']) {
      assert.equal(listed.find((m) => m.id === id).apiKey, '', `${id} must fail-soft to an empty key`)
    }
    const diag = rt.getDiagnostics()
    assert.ok(diag.modelCredentials.decryptFailures >= 3, `decryptFailures=${diag.modelCredentials.decryptFailures}`)
    assert.ok(diag.hostErrors.some((e) => e.where === 'models.credentials.decrypt'))
    assert.equal(JSON.stringify(listed).includes('enc:v1:'), false, 'ciphertext must never be returned as a key')
    assert.equal(JSON.stringify(diag).includes('enc:v1:'), false, 'diagnostics must not leak ciphertext')
    await closeRuntime(rt)
    rt = null

    // Wrong master key: every ciphertext fails soft, file bytes are untouched (no destructive rewrite).
    const fileBefore = fs.readFileSync(file)
    const wrongKeystore = createAesGcmKeystore(randomBytes(32), 'wrong-test-key')
    const third = await startRuntime({ dataDir: sharedDataDir, keystore: wrongKeystore, testChannels: true })
    rt = third.rt
    const listedWrong = await third.client.invoke('llm:list-models')
    assert.equal(listedWrong.length, 4)
    assert.ok(listedWrong.every((m) => m.apiKey === ''), 'wrong master key cannot decrypt any key')
    const diagWrong = rt.getDiagnostics()
    assert.ok(diagWrong.modelCredentials.decryptFailures >= 4)
    assert.deepEqual(fs.readFileSync(file), fileBefore, 'wrong-key read must not rewrite models.json')
    await closeRuntime(rt)
    rt = null

    // Restore the test keystore: original file still decrypts the valid key (nothing was lost).
    fs.writeFileSync(file, JSON.stringify([validStored], null, 2))
    const fourth = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = fourth.rt
    const listedRestored = await fourth.client.invoke('llm:list-models')
    assert.equal(listedRestored.length, 1)
    assert.equal(listedRestored[0].apiKey, validSecret)
    await closeRuntime(rt)
    rt = null
  } finally {
    if (rt) await closeRuntime(rt)
  }
})

// ---------------------------------------------------------------------------
// M-06 + T1: keystore unavailable must not write plaintext
// ---------------------------------------------------------------------------
test('M-06/T1: keystore unavailable → llm:save-model returns KEYSTORE_UNAVAILABLE, no plaintext write; legacy plaintext stays readable & untouched', async () => {
  const file = modelsFilePath()
  const legacySecret = 'sk-legacy-no-keystore-0004'
  const legacyModel = makeModel({ id: 'legacy-no-ks', apiKey: legacySecret, baseUrl: 'https://example.com/v1' })
  const legacyRaw = JSON.stringify([legacyModel], null, 2)
  fs.writeFileSync(file, legacyRaw)
  let rt = null
  try {
    const started = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: false, testChannels: true })
    rt = started.rt
    const diag0 = rt.getDiagnostics()
    assert.equal(diag0.safeStorage.available, false)
    assert.equal(diag0.modelCredentials.keystoreAvailable, false)
    assert.ok(diag0.modelCredentials.legacyPlaintextKeys >= 1)
    assert.ok(diag0.hostErrors.some((e) => e.where === 'models.credentials.migrate' && /KEYSTORE_UNAVAILABLE/.test(e.message)))
    assert.equal(fs.readFileSync(file, 'utf8'), legacyRaw, 'no rewrite (and no plaintext write) when keystore is unavailable')

    // Legacy plaintext remains compatible for reading.
    const listed = await started.client.invoke('llm:list-models')
    assert.equal(listed.length, 1)
    assert.equal(listed[0].apiKey, legacySecret)

    // Saving a model with an apiKey fails explicitly and writes nothing.
    const newSecret = 'sk-should-never-hit-disk-0005'
    const saved = await started.client.invoke('llm:save-model', makeModel({ id: 'new-model-no-ks', apiKey: newSecret, baseUrl: 'https://example.com/v1' }))
    assert.equal(saved.success, false)
    assert.equal(saved.failure.code, MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE)
    const updated = await started.client.invoke('llm:save-model', makeModel({ id: 'legacy-no-ks', apiKey: 'sk-updated-no-ks-0006', baseUrl: 'https://example.com/v1' }))
    assert.equal(updated.success, false)
    assert.equal(updated.failure.code, MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE)

    const afterRaw = fs.readFileSync(file, 'utf8')
    assert.equal(afterRaw, legacyRaw, 'rejected saves must leave models.json byte-identical')
    assert.equal(afterRaw.includes(newSecret), false)
    assert.equal(afterRaw.includes('sk-updated-no-ks-0006'), false)
    await closeRuntime(rt)
    rt = null
  } finally {
    if (rt) await closeRuntime(rt)
  }
})

// ---------------------------------------------------------------------------
// M-05 / SYS-03: fetch wrapper + channel-level rejection
// ---------------------------------------------------------------------------
test('M-05/SYS-03: fetch policy blocks public http, allows localhost mock; llm:test-connection/discover-models reject with MODEL_ENDPOINT_INSECURE; fetch restored on close', async () => {
  const originalFetch = globalThis.fetch
  const server = await startMockServer()
  let rt = null
  try {
    const started = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = started.rt
    assert.notEqual(globalThis.fetch, originalFetch, 'fetch policy installed while runtime is active')

    // Direct fetch calls (used by every upstream model client: modelFetch / embedding / rerank / discovery).
    await assert.rejects(() => fetch('http://example.com/v1/models'), (error) => error.code === MODEL_ENDPOINT_INSECURE)
    await assert.rejects(() => fetch(new URL('http://8.8.8.8/v1/models')), (error) => error.code === MODEL_ENDPOINT_INSECURE)
    const localResponse = await fetch(`${server.origin}/v1/models`)
    assert.equal(localResponse.status, 200, 'loopback mock (127.0.0.1) stays reachable over http')
    await localResponse.text()

    // Local loopback mock model works end-to-end through the real upstream controller.
    server.reset()
    server.setScenario('slow')
    const localModel = makeModel({ id: 'endpoint-local', apiKey: 'sk-endpoint-test-0007', baseUrl: `${server.origin}/v1` })
    assert.deepEqual(await started.client.invoke('llm:save-model', localModel), { success: true })
    const connection = await started.client.invoke('llm:test-connection', localModel)
    assert.equal(connection.success, true, JSON.stringify(connection))

    server.reset()
    const insecureModel = makeModel({ id: 'endpoint-public', apiKey: 'sk-endpoint-test-0008', baseUrl: 'http://example.com/v1' })
    const connectionRejected = await started.client.invoke('llm:test-connection', insecureModel)
    assert.equal(connectionRejected.success, false)
    assert.equal(connectionRejected.failure.code, MODEL_ENDPOINT_INSECURE)
    const discoveryRejected = await started.client.invoke('llm:discover-models', insecureModel)
    assert.equal(discoveryRejected.success, false)
    assert.equal(discoveryRejected.reason, 'network')
    assert.equal(discoveryRejected.failure.code, MODEL_ENDPOINT_INSECURE)
    assert.equal(server.requests.length, 0, 'rejected endpoints must not reach any server')

    assert.equal(isAllowedModelEndpoint('https://example.com/v1'), true)
    await closeRuntime(rt)
    rt = null
    assert.equal(globalThis.fetch, originalFetch, 'fetch policy restored after runtime close')
  } finally {
    if (rt) await closeRuntime(rt)
    await server.close()
  }
})

// ---------------------------------------------------------------------------
// A-01: startup:get-state versionGate injection
// ---------------------------------------------------------------------------
test('A-01: startup:get-state injects versionGate for newer project.db/project.json without modifying data; normal/corrupt data yields no versionGate', async () => {
  let rt = null
  let client = null
  const fixtureRoot = path.join(sharedDataDir, 'vg-fixtures')
  const recentPath = path.join(state.velaHome, 'recent-projects.json')
  const futureInProjects = path.join(sharedDataDir, 'projects', 'future-in-projects')
  try {
    const started = await startRuntime({ dataDir: sharedDataDir, allowTestKeystore: true, testChannels: true })
    rt = started.rt
    client = started.client
    if (fs.existsSync(recentPath)) fs.rmSync(recentPath)
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
    fs.mkdirSync(fixtureRoot, { recursive: true })

    const normalState = await client.invoke('startup:get-state')
    assert.equal(normalState.state, 'ready')
    assert.equal(normalState.versionGate, undefined, 'normal startup must not carry versionGate')

    // Pure detector tolerates corrupt / missing recent inputs.
    assert.equal(detectStartupVersionGate({ recentProjects: '{bad', supportedSchema: 13 }), null)
    assert.equal(detectStartupVersionGate({ recentProjects: [{ name: 'x', path: path.join(sharedDataDir, 'missing') }], supportedSchema: 13 }), null)
    assert.equal(SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION, 1)

    // A normal current-version project is not flagged.
    const normal = rt.createProject({ name: '正常作品', parentDir: fixtureRoot })
    rt.closeProject()
    const recentEntry = (name, projectPath) => ({ name, path: projectPath, updatedAt: new Date().toISOString() })
    fs.writeFileSync(recentPath, JSON.stringify([recentEntry('正常作品', normal.projectPath)], null, 2))
    const normalReady = await client.invoke('startup:get-state')
    assert.equal(normalReady.state, 'ready')
    assert.equal(normalReady.versionGate, undefined)
    assert.equal(rt.getInfo().blockedCode, null)

    // 1) Higher PRAGMA user_version (99 > CURRENT_DESKTOP_SCHEMA_VERSION 13) → versionGate; data untouched.
    const manifestPath = path.join(normal.projectPath, '.ai-novel', 'project.json')
    const dbPath = path.join(normal.projectPath, '.ai-novel', 'project.db')
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA user_version = 99')
    db.close()
    const dbBytesBefore = fs.readFileSync(dbPath)
    const manifestBytesBefore = fs.readFileSync(manifestPath)
    const recentBytesBefore = fs.readFileSync(recentPath)
    const gatedDb = await client.invoke('startup:get-state')
    assert.equal(gatedDb.state, 'ready')
    assert.deepEqual(gatedDb.versionGate, { projectName: '正常作品' })
    assert.deepEqual(fs.readFileSync(dbPath), dbBytesBefore, 'version probe must not modify project.db')
    assert.deepEqual(fs.readFileSync(manifestPath), manifestBytesBefore)
    assert.deepEqual(fs.readFileSync(recentPath), recentBytesBefore)
    const recentList = await client.invoke('project:recent-list')
    assert.equal(recentList.length, 1)
    assert.equal(recentList[0].name, '正常作品')

    // Restore current schema → no gate again.
    const restoreDb = new DatabaseSync(dbPath)
    restoreDb.exec('PRAGMA user_version = 13')
    restoreDb.close()
    assert.equal((await client.invoke('startup:get-state')).versionGate, undefined)
    assert.equal(inspectProjectVersion(normal.projectPath, 13, '正常作品').newer, false)

    // 2) project.json manifest with higher schemaVersion / storageVersion → versionGate; manifest untouched.
    const futureDir = path.join(fixtureRoot, 'future-book')
    fs.mkdirSync(path.join(futureDir, '.ai-novel'), { recursive: true })
    const futureManifest = {
      schemaVersion: 2, kind: 'ai-novel-project', projectId: '11111111-1111-4111-8111-111111111111',
      createdAt: '2026-12-18T00:00:00.000Z', storageFormat: 'ai-novel', storageVersion: 2,
    }
    const futureManifestRaw = JSON.stringify(futureManifest, null, 2)
    const futureManifestPath = path.join(futureDir, '.ai-novel', 'project.json')
    fs.writeFileSync(futureManifestPath, futureManifestRaw)
    fs.writeFileSync(recentPath, JSON.stringify([recentEntry('未来之书', futureDir)], null, 2))
    const gatedManifest = await client.invoke('startup:get-state')
    assert.deepEqual(gatedManifest.versionGate, { projectName: '未来之书' })
    assert.equal(fs.readFileSync(futureManifestPath, 'utf8'), futureManifestRaw)
    assert.equal(inspectProjectVersion(futureDir, 13, 'x').newer, true)

    // storageVersion alone > 1 is also a newer-format signal.
    fs.writeFileSync(futureManifestPath, JSON.stringify({ ...futureManifest, schemaVersion: 1 }))
    assert.deepEqual((await client.invoke('startup:get-state')).versionGate, { projectName: '未来之书' })

    // 3) Corrupt project.json + non-SQLite project.db → no gate, startup still ready (fail-soft).
    const corruptDir = path.join(fixtureRoot, 'corrupt-book')
    fs.mkdirSync(path.join(corruptDir, '.ai-novel'), { recursive: true })
    fs.writeFileSync(path.join(corruptDir, '.ai-novel', 'project.json'), '{not json')
    fs.writeFileSync(path.join(corruptDir, '.ai-novel', 'project.db'), 'definitely not sqlite')
    fs.writeFileSync(recentPath, JSON.stringify([recentEntry('损坏作品', corruptDir)]))
    const corruptState = await client.invoke('startup:get-state')
    assert.equal(corruptState.state, 'ready')
    assert.equal(corruptState.versionGate, undefined)
    assert.equal(inspectProjectVersion(corruptDir, 13, '损坏作品').newer, false)

    // 4) Corrupt recent-projects.json itself → still ready, no throw, no gate.
    fs.writeFileSync(recentPath, '{corrupt')
    const corruptRecent = await client.invoke('startup:get-state')
    assert.equal(corruptRecent.state, 'ready')
    assert.equal(corruptRecent.versionGate, undefined)

    // 5) Fallback: projectsDir scan finds a newer project when recent list is empty.
    fs.writeFileSync(recentPath, '[]')
    fs.mkdirSync(path.join(futureInProjects, '.ai-novel'), { recursive: true })
    fs.writeFileSync(path.join(futureInProjects, '.ai-novel', 'project.json'), JSON.stringify(futureManifest))
    const scanned = await client.invoke('startup:get-state')
    assert.deepEqual(scanned.versionGate, { projectName: 'future-in-projects' })
    fs.rmSync(futureInProjects, { recursive: true, force: true })
    assert.equal((await client.invoke('startup:get-state')).versionGate, undefined)

    await closeRuntime(rt)
    rt = null
  } finally {
    if (rt) await closeRuntime(rt)
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
    fs.rmSync(futureInProjects, { recursive: true, force: true })
    try { if (fs.existsSync(recentPath)) fs.writeFileSync(recentPath, '[]\n') } catch { /* ignore */ }
  }
})
