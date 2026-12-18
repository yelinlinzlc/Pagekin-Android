import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadHostSqlite,
  workspace,
  fixturesDir,
  listTree,
  openReadonlyDb,
  assertDbHealthy,
} from './helpers.mjs'

const api = await loadApi()
const Database = await loadHostSqlite()

const UPSTREAM_FIXTURES = [
  {
    file: 'schema7-hard-deleted-middle.ainovel',
    schema: 7,
    originProjectId: '3e21e5a7-70cf-42bf-b421-f8656ea5d673',
    snapshotGeneration: 'schema7-fixture',
    projectName: '旧版备份',
    restoreFolder: '旧版备份',
    transferReceipt: 'portable-transfer:dda29e098310c3f36578a5b2ac162679',
  },
  {
    file: 'schema8-continuity-baseline.ainovel',
    schema: 8,
    originProjectId: '55555555-5555-4555-8555-555555555555',
    snapshotGeneration: 'schema8-fixture',
    projectName: '雨城档案',
    restoreFolder: '雨城档案',
    transferReceipt: 'portable-transfer:ae06c842e0ffce2ad0e9c3da739cac12',
  },
  {
    file: 'schema11-review-cycle.ainovel',
    schema: 11,
    originProjectId: '276f53d9-b415-49c1-a3f6-9e924c9cc0d3',
    snapshotGeneration: 'schema11-fixture',
    projectName: null,
    restoreFolder: 'restored-project',
    transferReceipt: 'portable-transfer:09d1b8867c284eb045405f7e4f4d5280',
  },
]

test('upstream desktop fixtures exist in the repository (real .ainovel archives)', () => {
  assert.ok(fs.existsSync(fixturesDir), `expected upstream fixtures at ${fixturesDir}`)
  for (const fixture of UPSTREAM_FIXTURES) {
    const file = path.join(fixturesDir, fixture.file)
    assert.ok(fs.existsSync(file), `missing upstream fixture ${file}`)
    assert.equal(fs.readFileSync(file).subarray(0, 4).toString('hex'), '504b0304', 'ZIP local header signature')
  }
})

for (const fixture of UPSTREAM_FIXTURES) {
  test(`desktop archive ${fixture.file} (schema ${fixture.schema}) inspects and restores to schema 13`, async () => {
    const base = workspace()
    const archivePath = path.join(fixturesDir, fixture.file)

    const inspection = await api.inspectArchive(archivePath, { verifyPayload: true })
    assert.equal(inspection.formatVersion, 1)
    assert.equal(inspection.sourceSchemaVersion, fixture.schema)
    assert.equal(inspection.currentSourceSchema, false)
    assert.equal(inspection.originProjectId, fixture.originProjectId)
    assert.equal(inspection.snapshotGeneration, fixture.snapshotGeneration)
    assert.equal(inspection.projectName, fixture.projectName)
    assert.equal(inspection.payloadVerified, true)
    assert.equal(inspection.entries.length, 3)
    assert.deepEqual(
      inspection.entries.map(entry => [entry.path, entry.disposition]),
      [
        ['project.db', 'portable-database'],
        ['.ai-novel/portable-transfer-authority.json', 'transfer-receipt'],
        ['portable-runtime-freeze.json', 'history-projection'],
      ],
    )
    assert.ok(inspection.entries.every(entry => entry.payloadVerified === true))
    assert.equal(inspection.transferReceiptIds[0], fixture.transferReceipt)
    assert.ok(inspection.historyProjectionIds.includes('history:drafts:1'))
    assert.ok(inspection.archiveByteSize > 500_000)

    // Restore under a fresh project identity.
    const restoreParent = path.join(base, 'restored')
    const restored = await api.restoreProjectArchive({
      archivePath,
      targetParentDir: restoreParent,
      now: '2026-12-18T12:00:00.000Z',
    })
    assert.equal(restored.projectPath, path.join(restoreParent, fixture.restoreFolder))
    assert.equal(restored.receipt.originProjectId, fixture.originProjectId)
    assert.notEqual(restored.receipt.targetProjectId, fixture.originProjectId)
    assert.match(restored.receipt.targetProjectId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
    assert.equal(restored.receipt.snapshotGeneration, fixture.snapshotGeneration)
    assert.equal(restored.receipt.requiresRuntimeFreezeGuard, true)

    const storage = path.join(restored.projectPath, '.ai-novel')
    assert.deepEqual(fs.readdirSync(restored.projectPath), ['.ai-novel'])
    assert.deepEqual(fs.readdirSync(restoreParent), [fixture.restoreFolder])
    const manifest = api.parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(path.join(storage, 'project.json'), 'utf8')))
    assert.equal(manifest.projectId, restored.receipt.targetProjectId)
    assert.equal(manifest.createdAt, '2026-12-18T12:00:00.000Z')
    const authority = api.parsePortableTransferAuthority(JSON.parse(
      fs.readFileSync(path.join(storage, 'portable-transfer-authority.json'), 'utf8'),
    ))
    assert.equal(authority.originProjectId, fixture.originProjectId)
    assert.equal(authority.targetProjectId, restored.receipt.targetProjectId)
    assert.equal(authority.receiptId, fixture.transferReceipt)
    assert.equal(authority.snapshotGeneration, fixture.snapshotGeneration)
    assert.equal(authority.portableDatabaseSha256, restored.receipt.portableDatabaseSha256)
    assert.equal(fs.existsSync(path.join(storage, 'portable-runtime-freeze.json')), true)

    // Schema was upgraded to 13 (55 tables + 4 views) and passes SQLite checks.
    const db = openReadonlyDb(Database, path.join(storage, 'project.db'))
    try {
      assertDbHealthy(assert, db)
      const drafts = db.all('SELECT id, chapter_number, status FROM drafts_all ORDER BY chapter_number, id')
      if (fixture.schema === 7) {
        assert.equal(db.get("SELECT project_name FROM project_core WHERE id = 'main'").project_name, '旧版备份')
        assert.deepEqual(drafts, [
          { id: 1, chapter_number: 1, status: 'finalized' },
          { id: 3, chapter_number: 3, status: 'finalized' },
        ])
        assert.deepEqual(db.all('SELECT chapter_number FROM chapter_deletion_operations ORDER BY chapter_number'), [{ chapter_number: 2 }])
        assert.equal(db.get("SELECT COUNT(*) AS n FROM drafts_all WHERE deletion_id <> ''").n, 0)
      } else if (fixture.schema === 8) {
        assert.equal(db.get("SELECT project_name FROM project_core WHERE id = 'main'").project_name, '雨城档案')
        assert.deepEqual(drafts.map(row => [row.chapter_number, row.status]), [
          [1, 'finalized'], [2, 'finalized'], [3, 'finalized'], [4, 'draft'],
        ])
        assert.equal(db.get('SELECT COUNT(*) AS n FROM characters').n, 3)
        assert.equal(db.get('SELECT COUNT(*) AS n FROM finalization_outbox_all').n, 3)
      } else {
        assert.equal(db.get("SELECT COUNT(*) AS n FROM project_core WHERE id = 'main'").n, 0)
        assert.deepEqual(drafts, [{ id: 1, chapter_number: 1, status: 'draft' }])
        assert.equal(db.get('SELECT COUNT(*) AS n FROM review_cycles').n, 1)
        assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_runs').n, 2)
        assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_attempts').n, 2)
        assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_artifacts').n, 2)
      }
    } finally {
      db.close()
    }

    // Replaying the same archive onto the exact same target returns the original receipt (idempotent).
    const replay = await api.restoreProjectArchive({ archivePath, targetRoot: restored.projectPath })
    assert.deepEqual(replay.receipt, restored.receipt)
    assert.equal(replay.projectPath, restored.projectPath)
  })
}

test('schema7 desktop archive: restore -> re-export with host archive package -> restore again keeps deletions/history', async () => {
  const base = workspace()
  const archivePath = path.join(fixturesDir, 'schema7-hard-deleted-middle.ainovel')
  const first = await api.restoreProjectArchive({ archivePath, targetParentDir: path.join(base, 'restore1') })

  const reexported = await api.exportProjectArchive({
    projectPath: first.projectPath,
    outDir: path.join(base, 're-export'),
    snapshotGeneration: 'android-reexport-schema7',
    now: '2026-12-18T13:00:00.000Z',
  })
  assert.equal(reexported.receipt.originProjectId, first.receipt.targetProjectId)
  const inspection = await api.verifyArchive(reexported.archivePath)
  assert.equal(inspection.sourceSchemaVersion, 13)
  assert.equal(inspection.currentSourceSchema, true)
  assert.equal(inspection.projectName, '旧版备份')
  assert.equal(inspection.snapshotGeneration, 'android-reexport-schema7')
  assert.ok(inspection.entries.length >= 4)

  const second = await api.restoreProjectArchive({
    archivePath: reexported.archivePath,
    targetParentDir: path.join(base, 'restore2'),
    now: '2026-12-18T14:00:00.000Z',
  })
  assert.equal(second.receipt.originProjectId, first.receipt.targetProjectId)
  assert.notEqual(second.receipt.targetProjectId, first.receipt.targetProjectId)
  assert.equal(path.basename(second.projectPath), '旧版备份')
  const db = openReadonlyDb(Database, path.join(second.projectPath, '.ai-novel', 'project.db'))
  try {
    assertDbHealthy(assert, db)
    assert.deepEqual(
      db.all("SELECT chapter_number FROM drafts_all WHERE status = 'finalized' ORDER BY chapter_number"),
      [{ chapter_number: 1 }, { chapter_number: 3 }],
    )
    assert.deepEqual(db.all('SELECT chapter_number FROM chapter_deletion_operations ORDER BY chapter_number'), [{ chapter_number: 2 }])
    assert.equal(db.get("SELECT COUNT(*) AS n FROM drafts_all WHERE deletion_id <> ''").n, 0)
  } finally {
    db.close()
  }
})

test('schema11 desktop archive: restore -> re-export with host archive package -> restore keeps review cycle data', async () => {
  const base = workspace()
  const archivePath = path.join(fixturesDir, 'schema11-review-cycle.ainovel')
  const first = await api.restoreProjectArchive({ archivePath, targetParentDir: path.join(base, 'restore1') })

  const reexported = await api.exportProjectArchive({
    projectPath: first.projectPath,
    outDir: path.join(base, 're-export'),
    snapshotGeneration: 'android-reexport-schema11',
    now: '2026-12-18T15:00:00.000Z',
  })
  const inspection = await api.verifyArchive(reexported.archivePath)
  assert.equal(inspection.sourceSchemaVersion, 13)
  assert.equal(inspection.currentSourceSchema, true)
  // No project_core row in this fixture -> no project name, folder falls back to default in restore.
  assert.equal(inspection.projectName, null)

  const second = await api.restoreProjectArchive({
    archivePath: reexported.archivePath,
    targetParentDir: path.join(base, 'restore2'),
  })
  assert.equal(path.basename(second.projectPath), 'restored-project')
  const db = openReadonlyDb(Database, path.join(second.projectPath, '.ai-novel', 'project.db'))
  try {
    assertDbHealthy(assert, db)
    assert.equal(db.get('SELECT COUNT(*) AS n FROM review_cycles').n, 1)
    assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_runs').n, 2)
    assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_attempts').n, 2)
    assert.equal(db.get('SELECT COUNT(*) AS n FROM generation_artifacts').n, 2)
    assert.deepEqual(db.all('SELECT id, chapter_number, status FROM drafts_all'), [{ id: 1, chapter_number: 1, status: 'draft' }])
  } finally {
    db.close()
  }
})
