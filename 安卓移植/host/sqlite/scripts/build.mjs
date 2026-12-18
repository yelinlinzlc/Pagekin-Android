// Builds dist/index.mjs, dist/core.cjs, dist/index.cjs (CJS entry exporting the Database class directly,
// matching better-sqlite3's `module.exports = Database`), and copies dist/index.d.ts.
// Usage: node scripts/build.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const require = createRequire(import.meta.url)

function loadEsbuild() {
  const candidates = [
    process.env.ESBUILD_PATH,
    path.resolve(root, '../../../node_modules/esbuild'),
    path.resolve(root, '../../poc/node-host/node_modules/esbuild'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { return require(candidate) } catch { /* try next */ }
  }
  throw new Error('esbuild not found (looked in Pagekin/node_modules and poc/node-host/node_modules); set ESBUILD_PATH')
}

const esbuild = loadEsbuild()
const srcDir = path.join(root, 'src')
const distDir = path.join(root, 'dist')
fs.mkdirSync(distDir, { recursive: true })

const common = {
  entryPoints: [path.join(srcDir, 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  charset: 'utf8',
  keepNames: true,
  logLevel: 'warning',
}

esbuild.buildSync({ ...common, format: 'esm', outfile: path.join(distDir, 'index.mjs') })
esbuild.buildSync({ ...common, format: 'cjs', outfile: path.join(distDir, 'core.cjs') })

const cjsEntry = `'use strict'
// better-sqlite3 parity: require('better-sqlite3') returns the Database class itself.
const core = require('./core.cjs')
const Database = core.Database
const SqliteError = core.SqliteError
module.exports = Database
module.exports.SqliteError = SqliteError
Object.defineProperty(Database, 'Database', { value: Database, enumerable: false, configurable: true, writable: true })
Object.defineProperty(Database, 'default', { value: Database, enumerable: false, configurable: true, writable: true })
`
fs.writeFileSync(path.join(distDir, 'index.cjs'), cjsEntry)

fs.copyFileSync(path.join(srcDir, 'index.d.ts'), path.join(distDir, 'index.d.ts'))

const mjs = fs.readFileSync(path.join(distDir, 'index.mjs'), 'utf8')
const cjs = fs.readFileSync(path.join(distDir, 'core.cjs'), 'utf8')
console.log(`built dist: index.mjs ${mjs.length}B, core.cjs ${cjs.length}B, index.cjs ${cjsEntry.length}B, index.d.ts`)
console.log('esbuild', esbuild.version, 'node', process.version)
