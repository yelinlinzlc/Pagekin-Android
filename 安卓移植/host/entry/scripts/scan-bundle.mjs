// Scans the built bundle for leftover bare specifiers and verifies the node_modules shims resolve.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scanBundle, entryRoot } from './build.mjs'

const outfile = path.join(entryRoot, 'dist', 'pagekin-host.mjs')
if (!fs.existsSync(outfile)) {
  console.error('missing dist/pagekin-host.mjs — run `npm run build` first')
  process.exit(1)
}
const text = fs.readFileSync(outfile, 'utf8')
const scan = scanBundle(text)
const req = createRequire(pathToFileURL(outfile))
const resolved = {}
for (const spec of ['better-sqlite3', 'electron']) {
  try { resolved[spec] = path.relative(entryRoot, req.resolve(spec)).replace(/\\/g, '/') } catch (error) { resolved[spec] = `ERROR: ${error.message}` }
}
const report = {
  file: 'dist/pagekin-host.mjs',
  bytes: fs.statSync(outfile).size,
  scan,
  resolvedFromBundle: resolved,
  checks: {
    noStaticElectronImport: scan.staticElectronImports === 0 && scan.requireElectronCalls === 0 && scan.dynamicImportElectron === 0,
    noStaticBetterSqlite3Import: scan.staticBetterSqlite3Imports === 0,
    betterSqlite3ResolvesToShim: typeof resolved['better-sqlite3'] === 'string' && resolved['better-sqlite3'].startsWith('node_modules/better-sqlite3/'),
    electronResolvesToShim: typeof resolved['electron'] === 'string' && resolved['electron'].startsWith('node_modules/electron/'),
  },
}
console.log(JSON.stringify(report, null, 2))
if (!Object.values(report.checks).every(Boolean)) process.exit(1)
