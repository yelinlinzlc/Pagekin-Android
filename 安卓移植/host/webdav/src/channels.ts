// Channel-ready facade: the 8 upstream `cloud-backup:*` channels from `src/shared/cloud-backup.ts`
// (`CloudBackupChannels`), implemented with the same request parsing, response envelopes, failure codes and
// security checks as `electron/controllers/cloud-backup-controller.ts`.
//
// Host-specific steps are injected callbacks:
//   - assertProjectSession(session): upstream `projectAccess.assertCurrentProjectContext(session, currentPath)`
//     (lease + current project validation); default only validates shape and returns the session path.
//   - resolveRestoreTarget(request, event): upstream `externalFileGrants.resolveExactPath(...)` using
//     `request.targetGrantId`; raw renderer-supplied target paths are never trusted. Missing resolver rejects
//     restore-copy with CLOUD_BACKUP_INPUT_INVALID.
//   - onRestoredProject({ receipt, request }): register recent project + read restored project name; throwing makes
//     `recentProjectUpdated: false` without failing the restore.

import path from 'node:path'

import type {
  CloudBackupChannels,
  CloudBackupFailure,
  CloudBackupProjectSessionContext,
  CloudBackupRestoreCopyRequest,
} from '../../../../src/shared/cloud-backup'
import type { RestorePortableProjectReceipt } from '../../archive/src/index'
import { cancelActiveOperation, requireHost, validateOperationId } from './host'
import { connect, clearCredential } from './credentials'
import { confirmBinding, getBackupView } from './bindings'
import { listBackups, runBackupOperation, runRestoreOperation } from './backup'
import { cloudBackupFailure, CloudBackupHostError, fail, webDavInputRejected } from './errors'
import type { WebdavProgressListener } from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export type CloudBackupChannelName = keyof CloudBackupChannels
export type CloudBackupChannelHandler = (event: unknown, argument: unknown) => Promise<unknown>
export type CloudBackupChannelHandlers = Record<CloudBackupChannelName, CloudBackupChannelHandler>

export const CLOUD_BACKUP_CHANNEL_NAMES: readonly CloudBackupChannelName[] = Object.freeze([
  'cloud-backup:view',
  'cloud-backup:connect',
  'cloud-backup:confirm-binding',
  'cloud-backup:backup',
  'cloud-backup:list',
  'cloud-backup:restore-copy',
  'cloud-backup:cancel',
  'cloud-backup:clear-credential',
] as const)

export interface AssertedProjectSession {
  projectId: string
  rootPath: string
}

export interface CloudBackupChannelHostOptions {
  /** Upstream `projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())` equivalent. */
  assertProjectSession?: (session: CloudBackupProjectSessionContext) => AssertedProjectSession | Promise<AssertedProjectSession>
  /** Resolves `request.targetGrantId` to an absolute destination project root (grant service in host/entry). */
  resolveRestoreTarget?: (request: CloudBackupRestoreCopyRequest, event: unknown) => string | Promise<string>
  /** Registers the restored copy in the recent-projects list (and reads its name); throw to report not updated. */
  onRestoredProject?: (info: { receipt: RestorePortableProjectReceipt; request: CloudBackupRestoreCopyRequest }) => void | Promise<void>
  /** Extra progress listener for backup / restore-copy operations (host onProgress is called as well). */
  onProgress?: WebdavProgressListener
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('CLOUD_BACKUP_INPUT_INVALID')
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value) fail('CLOUD_BACKUP_INPUT_INVALID')
  return value
}

function operationId(value: unknown): string {
  const candidate = string(value)
  if (!UUID.test(candidate)) fail('CLOUD_BACKUP_INPUT_INVALID')
  return candidate
}

function projectSession(value: unknown): CloudBackupProjectSessionContext {
  const source = record(value)
  return {
    projectId: string(source.projectId),
    leaseId: string(source.leaseId),
    projectPath: string(source.projectPath),
  }
}

function defaultAssertProjectSession(session: CloudBackupProjectSessionContext): AssertedProjectSession {
  if (!UUID.test(session.projectId)) fail('CLOUD_BACKUP_INPUT_INVALID')
  return { projectId: session.projectId, rootPath: path.resolve(session.projectPath) }
}

/** Creates handlers for all 8 `cloud-backup:*` channels. Host must be (or later be) configured. */
export function createCloudBackupChannelHandlers(options: CloudBackupChannelHostOptions = {}): CloudBackupChannelHandlers {
  const assertSession = async (session: CloudBackupProjectSessionContext): Promise<AssertedProjectSession> => {
    const raw = options.assertProjectSession ? await options.assertProjectSession(session) : defaultAssertProjectSession(session)
    if (!raw || typeof raw.projectId !== 'string' || typeof raw.rootPath !== 'string' || !raw.projectId || !raw.rootPath) {
      fail('CLOUD_BACKUP_INPUT_INVALID')
    }
    return { projectId: raw.projectId, rootPath: raw.rootPath }
  }

  const runOperation = async <T>(
    rawId: unknown,
    operation: (signal: AbortSignal, id: string) => Promise<T>,
  ): Promise<T | CloudBackupFailure> => {
    let host
    try { host = requireHost() } catch (error) { return cloudBackupFailure(error) }
    let id: string
    try { id = operationId(rawId) } catch (error) { return cloudBackupFailure(error) }
    if (host.operations.has(id)) return cloudBackupFailure(new CloudBackupHostError('CLOUD_BACKUP_OPERATION_CONFLICT'), id)
    const controller = new AbortController()
    host.operations.set(id, controller)
    try {
      return await operation(controller.signal, id)
    } catch (error) {
      return cloudBackupFailure(error, id)
    } finally {
      host.operations.delete(id)
    }
  }

  const view: CloudBackupChannelHandler = async (_event, rawSession) => {
    try {
      const active = await assertSession(projectSession(rawSession))
      const current = getBackupView(active.projectId)
      return { success: true, state: current.state, binding: current.binding, account: current.account }
    } catch (error) {
      return cloudBackupFailure(error)
    }
  }

  const connectHandler: CloudBackupChannelHandler = async (_event, rawRequest) => {
    try {
      const request = record(rawRequest)
      const candidate = {
        accountId: typeof request.accountId === 'string' ? request.accountId : undefined,
        endpoint: string(request.endpoint),
        username: string(request.username),
        secret: string(request.secret),
      }
      const result = await connect(candidate)
      return {
        success: true as const,
        state: 'connected' as const,
        account: result.account,
        ...(result.warning ? { warning: result.warning } : {}),
      }
    } catch (error) {
      return cloudBackupFailure(webDavInputRejected(error) ? new CloudBackupHostError('CLOUD_BACKUP_CREDENTIAL_INVALID') : error)
    }
  }

  const confirmBindingHandler: CloudBackupChannelHandler = async (_event, rawRequest) => {
    try {
      const request = record(rawRequest)
      const active = await assertSession(projectSession(request.projectSession))
      const accountId = string(request.localEndpointAccountId)
      const result = confirmBinding({
        localProjectId: active.projectId,
        localEndpointAccountId: accountId,
        ...(request.cloudBookId !== undefined ? { cloudBookId: request.cloudBookId as string } : {}),
        lastSelectedParentGenerationIds: request.lastSelectedParentGenerationIds,
        expectedRevision: request.expectedRevision,
      })
      return {
        success: true as const,
        state: 'configured' as const,
        binding: result.binding,
        ...(result.staleCredentialRetained ? { staleCredentialRetained: true as const } : {}),
      }
    } catch (error) {
      return cloudBackupFailure(error instanceof Error && error.message === 'CLOUD_BINDING_INPUT_INVALID'
        ? new CloudBackupHostError('CLOUD_BACKUP_BOOK_ID_INVALID') : error)
    }
  }

  const backupHandler: CloudBackupChannelHandler = async (_event, rawRequest) => {
    let request: Record<string, unknown> | null
    try { request = record(rawRequest) } catch { request = null }
    if (!request) return cloudBackupFailure(new CloudBackupHostError('CLOUD_BACKUP_INPUT_INVALID'))
    return runOperation(request.operationId, async (signal, id) => {
      if (request!.disclosureConfirmed !== true) fail('CLOUD_BACKUP_DISCLOSURE_CONFIRMATION_REQUIRED')
      const currentSession = projectSession(request!.projectSession)
      const host = requireHost()
      const result = await runBackupOperation(host, {
        projectPath: currentSession.projectPath,
        localProjectId: currentSession.projectId,
        disclosureConfirmed: true,
        operationId: id,
        signal,
        onProgress: options.onProgress,
        assertProject: async () => {
          const checked = await assertSession(currentSession)
          return { rootPath: checked.rootPath }
        },
      }, signal, id)
      return {
        success: true as const,
        state: result.state,
        operationId: id,
        generation: result.generation,
        backupPoint: result.backupPoint,
        bindingSaved: result.bindingSaved,
        binding: result.binding,
        ...(result.omittedReviewCycles ? { omittedReviewCycles: result.omittedReviewCycles } : {}),
      }
    })
  }

  const list: CloudBackupChannelHandler = async (_event, rawRequest) => {
    try {
      const request = record(rawRequest)
      const accountId = string(request.localEndpointAccountId)
      const cloudBookId = string(request.cloudBookId)
      const generations = await listBackups({ accountId, cloudBookId })
      return { success: true as const, state: 'listed' as const, generations }
    } catch (error) {
      return cloudBackupFailure(error)
    }
  }

  const restoreCopy: CloudBackupChannelHandler = async (event, rawRequest) => {
    let request: Record<string, unknown> | null
    try { request = record(rawRequest) } catch { request = null }
    if (!request) return cloudBackupFailure(new CloudBackupHostError('CLOUD_BACKUP_INPUT_INVALID'))
    return runOperation(request.operationId, async (signal, id) => {
      const accountId = string(request!.localEndpointAccountId)
      const cloudBookId = string(request!.cloudBookId)
      const generationId = string(request!.generationId)
      string(request!.targetGrantId)
      let targetProjectRoot: string
      try {
        if (!options.resolveRestoreTarget) fail('CLOUD_BACKUP_INPUT_INVALID')
        const resolved = await options.resolveRestoreTarget!(request as unknown as CloudBackupRestoreCopyRequest, event)
        if (typeof resolved !== 'string' || !resolved.trim()) fail('CLOUD_BACKUP_INPUT_INVALID')
        targetProjectRoot = resolved
      } catch {
        fail('CLOUD_BACKUP_INPUT_INVALID')
      }
      const host = requireHost()
      const result = await runRestoreOperation(host, {
        accountId,
        cloudBookId,
        generationId,
        targetRoot: targetProjectRoot,
        saveBinding: true,
        operationId: id,
        signal,
        onProgress: options.onProgress,
      }, signal, id)
      let recentProjectUpdated = false
      if (options.onRestoredProject) {
        try {
          await options.onRestoredProject({ receipt: result.receipt, request: request as unknown as CloudBackupRestoreCopyRequest })
          recentProjectUpdated = true
        } catch {
          recentProjectUpdated = false
        }
      }
      return {
        success: true as const,
        state: result.state,
        operationId: id,
        receipt: result.receipt,
        bindingSaved: result.bindingSaved,
        binding: result.binding,
        recentProjectUpdated,
      }
    })
  }

  const cancel: CloudBackupChannelHandler = async (_event, rawId) => {
    try {
      const id = operationId(rawId)
      return cancelActiveOperation(requireHost(), id)
    } catch (error) {
      return cloudBackupFailure(error)
    }
  }

  const clearCredentialHandler: CloudBackupChannelHandler = async (_event, rawAccountId) => {
    try {
      const accountId = string(rawAccountId)
      const result = clearCredential(accountId)
      return { success: true as const, state: 'unconfigured' as const, affectedBindings: result.affectedBindings }
    } catch (error) {
      return cloudBackupFailure(error)
    }
  }

  return {
    'cloud-backup:view': view,
    'cloud-backup:connect': connectHandler,
    'cloud-backup:confirm-binding': confirmBindingHandler,
    'cloud-backup:backup': backupHandler,
    'cloud-backup:list': list,
    'cloud-backup:restore-copy': restoreCopy,
    'cloud-backup:cancel': cancel,
    'cloud-backup:clear-credential': clearCredentialHandler,
  }
}

export interface CloudBackupIpcRegistrar {
  handle(channel: string, handler: (event: unknown, argument: unknown) => unknown): void
}

/** Registers the 8 channel handlers on an IPC registrar (upstream `handle()` wrapper or host/entry router `ipc`). */
export function registerCloudBackupHostChannels(
  ipc: CloudBackupIpcRegistrar,
  options: CloudBackupChannelHostOptions = {},
): CloudBackupChannelHandlers {
  const handlers = createCloudBackupChannelHandlers(options)
  for (const channel of CLOUD_BACKUP_CHANNEL_NAMES) ipc.handle(channel, handlers[channel])
  return handlers
}

export { validateOperationId }
