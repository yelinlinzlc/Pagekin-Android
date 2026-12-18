// Builds the P2-6a host LLM protocol bundle:
//   src/index.ts --esbuild bundle--> dist/llm.mjs   (single-file Node ESM, target Node 22 syntax / Node 24.5 runtime)
// Upstream electron/llm/* + electron/services/model-discovery-service.ts + the pure src/shared/* modules they
// import are pulled in read-only through the `@upstream/*` alias. Node builtins stay external. `electron` is
// aliased to the host electron-shim (the current import graph does not touch electron; the alias is a guard).
// The build scans the emitted file for unresolved bare specifiers and fails if any remain.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(here, '..')
const srcDir = path.join(projectRoot, 'src')
const distDir = path.join(projectRoot, 'dist')
const artifactsDir = path.join(projectRoot, 'artifacts')
export const pagekinRoot = path.resolve(projectRoot, '..', '..', '..')
const hostRoot = path.resolve(projectRoot, '..')
const electronShim = path.join(hostRoot, 'electron-shim', 'dist', 'index.mjs')
export const outfile = path.join(distDir, 'llm.mjs')
export const metaFile = path.join(artifactsDir, 'build-meta.json')

export function scanBundle(text) {
  const staticSpecifiers = []
  const staticRe = /^\s*(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"']+)["']/gm
  for (const match of text.matchAll(staticRe)) staticSpecifiers.push(match[1])
  const sideEffectRe = /^\s*import\s*["']([^"']+)["']/gm
  for (const match of text.matchAll(sideEffectRe)) staticSpecifiers.push(match[1])
  const dynamicSpecifiers = [...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1])
  const requireSpecifiers = [...text.matchAll(/\brequire\w*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1])
  const isNodeBuiltin = (spec) => spec.startsWith('node:')
  const unresolved = [
    ...staticSpecifiers.filter((s) => !isNodeBuiltin(s)),
    ...dynamicSpecifiers.filter((s) => !isNodeBuiltin(s)),
    ...requireSpecifiers.filter((s) => !isNodeBuiltin(s)),
  ]
  return {
    staticImports: [...new Set(staticSpecifiers)].sort(),
    dynamicImports: [...new Set(dynamicSpecifiers)].sort(),
    requireCalls: [...new Set(requireSpecifiers)].sort(),
    unresolvedSpecifiers: [...new Set(unresolved)].sort(),
    hasCreateRequire: /\bcreateRequire\b/.test(text),
    hasEsbuildRequireHelper: /\b__require\b/.test(text),
    hasElectronReference: /["']electron["']/.test(text),
    hasUpstreamAliasLeftover: /["']@upstream\//.test(text),
    staticNodeImports: staticSpecifiers.filter(isNodeBuiltin).length,
  }
}

export async function build() {
  fs.mkdirSync(distDir, { recursive: true })
  fs.mkdirSync(artifactsDir, { recursive: true })
  if (!fs.existsSync(path.join(pagekinRoot, 'electron', 'llm', 'llm-factory.ts'))) {
    throw new Error(`missing upstream LLM sources under ${pagekinRoot}`)
  }
  const result = await esbuild.build({
    absWorkingDir: projectRoot,
    entryPoints: [path.join(srcDir, 'index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    charset: 'utf8',
    keepNames: true,
    treeShaking: true,
    external: ['node:*'],
    alias: {
      '@upstream': pagekinRoot,
      electron: electronShim,
    },
    metafile: true,
    logLevel: 'warning',
  })
  const text = fs.readFileSync(outfile, 'utf8')
  const bytes = fs.statSync(outfile).size
  const lines = text.split('\n').length
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  const inputs = Object.keys(result.metafile.inputs)
  const norm = (p) => p.replace(/\\/g, '/')
  const upstreamLlmInputs = inputs.filter((p) => /electron\/llm\//.test(norm(p)) && !p.includes('host/')).sort()
  const upstreamElectronOther = inputs.filter((p) => /electron\//.test(norm(p)) && !p.includes('host/') && !upstreamLlmInputs.includes(p)).sort()
  const upstreamSharedInputs = inputs.filter((p) => /(^|\/)src\/shared\//.test(norm(p)) && !p.includes('host/')).sort()
  const ownInputs = inputs.filter((p) => !upstreamLlmInputs.includes(p) && !upstreamElectronOther.includes(p) && !upstreamSharedInputs.includes(p)).sort()
  const leftover = scanBundle(text)
  const meta = {
    builtAt: new Date().toISOString(),
    node: process.version,
    esbuild: esbuild.version,
    target: 'node22',
    outfile: 'dist/llm.mjs',
    bytes,
    lines,
    sha256,
    inputCount: inputs.length,
    upstreamLlmInputs: upstreamLlmInputs.map(norm),
    upstreamElectronOtherInputs: upstreamElectronOther.map(norm),
    upstreamSharedInputs: upstreamSharedInputs.map(norm),
    ownInputs: ownInputs.map(norm),
    upstreamLlmModuleCount: upstreamLlmInputs.length,
    upstreamElectronOtherModuleCount: upstreamElectronOther.length,
    upstreamSharedModuleCount: upstreamSharedInputs.length,
    ownInputCount: ownInputs.length,
    alias: {
      '@upstream': path.relative(projectRoot, pagekinRoot).replace(/\\/g, '/'),
      electron: path.relative(projectRoot, electronShim).replace(/\\/g, '/'),
    },
    electronShimUsed: leftover.hasElectronReference,
    leftover,
    totalInputBytes: Object.values(result.metafile.inputs).reduce((sum, input) => sum + (input.bytes ?? 0), 0),
  }
  fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`)
  console.log(`built dist/llm.mjs ${bytes}B lines=${lines} sha256=${sha256.slice(0, 16)}… inputs=${inputs.length} (upstream llm=${upstreamLlmInputs.length}, upstream electron other=${upstreamElectronOther.length}, upstream shared=${upstreamSharedInputs.length}, own=${ownInputs.length})`)
  console.log(`node builtins: ${leftover.staticImports.join(', ')}; dynamic=${leftover.dynamicImports.length} require=${leftover.requireCalls.length} unresolved=${leftover.unresolvedSpecifiers.length} createRequire=${leftover.hasCreateRequire}`)
  if (leftover.unresolvedSpecifiers.length > 0) {
    throw new Error(`bundle contains unresolved bare specifiers: ${leftover.unresolvedSpecifiers.join(', ')}`)
  }
  return meta
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build()
}
