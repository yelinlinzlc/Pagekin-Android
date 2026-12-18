// High-level export service for the independent archive package.
//
// Calls the real upstream `exportPortableProject` (electron/services/project-archive-service.ts) in-process with the
// real upstream asset provider (`createPortableProjectAssetProvider`), matching what the desktop export worker
// (`portable-export-job.ts` + `portable-export-worker.ts`) does, minus the worker_threads hop and Electron dialog /
// grant plumbing. Progress phases, cancellation and session re-checks are passed straight through.

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'

import {
  exportPortableProject,
  ProjectArchiveServiceError,
  type ExportPortableProjectInput,
  type ExportPortableProjectReceipt,
  type PortableAssetProvider,
} from '../../../../electron/services/project-archive-service'
import { createPortableProjectAssetProvider } from '../../../../electron/services/portable-project-assets'
import { PortableProjectArchiveError } from '../../../../electron/services/portable-project-archive'
import {
  CANONICAL_PROJECT_DATABASE,
  CANONICAL_PROJECT_DIRECTORY,
  parseCanonicalProjectManifest,
} from '../../../../src/shared/project-format'
import type { PortableExportPhase, ProjectSessionContext } from '../../../../src/shared/ipc-channels'
import { ArchiveOperationAbortedError, ArchiveUsageError, archiveErrorCode, throwIfAborted } from './errors'
import { ensureArchiveHost, getArchiveHostState, notifyArchiveHost, pickArchiveSavePath } from './host'
import {
  clearKnowledgePortableCache,
  getPortableKnowledgeVectorSidecar,
  PORTABLE_KNOWLEDGE_VECTORS_PATH,
} from './knowledge-adapter'
import {
  ARCHIVE_EXTENSION,
  assertExclusiveTargets,
  resolveNowInput,
  sanitizeFileStem,
  suggestArchiveFileName,
} from './names'

export interface ExportProjectArchiveOptions {
  /** Canonical project root (contains `.ai-novel/project.json` + `.ai-novel/project.db`). */
  projectPath: string
  /** Explicit archive file path (must not exist). Mutually exclusive with `outDir`. */
  outFile?: string
  /** Directory to place the archive in; a non-existing `<project>-<timestamp>.ainovel` name is picked. */
  outDir?: string
  /** Optional session context override; leaseId/lease are synthesized when omitted. */
  projectSession?: Partial<ProjectSessionContext>
  snapshotGeneration?: string
  now?: Date | string | (() => Date)
  signal?: AbortSignal
  /** Defaults to the upstream `createPortableProjectAssetProvider()` (raw assets + knowledge snapshot + avatars). */
  assets?: PortableAssetProvider
  /** Defaults to `dirname(targetArchivePath)`. Must be a physical directory outside the source project. */
  attemptParentPath?: string
  /** Optional upstream ledger admission hook (for hosts with an open project DB; standalone default is a no-op). */
  admitSourceLedger?: (sourceProjectRoot: string) => void | Promise<void>
  onProgress?: (phase: PortableExportPhase, round: number) => void
  __testHooks?: ExportPortableProjectInput['__testHooks']
}

export interface ExportProjectArchiveResult {
  archivePath: string
  archiveByteSize: number
  receipt: ExportPortableProjectReceipt
  elapsedMs: number
}

export interface ExportProjectArchiveInteractiveOptions
  extends Omit<ExportProjectArchiveOptions, 'outFile' | 'outDir'> {
  /** Suggested archive stem (defaults to project_core.project_name / folder name). */
  suggestedName?: string
  /** Initial directory shown by the save hook. Defaults to `<dataDir>/documents`. */
  defaultDir?: string
  title?: string
}

export type ExportProjectArchiveInteractiveResult =
  | { canceled: true }
  | ({ canceled: false } & ExportProjectArchiveResult)

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** True when `candidate` equals `root` or lies inside it (mirrors upstream project-archive-service contained()). */
function isContainedOrSame(root: string, candidate: string): boolean {
  const relative = path.relative(normalizeForCompare(root), normalizeForCompare(candidate))
  return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Default asset provider: upstream raw assets + `portable-knowledge-source.json` (through the SQLite knowledge
 * adapter) + optional Android vector/metadata sidecar (`temp/portable-knowledge-vectors.json`) when the project's
 * `.ai-novel/knowledge.db` contains documents. Projects without a knowledge base keep the exact upstream output.
 */
function createArchivePortableAssetProvider(custom?: PortableAssetProvider): PortableAssetProvider {
  if (custom) return custom
  const upstream = createPortableProjectAssetProvider()
  return {
    async snapshot(input) {
      const base = await upstream.snapshot(input)
      const storageRoot = path.join(path.resolve(input.sourceProjectRoot), CANONICAL_PROJECT_DIRECTORY)
      const sidecar = getPortableKnowledgeVectorSidecar(storageRoot)
      if (!sidecar) return base
      return {
        ...base,
        files: [
          ...base.files,
          {
            id: 'canonical-knowledge-vectors',
            archivePath: PORTABLE_KNOWLEDGE_VECTORS_PATH,
            bytes: sidecar.bytes,
            byteSize: sidecar.byteSize,
            sha256: sidecar.sha256,
            disposition: 'knowledge-source' as const,
          },
        ],
      }
    },
  }
}

/** Reads `project_core.project_name` (readonly); falls back to the folder name. Never throws. */
export function readCanonicalProjectName(projectPath: string): string {
  const root = path.resolve(projectPath)
  try {
    const databasePath = path.join(root, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
    const database = new (Database as unknown as new (file: string, options?: Record<string, unknown>) => {
      prepare(sql: string): { get(...params: unknown[]): unknown }
      close(): void
    })(databasePath, { readonly: true, fileMustExist: true })
    try {
      const row = database.prepare("SELECT project_name FROM project_core WHERE id = 'main'").get() as
        { project_name?: unknown } | undefined
      const name = typeof row?.project_name === 'string' ? row.project_name.trim() : ''
      if (name) return name
    } finally {
      database.close()
    }
  } catch {
    // fall through to folder name
  }
  return path.basename(root) || 'project'
}

/** Resolves the archive target path for explicit `outFile` or auto-named `outDir` exports. Never overwrites. */
export function resolveExportArchiveTarget(options: {
  projectPath: string
  outFile?: string
  outDir?: string
  now?: Date | string | (() => Date)
  projectName?: string
}): string {
  assertExclusiveTargets(options.outFile, options.outDir, 'outFile and outDir')
  const sourceRoot = path.resolve(options.projectPath)
  if (options.outFile !== undefined) {
    if (typeof options.outFile !== 'string' || !options.outFile.trim()) {
      throw new ArchiveUsageError('ARCHIVE_EXPORT_TARGET_REQUIRED', 'outFile must be a non-empty path')
    }
    const resolved = path.resolve(options.outFile)
    // Refuse targets inside the source project before creating any parent directory (upstream code).
    if (isContainedOrSame(sourceRoot, resolved)) {
      throw new ProjectArchiveServiceError('PORTABLE_TARGET_INSIDE_SOURCE')
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    return resolved
  }
  if (options.outDir !== undefined) {
    if (typeof options.outDir !== 'string' || !options.outDir.trim()) {
      throw new ArchiveUsageError('ARCHIVE_EXPORT_TARGET_REQUIRED', 'outDir must be a non-empty directory')
    }
    const directory = path.resolve(options.outDir)
    if (isContainedOrSame(sourceRoot, directory)) {
      throw new ProjectArchiveServiceError('PORTABLE_TARGET_INSIDE_SOURCE')
    }
    fs.mkdirSync(directory, { recursive: true })
    const projectName = options.projectName ?? readCanonicalProjectName(options.projectPath)
    const now = resolveNowInput(options.now)
    const fileName = suggestArchiveFileName(projectName, now)
    const base = path.join(directory, fileName)
    if (!fs.existsSync(base)) return base
    const extension = path.extname(fileName)
    const stem = fileName.slice(0, fileName.length - extension.length)
    for (let suffix = 2; suffix <= 999; suffix += 1) {
      const candidate = path.join(directory, `${stem}-${suffix}${extension}`)
      if (!fs.existsSync(candidate)) return candidate
    }
    throw new PortableProjectArchiveError('PORTABLE_ARCHIVE_TARGET_EXISTS')
  }
  throw new ArchiveUsageError('ARCHIVE_EXPORT_TARGET_REQUIRED', 'one of outFile or outDir is required')
}

/**
 * Exports a canonical project as a portable `.ainovel` archive.
 *
 * - Same on-disk format as the desktop export (manifest.json + stored ZIP entries, SQLite sanitized snapshot,
 *   transfer authority, runtime freeze history, avatars/raw assets/knowledge snapshot).
 * - Never overwrites an existing file (`PORTABLE_ARCHIVE_TARGET_EXISTS`).
 * - On any failure no partial archive/temp staging is left behind (upstream cleanup semantics).
 * - `signal` aborts between phases; throws `ArchiveOperationAbortedError` (code `ARCHIVE_OPERATION_ABORTED`).
 */
export async function exportProjectArchive(options: ExportProjectArchiveOptions): Promise<ExportProjectArchiveResult> {
  if (!options || typeof options.projectPath !== 'string' || !options.projectPath.trim()) {
    throw new ArchiveUsageError('ARCHIVE_PROJECT_REQUIRED', 'projectPath is required')
  }
  ensureArchiveHost()
  const startedAt = performance.now()
  const projectRoot = path.resolve(options.projectPath)
  const now = resolveNowInput(options.now)
  const targetArchivePath = resolveExportArchiveTarget({
    projectPath: projectRoot,
    outFile: options.outFile,
    outDir: options.outDir,
    now: options.now,
  })
  throwIfAborted(options.signal)

  const storageRoot = path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY)
  const manifestPath = path.join(storageRoot, 'project.json')
  const initialManifestBytes = fs.readFileSync(manifestPath)
  const initialManifest = parseCanonicalProjectManifest(JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(initialManifestBytes),
  ))
  const initialManifestSha256 = sha256Hex(initialManifestBytes)
  const leaseId = typeof options.projectSession?.leaseId === 'string' && options.projectSession.leaseId
    ? options.projectSession.leaseId : randomUUID()
  const sessionProjectPath = options.projectSession?.projectPath
    ? path.resolve(options.projectSession.projectPath) : projectRoot
  const projectSession: ProjectSessionContext = Object.freeze({
    projectId: options.projectSession?.projectId ?? initialManifest.projectId,
    leaseId,
    projectPath: sessionProjectPath,
  })
  if (projectSession.projectId !== initialManifest.projectId
    || normalizeForCompare(sessionProjectPath) !== normalizeForCompare(projectRoot)) {
    throw new ProjectArchiveServiceError('PORTABLE_CONTEXT_INVALID')
  }

  const projectStillCurrent = (): boolean => {
    try {
      const bytes = fs.readFileSync(manifestPath)
      if (sha256Hex(bytes) !== initialManifestSha256) return false
      const manifest = parseCanonicalProjectManifest(JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      ))
      if (manifest.projectId !== initialManifest.projectId) return false
      const databaseInfo = fs.lstatSync(path.join(storageRoot, CANONICAL_PROJECT_DATABASE))
      return databaseInfo.isFile() && !databaseInfo.isSymbolicLink()
    } catch {
      return false
    }
  }

  const attemptParentPath = options.attemptParentPath !== undefined
    ? path.resolve(options.attemptParentPath)
    : path.dirname(targetArchivePath)

  try {
    const receipt = await exportPortableProject({
      sourceProjectRoot: projectRoot,
      projectSession,
      targetArchivePath,
      attemptParentPath,
      snapshotGeneration: options.snapshotGeneration,
      now: () => new Date(now.getTime()),
      assets: createArchivePortableAssetProvider(options.assets),
      assertCurrentContext: (context, sourceProjectRoot) => {
        if (options.signal?.aborted) return false
        if (context.projectId !== projectSession.projectId || context.leaseId !== leaseId) return false
        if (normalizeForCompare(context.projectPath) !== normalizeForCompare(projectRoot)) return false
        if (normalizeForCompare(sourceProjectRoot) !== normalizeForCompare(projectRoot)) return false
        return projectStillCurrent()
      },
      admitSourceLedger: options.admitSourceLedger
        ? async (sourceProjectRoot: string) => { await options.admitSourceLedger!(sourceProjectRoot) }
        : undefined,
      onProgress: (phase, round) => {
        if (options.signal?.aborted) throw new ArchiveOperationAbortedError({ cause: options.signal.reason })
        options.onProgress?.(phase, round)
      },
      beforePublish: () => {
        if (options.signal?.aborted) throw new ArchiveOperationAbortedError({ cause: options.signal.reason })
      },
      __testHooks: options.__testHooks,
    })
    const result: ExportProjectArchiveResult = {
      archivePath: targetArchivePath,
      archiveByteSize: receipt.targetByteSize,
      receipt,
      elapsedMs: roundMs(performance.now() - startedAt),
    }
    notifyArchiveHost({ id: 'project-archive-export', title: '项目导出完成', body: targetArchivePath })
    return result
  } catch (error) {
    if (options.signal?.aborted && !(error instanceof ArchiveOperationAbortedError)) {
      throw new ArchiveOperationAbortedError({ cause: error })
    }
    notifyArchiveHost({
      id: 'project-archive-export-failed',
      title: '项目导出失败',
      body: archiveErrorCode(error) ?? (error instanceof Error ? error.message : String(error)),
    })
    throw error
  } finally {
    clearKnowledgePortableCache()
  }
}

/**
 * Interactive export: asks the configured save hook (custom `ArchiveDialogHooks` or electron-shim `dialog`) for a
 * destination, then calls `exportProjectArchive`. Returns `{ canceled: true }` when the picker is cancelled.
 */
export async function exportProjectArchiveInteractive(
  options: ExportProjectArchiveInteractiveOptions,
): Promise<ExportProjectArchiveInteractiveResult> {
  if (!options || typeof options.projectPath !== 'string' || !options.projectPath.trim()) {
    throw new ArchiveUsageError('ARCHIVE_PROJECT_REQUIRED', 'projectPath is required')
  }
  ensureArchiveHost()
  const projectRoot = path.resolve(options.projectPath)
  const projectName = typeof options.suggestedName === 'string' && options.suggestedName.trim()
    ? options.suggestedName.trim()
    : readCanonicalProjectName(projectRoot)
  const fileName = `${sanitizeFileStem(projectName, 'project-backup')}.${ARCHIVE_EXTENSION}`
  const defaultDir = options.defaultDir !== undefined
    ? path.resolve(options.defaultDir)
    : path.join(getArchiveHostState().dataDir, 'documents')
  throwIfAborted(options.signal)
  const picked = await pickArchiveSavePath({
    title: options.title ?? '导出项目存档',
    defaultPath: path.join(defaultDir, fileName),
    extension: ARCHIVE_EXTENSION,
  })
  if (!picked) return { canceled: true }
  let targetPath = path.resolve(picked)
  if (path.extname(targetPath) === '') targetPath = `${targetPath}.${ARCHIVE_EXTENSION}`
  const { suggestedName: _suggestedName, defaultDir: _defaultDir, title: _title, ...exportOptions } = options
  const result = await exportProjectArchive({ ...exportOptions, outFile: targetPath })
  return { canceled: false, ...result }
}
