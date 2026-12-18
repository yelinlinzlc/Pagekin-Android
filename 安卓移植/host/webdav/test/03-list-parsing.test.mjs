import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  workspace,
  testKeystore,
  accountOf,
  expectCode,
  sha256,
  UUID_A,
  UUID_B,
  UUID_C,
  UUID_D,
  BOOK,
  PARENT_A,
  PARENT_B,
} from './helpers.mjs'

const api = await loadApi()
const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const GEN_BYTES = Buffer.from('合成归档\u0000正文与头像-列表解析测试', 'utf8')
const servers = []
async function server(options) {
  const dav = await startMockWebDav(options)
  servers.push(dav)
  return dav
}
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

async function append(dav, generationId, options = {}) {
  const bytes = options.bytes ?? GEN_BYTES
  const dir = workspace('pk-webdav-src-')
  const file = path.join(dir, 'source.ainovel')
  fs.writeFileSync(file, bytes)
  const service = new api.WebDavBackupService({
    generationIdFactory: () => generationId,
    now: () => new Date('2026-12-18T11:00:00.000Z'),
  })
  return service.appendGeneration({
    account: accountOf(dav),
    cloudBookId: options.book ?? BOOK,
    archivePath: file,
    originProjectId: PROJECT_ID,
    portableSnapshotGeneration: options.snapshot ?? 'portable-snapshot-a',
    parentGenerationIds: options.parents ?? [PARENT_A],
  })
}

test('listBackups parses PROPFIND Depth:1 XML, verifies completion/manifest/archive, and groups siblings', async () => {
  const dav = await server()
  const dataDir = workspace()
  const keys = testKeystore(api)
  api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  await append(dav, UUID_A, { parents: [PARENT_A, PARENT_B], bytes: Buffer.concat([GEN_BYTES, Buffer.from('-A')]) })
  await append(dav, UUID_B, { parents: [PARENT_B, PARENT_A], bytes: Buffer.concat([GEN_BYTES, Buffer.from('-B')]) })
  await append(dav, UUID_C, { parents: [], snapshot: 'portable-snapshot-c' })
  // Incomplete generation: archive + manifest stored, completion.json never written -> must be ignored.
  const partial = `/dav/books/${BOOK}/generations/${UUID_D}/`
  dav.collections.add(partial)
  dav.files.set(`${partial}archive.ainovel`, Buffer.from('partial'))
  dav.files.set(`${partial}manifest.json`, Buffer.from('{}'))
  dav.requests.length = 0
  dav.gets.length = 0

  const listed = await api.listBackups({ config: accountOf(dav), cloudBookId: BOOK })
  const byId = Object.fromEntries(listed.map(item => [item.generationId, item]))
  assert.deepEqual(Object.keys(byId).sort(), [UUID_A, UUID_B, UUID_C])
  assert.deepEqual(byId[UUID_A], {
    cloudBookId: BOOK,
    generationId: UUID_A,
    parentGenerationIds: [PARENT_A, PARENT_B],
    createdAt: '2026-12-18T11:00:00.000Z',
    originProjectId: PROJECT_ID,
    portableSnapshotGeneration: 'portable-snapshot-a',
    archiveSha256: sha256(Buffer.concat([GEN_BYTES, Buffer.from('-A')])),
    archiveByteSize: GEN_BYTES.length + 2,
    hasSibling: true,
    siblingGenerationIds: [UUID_B],
  })
  assert.deepEqual(byId[UUID_B].parentGenerationIds, [PARENT_B, PARENT_A], 'stored parent order is preserved')
  assert.deepEqual(byId[UUID_B].siblingGenerationIds, [UUID_A])
  assert.equal(byId[UUID_C].hasSibling, false)
  assert.deepEqual(byId[UUID_C].siblingGenerationIds, [])
  assert.equal(byId[UUID_C].portableSnapshotGeneration, 'portable-snapshot-c')

  // PROPFIND Depth:1 on the generations collection, with Basic auth.
  const propfinds = dav.requestsOf('PROPFIND')
  assert.equal(propfinds.length, 1)
  assert.equal(propfinds[0].path, `/dav/books/${BOOK}/generations`)
  assert.equal(propfinds[0].headers.depth, '1')
  assert.equal(propfinds[0].headers.accept, 'application/xml')
  assert.equal(propfinds[0].headers.authorization, `Basic ${Buffer.from('writer:loopback-secret').toString('base64')}`)
  // Per-generation verification: completion.json, manifest.json, archive.ainovel (GET + SHA-256), and an extra
  // completion.json GET for the incomplete generation.
  const fetched = dav.gets.map(item => item.path)
  for (const id of [UUID_A, UUID_B, UUID_C]) {
    const prefix = `/dav/books/${BOOK}/generations/${id}/`
    assert.ok(fetched.includes(`${prefix}completion.json`), `${id} completion fetched`)
    assert.ok(fetched.includes(`${prefix}manifest.json`), `${id} manifest fetched`)
    assert.ok(fetched.includes(`${prefix}archive.ainovel`), `${id} archive fetched for content hash`)
  }
  assert.ok(fetched.includes(`${partial}completion.json`))
  assert.equal(fetched.includes(`${partial}archive.ainovel`), false, 'incomplete generation archive never downloaded')
})

test('listBackups accepts same-origin absolute generation hrefs inside the configured root', async () => {
  const dav = await server()
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  await append(dav, UUID_A)
  dav.propfindBody = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response>`
    + `<d:href>${dav.baseUrl}books/${BOOK}/generations/${UUID_A}/</d:href></d:response>`
    + `<d:response><d:href>/dav/books/${BOOK}/generations/</d:href></d:response></d:multistatus>`
  const listed = await api.listBackups({ config: accountOf(dav), cloudBookId: BOOK })
  assert.deepEqual(listed.map(item => item.generationId), [UUID_A])
})

test('listBackups skips generations whose archive/manifest/completion is damaged or incomplete', async () => {
  const dav = await server()
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  await append(dav, UUID_A)
  await append(dav, UUID_B, { parents: [] })
  await append(dav, UUID_C, { parents: ['other-parent'] })
  await append(dav, UUID_D, { parents: ['fourth-parent'] })

  // A: archive byte flipped (same length) -> hash mismatch.
  const archiveA = `/dav/books/${BOOK}/generations/${UUID_A}/archive.ainovel`
  const bytesA = dav.files.get(archiveA)
  dav.files.set(archiveA, Buffer.concat([bytesA.subarray(0, -1), Buffer.from([bytesA[bytesA.length - 1] ^ 0xff])]))
  // B: archive has extra trailing bytes -> content-length mismatch vs manifest.
  const archiveB = `/dav/books/${BOOK}/generations/${UUID_B}/archive.ainovel`
  dav.files.set(archiveB, Buffer.concat([dav.files.get(archiveB), Buffer.from('extra')]))
  // C: manifest bytes tampered -> completion.manifest.sha256 mismatch.
  const manifestC = `/dav/books/${BOOK}/generations/${UUID_C}/manifest.json`
  dav.files.set(manifestC, Buffer.concat([dav.files.get(manifestC), Buffer.from(' ')]))
  // D: completion.json corrupt JSON.
  dav.files.set(`/dav/books/${BOOK}/generations/${UUID_D}/completion.json`, Buffer.from('{not-json'))

  const listed = await api.listBackups({ config: accountOf(dav), cloudBookId: BOOK })
  assert.deepEqual(listed, [])

  // Low-level download of a damaged generation is rejected with WEBDAV_REMOTE_INVALID and leaves no target file.
  const targetDir = workspace()
  const target = path.join(targetDir, 'restored.ainovel')
  const service = new api.WebDavBackupService()
  await assert.rejects(() => service.downloadGeneration({
    account: accountOf(dav), cloudBookId: BOOK, generationId: UUID_A, targetArchivePath: target,
  }), expectCode('WEBDAV_REMOTE_INVALID'))
  assert.deepEqual(fs.readdirSync(targetDir), [], 'no target file and no .webdav-download temp file left behind')
})

test('hostile or malformed PROPFIND XML is rejected before any GET/HEAD/PUT (no credential leak)', async () => {
  const dav = await server()
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  await append(dav, UUID_A)
  const cases = [
    ['external entity', `<!DOCTYPE x [<!ENTITY steal SYSTEM "file:///secret">]><d:multistatus xmlns:d="DAV:">&steal;</d:multistatus>`],
    ['CDATA', '<d:multistatus xmlns:d="DAV:"><![CDATA[hidden]]></d:multistatus>'],
    ['no responses', '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>'],
    ['root escape', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/books/${BOOK}/outside/${UUID_A}/</d:href></d:response></d:multistatus>`],
    ['encoded traversal', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/books/${BOOK}/generations/%2e%2e/${UUID_A}/</d:href></d:response></d:multistatus>`],
    ['cross-origin absolute', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>http://example.invalid/dav/books/${BOOK}/generations/${UUID_A}/</d:href></d:response></d:multistatus>`],
    ['double href', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/books/${BOOK}/generations/${UUID_A}/</d:href><d:href>/dav/books/${BOOK}/generations/${UUID_B}/</d:href></d:response></d:multistatus>`],
    ['non-uuid child', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/books/${BOOK}/generations/</d:href></d:response><d:response><d:href>/dav/books/${BOOK}/generations/not-a-uuid/</d:href></d:response></d:multistatus>`],
    ['unclosed response', `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/books/${BOOK}/generations/${UUID_A}/</d:href></d:multistatus>`],
  ]
  dav.requests.length = 0
  dav.gets.length = 0
  for (const [label, body] of cases) {
    dav.propfindBody = body
    await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
      expectCode('CLOUD_BACKUP_REMOTE_INVALID'), label)
  }
  dav.propfindBody = null
  assert.equal(dav.requests.filter(item => item.method !== 'PROPFIND').length, 0, 'no GET/HEAD/PUT after hostile XML')
  assert.equal(dav.gets.length, 0)

  // A non-UUID child actually listed by a standard WebDAV server (e.g. stray directory) is rejected the same way.
  dav.collections.add(`/dav/books/${BOOK}/generations/not-a-uuid/`)
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
  dav.collections.delete(`/dav/books/${BOOK}/generations/not-a-uuid/`)
})

test('listBackups maps oversize XML, HTTP failures and invalid book ids to controller error codes', async () => {
  const dav = await server()
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  await append(dav, UUID_A)

  // Oversized PROPFIND body (> maxXmlBytes) -> WEBDAV_RESPONSE_TOO_LARGE -> CLOUD_BACKUP_REMOTE_INVALID.
  dav.propfindBody = `<d:multistatus xmlns:d="DAV:">${' '.repeat(2048)}</d:multistatus>`
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks, maxXmlBytes: 512 })
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_REMOTE_INVALID'))
  dav.propfindBody = null
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })

  // HTTP status mapping.
  dav.forbidden = true
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_AUTH_FAILED'))
  dav.forbidden = false
  dav.statusOverride = { PROPFIND: 401 }
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_AUTH_FAILED'))
  dav.statusOverride = { PROPFIND: 500 }
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_NETWORK_FAILED'))
  dav.statusOverride = {}

  // Invalid cloud book id (non-ASCII) and unknown stored account id.
  dav.requests.length = 0
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: '我的书' }),
    expectCode('CLOUD_BACKUP_BOOK_ID_INVALID'))
  await assert.rejects(() => api.listBackups({ accountId: 'missing-account', cloudBookId: BOOK }),
    expectCode('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE'))
  assert.equal(dav.requests.length, 0)

  // Errors never echo credentials or server text.
  dav.statusOverride = { PROPFIND: 500 }
  await assert.rejects(() => api.listBackups({ config: accountOf(dav), cloudBookId: BOOK }), error => {
    assert.equal(error.code, 'CLOUD_BACKUP_NETWORK_FAILED')
    assert.equal(error.message, 'CLOUD_BACKUP_NETWORK_FAILED')
    assert.equal(JSON.stringify(error.message).includes('loopback-secret'), false)
    return true
  })
})

test('re-using a generation id with different bytes never overwrites (GET-verified conflict, If-None-Match PUTs)', async () => {
  const dav = await server()
  const dataDir = workspace()
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  await append(dav, UUID_A)
  const archivePath = `/dav/books/${BOOK}/generations/${UUID_A}/archive.ainovel`
  const completionPath = `/dav/books/${BOOK}/generations/${UUID_A}/completion.json`
  const beforeArchive = Buffer.from(dav.files.get(archivePath))
  const beforeCompletion = Buffer.from(dav.files.get(completionPath))
  const otherDir = workspace('pk-webdav-src-')
  const otherFile = path.join(otherDir, 'other.ainovel')
  // Same length, different bytes: upstream `existingMatches` (GET + SHA-256) detects the conflict before any PUT.
  fs.writeFileSync(otherFile, Buffer.alloc(GEN_BYTES.length, 0x21))
  dav.puts.length = 0
  const service = new api.WebDavBackupService({ generationIdFactory: () => UUID_A, now: () => new Date('2026-12-18T11:00:00.000Z') })
  await assert.rejects(() => service.appendGeneration({
    account: accountOf(dav), cloudBookId: BOOK, archivePath: otherFile,
    originProjectId: PROJECT_ID, portableSnapshotGeneration: 'portable-snapshot-a', parentGenerationIds: [PARENT_A],
  }), expectCode('WEBDAV_REMOTE_CONFLICT'))
  // Nothing was overwritten: no PUT was even attempted, and both archive + completion bytes are untouched.
  assert.deepEqual(dav.puts, [])
  assert.ok(dav.gets.some(item => item.path === archivePath))
  assert.deepEqual(dav.files.get(archivePath), beforeArchive)
  assert.deepEqual(dav.files.get(completionPath), beforeCompletion)
  assert.equal(JSON.parse(beforeCompletion.toString('utf8')).generationId, UUID_A)

  // Re-running with the SAME archive bytes is idempotent: existingMatches short-circuits each PUT.
  // (Use a fresh server so the stored generation was produced from identical bytes.)
  await dav.stop()
  servers.splice(servers.indexOf(dav), 1)
  const replayDav = await server()
  const replayDir = workspace('pk-webdav-src-')
  const replayFile = path.join(replayDir, 'same.ainovel')
  fs.writeFileSync(replayFile, GEN_BYTES)
  await new api.WebDavBackupService({ generationIdFactory: () => UUID_A, now: () => new Date('2026-12-18T11:00:00.000Z') })
    .appendGeneration({
      account: accountOf(replayDav), cloudBookId: BOOK, archivePath: replayFile,
      originProjectId: PROJECT_ID, portableSnapshotGeneration: 'portable-snapshot-a', parentGenerationIds: [PARENT_A],
    })
  replayDav.puts.length = 0
  const replay = await new api.WebDavBackupService({ generationIdFactory: () => UUID_A, now: () => new Date('2026-12-18T11:00:00.000Z') })
    .appendGeneration({
      account: accountOf(replayDav), cloudBookId: BOOK, archivePath: replayFile,
      originProjectId: PROJECT_ID, portableSnapshotGeneration: 'portable-snapshot-a', parentGenerationIds: [PARENT_A],
    })
  assert.equal(replay.generationId, UUID_A)
  // archive.ainovel bytes match → skipped; manifest/completion bytes also match (same fixed `now`) → skipped.
  assert.deepEqual(replayDav.puts, [])
})
