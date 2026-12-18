// Build script for @pagekin/host-import (P2-10):
//   src/index.ts                                             --esbuild--> dist/pagekin-import.mjs
//   ../../../electron/services/epub-extraction-service.ts    --esbuild--> artifacts/upstream-epub-extraction.mjs
//     (comparison-only bundle used by the parity tests; proves the dist bundle reuses upstream extraction)
//
// Reuses upstream Pagekin modules read-only:
//   electron/services/epub-extraction-service.ts   (chapter extraction / ZIP safety / DRM detection)
//   src/shared/draft-units.ts                      (word counting)
// Aliases:
//   electron -> ../electron-shim/dist/index.mjs   (configured for completeness; nothing in this graph imports it)
//   yauzl    -> node_modules/yauzl/index.js       (pin one copy; CJS needs a top-level createRequire banner)

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
export const importRoot = path.resolve(here, '..')
const hostRoot = path.resolve(importRoot, '..')
const pagekinRoot = path.resolve(importRoot, '../../..')
const electronShimDist = path.join(hostRoot, 'electron-shim', 'dist')
const mainEntry = path.join(importRoot, 'src', 'index.ts')
const mainOutfile = path.join(importRoot, 'dist', 'pagekin-import.mjs')
const upstreamEntry = path.join(pagekinRoot, 'electron', 'services', 'epub-extraction-service.ts')
const upstreamOutfile = path.join(importRoot, 'artifacts', 'upstream-epub-extraction.mjs')
const metaFile = path.join(importRoot, 'artifacts', 'build-meta.json')

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

function assertDeps() {
  for (const file of [
    upstreamEntry,
    path.join(pagekinRoot, 'src', 'shared', 'draft-units.ts'),
    path.join(importRoot, 'node_modules', 'yauzl', 'index.js'),
    path.join(importRoot, 'node_modules', 'esbuild', 'package.json'),
  ]) {
    if (!fs.existsSync(file)) throw new Error(`missing build input: ${file}`)
  }
  if (!fs.existsSync(path.join(electronShimDist, 'index.mjs'))) {
    // The electron alias is optional for this pure-Node graph; only warn so the package can build without P2-1.
    console.warn('[build] note: host/electron-shim/dist/index.mjs not found; electron alias will not be used')
  }
}

export function scanBundle(text) {
  const count = re => (text.match(re) ?? []).length
  return {
    staticElectronImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']electron["']/g) + count(/\bimport\s*["']electron["']/g),
    requireElectronCalls: count(/\brequire\w*\(\s*["']electron["']\s*\)/g),
    dynamicImportElectron: count(/\bimport\(\s*["']electron["']\s*\)/g),
    staticYauzlImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["'](?:yauzl|buffer-crc32|fd-slicer|pend)["']/g),
    requireYauzlCalls: count(/\brequire\w*\(\s*["']yauzl["']\s*\)/g),
    staticBetterSqlite3Imports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']better-sqlite3["']/g),
    staticLancedbImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']@lancedb\/lancedb["']/g),
    staticApacheArrowImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']apache-arrow["']/g),
    staticNodeImports: count(/\bfrom\s*["']node:[a-z0-9_/:-]+["']/g) + count(/\brequire\(\s*["']node:[a-z0-9_/:-]+["']\s*\)/g),
  }
}

function commonOptions() {
  const alias = {
    yauzl: path.join(importRoot, 'node_modules', 'yauzl', 'index.js'),
  }
  if (fs.existsSync(path.join(electronShimDist, 'index.mjs'))) {
    alias.electron = path.join(electronShimDist, 'index.mjs')
  }
  return {
    absWorkingDir: importRoot,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    keepNames: true,
    treeShaking: true,
    external: ['node:*'],
    alias,
    // Bundled CJS (yauzl / fd-slicer / buffer-crc32 / pend) call require('fs') through esbuild's __require helper;
    // ESM output has no ambient require, so inject one backed by createRequire(import.meta.url).
    banner: {
      js: "import { createRequire as __pagekinImportCreateRequire } from 'node:module'; const require = __pagekinImportCreateRequire(import.meta.url);",
    },
    metafile: true,
    logLevel: 'warning',
  }
}

function categorize(inputs) {
  const list = Object.keys(inputs).sort()
  const upstreamElectronModules = list.filter(p => p.includes('electron/services/epub-extraction-service.ts'))
  const upstreamSrcModules = list.filter(p => p.includes('src/shared/draft-units.ts'))
  const ownModules = list.filter(p => p.startsWith('src/')).sort()
  const thirdParty = list.filter(p => p.startsWith('node_modules/')).sort()
  const otherInputs = list.filter(p => !upstreamElectronModules.includes(p) && !upstreamSrcModules.includes(p)
    && !ownModules.includes(p) && !thirdParty.includes(p))
  return { upstreamElectronModules, upstreamSrcModules, ownModules, thirdParty, otherInputs }
}

export async function build() {
  assertDeps()
  const mainResult = await esbuild.build({
    ...commonOptions(),
    entryPoints: [mainEntry],
    outfile: mainOutfile,
  })
  const upstreamResult = await esbuild.build({
    ...commonOptions(),
    entryPoints: [upstreamEntry],
    outfile: upstreamOutfile,
  })

  const text = fs.readFileSync(mainOutfile, 'utf8')
  const bytes = fs.statSync(mainOutfile).size
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  const inputs = Object.keys(mainResult.metafile.inputs)
  const groups = categorize(mainResult.metafile.inputs)
  const upstreamText = fs.readFileSync(upstreamOutfile, 'utf8')
  const leftover = scanBundle(text)
  const meta = {
    builtAt: new Date().toISOString(),
    node: process.version,
    esbuild: esbuild.version,
    outfile: 'dist/pagekin-import.mjs',
    bytes,
    sha256,
    inputCount: inputs.length,
    upstreamElectronModuleCount: groups.upstreamElectronModules.length,
    upstreamElectronModules: groups.upstreamElectronModules,
    upstreamSrcModuleCount: groups.upstreamSrcModules.length,
    upstreamSrcModules: groups.upstreamSrcModules,
    ownModules: groups.ownModules,
    thirdPartyModules: groups.thirdParty,
    otherInputs: groups.otherInputs,
    allInputs: inputs.sort(),
    alias: {
      yauzl: 'node_modules/yauzl/index.js',
      electron: fs.existsSync(path.join(electronShimDist, 'index.mjs'))
        ? path.relative(importRoot, path.join(electronShimDist, 'index.mjs')).replace(/\\/g, '/')
        : null,
    },
    leftoverSpecifiers: leftover,
    comparison: {
      outfile: 'artifacts/upstream-epub-extraction.mjs',
      bytes: fs.statSync(upstreamOutfile).size,
      sha256: createHash('sha256').update(upstreamText, 'utf8').digest('hex'),
      inputCount: Object.keys(upstreamResult.metafile.inputs).length,
      inputs: Object.keys(upstreamResult.metafile.inputs).sort(),
    },
  }
  writeJson(metaFile, meta)

  const lines = [
    `built dist/pagekin-import.mjs ${bytes}B sha256=${sha256} inputs=${inputs.length} (upstream electron/=${groups.upstreamElectronModules.length}, upstream src/=${groups.upstreamSrcModules.length}, own=${groups.ownModules.length}, node_modules=${groups.thirdParty.length}, other=${groups.otherInputs.length})`,
    `built artifacts/upstream-epub-extraction.mjs ${meta.comparison.bytes}B inputs=${meta.comparison.inputCount} (comparison oracle)`,
    `leftover: static electron imports=${leftover.staticElectronImports}, require("electron")=${leftover.requireElectronCalls}, dynamic electron=${leftover.dynamicImportElectron}, static yauzl=${leftover.staticYauzlImports}, require("yauzl")=${leftover.requireYauzlCalls}, static better-sqlite3=${leftover.staticBetterSqlite3Imports}, static @lancedb=${leftover.staticLancedbImports}, static apache-arrow=${leftover.staticApacheArrowImports}`,
    `esbuild ${esbuild.version} node ${process.version} pagekinRoot=${path.relative(importRoot, pagekinRoot).replace(/\\/g, '/')}`,
  ]
  for (const line of lines) console.log(line)
  fs.mkdirSync(path.join(importRoot, 'artifacts'), { recursive: true })
  fs.writeFileSync(path.join(importRoot, 'artifacts', 'build-log.txt'), lines.join('\n') + '\n', 'utf8')
  return meta
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build()
}
