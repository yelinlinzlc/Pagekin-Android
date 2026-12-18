import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import Database from '../dist/index.mjs'
import { makeTmp, projectRoot } from '../support/helpers.mjs'

const require = createRequire(import.meta.url)
const artifactsDir = path.join(projectRoot, 'artifacts')
const harnessPath = path.join(artifactsDir, 'migration-harness.mjs')
const harnessBuilder = path.join(projectRoot, 'scripts', 'build-migration-harness.mjs')
const distPath = path.join(projectRoot, 'dist', 'index.mjs')

function ensureHarness() {
  const needsBuild = !fs.existsSync(harnessPath)
    || fs.statSync(harnessPath).mtimeMs < fs.statSync(distPath).mtimeMs
    || fs.statSync(harnessPath).mtimeMs < fs.statSync(harnessBuilder).mtimeMs
  if (needsBuild) execFileSync(process.execPath, [harnessBuilder], { cwd: projectRoot, stdio: 'pipe' })
}

const MIGRATION_STEPS = ['M00', 'M01', 'M02', 'M03', 'M04', 'M05', 'M06', 'M07', 'M08', 'M09', 'M10', 'M11', 'M12']

test('upstream real migration chain (baseline -> M00..M12, schema v13) runs on the adapter (in-memory)', async () => {
  ensureHarness()
  const harness = await import(pathToFileURL(harnessPath).href + `?t=${Date.now()}`)
  // The harness bundle's createRequire('better-sqlite3') must resolve to our shim -> dist/index.cjs, never the desktop native better-sqlite3.
  const harnessRequire = createRequire(harnessPath)
  const resolved = harnessRequire.resolve('better-sqlite3')
  assert.equal(resolved, path.join(artifactsDir, 'node_modules', 'better-sqlite3', 'index.cjs'))

  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  harness.initializeLegacyBaselineSchema(db)
  harness.ensureBaselineBlueprintTables(db)
  const registry = harness.getDesktopMigrationRegistry()
  assert.equal(harness.CURRENT_DESKTOP_SCHEMA_VERSION, 13)
  assert.equal(registry.implementations.length, 13)
  assert.equal(registry.recognizedSchemas.length, 30)

  const adapter = new harness.SqliteSchemaAdapter(db)
  const probe = harness.probeSchema(adapter, registry)
  assert.equal(probe.version, 0)
  assert.match(probe.fingerprint, /^[0-9a-f]{64}$/)

  const result = harness.migrateSchema(adapter, registry, harness.CURRENT_DESKTOP_SCHEMA_VERSION)
  assert.equal(result.status, 'schema-verified')
  assert.equal(result.version, 13)
  assert.deepEqual([...result.completedSteps], MIGRATION_STEPS)
  assert.match(result.fingerprint, /^[0-9a-f]{64}$/)
  assert.equal(db.pragma('user_version', { simple: true }), 13)
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  const verified = harness.verifySchema(adapter, registry, 13)
  assert.deepEqual({ ...verified }, { ...probe, version: 13, fingerprint: result.fingerprint })
  const tables = db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().get()
  assert.ok(tables >= 30, `expected >= 30 tables after migration, got ${tables}`)

  // No desktop-native better-sqlite3 was loaded by the harness.
  const loaded = Object.keys(require.cache).filter(k => /better-sqlite3/i.test(k))
  assert.ok(loaded.length >= 1, 'expected the shim package to be loaded')
  assert.ok(loaded.every(k => !k.includes('.pnpm') && !k.includes(`node_modules${path.sep}better-sqlite3${path.sep}prebuilds`)), `unexpected native better-sqlite3 loaded: ${loaded.join(', ')}`)
  db.close()
})

test('upstream migration chain on a WAL file database: persists and re-verifies after close/reopen', async () => {
  ensureHarness()
  const harness = await import(pathToFileURL(harnessPath).href)
  const tmp = makeTmp()
  try {
    const file = tmp.file('project.db')
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    harness.initializeLegacyBaselineSchema(db)
    harness.ensureBaselineBlueprintTables(db)
    const registry = harness.getDesktopMigrationRegistry()
    const first = harness.migrateSchema(new harness.SqliteSchemaAdapter(db), registry, 13)
    assert.equal(first.version, 13)
    // write a row into a migrated table to prove DML works after migration
    db.prepare("INSERT INTO text_metric_versions (metric, version) VALUES (?, ?)").run('tokens', 'test-1')
    assert.equal(db.prepare("SELECT version FROM text_metric_versions WHERE metric = ?").pluck().get('tokens'), 'test-1')
    db.close()

    const reopened = new Database(file, { readonly: true })
    assert.equal(reopened.pragma('journal_mode', { simple: true }), 'wal')
    const adapter = new harness.SqliteSchemaAdapter(reopened)
    const probe = harness.probeSchema(adapter, registry)
    assert.equal(probe.version, 13)
    assert.equal(probe.fingerprint, first.fingerprint)
    const verified = harness.verifySchema(adapter, registry, 13)
    assert.equal(verified.version, 13)
    reopened.close()

    // deterministic schema fingerprint across independent DBs
    const db2 = new Database(':memory:')
    db2.pragma('foreign_keys = ON')
    harness.initializeLegacyBaselineSchema(db2)
    harness.ensureBaselineBlueprintTables(db2)
    const second = harness.migrateSchema(new harness.SqliteSchemaAdapter(db2), registry, 13)
    assert.equal(second.fingerprint, first.fingerprint)
    db2.close()
  } finally { tmp.cleanup() }
})
