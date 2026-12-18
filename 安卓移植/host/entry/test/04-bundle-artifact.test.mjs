import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { entryRoot, distBundle, createHostRuntime } from '../scripts/test-helpers.mjs'
import { scanBundle } from '../scripts/build.mjs'
import { CURRENT_DESKTOP_SCHEMA_VERSION, HOST_BRIDGE_PROTOCOL, HOST_BRIDGE_VERSION, ensureHttpProxyFromEnvSupport } from '../dist/pagekin-host.mjs'

const bundleText = fs.readFileSync(distBundle, 'utf8')
const meta = JSON.parse(fs.readFileSync(path.join(entryRoot, 'artifacts', 'build-meta.json'), 'utf8'))

test('single-file ESM bundle exports the host runtime API and constants', () => {
  assert.equal(typeof createHostRuntime, 'function')
  assert.equal(CURRENT_DESKTOP_SCHEMA_VERSION, 13)
  assert.equal(HOST_BRIDGE_PROTOCOL, 1)
  assert.equal(typeof HOST_BRIDGE_VERSION, 'string')
  assert.ok(bundleText.startsWith('//') || bundleText.length > 1000)
  assert.ok(!bundleText.includes('createHostRuntime: () => {}'))
})

test('bundle contains no static "electron"/"better-sqlite3" imports; the 10 createRequire("better-sqlite3") calls stay shimmed', () => {
  const scan = scanBundle(bundleText)
  assert.equal(scan.staticElectronImports, 0)
  assert.equal(scan.requireElectronCalls, 0)
  assert.equal(scan.dynamicImportElectron, 0)
  assert.equal(scan.staticBetterSqlite3Imports, 0)
  // P2-5a: 4 (P2-2) + 3 new from project-controller / db-controller graph
  // (project-peek, legacy-project-copy-import, review-proof-tidy / portable-export-job etc.).
  // P2-7b: +1 in src/adapters/knowledge-store.ts (dedicated project knowledge.db connection).
  // P2-12: +1 in src/adapters/archive-controller.ts (read restored project name from project_core).
  // P2-14: +1 in src/startup-version-gate.ts (read-only PRAGMA user_version probe for A-01 version gate).
  assert.equal(scan.requireBetterSqlite3Calls, 10)
  assert.equal(scan.requireBetterSqlite3Calls, meta.leftoverSpecifiers.requireBetterSqlite3Calls)
  for (const context of scan.requireBetterSqlite3Context) {
    assert.match(context, /createRequire\d*\(import\.meta\.url\)[\s\S]*require\d*\("better-sqlite3"\)/)
  }
  console.log(`[04] bundle leftover scan: electron static/require/import=0, better-sqlite3 static=0, createRequire(better-sqlite3)=${scan.requireBetterSqlite3Calls} (shim-resolved)`)

  const bundleRequire = createRequire(pathToFileURL(distBundle))
  const bsResolved = bundleRequire.resolve('better-sqlite3').replace(/\\/g, '/').toLowerCase()
  const eResolved = bundleRequire.resolve('electron').replace(/\\/g, '/').toLowerCase()
  assert.ok(bsResolved.endsWith('/host/entry/node_modules/better-sqlite3/index.cjs'), bsResolved)
  assert.ok(eResolved.endsWith('/host/entry/node_modules/electron/index.cjs'), eResolved)
  assert.ok(!bsResolved.includes('/pagekin/node_modules/better-sqlite3/'))
})

test('Node 24.5 compat: http.setGlobalProxyFromEnv fallback sets/restores env proxy keys; native path untouched', () => {
  const fakeEnv = { HTTP_PROXY: 'http://old:1', NO_PROXY: 'localhost' }
  const fakeHttp = {}
  assert.equal(ensureHttpProxyFromEnvSupport(fakeHttp, fakeEnv), 'polyfilled')
  assert.equal(typeof fakeHttp.setGlobalProxyFromEnv, 'function')
  const restore = fakeHttp.setGlobalProxyFromEnv({ HTTP_PROXY: 'http://127.0.0.1:7890', HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'localhost,127.0.0.1' })
  assert.equal(fakeEnv.HTTP_PROXY, 'http://127.0.0.1:7890')
  assert.equal(fakeEnv.http_proxy, 'http://127.0.0.1:7890')
  assert.equal(fakeEnv.HTTPS_PROXY, 'http://127.0.0.1:7890')
  assert.equal(fakeEnv.NO_PROXY, 'localhost,127.0.0.1')
  restore()
  assert.equal(fakeEnv.HTTP_PROXY, 'http://old:1')
  assert.equal('http_proxy' in fakeEnv, false)
  assert.equal('HTTPS_PROXY' in fakeEnv, false)
  assert.equal(fakeEnv.NO_PROXY, 'localhost')
  // Real node:http on Node 26 already has the native function → reports 'native' without overriding.
  assert.equal(ensureHttpProxyFromEnvSupport(), 'native')
})

test('node_modules shims forward to host/sqlite and host/electron-shim dist builds', () => {
  const bsDir = path.join(entryRoot, 'node_modules', 'better-sqlite3')
  const eDir = path.join(entryRoot, 'node_modules', 'electron')
  assert.ok(fs.readFileSync(path.join(bsDir, 'index.cjs'), 'utf8').includes("require('../../../sqlite/dist/index.cjs')"))
  assert.ok(fs.readFileSync(path.join(bsDir, 'index.mjs'), 'utf8').includes("../../../sqlite/dist/index.mjs"))
  assert.ok(fs.readFileSync(path.join(eDir, 'index.cjs'), 'utf8').includes("require('../../../electron-shim/dist/index.cjs')"))
  assert.ok(fs.readFileSync(path.join(eDir, 'index.mjs'), 'utf8').includes("../../../electron-shim/dist/index.mjs"))
  assert.equal(JSON.parse(fs.readFileSync(path.join(bsDir, 'package.json'), 'utf8')).main, './index.cjs')
  assert.equal(JSON.parse(fs.readFileSync(path.join(eDir, 'package.json'), 'utf8')).main, './index.cjs')
  // Forwarding targets actually exist.
  assert.ok(fs.existsSync(path.join(entryRoot, '..', 'sqlite', 'dist', 'index.cjs')))
  assert.ok(fs.existsSync(path.join(entryRoot, '..', 'electron-shim', 'dist', 'index.cjs')))
})

test('build metadata matches bundle size and includes the expected real upstream electron/ modules', () => {
  const stat = fs.statSync(distBundle)
  assert.equal(meta.bytes, stat.size)
  assert.equal(meta.outfile, 'dist/pagekin-host.mjs')
  assert.ok(meta.bytes > 800_000, `unexpectedly small bundle: ${meta.bytes}`)
  assert.equal(meta.esbuild, '0.28.2')
  assert.equal(meta.alias.electron, '../electron-shim/dist/index.mjs')
  assert.equal(meta.alias.betterSqlite3, '../sqlite/dist/index.mjs')
  assert.equal(meta.alias.lancedb, 'src/shims/lancedb-stub.ts')
  assert.equal(meta.alias.apacheArrow, 'src/shims/apache-arrow-stub.ts')
  assert.equal(meta.alias.projectSqliteHost, 'src/adapters/project-sqlite-inprocess.ts')
  // P2-7b: host/knowledge dist alias + SQLite knowledge adapters replacing upstream LanceDB knowledge-base modules.
  assert.equal(meta.alias.hostKnowledge, '../knowledge/dist/index.mjs')
  assert.equal(meta.alias.knowledgeBaseAdapter, 'src/adapters/knowledge-base-adapter.ts')
  assert.equal(meta.alias.generationKnowledgeSourceAdapter, 'src/adapters/generation-knowledge-source-adapter.ts')
  // P2-14: config-utils adapter transparently encrypts/decrypts models.json apiKey values (M-06).
  assert.equal(meta.alias.configUtilsAdapter, 'src/adapters/config-utils-adapter.ts')
  // P2-12: +2 upstream electron modules (update-preferences-store, update-service via update-adapter).
  // P2-13: +2 host entry modules (storage-channels.ts, notify-route.ts) → inputCount 334 → 336.
  // P2-14: +4 host entry modules (model-credential-crypto.ts, adapters/config-utils-adapter.ts,
  //   model-endpoint-policy.ts, startup-version-gate.ts) → inputCount 340; upstream electron/ unchanged at 194.
  assert.equal(meta.inputCount, 340)
  assert.equal(meta.upstreamElectronModuleCount, 194)
  assert.ok(meta.inputCount >= 300, `inputCount=${meta.inputCount}`)
  assert.ok(meta.upstreamElectronModuleCount >= 170, `upstreamElectronModuleCount=${meta.upstreamElectronModuleCount}`)
  const inputs = meta.upstreamElectronModules.map((p) => p.replace(/\\/g, '/'))
  const mustHave = [
    'electron/database.ts',
    'electron/ipc/handle.ts',
    'electron/migrations/runner.ts',
    'electron/migrations/registry.ts',
    'electron/migrations/sqlite-schema-adapter.ts',
    'electron/migrations/baseline-schema.ts',
    'electron/migrations/desktop-registry.ts',
    'electron/migrations/m00-baseline.ts',
    'electron/migrations/m12-blueprint-bridge.ts',
    'electron/controllers/startup-controller.ts',
    'electron/controllers/config-controller.ts',
    'electron/controllers/app-data-controller.ts',
    'electron/controllers/writing-stats-controller.ts',
    'electron/controllers/stage-notification-controller.ts',
    'electron/controllers/window-controller.ts',
    'electron/controllers/official-homepage-controller.ts',
    'electron/controllers/model-provider-resource-controller.ts',
    'electron/controllers/llm-controller.ts',
    'electron/repositories/project-core-repository.ts',
    'electron/repositories/draft-repository.ts',
    'electron/repositories/content-repository.ts',
    'electron/services/global-data-migration.ts',
    'electron/services/app-data-locator.ts',
    'electron/services/project-data-locator.ts',
    'electron/services/project-access.ts',
    'electron/services/sqlite-project-migration.ts',
    'electron/services/writing-stats-ledger.ts',
    'electron/services/ipc-slow-call-log.ts',
    // P2-5a
    'electron/controllers/project-controller.ts',
    'electron/controllers/db-controller.ts',
    'electron/controllers/fs-controller.ts',
    'electron/controllers/unsaved-edits-controller.ts',
    'electron/services/external-file-grant-service.ts',
    'electron/services/cloud-project-binding-store.ts',
    'electron/services/project-peek.ts',
    'electron/security/windows-safe-file-system.ts',
    'electron/repositories/blueprint-repository.ts',
    'electron/repositories/character-repository.ts',
    'electron/repositories/character-roster-repository.ts',
    'electron/repositories/character-continuity-repository.ts',
    'electron/repositories/revision-repository.ts',
    'electron/repositories/review-repository.ts',
    'electron/repositories/narrative-thread-repository.ts',
    'electron/repositories/summary-repository.ts',
    'electron/repositories/plot-tree-repository.ts',
    'electron/services/character-roster-author.ts',
    // P2-6b
    'electron/controllers/generation-controller.ts',
    'electron/services/main-generation-owner.ts',
    'electron/services/main-generation-plan.ts',
    'electron/services/generation-run-service.ts',
    'electron/services/generation-source-binding.ts',
    'electron/services/generation-draft-effects.ts',
    'electron/repositories/generation-run-repository.ts',
    'electron/repositories/generation-run-index.ts',
    'electron/repositories/llm-repository.ts',
    'electron/services/model-execution-lease.ts',
    'electron/services/generation-knowledge-capture.ts',
    'electron/services/knowledge-base-loader.ts',
    'electron/controllers/kb-controller.ts',
    'electron/llm/llm-factory.ts',
    'electron/llm/openai-provider.ts',
    'electron/llm/generation-parameter-policy.ts',
    'electron/llm/provider-context-length.ts',
    // P1-10: upstream renderer navigation/finalize channels
    'electron/controllers/chapter-lifecycle-controller.ts',
    'electron/controllers/finalization-controller.ts',
    'electron/controllers/user-survey-controller.ts',
    'electron/services/finalization-service.ts',
    'electron/services/manuscript-publisher.ts',
    // P2-11: real SAF dialog/file-grant channels (export directory, novel import, character avatars)
    'electron/controllers/external-file-grant-controller.ts',
    'electron/controllers/import-controller.ts',
    'electron/controllers/character-avatar-controller.ts',
    'electron/services/character-asset-service.ts',
    'electron/services/import-inspection-store.ts',
    'electron/services/epub-extraction-service.ts',
    // P2-12: update adapter uses upstream preferences store + version comparison
    'electron/services/update-preferences-store.ts',
    'electron/services/update-service.ts',
  ]
  for (const suffix of mustHave) {
    assert.ok(inputs.some((p) => p.endsWith(suffix)), `bundle metadata missing upstream module ${suffix}`)
  }
  // Host adapters/stubs replace only the Worker transport, unavailable native modules and the LanceDB
  // knowledge-base (P2-7b → SQLite host/knowledge); upstream controllers/repositories stay intact.
  for (const hostModule of ['src/adapters/project-sqlite-inprocess.ts', 'src/adapters/secure-fs-invoke.ts', 'src/shims/lancedb-stub.ts', 'src/shims/apache-arrow-stub.ts',
    'src/adapters/knowledge-store.ts', 'src/adapters/knowledge-base-adapter.ts', 'src/adapters/generation-knowledge-source-adapter.ts',
    'src/temp-env.ts', 'src/adapters/archive-controller.ts', 'src/update-adapter.ts',
    'src/storage-channels.ts', 'src/notify-route.ts']) {
    assert.ok(meta.hostEntryModules.includes(hostModule), `bundle metadata missing host module ${hostModule}`)
  }
  // P2-12: sibling standalone bundles (P2-8b archive / P2-9 webdav) are deployed next to pagekin-host.mjs and
  // loaded at runtime via dynamic import; their metadata is recorded in build-meta.json.
  assert.ok(Array.isArray(meta.siblingBundles) && meta.siblingBundles.length === 2, 'siblingBundles metadata missing')
  for (const name of ['pagekin-archive.mjs', 'pagekin-webdav.mjs']) {
    const entry = meta.siblingBundles.find((b) => b.file === `dist/${name}`)
    assert.ok(entry && entry.bytes > 1_000_000, `sibling bundle metadata missing ${name}`)
    assert.ok(fs.existsSync(path.join(entryRoot, 'dist', name)), `sibling bundle not copied to dist: ${name}`)
  }
  // Upstream worker file must not be bundled (its Worker transport is replaced in-process).
  assert.ok(!inputs.some((p) => p.endsWith('electron/services/project-sqlite-worker.ts')), 'worker script should not be bundled')
  // P2-7b: LanceDB-backed knowledge-base / embedding-rebuild / generation-knowledge-source must be replaced by adapters.
  // (electron/lance-database.ts stays bundled only for legacy/portable project import paths that call it through the lancedb stub.)
  for (const replaced of ['electron/knowledge-base.ts', 'electron/embedding-rebuild.ts', 'electron/services/generation-knowledge-source.ts']) {
    assert.ok(!meta.upstreamElectronModules.some((p) => p.replace(/\\/g, '/').endsWith(replaced)), `upstream LanceDB module should be redirected: ${replaced}`)
  }
  assert.ok(meta.otherInputs.includes('../knowledge/dist/index.mjs'), 'host/knowledge dist bundle must be inlined')
  assert.ok(!bundleText.includes('@pagekin/host-knowledge'), 'bundle must not keep unresolved @pagekin/host-knowledge imports')
  // Native lancedb / apache-arrow packages must never be bundled (aliased to throwing stubs).
  assert.ok(!inputs.some((p) => p.includes('@lancedb') || p.includes('node_modules/apache-arrow')), 'native vector deps must not be bundled')
  for (const excluded of ['electron/main.ts', 'electron/ipc-handlers.ts', 'electron/preload.ts', 'electron/mcp/mcp-ipc-bridge.ts', 'electron/services/electron-updater-adapter.ts']) {
    assert.ok(!inputs.some((p) => p.endsWith(excluded)), `desktop-only module should not be bundled: ${excluded}`)
  }
  console.log(`[04] bundle ${meta.bytes}B (${(meta.bytes / 1024).toFixed(1)} KiB), inputs=${meta.inputCount}, upstream electron/=${meta.upstreamElectronModuleCount}, upstream src/=${meta.upstreamSrcModuleCount}`)
})

test('built bundle runs standalone: `node dist/pagekin-host.mjs --smoke` passes with real controllers and SQLite migration', () => {
  const started = Date.now()
  const run = spawnSync(process.execPath, ['dist/pagekin-host.mjs', '--smoke'], {
    cwd: entryRoot,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    // No NODE_ENV / TS tooling / source imports are required.
    env: { ...process.env, NODE_ENV: 'production' },
  })
  const elapsedMs = Date.now() - started
  assert.equal(run.error, undefined, `smoke did not finish: ${run.error?.message ?? ''}`)
  assert.equal(run.status, 0, `smoke exited ${run.status}\nstderr=${run.stderr}\nstdout=${run.stdout.slice(0, 2000)}`)
  const report = JSON.parse(run.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.node, process.version)
  assert.equal(report.bundlePath, distBundle)
  assert.equal(report.bundleBytes, fs.statSync(distBundle).size)
  assert.equal(report.schemaVersion, 13)
  assert.equal(report.db.schemaVersion, 13)
  assert.equal(report.db.userVersion, 13)
  assert.equal(report.db.tableCount, 55)
  assert.equal(report.db.viewCount, 4)
  assert.equal(report.db.hasGenerationRuns, true)
  assert.equal(report.db.hasDraftsAll, true)
  assert.equal(report.db.integrity, 'ok')
  assert.equal(report.channels.total, 328)
  assert.equal(report.channels.upstream, 305)
  assert.equal(report.channels.test, 23)
  assert.ok(report.checks.every((check) => check.ok))
  assert.ok(report.checks.length >= 60)
  // P2-7b smoke: kb:* channels over SQLite kb_* tables (FTS fallback without embedding model) + generation取料.
  assert.ok(report.kbSlice, 'smoke report missing kbSlice')
  assert.equal(report.kbSlice.importText.chunkCount >= 1, true)
  assert.equal(report.kbSlice.stats.documentCount, 1)
  assert.equal(report.kbSlice.stats.vectorDimension, 0)
  assert.ok(report.kbSlice.searchHits >= 1)
  assert.equal(report.kbSlice.searchTop.score, 0.5)
  assert.equal(report.kbSlice.searchTop.role, 'finalized-chapter')
  assert.equal(report.kbSlice.planningDocuments, 2)
  assert.equal(report.kbSlice.generationSnapshot.outcome, 'searched')
  assert.deepEqual(report.kbSlice.generationSnapshot.lanes, [{ lane: 'author', documents: 1, staleDocuments: 0 }, { lane: 'history', documents: 0, staleDocuments: 0 }])
  assert.ok(report.kbSlice.generationSnapshot.passages >= 1)
  assert.equal(report.kbSlice.vectorlessUnconfigured, 'EMBEDDING_MODEL_NOT_CONFIGURED')
  assert.deepEqual(report.kbSlice.clearedStats, { documentCount: 0, totalChunks: 0, vectorDimension: 0 })
  assert.ok(report.channels.upstreamChannels.filter((channel) => channel.startsWith('kb:')).length === 19)
  assert.ok(report.channels.upstreamChannels.includes('dialog:select-knowledge-files'))
  assert.equal(report.upstreamSlice.overviewState, 'ready')
  assert.equal(report.upstreamSlice.peekState, 'ready')
  assert.equal(report.upstreamSlice.blueprintCount, 1)
  // P2-6b smoke: real llm:save-model/test-connection/discover-models + generation prepare→begin→execute→compose→commit
  // → cancel → generation:list against the embedded loopback OpenAI-compatible mock (no network).
  assert.ok(report.generationSlice, 'smoke report missing generationSlice')
  assert.equal(report.generationSlice.modelId, 'smoke-local-writer')
  assert.equal(typeof report.generationSlice.preparationId, 'string')
  assert.equal(typeof report.generationSlice.runId, 'string')
  assert.equal(typeof report.generationSlice.draftId, 'number')
  assert.ok(report.generationSlice.snapshotEvents >= 2, `snapshotEvents=${report.generationSlice.snapshotEvents}`)
  assert.equal(report.generationSlice.cancelledChunks < 6, true, 'cancel should abort the stream before all chunks are written')
  assert.equal(report.generationSlice.listedRuns.length, 2)
  assert.ok(report.generationSlice.listedRuns.some((run) => run.status === 'cancelled'))
  assert.ok(report.generationSlice.mockRequests.some((request) => request.path === '/v1/chat/completions' && request.stream === true))
  assert.ok(report.generationSlice.mockRequests.some((request) => request.path === '/v1/models'))
  assert.ok(report.timings.startMs > 0)
  assert.ok(report.timings.projectMigrationMs > 0)
  // bridge:ready on boot; upstream db:draft-create / db:draft-update-content record writing stats and emit
  // `writing-stats:changed` events through the host transport (real upstream writing-stats-ledger behavior).
  const eventChannels = report.events.map((event) => event.channel)
  assert.equal(eventChannels[0], 'bridge:ready')
  assert.ok(eventChannels.filter((channel) => channel === 'writing-stats:changed').length >= 2, `events=${JSON.stringify(eventChannels)}`)
  assert.equal(report.shimWarnings, 0)
  assert.ok(!fs.existsSync(report.dataDir), 'temp smoke dataDir should be cleaned up')
  console.log(`[04] standalone smoke passed in ${elapsedMs}ms: start=${report.timings.startMs}ms migration=${report.timings.projectMigrationMs}ms total=${report.timings.totalMs}ms`)
})
