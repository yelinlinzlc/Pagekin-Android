import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import { startMockWebDav } from './mock-webdav.mjs'
import {
  loadApi,
  workspace,
  testKeystore,
  createFixtureProject,
  accountOf,
  expectCode,
  sha256File,
  readJson,
  webdavRoot,
  pagekinRoot,
  bundlePath,
  UUID_A,
  OP_A,
  BOOK,
} from './helpers.mjs'

const api = await loadApi()
const requireFromBundle = createRequire(bundlePath)
const servers = []
test.after(async () => {
  for (const dav of servers.splice(0)) await dav.stop()
})

const normalize = file => {
  const resolved = path.resolve(file).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

test('bundle exports the documented public API, channel facade, upstream services and constants', () => {
  for (const name of [
    'configureWebdavHost', 'getWebdavHostState', 'isWebdavHostConfigured',
    'testConnection', 'connect', 'saveCredential', 'listCredentials', 'resolveCredential', 'clearCredential',
    'confirmBinding', 'getBinding', 'listBindings', 'getBackupView', 'removeDeletedProjectBinding', 'markAccountUnconfigured',
    'backupProject', 'listBackups', 'restoreBackupAsCopy', 'cancelBackup', 'getActiveOperations',
    'createCloudBackupChannelHandlers', 'registerCloudBackupHostChannels',
    'createAesGcmKeystore', 'safeStorageFromKeystore', 'safeStorageFromShim',
    'cloudBackupFailure', 'mapCloudBackupError', 'describeCloudBackupError', 'cloudBackupErrorCode', 'webDavFailure',
    'normalizeWebDavEndpoint',
    'WebDavBackupService', 'WebDavBackupError', 'CloudCredentialStore', 'CloudProjectBindingStore',
    'exportProjectArchive', 'restoreProjectArchive', 'inspectArchive', 'verifyArchive',
    'SchemaMigrationError', 'ProjectArchiveServiceError', 'ProjectRestoreServiceError', 'PortableProjectArchiveError',
    'ArchiveUsageError', 'ArchiveOperationAbortedError',
  ]) {
    assert.equal(typeof api[name], 'function', `export ${name}`)
  }
  assert.deepEqual([...api.CLOUD_BACKUP_CHANNEL_NAMES], [
    'cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup',
    'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential',
  ])
  assert.equal(api.CLOUD_BACKUP_CHANNEL_NAMES.length, 8)
  assert.deepEqual(api.CLOUD_BACKUP_FILES, {
    credentials: 'cloud-backup-credentials.json',
    bindings: 'cloud-backup-bindings.json',
    staging: 'cloud-backup-staging',
  })
  assert.equal(api.CLOUD_BACKUP_STAGING_DIRECTORY, 'cloud-backup-staging')
  assert.equal(api.CLOUD_BACKUP_BINDINGS_FILE, 'cloud-backup-bindings.json')
  assert.equal(api.CLOUD_CREDENTIAL_SESSION_ONLY_WARNING, 'CLOUD_CREDENTIAL_SESSION_ONLY')
  assert.equal(api.AES_GCM_KEYSTORE_PREFIX, 'pkks1:')
  // Upstream error class stays live (code property, fixed message).
  const webdavError = new api.WebDavBackupError('WEBDAV_AUTH')
  assert.equal(webdavError.code, 'WEBDAV_AUTH')
  assert.equal(webdavError.message, 'WEBDAV_AUTH')
  assert.equal(new api.CloudBackupHostError('CLOUD_BACKUP_AUTH_FAILED').code, 'CLOUD_BACKUP_AUTH_FAILED')
  // Low-level upstream service remains usable directly.
  assert.equal(typeof new api.WebDavBackupService().checkConnection, 'function')
  assert.equal(typeof api.CloudCredentialStore.prototype.resolveSecret, 'function')
  assert.equal(typeof api.CloudCredentialStore.prototype.save, 'function')
  assert.equal(typeof api.CloudProjectBindingStore.prototype.saveWritable, 'function')
  assert.equal(typeof api.CloudProjectBindingStore.prototype.markAccountUnconfigured, 'function')
  // Channel handlers cover all 8 channel names.
  const handlers = api.createCloudBackupChannelHandlers()
  assert.deepEqual(Object.keys(handlers).sort(), [...api.CLOUD_BACKUP_CHANNEL_NAMES].sort())
  for (const name of api.CLOUD_BACKUP_CHANNEL_NAMES) assert.equal(typeof handlers[name], 'function')
  assert.ok(Object.keys(api).length >= 45, `bundle exports ${Object.keys(api).length} names`)
})

test('build-meta matches the built single-file ESM bundle and scan shows no bare electron/better-sqlite3/native specifiers', () => {
  const meta = readJson(path.join(webdavRoot, 'artifacts', 'build-meta.json'))
  assert.equal(meta.outfile, 'dist/pagekin-webdav.mjs')
  assert.equal(meta.bytes, fs.statSync(bundlePath).size)
  assert.equal(meta.sha256, sha256File(bundlePath))
  assert.match(meta.sha256, /^[a-f0-9]{64}$/u)
  assert.equal(meta.inputCount, meta.upstreamElectronModuleCount + meta.upstreamSrcModuleCount
    + meta.hostArchiveModuleCount + meta.ownModules.length + meta.thirdPartyModules.length
    + meta.aliasTargets.length + meta.otherInputs.length)
  // Inputs breakdown recorded by scripts/build.mjs (counts grow if upstream archive/knowledge changes, never shrink below baseline)
  assert.ok(meta.upstreamElectronModuleCount >= 55, `upstream electron inputs=${meta.upstreamElectronModuleCount}`)
  assert.ok(meta.upstreamSrcModuleCount >= 45, `upstream src inputs=${meta.upstreamSrcModuleCount}`)
  assert.equal(meta.hostArchiveModuleCount, 8)
  assert.ok(meta.ownModules.length >= 11)
  assert.ok(meta.thirdPartyModules.length >= 5, 'yauzl + buffer-crc32 + fd-slicer + pend + knowledge dist')
  assert.equal(meta.otherInputs.length, 0)
  for (const module of [
    'electron/services/webdav-backup-service.ts',
    'electron/services/cloud-credential-store.ts',
    'electron/services/cloud-project-binding-store.ts',
    'electron/network-proxy.ts',
    'electron/utils/config-utils.ts',
    'electron/services/app-data-locator.ts',
    'electron/utils/remove-directory.ts',
  ]) {
    assert.ok(meta.upstreamElectronModules.some(input => input.endsWith(`/${module}`)), `bundled ${module}`)
  }
  for (const module of ['archive/src/index.ts', 'archive/src/export.ts', 'archive/src/restore.ts', 'archive/src/inspect.ts']) {
    assert.ok(meta.hostArchiveModules.some(input => input.replace(/\\/g, '/').endsWith(module)), `bundled ${module}`)
  }
  for (const module of ['src/index.ts', 'src/host.ts', 'src/credentials.ts', 'src/bindings.ts', 'src/backup.ts', 'src/channels.ts', 'src/errors.ts', 'src/keystore.ts', 'src/archive-binding.ts']) {
    assert.ok(meta.ownModules.includes(module), `own module ${module}`)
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
  assert.equal(scan.requireBetterSqlite3Calls, 6, 'upstream archive/restore createRequire("better-sqlite3") calls kept & served by node_modules shim')
  assert.ok(scan.requireBetterSqlite3Context.every(context => context.includes('createRequire') || context.includes('require')))
  const text = fs.readFileSync(bundlePath, 'utf8')
  assert.equal(text.includes('sourceMappingURL'), false, 'no source maps referenced')
  assert.equal(text.includes('pagekin-host-entry'), false)
  // P2-8 archive is bundled in-process (not loaded from a sibling dist at runtime).
  assert.equal(text.includes('PORTABLE_ARCHIVE_TARGET_EXISTS'), true)
  assert.equal(text.includes('PORTABLE_RESTORE_TARGET_EXISTS'), true)
})

test('createRequire from the bundle resolves better-sqlite3/electron to generated shims that forward to host/sqlite and host/electron-shim', () => {
  const betterSqlite = requireFromBundle.resolve('better-sqlite3')
  const electron = requireFromBundle.resolve('electron')
  assert.equal(normalize(betterSqlite), normalize(path.join(webdavRoot, 'node_modules', 'better-sqlite3', 'index.cjs')))
  assert.equal(normalize(electron), normalize(path.join(webdavRoot, 'node_modules', 'electron', 'index.cjs')))
  const bsShim = fs.readFileSync(betterSqlite, 'utf8')
  assert.match(bsShim, /require\('\.\.\/\.\.\/\.\.\/sqlite\/dist\/index\.cjs'\)/u)
  assert.equal(bsShim.includes('host/webdav/scripts/build.mjs'), true)
  assert.equal(fs.existsSync(path.join(webdavRoot, '..', 'sqlite', 'dist', 'index.cjs')), true)
  assert.equal(fs.existsSync(path.join(webdavRoot, '..', 'sqlite', 'dist', 'core.cjs')), true)
  const electronShim = fs.readFileSync(electron, 'utf8')
  assert.match(electronShim, /require\('\.\.\/\.\.\/\.\.\/electron-shim\/dist\/index\.cjs'\)/u)
})

test('bundled P2-8 archive works on a real desktop fixture; export at runtime loads the better-sqlite3 shim + host/sqlite core', async () => {
  // Real desktop fixture (schema 8) inspected by the bundled archive code (read-only reuse of repo fixture).
  const fixture = path.join(pagekinRoot, 'test', 'fixtures', 'portable', 'schema8-continuity-baseline.ainovel')
  const inspected = await api.verifyArchive(fixture)
  assert.equal(inspected.sourceSchemaVersion, 8)
  assert.equal(inspected.projectName, '雨城档案')

  const base = workspace()
  const dataDir = path.join(base, 'host-data')
  const info = await createFixtureProject(path.join(base, 'projects'), '缓存书')
  const dav = await startMockWebDav()
  servers.push(dav)
  api.configureWebdavHost({ dataDir, keystore: testKeystore(api).hooks })
  const result = await api.backupProject({
    projectPath: info.root,
    config: { ...accountOf(dav), cloudBookId: BOOK },
    disclosureConfirmed: true, operationId: OP_A, generationIdFactory: () => UUID_A,
  })
  assert.equal(result.state, 'backup-complete')

  const cached = Object.keys(requireFromBundle.cache).map(normalize)
  const has = suffix => {
    const needle = path.normalize(suffix).toLowerCase()
    return cached.some(file => file.endsWith(needle))
  }
  assert.equal(has('host/webdav/node_modules/better-sqlite3/index.cjs'), true)
  assert.equal(has('host/sqlite/dist/index.cjs'), true)
  assert.equal(has('host/sqlite/dist/core.cjs'), true)
  assert.equal(cached.some(file => /pagekin[\\/]node_modules[\\/](?:\.pnpm[\\/])?better-sqlite3/u.test(file)), false)
  assert.equal(cached.some(file => file.includes('better-sqlite3\\build') || file.includes('better-sqlite3/build')), false)
})

test('configureWebdavHost validates input, reports state, and replaces previous state on reconfigure', () => {
  for (const bad of [null, {}, { dataDir: '' }, { dataDir: '   ' }, { dataDir: 42 }]) {
    assert.throws(() => api.configureWebdavHost(bad), expectCode('CLOUD_BACKUP_INPUT_INVALID'))
  }
  const dataDir = workspace()
  const keys = testKeystore(api)
  const state = api.configureWebdavHost({ dataDir, keystore: keys.hooks })
  assert.equal(state.configured, true)
  assert.equal(state.dataDir, path.resolve(dataDir))
  assert.equal(state.keystoreSource, 'injected')
  assert.equal(state.keystoreBackend, 'test_keystore_aes256gcm_random_key')
  assert.equal(state.archiveSource, 'bundled')
  assert.equal(state.hasProgressHook, false)
  assert.deepEqual(state.activeOperationIds, [])
  assert.equal(api.isWebdavHostConfigured(), true)
  const injected = api.configureWebdavHost({
    dataDir, keystore: { ...keys.hooks, backend: undefined },
    archive: { async exportProjectArchive() { throw new Error('x') }, async restoreProjectArchive() { throw new Error('x') } },
    onProgress: () => {},
    platform: 'android',
  })
  assert.equal(injected.archiveSource, 'injected')
  assert.equal(injected.hasProgressHook, true)
  assert.equal(injected.keystoreBackend, 'android_keystore')
  assert.equal(api.isWebdavHostConfigured(), true)
  // describeCloudBackupError normalises upstream/webdav/host/fs errors.
  assert.deepEqual(api.describeCloudBackupError(new Error('PORTABLE_RESTORE_INVALID')), {
    name: 'Error', code: 'PORTABLE_RESTORE_INVALID', message: 'PORTABLE_RESTORE_INVALID',
  })
  assert.deepEqual(api.describeCloudBackupError(new api.WebDavBackupError('WEBDAV_AUTH')), {
    name: 'WebDavBackupError', code: 'WEBDAV_AUTH', message: 'WEBDAV_AUTH',
  })
  assert.equal(api.cloudBackupErrorCode(new api.CloudBackupHostError('CLOUD_BACKUP_CANCELLED')), 'CLOUD_BACKUP_CANCELLED')
  assert.equal(api.cloudBackupErrorCode('plain'), undefined)
})
