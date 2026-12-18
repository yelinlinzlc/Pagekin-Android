// High-level restore-as-new-copy service for the independent archive package.
//
// Calls the real upstream `restorePortableProject` (electron/services/project-restore-service.ts) in-process:
// extract + verify archive -> validate manifest/authority/freeze/database -> upgrade older schemas (7/8/.../12 -> 13)
// -> install a NEW copy under a fresh projectId at the chosen target (never overwrites an existing project).

import fs from 'node:fs'
import path from 'node:path'

import {
  restorePortableProject,
  type RestorePortableProjectInput,
  type RestorePortableProjectReceipt,
} from '../../../../electron/services/project-restore-service'
import type { ExpectedEmbeddingSpace } from '@pagekin/host-knowledge'
import { ArchiveUsageError, archiveErrorCode } from './errors'
import { ensureArchiveHost, notifyArchiveHost, pickArchiveDirectory, pickArchiveOpenPath } from './host'
import { readArchiveProjectName } from './inspect'
import {
  clearKnowledgePortableCache,
  readRestoredKnowledgeOutcome,
  runWithKnowledgeRestoreContext,
  type RestoredKnowledgeOutcome,
} from './knowledge-adapter'
import { ARCHIVE_EXTENSION, assertExclusiveTargets, findAvailableRestoreTarget, resolveNowInput } from './names'

export type RestoreProgressPhase = 'start' | 'extracted' | 'installing' | 'reserved' | 'committed' | 'done'

export interface RestoreProgressEvent {
  phase: RestoreProgressPhase
  archivePath: string
  targetRoot?: string
}

export interface RestoreProjectArchiveOptions {
  archivePath: string
  /** Exact destination project folder. Must not exist yet (an already-installed identical copy is returned). */
  targetRoot?: string
  /** Parent folder for the copy; an available `<suggestedName>[-N]` folder is chosen inside it. */
  targetParentDir?: string
  /** Folder name stem used with `targetParentDir` (defaults to archived project name / `restored-project`). */
  suggestedName?: string
  newProjectId?: string
  /**
   * Optional embedding-space gate for restored knowledge vectors: when set, the archive vector sidecar is reused
   * only if its model fingerprint + distance metric (+ dimension when given) match; otherwise documents/chunks are
   * imported text-only (vectorless/pending) and full-text search works until vectors are rebuilt.
   */
  expectedEmbeddingSpace?: ExpectedEmbeddingSpace
  signal?: AbortSignal
  now?: Date | string | (() => Date)
  /**
   * Coarse progress phases derived from the upstream restore test hooks:
   * start -> extracted (staged+verified) -> installing -> reserved (target folder/journal created) -> committed -> done.
   */
  onProgress?: (event: RestoreProgressEvent) => void
  __testHooks?: RestorePortableProjectInput['__testHooks']
}

export interface RestoreProjectArchiveResult {
  archivePath: string
  projectPath: string
  receipt: RestorePortableProjectReceipt
  elapsedMs: number
  /** Knowledge base summary of the restored copy (null when the archive carried no knowledge snapshot entry). */
  knowledge: RestoredKnowledgeOutcome | null
}

export interface RestoreProjectArchiveInteractiveOptions
  extends Omit<RestoreProjectArchiveOptions, 'archivePath' | 'targetRoot' | 'targetParentDir' | 'suggestedName'> {
  openTitle?: string
  directoryTitle?: string
}

export type RestoreProjectArchiveInteractiveResult =
  | { canceled: true }
  | ({ canceled: false } & RestoreProjectArchiveResult)

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Restores a portable archive into a brand-new project copy (new projectId; `.ai-novel/project.json` regenerated).
 * Never modifies or overwrites an existing project: an occupied target path throws
 * `ProjectRestoreServiceError('PORTABLE_RESTORE_TARGET_EXISTS')` (unless it is the exact same archive already fully
 * installed, which returns the original receipt idempotently — upstream install-journal semantics).
 */
export async function restoreProjectArchive(options: RestoreProjectArchiveOptions): Promise<RestoreProjectArchiveResult> {
  if (!options || typeof options.archivePath !== 'string' || !options.archivePath.trim()) {
    throw new ArchiveUsageError('ARCHIVE_PATH_REQUIRED', 'archivePath is required')
  }
  ensureArchiveHost()
  const startedAt = performance.now()
  const archivePath = path.resolve(options.archivePath)
  const now = resolveNowInput(options.now)
  assertExclusiveTargets(options.targetRoot, options.targetParentDir, 'targetRoot and targetParentDir')

  let targetProjectRoot: string
  if (options.targetRoot !== undefined) {
    if (typeof options.targetRoot !== 'string' || !options.targetRoot.trim()) {
      throw new ArchiveUsageError('ARCHIVE_RESTORE_TARGET_REQUIRED', 'targetRoot must be a non-empty path')
    }
    targetProjectRoot = path.resolve(options.targetRoot)
  } else if (options.targetParentDir !== undefined) {
    if (typeof options.targetParentDir !== 'string' || !options.targetParentDir.trim()) {
      throw new ArchiveUsageError('ARCHIVE_RESTORE_TARGET_REQUIRED', 'targetParentDir must be a non-empty path')
    }
    const parentDir = path.resolve(options.targetParentDir)
    fs.mkdirSync(parentDir, { recursive: true })
    const suggested = typeof options.suggestedName === 'string' && options.suggestedName.trim()
      ? options.suggestedName.trim()
      : (await readArchiveProjectName(archivePath)) ?? 'restored-project'
    targetProjectRoot = findAvailableRestoreTarget(parentDir, suggested)
  } else {
    throw new ArchiveUsageError('ARCHIVE_RESTORE_TARGET_REQUIRED', 'one of targetRoot or targetParentDir is required')
  }

  const emit = (phase: RestoreProgressPhase, targetRoot: string): void => {
    try {
      options.onProgress?.({ phase, archivePath, targetRoot })
    } catch {
      // progress callbacks must never break a restore in progress
    }
  }
  const userHooks = options.__testHooks
  const hooks: RestorePortableProjectInput['__testHooks'] = {
    afterStagingCaptured(stagingPath) {
      emit('extracted', targetProjectRoot)
      userHooks?.afterStagingCaptured?.(stagingPath)
    },
    beforeInstall(stagingProjectRoot, targetRoot) {
      emit('installing', targetRoot)
      userHooks?.beforeInstall?.(stagingProjectRoot, targetRoot)
    },
    afterTargetReserved(journalPath, targetRoot) {
      emit('reserved', targetRoot)
      userHooks?.afterTargetReserved?.(journalPath, targetRoot)
    },
    afterInstallCommitted(targetRoot) {
      emit('committed', targetRoot)
      userHooks?.afterInstallCommitted?.(targetRoot)
    },
  }

  emit('start', targetProjectRoot)
  let receipt: RestorePortableProjectReceipt
  try {
    const restoreContext = {
      ...(options.expectedEmbeddingSpace ? { expectedEmbeddingSpace: options.expectedEmbeddingSpace } : {}),
    }
    receipt = await runWithKnowledgeRestoreContext(restoreContext, () => restorePortableProject({
      archivePath,
      targetProjectRoot,
      signal: options.signal,
      now: () => new Date(now.getTime()),
      // Upstream expects a factory; our public API accepts a concrete UUID string.
      newProjectId: options.newProjectId === undefined ? undefined : () => options.newProjectId!,
      __testHooks: hooks,
    }))
  } catch (error) {
    notifyArchiveHost({
      id: 'project-archive-restore-failed',
      title: '项目恢复失败',
      body: archiveErrorCode(error) ?? (error instanceof Error ? error.message : String(error)),
    })
    throw error
  }
  emit('done', receipt.targetProjectRoot)
  notifyArchiveHost({ id: 'project-archive-restore', title: '项目恢复完成', body: receipt.targetProjectRoot })
  const knowledge = readRestoredKnowledgeOutcome(path.join(receipt.targetProjectRoot, '.ai-novel'))
  clearKnowledgePortableCache()
  return {
    archivePath,
    projectPath: receipt.targetProjectRoot,
    receipt,
    elapsedMs: roundMs(performance.now() - startedAt),
    knowledge,
  }
}

/**
 * Interactive restore: asks the configured open hook for an archive, reads its project name for the suggestion,
 * asks the configured directory hook for the parent folder, then restores into a new copy.
 */
export async function restoreProjectArchiveInteractive(
  options: RestoreProjectArchiveInteractiveOptions = {},
): Promise<RestoreProjectArchiveInteractiveResult> {
  ensureArchiveHost()
  const archivePath = await pickArchiveOpenPath({
    title: options.openTitle ?? '选择项目存档',
    extension: ARCHIVE_EXTENSION,
  })
  if (!archivePath) return { canceled: true }
  const suggestedName = (await readArchiveProjectName(archivePath)) ?? 'restored-project'
  const directory = await pickArchiveDirectory({ title: options.directoryTitle ?? '选择恢复副本所在文件夹' })
  if (!directory) return { canceled: true }
  const {
    openTitle: _openTitle,
    directoryTitle: _directoryTitle,
    ...restoreOptions
  } = options
  const result = await restoreProjectArchive({
    ...restoreOptions,
    archivePath,
    targetParentDir: directory,
    suggestedName,
  })
  return { canceled: false, ...result }
}
