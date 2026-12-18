// P2-12: host adapter for the 5 upstream project-archive channels (project-archive-controller.ts contract).
// The actual archive/restore work is done by the P2-8/P2-8b independent bundle `pagekin-archive.mjs`
// (exportProjectArchive / restoreProjectArchive / inspectArchive / verifyArchive, knowledge snapshot sidecar
// included), loaded at runtime from the bundle directory. Dialog/grants/recent/progress envelopes mirror
// electron/controllers/project-archive-controller.ts.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { dialog } from 'electron'
import { handle } from '../../../../../electron/ipc/handle'
import { externalFileGrants, type ExternalFileGrantService, type IssuedExternalFileGrant } from '../../../../../electron/services/external-file-grant-service'
import { projectAccess } from '../../../../../electron/services/project-access'
import { getCurrentProjectPath } from '../../../../../electron/database'
import { registerRecentProject } from '../../../../../electron/controllers/project-controller'
import { SchemaMigrationError } from '../../../../../electron/migrations/registry'
import { registeredErrorCode } from '../../../../../src/i18n/app-errors'
import { CANONICAL_PROJECT_DATABASE, CANONICAL_PROJECT_DIRECTORY } from '../../../../../src/shared/project-format'

export const ARCHIVE_EXTENSION = 'ainovel'
const ARCHIVE_GRANT_TTL_MS = 10 * 60 * 1_000
export const ARCHIVE_CHANNEL_NAMES = [
  'dialog:select-project-archive-export',
  'dialog:select-project-archive',
  'dialog:select-project-restore-target',
  'project:archive-export',
  'project:archive-restore',
] as const

const PORTABLE_ERROR_CODES = new Set<string>([
  'PORTABLE_ARCHIVE_INVALID', 'PORTABLE_ARCHIVE_LIMIT_EXCEEDED', 'PORTABLE_ARCHIVE_SOURCE_CHANGED',
  'PORTABLE_ARCHIVE_SOURCE_UNSAFE', 'PORTABLE_ARCHIVE_PUBLISH_UNSUPPORTED', 'PORTABLE_ARCHIVE_TARGET_EXISTS',
  'PORTABLE_ARCHIVE_TARGET_UNWRITABLE', 'PORTABLE_ASSET_MISSING', 'PORTABLE_ASSET_UNSAFE',
  'PORTABLE_CONTEXT_INVALID', 'PORTABLE_EXPORT_AVATAR_DAMAGED', 'PORTABLE_EXPORT_UNRESOLVED_AVATAR_DAMAGED',
  'PORTABLE_EXPORT_INTERRUPTED', 'PORTABLE_EXPORT_SOURCE_CHANGED', 'PORTABLE_EXPORT_SOURCE_UNREADABLE',
  'PORTABLE_GRANT_INVALID', 'PORTABLE_SCHEMA_UNSUPPORTED', 'PORTABLE_TARGET_INSIDE_SOURCE',
  'PORTABLE_UNSAFE_PROJECTION', 'PORTABLE_RESTORE_CANCELLED', 'PORTABLE_RESTORE_INVALID',
  'PORTABLE_RESTORE_TARGET_EXISTS', 'PORTABLE_RESTORE_UNSAFE_TARGET', 'PORTABLE_RESTORE_ARCHIVE_MISSING',
  'PORTABLE_RESTORE_ARCHIVE_UNREADABLE', 'PORTABLE_KNOWLEDGE_INVALID', 'PORTABLE_PATH_UNSAFE',
])
const CODE_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u
const UNWRITABLE_ERRNO = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC'])

export interface ArchiveModuleLike {
  exportProjectArchive(options: Record<string, unknown>): Promise<{ archivePath: string; archiveByteSize: number; receipt: unknown; elapsedMs: number }>
  restoreProjectArchive(options: Record<string, unknown>): Promise<{ archivePath: string; projectPath: string; receipt: { targetProjectRoot: string; targetProjectId: string }; knowledge?: unknown }>
  inspectArchive?(archivePath: string, options?: Record<string, unknown>): Promise<unknown>
  verifyArchive?(archivePath: string): Promise<unknown>
  ensureArchiveHost?(): unknown
  configureArchiveHost?(options: Record<string, unknown>): unknown
}

export interface ProjectArchiveAdapterOptions {
  loadArchiveModule(): Promise<ArchiveModuleLike | null>
  sendExportProgress(event: { exportId?: string; phase: string; round: number }): void
  /** If the chosen export target is a host SAF save staging path, publish it to the persisted SAF document URI. */
  publishSafSave?(stagingPath: string): Promise<boolean>
  cleanupSafSave?(stagingPath: string): void
  grants?: ExternalFileGrantService
}

interface ArchiveGrantEvent {
  sender: {
    id: number
    once: (event: 'destroyed', listener: () => void) => unknown
    isDestroyed?: () => boolean
  }
}

function within(root: string, file: unknown): boolean {
  if (typeof file !== 'string') return false
  const relative = path.relative(root, file)
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

function sourceFailure(operation: 'export' | 'restore', code: unknown): string {
  if (operation === 'export') return 'PORTABLE_EXPORT_SOURCE_UNREADABLE'
  return code === 'ENOENT' ? 'PORTABLE_RESTORE_ARCHIVE_MISSING' : 'PORTABLE_RESTORE_ARCHIVE_UNREADABLE'
}

const exportFailureCode = (code: string) => (code === 'MIGRATION_VERIFICATION_FAILED' ? 'PORTABLE_UNSAFE_PROJECTION' : code)

function failure(operation: 'export' | 'restore', error: unknown, source?: string) {
  const raw = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined
  const failedPath = typeof error === 'object' && error !== null && 'path' in error ? (error as { path?: unknown }).path : undefined
  let message = raw
  if (!CODE_SHAPE.test(raw)) {
    message = source && within(source, failedPath) ? sourceFailure(operation, code)
      : UNWRITABLE_ERRNO.has(code as string) ? 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE'
        : operation === 'export' ? 'PORTABLE_EXPORT_FAILED' : 'PORTABLE_RESTORE_FAILED'
  }
  if (operation === 'export') message = exportFailureCode(message)
  if (!registeredErrorCode(message)) message = 'PROJECT_OPERATION_FAILED'
  const candidate = message === raw ? code ?? raw : message
  const errorCode = PORTABLE_ERROR_CODES.has(candidate as string) ? candidate as string : undefined
  return {
    success: false as const,
    error: message,
    failure: { code: message },
    ...(errorCode ? { errorCode } : {}),
    ...(error instanceof SchemaMigrationError && error.damagedReviewCycle ? { damagedReviewCycle: error.damagedReviewCycle } : {}),
  }
}

export function safeSuggestedName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const safe = Array.from(value.trim(), (character) => (
    character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? '-' : character
  )).join('')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)
  return safe || fallback
}

export function availableRestoreTarget(parent: string, suggestedName: string): string {
  const base = path.join(parent, safeSuggestedName(suggestedName, 'restored-project'))
  if (!fs.existsSync(base)) return base
  for (let suffix = 2; suffix <= 999; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!fs.existsSync(candidate)) return candidate
  }
  throw new Error('PORTABLE_RESTORE_TARGET_EXISTS')
}

function issueSelectedGrant(
  grants: ExternalFileGrantService,
  event: ArchiveGrantEvent,
  issued: IssuedExternalFileGrant,
  selectedPath: string,
) {
  try { event.sender.once('destroyed', () => grants.revoke(issued.grantId)) } catch { /* ignore */ }
  return { grantId: issued.grantId, displayName: path.basename(selectedPath) }
}

function resolveGrantedPath(
  grants: ExternalFileGrantService,
  event: ArchiveGrantEvent,
  grantId: unknown,
  operation: 'read' | 'create',
): string {
  try {
    if (typeof grantId !== 'string' || grantId === '') throw new Error('grant missing')
    return grants.resolveExactPath({ grantId, webContentsId: event.sender.id, operation })
  } catch {
    throw Object.assign(new Error('PORTABLE_GRANT_INVALID'), { code: 'PORTABLE_GRANT_INVALID' })
  }
}

const require = createRequire(import.meta.url)

export function readRestoredProjectName(projectRoot: string): string {
  try {
    const dbPath = path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
    const Database = require('better-sqlite3') as new (file: string, options?: Record<string, unknown>) => {
      prepare(sql: string): { get(...params: unknown[]): unknown }
      close(): void
    }
    const database = new Database(dbPath, { readonly: true, fileMustExist: true })
    try {
      const row = database.prepare("SELECT project_name FROM project_core WHERE id = 'main'").get() as { project_name?: unknown } | undefined
      const name = typeof row?.project_name === 'string' ? row.project_name.trim() : ''
      if (name) return name
    } finally {
      database.close()
    }
  } catch { /* fall through */ }
  return path.basename(projectRoot) || 'restored-project'
}

export function registerProjectArchiveAdapter(options: ProjectArchiveAdapterOptions): void {
  const grants = options.grants ?? externalFileGrants
  let modulePromise: Promise<ArchiveModuleLike | null> | null = null
  const loadModule = (): Promise<ArchiveModuleLike | null> => {
    if (!modulePromise) modulePromise = options.loadArchiveModule().catch(() => null)
    return modulePromise
  }

  handle('dialog:select-project-archive-export', async (event: ArchiveGrantEvent, suggestedName: string) => {
    const result = await dialog.showSaveDialog({
      title: '导出项目存档',
      defaultPath: `${safeSuggestedName(suggestedName, 'project-backup')}.${ARCHIVE_EXTENSION}`,
      filters: [{ name: 'AI Novel Archive', extensions: [ARCHIVE_EXTENSION] }],
      properties: ['createDirectory'],
    } as never)
    if (result.canceled || !result.filePath) return null
    if (fs.existsSync(result.filePath)) throw new Error('PROJECT_ARCHIVE_TARGET_EXISTS')
    const issued = grants.issueNewChild({
      webContentsId: event.sender.id,
      filePath: result.filePath,
      operations: ['create'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, result.filePath)
  })

  handle('dialog:select-project-archive', async (event: ArchiveGrantEvent) => {
    const result = await dialog.showOpenDialog({
      title: '选择项目存档',
      filters: [{ name: 'AI Novel Archive', extensions: [ARCHIVE_EXTENSION] }],
      properties: ['openFile'],
    } as never)
    const archivePath = result.canceled ? undefined : result.filePaths[0]
    if (!archivePath) return null
    const issued = grants.issueFile({
      webContentsId: event.sender.id,
      filePath: archivePath,
      operations: ['read'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, archivePath)
  })

  handle('dialog:select-project-restore-target', async (event: ArchiveGrantEvent, suggestedName: string) => {
    const result = await dialog.showOpenDialog({
      title: '选择恢复副本所在文件夹',
      properties: ['openDirectory', 'createDirectory'],
    } as never)
    const parent = result.canceled ? undefined : result.filePaths[0]
    if (!parent) return null
    const targetPath = availableRestoreTarget(parent, suggestedName)
    const issued = grants.issueNewChild({
      webContentsId: event.sender.id,
      filePath: targetPath,
      operations: ['create'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, targetPath)
  })

  handle('project:archive-export', async (event: ArchiveGrantEvent, request: any) => {
    let sourceRoot: string | undefined
    let stagingPath: string | undefined
    try {
      const session = request && typeof request === 'object' ? request.projectSession : undefined
      const active = projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
      sourceRoot = active.rootPath
      const targetArchivePath = resolveGrantedPath(grants, event, request?.targetArchiveGrantId, 'create')
      const archiveModule = await loadModule()
      if (!archiveModule) throw new Error('PORTABLE_EXPORT_FAILED')
      const exportId = request?.exportId
      const result = await archiveModule.exportProjectArchive({
        projectPath: active.rootPath,
        outFile: targetArchivePath,
        projectSession: session,
        attemptParentPath: path.dirname(path.resolve(targetArchivePath)),
        onProgress: (phase: string, round: number) => {
          try { options.sendExportProgress({ ...(exportId !== undefined ? { exportId } : {}), phase, round }) } catch { /* ignore */ }
        },
        assertCurrentContext: (context: unknown) => {
          const checked = projectAccess.assertCurrentProjectContext(context as never, getCurrentProjectPath())
          return projectAccess.sameCanonicalProjectRoot(checked.rootPath, sourceRoot!)
        },
      })
      if (options.publishSafSave) {
        const published = await options.publishSafSave(targetArchivePath)
        if (published === false) {
          stagingPath = targetArchivePath
          throw new Error('PORTABLE_ARCHIVE_TARGET_UNWRITABLE')
        }
      } else {
        try { options.cleanupSafSave?.(targetArchivePath) } catch { /* ignore */ }
      }
      return { success: true as const, receipt: result.receipt }
    } catch (error) {
      if (stagingPath) { try { options.cleanupSafSave?.(stagingPath) } catch { /* ignore */ } }
      return failure('export', error, sourceRoot)
    }
  })

  handle('project:archive-restore', async (event: ArchiveGrantEvent, request: any) => {
    let archivePath: string | undefined
    try {
      archivePath = resolveGrantedPath(grants, event, request?.archiveGrantId, 'read')
      const targetProjectRoot = resolveGrantedPath(grants, event, request?.targetGrantId, 'create')
      const archiveModule = await loadModule()
      if (!archiveModule) throw new Error('PORTABLE_RESTORE_FAILED')
      const result = await archiveModule.restoreProjectArchive({
        archivePath,
        targetRoot: targetProjectRoot,
      })
      const receipt = result.receipt
      try {
        registerRecentProject({
          name: readRestoredProjectName(receipt.targetProjectRoot),
          path: receipt.targetProjectRoot,
          projectId: receipt.targetProjectId,
          updatedAt: new Date().toISOString(),
        })
        return { success: true as const, receipt, recentProjectUpdated: true }
      } catch {
        return {
          success: true as const,
          receipt,
          recentProjectUpdated: false,
          warning: 'PROJECT_RECENT_LIST_UPDATE_FAILED',
        }
      }
    } catch (error) {
      return failure('restore', error, archivePath)
    }
  })
}
