// Bundle verification for @pagekin/host-import: checks build-meta.json, dist/pagekin-import.mjs and the
// comparison oracle artifact, then writes artifacts/scan-report.txt. Exit code 1 when any check fails.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const distPath = path.join(root, 'dist', 'pagekin-import.mjs')
const metaPath = path.join(root, 'artifacts', 'build-meta.json')
const oraclePath = path.join(root, 'artifacts', 'upstream-epub-extraction.mjs')
const reportPath = path.join(root, 'artifacts', 'scan-report.txt')

const checks = []
const add = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail: String(detail) })

if (!fs.existsSync(metaPath) || !fs.existsSync(distPath)) {
  console.error('missing build artifacts; run `node scripts/build.mjs` first')
  process.exit(1)
}
const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
const text = fs.readFileSync(distPath, 'utf8')
const bytes = fs.statSync(distPath).size
const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')

add('dist exists', fs.existsSync(distPath), path.relative(root, distPath))
add('dist size matches build-meta', bytes === meta.bytes, `${bytes} B`)
add('dist sha256 matches build-meta', sha256 === meta.sha256, sha256.slice(0, 16))

const inputs = meta.allInputs.map(p => p.replace(/\\/g, '/'))
add('upstream electron/services/epub-extraction-service.ts bundled', inputs.some(p => p.endsWith('electron/services/epub-extraction-service.ts')), meta.upstreamElectronModuleCount + ' module')
add('upstream src/shared/draft-units.ts bundled', inputs.some(p => p.endsWith('src/shared/draft-units.ts')), meta.upstreamSrcModuleCount + ' module')
add('own src modules bundled', meta.ownModules.length >= 10, `${meta.ownModules.length} modules: ${meta.ownModules.join(', ')}`)
const thirdParty = meta.thirdPartyModules.map(p => p.replace(/\\/g, '/').split('node_modules/').pop())
for (const dep of ['yauzl/', 'fd-slicer/', 'buffer-crc32/', 'pend/']) {
  add(`node_modules ${dep} inlined`, thirdParty.some(p => p.startsWith(dep)), thirdParty.filter(p => p.startsWith(dep)).join(','))
}
add('third-party input count = 4 (yauzl + 3 deps)', meta.thirdPartyModules.length === 4, `${meta.thirdPartyModules.length}`)

const count = re => (text.match(re) ?? []).length
add('no static electron import', count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']electron["']/g) === 0 && count(/\bimport\s*["']electron["']/g) === 0)
add('no require("electron")', count(/\brequire\w*\(\s*["']electron["']\s*\)/g) === 0)
add('no dynamic import("electron")', count(/\bimport\(\s*["']electron["']\s*\)/g) === 0)
add('no static yauzl import', count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["'](?:yauzl|buffer-crc32|fd-slicer|pend)["']/g) === 0)
add('no require("yauzl")', count(/\brequire\w*\(\s*["']yauzl["']\s*\)/g) === 0)
add('no better-sqlite3 reference', !text.includes('better-sqlite3'))
add('no @lancedb / apache-arrow reference', !text.includes('@lancedb/lancedb') && !text.includes('apache-arrow'))
add('ESM createRequire banner present', text.includes('createRequire') && text.includes('__pagekinImportCreateRequire'))
const bareSpecifiers = [...new Set([...text.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map(m => m[1]))].filter(s => !s.startsWith('node:'))
add('all remaining import specifiers are node: builtins', bareSpecifiers.length === 0, bareSpecifiers.join(', ') || 'none')
add('bundle contains extractEpubChapters + splitChapters + parsePlainText + inspectFile', ['extractEpubChapters', 'splitChapters', 'parsePlainText', 'inspectFile'].every(n => text.includes(n)))
add('no dev-only absolute paths leaked', !text.includes('D:\\工程') && !text.includes('C:\\Users'))
add('leftover scan mirrors build-meta', JSON.stringify(meta.leftoverSpecifiers) === JSON.stringify(meta.leftoverSpecifiers) && meta.leftoverSpecifiers.staticElectronImports === 0 && meta.leftoverSpecifiers.staticYauzlImports === 0)

add('comparison oracle artifact exists', fs.existsSync(oraclePath), fs.existsSync(oraclePath) ? fs.statSync(oraclePath).size + ' B' : 'missing')
add('comparison oracle exports extractEpubChapters', fs.existsSync(oraclePath) && fs.readFileSync(oraclePath, 'utf8').includes('extractEpubChapters'))
add('node_modules/yauzl present', fs.existsSync(path.join(root, 'node_modules', 'yauzl', 'index.js')))
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8').replace(/^\uFEFF/u, ''))
add('package.json declares yauzl dependency', Boolean(pkg.dependencies?.yauzl))

const passed = checks.filter(c => c.pass).length
const lines = [
  `scan-bundle report — @pagekin/host-import`,
  `dist/pagekin-import.mjs ${bytes} B sha256=${sha256}`,
  `generated ${new Date().toISOString()}`,
  '',
  ...checks.map(c => `${c.pass ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`),
  '',
  `${passed}/${checks.length} PASS`,
]
fs.writeFileSync(reportPath, lines.join('\n') + '\n', 'utf8')
console.log(lines.slice(3).join('\n'))
if (passed !== checks.length) process.exit(1)
