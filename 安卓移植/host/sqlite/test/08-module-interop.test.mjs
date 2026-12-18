import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import Database, { Database as NamedDatabase, SqliteError } from '../dist/index.mjs'
import { distCjs, projectRoot } from '../support/helpers.mjs'

const require = createRequire(import.meta.url)

test('CJS entry: require() returns the Database class itself (better-sqlite3 parity)', () => {
  const CjsDatabase = require(distCjs)
  assert.equal(typeof CjsDatabase, 'function')
  assert.equal(CjsDatabase, CjsDatabase.default)
  assert.equal(CjsDatabase.Database, CjsDatabase)
  assert.equal(CjsDatabase.SqliteError.name, 'SqliteError')
  const db = new CjsDatabase(':memory:')
  db.exec('CREATE TABLE t (x)')
  db.prepare('INSERT INTO t VALUES (?)').run(1)
  assert.equal(db.prepare('SELECT x FROM t').pluck().get(), 1)
  let err = null
  try { db.prepare('SELEC 1') } catch (e) { err = e }
  assert.equal(err instanceof CjsDatabase.SqliteError, true)
  assert.equal(err.code, 'SQLITE_ERROR')
  db.close()
})

test('package entry: require(package dir) resolves via package.json main to the class', () => {
  const Pkg = require('..')
  assert.equal(typeof Pkg, 'function')
  assert.equal(Pkg, require(distCjs))
  assert.equal(Pkg.name, 'Database')
  const db = new Pkg(':memory:')
  assert.equal(db.prepare('SELECT 1 AS v').get().v, 1)
  db.close()
})

test('ESM entry: default export === named Database; import of CJS file default is the class', async () => {
  assert.equal(Database, NamedDatabase)
  assert.equal(Database.name, 'Database')
  const ns = await import(pathToFileURL(distCjs).href)
  assert.equal(ns.default, require(distCjs))
})

function loadEsbuild() {
  for (const c of [path.resolve(projectRoot, '../../../node_modules/esbuild'), path.resolve(projectRoot, '../../poc/node-host/node_modules/esbuild')]) {
    try { return require(c) } catch { /* next */ }
  }
  return null
}

test('esbuild alias: direct `import Database from "better-sqlite3"` is rewritten to the adapter', () => {
  const esbuild = loadEsbuild()
  if (!esbuild) { console.log('esbuild not available, skipping'); return }

  const snippet = `
import Database, { SqliteError } from 'better-sqlite3'
const db = new Database(':memory:')
db.exec('CREATE TABLE t (v TEXT)')
db.prepare('INSERT INTO t VALUES (?)').run('ok')
const value = db.prepare('SELECT v FROM t').pluck().get()
let err = null
try { db.prepare('SELEC').get() } catch (e) { err = [e.name, e.code, e instanceof SqliteError] }
db.close()
console.log(JSON.stringify({ value, ctor: Database.name, err }))
`
  const outDir = path.join(projectRoot, 'artifacts', 'esbuild-alias-test')
  fs.mkdirSync(outDir, { recursive: true })
  const outfile = path.join(outDir, 'bundle-import.mjs')
  esbuild.buildSync({
    stdin: { contents: snippet, resolveDir: projectRoot, loader: 'ts', sourcefile: 'alias-snippet.ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    external: ['node:*'],
    alias: { 'better-sqlite3': path.join(projectRoot, 'dist', 'index.mjs') },
    logLevel: 'silent',
  })
  const bundleText = fs.readFileSync(outfile, 'utf8')
  assert.equal(/from\s+["']better-sqlite3["']|require\d*\(\s*["']better-sqlite3["']\s*\)/.test(bundleText), false, 'alias should eliminate better-sqlite3 specifiers')
  assert.equal(/__require\("node:sqlite"\)/.test(bundleText), false, 'alias must point to the ESM build so node:sqlite stays a static import')
  assert.ok(bundleText.includes('The database connection is not open'), 'bundle should contain the adapter implementation')
  const run = spawnSync(process.execPath, [outfile], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(run.stdout.trim()), { value: 'ok', ctor: 'Database', err: ['SqliteError', 'SQLITE_ERROR', true] })
})

test('esbuild + upstream createRequire pattern: alias does NOT rewrite shadowed require; node_modules/better-sqlite3 shim supplies the adapter', () => {
  const esbuild = loadEsbuild()
  if (!esbuild) { console.log('esbuild not available, skipping'); return }
  // Ensure the shim package exists (built by scripts/build-migration-harness.mjs).
  const shimIndex = path.join(projectRoot, 'artifacts', 'node_modules', 'better-sqlite3', 'index.cjs')
  if (!fs.existsSync(shimIndex)) {
    execFileSync(process.execPath, [path.join(projectRoot, 'scripts', 'build-migration-harness.mjs')], { cwd: projectRoot, stdio: 'pipe' })
  }

  const snippet = `
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const db = new Database(':memory:')
db.exec('CREATE TABLE t (v TEXT)')
db.prepare('INSERT INTO t VALUES (?)').run('ok')
const value = db.prepare('SELECT v FROM t').pluck().get()
const sqliteVersion = db.prepare('SELECT sqlite_version() AS v').pluck().get()
let err = null
try { db.prepare('SELEC 1') } catch (e) { err = [e.name, e.code, e instanceof Database.SqliteError] }
db.close()
console.log(JSON.stringify({ value, sqliteVersion, err }))
`
  const outDir = path.join(projectRoot, 'artifacts', 'esbuild-alias-test')
  fs.mkdirSync(outDir, { recursive: true })
  const outfile = path.join(outDir, 'bundle-createRequire.mjs')
  esbuild.buildSync({
    stdin: { contents: snippet, resolveDir: projectRoot, loader: 'ts', sourcefile: 'alias-require-snippet.ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    external: ['node:*'],
    alias: { 'better-sqlite3': path.join(projectRoot, 'dist', 'index.mjs') },
    logLevel: 'silent',
  })
  const bundleText = fs.readFileSync(outfile, 'utf8')
  // esbuild keeps `requireN("better-sqlite3")` because the local const shadows the global `require` — measured fact.
  assert.match(bundleText, /require\d*\(\s*["']better-sqlite3["']\s*\)/, 'createRequire(require) call is intentionally left as a runtime require')
  const bundleRequire = createRequire(outfile)
  assert.equal(bundleRequire.resolve('better-sqlite3'), shimIndex, 'runtime resolution must hit the shim inside this project, not desktop node_modules')
  const run = spawnSync(process.execPath, [outfile], { encoding: 'utf8', env: { ...process.env } })
  assert.equal(run.status, 0, run.stderr)
  const parsed = JSON.parse(run.stdout.trim())
  assert.equal(parsed.value, 'ok')
  assert.equal(parsed.sqliteVersion, process.versions.sqlite, 'must be node:sqlite (same SQLite as the Node runtime), proving the adapter ran')
  assert.deepEqual(parsed.err, ['SqliteError', 'SQLITE_ERROR', true])
})
