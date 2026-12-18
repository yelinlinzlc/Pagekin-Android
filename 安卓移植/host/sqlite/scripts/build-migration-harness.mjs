// Bundles upstream Pagekin electron/migrations production modules (baseline-schema, baseline-blueprint-schema,
// desktop-registry, runner, sqlite-schema-adapter + m01..m12) into artifacts/migration-harness.mjs with
// `better-sqlite3` aliased to this adapter. Read-only w.r.t. upstream sources.
// Usage: node scripts/build-migration-harness.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const pagekin = path.resolve(root, '../../..')
const require = createRequire(import.meta.url)

function loadEsbuild() {
  for (const c of [process.env.ESBUILD_PATH, path.resolve(root, '../../../node_modules/esbuild'), path.resolve(root, '../../poc/node-host/node_modules/esbuild')].filter(Boolean)) {
    try { return require(c) } catch { /* next */ }
  }
  throw new Error('esbuild not found')
}
const esbuild = loadEsbuild()
const artifacts = path.join(root, 'artifacts')
fs.mkdirSync(artifacts, { recursive: true })

// Upstream migration m05 imports avatar-image.ts which imports { nativeImage } from 'electron' at module top level
// (detectAvatarExtension/avatarMime only inspect magic bytes). Provide a harmless shim for the harness.
const electronShim = path.join(artifacts, 'electron-shim.mjs')
fs.writeFileSync(electronShim, [
  'export const nativeImage = { createFromBuffer() { throw new Error("nativeImage is not available in the migration harness") } }',
  `export const app = { getPath() { return ${JSON.stringify(artifacts)} }, getName() { return 'pagekin-harness' }, isPackaged: false }`,
  'export default { nativeImage, app }',
  '',
].join('\n'))

const entry = `
export { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION, installKnownDonorAvatarColumn } from './electron/migrations/desktop-registry'
export { migrateSchema, probeSchema, verifySchema } from './electron/migrations/runner'
export { SqliteSchemaAdapter, sqliteSchemaFingerprint } from './electron/migrations/sqlite-schema-adapter'
export { initializeLegacyBaselineSchema, applyBaselineTables } from './electron/migrations/baseline-schema'
export { ensureBaselineBlueprintTables } from './electron/migrations/baseline-blueprint-schema'
export { default as AdapterDatabase, Database as NamedAdapterDatabase, SqliteError } from 'better-sqlite3'
`

const outfile = path.join(artifacts, 'migration-harness.mjs')
const result = esbuild.buildSync({
  stdin: { contents: entry, resolveDir: pagekin, loader: 'ts', sourcefile: 'pagekin-migration-harness-entry.ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  charset: 'utf8',
  keepNames: true,
  outfile,
  external: ['node:*'],
  alias: { 'better-sqlite3': path.join(root, 'dist', 'index.mjs'), electron: electronShim },
  metafile: true,
  logLevel: 'warning',
})
const text = fs.readFileSync(outfile, 'utf8')
const leftoverRequire = [...text.matchAll(/require\d*\(\s*["']better-sqlite3["']\s*\)/g)].length
const usesAdapter = text.includes('The database connection is not open') && text.includes('node:sqlite')
const inputs = Object.keys(result.metafile.inputs).filter(k => /(^|\/)electron\/(migrations|services\/avatar-image)/.test(k.replaceAll('\\', '/'))).sort()

// Upstream loads better-sqlite3 through `const require = createRequire(import.meta.url); require('better-sqlite3')`.
// esbuild does NOT rewrite that call through --alias (the local `require` binding shadows the global), so we also
// provide the realistic integration form: a `node_modules/better-sqlite3` shim package next to the bundle that
// forwards to our adapter. This mirrors shipping the adapter as the `better-sqlite3` package in the Android Node project.
const shimDir = path.join(artifacts, 'node_modules', 'better-sqlite3')
fs.mkdirSync(shimDir, { recursive: true })
fs.writeFileSync(path.join(shimDir, 'package.json'), JSON.stringify({
  name: 'better-sqlite3',
  version: '0.0.0-pagekin-host-sqlite-shim',
  private: true,
  main: './index.cjs',
  exports: { '.': { require: './index.cjs', import: './index.mjs', default: './index.cjs' } },
}, null, 2) + '\n')
fs.writeFileSync(path.join(shimDir, 'index.cjs'), "'use strict'\nmodule.exports = require('../../../dist/index.cjs')\n")
fs.writeFileSync(path.join(shimDir, 'index.mjs'), "export { default, Database, SqliteError, Statement, mapSqliteError } from '../../../dist/index.mjs'\n")

console.log(`built ${path.relative(root, outfile)}: ${text.length}B, inputs=${Object.keys(result.metafile.inputs).length}, upstream electron/ modules=${inputs.length}, runtime require("better-sqlite3") calls=${leftoverRequire} (resolved by artifacts/node_modules shim), usesAdapter=${usesAdapter}`)
console.log('upstream modules:', inputs.map(i => i.replace(/^(\.\.\/)+/, '')).join(', '))
