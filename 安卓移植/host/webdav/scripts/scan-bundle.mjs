// Scans the built bundle metadata and verifies that from the bundle location:
//   - createRequire(bundle)('better-sqlite3') / ('electron') resolve to the generated host shims
//   - the shims forward to host/sqlite/dist + host/electron-shim/dist (not Pagekin desktop native packages)
//   - no bare static electron / better-sqlite3 / yauzl / lancedb / apache-arrow imports remain

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const webdavRoot = path.resolve(here, '..')
const metaFile = path.join(webdavRoot, 'artifacts', 'build-meta.json')
const reportFile = path.join(webdavRoot, 'artifacts', 'scan-report.txt')

const norm = file => {
  const resolved = path.resolve(file).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
const normRel = file => {
  const normalized = path.normalize(file).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

if (!fs.existsSync(metaFile)) {
  console.error('missing artifacts/build-meta.json; run `node scripts/build.mjs` first')
  process.exit(1)
}
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
const bundlePath = path.join(webdavRoot, meta.outfile)
const requireFromBundle = createRequire(pathToFileURL(bundlePath).href)
const checks = []
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail })

const scan = meta.leftoverSpecifiers
check('staticElectronImports=0', scan.staticElectronImports === 0, scan.staticElectronImports)
check('staticBetterSqlite3Imports=0', scan.staticBetterSqlite3Imports === 0, scan.staticBetterSqlite3Imports)
check('requireElectronCalls=0', scan.requireElectronCalls === 0, scan.requireElectronCalls)
check('dynamicImportElectron=0', scan.dynamicImportElectron === 0, scan.dynamicImportElectron)
check('dynamicImportBetterSqlite3=0', scan.dynamicImportBetterSqlite3 === 0, scan.dynamicImportBetterSqlite3)
check('staticYauzlImports=0 (bundled)', scan.staticYauzlImports === 0, scan.staticYauzlImports)
check('staticLancedbImports=0 (stubbed)', scan.staticLancedbImports === 0, scan.staticLancedbImports)
check('staticApacheArrowImports=0 (stubbed)', scan.staticApacheArrowImports === 0, scan.staticApacheArrowImports)
check('createRequire better-sqlite3 calls=6', scan.requireBetterSqlite3Calls === 6, scan.requireBetterSqlite3Calls)

let resolved = {}
for (const spec of ['better-sqlite3', 'electron']) {
  try {
    resolved[spec] = requireFromBundle.resolve(spec)
  } catch (error) {
    resolved[spec] = `ERROR: ${error.message}`
  }
}
check('better-sqlite3 resolves to host/webdav/node_modules/better-sqlite3/index.cjs',
  norm(resolved['better-sqlite3'] ?? '').endsWith(normRel(path.join('host', 'webdav', 'node_modules', 'better-sqlite3', 'index.cjs'))),
  resolved['better-sqlite3'])
check('electron resolves to host/webdav/node_modules/electron/index.cjs',
  norm(resolved.electron ?? '').endsWith(normRel(path.join('host', 'webdav', 'node_modules', 'electron', 'index.cjs'))),
  resolved.electron)
for (const target of [
  '../sqlite/dist/index.cjs', '../sqlite/dist/core.cjs', '../sqlite/dist/index.mjs',
  '../electron-shim/dist/index.cjs', '../electron-shim/dist/index.mjs',
]) {
  check(`shim target exists: host/webdav/${target}`, fs.existsSync(path.join(webdavRoot, target)), target)
}
const shimText = fs.readFileSync(path.join(webdavRoot, 'node_modules', 'better-sqlite3', 'index.cjs'), 'utf8')
check('better-sqlite3 shim forwards to ../../../sqlite/dist/index.cjs', shimText.includes("require('../../../sqlite/dist/index.cjs')"), '')
const electronText = fs.readFileSync(path.join(webdavRoot, 'node_modules', 'electron', 'index.cjs'), 'utf8')
check('electron shim forwards to ../../../electron-shim/dist/index.cjs', electronText.includes("require('../../../electron-shim/dist/index.cjs')"), '')
check('bundle size matches build-meta', fs.statSync(bundlePath).size === meta.bytes, `${fs.statSync(bundlePath).size} vs ${meta.bytes}`)
check('upstream webdav-backup-service bundled', meta.upstreamElectronModules.some(p => p.endsWith('/webdav-backup-service.ts')), '')
check('upstream cloud-credential-store bundled', meta.upstreamElectronModules.some(p => p.endsWith('/cloud-credential-store.ts')), '')
check('upstream cloud-project-binding-store bundled', meta.upstreamElectronModules.some(p => p.endsWith('/cloud-project-binding-store.ts')), '')
check('P2-8 host/archive src bundled', meta.hostArchiveModules.some(p => p.endsWith('/archive/src/index.ts')), meta.hostArchiveModuleCount)

const failed = checks.filter(item => !item.ok)
const lines = [
  `bundle: ${meta.outfile} ${meta.bytes}B sha256=${meta.sha256}`,
  `resolvedFromBundle: better-sqlite3=${resolved['better-sqlite3']}`,
  `resolvedFromBundle: electron=${resolved.electron}`,
  `inputs=${meta.inputCount} (upstream electron/=${meta.upstreamElectronModuleCount}, upstream src/=${meta.upstreamSrcModuleCount}, host/archive src=${meta.hostArchiveModuleCount}, own=${meta.ownModules.length}, node_modules=${meta.thirdPartyModules.length}, alias targets=${meta.aliasTargets.length}, other=${meta.otherInputs.length})`,
  ...checks.map(item => `${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.detail !== '' && item.detail !== undefined ? ` [${item.detail}]` : ''}`),
  `result: ${checks.length - failed.length}/${checks.length} checks passed`,
]
fs.writeFileSync(reportFile, lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
if (failed.length > 0) process.exit(1)
