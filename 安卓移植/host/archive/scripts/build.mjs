// Build script for @pagekin/host-archive (P2-8):
//   src/index.ts                  --esbuild--> dist/pagekin-archive.mjs
//   test-support/fixture-builder.ts --esbuild--> artifacts/test-fixture-builder.mjs (tests only)
//
// Reuses upstream Pagekin electron/ + src/ TypeScript modules read-only, aliases:
//   electron          -> ../electron-shim/dist/index.mjs
//   better-sqlite3    -> ../sqlite/dist/index.mjs
//   @lancedb/lancedb  -> src/shims/lancedb-stub.ts (native module unavailable on Android)
//   apache-arrow      -> src/shims/apache-arrow-stub.ts
// and generates node_modules/better-sqlite3 + node_modules/electron forwarding shims because esbuild's alias does
// not rewrite upstream `createRequire(import.meta.url)('better-sqlite3')` calls (see P2-3 §6 / P2-2 §3.1).

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
export const archiveRoot = path.resolve(here, '..')
const hostRoot = path.resolve(archiveRoot, '..')
const pagekinRoot = path.resolve(archiveRoot, '../../..')
const electronShimDist = path.join(hostRoot, 'electron-shim', 'dist')
const sqliteDist = path.join(hostRoot, 'sqlite', 'dist')
const knowledgeDist = path.join(hostRoot, 'knowledge', 'dist')
const mainEntry = path.join(archiveRoot, 'src', 'index.ts')
const mainOutfile = path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')
const fixtureEntry = path.join(archiveRoot, 'test-support', 'fixture-builder.ts')
const fixtureOutfile = path.join(archiveRoot, 'artifacts', 'test-fixture-builder.mjs')
const metaFile = path.join(archiveRoot, 'artifacts', 'build-meta.json')
const lancedbStub = path.join(archiveRoot, 'src', 'shims', 'lancedb-stub.ts')
const apacheArrowStub = path.join(archiveRoot, 'src', 'shims', 'apache-arrow-stub.ts')
const knowledgeAdapter = path.join(archiveRoot, 'src', 'knowledge-adapter.ts')

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

function assertDist() {
  for (const file of [
    path.join(electronShimDist, 'index.mjs'),
    path.join(electronShimDist, 'index.cjs'),
    path.join(sqliteDist, 'index.mjs'),
    path.join(sqliteDist, 'index.cjs'),
    path.join(sqliteDist, 'core.cjs'),
    path.join(knowledgeDist, 'index.mjs'),
    path.join(knowledgeDist, 'index.d.ts'),
    path.join(knowledgeDist, 'types.d.ts'),
  ]) {
    if (!fs.existsSync(file)) throw new Error(`missing host dependency dist: ${file} (build P2-1 / P2-3 / P2-7 first)`)
  }
}

/**
 * P2-8b: bundle-time, read-only adaptations of upstream modules (files on disk are never modified):
 *  - `electron/services/portable-project-assets.ts` + `project-restore-service.ts` import `../vector-store` ->
 *    `src/knowledge-adapter.ts` (SQLite `knowledge.db` portable snapshot instead of LanceDB).
 *  - `portable-project-assets.ts`: allow `knowledge.db*` top-level files in `.ai-novel` (known omitted storage).
 *  - `project-restore-service.ts`: capture generated `knowledge.db*` files after restore so upstream installs
 *    them into the new copy and removes them on failure.
 */
function archiveKnowledgePlugin() {
  const captureList = "['lancedb', 'knowledge-copies', 'knowledge.db', 'knowledge.db-wal', 'knowledge.db-shm', 'knowledge.db-journal']"
  return {
    name: 'archive-knowledge-adapter',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/vector-store$/ }, args => {
        const importer = args.importer.replace(/\\/g, '/')
        if (importer.endsWith('/electron/services/portable-project-assets.ts')
          || importer.endsWith('/electron/services/project-restore-service.ts')) {
          return { path: knowledgeAdapter }
        }
        return undefined
      })
      build.onLoad({ filter: /electron[\\/]services[\\/](?:portable-project-assets|project-restore-service)\.ts$/ }, args => {
        const file = args.path.replace(/\\/g, '/')
        let contents = fs.readFileSync(args.path, 'utf8')
        if (file.endsWith('/electron/services/portable-project-assets.ts')) {
          const before = "  PORTABLE_KNOWLEDGE_SOURCE_PATH, 'knowledge-copies', 'cache', 'logs', 'temp', 'trash',"
          const after = "  PORTABLE_KNOWLEDGE_SOURCE_PATH, 'knowledge-copies', 'knowledge.db', 'knowledge.db-wal', 'knowledge.db-shm',\n  'knowledge.db-journal', 'cache', 'logs', 'temp', 'trash',"
          if (!contents.includes(before)) throw new Error('portable-project-assets.ts patch anchor missing')
          contents = contents.replace(before, after)
        }
        if (file.endsWith('/electron/services/project-restore-service.ts')) {
          const captureBefore = "for (const name of ['lancedb', 'knowledge-copies'])"
          const occurrences = contents.split(captureBefore).length - 1
          if (occurrences !== 2) throw new Error(`project-restore-service.ts patch anchor expected 2 occurrences, got ${occurrences}`)
          contents = contents.split(captureBefore).join(`for (const name of ${captureList})`)
          const captureIf = 'if (fs.existsSync(generated)) captureGeneratedTree(attempt, generated)'
          const captureIfCount = contents.split(captureIf).length - 1
          if (captureIfCount !== 2) throw new Error(`project-restore-service.ts capture anchor expected 2 occurrences, got ${captureIfCount}`)
          contents = contents.split(captureIf).join(
            'if (fs.existsSync(generated) && !attempt.paths.has(path.resolve(generated))) captureGeneratedTree(attempt, generated)',
          )
          const forbiddenBefore = "      'embedding-spaces.json', 'vectors.json', 'vectors.json.migrated', 'vectors.json.migration-journal.json',\n    ].map(value => portablePathKey(value)))"
          const forbiddenAfter = "      'embedding-spaces.json', 'vectors.json', 'vectors.json.migrated', 'vectors.json.migration-journal.json',\n      'knowledge.db', 'knowledge.db-wal', 'knowledge.db-shm', 'knowledge.db-journal',\n    ].map(value => portablePathKey(value)))"
          if (!contents.includes(forbiddenBefore)) throw new Error('project-restore-service.ts forbidden-knowledge patch anchor missing')
          contents = contents.replace(forbiddenBefore, forbiddenAfter)
        }
        return { contents, loader: 'ts' }
      })
    },
  }
}

/** Writes forwarding shim packages into host/archive/node_modules (owned by this project). */
export function ensureNodeModulesShims() {
  assertDist()
  const nm = path.join(archiveRoot, 'node_modules')
  const sqliteModule = path.join(nm, 'better-sqlite3')
  fs.mkdirSync(sqliteModule, { recursive: true })
  writeJson(path.join(sqliteModule, 'package.json'), {
    name: 'better-sqlite3',
    version: '0.0.0-pagekin-host-archive-shim',
    private: true,
    description: 'Pagekin host archive shim: forwards better-sqlite3 to @pagekin/host-sqlite dist (node:sqlite adapter)',
    main: './index.cjs',
    exports: { '.': { require: './index.cjs', import: './index.mjs', default: './index.cjs' }, './package.json': './package.json' },
  })
  fs.writeFileSync(path.join(sqliteModule, 'index.cjs'),
    "'use strict'\n// Generated by host/archive/scripts/build.mjs — forwards to host/sqlite/dist/index.cjs\nmodule.exports = require('../../../sqlite/dist/index.cjs')\n")
  fs.writeFileSync(path.join(sqliteModule, 'index.mjs'),
    "// Generated by host/archive/scripts/build.mjs — forwards to host/sqlite/dist/index.mjs\nexport { default, Database, SqliteError, Statement, mapSqliteError } from '../../../sqlite/dist/index.mjs'\n")

  const electronModule = path.join(nm, 'electron')
  fs.mkdirSync(electronModule, { recursive: true })
  writeJson(path.join(electronModule, 'package.json'), {
    name: 'electron',
    version: '0.0.0-pagekin-host-archive-shim',
    private: true,
    description: 'Pagekin host archive shim: forwards electron to @pagekin/electron-shim dist',
    main: './index.cjs',
    module: './index.mjs',
    exports: { '.': { import: './index.mjs', require: './index.cjs', default: './index.cjs' }, './package.json': './package.json' },
  })
  fs.writeFileSync(path.join(electronModule, 'index.cjs'),
    "'use strict'\n// Generated by host/archive/scripts/build.mjs — forwards to host/electron-shim/dist/index.cjs\nmodule.exports = require('../../../electron-shim/dist/index.cjs')\n")
  fs.writeFileSync(path.join(electronModule, 'index.mjs'),
    "// Generated by host/archive/scripts/build.mjs — forwards to host/electron-shim/dist/index.mjs\nexport * from '../../../electron-shim/dist/index.mjs'\nexport { default } from '../../../electron-shim/dist/index.mjs'\n")
  return { betterSqlite3: path.join(sqliteModule, 'index.cjs'), electron: path.join(electronModule, 'index.cjs') }
}

export function scanBundle(text) {
  const count = re => (text.match(re) ?? []).length
  const requireBsMatches = [...text.matchAll(/\brequire\w*\(\s*["']better-sqlite3["']\s*\)/g)]
  return {
    staticElectronImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']electron["']/g) + count(/\bimport\s*["']electron["']/g),
    staticBetterSqlite3Imports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']better-sqlite3["']/g) + count(/\bimport\s*["']better-sqlite3["']/g),
    requireElectronCalls: count(/\brequire\w*\(\s*["']electron["']\s*\)/g),
    dynamicImportElectron: count(/\bimport\(\s*["']electron["']\s*\)/g),
    dynamicImportBetterSqlite3: count(/\bimport\(\s*["']better-sqlite3["']\s*\)/g),
    requireBetterSqlite3Calls: requireBsMatches.length,
    requireBetterSqlite3Context: requireBsMatches.slice(0, 12).map(m => text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 24).replace(/\s+/g, ' ')),
    staticYauzlImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["'](?:yauzl|buffer-crc32|fd-slicer|pend)["']/g),
    staticLancedbImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']@lancedb\/lancedb["']/g),
    staticApacheArrowImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']apache-arrow["']/g),
    staticHostKnowledgeImports: count(/\b(?:import|export)\b[^;\n]*?\bfrom\s*["']@pagekin\/host-knowledge["']/g),
    vectorStoreStubMarkers: (text.match(/ANDROID_HOST_VECTOR_STORE_UNAVAILABLE|ANDROID_HOST_APACHE_ARROW_UNAVAILABLE/g) ?? []).length,
    staticNodeImports: count(/\bfrom\s*["']node:[a-z0-9_/:-]+["']/g) + count(/\brequire\(\s*["']node:[a-z0-9_/:-]+["']\s*\)/g),
  }
}

function commonOptions() {
  return {
    absWorkingDir: archiveRoot,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    keepNames: true,
    treeShaking: true,
    external: ['node:*'],
    plugins: [archiveKnowledgePlugin()],
    alias: {
      electron: path.join(electronShimDist, 'index.mjs'),
      'better-sqlite3': path.join(sqliteDist, 'index.mjs'),
      '@pagekin/host-knowledge': path.join(knowledgeDist, 'index.mjs'),
      '@lancedb/lancedb': lancedbStub,
      'apache-arrow': apacheArrowStub,
      // Both our inspect layer and upstream portable-project-archive import yauzl; pin one copy so esbuild does not
      // bundle a second pnpm-resolved copy from Pagekin/node_modules.
      yauzl: path.join(archiveRoot, 'node_modules', 'yauzl', 'index.js'),
    },
    // Bundled CJS (yauzl + fd-slicer + buffer-crc32 + pend) call require('fs') etc. through esbuild's __require
    // helper; ESM output has no ambient require, so provide one backed by createRequire(import.meta.url).
    banner: {
      js: "import { createRequire as __pagekinArchiveCreateRequire } from 'node:module'; const require = __pagekinArchiveCreateRequire(import.meta.url);",
    },
    metafile: true,
    logLevel: 'warning',
  }
}

export async function build() {
  const shims = ensureNodeModulesShims()

  const mainResult = await esbuild.build({
    ...commonOptions(),
    entryPoints: [mainEntry],
    outfile: mainOutfile,
  })
  const fixtureResult = await esbuild.build({
    ...commonOptions(),
    entryPoints: [fixtureEntry],
    outfile: fixtureOutfile,
  })

  const text = fs.readFileSync(mainOutfile, 'utf8')
  const bytes = fs.statSync(mainOutfile).size
  const sha256 = createHash('sha256').update(text, 'utf8').digest('hex')
  const inputs = Object.keys(mainResult.metafile.inputs)
  const upstreamElectronModules = inputs.filter(p => /^\.\.\/\.\.\/\.\.\/electron\//.test(p)).sort()
  const upstreamSrcModules = inputs.filter(p => /^\.\.\/\.\.\/\.\.\/src\//.test(p)).sort()
  const ownModules = inputs.filter(p => p.startsWith('src/')).sort()
  const thirdParty = inputs.filter(p => p.startsWith('node_modules/')).sort()
  const otherInputs = inputs.filter(p => !upstreamElectronModules.includes(p) && !upstreamSrcModules.includes(p)
    && !ownModules.includes(p) && !thirdParty.includes(p)).sort()

  const fixtureMeta = {
    outfile: 'artifacts/test-fixture-builder.mjs',
    bytes: fs.statSync(fixtureOutfile).size,
    inputCount: Object.keys(fixtureResult.metafile.inputs).length,
  }
  const leftover = scanBundle(text)
  const meta = {
    builtAt: new Date().toISOString(),
    node: process.version,
    esbuild: esbuild.version,
    outfile: 'dist/pagekin-archive.mjs',
    bytes,
    sha256,
    inputCount: inputs.length,
    upstreamElectronModuleCount: upstreamElectronModules.length,
    upstreamElectronModules,
    upstreamSrcModuleCount: upstreamSrcModules.length,
    upstreamSrcModules,
    ownModules,
    thirdPartyModules: thirdParty,
    otherInputs,
    alias: {
      electron: path.relative(archiveRoot, path.join(electronShimDist, 'index.mjs')).replace(/\\/g, '/'),
      betterSqlite3: path.relative(archiveRoot, path.join(sqliteDist, 'index.mjs')).replace(/\\/g, '/'),
      hostKnowledge: path.relative(archiveRoot, path.join(knowledgeDist, 'index.mjs')).replace(/\\/g, '/'),
      lancedb: path.relative(archiveRoot, lancedbStub).replace(/\\/g, '/'),
      apacheArrow: path.relative(archiveRoot, apacheArrowStub).replace(/\\/g, '/'),
    },
    upstreamPatches: {
      portableProjectAssets: 'allow knowledge.db* top-level in .ai-novel; ../vector-store -> src/knowledge-adapter.ts',
      projectRestoreService: 'reject archive knowledge.db* storage entries; capture generated knowledge.db* (new files only) after restore; ../vector-store -> src/knowledge-adapter.ts',
    },
    shims: Object.fromEntries(Object.entries(shims).map(([k, v]) => [k, path.relative(archiveRoot, v).replace(/\\/g, '/')])),
    leftoverSpecifiers: leftover,
    fixtureBuilder: fixtureMeta,
  }
  writeJson(metaFile, meta)

  const lines = [
    `built dist/pagekin-archive.mjs ${bytes}B sha256=${sha256.slice(0, 16)} inputs=${inputs.length} (upstream electron/=${upstreamElectronModules.length}, upstream src/=${upstreamSrcModules.length}, own=${ownModules.length}, node_modules=${thirdParty.length})`,
    `built artifacts/test-fixture-builder.mjs ${fixtureMeta.bytes}B inputs=${fixtureMeta.inputCount}`,
    `leftover: static electron imports=${leftover.staticElectronImports}, static better-sqlite3 imports=${leftover.staticBetterSqlite3Imports}, require("electron")=${leftover.requireElectronCalls}, dynamic electron=${leftover.dynamicImportElectron}, createRequire require("better-sqlite3")=${leftover.requireBetterSqlite3Calls}, static yauzl=${leftover.staticYauzlImports}, static @lancedb=${leftover.staticLancedbImports}, static apache-arrow=${leftover.staticApacheArrowImports}, static @pagekin/host-knowledge=${leftover.staticHostKnowledgeImports}, vector-store stub markers=${leftover.vectorStoreStubMarkers}`,
    `esbuild ${esbuild.version} node ${process.version} pagekinRoot=${path.relative(archiveRoot, pagekinRoot).replace(/\\/g, '/')}`,
  ]
  for (const line of lines) console.log(line)
  fs.writeFileSync(path.join(archiveRoot, 'artifacts', 'build-log.txt'), lines.join('\n') + '\n', 'utf8')
  return meta
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build()
}
