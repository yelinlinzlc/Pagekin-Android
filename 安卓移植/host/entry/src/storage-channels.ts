// P2-13 G-12: host production storage / app-info channels.
//
//   storage:get-usage       — real recursive usage under dataDir (+ <cacheDir>/updates), 5 mutually exclusive buckets
//   storage:clear-cache     — clears only regenerable cache roots; refuses with TASK_USING_TEMP_FILES while a
//                             SAF / archive / import / export / update task is using temp files
//   storage:get-data-version— current project schema (user_version) or supported desktop schema
//   app:get-info            — real versionName / versionCode / channel from native boot config + Node version
//
// These are production channels (not gated by host:* test channels). They are registered through the upstream
// `handle()` guard so they appear in the production channel catalog, and `host-runtime.invokeChannel()` intercepts
// them directly so their explicit failure codes (`TASK_USING_TEMP_FILES`, `STORAGE_USAGE_FAILED`, ...) are not
// rewritten to IPC_HANDLER_FAILED by the upstream unknown-code sanitizer.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

export const STORAGE_CATEGORIES = ['projectData', 'attachments', 'searchIndex', 'fontsRuntime', 'cacheTemp'] as const
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number]
export type StorageCategories = Record<StorageCategory, number>

export interface StorageFailure {
  success: false
  failure: { code: string; message?: string }
  dataDir?: string
  computedAt?: string
}

export interface StorageUsageResult {
  success: true
  totalBytes: number
  categories: StorageCategories
  computedAt: string
  dataDir: string
  appCacheDir: string | null
  projectPath: string | null
  scoped: boolean
  exists: boolean
  scannedFiles: number
  skippedSymlinks: number
  notes: Record<string, string>
}

export interface ClearedEntry {
  path: string
  bytes: number
  files: number
  entries: number
}

export interface SkippedEntry {
  path: string
  reason: string
}

export interface ClearCacheResult {
  success: boolean
  freedBytes: number
  cleared: ClearedEntry[]
  skipped: SkippedEntry[]
  computedAt: string
  dataDir: string
  appCacheDir: string | null
  activeOperations?: string[]
  failure?: { code: string; message?: string }
}

export interface DataVersionResult {
  success: true
  schemaVersion: number
  supportedSchema: number
  source: 'project' | 'supported'
  openProject: boolean
  projectSchemaVersion: number | null
  projectPath: string | null
}

export interface AppInfoResult {
  success: true
  versionName: string
  versionCode: number
  channel: string
  protocol: number
  schemaVersion: number
  node: string
  platform: string
}

const CACHE_TOP_SEGMENTS = new Set(['tmp', 'saf-inbox', 'saf-saves', 'cache'])
const RUNTIME_TOP_SEGMENTS = new Set(['fonts', 'fonts-mobile', 'runtime', 'nodejs', 'capawesome_nodejs'])
const ATTACHMENT_SEGMENTS = new Set(['avatars', 'attachments'])
const KNOWLEDGE_DB_RE = /^knowledge\.db(?:-(?:wal|shm))?$/i

const STORAGE_NOTES: Record<string, string> = {
  projectData: 'Project directories (SQLite project.db + -wal/-shm, manifests, prompts, chapters) and global app data (generations / recovery candidates, unsaved-edits, config, logs, SAF tree mirrors).',
  attachments: 'Character avatars (<project>/.ai-novel/avatars/**) and any attachments/** directories inside projects.',
  searchIndex: 'knowledge.db, knowledge.db-wal and knowledge.db-shm files (knowledge index / vectors / FTS).',
  fontsRuntime: 'Runtime resources under dataDir (capawesome_nodejs Node runtime, fonts/ runtime/ if present). Mobile UI fonts are bundled read-only in APK assets and are not counted.',
  cacheTemp: 'Regenerable caches only: tmp/, saf-inbox/, saf-saves/, cache/ (incl. cache/updates) and <app cacheDir>/updates/.',
}

export function emptyCategories(): StorageCategories {
  return { projectData: 0, attachments: 0, searchIndex: 0, fontsRuntime: 0, cacheTemp: 0 }
}

/** Classifies a posix-style path relative to the scan root into one of the 5 mutually exclusive buckets. */
export function classifyStoragePath(relativePosix: string): StorageCategory {
  const segments = relativePosix.split('/').filter((segment) => segment.length > 0)
  if (segments.length === 0) return 'projectData'
  const top = segments[0].toLowerCase()
  const base = segments[segments.length - 1]
  if (CACHE_TOP_SEGMENTS.has(top)) return 'cacheTemp'
  if (KNOWLEDGE_DB_RE.test(base)) return 'searchIndex'
  if (RUNTIME_TOP_SEGMENTS.has(top)) return 'fontsRuntime'
  if (segments.some((segment) => ATTACHMENT_SEGMENTS.has(segment.toLowerCase()))) return 'attachments'
  return 'projectData'
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

interface WalkTotals {
  bytes: number
  files: number
  symlinks: number
}

async function walkDir(dir: string, onFile: (relPosix: string, size: number) => void, relPrefix: string, totals: WalkTotals): Promise<void> {
  let entries: fs.Dirent[]
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT' || code === 'ENOTDIR') return
    throw error
  }
  // Deterministic order for reproducible diagnostics.
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) {
      totals.symlinks++
      continue
    }
    if (entry.isDirectory()) {
      await walkDir(abs, onFile, rel, totals)
      continue
    }
    if (!entry.isFile()) continue
    let size = 0
    try {
      const stat = await fsp.lstat(abs)
      if (stat.isSymbolicLink() || !stat.isFile()) continue
      size = stat.size
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') continue
      throw error
    }
    totals.files++
    totals.bytes += size
    onFile(rel, size)
  }
}

export interface UsageOptions {
  dataDir: string
  /** App cache dir (Android: /data/data/<pkg>/cache). Only <cacheDir>/updates is counted/cleared. */
  cacheDir?: string | null
  /** Optional project path scope (must live inside dataDir or equal one of allowedProjectPaths). */
  projectPath?: string | null
  /** Additional allowed exact project paths (e.g. the currently open project). */
  allowedProjectPaths?: string[]
}

export async function computeStorageUsage(options: UsageOptions): Promise<StorageUsageResult | StorageFailure> {
  const computedAt = new Date().toISOString()
  if (!options || typeof options.dataDir !== 'string' || !options.dataDir) {
    return { success: false, failure: { code: 'STORAGE_USAGE_FAILED', message: 'dataDir is required' }, computedAt }
  }
  const dataDir = path.resolve(options.dataDir)
  const cacheDir = typeof options.cacheDir === 'string' && options.cacheDir ? path.resolve(options.cacheDir) : null
  let dataDirReal = dataDir
  try { dataDirReal = await fsp.realpath(dataDir) } catch { /* missing dataDir is handled as zeros */ }

  let scopeDir: string | null = null
  let scopeExists = true
  if (options.projectPath !== undefined && options.projectPath !== null && String(options.projectPath).trim() !== '') {
    if (typeof options.projectPath !== 'string') {
      return { success: false, failure: { code: 'STORAGE_PATH_DENIED', message: 'projectPath must be a string' }, dataDir, computedAt }
    }
    const requested = path.resolve(options.projectPath)
    let real = requested
    try { real = await fsp.realpath(requested) } catch { /* missing scope is counted as 0 */ }
    const allowedRoots = [dataDir, dataDirReal]
    for (const extra of options.allowedProjectPaths ?? []) {
      if (typeof extra !== 'string' || !extra) continue
      allowedRoots.push(path.resolve(extra))
      try { allowedRoots.push(await fsp.realpath(extra)) } catch { /* ignore */ }
    }
    const allowed = allowedRoots.some((root) => isInside(root, requested) || isInside(root, real))
    if (!allowed) {
      return { success: false, failure: { code: 'STORAGE_PATH_DENIED', message: 'projectPath must stay inside the app data directory' }, dataDir, computedAt }
    }
    scopeDir = requested
    try {
      const stat = await fsp.stat(scopeDir)
      scopeExists = stat.isDirectory()
    } catch {
      scopeExists = false
    }
  }

  const categories = emptyCategories()
  const totals: WalkTotals = { bytes: 0, files: 0, symlinks: 0 }
  let totalBytes = 0
  let scannedFiles = 0
  try {
    if (scopeDir) {
      if (scopeExists) {
        await walkDir(scopeDir, (rel, size) => { categories[classifyStoragePath(rel)] += size }, '', totals)
      }
    } else {
      // Global scan: walk dataDir once; every regular file lands in exactly one bucket so sum(categories) === totalBytes.
      await walkDir(dataDir, (rel, size) => { categories[classifyStoragePath(rel)] += size }, '', totals)
      // External app cache: only <cacheDir>/updates is part of the update APK cache (matches SAF sourcePath whitelist).
      if (cacheDir) {
        const updatesDir = path.join(cacheDir, 'updates')
        let updatesStat: fs.Stats | null = null
        try { updatesStat = await fsp.lstat(updatesDir) } catch { updatesStat = null }
        if (updatesStat && updatesStat.isDirectory() && !updatesStat.isSymbolicLink()) {
          const cacheTotals: WalkTotals = { bytes: 0, files: 0, symlinks: 0 }
          await walkDir(updatesDir, (rel, size) => {
            categories.cacheTemp += size
            cacheTotals.files++
            cacheTotals.bytes += size
          }, 'app-cache/updates', cacheTotals)
          totals.files += cacheTotals.files
          totals.bytes += cacheTotals.bytes
          totals.symlinks += cacheTotals.symlinks
        }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { success: false, failure: { code: 'STORAGE_USAGE_FAILED', message: message.slice(0, 400) }, dataDir, computedAt }
  }
  totalBytes = STORAGE_CATEGORIES.reduce((sum, key) => sum + categories[key], 0)
  scannedFiles = totals.files
  return {
    success: true,
    totalBytes,
    categories,
    computedAt,
    dataDir,
    appCacheDir: cacheDir,
    projectPath: scopeDir,
    scoped: scopeDir !== null,
    exists: scopeExists,
    scannedFiles,
    skippedSymlinks: totals.symlinks,
    notes: { ...STORAGE_NOTES },
  }
}

async function measureTree(root: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0
  let files = 0
  const walk = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') return
      throw error
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(abs)
      } else if (entry.isFile()) {
        try {
          const stat = await fsp.lstat(abs)
          if (stat.isFile() && !stat.isSymbolicLink()) {
            bytes += stat.size
            files++
          }
        } catch { /* concurrently removed */ }
      }
    }
  }
  await walk(root)
  return { bytes, files }
}

export interface ClearCacheOptions {
  dataDir: string
  cacheDir?: string | null
  /** Active temp-file users (SAF picker in flight, archive export/import, update download, ...). */
  activeOperations?: string[]
}

export async function clearStorageCache(options: ClearCacheOptions): Promise<ClearCacheResult> {
  const computedAt = new Date().toISOString()
  const dataDir = path.resolve(options.dataDir)
  const cacheDir = typeof options.cacheDir === 'string' && options.cacheDir ? path.resolve(options.cacheDir) : null
  const activeOperations = (options.activeOperations ?? []).filter((op) => typeof op === 'string' && op.length > 0)
  if (activeOperations.length > 0) {
    return {
      success: false,
      freedBytes: 0,
      cleared: [],
      skipped: [],
      computedAt,
      dataDir,
      appCacheDir: cacheDir,
      activeOperations,
      failure: { code: 'TASK_USING_TEMP_FILES', message: 'SAF / archive / import / export / update task is using temporary files' },
    }
  }
  const roots: Array<{ label: string; abs: string }> = [
    { label: 'tmp', abs: path.join(dataDir, 'tmp') },
    { label: 'saf-inbox', abs: path.join(dataDir, 'saf-inbox') },
    { label: 'saf-saves', abs: path.join(dataDir, 'saf-saves') },
    { label: 'cache', abs: path.join(dataDir, 'cache') },
  ]
  if (cacheDir) roots.push({ label: 'app-cache/updates', abs: path.join(cacheDir, 'updates') })
  const cleared: ClearedEntry[] = []
  const skipped: SkippedEntry[] = []
  let freedBytes = 0
  for (const root of roots) {
    let stat: fs.Stats
    try {
      stat = await fsp.lstat(root.abs)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        skipped.push({ path: root.label, reason: 'MISSING' })
        continue
      }
      return {
        success: false,
        freedBytes,
        cleared,
        skipped: [...skipped, { path: root.label, reason: `STAT_FAILED:${code ?? 'UNKNOWN'}` }],
        computedAt,
        dataDir,
        appCacheDir: cacheDir,
        failure: { code: 'STORAGE_CLEAR_FAILED', message: `cannot stat ${root.label}: ${error instanceof Error ? error.message : String(error)}` },
      }
    }
    if (stat.isSymbolicLink()) { skipped.push({ path: root.label, reason: 'SYMLINK_SKIPPED' }); continue }
    if (!stat.isDirectory()) { skipped.push({ path: root.label, reason: 'NOT_A_DIRECTORY' }); continue }
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(root.abs, { withFileTypes: true })
    } catch (error) {
      skipped.push({ path: root.label, reason: `READ_FAILED:${(error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN'}` })
      continue
    }
    if (entries.length === 0) { skipped.push({ path: root.label, reason: 'EMPTY' }); continue }
    let rootBytes = 0
    let rootFiles = 0
    let rootEntries = 0
    let failedReason: string | null = null
    for (const entry of entries) {
      const abs = path.join(root.abs, entry.name)
      let subtree: { bytes: number; files: number }
      try {
        if (entry.isSymbolicLink()) subtree = { bytes: 0, files: 0 }
        else if (entry.isDirectory()) subtree = await measureTree(abs)
        else if (entry.isFile()) {
          const st = await fsp.lstat(abs)
          subtree = { bytes: st.isFile() ? st.size : 0, files: st.isFile() ? 1 : 0 }
        } else subtree = { bytes: 0, files: 0 }
      } catch {
        subtree = { bytes: 0, files: 0 }
      }
      try {
        await fsp.rm(abs, { recursive: true, force: true })
        rootBytes += subtree.bytes
        rootFiles += subtree.files
        rootEntries++
      } catch (error) {
        failedReason = `DELETE_FAILED:${(error as NodeJS.ErrnoException)?.code ?? 'UNKNOWN'}`
      }
    }
    if (rootEntries > 0) {
      cleared.push({ path: root.label, bytes: rootBytes, files: rootFiles, entries: rootEntries })
      freedBytes += rootBytes
    }
    if (failedReason) skipped.push({ path: root.label, reason: failedReason })
  }
  return { success: true, freedBytes, cleared, skipped, computedAt, dataDir, appCacheDir: cacheDir }
}

export function computeDataVersion(input: {
  supportedSchema: number
  openProject: boolean
  userVersion: number | null
  projectPath: string | null
}): DataVersionResult {
  const usable = input.openProject && typeof input.userVersion === 'number' && Number.isFinite(input.userVersion)
  return {
    success: true,
    schemaVersion: usable ? input.userVersion as number : input.supportedSchema,
    supportedSchema: input.supportedSchema,
    source: usable ? 'project' : 'supported',
    openProject: input.openProject,
    projectSchemaVersion: typeof input.userVersion === 'number' && Number.isFinite(input.userVersion) ? input.userVersion : null,
    projectPath: input.projectPath,
  }
}

export function computeAppInfo(input: {
  versionName?: string | null
  versionCode?: number | string | null
  channel?: string | null
  protocol: number
  schemaVersion: number
  node: string
  platform: string
  fallbackVersionName?: string
}): AppInfoResult {
  const versionName = typeof input.versionName === 'string' && input.versionName.trim()
    ? input.versionName.trim()
    : (typeof input.fallbackVersionName === 'string' && input.fallbackVersionName.trim() ? input.fallbackVersionName.trim() : '0.0.0')
  const parsedCode = typeof input.versionCode === 'number' ? input.versionCode : Number.parseInt(String(input.versionCode ?? ''), 10)
  const versionCode = Number.isFinite(parsedCode) && parsedCode >= 0 ? Math.trunc(parsedCode) : 0
  const channel = typeof input.channel === 'string' && input.channel.trim() ? input.channel.trim() : 'unknown'
  return {
    success: true,
    versionName,
    versionCode,
    channel,
    protocol: input.protocol,
    schemaVersion: input.schemaVersion,
    node: input.node,
    platform: input.platform,
  }
}
