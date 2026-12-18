import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadFixtureBuilder,
  workspace,
  sha256,
  sha256File,
  readZipEntries,
  crc32,
} from './helpers.mjs'

const api = await loadApi()
const fixtures = await loadFixtureBuilder()
const NOW = '2026-12-18T10:00:00.000Z'

function createSeededProject(base, extra = {}) {
  return fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '铜钥匙', ...extra })
}

test('exportProjectArchive writes an upstream-compatible .ainovel archive (manifest + stored ZIP entries)', async () => {
  const base = workspace()
  const info = createSeededProject(base)
  const outDir = path.join(base, 'out')
  const phases = []
  const result = await api.exportProjectArchive({
    projectPath: info.root,
    outDir,
    snapshotGeneration: 'gen-test-1',
    now: NOW,
    onProgress: (phase, round) => phases.push([phase, round]),
  })

  // 1) Target naming from project_core.project_name + UTC timestamp; no overwrite.
  assert.equal(result.archivePath, path.join(outDir, '铜钥匙-20261218T100000Z.ainovel'))
  assert.ok(fs.statSync(result.archivePath).isFile())
  assert.equal(result.archiveByteSize, fs.statSync(result.archivePath).size)
  assert.equal(result.receipt.targetByteSize, result.archiveByteSize)
  assert.equal(result.receipt.targetSha256, sha256File(result.archivePath))
  assert.equal(result.receipt.originProjectId, info.projectId)
  assert.equal(result.receipt.snapshotGeneration, 'gen-test-1')
  assert.equal(result.receipt.entryCount, 9)
  assert.equal(result.receipt.requiresRuntimeFreezeGuard, true)
  assert.deepEqual(result.receipt.sourceEvidence, {
    schemaVersion: 13,
    schemaFingerprint: result.receipt.sourceEvidence.schemaFingerprint,
    tableCount: 55,
    fieldCount: 525,
  })
  assert.match(result.receipt.sourceEvidence.schemaFingerprint, /^[a-f0-9]{64}$/u)
  assert.deepEqual(phases, [['snapshot', 1], ['check', 1], ['tidy', 1], ['package', 1]])
  assert.ok(typeof result.elapsedMs === 'number' && result.elapsedMs >= 0)

  // 2) Light inspection: manifest fields, entries, dispositions.
  const inspection = await api.inspectArchive(result.archivePath)
  assert.equal(inspection.archivePath, result.archivePath)
  assert.equal(inspection.archiveByteSize, result.archiveByteSize)
  assert.equal(inspection.archiveSha256, result.receipt.targetSha256)
  assert.match(inspection.manifestSha256, /^[a-f0-9]{64}$/u)
  assert.equal(inspection.formatVersion, 1)
  assert.equal(inspection.sourceSchemaVersion, 13)
  assert.equal(inspection.currentSourceSchema, true)
  assert.equal(inspection.originProjectId, info.projectId)
  assert.equal(inspection.snapshotGeneration, 'gen-test-1')
  assert.equal(inspection.createdAt, NOW)
  assert.equal(inspection.projectName, '铜钥匙')
  assert.equal(inspection.payloadVerified, false)
  assert.equal(inspection.entries.length, 9)
  assert.equal(
    inspection.declaredUncompressedBytes,
    inspection.entries.reduce((sum, entry) => sum + entry.byteSize, 0),
  )
  assert.equal(inspection.declaredCompressedBytes, inspection.declaredUncompressedBytes)

  const byKey = new Map(inspection.entries.map(entry => [entry.path, entry]))
  assert.equal(byKey.get('project.db')?.disposition, 'portable-database')
  assert.equal(byKey.get('.ai-novel/portable-transfer-authority.json')?.disposition, 'transfer-receipt')
  assert.equal(byKey.get('portable-runtime-freeze.json')?.disposition, 'history-projection')
  assert.equal(byKey.get('portable-knowledge-source.json')?.disposition, 'knowledge-source')
  assert.equal(byKey.get('prompts/system-zh.txt')?.disposition, 'prompt')
  assert.equal(byKey.get('skills/demo-skill/SKILL.md')?.disposition, 'skill')
  assert.equal(byKey.get('skills/demo-skill/reference/notes.txt')?.disposition, 'skill')
  assert.equal(byKey.get('writing-skills.json')?.disposition, 'skill')
  const avatarEntry = inspection.entries.find(entry => entry.disposition === 'avatar-asset')
  assert.ok(avatarEntry)
  assert.equal(avatarEntry.path, info.seed.avatarPath)
  assert.equal(avatarEntry.sha256, info.seed.avatarSha256)
  for (const entry of inspection.entries) {
    assert.match(entry.sha256, /^[a-f0-9]{64}$/u)
    assert.equal(entry.payloadVerified, false)
  }
  assert.equal(inspection.semanticCounts['raw-assets'], 4)
  assert.equal(inspection.semanticCounts['knowledge-snapshots'], 1)
  assert.equal(inspection.semanticCounts.avatars, 1)
  assert.equal(inspection.semanticCounts['avatar-references'], 0)
  assert.equal(inspection.semanticCounts['table.drafts'], 1)
  assert.equal(inspection.semanticCounts['table.characters'], 2)
  assert.deepEqual(
    inspection.omittedItems.map(item => [item.id, item.reason]),
    [
      ['vectors', 'rebuild-stale'],
      ['cache', 'rebuild-stale'],
      ['logs', 'exclude-machine-authority'],
      ['temp', 'exclude-machine-authority'],
      ['migration-backups', 'exclude-machine-authority'],
      ['machine-authority-fields', 'exclude-machine-authority'],
    ],
  )
  assert.equal(inspection.transferReceiptIds.length, 1)
  assert.match(inspection.transferReceiptIds[0], /^portable-transfer:[a-f0-9]{32}$/u)
  assert.ok(inspection.historyProjectionIds.includes('history:drafts:1'))
  assert.ok(inspection.historyProjectionIds.includes('history:finalization_outbox:finalization-1'))
  assert.ok(inspection.historyProjectionIds.includes('history:generation_runs:run-1'))

  // 3) Full inspection: streams every payload, verifies SHA-256 + CRC-32 + size.
  const verified = await api.verifyArchive(result.archivePath)
  assert.equal(verified.payloadVerified, true)
  assert.equal(verified.archiveSha256, inspection.archiveSha256)
  assert.ok(verified.entries.every(entry => entry.payloadVerified === true))
  assert.equal(verified.projectName, '铜钥匙')

  // 4) Independent ZIP check with raw yauzl: manifest first, stored method, UTF-8 flag, CRC matches.
  const rawEntries = await readZipEntries(result.archivePath)
  assert.equal(rawEntries[0].name, 'manifest.json')
  assert.deepEqual(rawEntries.slice(1).map(e => e.name), inspection.entries.map(e => e.path))
  for (const raw of rawEntries) {
    assert.equal(raw.entry.compressionMethod, 0)
    assert.ok((raw.entry.generalPurposeBitFlag & 0x0800) !== 0)
    assert.equal(crc32(raw.data), raw.entry.crc32)
    assert.equal(raw.data.length, raw.entry.uncompressedSize)
    assert.equal(raw.data.length, raw.entry.compressedSize)
  }
  for (const inspected of inspection.entries) {
    const raw = rawEntries.find(e => e.name === inspected.path)
    assert.ok(raw)
    assert.equal(sha256(raw.data), inspected.sha256)
    assert.equal(raw.data.length, inspected.byteSize)
  }
  const manifestValue = JSON.parse(rawEntries[0].data.toString('utf8'))
  assert.deepEqual(Object.keys(manifestValue), [
    'formatVersion', 'sourceSchemaVersion', 'originProjectId', 'snapshotGeneration', 'createdAt',
    'declaredUncompressedBytes', 'declaredCompressedBytes', 'entries', 'semanticCounts', 'omittedItems',
    'transferReceiptIds', 'historyProjectionIds',
  ])
  assert.equal(manifestValue.entries.find(e => e.path === 'project.db').disposition, 'portable-database')

  // 5) Redaction at the raw archive level: machine secrets / receipts do not survive; author path-like prose does.
  const archiveBytes = fs.readFileSync(result.archivePath)
  for (const secret of ['token-绝不外带', 'legacy-secret', 'C:\\错误', 'C:\\Users\\writer', 'secretRef', 'rawReceipt']) {
    assert.equal(archiveBytes.includes(Buffer.from(secret, 'utf8')), false, `archive must not contain ${secret}`)
  }
  assert.ok(archiveBytes.includes(Buffer.from('C:\\某地\\旧稿.txt', 'utf8')), 'author manuscript bytes preserved')
  // Candidate artifact text lives inside projected JSON, so backslashes are JSON-escaped in the archive bytes.
  assert.ok(archiveBytes.includes(Buffer.from('C:\\\\作者设定\\\\地点', 'utf8')), 'author path-like text preserved')
})

test('export never overwrites: explicit outFile collision rejected; outDir auto-suffixes -2/-3', async () => {
  const base = workspace()
  const info = createSeededProject(base, { seed: false, rawAssets: false })
  const outDir = path.join(base, 'out')

  const first = await api.exportProjectArchive({ projectPath: info.root, outDir, now: NOW, snapshotGeneration: 'g1' })
  const second = await api.exportProjectArchive({ projectPath: info.root, outDir, now: NOW, snapshotGeneration: 'g2' })
  const third = await api.exportProjectArchive({ projectPath: info.root, outDir, now: NOW, snapshotGeneration: 'g3' })
  assert.equal(path.basename(first.archivePath), '铜钥匙-20261218T100000Z.ainovel')
  assert.equal(path.basename(second.archivePath), '铜钥匙-20261218T100000Z-2.ainovel')
  assert.equal(path.basename(third.archivePath), '铜钥匙-20261218T100000Z-3.ainovel')

  for (const result of [first, second, third]) {
    const verified = await api.verifyArchive(result.archivePath)
    assert.equal(verified.snapshotGeneration, result.receipt.snapshotGeneration)
    // minimal project: project.db + transfer authority + knowledge snapshot + runtime freeze
    assert.equal(verified.entries.length, 4)
    assert.deepEqual(
      verified.entries.map(e => e.disposition).sort(),
      ['history-projection', 'knowledge-source', 'portable-database', 'transfer-receipt'],
    )
  }

  const explicit = path.join(base, 'explicit', 'copy.ainovel')
  const explicitResult = await api.exportProjectArchive({ projectPath: info.root, outFile: explicit, now: NOW })
  assert.equal(explicitResult.archivePath, explicit)
  const before = sha256File(explicit)
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outFile: explicit, now: NOW }),
    error => error.code === 'PORTABLE_ARCHIVE_TARGET_EXISTS',
  )
  assert.equal(sha256File(explicit), before)
})

test('usage errors and cancellation leave no partial archive or staging directory', async () => {
  const base = workspace()
  const info = createSeededProject(base, { seed: false, rawAssets: false })
  const outDir = path.join(base, 'out')
  fs.mkdirSync(outDir)

  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root }),
    error => error.name === 'ArchiveUsageError' && error.code === 'ARCHIVE_EXPORT_TARGET_REQUIRED',
  )
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outFile: path.join(outDir, 'a.ainovel'), outDir }),
    error => error.name === 'ArchiveUsageError' && error.code === 'ARCHIVE_TARGET_AMBIGUOUS',
  )
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: '' }),
    error => error.name === 'ArchiveUsageError' && error.code === 'ARCHIVE_PROJECT_REQUIRED',
  )

  // Pre-aborted signal
  const pre = new AbortController()
  pre.abort()
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: info.root, outDir, signal: pre.signal, now: NOW }),
    error => error.name === 'ArchiveOperationAbortedError' && error.code === 'ARCHIVE_OPERATION_ABORTED',
  )
  assert.deepEqual(fs.readdirSync(outDir), [])

  // Abort between phases (after snapshot progress callback)
  const mid = new AbortController()
  const seen = []
  const sourceDbBefore = sha256File(info.databasePath)
  await assert.rejects(
    () => api.exportProjectArchive({
      projectPath: info.root,
      outDir,
      signal: mid.signal,
      now: NOW,
      onProgress: phase => {
        seen.push(phase)
        if (phase === 'snapshot') mid.abort()
      },
    }),
    error => error.name === 'ArchiveOperationAbortedError' && error.code === 'ARCHIVE_OPERATION_ABORTED',
  )
  assert.ok(seen.includes('snapshot'))
  assert.equal(seen.includes('package'), false)
  // No archive file, no attempt staging dir, source DB unchanged.
  assert.deepEqual(fs.readdirSync(outDir), [])
  assert.equal(sha256File(info.databasePath), sourceDbBefore)
  assert.equal(api.resolveExportArchiveTarget({ projectPath: info.root, outDir, now: NOW }), path.join(outDir, '铜钥匙-20261218T100000Z.ainovel'))
})
