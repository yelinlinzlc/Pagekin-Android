// Cross-platform in-process `invoke` for upstream `createSecureFileSystem()` (electron/security/windows-safe-file-system.ts).
//
// - On Android (`process.platform === 'android'`) the host passes `platform: 'linux'` so upstream uses its real
//   POSIX (`invokeLinux`) branch (fsync on directories verified on M-x86_64 Android 9, see P2-2b §5.3).
// - On desktop Node (local tests on Windows/macOS) the bundled native security helper exe is not shipped next to
//   `node.exe`; this adapter implements the same helper request protocol in-process with `node:fs`, so the real
//   upstream `fs-controller` (path boundary checks, session context, atomic write semantics) runs unchanged.
import fsp from 'node:fs/promises'
import path from 'node:path'
import { captureSecureRootIdentity } from '../../../../../electron/security/windows-safe-file-system'

export interface SecureFsHelperRequest {
  operation: 'read' | 'write' | 'rename' | 'mkdir' | 'exists' | 'list'
  rootPath: string
  relativePath: string
  rootIdentity: { volumeSerialNumber: string; fileIndex: string }
  contentBase64?: string
  maxBytes?: number
  targetRelativePath?: string
}

export interface SecureFsHelperResponse {
  ok: boolean
  code?: string
  contentBase64?: string
  exists?: boolean
  entries?: Array<{ name: string; isDirectory: boolean }>
}

function codeError(code: string): Error {
  return new Error(code)
}

function mapError(error: unknown, fallback: string): string {
  if (error instanceof Error && /^SECURE_FS_[A-Z0-9_]+$/.test(error.message)) return error.message
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined
  if (code === 'EEXIST') return 'SECURE_FS_ALREADY_EXISTS'
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'SECURE_FS_NOT_FOUND'
  return fallback
}

async function resolveRoot(request: SecureFsHelperRequest): Promise<string> {
  const identity = captureSecureRootIdentity(request.rootPath)
  if (
    identity.volumeSerialNumber !== request.rootIdentity.volumeSerialNumber
    || identity.fileIndex !== request.rootIdentity.fileIndex
  ) throw codeError('SECURE_FS_ROOT_CHANGED')
  return await fsp.realpath(request.rootPath)
}

async function resolveTarget(root: string, relativePath: string): Promise<string> {
  const segments = relativePath.split('\\').filter(Boolean)
  let current = root
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment)
    try {
      if ((await fsp.lstat(current)).isSymbolicLink()) throw codeError('SECURE_FS_INVALID_PATH')
    } catch (error) {
      if (mapError(error, '') !== 'SECURE_FS_NOT_FOUND') throw error
      return path.join(current, ...segments.slice(index + 1))
    }
  }
  return current
}

function usableName(name: string): boolean {
  if (/[\\/:]/.test(name) || name === '.' || name === '..' || name.endsWith('.') || name.endsWith(' ')) return false
  return !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)
}

export async function hostSecureFsInvoke(request: SecureFsHelperRequest): Promise<SecureFsHelperResponse> {
  const fallback = request.operation === 'mkdir' || request.operation === 'rename'
    ? 'SECURE_FS_WRITE_FAILED'
    : 'SECURE_FS_OPEN_FAILED'
  try {
    const root = await resolveRoot(request)
    const target = await resolveTarget(root, request.relativePath)
    switch (request.operation) {
      case 'read': {
        const limit = Math.min(request.maxBytes ?? 64 * 1024 * 1024, 64 * 1024 * 1024)
        const info = await fsp.lstat(target)
        if (!info.isFile() || info.isSymbolicLink()) throw codeError('SECURE_FS_OPEN_FAILED')
        if (info.size > limit) throw codeError('SECURE_FS_FILE_TOO_LARGE')
        const content = await fsp.readFile(target)
        if (content.length > limit) throw codeError('SECURE_FS_FILE_TOO_LARGE')
        return { ok: true, contentBase64: content.toString('base64') }
      }
      case 'list': {
        const entries: Array<{ name: string; isDirectory: boolean }> = []
        for await (const entry of await fsp.opendir(target)) {
          if (!usableName(entry.name)) continue
          entries.push({ name: entry.name, isDirectory: entry.isDirectory() })
        }
        return { ok: true, entries }
      }
      case 'exists': {
        try {
          await fsp.lstat(target)
          return { ok: true, exists: true }
        } catch (error) {
          if (mapError(error, '') === 'SECURE_FS_NOT_FOUND') return { ok: true, exists: false }
          throw error
        }
      }
      case 'mkdir': {
        await fsp.mkdir(target, { recursive: true })
        return { ok: true }
      }
      case 'rename': {
        const destination = await resolveTarget(root, request.targetRelativePath ?? '')
        await fsp.link(target, destination)
        await fsp.unlink(target)
        return { ok: true }
      }
      case 'write': {
        const buffer = Buffer.from(request.contentBase64 ?? '', 'base64')
        const handle = await fsp.open(target, 'w')
        try {
          await handle.writeFile(buffer)
          await handle.sync()
        } finally {
          await handle.close()
        }
        return { ok: true }
      }
      default:
        throw codeError('SECURE_FS_INVALID_OPERATION')
    }
  } catch (error) {
    return { ok: false, code: mapError(error, fallback) }
  }
}
