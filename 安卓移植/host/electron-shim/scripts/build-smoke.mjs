// Builds real-upstream-module smoke bundles in two integration forms:
//   A. esbuild alias: { electron: dist/index.mjs }  -> artifacts/smoke/upstream-smoke-alias.mjs
//   B. node_modules/electron shim (electron left external) -> artifacts/smoke/node_modules-mode/
//        app-bundle.mjs, app-bundle.cjs, node_modules/electron/{package.json,index.mjs,index.cjs,*.d.ts}
// Usage: node scripts/build-smoke.mjs
import fs from 'node:fs'
import path from 'node:path'
import { loadEsbuild, projectRoot, pagekinRoot, rel, fileSize } from './shared.mjs'
import { writeNodeModulesShim } from './make-node-modules-shim.mjs'

const esbuild = loadEsbuild()
const distDir = path.join(projectRoot, 'dist')
const smokeDir = path.join(projectRoot, 'artifacts', 'smoke')
fs.rmSync(smokeDir, { recursive: true, force: true })
fs.mkdirSync(smokeDir, { recursive: true })

// Public exports of the upstream modules selected for the smoke bundle. They were chosen because
// they really import 'electron' (handle.ts, remembered-dialog.ts, import-source-identity-secret.ts,
// window-controller.ts, application-menu.ts, avatar-image.ts) or pair with them (single-instance-runtime).
const entry = `
export * as shim from 'electron'
export * as ipcHandle from './electron/ipc/handle'
export * as rememberedDialog from './electron/utils/remembered-dialog'
export * as importSecret from './electron/services/import-source-identity-secret'
export * as windowController from './electron/controllers/window-controller'
export * as singleInstance from './electron/services/single-instance-runtime'
export * as applicationMenu from './electron/application-menu'
export * as avatarImage from './electron/services/avatar-image'
export * as officialHomepageNavigation from './electron/services/official-homepage-navigation'
export * as appDataLocator from './electron/services/app-data-locator'
export * as startupController from './electron/controllers/startup-controller'
`

const common = {
  stdin: { contents: entry, resolveDir: pagekinRoot, loader: 'ts', sourcefile: 'electron-shim-smoke-entry.ts' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  charset: 'utf8',
  keepNames: true,
  metafile: true,
  logLevel: 'warning',
}

// ---- A. esbuild alias form ----
const aliasOut = path.join(smokeDir, 'upstream-smoke-alias.mjs')
const aliasResult = esbuild.buildSync({
  ...common,
  format: 'esm',
  outfile: aliasOut,
  external: ['node:*'],
  alias: { electron: path.join(distDir, 'index.mjs') },
})
const aliasText = fs.readFileSync(aliasOut, 'utf8')
const leftoverElectron = [...aliasText.matchAll(/(?:from\s+|require\d*\()\s*["']electron["']/g)].length

// ---- B. node_modules/electron shim form ----
const nmModeDir = path.join(smokeDir, 'node_modules-mode')
const nmShimDir = path.join(nmModeDir, 'node_modules', 'electron')
writeNodeModulesShim({ targetDir: nmShimDir, distDir, mode: 'copy' })

// Example for P2-2 integration: a forwarding node_modules/electron shim (points back at dist/)
const exampleShimDir = path.join(projectRoot, 'artifacts', 'node_modules-shim-example', 'node_modules', 'electron')
fs.rmSync(path.join(projectRoot, 'artifacts', 'node_modules-shim-example'), { recursive: true, force: true })
writeNodeModulesShim({ targetDir: exampleShimDir, distDir, mode: 'forward' })

const nmCommon = { ...common, external: ['node:*', 'electron'] }
const esmOut = path.join(nmModeDir, 'app-bundle.mjs')
const cjsOut = path.join(nmModeDir, 'app-bundle.cjs')
esbuild.buildSync({ ...nmCommon, format: 'esm', outfile: esmOut })
esbuild.buildSync({ ...nmCommon, format: 'cjs', outfile: cjsOut })
const esmText = fs.readFileSync(esmOut, 'utf8')
const cjsText = fs.readFileSync(cjsOut, 'utf8')
const esmImportsElectron = /from\s+["']electron["']/.test(esmText)
const cjsRequiresElectron = /require\(\s*["']electron"\s*\)/.test(cjsText)

const upstreamInputs = (metafile) => Object.keys(metafile.inputs)
  .map((file) => file.replace(/\\/g, '/'))
  .filter((file) => /(^|\/)electron\/(ipc|utils|services|controllers)\/|(^|\/)electron\/application-menu\.ts$/.test(file))
  .map((file) => file.replace(/^(\.\.\/)+/, ''))
  .sort()

const inputs = upstreamInputs(aliasResult.metafile)
const lines = [
  `[alias] ${rel(aliasOut)} ${fileSize(aliasOut)}B inputs=${Object.keys(aliasResult.metafile.inputs).length} upstreamModules=${inputs.length} leftoverElectronSpecifiers=${leftoverElectron}`,
  `[alias] upstream: ${inputs.join(', ')}`,
  `[node_modules] ${rel(esmOut)} ${fileSize(esmOut)}B importsElectron=${esmImportsElectron}`,
  `[node_modules] ${rel(cjsOut)} ${fileSize(cjsOut)}B requiresElectron=${cjsRequiresElectron}`,
  `[node_modules] shim -> ${rel(path.join(nmShimDir, 'index.mjs'))} ${fileSize(path.join(nmShimDir, 'index.mjs'))}B`,
  `[node_modules] forwarding example -> ${rel(exampleShimDir)} (index.cjs/index.mjs forward to dist/)`,
  `esbuild ${esbuild.version} node ${process.version}`,
]
const log = lines.join('\n') + '\n'
fs.writeFileSync(path.join(projectRoot, 'artifacts', 'smoke-build.txt'), log)
console.log(log.trimEnd())
if (leftoverElectron !== 0) throw new Error('alias bundle still references electron specifiers')
if (!esmImportsElectron || !cjsRequiresElectron) throw new Error('node_modules-mode bundles should keep electron external')
