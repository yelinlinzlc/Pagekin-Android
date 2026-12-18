// Error types and small helpers shared by the independent archive package.

/** Usage / argument errors raised by the wrapper layer (not upstream archive/restore codes). */
export class ArchiveUsageError extends Error {
  readonly code: string

  constructor(code: string, message?: string) {
    super(message ?? code)
    this.name = 'ArchiveUsageError'
    this.code = code
  }
}

/** Raised when an export is cancelled through the optional `AbortSignal`. No partial archive is published. */
export class ArchiveOperationAbortedError extends Error {
  readonly code = 'ARCHIVE_OPERATION_ABORTED'

  constructor(options?: { cause?: unknown }) {
    super('ARCHIVE_OPERATION_ABORTED', options)
    this.name = 'ArchiveOperationAbortedError'
  }
}

export interface ArchiveErrorInfo {
  name: string
  code?: string
  message: string
  path?: string
}

/**
 * Normalises upstream / fs errors into `{ name, code, message, path }`.
 * Upstream archive/restore/schema errors carry `.code`; older modules throw `Error('CODE_SHAPE')` messages, which
 * are also surfaced as `code` when the whole message is an upper-snake code.
 */
export function describeArchiveError(error: unknown): ArchiveErrorInfo {
  if (error instanceof Error) {
    const raw = error as Error & { code?: unknown; path?: unknown }
    const code = typeof raw.code === 'string' && raw.code.length > 0
      ? raw.code
      : /^[A-Z][A-Z0-9_]+$/u.test(error.message) ? error.message : undefined
    return {
      name: error.name || 'Error',
      ...(code ? { code } : {}),
      message: error.message,
      ...(typeof raw.path === 'string' ? { path: raw.path } : {}),
    }
  }
  return { name: 'Error', message: String(error) }
}

export function archiveErrorCode(error: unknown): string | undefined {
  return describeArchiveError(error).code
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ArchiveOperationAbortedError({ cause: signal.reason })
}
