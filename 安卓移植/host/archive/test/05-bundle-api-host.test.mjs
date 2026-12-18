import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import {
  loadApi,
  loadFixtureBuilder,
  workspace,
  archiveRoot,
  sha256File,
  mainBundlePath,
} from './helpers.mjs'

const api = await loadApi()
const fixtures = await loadFixtureBuilder()
const requireFromBundle = createRequire(mainBundlePath)

function normalized(file) {
  const resolved = path.resolve(file)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

test('bundle exports the documented high-level API, low-level upstream API and constants', () => {
  for (const name of [
    'exportProjectArchive', 'exportProjectArchiveInteractive', 'resolveExportArchiveTarget', 'readCanonicalProjectName',
    'restoreProjectArchive', 'restoreProjectArchiveInteractive', 'inspectArchive', 'verifyArchive', 'readArchiveProjectName',
    'configureArchiveHost', 'ensureArchiveHost', 'getArchiveHostState', 'setArchiveDialogHooks', 'getArchiveDialogHooks',
    'notifyArchiveHost', 'pickArchiveSavePath', 'pickArchiveOpenPath', 'pickArchiveDirectory',
    'exportPortableProject', 'restorePortableProject', 'writePortableProjectArchive', 'extractPortableProjectArchive',
    'createPortableProjectAssetProvider', 'sanitizePortableDatabase', 'assertPortableExportPaths',
    'parsePortableProjectManifest', 'portablePathKey', 'assertManuscriptFileName', 'getPortableFieldPolicy',
    'parsePortableTransferAuthority', 'serializePortableTransferAuthority', 'parsePortableRuntimeFreeze',
    'readPortableRuntimeFreeze', 'parseCanonicalProjectManifest', 'createCanonicalProjectManifest',
    'PortableProjectArchiveError', 'ProjectArchiveServiceError', 'ProjectRestoreServiceError',
    'PortableRuntimeFreezeError', 'ArchiveUsageError', 'ArchiveOperationAbortedError',
    'describeArchiveError', 'archiveErrorCode', 'sanitizeFileStem', 'formatArchiveTimestamp',
    'suggestArchiveFileName', 'findAvailableRestoreTarget',
  ]) {
    assert.equal(typeof api[name], 'function', `export ${name} must be a function/class`)
  }
  assert.equal(api.ARCHIVE_EXTENSION, 'ainovel')
  assert.equal(api.PORTABLE_PROJECT_FORMAT_VERSION, 1)
  assert.equal(api.PORTABLE_SOURCE_SCHEMA_VERSION, 13)
  assert.deepEqual([...api.PORTABLE_READABLE_SOURCE_SCHEMA_VERSIONS], [7, 8, 9, 10, 11, 12, 13])
  assert.equal(api.CANONICAL_PROJECT_DIRECTORY, '.ai-novel')
  assert.equal(api.CANONICAL_PROJECT_DATABASE, 'project.db')
  assert.equal(api.PORTABLE_KNOWLEDGE_SOURCE_PATH, 'portable-knowledge-source.json')
  assert.equal(api.PORTABLE_TRANSFER_AUTHORITY_PATH, '.ai-novel/portable-transfer-authority.json')
  assert.equal(api.DEFAULT_PORTABLE_ARCHIVE_LIMITS.maxEntries, 100_000)
  assert.equal(typeof api.createPortableProjectAssetProvider().snapshot, 'function')
  // Path policy from upstream format module is live.
  assert.throws(() => api.portablePathKey('../escape'), /PORTABLE_PATH_UNSAFE/u)
  assert.equal(api.portablePathKey('Prompts/System.md'), 'prompts/system.md')
})

test('bundle artifact metadata matches the built file; scan shows no bare electron/better-sqlite3/native specifiers', () => {
  const meta = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'artifacts', 'build-meta.json'), 'utf8'))
  assert.equal(meta.outfile, 'dist/pagekin-archive.mjs')
  assert.equal(meta.bytes, fs.statSync(mainBundlePath).size)
  assert.equal(meta.sha256, sha256File(mainBundlePath))
  // P2-8b: +src/knowledge-adapter.ts + bundled host/knowledge dist; upstream vector-store chain (vector-store,
  // lance-database, knowledge-tidy, knowledge-word-search) + the two unused stub shims are no longer bundled.
  assert.equal(meta.inputCount, 94)
  assert.equal(meta.upstreamElectronModuleCount, 41)
  assert.equal(meta.upstreamSrcModuleCount, 38)
  assert.equal(meta.ownModules.length, 8)
  assert.ok(meta.ownModules.includes('src/knowledge-adapter.ts'))
  assert.deepEqual(meta.thirdPartyModules, [
    'node_modules/buffer-crc32/index.js',
    'node_modules/fd-slicer/index.js',
    'node_modules/pend/index.js',
    'node_modules/yauzl/index.js',
  ])
  assert.equal(meta.alias.hostKnowledge, '../knowledge/dist/index.mjs')
  assert.ok(meta.otherInputs.includes('../knowledge/dist/index.mjs'))
  assert.equal(meta.otherInputs.length, 3)
  for (const module of [
    'project-archive-service.ts', 'project-restore-service.ts', 'portable-project-archive.ts',
    'portable-project-format.ts', 'portable-project-assets.ts', 'portable-transfer-authority.ts',
    'portable-runtime-freeze.ts', 'portable-current-authority.ts', 'sqlite-project-migration.ts',
    'project-data-locator.ts', 'database.ts', 'migrations/desktop-registry.ts',
  ]) {
    assert.ok(meta.upstreamElectronModules.some(input => input.endsWith(`/${module}`)), `upstream module ${module} bundled`)
  }
  for (const dropped of ['vector-store.ts', 'lance-database.ts', 'knowledge-tidy.ts', 'knowledge-word-search.ts']) {
    assert.equal(meta.upstreamElectronModules.some(input => input.endsWith(`/${dropped}`)), false, `${dropped} not bundled`)
  }
  const scan = meta.leftoverSpecifiers
  assert.equal(scan.staticElectronImports, 0)
  assert.equal(scan.staticBetterSqlite3Imports, 0)
  assert.equal(scan.requireElectronCalls, 0)
  assert.equal(scan.dynamicImportElectron, 0)
  assert.equal(scan.dynamicImportBetterSqlite3, 0)
  assert.equal(scan.staticYauzlImports, 0, 'yauzl + deps are bundled into the single-file ESM output')
  assert.equal(scan.staticLancedbImports, 0)
  assert.equal(scan.staticApacheArrowImports, 0)
  assert.equal(scan.staticHostKnowledgeImports, 0)
  assert.equal(scan.vectorStoreStubMarkers, 0)
  assert.equal(scan.requireBetterSqlite3Calls, 6)
  assert.ok(scan.requireBetterSqlite3Context.every(context => context.includes('createRequire') || context.includes('require')))
  // No TypeScript/JSX source syntax residues or source maps referenced.
  const text = fs.readFileSync(mainBundlePath, 'utf8')
  assert.equal(text.includes('sourceMappingURL'), false)
  assert.equal(text.includes('pagekin-host-entry'), false)
})

test('createRequire from the bundle resolves better-sqlite3/electron to the generated host shims', () => {
  const betterSqlite = requireFromBundle.resolve('better-sqlite3')
  const electron = requireFromBundle.resolve('electron')
  assert.equal(normalized(betterSqlite), normalized(path.join(archiveRoot, 'node_modules', 'better-sqlite3', 'index.cjs')))
  assert.equal(normalized(electron), normalized(path.join(archiveRoot, 'node_modules', 'electron', 'index.cjs')))
  // Shim contents forward to the sibling host packages, not to Pagekin desktop native modules.
  const bsShim = fs.readFileSync(betterSqlite, 'utf8')
  assert.match(bsShim, /require\('\.\.\/\.\.\/\.\.\/sqlite\/dist\/index\.cjs'\)/u)
  assert.equal(bsShim.includes('host/archive/scripts/build.mjs'), true)
  assert.equal(fs.existsSync(path.join(archiveRoot, '..', 'sqlite', 'dist', 'index.cjs')), true)
  assert.equal(fs.existsSync(path.join(archiveRoot, '..', 'sqlite', 'dist', 'core.cjs')), true)
  const electronShim = fs.readFileSync(electron, 'utf8')
  assert.match(electronShim, /require\('\.\.\/\.\.\/\.\.\/electron-shim\/dist\/index\.cjs'\)/u)
})

test('naming helpers and error normalisation behave like the upstream controller', () => {
  assert.equal(api.suggestArchiveFileName('铜钥匙', new Date('2026-12-18T10:00:00.000Z')), '铜钥匙-20261218T100000Z.ainovel')
  assert.equal(api.formatArchiveTimestamp(new Date('2026-01-02T03:04:05.000Z')), '20260102T030405Z')
  assert.equal(api.sanitizeFileStem('第1章: 试读?', 'x'), '第1章- 试读-')
  assert.equal(api.sanitizeFileStem('a:b/c*?', 'x'), 'a-b-c--')
  assert.equal(api.sanitizeFileStem('  name.  ', 'x'), 'name')
  assert.equal(api.sanitizeFileStem('...', 'fallback'), 'fallback')
  assert.equal(api.sanitizeFileStem(undefined, 'fallback'), 'fallback')
  assert.equal(api.sanitizeFileStem('CON', 'x'), 'CON-project')
  assert.match(api.sanitizeFileStem('x'.repeat(200), 'fallback'), /^x{80}$/u)

  const base = workspace()
  fs.mkdirSync(path.join(base, '书'))
  fs.mkdirSync(path.join(base, '书-2'))
  assert.equal(api.findAvailableRestoreTarget(base, '书'), path.join(base, '书-3'))
  assert.equal(api.findAvailableRestoreTarget(base, '新书'), path.join(base, '新书'))
  assert.equal(api.findAvailableRestoreTarget(base, '...'), path.join(base, 'restored-project'))
  const sanitizedPath = api.findAvailableRestoreTarget(base, '../unsafe/..')
  assert.equal(path.dirname(sanitizedPath), base, 'unsafe separators are flattened into the folder name inside parent')

  assert.deepEqual(api.describeArchiveError(new Error('PORTABLE_RESTORE_INVALID')), {
    name: 'Error', code: 'PORTABLE_RESTORE_INVALID', message: 'PORTABLE_RESTORE_INVALID',
  })
  assert.deepEqual(api.describeArchiveError(Object.assign(new Error('boom'), { code: 'ENOENT', path: 'x' })), {
    name: 'Error', code: 'ENOENT', message: 'boom', path: 'x',
  })
  assert.equal(api.archiveErrorCode(new api.PortableProjectArchiveError('PORTABLE_ARCHIVE_INVALID')), 'PORTABLE_ARCHIVE_INVALID')
  assert.equal(api.archiveErrorCode('plain'), undefined)
})

test('configureArchiveHost + custom dialog hooks drive interactive export/restore (and cancel cleanly)', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '交互书', seed: false, rawAssets: false })
  const dataDir = path.join(base, 'host-data')
  const notifications = []
  const state = api.configureArchiveHost({ dataDir, dialogs: null, notify: notification => notifications.push(notification) })
  assert.equal(state.dataDir, path.resolve(dataDir))
  assert.equal(fs.statSync(path.resolve(dataDir)).isDirectory(), true)
  assert.equal(state.hasCustomDialogs, false)
  assert.equal(state.hasCustomNotify, true)
  assert.equal(typeof state.platform, 'string')
  assert.equal(state.version, '1.5.6')

  const saveRequests = []
  const openRequests = []
  const directoryRequests = []
  let saveResult
  let openResult = null
  let directoryResult = null
  api.setArchiveDialogHooks({
    pickSavePath(request) { saveRequests.push(request); return saveResult },
    pickOpenPath(request) { openRequests.push(request); return openResult },
    pickDirectory(request) { directoryRequests.push(request); return directoryResult },
  })
  assert.equal(api.getArchiveHostState().hasCustomDialogs, true)

  // Cancel paths
  saveResult = null
  assert.deepEqual(await api.exportProjectArchiveInteractive({ projectPath: info.root }), { canceled: true })
  saveResult = ''
  assert.deepEqual(await api.exportProjectArchiveInteractive({ projectPath: info.root }), { canceled: true })

  // Interactive export: extension appended when the picked path has none; default path carries suggested stem.
  saveResult = path.join(base, 'picked', '交互导出')
  const exported = await api.exportProjectArchiveInteractive({ projectPath: info.root, suggestedName: '自定义名', now: '2026-12-18T10:00:00.000Z' })
  assert.equal(exported.canceled, false)
  assert.equal(exported.archivePath, path.join(base, 'picked', '交互导出.ainovel'))
  assert.equal(fs.existsSync(exported.archivePath), true)
  assert.equal(saveRequests.at(-1).title, '导出项目存档')
  assert.equal(saveRequests.at(-1).extension, 'ainovel')
  assert.equal(saveRequests.at(-1).defaultPath, path.join(path.resolve(dataDir), 'documents', '自定义名.ainovel'))
  const verified = await api.verifyArchive(exported.archivePath)
  assert.equal(verified.projectName, '交互书')
  assert.deepEqual(notifications.map(n => n.id), ['project-archive-export'])
  assert.equal(notifications[0].body, exported.archivePath)

  // Export failure notification (target already exists)
  saveResult = exported.archivePath
  await assert.rejects(
    () => api.exportProjectArchiveInteractive({ projectPath: info.root, now: '2026-12-18T10:00:00.000Z' }),
    error => error.code === 'PORTABLE_ARCHIVE_TARGET_EXISTS',
  )
  assert.deepEqual(notifications.at(-1), {
    id: 'project-archive-export-failed', title: '项目导出失败', body: 'PORTABLE_ARCHIVE_TARGET_EXISTS', silent: false,
  })

  // Interactive restore cancel paths
  openResult = null
  directoryResult = path.join(base, 'interactive-restore')
  assert.deepEqual(await api.restoreProjectArchiveInteractive(), { canceled: true })
  openResult = exported.archivePath
  directoryResult = null
  assert.deepEqual(await api.restoreProjectArchiveInteractive(), { canceled: true })
  assert.equal(fs.existsSync(path.join(base, 'interactive-restore')), false)

  // Interactive restore success: project name from archive suggests the folder.
  directoryResult = path.join(base, 'interactive-restore')
  const events = []
  const restored = await api.restoreProjectArchiveInteractive({ onProgress: event => events.push(event.phase) })
  assert.equal(restored.canceled, false)
  assert.equal(restored.projectPath, path.join(base, 'interactive-restore', '交互书'))
  assert.equal(restored.receipt.originProjectId, info.projectId)
  assert.equal(openRequests.at(-1).title, '选择项目存档')
  assert.equal(openRequests.at(-1).extension, 'ainovel')
  assert.equal(directoryRequests.at(-1).title, '选择恢复副本所在文件夹')
  assert.deepEqual(events, ['start', 'extracted', 'installing', 'reserved', 'committed', 'done'])
  assert.equal(fs.existsSync(path.join(restored.projectPath, '.ai-novel', 'project.json')), true)
  assert.deepEqual(notifications.at(-1), {
    id: 'project-archive-restore', title: '项目恢复完成', body: restored.projectPath, silent: false,
  })

  // Clearing custom hooks restores hasCustomDialogs=false / hasCustomNotify=false.
  api.setArchiveDialogHooks(null)
  api.configureArchiveHost({ notify: null })
  assert.equal(api.getArchiveHostState().hasCustomDialogs, false)
  assert.equal(api.getArchiveHostState().hasCustomNotify, false)
})

test('without custom hooks interactive wrappers fall back to electron-shim dialog host hooks (SAF slot)', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '垫片书', seed: false, rawAssets: false })
  const shim = await import(pathToFileURL(path.join(archiveRoot, '..', 'electron-shim', 'dist', 'index.mjs')).href)

  api.setArchiveDialogHooks(null)
  api.configureArchiveHost({ dataDir: path.join(base, 'host-data') })
  const saveTarget = path.join(base, 'shim-out', 'from-shim.ainovel')
  const restoreDir = path.join(base, 'shim-restore')
  shim.configureHost({
    saveFile: options => {
      assert.ok(String(options.defaultPath).endsWith('垫片书.ainovel'))
      return saveTarget
    },
    pickFiles: options => {
      assert.ok(Array.isArray(options.properties) && options.properties.includes('openFile'))
      return [saveTarget]
    },
    pickDirectory: options => {
      assert.ok(Array.isArray(options.properties) && options.properties.includes('openDirectory'))
      return [restoreDir]
    },
  })

  const exported = await api.exportProjectArchiveInteractive({ projectPath: info.root, now: '2026-12-18T10:00:00.000Z' })
  assert.equal(exported.canceled, false)
  assert.equal(exported.archivePath, saveTarget)
  assert.equal(fs.existsSync(saveTarget), true)

  const restored = await api.restoreProjectArchiveInteractive()
  assert.equal(restored.canceled, false)
  assert.equal(restored.projectPath, path.join(restoreDir, '垫片书'))
  assert.equal(fs.existsSync(path.join(restored.projectPath, '.ai-novel', 'project.db')), true)

  // Shim dialog hooks returning cancel surfaces as { canceled: true }.
  shim.configureHost({ saveFile: () => null, pickFiles: () => null, pickDirectory: () => null })
  assert.deepEqual(await api.exportProjectArchiveInteractive({ projectPath: info.root }), { canceled: true })
  assert.deepEqual(await api.restoreProjectArchiveInteractive(), { canceled: true })
  shim.configureHost({ saveFile: undefined, pickFiles: undefined, pickDirectory: undefined })
})

test('runtime CJS cache proves the better-sqlite3 shim + host/sqlite core.cjs are loaded (no desktop native package)', () => {
  const cached = Object.keys(requireFromBundle.cache).map(normalized)
  const has = suffix => {
    const needle = path.normalize(suffix).toLowerCase()
    return cached.some(file => file.endsWith(needle))
  }
  assert.equal(has('host/archive/node_modules/better-sqlite3/index.cjs'), true)
  assert.equal(has('host/sqlite/dist/index.cjs'), true)
  assert.equal(has('host/sqlite/dist/core.cjs'), true)
  assert.equal(cached.some(file => /pagekin[\\/]node_modules[\\/](?:\.pnpm[\\/])?better-sqlite3/u.test(file)), false)
  assert.equal(cached.some(file => file.includes('better-sqlite3\\build') || file.includes('better-sqlite3/build')), false)
})
