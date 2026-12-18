// Host environment glue for the independent WebDAV cloud-backup package.
//
// `configureWebdavHost()` wires the real upstream services:
//   - `CloudCredentialStore`     (electron/services/cloud-credential-store.ts)  -> <dataDir>/cloud-backup-credentials.json
//   - `CloudProjectBindingStore` (electron/services/cloud-project-binding-store.ts) -> <dataDir>/cloud-backup-bindings.json
//   - `WebDavBackupService`      (electron/services/webdav-backup-service.ts)
//   - bundled P2-8 archive adapter (`exportProjectArchive` / `restoreProjectArchive`) for staging backup.ainovel files
// and mirrors the upstream controller's staging directory (`<dataDir>/cloud-backup-staging/<operationId>-XXXX/`).

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { configureHost, getHostEnvironment } from 'electron'

import { CloudCredentialStore, type SafeStorageLike } from '../../../../electron/services/cloud-credential-store'
import { CloudProjectBindingStore } from '../../../../electron/services/cloud-project-binding-store'
import { WebDavBackupService, type WebDavBackupServiceOptions } from '../../../../electron/services/webdav-backup-service'
import { removeDirectoryWithWindowsRetry } from '../../../../electron/utils/remove-directory'
import { ignoreFailureSync } from '../../../../src/shared/ignore-failure'
import { bundledArchiveAdapter } from './archive-binding'
import { CloudBackupHostError, fail, stringField, unwritableErrno } from './errors'
import { safeStorageFromKeystore, safeStorageFromShim } from './keystore'
import type {
  ArchiveAdapter,
  HostKeystoreHooks,
  WebdavHostOptions,
  WebdavHostState,
  WebdavProgressEvent,
  WebdavProgressListener,
} from './types'

export const CLOUD_BACKUP_STAGING_DIRECTORY = 'cloud-backup-staging'
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export interface HostRuntimeState {
  readonly dataDir: string
  readonly platform: string
  readonly keystoreHooks: HostKeystoreHooks | null
  readonly keystoreSource: 'injected' | 'electron-shim'
  readonly safeStorage: SafeStorageLike
  readonly archive: ArchiveAdapter
  readonly archiveSource: 'bundled' | 'injected'
  readonly onProgress: WebdavProgressListener | null
  readonly credentialStore: CloudCredentialStore
  readonly bindingStore: CloudProjectBindingStore
  readonly serviceOptions: WebDavBackupServiceOptions
  readonly baseService: WebDavBackupService
  readonly idFactory: () => string
  readonly now: () => Date
  readonly operations: Map<string, AbortController>
}

let activeHost: HostRuntimeState | null = null

/** Configures (or reconfigures, replacing previous state — used to simulate restarts in tests) the WebDAV host. */
export function configureWebdavHost(options: WebdavHostOptions): WebdavHostState {
  if (!options || typeof options.dataDir !== 'string' || !options.dataDir.trim()) {
    throw new CloudBackupHostError('CLOUD_BACKUP_INPUT_INVALID')
  }
  const dataDir = path.resolve(options.dataDir)
  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (error) {
    if (unwritableErrno(error)) fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
    throw error
  }
  const platform = options.platform ?? process.platform
  const hooks: HostKeystoreHooks | null = options.keystore && typeof options.keystore === 'object' ? options.keystore : null
  const keystoreSource = hooks ? 'injected' : 'electron-shim'
  const safeStorage = hooks
    ? safeStorageFromKeystore(hooks, platform === 'android' ? 'android_keystore' : 'host_keystore')
    : safeStorageFromShim()
  if (hooks) {
    // Mirror the injected keystore into the shared electron-shim runtime so any other embedded copy of the shim
    // (archive adapter, embedding host) sees the same synchronous keystore hooks.
    try {
      configureHost({
        keystoreEncrypt: (plain: string) => hooks.encrypt(plain),
        keystoreDecrypt: (encrypted: Buffer) => hooks.decrypt(encrypted),
        keystoreBackend: hooks.backend ?? (platform === 'android' ? 'android_keystore' : 'host_keystore'),
        keystoreAvailable: hooks.available !== false,
      } as never)
    } catch {
      // The shim runtime is optional for credential storage (our adapter above talks to the hooks directly).
    }
  }

  const idFactory = options.idFactory ?? randomUUID
  const now = options.now ?? (() => new Date())
  const credentialStore = new CloudCredentialStore({
    rootPath: dataDir,
    safeStorage,
    platform: platform as NodeJS.Platform,
    idFactory,
  })
  const bindingStore = new CloudProjectBindingStore(dataDir)
  const serviceOptions: WebDavBackupServiceOptions = {}
  if (options.fetchImpl) serviceOptions.fetchImpl = options.fetchImpl
  if (options.timeoutMs !== undefined) serviceOptions.timeoutMs = options.timeoutMs
  if (options.transferTimeoutMs !== undefined) serviceOptions.transferTimeoutMs = options.transferTimeoutMs
  if (options.maxXmlBytes !== undefined) serviceOptions.maxXmlBytes = options.maxXmlBytes
  if (options.maxJsonBytes !== undefined) serviceOptions.maxJsonBytes = options.maxJsonBytes
  if (options.maxArchiveBytes !== undefined) serviceOptions.maxArchiveBytes = options.maxArchiveBytes

  const host: HostRuntimeState = {
    dataDir,
    platform: String(platform),
    keystoreHooks: hooks,
    keystoreSource,
    safeStorage,
    archive: options.archive ?? bundledArchiveAdapter,
    archiveSource: options.archive ? 'injected' : 'bundled',
    onProgress: options.onProgress ?? null,
    credentialStore,
    bindingStore,
    serviceOptions,
    baseService: new WebDavBackupService(serviceOptions),
    idFactory,
    now,
    operations: new Map(),
  }
  activeHost = host
  return getWebdavHostState()
}

export function getWebdavHostState(): WebdavHostState {
  if (!activeHost) {
    return {
      configured: false,
      dataDir: null,
      platform: null,
      keystoreSource: null,
      keystoreBackend: null,
      archiveSource: null,
      hasProgressHook: false,
      activeOperationIds: [],
    }
  }
  let backend: string | null = null
  try { backend = activeHost.safeStorage.getSelectedStorageBackend?.() ?? null } catch { backend = null }
  return {
    configured: true,
    dataDir: activeHost.dataDir,
    platform: activeHost.platform,
    keystoreSource: activeHost.keystoreSource,
    keystoreBackend: backend,
    archiveSource: activeHost.archiveSource,
    hasProgressHook: activeHost.onProgress !== null,
    activeOperationIds: [...activeHost.operations.keys()],
  }
}

export function isWebdavHostConfigured(): boolean {
  return activeHost !== null
}

/** Returns the active host state or throws `WEBDAV_HOST_NOT_CONFIGURED`. */
export function requireHost(): HostRuntimeState {
  if (!activeHost) throw new CloudBackupHostError('WEBDAV_HOST_NOT_CONFIGURED')
  return activeHost
}

/** Returns the shim environment dataDir if the host has not been configured explicitly (diagnostics only). */
export function getShimDataDir(): string | null {
  try { return getHostEnvironment().dataDir } catch { return null }
}

export function createWebdavService(
  host: HostRuntimeState,
  overrides: Pick<WebDavBackupServiceOptions, 'generationIdFactory' | 'now' | 'fetchImpl' | 'timeoutMs' | 'transferTimeoutMs' | 'maxXmlBytes' | 'maxJsonBytes' | 'maxArchiveBytes'> = {},
): WebDavBackupService {
  if (Object.values(overrides).every(value => value === undefined)) return host.baseService
  return new WebDavBackupService({ ...host.serviceOptions, ...overrides })
}

export function validateOperationId(raw: unknown): string {
  if (typeof raw !== 'string' || !OPERATION_ID.test(raw)) fail('CLOUD_BACKUP_INPUT_INVALID')
  return raw
}

/** Registers an AbortController for `operationId` (rejects duplicates with CLOUD_BACKUP_OPERATION_CONFLICT). */
export async function withOperation<T>(
  host: HostRuntimeState,
  rawId: unknown,
  operation: (signal: AbortSignal, id: string) => Promise<T>,
): Promise<T> {
  const id = validateOperationId(rawId)
  if (host.operations.has(id)) fail('CLOUD_BACKUP_OPERATION_CONFLICT')
  const controller = new AbortController()
  host.operations.set(id, controller)
  try {
    return await operation(controller.signal, id)
  } finally {
    host.operations.delete(id)
  }
}

/** Aborts one active operation (by UUID) or all active operations when `rawId` is omitted. */
export function cancelActiveOperation(host: HostRuntimeState, rawId?: unknown): { success: true; cancelled: boolean } {
  if (rawId !== undefined) {
    const id = validateOperationId(rawId)
    const controller = host.operations.get(id)
    if (!controller) return { success: true, cancelled: false }
    controller.abort()
    return { success: true, cancelled: true }
  }
  const controllers = [...host.operations.values()]
  for (const controller of controllers) controller.abort()
  return { success: true, cancelled: controllers.length > 0 }
}

export function emitProgress(
  host: HostRuntimeState,
  event: Omit<WebdavProgressEvent, 'at'>,
  extra?: WebdavProgressListener,
): void {
  const full: WebdavProgressEvent = { ...event, at: host.now().toISOString() }
  for (const listener of [host.onProgress, extra]) {
    if (!listener) continue
    try { listener(full) } catch { /* progress callbacks must never break operations */ }
  }
}

/** Mirrors upstream controller `createStagingRoot()`: `<dataDir>/cloud-backup-staging/<operationId>-XXXXXX`. */
export function createStagingRoot(host: HostRuntimeState, operationId: string): string {
  const parent = path.join(path.resolve(host.dataDir), CLOUD_BACKUP_STAGING_DIRECTORY)
  let root: string
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    const parentInfo = fs.lstatSync(parent)
    if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
    root = fs.mkdtempSync(path.join(parent, `${operationId}-`))
  } catch (error) {
    if (unwritableErrno(error)) fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
    throw error
  }
  ignoreFailureSync(`Failed to set staging directory permissions on ${root}`, () => fs.chmodSync(root, 0o700))
  return root
}

/** Mirrors upstream controller `removeStagingRoot()`: prefix/containment checks, Windows retry, sanitized warning. */
export async function removeStagingRoot(host: HostRuntimeState, operationId: string, stagingRoot: string): Promise<void> {
  const parent = path.join(path.resolve(host.dataDir), CLOUD_BACKUP_STAGING_DIRECTORY)
  const relative = path.relative(parent, stagingRoot)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
    || !path.basename(stagingRoot).startsWith(`${operationId}-`)) return
  try {
    await removeDirectoryWithWindowsRetry(stagingRoot)
  } catch (error) {
    console.warn('[cloud-backup] staging cleanup deferred', stringField(error, 'code'))
  }
}
