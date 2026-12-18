import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadFixtureBuilder,
  loadHostSqlite,
  workspace,
  sha256,
  sha256File,
  listTree,
  openReadonlyDb,
  assertDbHealthy,
} from './helpers.mjs'

const api = await loadApi()
const fixtures = await loadFixtureBuilder()
const Database = await loadHostSqlite()
const NOW_EXPORT = '2026-12-18T10:00:00.000Z'
const NOW_RESTORE = '2026-12-19T01:02:03.000Z'

function authorTree(tree) {
  return tree.filter(entry => !/^project\.db-(wal|shm|journal)$/u.test(path.posix.basename(entry)))
}

test('restoreProjectArchive installs a new copy preserving author data, authority and redaction rules', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '铜钥匙' })
  const sourceTreeBefore = listTree(info.storageRoot)
  const sourceManifestBefore = fs.readFileSync(path.join(info.storageRoot, 'project.json'))
  const sourceDbShaBefore = sha256File(info.databasePath)

  const exported = await api.exportProjectArchive({
    projectPath: info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-roundtrip-1',
    now: NOW_EXPORT,
  })
  // Export must be read-only on the source database/project (main DB bytes + authored files unchanged; SQLite may
  // create its standard -wal/-shm sidecars through the read-only snapshot connection, which we ignore here).
  assert.equal(sha256File(info.databasePath), sourceDbShaBefore)
  assert.deepEqual(authorTree(listTree(info.storageRoot)), authorTree(sourceTreeBefore))
  assert.equal(fs.readFileSync(path.join(info.storageRoot, 'project.json')).equals(sourceManifestBefore), true)

  const inspection = await api.verifyArchive(exported.archivePath)
  assert.equal(inspection.projectName, '铜钥匙')

  const restoreParent = path.join(base, 'restore')
  const events = []
  const restored = await api.restoreProjectArchive({
    archivePath: exported.archivePath,
    targetParentDir: restoreParent,
    now: NOW_RESTORE,
    onProgress: event => events.push(event),
  })

  // 1) Receipt + progress + placement
  assert.equal(restored.archivePath, path.resolve(exported.archivePath))
  assert.equal(restored.projectPath, path.join(restoreParent, '铜钥匙'))
  assert.equal(restored.receipt.targetProjectRoot, restored.projectPath)
  assert.equal(restored.receipt.originProjectId, info.projectId)
  assert.notEqual(restored.receipt.targetProjectId, info.projectId)
  assert.match(restored.receipt.targetProjectId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  assert.equal(restored.receipt.snapshotGeneration, 'gen-roundtrip-1')
  assert.match(restored.receipt.portableDatabaseSha256, /^[a-f0-9]{64}$/u)
  assert.equal(restored.receipt.requiresRuntimeFreezeGuard, true)
  assert.deepEqual(events.map(event => event.phase), ['start', 'extracted', 'installing', 'reserved', 'committed', 'done'])
  assert.ok(events.every(event => event.archivePath === restored.archivePath))
  assert.ok(events.every(event => event.targetRoot === restored.projectPath))
  assert.ok(typeof restored.elapsedMs === 'number' && restored.elapsedMs > 0)

  // 2) New copy layout: no install marker / journal / sqlite sidecars left behind.
  assert.deepEqual(fs.readdirSync(restored.projectPath), ['.ai-novel'])
  assert.deepEqual(fs.readdirSync(restoreParent), ['铜钥匙'])
  const restoredStorage = path.join(restored.projectPath, '.ai-novel')
  const restoredTree = listTree(restoredStorage)
  assert.deepEqual(restoredTree, [
    'avatars/',
    `avatars/${info.seed.avatarPath.split('/')[1]}/`,
    `avatars/${info.seed.avatarPath.split('/')[1]}/1-${info.seed.avatarSha256}.png`,
    'portable-knowledge-source.json',
    'portable-runtime-freeze.json',
    'portable-transfer-authority.json',
    'project.db',
    'project.db-shm',
    'project.db-wal',
    'project.json',
    'prompts/',
    'prompts/system-zh.txt',
    'skills/',
    'skills/demo-skill/',
    'skills/demo-skill/SKILL.md',
    'skills/demo-skill/reference/',
    'skills/demo-skill/reference/notes.txt',
    'writing-skills.json',
  ])
  const restoredManifest = api.parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(path.join(restoredStorage, 'project.json'), 'utf8')))
  assert.equal(restoredManifest.projectId, restored.receipt.targetProjectId)
  assert.notEqual(restoredManifest.projectId, info.projectId)
  assert.equal(restoredManifest.createdAt, NOW_RESTORE)
  const restoredAuthority = api.parsePortableTransferAuthority(JSON.parse(
    fs.readFileSync(path.join(restoredStorage, 'portable-transfer-authority.json'), 'utf8'),
  ))
  assert.equal(restoredAuthority.originProjectId, info.projectId)
  assert.equal(restoredAuthority.targetProjectId, restored.receipt.targetProjectId)
  assert.equal(restoredAuthority.receiptId, inspection.transferReceiptIds[0])
  assert.equal(restoredAuthority.snapshotGeneration, 'gen-roundtrip-1')
  assert.equal(restoredAuthority.portableDatabaseSha256, restored.receipt.portableDatabaseSha256)
  assert.equal(restoredAuthority.requiresRuntimeFreezeGuard, true)
  const restoredFreeze = JSON.parse(fs.readFileSync(path.join(restoredStorage, 'portable-runtime-freeze.json'), 'utf8'))
  assert.equal(restoredFreeze.version, 1)
  assert.equal(restoredFreeze.originProjectId, info.projectId)
  assert.equal(restoredFreeze.snapshotGeneration, 'gen-roundtrip-1')
  assert.equal(fs.readFileSync(path.join(restoredStorage, 'portable-knowledge-source.json'), 'utf8'), '{"version":1,"documents":[]}\n')

  // 3) Source still untouched after restore.
  assert.equal(sha256File(info.databasePath), sourceDbShaBefore)
  assert.equal(fs.readFileSync(path.join(info.storageRoot, 'project.json')).equals(sourceManifestBefore), true)
  assert.deepEqual(authorTree(listTree(info.storageRoot)), authorTree(sourceTreeBefore))

  // 4) Raw assets and avatar bytes match the source project byte-for-byte.
  for (const relative of ['prompts/system-zh.txt', 'skills/demo-skill/SKILL.md', 'skills/demo-skill/reference/notes.txt', 'writing-skills.json']) {
    assert.equal(
      fs.readFileSync(path.join(restoredStorage, ...relative.split('/'))).equals(fs.readFileSync(path.join(info.storageRoot, ...relative.split('/')))),
      true,
      `asset ${relative} must round-trip`,
    )
  }
  assert.equal(sha256File(path.join(restoredStorage, ...info.seed.avatarPath.split('/'))), info.seed.avatarSha256)

  // 5) Compare real SQLite contents (source vs restored copy).
  const src = openReadonlyDb(Database, info.databasePath)
  const dst = openReadonlyDb(Database, path.join(restoredStorage, 'project.db'))
  try {
    assertDbHealthy(assert, src)
    assertDbHealthy(assert, dst)

    const coreSql = "SELECT project_name, genre, target_audience, total_chapters, words_per_chapter, writing_language FROM project_core WHERE id = 'main'"
    assert.deepEqual(dst.get(coreSql), src.get(coreSql))
    assert.deepEqual(dst.get(coreSql), {
      project_name: '铜钥匙', genre: '悬疑', target_audience: '成年读者',
      total_chapters: 20, words_per_chapter: 3000, writing_language: 'zh-CN',
    })

    const draftsSql = `SELECT d.id, d.chapter_number, d.version, d.status, d.source, d.word_count, c.body
      FROM drafts_all d JOIN contents c ON c.id = d.content_id ORDER BY d.id`
    assert.deepEqual(dst.all(draftsSql), src.all(draftsSql))
    assert.equal(dst.all(draftsSql).length, 1)
    assert.equal(dst.all(draftsSql)[0].body, info.seed.body)

    const outboxSql = `SELECT finalization_id, draft_id, chapter_number, chapter_title, content_hash, content_revision,
      content_snapshot, target_file_name, publication_status FROM finalization_outbox_all ORDER BY finalization_id`
    assert.deepEqual(dst.all(outboxSql), src.all(outboxSql))
    assert.equal(src.all('SELECT last_error FROM finalization_outbox_all')[0].last_error, 'C:\\错误\\token-绝不外带')
    assert.deepEqual(dst.all('SELECT last_error FROM finalization_outbox_all'), [{ last_error: '' }])

    assert.deepEqual(
      dst.all('SELECT character_id, name, role FROM characters ORDER BY rowid'),
      src.all('SELECT character_id, name, role FROM characters ORDER BY rowid'),
    )
    const avatarSql = 'SELECT character_id, asset_revision, relative_path, content_hash, mime, byte_size FROM character_avatar_assets'
    assert.deepEqual(dst.all(avatarSql), src.all(avatarSql))
    assert.deepEqual(dst.all('SELECT source_reference FROM character_avatar_assets'), [{ source_reference: '' }])
    assert.equal(src.all('SELECT source_reference FROM character_avatar_assets')[0].source_reference, 'avatar.png')

    // Redacted projection: recovery candidate keeps safe author facts, drops secret reason/hash.
    const recovery = dst.all('SELECT candidate_id, source_snapshot, source_hash, failure_reason, status, visible_text, content_hash FROM recovery_candidates')
    assert.equal(recovery.length, 1)
    assert.deepEqual(JSON.parse(recovery[0].source_snapshot), {
      chapterNumber: 2, title: '第二章', role: '推进', purpose: '追踪', keyEvents: '发现线索', characters: ['林澈'],
    })
    assert.equal(recovery[0].source_hash, '')
    assert.equal(recovery[0].failure_reason, '')
    assert.equal(recovery[0].status, 'pending')
    assert.equal(src.all('SELECT failure_reason FROM recovery_candidates')[0].failure_reason, 'secretRef=token-绝不外带')

    // Generation ledger projections: neutralised where machine authority, preserved where safe.
    const roots = dst.all('SELECT root_action_id, action_json, budget_json FROM generation_roots')
    assert.deepEqual(roots, [{
      root_action_id: 'root-1',
      action_json: '{"rootActionId":"root-1","operation":"draft","status":"active"}',
      budget_json: JSON.stringify({ maxPhysicalRequests: 2, maxTokenLiability: 1000, maxOutputPerRequest: 500, maxActiveElapsedMs: 1000 }),
    }])
    const runs = dst.all('SELECT run_id, binding_json, status FROM generation_runs')
    assert.deepEqual(runs, [{ run_id: 'run-1', binding_json: '{}', status: 'running' }])
    const attempts = dst.all('SELECT attempt_id, attempt_json, usage_receipt_json FROM generation_attempts')
    assert.deepEqual(attempts, [{
      attempt_id: 'attempt-1',
      attempt_json: JSON.stringify({ attemptId: 'attempt-1', rootActionId: 'root-1', status: 'unknown', reservedTokens: 500, requestedOutputTokens: 400 }),
      usage_receipt_json: null,
    }])
    const artifacts = dst.all('SELECT artifact_id, artifact_json, revision, status FROM generation_artifacts')
    assert.equal(artifacts.length, 1)
    const artifact = JSON.parse(artifacts[0].artifact_json)
    assert.deepEqual(Object.keys(artifact).sort(), ['artifactId', 'attemptId', 'revision', 'rootActionId', 'text', 'textHash'])
    assert.equal(artifact.text, '候选续写 C:\\作者设定\\地点')
    assert.equal(artifacts[0].status, 'partial')

    const importRuns = dst.all('SELECT id, source_display_json, source_fingerprint, manifest_fingerprint, execution_owner, execution_epoch, lease_expires_at FROM import_runs')
    assert.deepEqual(importRuns, [{
      id: 'import-1',
      source_display_json: JSON.stringify([{ displayName: '资料.txt', mediaType: 'text/plain', size: 12 }]),
      source_fingerprint: '',
      manifest_fingerprint: '',
      execution_owner: '',
      execution_epoch: 0,
      lease_expires_at: 0,
    }])
    assert.equal(dst.get('SELECT COUNT(*) AS n FROM import_legacy_identity_bridge').n, 0)
    assert.equal(src.get('SELECT COUNT(*) AS n FROM import_legacy_identity_bridge').n, 1)
    for (const table of ['text_metric_versions', 'llm_calls']) {
      assert.equal(dst.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0)
    }

    // Key-table row counts that should be preserved end-to-end.
    for (const table of ['project_core', 'contents', 'drafts_all', 'finalization_outbox_all', 'characters',
      'character_avatar_assets', 'character_identity_approvals', 'character_relationships', 'generation_roots',
      'generation_runs', 'generation_attempts', 'generation_artifacts', 'import_runs', 'blueprints', 'reviews']) {
      assert.equal(
        dst.get(`SELECT COUNT(*) AS n FROM ${table}`).n,
        src.get(`SELECT COUNT(*) AS n FROM ${table}`).n,
        `row count mismatch for ${table}`,
      )
    }
  } finally {
    src.close()
    dst.close()
  }

  // 6) Restored SQLite file must not contain raw machine secrets either.
  const restoredDbBytes = fs.readFileSync(path.join(restoredStorage, 'project.db'))
  for (const secret of ['token-绝不外带', 'legacy-secret', 'C:\\错误', 'C:\\Users\\writer', 'rawReceipt']) {
    assert.equal(restoredDbBytes.includes(Buffer.from(secret, 'utf8')), false, `restored DB must not contain ${secret}`)
  }
})

test('restore is idempotent for the same target, picks fresh sibling names, and protects occupied folders', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '铜钥匙' })
  const exported = await api.exportProjectArchive({
    projectPath: info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-idem',
    now: NOW_EXPORT,
  })
  const restoreParent = path.join(base, 'restore')

  const first = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: restoreParent, now: NOW_RESTORE })
  assert.equal(path.basename(first.projectPath), '铜钥匙')
  const second = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: restoreParent, now: NOW_RESTORE })
  assert.equal(path.basename(second.projectPath), '铜钥匙-2')
  assert.notEqual(second.receipt.targetProjectId, first.receipt.targetProjectId)
  const third = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: restoreParent, now: NOW_RESTORE })
  assert.equal(path.basename(third.projectPath), '铜钥匙-3')
  assert.deepEqual(fs.readdirSync(restoreParent).sort(), ['铜钥匙', '铜钥匙-2', '铜钥匙-3'])

  // Same archive + exact same targetRoot: upstream recognises the already-installed copy and returns the same receipt.
  const manifestBefore = fs.readFileSync(path.join(first.projectPath, '.ai-novel', 'project.json'))
  const dbBefore = sha256File(path.join(first.projectPath, '.ai-novel', 'project.db'))
  const replay = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: first.projectPath, now: '2020-01-01T00:00:00.000Z' })
  assert.deepEqual(replay.receipt, first.receipt)
  assert.equal(replay.projectPath, first.projectPath)
  assert.equal(fs.readFileSync(path.join(first.projectPath, '.ai-novel', 'project.json')).equals(manifestBefore), true)
  assert.equal(sha256File(path.join(first.projectPath, '.ai-novel', 'project.db')), dbBefore)

  // Different archive targeting an occupied project folder: refused, existing copy untouched.
  const otherInfo = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects2'), name: '另一本书', seed: false, rawAssets: false })
  const otherExport = await api.exportProjectArchive({ projectPath: otherInfo.root, outDir: path.join(base, 'out2'), now: NOW_EXPORT })
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: otherExport.archivePath, targetRoot: first.projectPath }),
    error => error.code === 'PORTABLE_RESTORE_TARGET_EXISTS',
  )
  assert.equal(sha256File(path.join(first.projectPath, '.ai-novel', 'project.db')), dbBefore)

  // Occupied folder with foreign content via targetRoot: refused before any mutation.
  const occupied = path.join(base, 'occupied')
  fs.mkdirSync(occupied)
  fs.writeFileSync(path.join(occupied, 'keep.txt'), 'do not touch', 'utf8')
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: occupied }),
    error => error.code === 'PORTABLE_RESTORE_TARGET_EXISTS',
  )
  assert.deepEqual(fs.readdirSync(occupied), ['keep.txt'])
  assert.equal(fs.readFileSync(path.join(occupied, 'keep.txt'), 'utf8'), 'do not touch')
  assert.deepEqual(listTree(occupied), ['keep.txt'])

  // Existing plain file at targetRoot: unsafe target, file preserved.
  const occupiedFile = path.join(base, 'occupied.txt')
  fs.writeFileSync(occupiedFile, 'file', 'utf8')
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: occupiedFile }),
    error => error.code === 'PORTABLE_RESTORE_UNSAFE_TARGET',
  )
  assert.equal(fs.readFileSync(occupiedFile, 'utf8'), 'file')
  assert.equal(fs.readdirSync(restoreParent).some(name => name.includes('restore')), false)

  // Explicit newProjectId: the restored copy uses the caller-provided project id.
  const fixedId = '11111111-1111-4111-8111-111111111111'
  const fixed = await api.restoreProjectArchive({
    archivePath: exported.archivePath,
    targetRoot: path.join(base, 'fixed-id-copy'),
    newProjectId: fixedId,
  })
  assert.equal(fixed.receipt.targetProjectId, fixedId)
  assert.equal(
    api.parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(path.join(fixed.projectPath, '.ai-novel', 'project.json'), 'utf8'))).projectId,
    fixedId,
  )
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: path.join(base, 'fixed-id-copy-2'), newProjectId: info.projectId }),
    error => error.code === 'PORTABLE_RESTORE_INVALID',
  )
})

test('restored copy can be exported and restored again (chain) and minimal projects round-trip', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '铜钥匙' })
  const firstArchive = await api.exportProjectArchive({
    projectPath: info.root, outDir: path.join(base, 'out1'), snapshotGeneration: 'gen-1', now: NOW_EXPORT,
  })
  const firstCopy = await api.restoreProjectArchive({ archivePath: firstArchive.archivePath, targetParentDir: path.join(base, 'restore1'), now: NOW_RESTORE })

  const secondArchive = await api.exportProjectArchive({
    projectPath: firstCopy.projectPath,
    outFile: path.join(base, 'out2', 'second.ainovel'),
    snapshotGeneration: 'gen-2',
    now: '2026-12-20T00:00:00.000Z',
  })
  assert.equal(secondArchive.receipt.originProjectId, firstCopy.receipt.targetProjectId)
  const verified = await api.verifyArchive(secondArchive.archivePath)
  assert.equal(verified.sourceSchemaVersion, 13)
  assert.equal(verified.projectName, '铜钥匙')
  assert.equal(verified.snapshotGeneration, 'gen-2')

  fs.mkdirSync(path.join(base, 'restore2'), { recursive: true })
  const secondCopy = await api.restoreProjectArchive({
    archivePath: secondArchive.archivePath,
    targetRoot: path.join(base, 'restore2', '副本二'),
    now: '2026-12-21T00:00:00.000Z',
  })
  assert.equal(secondCopy.receipt.originProjectId, firstCopy.receipt.targetProjectId)
  assert.notEqual(secondCopy.receipt.targetProjectId, firstCopy.receipt.targetProjectId)
  const copyDb = openReadonlyDb(Database, path.join(secondCopy.projectPath, '.ai-novel', 'project.db'))
  try {
    assertDbHealthy(assert, copyDb)
    assert.equal(copyDb.get("SELECT project_name FROM project_core WHERE id = 'main'").project_name, '铜钥匙')
    assert.deepEqual(
      copyDb.all('SELECT d.chapter_number, d.status, c.body FROM drafts_all d JOIN contents c ON c.id = d.content_id ORDER BY d.id'),
      [{ chapter_number: 1, status: 'finalized', body: info.seed.body }],
    )
  } finally {
    copyDb.close()
  }
  assert.equal(
    sha256File(path.join(secondCopy.projectPath, '.ai-novel', ...info.seed.avatarPath.split('/'))),
    info.seed.avatarSha256,
  )

  // Minimal project (no seeded rows, no raw assets, no avatars).
  const minimal = fixtures.createFixtureProject({ parentDir: path.join(base, 'minimal-projects'), name: '空白书', seed: false, rawAssets: false })
  const minimalArchive = await api.exportProjectArchive({ projectPath: minimal.root, outDir: path.join(base, 'min-out'), now: NOW_EXPORT })
  const minimalInspection = await api.verifyArchive(minimalArchive.archivePath)
  assert.equal(minimalInspection.entries.length, 4)
  const minimalRestored = await api.restoreProjectArchive({ archivePath: minimalArchive.archivePath, targetParentDir: path.join(base, 'min-restore'), now: NOW_RESTORE })
  assert.equal(path.basename(minimalRestored.projectPath), '空白书')
  assert.deepEqual(listTree(path.join(minimalRestored.projectPath, '.ai-novel')), [
    'portable-knowledge-source.json',
    'portable-runtime-freeze.json',
    'portable-transfer-authority.json',
    'project.db',
    'project.db-shm',
    'project.db-wal',
    'project.json',
  ])
  const minimalDb = openReadonlyDb(Database, path.join(minimalRestored.projectPath, '.ai-novel', 'project.db'))
  try {
    assertDbHealthy(assert, minimalDb)
    assert.equal(minimalDb.get("SELECT project_name FROM project_core WHERE id = 'main'").project_name, '空白书')
    assert.equal(minimalDb.get('SELECT COUNT(*) AS n FROM drafts_all').n, 0)
  } finally {
    minimalDb.close()
  }
})

test('restore cancellation returns PORTABLE_RESTORE_CANCELLED and leaves no staging/target/journal', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '铜钥匙', seed: false, rawAssets: false })
  const exported = await api.exportProjectArchive({ projectPath: info.root, outDir: path.join(base, 'out'), now: NOW_EXPORT })
  const parent = path.join(base, 'restore')
  fs.mkdirSync(parent)

  // Pre-aborted signal
  const pre = new AbortController()
  pre.abort()
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: parent, signal: pre.signal }),
    error => error.name === 'ProjectRestoreServiceError' && error.code === 'PORTABLE_RESTORE_CANCELLED',
  )
  assert.deepEqual(fs.readdirSync(parent), [])

  // Abort right after staging was extracted/validated (before target/journal creation)
  const mid = new AbortController()
  await assert.rejects(
    () => api.restoreProjectArchive({
      archivePath: exported.archivePath,
      targetRoot: path.join(parent, 'copy'),
      signal: mid.signal,
      __testHooks: { afterStagingCaptured: () => mid.abort() },
    }),
    error => error.name === 'ProjectRestoreServiceError' && error.code === 'PORTABLE_RESTORE_CANCELLED',
  )
  assert.deepEqual(fs.readdirSync(parent), [])
  assert.equal(api.archiveErrorCode(Object.assign(new Error('PORTABLE_RESTORE_CANCELLED'), { code: 'PORTABLE_RESTORE_CANCELLED' })), 'PORTABLE_RESTORE_CANCELLED')
})
