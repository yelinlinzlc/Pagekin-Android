// Host environment glue for the independent archive package.
//
// The upstream archive/restore services are pure Node + better-sqlite3 + yauzl; the only Electron surface in their
// import graph is the electron-shim alias (e.g. `project-sqlite-host` imports `electron` namespace, never called on
// the archive/restore path). This module configures the shim host (`dataDir`, platform, version, locale) and
// exposes pluggable file picking / saving hooks for SAF or tests. When no custom dialog hooks are configured it
// falls back to the electron-shim `dialog` API (which itself calls `configureHost({ saveFile, pickFiles ... })`
// hooks configured by the embedding host), so both Android SAF adapters and plain host hooks work.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configureHost, dialog, getHostEnvironment } from 'electron'
import { ARCHIVE_EXTENSION } from './names'

export interface ArchiveSavePathRequest {
  title: string
  defaultPath: string
  extension: string
}

export interface ArchiveOpenPathRequest {
  title: string
  extension: string
}

export interface ArchiveDirectoryRequest {
  title: string
}

/** Pluggable file picking hooks (sync or async; return `null`/`undefined`/`''` when cancelled). */
export interface ArchiveDialogHooks {
  pickSavePath?(request: ArchiveSavePathRequest): string | null | undefined | Promise<string | null | undefined>
  pickOpenPath?(request: ArchiveOpenPathRequest): string | null | undefined | Promise<string | null | undefined>
  pickDirectory?(request: ArchiveDirectoryRequest): string | null | undefined | Promise<string | null | undefined>
}

export interface ArchiveHostOptions {
  /** App-private data root (Android: `context.filesDir`). Created when missing. */
  dataDir?: string
  platform?: string
  version?: string
  locale?: string
  isPackaged?: boolean
  /** Optional custom hooks; `null` clears previously set hooks. */
  dialogs?: ArchiveDialogHooks | null
  /** Optional completion/failure notification hook (e.g. Android local notification); `null` clears it. */
  notify?: ((notification: ArchiveHostNotification) => void) | null
}

export interface ArchiveHostNotification {
  id: string
  title: string
  body: string
  silent?: boolean
}

export interface ArchiveHostState {
  dataDir: string
  platform: string
  version: string
  locale: string
  hasCustomDialogs: boolean
  hasCustomNotify: boolean
}

const SHIM_DEFAULT_DATA_DIR = path.join(os.tmpdir(), 'pagekin-electron-shim')
const ARCHIVE_DEFAULT_DATA_DIR = path.join(os.tmpdir(), 'pagekin-archive-host')

let dialogs: ArchiveDialogHooks | null = null
let customNotify: ((notification: ArchiveHostNotification) => void) | null = null
let explicitDataDir: string | null = null
let initialized = false

/** Configures the shared electron-shim host (merge semantics) and optional archive dialog/notify hooks. */
export function configureArchiveHost(options: ArchiveHostOptions = {}): ArchiveHostState {
  initialized = true
  if (options.dialogs !== undefined) dialogs = options.dialogs
  if (options.notify !== undefined) customNotify = options.notify
  const patch: Parameters<typeof configureHost>[0] = {}
  if (options.dataDir !== undefined) {
    const resolved = path.resolve(options.dataDir)
    fs.mkdirSync(resolved, { recursive: true })
    explicitDataDir = resolved
    patch.dataDir = resolved
  }
  if (options.platform !== undefined) patch.platform = options.platform as never
  if (options.version !== undefined) patch.version = options.version
  if (options.locale !== undefined) patch.locale = options.locale
  if (options.isPackaged !== undefined) patch.isPackaged = options.isPackaged
  if (Object.keys(patch).length > 0) configureHost(patch)
  return getArchiveHostState()
}

/** Idempotent lazy default: never overwrites a dataDir explicitly configured by an embedding host. */
export function ensureArchiveHost(): ArchiveHostState {
  if (!initialized) {
    initialized = true
    const env = getHostEnvironment()
    if (explicitDataDir === null && env.dataDir === SHIM_DEFAULT_DATA_DIR) {
      fs.mkdirSync(ARCHIVE_DEFAULT_DATA_DIR, { recursive: true })
      configureHost({ dataDir: ARCHIVE_DEFAULT_DATA_DIR })
    }
  }
  return getArchiveHostState()
}

export function getArchiveHostState(): ArchiveHostState {
  const env = getHostEnvironment()
  return {
    dataDir: env.dataDir,
    platform: String(env.platform),
    version: env.version,
    locale: env.locale,
    hasCustomDialogs: dialogs !== null,
    hasCustomNotify: customNotify !== null,
  }
}

/**
 * Minimal notification sink: forwards to the custom hook configured via `configureArchiveHost({ notify })`,
 * otherwise to the electron-shim host `notify` hook (configured through `configureHost({ notify })`, e.g. Android
 * notification bridge). When no sink is configured this is a silent no-op.
 */
export function notifyArchiveHost(notification: ArchiveHostNotification): void {
  const payload = { ...notification, silent: notification.silent ?? false }
  try {
    if (customNotify) {
      customNotify(payload)
      return
    }
    const sink = getHostEnvironment().notify
    if (typeof sink === 'function') (sink as unknown as (value: unknown) => void)(payload)
  } catch {
    // notifications must never break archive operations
  }
}

export function setArchiveDialogHooks(hooks: ArchiveDialogHooks | null): void {
  dialogs = hooks
  initialized = true
}

export function getArchiveDialogHooks(): ArchiveDialogHooks | null {
  return dialogs
}

function normalizePickedPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export async function pickArchiveSavePath(request: ArchiveSavePathRequest): Promise<string | null> {
  if (dialogs?.pickSavePath) return normalizePickedPath(await dialogs.pickSavePath(request))
  try {
    const result = await dialog.showSaveDialog({
      title: request.title,
      defaultPath: request.defaultPath,
      filters: [{ name: 'AI Novel Archive', extensions: [request.extension || ARCHIVE_EXTENSION] }],
    })
    return result.canceled ? null : normalizePickedPath(result.filePath)
  } catch {
    return null
  }
}

export async function pickArchiveOpenPath(request: ArchiveOpenPathRequest): Promise<string | null> {
  if (dialogs?.pickOpenPath) return normalizePickedPath(await dialogs.pickOpenPath(request))
  try {
    const result = await dialog.showOpenDialog({
      title: request.title,
      filters: [{ name: 'AI Novel Archive', extensions: [request.extension || ARCHIVE_EXTENSION] }],
      properties: ['openFile'],
    })
    return result.canceled ? null : normalizePickedPath(result.filePaths[0])
  } catch {
    return null
  }
}

export async function pickArchiveDirectory(request: ArchiveDirectoryRequest): Promise<string | null> {
  if (dialogs?.pickDirectory) return normalizePickedPath(await dialogs.pickDirectory(request))
  try {
    const result = await dialog.showOpenDialog({
      title: request.title,
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : normalizePickedPath(result.filePaths[0])
  } catch {
    return null
  }
}
