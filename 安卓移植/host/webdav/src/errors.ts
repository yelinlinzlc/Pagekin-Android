// Error model for @pagekin/host-webdav.
// Mirrors upstream `electron/controllers/cloud-backup-controller.ts`:
//   - `WebDavBackupError` (WEBDAV_*) low-level codes from `webdav-backup-service.ts`
//   - `CloudBackupHostError` (CLOUD_BACKUP_*) high-level codes from `src/shared/cloud-backup.ts`
//   - `cloudBackupFailure()` produces the exact `CloudBackupFailure` envelope expected by the renderer.

import { resolve as resolvePath } from 'node:path'
import type { CloudBackupErrorCode, CloudBackupFailure } from '../../../../src/shared/cloud-backup'
import type { DamagedReviewCycle } from '../../../../src/shared/damaged-review-cycle'
import { WebDavBackupError, type WebDavBackupErrorCode } from '../../../../electron/services/webdav-backup-service'

export type HostErrorCode = CloudBackupErrorCode | 'WEBDAV_HOST_NOT_CONFIGURED'

/** High-level (controller-equivalent) error. `message` is always the fixed code — never raw server/fs text. */
export class CloudBackupHostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    readonly damagedReviewCycle?: DamagedReviewCycle,
  ) {
    super(code)
    this.name = 'CloudBackupHostError'
  }
}

export function fail(code: HostErrorCode, damagedReviewCycle?: DamagedReviewCycle): never {
  throw new CloudBackupHostError(code, damagedReviewCycle)
}

/** Mirrors upstream controller `webDavFailure()`. */
export function webDavFailure(code: WebDavBackupErrorCode): CloudBackupErrorCode {
  if (code === 'WEBDAV_AUTH') return 'CLOUD_BACKUP_AUTH_FAILED'
  if (code === 'WEBDAV_CANCELLED') return 'CLOUD_BACKUP_CANCELLED'
  if (code === 'WEBDAV_NETWORK') return 'CLOUD_BACKUP_NETWORK_FAILED'
  if (code === 'WEBDAV_PROXY_UNREACHABLE') return 'CLOUD_BACKUP_PROXY_UNREACHABLE'
  if (code === 'WEBDAV_PROXY_LOGIN_REQUIRED') return 'CLOUD_BACKUP_PROXY_LOGIN_REQUIRED'
  if (['WEBDAV_NOT_FOUND', 'WEBDAV_REMOTE_CONFLICT', 'WEBDAV_REMOTE_INVALID',
    'WEBDAV_DAV_RESPONSE_INVALID', 'WEBDAV_RESPONSE_TOO_LARGE'].includes(code)) return 'CLOUD_BACKUP_REMOTE_INVALID'
  return 'CLOUD_BACKUP_FAILED'
}

export function webDavInputRejected(error: unknown): boolean {
  return error instanceof WebDavBackupError && error.code === 'WEBDAV_INPUT_INVALID'
}

export function stringField(error: unknown, key: 'name' | 'code' | 'syscall' | 'path' | 'message'): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const value = (error as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

const UNWRITABLE_ERRNO = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EROFS'])

export function unwritableErrno(error: unknown): boolean {
  return UNWRITABLE_ERRNO.has(stringField(error, 'code') ?? '')
}

export function failedInside(error: unknown, root: string): boolean {
  const failedPath = stringField(error, 'path')
  if (failedPath === undefined) return false
  const resolved = resolvePath(failedPath)
  const resolvedRoot = resolvePath(root)
  const relative = resolved.slice(resolvedRoot.length)
  return resolved === resolvedRoot
    || resolved.toLowerCase().startsWith(resolvedRoot.toLowerCase())
      && (relative.startsWith('\\') || relative.startsWith('/'))
}

export function restoreTargetErrno(error: unknown, stagingRoot: string): boolean {
  return unwritableErrno(error) && !failedInside(error, stagingRoot)
}

export function stagingWriteErrno(error: unknown, stagingRoot: string): boolean {
  return stringField(error, 'code') === 'ENOSPC'
    || unwritableErrno(error) && failedInside(error, stagingRoot)
}

/**
 * Maps any error to the upstream `CloudBackupErrorCode` + optional damaged review cycle.
 * Order mirrors controller `errorCode()`.
 */
export function mapCloudBackupError(error: unknown): { code: CloudBackupErrorCode; damagedReviewCycle?: DamagedReviewCycle } {
  if (error instanceof CloudBackupHostError) {
    const code = error.code === 'WEBDAV_HOST_NOT_CONFIGURED' ? 'CLOUD_BACKUP_FAILED' : error.code
    return { code, ...(error.damagedReviewCycle ? { damagedReviewCycle: error.damagedReviewCycle } : {}) }
  }
  if (error instanceof WebDavBackupError) return { code: webDavFailure(error.code) }
  if (stringField(error, 'code') === 'ENOSPC') return { code: 'CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED' }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (message === 'CLOUD_BINDING_REVISION_CONFLICT') return { code: 'CLOUD_BACKUP_BINDING_CONFLICT' }
  if (message === 'PORTABLE_RESTORE_CANCELLED' || message === 'ARCHIVE_OPERATION_ABORTED') {
    return { code: 'CLOUD_BACKUP_CANCELLED' }
  }
  if (message === 'PORTABLE_SCHEMA_UNSUPPORTED') return { code: 'CLOUD_BACKUP_RESTORE_ARCHIVE_NEWER' }
  return { code: 'CLOUD_BACKUP_FAILED' }
}

/** Builds the renderer-facing failure envelope. Never includes raw server text, URLs, paths or secrets. */
export function cloudBackupFailure(error: unknown, operationId?: string): CloudBackupFailure {
  const { code, damagedReviewCycle } = mapCloudBackupError(error)
  if (code === 'CLOUD_BACKUP_FAILED') {
    // Upstream controller logs only name/code/syscall for genuinely unmapped failures.
    console.warn('[cloud-backup] unmapped failure', {
      name: stringField(error, 'name'),
      code: stringField(error, 'code'),
      syscall: stringField(error, 'syscall'),
    })
  }
  return {
    success: false,
    state: code === 'CLOUD_BACKUP_CANCELLED' ? 'cancelled' : 'failed',
    errorCode: code,
    failure: { code },
    ...(operationId ? { operationId } : {}),
    ...(damagedReviewCycle ? { damagedReviewCycle } : {}),
  }
}

export interface CloudBackupErrorInfo {
  name: string
  code?: string
  message: string
}

/** Normalises any thrown error into `{ name, code?, message }` for service API consumers. */
export function describeCloudBackupError(error: unknown): CloudBackupErrorInfo {
  if (error instanceof CloudBackupHostError) {
    return { name: error.name, code: error.code, message: error.message }
  }
  if (error instanceof Error) {
    const raw = error as Error & { code?: unknown }
    const code = typeof raw.code === 'string' && raw.code.length > 0
      ? raw.code
      : /^[A-Z][A-Z0-9_]+$/u.test(error.message) ? error.message : undefined
    return { name: error.name || 'Error', ...(code ? { code } : {}), message: error.message }
  }
  return { name: 'Error', message: String(error) }
}

export function cloudBackupErrorCode(error: unknown): string | undefined {
  return describeCloudBackupError(error).code
}

/** Wraps a low-level error/WebDavBackupError into the controller-equivalent CloudBackupHostError. */
export function asHostError(error: unknown): CloudBackupHostError {
  if (error instanceof CloudBackupHostError) return error
  const mapped = mapCloudBackupError(error)
  return new CloudBackupHostError(mapped.code, mapped.damagedReviewCycle)
}
