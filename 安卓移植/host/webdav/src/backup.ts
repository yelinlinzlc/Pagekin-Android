// Coordination layer for cloud backup / list / restore-as-copy / cancel.
//
// Mirrors upstream `electron/controllers/cloud-backup-controller.ts` step by step on top of the real upstream
// services bundled into this package:
//   - export/restore: P2-8 `@pagekin/host-archive` (`exportProjectArchive` / `restoreProjectArchive`)
//   - upload/download/list: real `WebDavBackupService` (electron/services/webdav-backup-service.ts)
//   - credentials/bindings: real `CloudCredentialStore` / `CloudProjectBindingStore`
// It replaces only the desktop-specific shell (Electron IPC, worker_threads export host, external file grants,
// recent-projects registry, projectAccess session checks) with explicit options / host callbacks.

import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'

import { WebDavBackupError, WebDavBackupService, type WebDavGeneration } from '../../../../electron/services/webdav-backup-service'
import type { CloudProjectBinding } from '../../../../electron/services/cloud-project-binding-store'
import { normalizeWebDavEndpoint } from '../../../../electron/services/cloud-credential-store'
import { SchemaMigrationError } from '../../../../electron/migrations/registry'
import { mapBindingError } from './bindings'
import { resolveRemoteAccount, resolveStoredAccount } from './credentials'
import {
  asHostError,
  CloudBackupHostError,
  fail,
  mapCloudBackupError,
  restoreTargetErrno,
  stagingWriteErrno,
  stringField,
  unwritableErrno,
  webDavInputRejected,
} from './errors'
import {
  cancelActiveOperation,
  createStagingRoot,
  createWebdavService,
  emitProgress,
  removeStagingRoot,
  requireHost,
  withOperation,
  type HostRuntimeState,
} from './host'
import type {
  BackupCredentialConfig,
  BackupConfigInput,
  BackupProjectOptions,
  BackupProjectResult,
  ListBackupsInput,
  RestoreBackupAsCopyOptions,
  RestoreBackupAsCopyResult,
} from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,511}$/u
const MAX_PARENTS = 256

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

function sameCanonicalRoot(left: string, right: string): boolean {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function normalizeRawCredential(ref: BackupCredentialConfig): void {
  const { endpoint, username, secret } = ref
  if (typeof endpoint !== 'string' || !endpoint.trim() || typeof username !== 'string' || !username
    || typeof secret !== 'string' || !secret) {
    fail('CLOUD_BACKUP_CREDENTIAL_INVALID')
  }
  for (const value of [username, secret]) {
    for (const character of value) {
      const codePoint = character.codePointAt(0)
      if (codePoint !== undefined && (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))) {
        fail('CLOUD_BACKUP_CREDENTIAL_INVALID')
      }
    }
  }
  try {
    normalizeWebDavEndpoint(endpoint)
  } catch {
    fail('CLOUD_BACKUP_ENDPOINT_INVALID')
  }
}

function credentialRefOf(source: BackupCredentialConfig): BackupCredentialConfig {
  return {
    ...(source.accountId !== undefined ? { accountId: source.accountId } : {}),
    ...(source.endpoint !== undefined ? { endpoint: source.endpoint } : {}),
    ...(source.username !== undefined ? { username: source.username } : {}),
    ...(source.secret !== undefined ? { secret: source.secret } : {}),
  }
}

/**
 * Low-level connection test (`WebDavBackupService.checkConnection`): PROPFIND Depth:0 with Basic auth.
 * Throws upstream `WebDavBackupError` codes (WEBDAV_AUTH / WEBDAV_NOT_FOUND / WEBDAV_NETWORK / WEBDAV_INPUT_INVALID).
 * Does not require or persist credentials, and works before `configureWebdavHost()`.
 */
export async function testConnection(
  config: { endpoint: string; username: string; secret: string },
  options: { signal?: AbortSignal } = {},
): Promise<{ connected: true }> {
  let service: WebDavBackupService
  try { service = requireHost().baseService } catch { service = new WebDavBackupService() }
  return service.checkConnection(config as never, options.signal)
}

/** Core backup flow (assumes operationId already registered by the caller). */
export async function runBackupOperation(
  host: HostRuntimeState,
  options: BackupProjectOptions,
  signal: AbortSignal,
  operationId: string,
): Promise<BackupProjectResult> {
  const startedAt = performance.now()
  if (!options || typeof options !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
  if (options.disclosureConfirmed !== true) fail('CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED')
  if (typeof options.projectPath !== 'string' || !options.projectPath.trim()) fail('CLOUD_BACKUP_INPUT_INVALID')
  let projectPath = path.resolve(options.projectPath)
  const bindingMode = options.localProjectId !== undefined
  if (bindingMode && (options.config !== undefined || options.cloudBookId !== undefined || options.parentGenerationIds !== undefined)) {
    fail('CLOUD_BACKUP_INPUT_INVALID')
  }

  let localProjectId: string | null = null
  let capturedBinding: CloudProjectBinding | null = null
  let cloudBookId: string
  let parents: string[]
  let credentialRef: BackupCredentialConfig

  if (bindingMode) {
    if (typeof options.localProjectId !== 'string' || !UUID.test(options.localProjectId)) fail('CLOUD_BACKUP_INPUT_INVALID')
    localProjectId = options.localProjectId
    const asserted = await options.assertProject?.()
    if (asserted && typeof asserted.rootPath === 'string' && asserted.rootPath) projectPath = path.resolve(asserted.rootPath)
    let binding: CloudProjectBinding | null
    try {
      binding = host.bindingStore.get(localProjectId)
    } catch (error) {
      throw mapBindingError(error)
    }
    if (!binding || binding.mode === 'unconfigured') fail('CLOUD_BACKUP_NOT_CONFIGURED')
    if (binding.mode !== 'writable') fail('CLOUD_BACKUP_BINDING_READ_ONLY')
    capturedBinding = { ...binding, lastSelectedParentGenerationIds: [...binding.lastSelectedParentGenerationIds] }
    cloudBookId = capturedBinding.cloudBookId
    parents = [...capturedBinding.lastSelectedParentGenerationIds]
    // Stored secret is resolved only AFTER export (upstream: "resolves the upload secret only after export").
    credentialRef = { accountId: capturedBinding.localEndpointAccountId }
  } else {
    if (!options.config || typeof options.config !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
    const asserted = await options.assertProject?.()
    if (asserted && typeof asserted.rootPath === 'string' && asserted.rootPath) projectPath = path.resolve(asserted.rootPath)
    const config: BackupConfigInput = options.config
    const requestedBookId = options.cloudBookId ?? config.cloudBookId
    if (typeof requestedBookId !== 'string' || !SAFE_ID.test(requestedBookId)) fail('CLOUD_BACKUP_BOOK_ID_INVALID')
    cloudBookId = requestedBookId
    const rawParents = options.parentGenerationIds ?? config.parentGenerationIds ?? []
    if (!Array.isArray(rawParents)) fail('CLOUD_BACKUP_INPUT_INVALID')
    const deduped = [...new Set(rawParents)]
    if (deduped.length > MAX_PARENTS || deduped.some(parent => typeof parent !== 'string' || !SAFE_ID.test(parent))) {
      fail('CLOUD_BACKUP_INPUT_INVALID')
    }
    parents = deduped as string[]
    credentialRef = credentialRefOf(config)
    const rawCredential = credentialRef.endpoint !== undefined || credentialRef.username !== undefined || credentialRef.secret !== undefined
    if (rawCredential) normalizeRawCredential(credentialRef)
    else if (typeof credentialRef.accountId !== 'string' || !credentialRef.accountId) fail('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')
  }

  emitProgress(host, { scope: 'backup', operationId, phase: 'staging' }, options.onProgress)
  const stagingRoot = createStagingRoot(host, operationId)
  const archivePath = path.join(stagingRoot, 'backup.ainovel')
  try {
    let exportResult: Awaited<ReturnType<HostRuntimeState['archive']['exportProjectArchive']>>
    try {
      exportResult = await host.archive.exportProjectArchive({
        projectPath,
        outFile: archivePath,
        attemptParentPath: stagingRoot,
        signal,
        onProgress: (phase, round) => {
          emitProgress(host, {
            scope: 'backup', operationId, phase: 'export', exportPhase: String(phase), round,
          }, options.onProgress)
        },
      })
    } catch (error) {
      if (signal.aborted) fail('CLOUD_BACKUP_CANCELLED')
      const code = stringField(error, 'code')
      const message = error instanceof Error ? error.message : ''
      if (code === 'ARCHIVE_OPERATION_ABORTED' || message === 'ARCHIVE_OPERATION_ABORTED') fail('CLOUD_BACKUP_CANCELLED')
      if (code === 'PORTABLE_EXPORT_SOURCE_CHANGED') fail('CLOUD_BACKUP_SOURCE_CHANGED')
      if (code === 'PORTABLE_EXPORT_AVATAR_DAMAGED') fail('CLOUD_BACKUP_AVATAR_DAMAGED')
      if (stagingWriteErrno(error, stagingRoot)) fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
      const damaged = error instanceof SchemaMigrationError ? error.damagedReviewCycle : undefined
      fail('CLOUD_BACKUP_ARCHIVE_FAILED', damaged)
    }
    if (signal.aborted) fail('CLOUD_BACKUP_CANCELLED')
    const reasserted = await options.assertProject?.()
    if (reasserted && typeof reasserted.rootPath === 'string' && reasserted.rootPath
      && !sameCanonicalRoot(reasserted.rootPath, projectPath)) {
      fail('CLOUD_BACKUP_BINDING_CONFLICT')
    }

    if (bindingMode) {
      let current: CloudProjectBinding | null
      try {
        current = host.bindingStore.get(localProjectId!)
      } catch (error) {
        throw mapBindingError(error)
      }
      if (!current || current.mode === 'unconfigured') fail('CLOUD_BACKUP_NOT_CONFIGURED')
      if (current.mode !== 'writable') fail('CLOUD_BACKUP_BINDING_READ_ONLY')
      const captured = capturedBinding!
      if (current.revision !== captured.revision
        || current.localEndpointAccountId !== captured.localEndpointAccountId
        || current.cloudBookId !== captured.cloudBookId
        || current.lastSelectedParentGenerationIds.length !== captured.lastSelectedParentGenerationIds.length
        || current.lastSelectedParentGenerationIds.some((parent, index) => parent !== captured.lastSelectedParentGenerationIds[index])) {
        fail('CLOUD_BACKUP_BINDING_CONFLICT')
      }
    }

    const remote = resolveRemoteAccount(host, credentialRef)
    emitProgress(host, { scope: 'backup', operationId, phase: 'upload', state: 'start' }, options.onProgress)
    const service = createWebdavService(host, {
      ...(options.generationIdFactory ? { generationIdFactory: options.generationIdFactory } : {}),
      ...(options.now ? { now: options.now } : {}),
    })
    let generation: WebDavGeneration
    try {
      generation = await service.appendGeneration({
        account: remote.account,
        cloudBookId,
        archivePath,
        originProjectId: exportResult.receipt.originProjectId,
        portableSnapshotGeneration: exportResult.receipt.snapshotGeneration,
        parentGenerationIds: parents,
        signal,
      })
    } catch (error) {
      throw asHostError(error)
    }
    emitProgress(host, {
      scope: 'backup', operationId, phase: 'upload', state: 'done', generationId: generation.generationId,
    }, options.onProgress)

    let bindingSaved = false
    let savedBinding: CloudProjectBinding | null = null
    if (bindingMode) {
      try {
        savedBinding = host.bindingStore.saveWritable({
          localProjectId: localProjectId!,
          cloudBookId: capturedBinding!.cloudBookId,
          localEndpointAccountId: capturedBinding!.localEndpointAccountId,
          lastSelectedParentGenerationIds: [generation.generationId],
          expectedRevision: capturedBinding!.revision,
        })
        bindingSaved = true
      } catch {
        // The remote generation was published successfully; keep it and report binding-not-saved.
        bindingSaved = false
        savedBinding = null
      }
      emitProgress(host, {
        scope: 'backup', operationId, phase: 'binding', generationId: generation.generationId, bindingSaved,
      }, options.onProgress)
    }

    const elapsedMs = roundMs(performance.now() - startedAt)
    emitProgress(host, {
      scope: 'backup', operationId, phase: 'cleanup', generationId: generation.generationId, elapsedMs,
    }, options.onProgress)
    emitProgress(host, {
      scope: 'backup', operationId, phase: 'done', generationId: generation.generationId,
      bindingSaved, state: bindingMode && !bindingSaved ? 'binding-not-saved' : 'backup-complete', elapsedMs,
    }, options.onProgress)
    return {
      state: bindingMode && !bindingSaved ? 'binding-not-saved' : 'backup-complete',
      mode: bindingMode ? 'binding' : 'direct',
      operationId,
      generation,
      backupPoint: exportResult.receipt.snapshotGeneration,
      bindingSaved,
      binding: savedBinding,
      ...(exportResult.receipt.omittedReviewCycles ? { omittedReviewCycles: exportResult.receipt.omittedReviewCycles } : {}),
      archiveSha256: exportResult.receipt.targetSha256,
      archiveByteSize: exportResult.receipt.targetByteSize,
      elapsedMs,
    }
  } finally {
    await removeStagingRoot(host, operationId, stagingRoot)
  }
}

/**
 * Exports the project to a staged `.ainovel` (via P2-8 archive) and uploads it as a new WebDAV generation
 * (`books/<cloudBookId>/generations/<newUuid>/{archive.ainovel, manifest.json, completion.json}`).
 *
 * Two modes:
 *   - binding mode (`localProjectId`): requires a confirmed writable binding; captures revision/parents before
 *     export, re-validates after export, advances the binding to `[newGenerationId]` with revision CAS
 *     (`state: 'binding-not-saved'` keeps the uploaded generation when the CAS fails).
 *   - direct mode (`config` + `cloudBookId`): explicit credentials (`{accountId}` or raw endpoint/username/secret)
 *     and cloud book; no binding is read or written.
 * Requires `disclosureConfirmed: true`. Throws `CloudBackupHostError` with upstream `CLOUD_BACKUP_*` codes.
 */
export async function backupProject(options: BackupProjectOptions): Promise<BackupProjectResult> {
  const host = requireHost()
  const operationId = typeof options?.operationId === 'string' ? options.operationId : randomUUID()
  return withOperation(host, operationId, (signal, id) => runBackupOperation(host, options, signal, id))
}

/** Lists generations for a book (PROPFIND Depth:1 + per-generation completion/manifest verification). */
export async function listBackups(input: ListBackupsInput): Promise<WebDavGeneration[]> {
  const host = requireHost()
  if (!input || typeof input !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
  const rawConfig: BackupCredentialConfig = input.config ?? credentialRefOf(input)
  const remote = resolveRemoteAccount(host, rawConfig)
  const cloudBookId = input.cloudBookId ?? (input.config as BackupConfigInput | undefined)?.cloudBookId
  if (typeof cloudBookId !== 'string' || !cloudBookId) fail('CLOUD_BACKUP_BOOK_ID_INVALID')
  try {
    return await host.baseService.listGenerations({ account: remote.account, cloudBookId, signal: input.signal })
  } catch (error) {
    if (webDavInputRejected(error)) fail('CLOUD_BACKUP_BOOK_ID_INVALID')
    throw asHostError(error)
  }
}

/** Core restore-as-copy flow (assumes operationId already registered by the caller). */
export async function runRestoreOperation(
  host: HostRuntimeState,
  options: RestoreBackupAsCopyOptions,
  signal: AbortSignal,
  operationId: string,
): Promise<RestoreBackupAsCopyResult> {
  const startedAt = performance.now()
  if (!options || typeof options !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
  const generationId = options.generationId
  const cloudBookId = options.cloudBookId
  if (typeof cloudBookId !== 'string' || !cloudBookId || typeof generationId !== 'string' || !generationId) {
    fail('CLOUD_BACKUP_INPUT_INVALID')
  }
  const targetRoot = options.targetRoot
  const targetParentDir = options.targetParentDir
  if ((targetRoot === undefined) === (targetParentDir === undefined)) fail('CLOUD_BACKUP_INPUT_INVALID')
  if (targetRoot !== undefined && (typeof targetRoot !== 'string' || !targetRoot.trim())) fail('CLOUD_BACKUP_INPUT_INVALID')
  if (targetParentDir !== undefined && (typeof targetParentDir !== 'string' || !targetParentDir.trim())) fail('CLOUD_BACKUP_INPUT_INVALID')

  const rawConfig: BackupCredentialConfig = options.config ?? credentialRefOf(options)
  const remote = resolveRemoteAccount(host, rawConfig)

  emitProgress(host, { scope: 'restore', operationId, phase: 'staging', generationId }, options.onProgress)
  const stagingRoot = createStagingRoot(host, operationId)
  const archivePath = path.join(stagingRoot, 'restore.ainovel')
  try {
    emitProgress(host, { scope: 'restore', operationId, phase: 'download', state: 'start', generationId }, options.onProgress)
    const downloadStartedAt = performance.now()
    let download: { generationId: string; targetArchivePath: string; archiveSha256: string; archiveByteSize: number }
    try {
      download = await host.baseService.downloadGeneration({
        account: remote.account,
        cloudBookId,
        generationId,
        targetArchivePath: archivePath,
        signal,
      })
    } catch (error) {
      if (error instanceof WebDavBackupError && error.code === 'WEBDAV_REMOTE_INVALID') fail('CLOUD_BACKUP_GENERATION_DAMAGED')
      if (unwritableErrno(error)) fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
      if (error instanceof WebDavBackupError) throw asHostError(error)
      if (signal.aborted) fail('CLOUD_BACKUP_CANCELLED')
      const mapped = mapCloudBackupError(error)
      throw new CloudBackupHostError(mapped.code, mapped.damagedReviewCycle)
    }
    const downloadElapsedMs = roundMs(performance.now() - downloadStartedAt)
    emitProgress(host, { scope: 'restore', operationId, phase: 'download', state: 'done', generationId }, options.onProgress)

    let restoreResult: Awaited<ReturnType<HostRuntimeState['archive']['restoreProjectArchive']>>
    try {
      restoreResult = await host.archive.restoreProjectArchive({
        archivePath,
        ...(targetRoot !== undefined ? { targetRoot } : { targetParentDir }),
        ...(options.suggestedName !== undefined ? { suggestedName: options.suggestedName } : {}),
        ...(options.newProjectId !== undefined ? { newProjectId: options.newProjectId } : {}),
        signal,
        ...(options.now !== undefined ? { now: options.now } : {}),
        onProgress: event => {
          emitProgress(host, {
            scope: 'restore', operationId, phase: 'restore', restorePhase: String(event.phase), generationId,
          }, options.onProgress)
        },
      })
    } catch (error) {
      if (signal.aborted) fail('CLOUD_BACKUP_CANCELLED')
      const code = stringField(error, 'code')
      const message = error instanceof Error ? error.message : ''
      if (message === 'PORTABLE_RESTORE_CANCELLED' || code === 'ARCHIVE_OPERATION_ABORTED' || message === 'ARCHIVE_OPERATION_ABORTED') {
        fail('CLOUD_BACKUP_CANCELLED')
      }
      if (code === 'PORTABLE_SCHEMA_UNSUPPORTED') fail('CLOUD_BACKUP_RESTORE_ARCHIVE_NEWER')
      if (code === 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE' || restoreTargetErrno(error, stagingRoot)) {
        fail('CLOUD_BACKUP_RESTORE_TARGET_UNWRITABLE')
      }
      fail('CLOUD_BACKUP_RESTORE_FAILED')
    }

    let binding: CloudProjectBinding | null = null
    if (options.saveBinding !== false && remote.accountId) {
      try {
        resolveStoredAccount(host, remote.accountId)
        binding = host.bindingStore.saveOriginReadonly({
          localProjectId: restoreResult.receipt.targetProjectId,
          cloudBookId,
          localEndpointAccountId: remote.accountId,
          lastSelectedParentGenerationIds: [generationId],
        })
      } catch {
        binding = null
      }
    }
    const bindingSaved = binding !== null
    emitProgress(host, {
      scope: 'restore', operationId, phase: 'binding', generationId, bindingSaved,
    }, options.onProgress)
    const elapsedMs = roundMs(performance.now() - startedAt)
    emitProgress(host, {
      scope: 'restore', operationId, phase: 'cleanup', generationId, elapsedMs,
    }, options.onProgress)
    emitProgress(host, {
      scope: 'restore', operationId, phase: 'done', generationId,
      bindingSaved, state: bindingSaved ? 'restore-complete' : 'binding-not-saved', elapsedMs,
    }, options.onProgress)
    return {
      state: bindingSaved ? 'restore-complete' : 'binding-not-saved',
      operationId,
      receipt: restoreResult.receipt,
      bindingSaved,
      binding,
      generationId,
      cloudBookId,
      download: {
        archiveSha256: download.archiveSha256,
        archiveByteSize: download.archiveByteSize,
        elapsedMs: downloadElapsedMs,
      },
      elapsedMs,
    }
  } finally {
    await removeStagingRoot(host, operationId, stagingRoot)
  }
}

/**
 * Downloads one generation from WebDAV into staging `<dataDir>/cloud-backup-staging/<op>/restore.ainovel`
 * (streaming, SHA-256 verified by the upstream service, temp file cleaned on failure) and restores it as a NEW
 * local project copy through P2-8 `restoreProjectArchive` (`targetParentDir` picks a free `<name>[-N]` folder and
 * never overwrites an existing project; `targetRoot` must not exist). When the credential reference is a stored
 * account (accountId), an `origin-readonly` binding is saved for the restored projectId.
 * Throws `CloudBackupHostError` with upstream `CLOUD_BACKUP_*` codes.
 */
export async function restoreBackupAsCopy(options: RestoreBackupAsCopyOptions): Promise<RestoreBackupAsCopyResult> {
  const host = requireHost()
  const operationId = typeof options?.operationId === 'string' ? options.operationId : randomUUID()
  return withOperation(host, operationId, (signal, id) => runRestoreOperation(host, options, signal, id))
}

/** Cancels one active operation by UUID, or all active operations when omitted (controller `cloud-backup:cancel`). */
export function cancelBackup(operationId?: string): { success: true; cancelled: boolean } {
  const host = requireHost()
  return cancelActiveOperation(host, operationId)
}

/** Active operation ids (backup + restore-copy currently in flight). */
export function getActiveOperations(): string[] {
  return [...requireHost().operations.keys()]
}

export { sameCanonicalRoot }
