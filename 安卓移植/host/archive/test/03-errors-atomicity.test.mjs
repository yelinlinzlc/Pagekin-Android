import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadFixtureBuilder,
  workspace,
  readZipEntries,
  writeZip,
  listTree,
} from './helpers.mjs'

const api = await loadApi()
const fixtures = await loadFixtureBuilder()
const NOW = '2026-12-18T10:00:00.000Z'

async function makeValidArchive(base) {
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '校验书', seed: false, rawAssets: true })
  const exported = await api.exportProjectArchive({ projectPath: info.root, outDir: path.join(base, 'valid'), snapshotGeneration: 'gen-valid', now: NOW })
  const entries = (await readZipEntries(exported.archivePath)).map(item => ({ name: item.name, data: item.data }))
  return { info, exported, entries }
}

function manifestOf(entries) {
  assert.equal(entries[0].name, 'manifest.json')
  return JSON.parse(entries[0].data.toString('utf8'))
}

function withManifest(entries, mutate) {
  const manifest = manifestOf(entries)
  mutate(manifest)
  return [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') }, ...entries.slice(1)]
}

function writeCase(base, name, entries, options) {
  const file = path.join(base, 'crafted', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, writeZip(entries, options))
  return file
}

async function assertRestoreRejectedCleanly(archivePath, expectedCode) {
  const parent = fs.mkdtempSync(path.join(path.dirname(archivePath), 'restore-target-'))
  try {
    await assert.rejects(
      () => api.restoreProjectArchive({ archivePath, targetParentDir: parent }),
      error => {
        const code = error.code ?? error.message
        return code === expectedCode
      },
    )
    assert.deepEqual(fs.readdirSync(parent), [], 'failed restore must not leave target/staging/journal inside parent')
    return true
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
}

test('missing, non-zip, truncated and corrupted archives are rejected with upstream error codes', async () => {
  const base = workspace()
  const { exported } = await makeValidArchive(base)
  const missing = path.join(base, 'does-not-exist.ainovel')
  await assert.rejects(
    () => api.inspectArchive(missing),
    error => error.code === 'PORTABLE_RESTORE_ARCHIVE_MISSING',
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: missing, targetParentDir: path.join(base, 'r-missing') }),
    error => error.code === 'ENOENT' && error.path === missing,
  )
  assert.equal(fs.existsSync(path.join(base, 'r-missing', '校验书')), false)

  const notZip = path.join(base, 'not-zip.ainovel')
  fs.writeFileSync(notZip, 'this is definitely not a zip archive', 'utf8')
  await assert.rejects(() => api.inspectArchive(notZip), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(notZip, 'PORTABLE_ARCHIVE_INVALID')

  const bytes = fs.readFileSync(exported.archivePath)
  const truncated = path.join(base, 'truncated.ainovel')
  fs.writeFileSync(truncated, bytes.subarray(0, bytes.length - 30))
  await assert.rejects(() => api.inspectArchive(truncated), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(truncated, 'PORTABLE_ARCHIVE_INVALID')

  // Corrupt a payload byte but keep the ZIP structurally valid: light inspect only checks structure, full
  // verification and restore must reject (manifest SHA-256 mismatch).
  const entries = (await readZipEntries(exported.archivePath)).map(item => ({ name: item.name, data: item.data }))
  const dbEntry = entries.find(entry => entry.name === 'project.db')
  const corrupted = Buffer.from(dbEntry.data)
  corrupted[Math.floor(corrupted.length / 2)] ^= 0xff
  const corruptedArchive = writeCase(base, 'corrupted-payload.ainovel', entries.map(entry => entry.name === 'project.db' ? { name: entry.name, data: corrupted } : entry))
  const light = await api.inspectArchive(corruptedArchive)
  assert.equal(light.payloadVerified, false)
  await assert.rejects(() => api.verifyArchive(corruptedArchive), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assert.rejects(() => api.inspectArchive(corruptedArchive, { verifyPayload: true }), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(corruptedArchive, 'PORTABLE_ARCHIVE_INVALID')
})

test('manifest tampering, newer format versions, missing required entries and unsupported ZIP features are rejected', async () => {
  const base = workspace()
  const { exported, entries } = await makeValidArchive(base)

  // Wrong sha256 in manifest for project.db
  const badSha = withManifest(entries, manifest => {
    manifest.entries.find(entry => entry.path === 'project.db').sha256 = '0'.repeat(64)
  })
  const badShaPath = writeCase(base, 'bad-sha.ainovel', badSha)
  await assert.rejects(() => api.verifyArchive(badShaPath), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(badShaPath, 'PORTABLE_ARCHIVE_INVALID')

  // Declared byte totals inconsistent with entries
  const badTotals = withManifest(entries, manifest => {
    manifest.declaredUncompressedBytes += 1
    manifest.declaredCompressedBytes += 1
  })
  const badTotalsPath = writeCase(base, 'bad-totals.ainovel', badTotals)
  await assert.rejects(() => api.inspectArchive(badTotalsPath), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(badTotalsPath, 'PORTABLE_ARCHIVE_INVALID')

  // Newer schema/format from a future app version: PORTABLE_SCHEMA_UNSUPPORTED, not "invalid"
  const futureSchema = withManifest(entries, manifest => { manifest.sourceSchemaVersion = 14 })
  const futureSchemaPath = writeCase(base, 'future-schema.ainovel', futureSchema)
  await assert.rejects(() => api.inspectArchive(futureSchemaPath), error => error.code === 'PORTABLE_SCHEMA_UNSUPPORTED')
  await assertRestoreRejectedCleanly(futureSchemaPath, 'PORTABLE_SCHEMA_UNSUPPORTED')
  const futureFormat = withManifest(entries, manifest => { manifest.formatVersion = 2 })
  const futureFormatPath = writeCase(base, 'future-format.ainovel', futureFormat)
  await assert.rejects(() => api.inspectArchive(futureFormatPath), error => error.code === 'PORTABLE_SCHEMA_UNSUPPORTED')
  await assertRestoreRejectedCleanly(futureFormatPath, 'PORTABLE_SCHEMA_UNSUPPORTED')

  // Structurally valid archive missing the required transfer authority entry: inspect passes, restore rejects.
  const withoutAuthority = (() => {
    const next = entries.filter(entry => entry.name !== '.ai-novel/portable-transfer-authority.json')
    const manifest = manifestOf(next)
    manifest.entries = manifest.entries.filter(entry => entry.path !== '.ai-novel/portable-transfer-authority.json')
    const total = manifest.entries.reduce((sum, entry) => sum + entry.byteSize, 0)
    manifest.declaredUncompressedBytes = total
    manifest.declaredCompressedBytes = total
    next[0] = { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') }
    return next
  })()
  const missingAuthorityPath = writeCase(base, 'missing-authority.ainovel', withoutAuthority)
  const inspected = await api.verifyArchive(missingAuthorityPath)
  assert.equal(inspected.payloadVerified, true)
  await assertRestoreRejectedCleanly(missingAuthorityPath, 'PORTABLE_RESTORE_INVALID')

  // Deflate-compressed payloads are not part of the portable archive format (store-only).
  const deflated = writeCase(base, 'deflated.ainovel', entries.map(entry => ({ name: entry.name, data: entry.data, method: 8 })))
  await assert.rejects(() => api.inspectArchive(deflated), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(deflated, 'PORTABLE_ARCHIVE_INVALID')

  // Manifest missing / not first
  const noManifest = writeCase(base, 'no-manifest.ainovel', entries.slice(1))
  await assert.rejects(() => api.inspectArchive(noManifest), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(noManifest, 'PORTABLE_ARCHIVE_INVALID')
  const manifestSecond = writeCase(base, 'manifest-second.ainovel', [entries[1], entries[0], ...entries.slice(2)])
  await assert.rejects(() => api.inspectArchive(manifestSecond), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(manifestSecond, 'PORTABLE_ARCHIVE_INVALID')
  const duplicateEntry = writeCase(base, 'duplicate.ainovel', [...entries, { name: 'writing-skills.json', data: Buffer.from('{"duplicate":true}', 'utf8') }])
  await assert.rejects(() => api.inspectArchive(duplicateEntry), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
  await assertRestoreRejectedCleanly(duplicateEntry, 'PORTABLE_ARCHIVE_INVALID')
  assert.ok(fs.existsSync(exported.archivePath))
})

test('zip-slip / unsafe paths are rejected without creating anything outside the target', async () => {
  const base = workspace()
  const { entries } = await makeValidArchive(base)
  const assetIndex = entries.findIndex(entry => entry.name === 'prompts/system-zh.txt')
  assert.ok(assetIndex > 0)

  const unsafeNames = [
    ['zip-slip-relative.ainovel', '../escaped-relative.txt', 'prompts/system-zh.txt'],
    ['zip-slip-nested.ainovel', 'prompts/../../escaped-nested.txt', 'prompts/system-zh.txt'],
    ['zip-slip-absolute.ainovel', '/escaped-absolute.txt', 'prompts/system-zh.txt'],
    ['zip-slip-drive.ainovel', 'C:/escaped-drive.txt', 'prompts/system-zh.txt'],
  ]
  for (const [fileName, evilName, manifestPath] of unsafeNames) {
    // Variant A: zip payload named with traversal while manifest still says prompts/system-zh.txt
    const zipOnly = entries.map((entry, index) => index === assetIndex ? { name: evilName, data: entry.data } : entry)
    const zipOnlyPath = writeCase(base, `a-${fileName}`, zipOnly)
    await assert.rejects(() => api.inspectArchive(zipOnlyPath), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
    await assertRestoreRejectedCleanly(zipOnlyPath, 'PORTABLE_ARCHIVE_INVALID')

    // Variant B: both zip entry and manifest entry use the unsafe path
    const both = withManifest(zipOnly, manifest => {
      manifest.entries.find(entry => entry.path === manifestPath).path = evilName
    })
    const bothPath = writeCase(base, `b-${fileName}`, both)
    await assert.rejects(() => api.inspectArchive(bothPath), error => error.code === 'PORTABLE_ARCHIVE_INVALID')
    await assertRestoreRejectedCleanly(bothPath, 'PORTABLE_ARCHIVE_INVALID')
  }
  // Verify nothing escaped anywhere near the crafted archives / workspace base.
  for (const escaped of ['escaped-relative.txt', 'escaped-nested.txt', 'escaped-absolute.txt', 'escaped-drive.txt', 'prompts']) {
    assert.equal(fs.existsSync(path.join(base, 'crafted', escaped)), false)
    assert.equal(fs.existsSync(path.join(base, escaped)), false)
  }
})

test('export rejects targets inside the source project, unsafe source assets, missing avatars, and leaves no partial archive', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '安全书' })
  const sourceTreeBefore = listTree(info.root)

  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outFile: path.join(info.root, 'inside.ainovel') }),
    error => error.code === 'PORTABLE_TARGET_INSIDE_SOURCE',
  )
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outDir: path.join(info.root, 'inside-dir') }),
    error => error.code === 'PORTABLE_TARGET_INSIDE_SOURCE',
  )
  const outDir = path.join(base, 'out')
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outFile: path.join(outDir, 'x.ainovel'), attemptParentPath: path.join(info.root, '.ai-novel') }),
    error => error.code === 'PORTABLE_TARGET_INSIDE_SOURCE',
  )
  assert.equal(fs.existsSync(path.join(info.root, 'inside.ainovel')), false)
  assert.equal(fs.existsSync(path.join(info.root, 'inside-dir')), false)
  assert.equal(fs.existsSync(path.join(outDir, 'x.ainovel')), false)
  assert.deepEqual(listTree(info.root), sourceTreeBefore)

  // Unsafe extra top-level file in .ai-novel -> asset provider refuses, no archive/staging left behind.
  const rogueInfo = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects2'), name: '杂物书', seed: false, rawAssets: false })
  const rogueFile = path.join(rogueInfo.storageRoot, 'rogue-extra.txt')
  fs.writeFileSync(rogueFile, 'unexpected author file', 'utf8')
  const rogueOut = path.join(base, 'rogue-out')
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: rogueInfo.root, outDir: rogueOut, now: NOW }),
    error => (error.code ?? error.message) === 'PORTABLE_ASSET_UNSAFE' || (error.code ?? error.message) === 'PORTABLE_ASSET_MISSING',
  )
  assert.equal(fs.existsSync(rogueOut) ? fs.readdirSync(rogueOut).length : 0, 0)
  assert.equal(fs.readFileSync(rogueFile, 'utf8'), 'unexpected author file')

  // Avatar row points to a deleted file -> upstream reports damaged avatar and publishes nothing.
  const avatarInfo = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects3'), name: '头像书' })
  fs.unlinkSync(path.join(avatarInfo.storageRoot, ...avatarInfo.seed.avatarPath.split('/')))
  const avatarOut = path.join(base, 'avatar-out')
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: avatarInfo.root, outDir: avatarOut, now: NOW }),
    error => error.code === 'PORTABLE_EXPORT_AVATAR_DAMAGED',
  )
  assert.equal(fs.existsSync(avatarOut) ? fs.readdirSync(avatarOut).length : 0, 0)

  // Non-existent project
  const missingOut = path.join(base, 'missing-out')
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: path.join(base, 'no-such-project'), outFile: path.join(missingOut, 'a.ainovel') }),
    error => error.code === 'ENOENT',
  )
  assert.equal(fs.existsSync(path.join(missingOut, 'a.ainovel')), false)
  if (fs.existsSync(missingOut)) assert.deepEqual(fs.readdirSync(missingOut), [])
})

test('restore usage errors and unsafe target locations are rejected before touching anything', async () => {
  const base = workspace()
  const { exported } = await makeValidArchive(base)
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath }),
    error => error.code === 'ARCHIVE_RESTORE_TARGET_REQUIRED',
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: path.join(base, 'a'), targetParentDir: base }),
    error => error.code === 'ARCHIVE_TARGET_AMBIGUOUS',
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ targetRoot: path.join(base, 'a') }),
    error => error.code === 'ARCHIVE_PATH_REQUIRED',
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: path.join(base, 'missing-parent', 'copy') }),
    error => error.code === 'PORTABLE_RESTORE_UNSAFE_TARGET',
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: base, targetRoot: path.join(base, 'dir-archive-copy') }),
    error => error.code === 'PORTABLE_RESTORE_UNSAFE_TARGET',
  )
  assert.equal(fs.existsSync(path.join(base, 'dir-archive-copy')), false)
})
