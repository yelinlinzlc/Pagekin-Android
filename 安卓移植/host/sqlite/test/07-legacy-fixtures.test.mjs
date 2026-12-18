import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import Database from '../dist/index.mjs'
import { pagekinRoot } from '../support/helpers.mjs'

const fixtureDir = path.join(pagekinRoot, 'electron', 'services', '__tests__')
const fixtures = fs.readdirSync(fixtureDir).filter((name) => /^legacy-v.*\.sql$/.test(name)).sort()
const LEGACY_FILES = [
  'legacy-v092-lazy-schema.sql',
  'legacy-v100-official-schema.sql',
  'legacy-v100-schema.sql',
  'legacy-v110-schema.sql',
  'legacy-v110-schema0-early.sql',
]

// Fingerprint constants copied from upstream electron/services/sqlite-project-migration.ts (QUALIFIED_*_SCHEMA)
const KNOWN_FINGERPRINTS = {
  QUALIFIED_V100_SCHEMA: '5e1ee5e03fa79bbf49694a680316ee74047f45901cd3f8affeaa0a7fda3ea414',
  QUALIFIED_OFFICIAL_V100_SCHEMA: 'c536a35e30f51f681843a2a07a48592cc80e9840abeb7898fcd463297128ccf8',
  QUALIFIED_V110_SCHEMA: '1207fd8203e31503e3cd09ba5b60a959c606ded34a8c8c7774a9e15edc8271ba',
  QUALIFIED_EARLY_V110_SCHEMA: '2504dde08865f758f654d38ae3d972420c28fa60d1f747e92898390455272de6',
  QUALIFIED_OFFICIAL_V100_LAZY_SCHEMA: '29838d67b3b0338b717c7488a7a2841c40fdacbb58598a83358bd73b6bda4673',
  QUALIFIED_V092_LAZY_SCHEMA: '7a34ee78ddace39804d64ce8a42c054f11d9d27a559ff99cbd345921088ba050',
  QUALIFIED_V100_LAZY_SCHEMA: '90ef4323d226be7e5593b8b33c6839656f88c4da5da3d9ebaf9aff9150eb95cb6',
  QUALIFIED_V110_LAZY_SCHEMA: '6482cec23151f65e9fa1b0535cb7f9fa8ab16cfafa7cd264243730f1e54ac7b5',
}

function schemaFingerprint(db) {
  const schema = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
  return crypto.createHash('sha256').update(JSON.stringify(schema)).digest('hex')
}

test('all 5 upstream legacy SQL fixtures exist', () => {
  assert.deepEqual(fixtures, LEGACY_FILES)
  const totalBytes = LEGACY_FILES.reduce((n, f) => n + fs.statSync(path.join(fixtureDir, f)).size, 0)
  assert.ok(totalBytes > 50000, `fixtures total ${totalBytes} bytes`)
})

for (const name of LEGACY_FILES) {
  test(`legacy fixture ${name} loads via exec() with matching upstream schema fingerprint`, () => {
    const sql = fs.readFileSync(path.join(fixtureDir, name), 'utf8')
    const db = new Database(':memory:')
    try {
      // upstream project DBs enable foreign keys explicitly; mirror that
      db.pragma('foreign_keys = ON')
      db.exec(sql)
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
      assert.deepEqual(db.pragma('foreign_key_check'), [])
      const tableCount = db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().get()
      const indexCount = db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").pluck().get()
      const expectedTables = name === 'legacy-v110-schema0-early.sql' ? 11 : (name === 'legacy-v092-lazy-schema.sql' || name === 'legacy-v110-schema.sql' ? 33 : 32)
      assert.equal(tableCount, expectedTables, `${name} tables`)
      assert.equal(indexCount, name === 'legacy-v110-schema0-early.sql' ? 6 : 19, `${name} indexes`)
      // core tables/columns expected by upstream migrations
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_core'").get())
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chapters'").get() || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contents'").get())
      const fp = schemaFingerprint(db)
      const match = Object.entries(KNOWN_FINGERPRINTS).find(([, v]) => v === fp)
      assert.ok(match, `schema fingerprint ${fp} should match an upstream QUALIFIED_*_SCHEMA constant`)
      // can still write/query after exec
      db.exec('CREATE TABLE _probe (k TEXT PRIMARY KEY, v INTEGER)')
      db.prepare('INSERT INTO _probe (k, v) VALUES (?, ?)').run('a', 1)
      assert.deepEqual({ ...db.prepare('SELECT k, v FROM _probe').get() }, { k: 'a', v: 1 })
    } finally { db.close() }
  })
}
