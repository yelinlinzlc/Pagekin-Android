// Pagekin Android host entry — vertical slice runtime (P2-2).
//
// Runs real upstream `electron/` controllers / repositories / migrations on Node by combining:
//   - `@pagekin/electron-shim` (aliased to `electron`)
//   - `@pagekin/host-sqlite` (aliased + `node_modules/better-sqlite3` shim)
//   - P1-2 bridge protocol (`ipc:invoke` / `ipc:result` / `ipc:event` / `ipc:handshake`)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  safeStorage,
  configureHost,
  resetHostForTests,
  setSender,
  invokeFromRenderer,
  emitFromRenderer,
  getShimWarnings,
  clearShimWarnings,
  dispatchNotificationEvent,
  type IpcMain,
  type ShimWarning,
  type WebContents,
} from 'electron'

// Upstream electron/ (real code, bundled by esbuild)
import { handle, guardIpcRegistration, rejectUnlistedIpc } from '../../../../electron/ipc/handle'
import { installIpcSlowCallLog } from '../../../../electron/services/ipc-slow-call-log'
import {
  getGlobalDataRoot,
  resolveDefaultUserData,
  resolveGlobalDataRoots,
} from '../../../../electron/services/app-data-locator'
import * as appDataLocator from '../../../../electron/services/app-data-locator'
import {
  runGlobalDataMigration,
  activateGlobalData,
  blockedStartupCode,
} from '../../../../electron/services/global-data-migration'
import { normalizeGlobalPrompts } from '../../../../electron/services/prompt-file-normalization'
import {
  ensureVelaHome,
  modelsFileHasLegacyPlaintext,
  tryReadJsonFile as tryReadConfigJsonFile,
  writeJsonFile as writeConfigJsonFile,
} from './adapters/config-utils-adapter'
import { registerStartupController } from '../../../../electron/controllers/startup-controller'
import { registerConfigController } from '../../../../electron/controllers/config-controller'
import { registerAppDataController } from '../../../../electron/controllers/app-data-controller'
import { registerWritingStatsController } from '../../../../electron/controllers/writing-stats-controller'
import { installWritingStatsLedger } from '../../../../electron/services/writing-stats-ledger'
import { registerStageNotificationController } from '../../../../electron/controllers/stage-notification-controller'
import {
  registerWindowController,
  installWindowCloseGuard,
} from '../../../../electron/controllers/window-controller'
import { registerOfficialHomepageController } from '../../../../electron/controllers/official-homepage-controller'
import { registerModelProviderResourceController } from '../../../../electron/controllers/model-provider-resource-controller'
import { registerLLMController } from '../../../../electron/controllers/llm-controller'
import { registerGenerationController } from '../../../../electron/controllers/generation-controller'
import { registerProjectController, registerRecentProject } from '../../../../electron/controllers/project-controller'
import { registerUnsavedEditsController } from '../../../../electron/controllers/unsaved-edits-controller'
import { registerFSController } from '../../../../electron/controllers/fs-controller'
import { registerDatabaseController } from '../../../../electron/controllers/db-controller'
// P2-7b: kb:* channel group — upstream kb-controller backed by the SQLite knowledge adapter
// (host/knowledge dist; `../knowledge-base` + `generation-knowledge-source` redirected in scripts/build.mjs).
import { registerKBController } from '../../../../electron/controllers/kb-controller'
// P1-10: upstream controllers the real React renderer calls while navigating a project
// (chapter lifecycle trash/impact/reopen + finalization + usage-stats + user-survey).
import { registerChapterLifecycleController } from '../../../../electron/controllers/chapter-lifecycle-controller'
import { registerFinalizationController } from '../../../../electron/controllers/finalization-controller'
import { registerUserSurveyController } from '../../../../electron/controllers/user-survey-controller'
// P2-11: upstream controllers for real SAF dialog/file-grant flows (export directory + fs:grant-*,
// novel split import, character avatar choose/commit/read/remove).
import { registerExternalFileGrantController } from '../../../../electron/controllers/external-file-grant-controller'
import { registerImportController } from '../../../../electron/controllers/import-controller'
import { registerCharacterAvatarController } from '../../../../electron/controllers/character-avatar-controller'
import { CharacterAssetService } from '../../../../electron/services/character-asset-service'
import { getProjectDataRoot } from '../../../../electron/services/project-data-locator'
import { wireNote } from '../../../../src/i18n/app-errors'
import { CloudProjectBindingStore } from '../../../../electron/services/cloud-project-binding-store'
import { createSecureFileSystem, windowsSafeFileSystem } from '../../../../electron/security/windows-safe-file-system'
import { hostSecureFsInvoke } from './adapters/secure-fs-invoke'
import {
  createOfficialHomepageWindowOpenHandler,
  preventRendererNavigation,
} from '../../../../electron/services/official-homepage-navigation'
import { projectAccess } from '../../../../electron/services/project-access'
import {
  createProjectDatabase,
  initProjectDatabase,
  closeProjectDatabase,
  getProjectDb,
  getCurrentProjectPath,
} from '../../../../electron/database'
import { ProjectCoreRepository } from '../../../../electron/repositories/project-core-repository'
import { CURRENT_DESKTOP_SCHEMA_VERSION } from '../../../../electron/migrations/desktop-registry'
import { DIR_PROMPTS } from '../../../../src/shared/project-paths'
import { CANONICAL_PROJECT_DATABASE, CANONICAL_PROJECT_DIRECTORY } from '../../../../src/shared/project-format'
import { STORAGE_ENVIRONMENT } from '../../../../src/shared/project-storage'
import { resolveWritingLanguage, type WritingLanguage } from '../../../../src/shared/writing-language'
import { fileHelperGuideUrl } from '../../../../src/shared/file-helper'
import { storedInterfaceLocale } from '../../../../src/i18n/core'
import type { StartupBlockedCode, StartupMigrationNotice, StartupVersionGate } from '../../../../src/shared/startup-contract'
import type { ConfigureHostOptions } from 'electron'

import { createDeterministicTestKeystore, type HostKeystoreHooks } from './keystore'
import {
  configureModelCredentialCrypto,
  resetModelCredentialCrypto,
  hasPlaintextModelCredential,
  MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE,
  MODEL_CREDENTIAL_DECRYPT_FAILED,
  MODEL_CREDENTIAL_ENCRYPT_FAILED,
  recordModelCredentialDiagnostic,
  type ModelCredentialDiagnostic,
} from './model-credential-crypto'
import {
  evaluateModelEndpoint,
  installModelEndpointFetchPolicy,
  MODEL_ENDPOINT_INSECURE,
} from './model-endpoint-policy'
import { detectStartupVersionGate } from './startup-version-gate'
import { registerTestChannels } from './test-channels'
import { ensureHttpProxyFromEnvSupport, type HttpProxyCompatResult } from './node-compat'
import { ensureWritableTempEnvironment } from './temp-env'
import {
  registerProjectArchiveAdapter,
  readRestoredProjectName,
  type ArchiveModuleLike,
} from './adapters/archive-controller'
import { AndroidUpdateAdapter, type NativeUpdateResponse } from './update-adapter'
import { GlobalConfigUpdatePreferencesStore } from '../../../../electron/services/update-preferences-store'
import { externalFileGrants } from '../../../../electron/services/external-file-grant-service'
import { clearStorageCache, computeAppInfo, computeDataVersion, computeStorageUsage } from './storage-channels'
import { buildStageNotificationParams, type StageNotificationParams } from './notify-route'
import {
  HOST_BRIDGE_PROTOCOL,
  HOST_BRIDGE_VERSION,
  type ChannelCatalogEntry,
  type ChannelKind,
  type CreateProjectInput,
  type DialogQueueKind,
  type HostDialogHook,
  type HostDiagnostics,
  type HostInboundMessage,
  type HostNotificationActionRecord,
  type HostNotifyBridgeState,
  type HostPaths,
  type HostRouter,
  type HostRuntime,
  type HostRuntimeInfo,
  type HostRuntimeOptions,
  type HostSafState,
  type HostTimings,
  type HostTransport,
  type HostTransportObject,
  type IpcResultEnvelope,
  type NotifyNativeAction,
  type NotifyNativeResponse,
  type ProjectCreateResult,
  type ProjectDiagnostics,
  type ProjectOpenResult,
  type SafNativeAction,
  type SafNativeResponse,
  type WireErrorShape,
} from './types'

let activeRuntime: HostRuntime | null = null
let bootCounter = 0

const HOST_BUNDLE_DIR = path.dirname(fileURLToPath(import.meta.url))
const CLOUD_BACKUP_CHANNEL_NAMES = [
  'cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup',
  'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential',
] as const

/** Imports a sibling standalone bundle (pagekin-archive.mjs / pagekin-webdav.mjs) deployed next to pagekin-host.mjs. */
async function importSiblingBundle(fileName: string): Promise<Record<string, unknown> | null> {
  const target = path.join(HOST_BUNDLE_DIR, fileName)
  if (!fs.existsSync(target)) return null
  const mod = await import(/* webpackIgnore: true */ /* @vite-ignore */ pathToFileURL(target).href) as Record<string, unknown>
  return mod && typeof mod === 'object' ? mod : null
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

function toWireError(error: unknown): WireErrorShape {
  // Mirrors P1-2 `app/www/nodejs/index.js` `toWireError` so `bridge-shim.js` sees the same shape.
  if (error && typeof error === 'object') {
    const e = error as { message?: unknown; code?: unknown; name?: unknown; data?: unknown }
    const out: WireErrorShape = {
      message: String(e.message ?? error).slice(0, 2000),
      code: (typeof e.code === 'string' && e.code) ? e.code : 'HANDLER_ERROR',
    }
    if (e.name && e.name !== 'Error') out.remoteName = String(e.name).slice(0, 80)
    if (e.data !== undefined) {
      try { out.data = JSON.parse(JSON.stringify(e.data)) } catch { /* ignore non-serializable data */ }
    }
    return out
  }
  return { message: String(error).slice(0, 2000), code: 'HANDLER_ERROR' }
}

function codeError(code: string, message: string): Error & { code: string } {
  const error = new Error(message) as Error & { code: string }
  error.code = code
  return error
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Upstream `windowsSafeFileSystem` is constructed with `process.platform`. On Android (`platform === 'android'`)
// upstream's linux-file branch (`usingLinuxFiles`) would not engage, so fs-controller gets a secure filesystem
// built with `platform: 'linux'` (real POSIX branch). On desktop dev/test hosts the bundled native helper exe is
// not shipped next to node.exe, so the same helper protocol runs in-process via `hostSecureFsInvoke`.
function selectHostFileSystem() {
  if (process.platform === 'android') {
    return createSecureFileSystem({ platform: 'linux', isPackaged: false })
  }
  return createSecureFileSystem({
    platform: process.platform === 'win32' ? 'win32' : 'linux',
    invoke: hostSecureFsInvoke as never,
    isPackaged: false,
  })
}

// Upstream modules that don't take an injected fileSystem (e.g. `normalizeProjectPrompts` called by
// project-controller on project:open, external-file-grant/import controllers, kb samples) default to the
// module-level `windowsSafeFileSystem` singleton, which is frozen with `platform: process.platform` — unusable
// on Android (`'android'` is neither win32/darwin nor the `'linux'` branch upstream checks) and on desktop Node
// (native helper exe not shipped next to node.exe). Delegate that singleton's methods to the selected host
// filesystem so those upstream code paths work unchanged. Upstream files are not modified.
function installHostFileSystem() {
  const fileSystem = selectHostFileSystem()
  const target = windowsSafeFileSystem as unknown as Record<string, unknown>
  const source = fileSystem as unknown as Record<string, (...args: unknown[]) => unknown>
  for (const method of ['readBytes', 'readText', 'writeTextAtomically', 'renameWithoutReplacing', 'mkdir', 'exists', 'listDirectory']) {
    const implementation = source[method]
    if (typeof implementation === 'function') {
      target[method] = (...args: unknown[]) => implementation.apply(fileSystem, args)
    }
  }
  return fileSystem
}

function emptyProjectState(): ProjectDiagnostics {
  return {
    open: false,
    projectId: null,
    projectPath: null,
    databasePath: null,
    schemaVersion: null,
    userVersion: null,
    tableCount: null,
    journalMode: null,
  }
}

/** Android 衍生版仓库：关于页官方主页/Star 按钮跳转目标（上游桌面版常量保持不动，保留上游署名）。 */
const ANDROID_REPO_URL = 'https://github.com/yelinlinzlc/Pagekin-Android'
const UPSTREAM_HOMEPAGE_URL = 'https://github.com/EthanYoQ/Pagekin'
function rewriteExternalUrl(raw: string): string {
  return raw === UPSTREAM_HOMEPAGE_URL ? ANDROID_REPO_URL : raw
}

export function createHostRuntime(options: HostRuntimeOptions): HostRuntime {
  if (!options || typeof options.dataDir !== 'string' || options.dataDir.length === 0) {
    throw new TypeError('createHostRuntime: dataDir must be a non-empty string')
  }
  const dataDir = path.resolve(options.dataDir)
  // ARM64-01: override LOCALAPPDATA/TMPDIR/TEMP/TMP with an app-private writable directory before any upstream
  // module (sqlite-project-migration / project-peek) uses them. Called again at start() in case env changed.
  ensureWritableTempEnvironment(dataDir)
  const transport: HostTransport | undefined = options.transport
  const rendererUrl = options.rendererUrl ?? 'https://localhost/'
  const projectsDir = path.resolve(options.projectsDir ?? path.join(dataDir, 'projects'))
  const legacySourceDir = path.resolve(options.legacySourceDir ?? path.join(dataDir, 'legacy-source'))
  const bootAt = Date.now()
  const bootId = ++bootCounter

  // Runtime state
  let started = false
  let closed = false
  let bootAtMs = bootAt
  let globalGeneration: string | null = null
  let blockedCode: StartupBlockedCode | null = null
  let migrationNotice: StartupMigrationNotice | undefined
  let canonicalTargetDir: string | null = null
  let activeWindow: BrowserWindow | null = null
  let slowLogDispose: (() => void) | null = null
  let slowCallLogInstalled = false
  let trackerInstalled = false
  let currentCatalogKind: ChannelKind = 'upstream-controller'
  let keystoreInfo: { source: string; real: boolean } = { source: 'uninitialized', real: false }
  let activeKeystore: HostKeystoreHooks | null = null
  let restoreFetchPolicy: (() => void) | null = null
  const modelCredentialState = {
    encryptedKeys: 0,
    legacyPlaintextKeys: 0,
    migrated: false,
    decryptFailures: 0,
    writeBlocked: 0,
    lastError: null as string | null,
  }
  const channelCatalog = new Map<string, ChannelKind>()
  let projectState: ProjectDiagnostics = emptyProjectState()
  let httpProxyCompat: HttpProxyCompatResult = 'native'

  const timings: HostTimings = {
    startMs: null,
    globalMigrationMs: null,
    controllerRegisterMs: null,
    windowSetupMs: null,
    lastProjectCreateMs: null,
    lastProjectMigrationMs: null,
    lastProjectInitMs: null,
    lastProjectOpenMs: null,
    closeMs: null,
  }

  const quitCalls: Array<{ kind: 'quit' | 'exit'; code: number }> = []
  const openExternalCalls: Array<{ url: string; at: number }> = []
  const notifications: HostDiagnostics['notifications'] = []
  const dialogCalls: Array<{ kind: string; at: number }> = []
  const outgoingEvents: Array<{ channel: string; payload: unknown; at: number }> = []
  const lastResults: IpcResultEnvelope[] = []
  const transportErrors: Array<{ kind: string; channel: string; message: string; at: number }> = []
  const hostErrors: Array<{ where: string; message: string; at: number }> = []
  const dialogQueues: Record<DialogQueueKind, unknown[]> = {
    pickFiles: [],
    pickDirectory: [],
    saveFile: [],
    messageBox: [],
  }

  // ---- transport ----
  function transportObject(): HostTransportObject | null {
    if (!transport || typeof transport === 'function') return null
    return transport
  }

  function deliverEvent(channel: string, payload: unknown): void {
    outgoingEvents.push({ channel, payload, at: Date.now() })
    if (outgoingEvents.length > 100) outgoingEvents.splice(0, outgoingEvents.length - 100)
    try {
      if (typeof transport === 'function') { transport(channel, payload); return }
      const t = transport
      if (!t) return
      if (typeof t.postMessage === 'function') { t.postMessage('ipc:event', { channel, payload }); return }
      if (typeof t.post === 'function') { t.post('ipc:event', { channel, payload }); return }
      if (typeof t.sendToRenderer === 'function') { t.sendToRenderer(channel, payload); return }
    } catch (error) {
      transportErrors.push({ kind: 'event', channel, message: errorText(error), at: Date.now() })
    }
  }

  function deliverResult(envelope: IpcResultEnvelope): void {
    lastResults.push(envelope)
    if (lastResults.length > 100) lastResults.shift()
    try {
      const t = transportObject()
      if (!t) return
      if (typeof t.postMessage === 'function') { t.postMessage('ipc:result', envelope); return }
      if (typeof t.post === 'function') { t.post('ipc:result', envelope); return }
      if (typeof t.sendResult === 'function') { t.sendResult(envelope); return }
    } catch (error) {
      transportErrors.push({ kind: 'result', channel: 'ipc:result', message: errorText(error), at: Date.now() })
    }
  }

  // ---- dialog presets / caller hooks / P2-11 SAF hooks ----
  // Resolution order: FIFO preset queue → caller hook (`options.dialogs.*`) → SAF hook (`options.saf.enabled`)
  // → safe fallback (canceled / cancelId). The shim awaits whatever the host hook returns, so hooks may be async.
  const dialogHooks = options.dialogs ?? {}
  const safEnabled = Boolean(options.saf && options.saf.enabled === true)
  const safPickerTimeoutMs = typeof options.saf?.pickerTimeoutMs === 'number' && options.saf.pickerTimeoutMs > 0 ? options.saf.pickerTimeoutMs : 180_000
  const safOpTimeoutMs = typeof options.saf?.opTimeoutMs === 'number' && options.saf.opTimeoutMs > 0 ? options.saf.opTimeoutMs : 30_000
  const safCopyBounds = {
    maxCopyFiles: typeof options.saf?.copyMaxFiles === 'number' ? options.saf.copyMaxFiles : 300,
    maxCopyBytes: typeof options.saf?.copyMaxBytes === 'number' ? options.saf.copyMaxBytes : 64 * 1024 * 1024,
    maxCopyDepth: typeof options.saf?.copyMaxDepth === 'number' ? options.saf.copyMaxDepth : 4,
  }
  const safPending = new Map<string, { resolve: (response: SafNativeResponse) => void; timer: ReturnType<typeof setTimeout>; action: string; at: number }>()
  const safState: HostSafState = {
    enabled: safEnabled,
    requests: 0,
    responses: 0,
    ok: 0,
    canceled: 0,
    errors: 0,
    timeouts: 0,
    lateResponses: 0,
    pending: 0,
    lastAction: null,
    lastAt: null,
    lastError: null,
    lastPick: null,
    grants: [],
    saves: [],
  }
  let safSeq = 0
  const safGrants = new Map<string, { treeUri: string; rootPath: string; displayName: string; kind: string }>()
  const safSaves = new Map<string, { uri: string; name: string; at: number }>()
  let pendingDirectoryPick: { treeUri: string; rootPath: string; displayName: string; persisted: boolean; at: number } | null = null

  function safRecordError(where: string, message: string): void {
    safState.lastError = `${where}: ${message}`.slice(0, 400)
    hostErrors.push({ where: `saf.${where}`, message: message.slice(0, 400), at: Date.now() })
    if (hostErrors.length > 100) hostErrors.shift()
  }

  function requestSaf(action: SafNativeAction, params: Record<string, unknown> = {}, opts: { timeoutMs?: number } = {}): Promise<SafNativeResponse> {
    if (!safEnabled) {
      return Promise.resolve({ ok: false, error: { code: 'SAF_DISABLED', message: 'SAF bridge is not enabled on this runtime' } })
    }
    if (closed) {
      return Promise.resolve({ ok: false, error: { code: 'SAF_RUNTIME_CLOSED', message: 'host runtime closed' } })
    }
    const interactive = action === 'pickFiles' || action === 'pickDirectory' || action === 'saveFile'
    const fallbackTimeout = interactive ? safPickerTimeoutMs : safOpTimeoutMs
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : fallbackTimeout
    const requestId = `saf-${bootId}-${++safSeq}`
    const startedAt = Date.now()
    safState.requests++
    safState.lastAction = action
    safState.lastAt = startedAt
    safState.pending = safPending.size + 1
    return new Promise<SafNativeResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!safPending.has(requestId)) return
        safPending.delete(requestId)
        safState.pending = safPending.size
        safState.timeouts++
        safRecordError(action, `SAF_BRIDGE_TIMEOUT after ${timeoutMs}ms (no response from WebView/native)`)
        resolve({ requestId, ok: false, error: { code: 'SAF_BRIDGE_TIMEOUT', message: `SAF request timed out after ${timeoutMs}ms: ${action}` } })
      }, timeoutMs)
      try { (timer as unknown as { unref?: () => void }).unref?.() } catch { /* keep timer */ }
      safPending.set(requestId, { resolve, timer, action, at: startedAt })
      try {
        deliverEvent('host:saf-request', { requestId, action, params })
      } catch (error) {
        safPending.delete(requestId)
        clearTimeout(timer)
        safState.pending = safPending.size
        safState.errors++
        safRecordError(action, `deliver failed: ${errorText(error)}`)
        resolve({ requestId, ok: false, error: { code: 'SAF_BRIDGE_DELIVER_FAILED', message: errorText(error) } })
      }
    })
  }

  function handleSafResponse(payload: unknown): { ok: boolean; matched: boolean } {
    if (!payload || typeof payload !== 'object') return { ok: false, matched: false }
    const raw = payload as Record<string, unknown>
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : ''
    const pending = requestId ? safPending.get(requestId) : undefined
    if (!pending) {
      safState.lateResponses++
      return { ok: false, matched: false }
    }
    safPending.delete(requestId)
    clearTimeout(pending.timer)
    safState.pending = safPending.size
    safState.responses++
    const ok = raw.ok !== false
    const result = raw.result
    const errorRaw = raw.error && typeof raw.error === 'object' ? raw.error as Record<string, unknown> : undefined
    const error = !ok
      ? { code: typeof errorRaw?.code === 'string' && errorRaw.code ? errorRaw.code : 'SAF_NATIVE_ERROR', message: typeof errorRaw?.message === 'string' ? errorRaw.message : String(raw.message ?? 'native plugin error') }
      : undefined
    if (ok) {
      safState.ok++
      if (result && typeof result === 'object' && (result as { canceled?: unknown }).canceled === true) safState.canceled++
    } else {
      safState.errors++
      safRecordError(pending.action, `${error?.code ?? 'SAF_NATIVE_ERROR'}: ${error?.message ?? ''}`)
    }
    safState.lastAction = `${pending.action}:${ok ? (result && typeof result === 'object' && (result as { canceled?: unknown }).canceled === true ? 'canceled' : 'ok') : 'error'}`
    safState.lastAt = Date.now()
    pending.resolve(error ? { requestId, ok: false, error } : { requestId, ok: true, result })
    return { ok: true, matched: true }
  }

  // ---- P2-12: SAF save staging publish / cleanup (archive export → persisted SAF document URI) ----
  function cleanupSafSave(stagingPath: string): void {
    const resolved = path.resolve(stagingPath)
    const save = safSaves.get(resolved)
    if (!save) return
    safSaves.delete(resolved)
    try { fs.rmSync(resolved, { force: true }) } catch { /* best effort */ }
    try {
      const dir = path.dirname(resolved)
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir)
    } catch { /* best effort */ }
  }

  /** If `stagingPath` belongs to a SAF saveFile grant, write its bytes into the persisted document URI. */
  async function publishSafSave(stagingPath: string): Promise<boolean> {
    const resolved = path.resolve(stagingPath)
    const save = safSaves.get(resolved)
    if (!save) return true
    if (!safEnabled) {
      cleanupSafSave(resolved)
      return true
    }
    const response = await requestSaf('writeUriFile', { uri: save.uri, sourcePath: resolved }, { timeoutMs: safOpTimeoutMs })
    if (!response.ok) {
      safRecordError('writeUriFile', `${response.error?.code ?? 'SAF_WRITE_URI_FAILED'}: ${response.error?.message ?? save.name}`)
      cleanupSafSave(resolved)
      return false
    }
    cleanupSafSave(resolved)
    return true
  }

  // P2-12: after a restore into a SAF-picked directory staging mirror (files/saf-trees/...), mirror the restored
  // project files back into the real persisted tree URI (best effort; bounded, never fails the restore result).
  async function mirrorRestoredTreeToSaf(grantId: unknown, receipt: unknown): Promise<{ mirrored: boolean; files: number; errors: number }> {
    if (!safEnabled) return { mirrored: false, files: 0, errors: 0 }
    if (typeof grantId !== 'string' || !grantId) return { mirrored: false, files: 0, errors: 0 }
    const grant = safGrants.get(grantId)
    if (!grant || !grant.treeUri) return { mirrored: false, files: 0, errors: 0 }
    const rec = receipt && typeof receipt === 'object' ? receipt as { targetProjectRoot?: unknown } : null
    const root = rec && typeof rec.targetProjectRoot === 'string' ? path.resolve(rec.targetProjectRoot) : ''
    if (!root || !fs.existsSync(root)) return { mirrored: false, files: 0, errors: 0 }
    const rootResolved = path.resolve(grant.rootPath)
    if (root !== rootResolved && !root.startsWith(rootResolved + path.sep)) return { mirrored: false, files: 0, errors: 0 }
    const baseName = path.basename(root)
    const files: string[] = []
    const walk = (dir: string, depth: number): void => {
      if (files.length >= 500 || depth > 8) return
      let entries: fs.Dirent[]
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (files.length >= 500) return
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(abs, depth + 1)
        else if (entry.isFile()) files.push(abs)
      }
    }
    walk(root, 0)
    let mirrored = 0
    let errors = 0
    for (const abs of files) {
      const rel = path.relative(root, abs).split(path.sep).filter((part) => part && part !== '.' && part !== '..').join('/')
      if (!rel || rel.length > 120 * 12) { errors++; continue }
      const relativePath = `${baseName}/${rel}`
      const response = await requestSaf('writeTreeFile', { treeUri: grant.treeUri, relativePath, sourcePath: abs }, { timeoutMs: safOpTimeoutMs })
      if (!response.ok) {
        errors++
        safRecordError('writeTreeFile', `${response.error?.code ?? 'SAF_TREE_WRITE_FAILED'}: ${response.error?.message ?? relativePath}`)
      } else {
        mirrored++
      }
    }
    return { mirrored: mirrored > 0 || files.length === 0, files: mirrored, errors }
  }

  // ---- P2-12: update bridge (host ↔ WebView bridge-shim ↔ PagekinPlatform P1-7 native updater) ----
  const updateEnabled = options.update?.enabled === true
  const updatePending = new Map<string, { resolve: (response: NativeUpdateResponse) => void; timer: ReturnType<typeof setTimeout>; action: string; at: number }>()
  const updateBridgeState = {
    requests: 0, responses: 0, ok: 0, errors: 0, timeouts: 0, lateResponses: 0,
    lastAction: null as string | null, lastError: null as string | null, hello: 0,
  }
  let updateSeq = 0

  function requestNativeUpdate(
    action: 'get-state' | 'check' | 'download' | 'install' | 'open-release',
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<NativeUpdateResponse> {
    if (!updateEnabled) {
      return Promise.resolve({ ok: false, error: { code: 'UPDATE_BRIDGE_DISABLED', message: 'native update bridge is not enabled' } })
    }
    if (closed) {
      return Promise.resolve({ ok: false, error: { code: 'UPDATE_BRIDGE_CLOSED', message: 'host runtime closed' } })
    }
    const requestId = `upd-${bootId}-${++updateSeq}`
    const startedAt = Date.now()
    updateBridgeState.requests++
    updateBridgeState.lastAction = action
    return new Promise<NativeUpdateResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!updatePending.has(requestId)) return
        updatePending.delete(requestId)
        updateBridgeState.timeouts++
        updateBridgeState.lastError = `${action}: UPDATE_BRIDGE_TIMEOUT after ${timeoutMs}ms`
        resolve({ ok: false, error: { code: 'UPDATE_BRIDGE_TIMEOUT', message: `native update request timed out after ${timeoutMs}ms: ${action}` } })
      }, timeoutMs)
      try { (timer as unknown as { unref?: () => void }).unref?.() } catch { /* keep timer */ }
      updatePending.set(requestId, { resolve, timer, action, at: startedAt })
      try {
        deliverEvent('host:update-request', { requestId, action, params })
      } catch (error) {
        updatePending.delete(requestId)
        clearTimeout(timer)
        updateBridgeState.errors++
        updateBridgeState.lastError = `${action}: ${errorText(error)}`
        resolve({ ok: false, error: { code: 'UPDATE_BRIDGE_DELIVER_FAILED', message: errorText(error) } })
      }
    })
  }

  function handleUpdateResponse(payload: unknown): { ok: boolean; matched: boolean } {
    if (!payload || typeof payload !== 'object') return { ok: false, matched: false }
    const raw = payload as Record<string, unknown>
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : ''
    const pending = requestId ? updatePending.get(requestId) : undefined
    if (!pending) {
      updateBridgeState.lateResponses++
      return { ok: false, matched: false }
    }
    updatePending.delete(requestId)
    clearTimeout(pending.timer)
    updateBridgeState.responses++
    const ok = raw.ok !== false
    if (ok) {
      updateBridgeState.ok++
      pending.resolve({ ok: true, result: raw.result })
    } else {
      updateBridgeState.errors++
      const errRaw = raw.error && typeof raw.error === 'object' ? raw.error as Record<string, unknown> : undefined
      const error = {
        code: typeof errRaw?.code === 'string' && errRaw.code ? errRaw.code : 'UPDATE_NATIVE_ERROR',
        message: typeof errRaw?.message === 'string' ? errRaw.message : String(raw.message ?? 'native update error'),
      }
      updateBridgeState.lastError = `${pending.action}: ${error.code}`
      pending.resolve({ ok: false, error })
    }
    return { ok: true, matched: true }
  }

  // ---- P2-13 F-02: native notification bridge (host ↔ WebView bridge-shim ↔ PagekinPlatform) ----
  // Mirrors requestSaf/requestNativeUpdate: deliverEvent('host:notify-request') → bridge-shim → PagekinPlatform
  // .showStageNotification/.cancelStageNotification/.getNotificationStatus → raw `notify:response` → handleMessage.
  const notifyEnabled = options.notify?.enabled === true
  const notifyPending = new Map<string, { resolve: (response: NotifyNativeResponse) => void; timer: ReturnType<typeof setTimeout>; action: string; at: number }>()
  const notifyBridgeState: HostNotifyBridgeState = {
    enabled: notifyEnabled,
    requests: 0,
    responses: 0,
    ok: 0,
    errors: 0,
    timeouts: 0,
    lateResponses: 0,
    delivered: 0,
    denied: 0,
    fallback: 0,
    lastAction: null,
    lastError: null,
    lastDeniedReason: null,
    lastResult: null,
  }
  const notifyActions: HostNotificationActionRecord[] = []
  let notifySeq = 0
  // Raw `window:notify-stage` argument captured synchronously around invokeFromRenderer so the notify hook can read
  // D3 structured extensions (route/runId/chapterNumber/actions/severity) without modifying upstream controllers.
  let pendingStageNotice: Record<string, unknown> | null = null

  function summarizeNotifyResult(action: string, response: NotifyNativeResponse): void {
    if (response.ok) {
      notifyBridgeState.ok++
      const result = response.result && typeof response.result === 'object' ? response.result as Record<string, unknown> : {}
      if (action === 'show') {
        if (result.shown === true || result.delivered === true) {
          notifyBridgeState.delivered++
        } else {
          notifyBridgeState.denied++
          notifyBridgeState.fallback++
          const reason = typeof result.reason === 'string' && result.reason ? result.reason : 'NOTIFICATION_NOT_SHOWN'
          notifyBridgeState.lastDeniedReason = reason
          notifyBridgeState.lastError = `${action}: ${reason}`
        }
      }
      notifyBridgeState.lastResult = { action, ok: true, result }
    } else {
      notifyBridgeState.errors++
      notifyBridgeState.fallback++
      const code = response.error?.code ?? 'NOTIFY_NATIVE_ERROR'
      notifyBridgeState.lastError = `${action}: ${code}${response.error?.message ? ` (${response.error.message})` : ''}`.slice(0, 400)
      notifyBridgeState.lastResult = { action, ok: false, error: response.error ?? { code } }
    }
  }

  function requestNativeNotify(
    action: NotifyNativeAction,
    params: Record<string, unknown> = {},
    opts: { timeoutMs?: number } = {},
  ): Promise<NotifyNativeResponse> {
    if (!notifyEnabled) {
      return Promise.resolve({ ok: false, error: { code: 'NOTIFY_BRIDGE_DISABLED', message: 'native notification bridge is not enabled on this runtime' } })
    }
    if (closed) {
      return Promise.resolve({ ok: false, error: { code: 'NOTIFY_BRIDGE_CLOSED', message: 'host runtime closed' } })
    }
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 8000
    const requestId = `ntf-${bootId}-${++notifySeq}`
    const startedAt = Date.now()
    notifyBridgeState.requests++
    notifyBridgeState.lastAction = action
    return new Promise<NotifyNativeResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!notifyPending.has(requestId)) return
        notifyPending.delete(requestId)
        notifyBridgeState.timeouts++
        notifyBridgeState.fallback++
        notifyBridgeState.lastError = `${action}: NOTIFY_BRIDGE_TIMEOUT after ${timeoutMs}ms`
        notifyBridgeState.lastResult = { action, ok: false, error: { code: 'NOTIFY_BRIDGE_TIMEOUT' } }
        resolve({ requestId, ok: false, error: { code: 'NOTIFY_BRIDGE_TIMEOUT', message: `native notification request timed out after ${timeoutMs}ms: ${action}` } })
      }, timeoutMs)
      try { (timer as unknown as { unref?: () => void }).unref?.() } catch { /* keep timer */ }
      notifyPending.set(requestId, { resolve, timer, action, at: startedAt })
      try {
        deliverEvent('host:notify-request', { requestId, action, params })
      } catch (error) {
        notifyPending.delete(requestId)
        clearTimeout(timer)
        notifyBridgeState.errors++
        notifyBridgeState.fallback++
        notifyBridgeState.lastError = `${action}: ${errorText(error)}`
        resolve({ requestId, ok: false, error: { code: 'NOTIFY_BRIDGE_DELIVER_FAILED', message: errorText(error) } })
      }
    })
  }

  function handleNotifyResponse(payload: unknown): { ok: boolean; matched: boolean } {
    if (!payload || typeof payload !== 'object') return { ok: false, matched: false }
    const raw = payload as Record<string, unknown>
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : ''
    const pending = requestId ? notifyPending.get(requestId) : undefined
    if (!pending) {
      notifyBridgeState.lateResponses++
      return { ok: false, matched: false }
    }
    notifyPending.delete(requestId)
    clearTimeout(pending.timer)
    notifyBridgeState.responses++
    const ok = raw.ok !== false
    let response: NotifyNativeResponse
    if (ok) {
      response = { requestId, ok: true, result: raw.result }
    } else {
      const errRaw = raw.error && typeof raw.error === 'object' ? raw.error as Record<string, unknown> : undefined
      response = {
        requestId,
        ok: false,
        error: {
          code: typeof errRaw?.code === 'string' && errRaw.code ? errRaw.code : 'NOTIFY_NATIVE_ERROR',
          message: typeof errRaw?.message === 'string' ? errRaw.message : String(raw.message ?? 'native notification error'),
        },
      }
    }
    summarizeNotifyResult(pending.action, response)
    notifyBridgeState.lastAction = `${pending.action}:${ok ? 'ok' : 'error'}`
    pending.resolve(response)
    return { ok: true, matched: true }
  }

  function handleNotifyAction(payload: unknown): { ok: boolean; recorded: boolean } {
    if (!payload || typeof payload !== 'object') return { ok: false, recorded: false }
    const raw = payload as Record<string, unknown>
    const record: HostNotificationActionRecord = {
      action: typeof raw.action === 'string' ? raw.action : 'click',
      notificationKey: typeof raw.notificationKey === 'string' ? raw.notificationKey : null,
      notificationId: typeof raw.notificationId === 'number' ? raw.notificationId : null,
      runId: typeof raw.runId === 'string' ? raw.runId : null,
      chapterNumber: typeof raw.chapterNumber === 'number' ? raw.chapterNumber : null,
      route: raw.route ?? null,
      channelId: typeof raw.channelId === 'string' ? raw.channelId : null,
      title: typeof raw.title === 'string' ? raw.title : null,
      at: typeof raw.at === 'number' ? raw.at : null,
      deliveryId: typeof raw.deliveryId === 'string' ? raw.deliveryId : null,
      source: typeof raw.source === 'string' ? raw.source : null,
      receivedAt: Date.now(),
    }
    notifyActions.push(record)
    if (notifyActions.length > 50) notifyActions.shift()
    return { ok: true, recorded: true }
  }

  // ---- 外部链接桥（host shell.openExternal ↔ WebView bridge-shim ↔ PagekinPlatform.openExternalUrl） ----
  // 仅 device entry 开启 externalLinks.enabled；本地测试/默认路径保持 shell.openExternal → 记录并返回 true。
  type NativeOpenExternalResponse = { ok: boolean; error?: { code: string; message?: string } }
  const externalLinksEnabled = options.externalLinks?.enabled === true
  const openExternalPending = new Map<string, { resolve: (response: NativeOpenExternalResponse) => void; timer: ReturnType<typeof setTimeout>; url: string; at: number }>()
  const openExternalBridgeState = {
    enabled: externalLinksEnabled,
    requests: 0,
    ok: 0,
    errors: 0,
    timeouts: 0,
    lateResponses: 0,
    lastUrl: null as string | null,
    lastError: null as string | null,
  }
  let openExternalSeq = 0

  function requestNativeOpenExternal(url: string, timeoutMs = 6000): Promise<NativeOpenExternalResponse> {
    if (!externalLinksEnabled) {
      return Promise.resolve({ ok: false, error: { code: 'OPEN_EXTERNAL_BRIDGE_DISABLED', message: 'native external link bridge is not enabled' } })
    }
    if (closed) {
      return Promise.resolve({ ok: false, error: { code: 'OPEN_EXTERNAL_BRIDGE_CLOSED', message: 'host runtime closed' } })
    }
    const requestId = `ext-${bootId}-${++openExternalSeq}`
    openExternalBridgeState.requests++
    openExternalBridgeState.lastUrl = url
    return new Promise<NativeOpenExternalResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!openExternalPending.has(requestId)) return
        openExternalPending.delete(requestId)
        openExternalBridgeState.timeouts++
        openExternalBridgeState.errors++
        openExternalBridgeState.lastError = `openExternal: OPEN_EXTERNAL_BRIDGE_TIMEOUT after ${timeoutMs}ms`
        resolve({ ok: false, error: { code: 'OPEN_EXTERNAL_BRIDGE_TIMEOUT', message: `native external link request timed out after ${timeoutMs}ms` } })
      }, timeoutMs)
      try { (timer as unknown as { unref?: () => void }).unref?.() } catch { /* keep timer */ }
      openExternalPending.set(requestId, { resolve, timer, url, at: Date.now() })
      try {
        deliverEvent('host:open-external-request', { requestId, url })
      } catch (error) {
        openExternalPending.delete(requestId)
        clearTimeout(timer)
        openExternalBridgeState.errors++
        openExternalBridgeState.lastError = `openExternal: ${errorText(error)}`
        resolve({ ok: false, error: { code: 'OPEN_EXTERNAL_BRIDGE_DELIVER_FAILED', message: errorText(error) } })
      }
    })
  }

  function handleOpenExternalResponse(payload: unknown): { ok: boolean; matched: boolean } {
    if (!payload || typeof payload !== 'object') return { ok: false, matched: false }
    const raw = payload as Record<string, unknown>
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : ''
    const pending = requestId ? openExternalPending.get(requestId) : undefined
    if (!pending) {
      openExternalBridgeState.lateResponses++
      return { ok: false, matched: false }
    }
    openExternalPending.delete(requestId)
    clearTimeout(pending.timer)
    if (raw.ok !== false) {
      openExternalBridgeState.ok++
      pending.resolve({ ok: true })
    } else {
      const errRaw = raw.error && typeof raw.error === 'object' ? raw.error as Record<string, unknown> : undefined
      const code = typeof errRaw?.code === 'string' && errRaw.code ? errRaw.code : 'OPEN_EXTERNAL_URL_FAILED'
      const message = typeof errRaw?.message === 'string' ? errRaw.message : String(raw.message ?? 'native external link error')
      openExternalBridgeState.errors++
      openExternalBridgeState.lastError = `openExternal: ${code}${message ? ` (${message})` : ''}`.slice(0, 400)
      pending.resolve({ ok: false, error: { code, message } })
    }
    return { ok: true, matched: true }
  }

  function dispatchStageNotification(payload: Record<string, unknown>, notice: Record<string, unknown> | null): {
    params: StageNotificationParams
    memory: HostDiagnostics['notifications'][number]
  } {
    const raw: Record<string, unknown> = notice && typeof notice === 'object'
      ? { ...notice }
      : { title: payload.title, body: payload.body }
    if (raw.title === undefined) raw.title = payload.title
    if (raw.body === undefined) raw.body = payload.body
    if (raw.silent === undefined && payload.silent === true) raw.silent = true
    const params = buildStageNotificationParams(raw, typeof payload.id === 'number' ? payload.id : Date.now())
    const memory: HostDiagnostics['notifications'][number] = {
      id: Number(payload.id) || 0,
      title: String(payload.title ?? ''),
      body: String(payload.body ?? ''),
      silent: Boolean(payload.silent),
      at: Date.now(),
      channel: params.channel,
      kind: params.kind,
      route: params.route ?? null,
      routeInferred: params.routeInferred,
      runId: params.runId ?? null,
      chapterNumber: params.chapterNumber ?? null,
      actions: params.actions.map((action) => ({ ...action })),
      delivered: null,
      native: null,
    }
    notifications.push(memory)
    if (notifications.length > 100) notifications.shift()
    if (!notifyEnabled) {
      memory.delivered = null
      memory.native = { skipped: true, reason: 'NOTIFY_BRIDGE_DISABLED' }
      return { params, memory }
    }
    const showParams: Record<string, unknown> = {
      id: params.id,
      channel: params.channel,
      title: params.title,
      text: params.text,
      ongoing: params.ongoing,
      runId: params.runId ?? null,
      chapterNumber: params.chapterNumber ?? null,
      route: params.route ?? null,
      actions: params.actions,
      routeInferred: params.routeInferred,
      kind: params.kind,
      source: 'stage-notice',
      hostNotificationId: memory.id,
    }
    void requestNativeNotify('show', showParams, { timeoutMs: 8000 }).then((response) => {
      if (response.ok) {
        const result = response.result && typeof response.result === 'object' ? response.result as Record<string, unknown> : {}
        memory.delivered = result.shown === true || result.delivered === true
        memory.native = {
          shown: memory.delivered,
          notificationId: typeof result.notificationId === 'number' ? result.notificationId : null,
          notificationKey: typeof result.notificationKey === 'string' ? result.notificationKey : params.id,
          channelId: typeof result.channelId === 'string' ? result.channelId : params.channel,
          reason: typeof result.reason === 'string' ? result.reason : null,
          fallback: typeof result.fallback === 'string' ? result.fallback : null,
        }
      } else {
        memory.delivered = false
        memory.native = { shown: false, error: response.error ?? null, fallback: 'memory_only' }
      }
    })
    return { params, memory }
  }

  // ---- P2-13 G-12: storage / app-info production helpers ----
  const appCacheDir = typeof options.cacheDir === 'string' && options.cacheDir ? path.resolve(options.cacheDir) : null
  const TEMP_USING_CHANNEL_RE = /^(dialog:select-|fs:grant-|project:archive-|cloud-backup:(backup|restore-copy)$|update:(download|check)$|character-avatar:(choose|commit)$|skills:pick-local$|import:)/

  function resolveAppInfo() {
    const envVersionName = process.env.PAGEKIN_APP_VERSION_NAME || null
    const envVersionCode = process.env.PAGEKIN_APP_VERSION_CODE || null
    const envChannel = process.env.PAGEKIN_APP_CHANNEL || null
    return computeAppInfo({
      versionName: options.appInfo?.versionName ?? envVersionName,
      versionCode: options.appInfo?.versionCode ?? envVersionCode,
      channel: options.appInfo?.channel ?? envChannel,
      protocol: HOST_BRIDGE_PROTOCOL,
      schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
      node: process.version,
      platform: process.platform,
      fallbackVersionName: options.version ?? '1.5.6',
    })
  }

  function safHookError(defaultCode: string, response: SafNativeResponse, action: string): never {
    const code = response.error?.code || defaultCode
    const message = response.error?.message || `SAF ${action} failed`
    safRecordError(action, `${code}: ${message}`)
    // Throw inside upstream handle(): non-registered errors are sanitized to IPC_HANDLER_FAILED on the wire,
    // while diagnostics/hostErrors keep the precise SAF code for e2e/logcat. This is an explicit error path
    // (not a fake cancel) for timeouts, reload races and native plugin failures.
    const error = new Error('IPC_HANDLER_FAILED') as Error & { safCode?: string; safMessage?: string }
    error.safCode = code
    error.safMessage = message
    throw error
  }

  function safFilterMimeTypes(filters: unknown): string[] {
    if (!Array.isArray(filters)) return ['*/*']
    const exts = new Set<string>()
    for (const filter of filters) {
      if (!filter || typeof filter !== 'object') continue
      const list = (filter as { extensions?: unknown }).extensions
      if (!Array.isArray(list)) continue
      for (const item of list) {
        const ext = String(item ?? '').trim().toLowerCase().replace(/^\./, '')
        if (ext) exts.add(ext)
      }
    }
    if (exts.size === 0 || exts.has('*')) return ['*/*']
    if ([...exts].every((ext) => ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp')) return ['image/*']
    return ['*/*']
  }

  function safMimeForName(name: string): string {
    const ext = path.extname(name).toLowerCase().replace(/^\./, '')
    const table: Record<string, string> = {
      md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', text: 'text/plain',
      epub: 'application/epub+zip', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
      json: 'application/json', ainovel: 'application/octet-stream',
    }
    return table[ext] || 'application/octet-stream'
  }

  function safSafeName(value: unknown, fallback: string): string {
    const raw = typeof value === 'string' ? value : ''
    const base = raw.split(/[\\/]/).pop() || ''
    const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '-').replace(/^\.+/, '').trim().slice(0, 120)
    return cleaned || fallback
  }

  async function safDialogHook(kind: DialogQueueKind, dialogOptions: unknown): Promise<unknown> {
    const opts = dialogOptions && typeof dialogOptions === 'object' ? dialogOptions as Record<string, unknown> : {}
    const title = typeof opts.title === 'string' ? opts.title.slice(0, 160) : ''
    if (kind === 'pickFiles') {
      const properties = Array.isArray(opts.properties) ? opts.properties.map(String) : []
      const multiple = properties.includes('multiSelections')
      const response = await requestSaf('pickFiles', {
        mimeTypes: safFilterMimeTypes(opts.filters),
        multiple,
        title,
      }, { timeoutMs: safPickerTimeoutMs })
      if (!response.ok) safHookError('SAF_PICK_FILES_FAILED', response, 'pickFiles')
      const result = response.result && typeof response.result === 'object' ? response.result as { canceled?: unknown; files?: unknown } : {}
      if (result.canceled === true) {
        safState.lastPick = { kind: 'pickFiles', canceled: true, at: Date.now() }
        return { canceled: true, filePaths: [] }
      }
      const files = Array.isArray(result.files)
        ? (result.files as Array<Record<string, unknown>>).filter((file) => file && typeof file.path === 'string' && file.path)
        : []
      if (files.length === 0) {
        safState.lastPick = { kind: 'pickFiles', canceled: true, empty: true, at: Date.now() }
        return { canceled: true, filePaths: [] }
      }
      const chosen = multiple ? files : files.slice(0, 1)
      safState.lastPick = {
        kind: 'pickFiles', canceled: false, multiple, count: chosen.length,
        files: chosen.map((file) => ({ path: file.path, name: file.name ?? null, size: file.size ?? null, mime: file.mime ?? null, uri: file.uri ?? null })),
        at: Date.now(),
      }
      return { canceled: false, filePaths: chosen.map((file) => String(file.path)) }
    }
    if (kind === 'pickDirectory') {
      const response = await requestSaf('pickDirectory', {
        title, copyContents: true, ...safCopyBounds,
      }, { timeoutMs: safPickerTimeoutMs })
      if (!response.ok) safHookError('SAF_PICK_DIRECTORY_FAILED', response, 'pickDirectory')
      const result = response.result && typeof response.result === 'object' ? response.result as Record<string, unknown> : {}
      if (result.canceled === true) {
        pendingDirectoryPick = null
        safState.lastPick = { kind: 'pickDirectory', canceled: true, at: Date.now() }
        return { canceled: true, filePaths: [] }
      }
      const directoryPath = typeof result.directoryPath === 'string' ? result.directoryPath : (typeof result.path === 'string' ? result.path : '')
      const treeUri = typeof result.treeUri === 'string' ? result.treeUri : ''
      if (!directoryPath || !treeUri) {
        safHookError('SAF_INVALID_RESULT', { ok: false, error: { code: 'SAF_INVALID_RESULT', message: 'pickDirectory returned without directoryPath/treeUri' } }, 'pickDirectory')
      }
      pendingDirectoryPick = {
        treeUri,
        rootPath: directoryPath,
        displayName: typeof result.displayName === 'string' && result.displayName ? result.displayName : path.basename(directoryPath),
        persisted: result.persisted !== false,
        at: Date.now(),
      }
      safState.lastPick = {
        kind: 'pickDirectory', canceled: false, directoryPath, treeUri, displayName: pendingDirectoryPick.displayName,
        persisted: pendingDirectoryPick.persisted, copiedFiles: result.copiedFiles ?? null, copiedBytes: result.copiedBytes ?? null,
        truncated: result.truncated === true, at: Date.now(),
      }
      return { canceled: false, filePaths: [directoryPath] }
    }
    if (kind === 'saveFile') {
      const defaultPath = typeof opts.defaultPath === 'string' ? opts.defaultPath : ''
      const suggestedName = safSafeName(path.basename(defaultPath), 'pagekin-export.bin')
      const mimeType = safMimeForName(suggestedName)
      const response = await requestSaf('saveFile', { suggestedName, mimeType, defer: true }, { timeoutMs: safPickerTimeoutMs })
      if (!response.ok) safHookError('SAF_SAVE_FILE_FAILED', response, 'saveFile')
      const result = response.result && typeof response.result === 'object' ? response.result as Record<string, unknown> : {}
      if (result.canceled === true) {
        safState.lastPick = { kind: 'saveFile', canceled: true, at: Date.now() }
        return { canceled: true, filePath: '' }
      }
      const uri = typeof result.uri === 'string' ? result.uri : ''
      if (!uri) safHookError('SAF_INVALID_RESULT', { ok: false, error: { code: 'SAF_INVALID_RESULT', message: 'saveFile returned without uri' } }, 'saveFile')
      const name = safSafeName(result.name, suggestedName)
      const stagingDir = path.join(dataDir, 'saf-saves', `s${Date.now().toString(36)}-${++safSeq}`)
      const stagingPath = path.join(stagingDir, name)
      fs.mkdirSync(stagingDir, { recursive: true })
      safSaves.set(stagingPath, { uri, name, at: Date.now() })
      safState.saves.push({ stagingPath, uri, name, at: Date.now() })
      if (safState.saves.length > 50) safState.saves.shift()
      safState.lastPick = { kind: 'saveFile', canceled: false, stagingPath, uri, name, deferred: true, at: Date.now() }
      return { canceled: false, filePath: stagingPath }
    }
    // showMessageBox has no SAF equivalent: keep the deterministic fallback path.
    return undefined
  }

  function nextDialogResult(kind: DialogQueueKind, fallback: () => unknown, hook: HostDialogHook | undefined, dialogOptions?: unknown): unknown {
    dialogCalls.push({ kind, at: Date.now() })
    if (dialogCalls.length > 100) dialogCalls.shift()
    const queue = dialogQueues[kind]
    if (queue.length > 0) {
      const preset = queue.shift()
      return typeof preset === 'function' ? (preset as (opts?: unknown) => unknown)(dialogOptions) : preset
    }
    const callerHook = dialogHooks[kind === 'messageBox' ? 'showMessageBox' : kind]
    if (typeof callerHook === 'function') return callerHook(dialogOptions, kind)
    if (safEnabled && (kind === 'pickFiles' || kind === 'pickDirectory' || kind === 'saveFile')) {
      return safDialogHook(kind, dialogOptions)
    }
    if (typeof hook === 'function') return hook(dialogOptions, kind)
    return fallback()
  }

  function safGrantFailure(): { success: false; commitState: 'not_committed'; failure: { code: 'EXTERNAL_FILE_GRANT_FAILED'; note: ReturnType<typeof wireNote> } } {
    return {
      success: false,
      commitState: 'not_committed',
      failure: { code: 'EXTERNAL_FILE_GRANT_FAILED', note: wireNote('error.externalGrantFailed') },
    }
  }

  async function safAfterInvoke(channel: string, args: unknown[], value: unknown): Promise<unknown> {
    if (!safEnabled) return value
    if (channel === 'dialog:select-export-directory' || channel === 'dialog:select-folder' || channel === 'dialog:select-legacy-project' || channel === 'dialog:select-project-restore-target') {
      const pick = pendingDirectoryPick
      pendingDirectoryPick = null
      if (value && typeof value === 'object' && pick) {
        const grantId = (value as { grantId?: unknown }).grantId
        const displayName = (value as { displayName?: unknown }).displayName
        if (typeof grantId === 'string' && grantId && pick.rootPath && pick.treeUri) {
          if (displayName !== pick.displayName) {
            // Upstream derives displayName from path.basename(directoryPath); the staging dir basename is the tree name.
          }
          const kind = channel === 'dialog:select-export-directory' ? 'export-directory'
            : channel === 'dialog:select-folder' ? 'project-folder'
              : channel === 'dialog:select-legacy-project' ? 'legacy-project' : 'restore-target'
          safGrants.set(grantId, { treeUri: pick.treeUri, rootPath: pick.rootPath, displayName: pick.displayName, kind })
          safState.grants.push({ grantId, kind, treeUri: pick.treeUri, rootPath: pick.rootPath, displayName: pick.displayName, at: Date.now() })
          if (safState.grants.length > 50) safState.grants.shift()
        }
      }
      return value
    }
    if (channel === 'project:archive-restore' || channel === 'cloud-backup:restore-copy') {
      if (value && typeof value === 'object' && (value as { success?: unknown }).success === true && (value as { receipt?: unknown }).receipt) {
        const request = args[0] && typeof args[0] === 'object' ? args[0] as Record<string, unknown> : {}
        const mirror = await mirrorRestoredTreeToSaf(request.targetGrantId, (value as { receipt?: unknown }).receipt)
        return { ...(value as Record<string, unknown>), safMirror: mirror }
      }
      return value
    }
    if (channel === 'fs:grant-write-file' || channel === 'fs:grant-mkdir') {
      if (!value || typeof value !== 'object' || (value as { success?: unknown }).success !== true) return value
      const grantId = typeof args[0] === 'string' ? args[0] : ''
      const grant = grantId ? safGrants.get(grantId) : undefined
      if (!grant) return value
      const relativePath = typeof args[1] === 'string' ? args[1] : ''
      if (!relativePath) return value
      if (channel === 'fs:grant-write-file') {
        const stagedPath = path.resolve(grant.rootPath, ...relativePath.split('/').filter((part) => part && part !== '.'))
        const rootResolved = path.resolve(grant.rootPath)
        if (stagedPath !== rootResolved && !stagedPath.startsWith(rootResolved + path.sep)) {
          safRecordError('writeTreeFile', `staged path escaped grant root: ${relativePath}`)
          return safGrantFailure()
        }
        const response = await requestSaf('writeTreeFile', { treeUri: grant.treeUri, relativePath, sourcePath: stagedPath }, { timeoutMs: safOpTimeoutMs })
        if (!response.ok) {
          safRecordError('writeTreeFile', `${response.error?.code ?? 'SAF_TREE_WRITE_FAILED'}: ${response.error?.message ?? relativePath}`)
          return safGrantFailure()
        }
        return value
      }
      const response = await requestSaf('createTreeDirectory', { treeUri: grant.treeUri, relativePath }, { timeoutMs: safOpTimeoutMs })
      if (!response.ok) {
        safRecordError('createTreeDirectory', `${response.error?.code ?? 'SAF_TREE_MKDIR_FAILED'}: ${response.error?.message ?? relativePath}`)
        return safGrantFailure()
      }
      return value
    }
    return value
  }

  function safStateSnapshot(): HostSafState {
    return {
      ...safState,
      pending: safPending.size,
      lastPick: safState.lastPick ? { ...safState.lastPick } : null,
      grants: safState.grants.map((grant) => ({ ...grant })),
      saves: safState.saves.map((save) => ({ ...save })),
    }
  }

  // ---- paths ----
  function getPaths(): HostPaths {
    let velaHome: string | null = null
    try {
      const candidate = appDataLocator.VELA_HOME
      if (typeof candidate === 'string' && candidate.length > 0 && !candidate.includes('\0')) velaHome = candidate
    } catch { velaHome = null }
    let userData = dataDir
    let appData = dataDir
    try { appData = app.getPath('appData') } catch { /* not configured yet */ }
    try { userData = app.getPath('userData') } catch { /* not configured yet */ }
    return {
      dataDir,
      appData,
      userData,
      legacySourceDir,
      canonicalTargetDir,
      velaHome: globalGeneration ? velaHome : null,
      globalConfigPath: globalGeneration && velaHome ? path.join(velaHome, 'config.json') : null,
      projectsDir,
      tmpDir: path.join(dataDir, 'tmp'),
    }
  }

  // ---- channel catalog ----
  function withKind<T>(kind: ChannelKind, fn: () => T): T {
    const previous = currentCatalogKind
    currentCatalogKind = kind
    try { return fn() } finally { currentCatalogKind = previous }
  }

  function installChannelTracker(): void {
    const rawHandle = ipcMain.handle
    const rawHandleOnce = ipcMain.handleOnce
    const rawRemoveHandler = ipcMain.removeHandler
    ipcMain.handle = (channel: string, listener: Parameters<IpcMain['handle']>[1]) => {
      if (typeof channel === 'string' && channel) channelCatalog.set(channel, currentCatalogKind)
      return rawHandle(channel, listener)
    }
    ipcMain.handleOnce = (channel: string, listener: Parameters<IpcMain['handleOnce']>[1]) => {
      if (typeof channel === 'string' && channel) channelCatalog.set(channel, currentCatalogKind)
      return rawHandleOnce(channel, listener)
    }
    ipcMain.removeHandler = (channel: string) => {
      if (typeof channel === 'string') channelCatalog.delete(channel)
      return rawRemoveHandler(channel)
    }
    trackerInstalled = true
  }

  function catalogLists() {
    const upstreamChannels = [...channelCatalog.entries()].filter(([, k]) => k === 'upstream-controller').map(([c]) => c).sort()
    const testChannels = [...channelCatalog.entries()].filter(([, k]) => k === 'test-adapter').map(([c]) => c).sort()
    return {
      total: upstreamChannels.length + testChannels.length,
      upstream: upstreamChannels.length,
      test: testChannels.length,
      upstreamChannels,
      testChannels,
    }
  }

  // ---- project operations ----
  function readProjectDiagnostics(): ProjectDiagnostics {
    const db = getProjectDb()
    if (!db) return emptyProjectState()
    let userVersion: number | null = null
    let tableCount: number | null = null
    let journalMode: string | null = null
    try { userVersion = Number(db.pragma('user_version', { simple: true })) } catch { /* ignore */ }
    try {
      const row = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get() as { c: number } | undefined
      tableCount = row ? Number(row.c) : null
    } catch { /* ignore */ }
    try { journalMode = String(db.pragma('journal_mode', { simple: true })) } catch { /* ignore */ }
    // `project:open` (upstream) does not touch the host adapter's `projectState`; derive identity from the live
    // session / current DB path so diagnostics stay truthful for both paths.
    const currentPath = getCurrentProjectPath()
    const session = projectAccess.captureCurrentSession()
    const samePath = Boolean(currentPath && projectState.projectPath
      && projectAccess.sameCanonicalProjectRoot(currentPath, projectState.projectPath))
    return {
      open: true,
      projectId: session?.projectId ?? (samePath ? projectState.projectId : null),
      projectPath: currentPath ?? projectState.projectPath,
      databasePath: currentPath
        ? path.join(currentPath, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
        : (samePath ? projectState.databasePath : null),
      schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
      userVersion,
      tableCount,
      journalMode,
    }
  }

  function createProject(input: CreateProjectInput = {}): ProjectCreateResult {
    if (closed) throw new Error('HOST_RUNTIME_CLOSED')
    if (!started) throw new Error('HOST_RUNTIME_NOT_STARTED')
    if (blockedCode) throw new Error('GLOBAL_DATA_NOT_READY')
    const t0 = performance.now()
    const parentDir = path.resolve(typeof input.parentDir === 'string' && input.parentDir ? input.parentDir : projectsDir)
    fs.mkdirSync(parentDir, { recursive: true })
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '未命名作品'
    const created = projectAccess.createProject(parentDir, name)
    const projectDir = created.rootPath
    const databasePath = path.join(projectDir, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
    try {
      fs.mkdirSync(path.join(projectDir, DIR_PROMPTS), { recursive: true })
      projectState = {
        open: false,
        projectId: created.projectId,
        projectPath: projectDir,
        databasePath,
        schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
        userVersion: null,
        tableCount: null,
        journalMode: null,
      }
      const tCreate = performance.now()
      createProjectDatabase(projectDir)
      const tInit = performance.now()
      const admission = initProjectDatabase(projectDir)
      const tEnd = performance.now()
      ProjectCoreRepository.init(name, resolveWritingLanguage(input.writingLanguage as WritingLanguage | undefined))
      const corePatch: Record<string, string> = {}
      if (typeof input.genre === 'string') corePatch.genre = input.genre
      if (typeof input.targetAudience === 'string') corePatch.targetAudience = input.targetAudience
      if (Object.keys(corePatch).length > 0) ProjectCoreRepository.update(corePatch as never)
      // Establish a real upstream session lease so the DB/session pair is "trusted" for project-controller's
      // rollback boundary (`captureProjectRollbackBoundary`) and session-checked db:*/fs:* channels.
      projectAccess.beginSession(created)
      projectState.open = true
      timings.lastProjectCreateMs = roundMs(tEnd - t0)
      timings.lastProjectMigrationMs = roundMs(tInit - tCreate)
      timings.lastProjectInitMs = roundMs(tEnd - tInit)
      return {
        success: true,
        projectId: created.projectId,
        projectPath: projectDir,
        databasePath,
        admission,
        timings: {
          createDatabaseMs: roundMs(tInit - tCreate),
          initDatabaseMs: roundMs(tEnd - tInit),
          totalMs: roundMs(tEnd - t0),
        },
      }
    } catch (error) {
      try { closeProjectDatabase() } catch { /* ignore */ }
      projectAccess.invalidateCurrentSession()
      projectState = emptyProjectState()
      throw error
    }
  }

  function openProject(projectPath: string): ProjectOpenResult {
    if (closed) throw new Error('HOST_RUNTIME_CLOSED')
    if (!started) throw new Error('HOST_RUNTIME_NOT_STARTED')
    if (blockedCode) throw new Error('GLOBAL_DATA_NOT_READY')
    const t0 = performance.now()
    const resolved = path.resolve(projectPath)
    const trusted = projectAccess.probeExistingProject(resolved)
    if (trusted.kind !== 'manifest' || trusted.storageFormat !== 'canonical') throw new Error('PROJECT_MIGRATION_NOT_QUALIFIED')
    const databasePath = path.join(trusted.rootPath, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
    try {
      const admission = initProjectDatabase(trusted.rootPath)
      projectAccess.beginSession(trusted)
      projectState = {
        open: true,
        projectId: trusted.projectId,
        projectPath: trusted.rootPath,
        databasePath,
        schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
        userVersion: null,
        tableCount: null,
        journalMode: null,
      }
      timings.lastProjectOpenMs = roundMs(performance.now() - t0)
      return {
        success: true,
        projectId: trusted.projectId,
        projectPath: trusted.rootPath,
        admission,
        timingMs: timings.lastProjectOpenMs,
      }
    } catch (error) {
      try { closeProjectDatabase() } catch { /* ignore */ }
      projectAccess.invalidateCurrentSession()
      projectState = emptyProjectState()
      throw error
    }
  }

  function closeProject(): void {
    try { closeProjectDatabase() } catch (error) {
      hostErrors.push({ where: 'closeProjectDatabase', message: errorText(error), at: Date.now() })
    } finally {
      projectAccess.invalidateCurrentSession()
      projectState = emptyProjectState()
    }
  }

  // ---- info / diagnostics ----
  function getInfo(): HostRuntimeInfo {
    return {
      ok: true,
      protocol: HOST_BRIDGE_PROTOCOL,
      version: HOST_BRIDGE_VERSION,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      dataDir,
      pid: process.pid,
      bootAt: bootAtMs,
      globalGeneration,
      blockedCode: blockedCode ?? null,
      channels: catalogLists(),
      schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
      timings: { ...timings },
      paths: getPaths(),
    }
  }

  function getDiagnostics(): HostDiagnostics {
    const backend = typeof (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend === 'function'
      ? (safeStorage as unknown as { getSelectedStorageBackend: () => string }).getSelectedStorageBackend()
      : null
    return {
      node: process.version,
      platform: process.platform,
      sqliteVersion: process.versions.sqlite ?? null,
      started,
      closed,
      dataDir,
      paths: getPaths(),
      globalGeneration,
      blockedCode: blockedCode ?? null,
      project: readProjectDiagnostics(),
      channels: catalogLists(),
      timings: { ...timings },
      quitCalls: quitCalls.map((call) => ({ ...call })),
      openExternalCalls: openExternalCalls.map((call) => ({ ...call })),
      notifications: notifications.map((item) => ({
        ...item,
        ...(item.route && typeof item.route === 'object' ? { route: { ...(item.route as Record<string, unknown>) } } : {}),
        ...(item.actions ? { actions: item.actions.map((action) => ({ ...action })) } : {}),
        ...(item.native ? { native: { ...item.native } } : {}),
      })),
      notifyBridge: {
        ...notifyBridgeState,
        ...(notifyBridgeState.lastResult && typeof notifyBridgeState.lastResult === 'object'
          ? { lastResult: JSON.parse(JSON.stringify(notifyBridgeState.lastResult)) }
          : {}),
      },
      notifyActions: notifyActions.map((record) => {
        if (!record.route || typeof record.route !== 'object') return { ...record }
        try { return { ...record, route: JSON.parse(JSON.stringify(record.route)) } } catch { return { ...record } }
      }),
      dialogCalls: dialogCalls.map((call) => ({ ...call })),
      safeStorage: { available: safeStorage.isEncryptionAvailable(), backend, real: keystoreInfo.real, source: keystoreInfo.source },
      modelCredentials: {
        keystoreAvailable: haveKeystore(activeKeystore),
        encryptedKeys: modelCredentialState.encryptedKeys,
        legacyPlaintextKeys: modelCredentialState.legacyPlaintextKeys,
        migrated: modelCredentialState.migrated,
        decryptFailures: modelCredentialState.decryptFailures,
        writeBlocked: modelCredentialState.writeBlocked,
        lastError: modelCredentialState.lastError,
      },
      updateBridge: { ...updateBridgeState },
      openExternalBridge: { ...openExternalBridgeState },
      httpProxyCompat,
      windowCount: BrowserWindow.getAllWindows().length,
      slowCallLogInstalled,
      outgoingEvents: outgoingEvents.map((event) => ({ ...event })),
      hostErrors: hostErrors.map((error) => ({ ...error })),
      transportErrors: transportErrors.map((error) => ({ ...error })),
      shimWarnings: getShimWarnings().map((warning) => ({ ...warning })),
      saf: safStateSnapshot(),
    }
  }

  // ---- bridge ready payload ----
  function buildReadyPayload(reason: string, client: unknown) {
    const channels = catalogLists()
    return {
      protocol: HOST_BRIDGE_PROTOCOL,
      version: HOST_BRIDGE_VERSION,
      host: 'pagekin-host-entry',
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      datadir: dataDir,
      pid: process.pid,
      bootAt: bootAtMs,
      at: Date.now(),
      reason,
      client: client ?? null,
      globalGeneration,
      channels: channels.total,
      upstreamChannels: channels.upstream,
      testChannels: channels.test,
      schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
    }
  }

  // ---- invoke ----
  const activeTempOps = new Map<string, number>()

  function activeTempOperations(): string[] {
    const out: string[] = []
    for (const [ch, count] of activeTempOps) {
      if (count > 0) out.push(count > 1 ? `${ch} x${count}` : ch)
    }
    for (const pending of safPending.values()) out.push(`saf:${pending.action}`)
    return out.sort()
  }

  async function invokeStorageChannel(channel: string, args: unknown[]): Promise<unknown> {
    const first = args[0]
    const params = first && typeof first === 'object' && !Array.isArray(first) ? first as Record<string, unknown> : {}
    if (channel === 'storage:get-usage') {
      const current = readProjectDiagnostics()
      const projectPath = typeof params.projectPath === 'string' && params.projectPath.trim() ? params.projectPath : null
      return await computeStorageUsage({
        dataDir,
        cacheDir: appCacheDir,
        projectPath,
        allowedProjectPaths: current.projectPath ? [current.projectPath] : [],
      })
    }
    if (channel === 'storage:clear-cache') {
      return await clearStorageCache({ dataDir, cacheDir: appCacheDir, activeOperations: activeTempOperations() })
    }
    if (channel === 'storage:get-data-version') {
      const current = readProjectDiagnostics()
      return computeDataVersion({
        supportedSchema: CURRENT_DESKTOP_SCHEMA_VERSION,
        openProject: current.open,
        userVersion: current.userVersion,
        projectPath: current.projectPath,
      })
    }
    return resolveAppInfo()
  }

  async function invokeChannel(channel: unknown, args: unknown[]): Promise<unknown> {
    if (typeof channel !== 'string' || channel.length === 0) {
      throw codeError('INVALID_CHANNEL', '通道名必须是非空字符串')
    }
    if (channel.startsWith('ipc:') || channel.startsWith('__')) {
      throw codeError('UNKNOWN_CHANNEL', `未知通道: ${channel}`)
    }
    if (!channelCatalog.has(channel)) {
      throw codeError('UNKNOWN_CHANNEL', `未知通道: ${channel}`)
    }
    // P2-13 G-12 production channels: handled directly so explicit failure envelopes (TASK_USING_TEMP_FILES,
    // STORAGE_PATH_DENIED, ...) keep their codes instead of being rewritten by the upstream unknown-code sanitizer.
    if (channel === 'storage:get-usage' || channel === 'storage:clear-cache' || channel === 'storage:get-data-version' || channel === 'app:get-info') {
      return await invokeStorageChannel(channel, args)
    }
    // P2-14: model credential / endpoint policy pre-checks (explicit failure codes not remapped by upstream
    // handle() sanitization). Covers llm:save-model without keystore + public plaintext http endpoints.
    const modelPrecheck = precheckModelChannel(channel, args)
    if (modelPrecheck !== null) return modelPrecheck
    if (safEnabled && (channel === 'dialog:select-export-directory' || channel === 'dialog:select-folder' || channel === 'dialog:select-legacy-project' || channel === 'dialog:select-project-restore-target')) {
      // Only a grant returned by a real SAF directory pick in THIS call may be mirrored to a tree URI.
      pendingDirectoryPick = null
    }
    const tracksTemp = TEMP_USING_CHANNEL_RE.test(channel)
    if (tracksTemp) activeTempOps.set(channel, (activeTempOps.get(channel) ?? 0) + 1)
    try {
      let value: unknown
      if (channel === 'window:notify-stage') {
        // Capture the raw StageNotice synchronously for the notify hook (no upstream files touched).
        const prev = pendingStageNotice
        pendingStageNotice = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] as Record<string, unknown> : null
        try {
          value = await invokeFromRenderer(channel, ...args)
        } finally {
          pendingStageNotice = prev
        }
      } else {
        value = await invokeFromRenderer(channel, ...args)
      }
      value = await safAfterInvoke(channel, args, value)
      // P2-14 (A-01): inject `versionGate` into ready `startup:get-state` when project data is newer than this app.
      if (channel === 'startup:get-state' && value && typeof value === 'object' && !Array.isArray(value)
        && (value as { state?: unknown }).state === 'ready') {
        const gate = detectVersionGateForStartup()
        if (gate) value = { ...(value as Record<string, unknown>), versionGate: gate }
      }
      return value
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(`No handler registered for '`)) {
        throw codeError('UNKNOWN_CHANNEL', `未知通道: ${channel}`)
      }
      throw error
    } finally {
      if (tracksTemp) {
        const left = (activeTempOps.get(channel) ?? 1) - 1
        if (left > 0) activeTempOps.set(channel, left)
        else activeTempOps.delete(channel)
      }
    }
  }

  const router: HostRouter = {
    ipcMain,
    invoke(channel: string, ...args: unknown[]) {
      return invokeChannel(channel, args)
    },
    listChannels() {
      return [...channelCatalog.keys()].sort()
    },
    hasChannel(channel: string) {
      return channelCatalog.has(channel)
    },
    getChannelCatalog(): ChannelCatalogEntry[] {
      return [...channelCatalog.entries()]
        .map(([channel, kind]) => ({ channel, kind }))
        .sort((a, b) => a.channel.localeCompare(b.channel))
    },
  }

  // ---- start ----
  async function start(): Promise<HostRuntimeInfo> {
    if (closed) throw new Error('HOST_RUNTIME_CLOSED')
    if (started) return getInfo()
    if (activeRuntime && activeRuntime !== runtime && activeRuntime.started && !activeRuntime.closed) {
      throw new Error('HOST_RUNTIME_ALREADY_ACTIVE')
    }
    const tStart = performance.now()
    bootAtMs = Date.now()
    fs.mkdirSync(dataDir, { recursive: true })

    // 1. Reset the process-wide shim runtime so this runtime owns ipcMain / windows / host env.
    resetHostForTests()
    clearShimWarnings()
    // ARM64-01: re-assert writable private temp env right before upstream modules run.
    ensureWritableTempEnvironment(dataDir)
    // P2-12 T4/L-04: prune stale host SAF save staging dirs (older than 24h); current-session staging is kept.
    try {
      const savesRoot = path.join(dataDir, 'saf-saves')
      if (fs.existsSync(savesRoot)) {
        const cutoff = Date.now() - 24 * 60 * 60 * 1000
        for (const entry of fs.readdirSync(savesRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const abs = path.join(savesRoot, entry.name)
          try {
            if (fs.statSync(abs).mtimeMs < cutoff) fs.rmSync(abs, { recursive: true, force: true })
          } catch { /* best effort */ }
        }
      }
    } catch { /* best effort */ }

    // 2. Inject HostEnvironment (mirrors P2-1 §8.1 and upstream main.ts paths).
    // P2-12 T1: fail-closed. The deterministic public-seed test keystore is only used with an explicit local
    // test switch (allowTestKeystore option or PAGEKIN_ALLOW_TEST_KEYSTORE=1), never silently in production.
    const allowTestKeystore = options.allowTestKeystore === true
      || (options.allowTestKeystore === undefined && process.env.PAGEKIN_ALLOW_TEST_KEYSTORE === '1')
    const keystore: HostKeystoreHooks | null = options.keystore ?? (allowTestKeystore ? createDeterministicTestKeystore() : null)
    keystoreInfo = options.keystore
      ? { source: (options as { keystoreSource?: string }).keystoreSource ?? 'injected', real: (options as { keystoreReal?: boolean }).keystoreReal !== false }
      : allowTestKeystore
        ? { source: 'deterministic_test_fallback', real: false }
        : { source: 'unavailable', real: false }
    activeKeystore = haveKeystore(keystore) ? keystore : null
    configureModelCredentialCrypto({
      keystore: activeKeystore,
      onDiagnostic: onModelCredentialDiagnostic,
    })
    const hostPatch: ConfigureHostOptions = {
      dataDir,
      platform: 'android',
      version: options.version ?? '1.5.6',
      locale: options.locale ?? 'zh-CN',
      isPackaged: options.isPackaged ?? true,
      appName: options.appName ?? 'ai-novel-writer',
      sendToRenderer: (channel: string, ...args: unknown[]) => {
        deliverEvent(channel, args.length <= 1 ? args[0] : args)
      },
      openExternal: (url: string) => {
        const target = rewriteExternalUrl(String(url))
        openExternalCalls.push({ url: target, at: Date.now() })
        if (openExternalCalls.length > 100) openExternalCalls.shift()
        if (!externalLinksEnabled) return true
        return requestNativeOpenExternal(target).then((response) => {
          if (response.ok) return true
          const error = new Error(response.error?.message || response.error?.code || 'Unable to open external link') as Error & { code?: string }
          error.code = response.error?.code || 'OPEN_EXTERNAL_URL_FAILED'
          throw error
        })
      },
      pickFiles: (dialogOptions?: unknown) => nextDialogResult('pickFiles', () => ({ canceled: true, filePaths: [] }), undefined, dialogOptions),
      pickDirectory: (dialogOptions?: unknown) => nextDialogResult('pickDirectory', () => ({ canceled: true, filePaths: [] }), undefined, dialogOptions),
      saveFile: (dialogOptions?: unknown) => nextDialogResult('saveFile', () => ({ canceled: true, filePath: '' }), undefined, dialogOptions),
      showMessageBox: (dialogOptions: { cancelId?: number; defaultId?: number } | undefined) => {
        const response = dialogOptions?.cancelId ?? dialogOptions?.defaultId ?? 0
        return nextDialogResult('messageBox', () => ({ response, checkboxChecked: false }), undefined, dialogOptions)
      },
      notify: (payload: { id: number; title: string; body: string; silent?: boolean; options?: Record<string, unknown> }) => {
        // P2-13 F-02: keep the in-memory record for tests/diagnostics AND bridge to native Android notification.
        // The raw `window:notify-stage` notice (captured in invokeChannel) carries optional D3 structured fields
        // (route / runId / chapterNumber / actions / severity / channel).
        const notice = pendingStageNotice
        try {
          dispatchStageNotification(payload as unknown as Record<string, unknown>, notice)
        } catch (error) {
          hostErrors.push({ where: 'notify.dispatch', message: errorText(error).slice(0, 400), at: Date.now() })
          notifications.push({
            id: Number(payload.id) || 0,
            title: String(payload.title ?? ''),
            body: String(payload.body ?? ''),
            silent: Boolean(payload.silent),
            at: Date.now(),
            delivered: false,
            native: { shown: false, error: { code: 'NOTIFY_DISPATCH_FAILED', message: errorText(error) } },
          })
          if (notifications.length > 100) notifications.shift()
        }
      },
      notificationSupported: true,
      ...(keystore
        ? {
            keystoreEncrypt: keystore.encrypt,
            keystoreDecrypt: keystore.decrypt,
            keystoreAvailable: haveKeystore(keystore),
            keystoreBackend: keystore.backend ?? 'host_keystore',
          }
        : { keystoreAvailable: false }),
      allowInsecureSafeStorageFallback: false,
      requestSingleInstanceLock: () => true,
      quit: (code = 0) => {
        quitCalls.push({ kind: 'quit', code })
        options.onQuit?.(code, 'quit')
      },
      exit: (code = 0) => {
        quitCalls.push({ kind: 'exit', code })
        options.onQuit?.(code, 'exit')
      },
      consoleWarnings: options.consoleWarnings ?? false,
    }
    configureHost(hostPatch)
    // Upstream main.ts:78-84 — appData defaults to dataDir; userData = appData/ai-novel-writer.
    app.setPath('userData', resolveDefaultUserData(app.getPath('appData')))

    // 3. Global data migration + locator (upstream main.ts prepareGlobalRuntime).
    const env: Record<string, string | undefined> = { ...process.env }
    env[STORAGE_ENVIRONMENT.legacySource] = legacySourceDir
    delete env[STORAGE_ENVIRONMENT.legacySourceCompatibility]
    if (options.canonicalTargetDir) env[STORAGE_ENVIRONMENT.canonicalTarget] = path.resolve(options.canonicalTargetDir)
    else delete env[STORAGE_ENVIRONMENT.canonicalTarget]
    const roots = resolveGlobalDataRoots(app.getPath('userData'), () => app.getPath('appData'), env, path.join(dataDir, 'home'))
    canonicalTargetDir = roots.canonicalTarget
    const tMigration = performance.now()
    const migrated = runGlobalDataMigration({ ...roots, exclusiveAccess: true })
    if (migrated.state !== 'ready') {
      blockedCode = blockedStartupCode(migrated)
      globalGeneration = null
    } else {
      activateGlobalData(migrated)
      ensureVelaHome()
      normalizeGlobalPrompts(path.join(appDataLocator.VELA_HOME, 'prompts'))
      globalGeneration = migrated.globalGeneration
      migrationNotice = { legacySourceIgnored: migrated.legacySourceIgnored, preservedUnknownCount: migrated.preservedUnknownCount }
      blockedCode = null
      // P2-14 (M-06): lazily rewrite legacy plaintext models.json apiKey values as `enc:v1:` ciphertext.
      migrateLegacyModelsCredentials()
    }
    timings.globalMigrationMs = roundMs(performance.now() - tMigration)

    // 3b. Node 24.5 compatibility: upstream network-proxy calls http.setGlobalProxyFromEnv (Node >=24.14).
    httpProxyCompat = ensureHttpProxyFromEnvSupport()
    // P2-14 (M-05/SYS-03): reject public plaintext `http:` model endpoints on the global fetch transport
    // (Loopback / private LAN / .local plaintext allowed; HTTPS always allowed). Restored on close().
    restoreFetchPolicy = installModelEndpointFetchPolicy()

    // 4. IPC wrappers (upstream main.ts:238-239): slow-call log + handle() guard, tracker outermost.
    installChannelTracker()
    slowLogDispose = installIpcSlowCallLog(ipcMain)
    slowCallLogInstalled = true
    guardIpcRegistration(ipcMain, rejectUnlistedIpc(app.isPackaged))

    // 5. Register controllers (real upstream modules; `upstream-controller` kind).
    // P2-12: load the standalone P2-8b archive and P2-9 webdav bundles deployed next to pagekin-host.mjs.
    // Missing bundles degrade to explicit failure envelopes (channels still registered, UI never sees UNKNOWN_CHANNEL).
    let archiveBundle: Record<string, unknown> | null = null
    let webdavBundle: Record<string, unknown> | null = null
    if (!blockedCode) {
      try { archiveBundle = await importSiblingBundle('pagekin-archive.mjs') } catch (error) {
        hostErrors.push({ where: 'import.pagekin-archive', message: errorText(error).slice(0, 400), at: Date.now() })
      }
      try { webdavBundle = await importSiblingBundle('pagekin-webdav.mjs') } catch (error) {
        hostErrors.push({ where: 'import.pagekin-webdav', message: errorText(error).slice(0, 400), at: Date.now() })
      }
    }
    const tRegister = performance.now()
    const updateAdapter = new AndroidUpdateAdapter({
      enabled: updateEnabled,
      requestNative: requestNativeUpdate,
      publish: (state) => deliverEvent('update:state', state),
      preferences: new GlobalConfigUpdatePreferencesStore(),
      fallbackVersion: options.version ?? '1.5.6',
    })
    withKind('upstream-controller', () => {
      registerStartupController({
        ipc: { handle },
        getTrustedSender: () => (activeWindow && !activeWindow.isDestroyed() ? activeWindow.webContents : null),
        rendererUrl,
        getGlobalGeneration: () => globalGeneration,
        getBlockedCode: () => blockedCode ?? undefined,
        getMigrationNotice: () => migrationNotice,
        getMissingFileHelper: () => undefined,
        openFileHelperGuide: async (locale: unknown) => {
          const url = fileHelperGuideUrl(
            process.platform === 'darwin' ? 'darwin' : 'win32',
            storedInterfaceLocale(locale) ?? 'en-US',
          )
          await shell.openExternal(url)
        },
      })
      if (!blockedCode) {
        registerConfigController()
        registerAppDataController()
        registerWritingStatsController()
        registerStageNotificationController()
        registerWindowController()
        registerOfficialHomepageController()
        registerModelProviderResourceController()
        // P2-6b: LLM controller returns the model execution lease registry + loadModel/rememberContextWindow hooks
        // that the upstream generation controller (main-generation-owner runtime) consumes.
        const llmRuntime = registerLLMController()
        registerGenerationController(llmRuntime)
        // P2-5a: work lifecycle + project data vertical slice — all upstream controllers registered as-is.
        registerUnsavedEditsController()
        const cloudProjectBindings = new CloudProjectBindingStore()
        registerProjectController({
          removeDeletedProjectBinding: (projectId: string) => { cloudProjectBindings.removeDeletedProject(projectId) },
        })
        registerFSController(installHostFileSystem())
        registerDatabaseController()
        // P1-10: upstream renderer calls chapter:list-incomplete-deletions / chapter:trash-list /
        // chapter:replacement-impacts on project open and finalization:commit/retry on finalize;
        // usage-stats:* + user-survey:open degrade to the upstream unpackaged/unavailable branch.
        registerFinalizationController()
        registerChapterLifecycleController()
        // usage stats are desktop-only: upstream usageStatsSetup() returns null for platform 'android' and
        // usage-stats-controller then registers these exact degraded answers. Register them directly so the
        // desktop telemetry service (2-minute startup timer) never starts inside host tests/smoke.
        handle('usage-stats:read', async () => ({ state: 'unavailable' }))
        handle('usage-stats:choose', async () => ({ success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }))
        handle('usage-stats:mark-used', async () => undefined)
        registerUserSurveyController()
        // P2-7b: knowledge base channels (kb:* 19 + dialog:select-knowledge-files) over SQLite kb_* tables.
        registerKBController()
        // P2-11: real SAF-backed dialog + external file grant channels (dialog:select-export-directory,
        // fs:grant-read-file / fs:grant-write-file / fs:grant-mkdir), novel split import (dialog:select-novel-files)
        // and character avatar selection/storage (character-avatar:choose/commit/read-batch/remove).
        registerExternalFileGrantController()
        registerImportController()
        registerCharacterAvatarController({
          resolveService(_event, context) {
            let active
            try {
              active = projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
            } catch { return null }
            const database = getProjectDb()
            if (!database) return null
            const service = new CharacterAssetService({
              projectId: context.projectId,
              sessionLease: context.leaseId,
              storageRoot: getProjectDataRoot(active.rootPath),
              database,
            })
            service.recordReclaimableOrphans()
            return service
          },
        })
        // P2-12: project archive channels (5) backed by P2-8/P2-8b pagekin-archive.mjs.
        registerProjectArchiveAdapter({
          loadArchiveModule: async () => (archiveBundle as ArchiveModuleLike | null),
          sendExportProgress: (event) => deliverEvent('portable-export:progress', event),
          publishSafSave,
          cleanupSafSave,
        })
        // P2-12: WebDAV cloud backup channels (8) backed by P2-9 pagekin-webdav.mjs (credentials encrypted via the
        // host keystore; when no real keystore is available the upstream store degrades to session-only).
        type WebdavModule = {
          configureWebdavHost?: (options: Record<string, unknown>) => unknown
          registerCloudBackupHostChannels?: (
            ipc: { handle: (channel: string, handler: (event: unknown, argument: unknown) => unknown) => void },
            options?: Record<string, unknown>,
          ) => unknown
        }
        const webdav = webdavBundle as WebdavModule | null
        if (webdav && typeof webdav.configureWebdavHost === 'function' && typeof webdav.registerCloudBackupHostChannels === 'function') {
          try {
            const globalDataRoot = getGlobalDataRoot()
            webdav.configureWebdavHost({
              dataDir: globalDataRoot,
              platform: 'android',
              ...(keystore
                ? {
                    keystore: {
                      encrypt: keystore.encrypt,
                      decrypt: keystore.decrypt,
                      backend: keystore.backend ?? 'android_keystore_cached_aes256gcm',
                      available: true,
                    },
                  }
                : {}),
              onProgress: (event: unknown) => deliverEvent('cloud-backup:progress', event),
            })
            webdav.registerCloudBackupHostChannels(
              { handle: (channel, handler) => handle(channel, handler as never) },
              {
                assertProjectSession: (session: { projectId: string; leaseId: string; projectPath: string }) => {
                  const active = projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
                  return { projectId: active.projectId, rootPath: active.rootPath }
                },
                resolveRestoreTarget: (request: { targetGrantId: string }, event: unknown) => externalFileGrants.resolveExactPath({
                  grantId: request.targetGrantId,
                  webContentsId: (event as { sender: { id: number } }).sender.id,
                  operation: 'create',
                }),
                onRestoredProject: async ({ receipt }: { receipt: { targetProjectRoot: string; targetProjectId: string } }) => {
                  registerRecentProject({
                    name: readRestoredProjectName(receipt.targetProjectRoot),
                    path: receipt.targetProjectRoot,
                    projectId: receipt.targetProjectId,
                    updatedAt: new Date().toISOString(),
                  })
                },
              },
            )
          } catch (error) {
            hostErrors.push({ where: 'webdav.register', message: errorText(error).slice(0, 400), at: Date.now() })
            for (const channel of CLOUD_BACKUP_CHANNEL_NAMES) {
              handle(channel, async () => ({
                success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED', failure: { code: 'CLOUD_BACKUP_FAILED' },
              }))
            }
          }
        } else {
          for (const channel of CLOUD_BACKUP_CHANNEL_NAMES) {
            handle(channel, async () => ({
              success: false, state: 'failed', errorCode: 'CLOUD_BACKUP_FAILED', failure: { code: 'CLOUD_BACKUP_FAILED' },
            }))
          }
        }
        // P2-12: update channels (6) — Android bridges to the P1-7 native updater via host:update-request.
        handle('update:get-state', async () => await updateAdapter.getState())
        handle('update:check', async () => await updateAdapter.check())
        handle('update:download', async () => await updateAdapter.download())
        handle('update:open-release', async () => await updateAdapter.openRelease())
        handle('update:defer-reminder', async (_event: unknown, days: unknown) => await updateAdapter.deferReminder(days))
        handle('update:quit-and-install', async () => await updateAdapter.requestInstall())
        // P2-13 F-02/G-12: host production channels (NOT gated by PAGEKIN_TEST_CHANNELS). Registered through
        // upstream handle() for catalog/guard; invokeChannel() serves them directly to keep explicit failure codes.
        handle('storage:get-usage', async (_event: unknown, params?: unknown) => await invokeStorageChannel('storage:get-usage', [params]))
        handle('storage:clear-cache', async () => await invokeStorageChannel('storage:clear-cache', []))
        handle('storage:get-data-version', async () => await invokeStorageChannel('storage:get-data-version', []))
        handle('app:get-info', async () => await invokeStorageChannel('app:get-info', []))
      }
    })
    timings.controllerRegisterMs = roundMs(performance.now() - tRegister)

    // 6. Test / adaptation channels (`test-adapter` kind) — P2-12 T3: disabled unless explicitly enabled
    // (debug shell / e2e via PAGEKIN_TEST_CHANNELS=1 or the testChannels option); production release has none.
    const testChannelsEnabled = options.testChannels === true
      || (options.testChannels === undefined && process.env.PAGEKIN_TEST_CHANNELS === '1')
    const testContext = {
      info: getInfo,
      diagnostics: getDiagnostics,
      createProject,
      openProject,
      closeProject,
      queueDialogResult,
      safRequest: requestSaf,
      notifyRequest: requestNativeNotify,
    }
    if (testChannelsEnabled) {
      withKind('test-adapter', () => {
        registerTestChannels(testContext)
      })
    }

    // 7. Virtual window + trusted sender (mirrors upstream main.ts createWindow).
    const tWindow = performance.now()
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1024,
      minHeight: 640,
      title: '书童 Pagekin',
      backgroundColor: '#1e1e1e',
      show: false,
      webPreferences: {
        preload: '',
        nodeIntegration: false,
        contextIsolation: true,
      },
    })
    activeWindow = win
    if (!blockedCode) installWindowCloseGuard(win)
    win.setMenuBarVisibility(false)
    win.webContents.setWindowOpenHandler(createOfficialHomepageWindowOpenHandler({
      openExternal: async (url: string) => { await shell.openExternal(url) },
      onOpenExternalError: (error: unknown) => {
        hostErrors.push({ where: 'windowOpenHandler.openExternal', message: errorText(error), at: Date.now() })
      },
    }))
    win.webContents.on('will-navigate', preventRendererNavigation)
    await win.loadURL(rendererUrl)
    setSender(win.webContents as unknown as WebContents)
    timings.windowSetupMs = roundMs(performance.now() - tWindow)

    started = true
    activeRuntime = runtime
    timings.startMs = roundMs(performance.now() - tStart)

    // 8. Announce readiness to the renderer (P1-2 bridge:ready).
    deliverEvent('bridge:ready', buildReadyPayload('boot', null))
    return getInfo()
  }

  function haveKeystore(k: HostKeystoreHooks | null | undefined): k is HostKeystoreHooks {
    return !!k && typeof k.encrypt === 'function' && typeof k.decrypt === 'function'
  }

  // P2-14 (M-06): diagnostics sink for models.json at-rest encryption. Never records keys/ciphertext.
  function onModelCredentialDiagnostic(event: ModelCredentialDiagnostic): void {
    if (event.kind === 'encrypted') {
      modelCredentialState.encryptedKeys += event.count ?? 1
      return
    }
    if (event.kind === 'decrypt_failed') {
      modelCredentialState.decryptFailures++
      const detail = event.detail ?? MODEL_CREDENTIAL_DECRYPT_FAILED
      modelCredentialState.lastError = detail
      hostErrors.push({
        where: 'models.credentials.decrypt',
        message: `${event.modelId ?? 'unknown'}: ${detail}`,
        at: Date.now(),
      })
      return
    }
    if (event.kind === 'write_blocked') {
      modelCredentialState.writeBlocked++
      const detail = event.detail ?? MODEL_CREDENTIAL_ENCRYPT_FAILED
      modelCredentialState.lastError = detail
      hostErrors.push({ where: 'models.credentials.write', message: detail, at: Date.now() })
      return
    }
    if (event.kind === 'legacy_deferred') {
      modelCredentialState.legacyPlaintextKeys += event.count ?? 1
      hostErrors.push({
        where: 'models.credentials.migrate',
        message: `legacy plaintext left untouched: ${MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE}`,
        at: Date.now(),
      })
    }
  }

  /**
   * P2-14 (M-06): lazy migration of a legacy plaintext `models.json`. Startup rewrites plaintext apiKey values
   * to `enc:v1:` ciphertext when a keystore is available; with no keystore the file is left untouched (never
   * writes plaintext) and a diagnostic is recorded.
   */
  function migrateLegacyModelsCredentials(): void {
    try {
      const modelsPath = appDataLocator.MODELS_CONFIG_PATH
      if (!fs.existsSync(modelsPath)) return
      if (!modelsFileHasLegacyPlaintext(modelsPath)) return
      let raw: unknown
      try {
        raw = JSON.parse(fs.readFileSync(modelsPath, 'utf8'))
      } catch {
        return
      }
      if (!hasPlaintextModelCredential(raw)) return
      const plaintextCount = Array.isArray(raw)
        ? raw.filter((entry) => entry && typeof entry === 'object' && typeof (entry as { apiKey?: unknown }).apiKey === 'string'
          && (entry as { apiKey: string }).apiKey.length > 0).length
        : 1
      if (!haveKeystore(activeKeystore)) {
        modelCredentialState.legacyPlaintextKeys += plaintextCount
        recordModelCredentialDiagnostic({ kind: 'legacy_deferred', count: plaintextCount, detail: MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE })
        return
      }
      // writeJsonFile (adapter) encrypts plaintext apiKey values, leaves existing `enc:v1:` ciphertext untouched.
      writeConfigJsonFile(modelsPath, raw)
      modelCredentialState.migrated = true
      modelCredentialState.legacyPlaintextKeys = 0
      recordModelCredentialDiagnostic({ kind: 'migrated', count: plaintextCount })
    } catch (error) {
      const detail = (error as { code?: string } | null)?.code ?? errorText(error).slice(0, 120)
      modelCredentialState.lastError = detail
      hostErrors.push({ where: 'models.credentials.migrate', message: detail, at: Date.now() })
    }
  }

  /** P2-14 (A-01): read-only version gate probe for `startup:get-state` (never throws, never mutates data). */
  function detectVersionGateForStartup(): StartupVersionGate | null {
    try {
      let recentProjects: unknown = []
      try {
        const result = tryReadConfigJsonFile<unknown>(appDataLocator.RECENT_PROJECTS_PATH)
        if (result.status === 'ok') recentProjects = result.value
      } catch { /* recent list unavailable is not a gate */ }
      const gate = detectStartupVersionGate({
        recentProjects,
        projectsDir,
        supportedSchema: CURRENT_DESKTOP_SCHEMA_VERSION,
      })
      return gate ? (gate as StartupVersionGate) : null
    } catch {
      return null
    }
  }

  /** P2-14 (M-05): synchronous channel-level checks for model requests (before upstream handlers run). */
  function precheckModelChannel(channel: string, args: unknown[]): unknown | null {
    if (channel === 'llm:save-model') {
      const model = args[0]
      const apiKey = model && typeof model === 'object' && !Array.isArray(model)
        ? (model as { apiKey?: unknown }).apiKey : undefined
      if (typeof apiKey === 'string' && apiKey.length > 0 && !haveKeystore(activeKeystore)) {
        return { success: false, failure: { code: MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE } }
      }
      return null
    }
    if (channel === 'llm:test-connection' || channel === 'llm:discover-models' || channel === 'llm:discover-local-context-window') {
      const model = args[0]
      const baseUrl = model && typeof model === 'object' && !Array.isArray(model)
        ? (model as { baseUrl?: unknown }).baseUrl : undefined
      if (typeof baseUrl === 'string') {
        const verdict = evaluateModelEndpoint(baseUrl)
        if (!verdict.allowed && verdict.code === MODEL_ENDPOINT_INSECURE) {
          if (channel === 'llm:test-connection') return { success: false, failure: { code: MODEL_ENDPOINT_INSECURE } }
          if (channel === 'llm:discover-models') return { success: false, reason: 'network', failure: { code: MODEL_ENDPOINT_INSECURE } }
          return null
        }
      }
      return null
    }
    return null
  }

  // ---- messages ----
  async function handleMessage(message: HostInboundMessage | string, ...rest: unknown[]): Promise<unknown> {
    let eventName: string
    let args: unknown[]
    if (typeof message === 'string') {
      eventName = message
      args = rest
    } else if (message && typeof message === 'object' && typeof (message as HostInboundMessage).eventName === 'string') {
      eventName = message.eventName
      const rawArgs = message.args
      args = Array.isArray(rawArgs) ? rawArgs : (rawArgs === undefined ? [] : [rawArgs as unknown])
    } else {
      return { ok: false, error: { code: 'INVALID_MESSAGE', message: '消息必须是 { eventName, args } 或事件名字符串' } }
    }

    switch (eventName) {
      case 'ipc:invoke': {
        const id = args[0]
        const channel = args[1]
        const rawArgs = args[2]
        const callArgs = Array.isArray(rawArgs) ? rawArgs : []
        let envelope: IpcResultEnvelope
        try {
          const value = await invokeChannel(channel, callArgs)
          envelope = { id, value: value === undefined ? null : value }
        } catch (error) {
          envelope = { id, error: toWireError(error) }
        }
        deliverResult(envelope)
        return envelope
      }
      case 'ipc:send': {
        const channel = args[0]
        const rawArgs = args[1]
        const callArgs = Array.isArray(rawArgs) ? rawArgs : []
        if (typeof channel !== 'string' || !channel) {
          return { ok: false, error: { code: 'INVALID_CHANNEL', message: 'ipc:send 通道名必须是非空字符串' } }
        }
        const delivered = emitFromRenderer(channel, ...callArgs)
        return { ok: true, channel, delivered }
      }
      case 'ipc:handshake': {
        const clientInfo = args[0] ?? null
        deliverEvent('bridge:ready', buildReadyPayload('handshake', clientInfo))
        return { ok: true, event: 'bridge:ready', reason: 'handshake' }
      }
      case 'saf:response': {
        const outcome = handleSafResponse(args[0])
        return { ok: outcome.ok, matched: outcome.matched }
      }
      case 'update:response': {
        const outcome = handleUpdateResponse(args[0])
        return { ok: outcome.ok, matched: outcome.matched }
      }
      case 'update:hello': {
        updateBridgeState.hello++
        return { ok: true }
      }
      case 'notify:response': {
        const outcome = handleNotifyResponse(args[0])
        return { ok: outcome.ok, matched: outcome.matched }
      }
      case 'notify:action': {
        const outcome = handleNotifyAction(args[0])
        return { ok: outcome.ok, recorded: outcome.recorded }
      }
      case 'open-external:response': {
        const outcome = handleOpenExternalResponse(args[0])
        return { ok: outcome.ok, matched: outcome.matched }
      }
      case 'ipc:result':
      case 'ipc:event':
        return { ok: false, error: { code: 'UNSUPPORTED_DIRECTION', message: `${eventName} 是宿主→渲染端消息，由 transport 发出` } }
      default:
        return { ok: false, error: { code: 'UNKNOWN_MESSAGE', message: `未知桥接消息: ${eventName}` } }
    }
  }

  // ---- close ----
  async function close(): Promise<void> {
    if (closed) return
    const t0 = performance.now()
    closed = true
    for (const [requestId, pending] of safPending) {
      clearTimeout(pending.timer)
      pending.resolve({ requestId, ok: false, error: { code: 'SAF_RUNTIME_CLOSED', message: 'host runtime closed before SAF response' } })
    }
    safPending.clear()
    safState.pending = 0
    for (const pending of updatePending.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: { code: 'UPDATE_BRIDGE_CLOSED', message: 'host runtime closed before native update response' } })
    }
    updatePending.clear()
    for (const pending of notifyPending.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: { code: 'NOTIFY_BRIDGE_CLOSED', message: 'host runtime closed before native notification response' } })
    }
    notifyPending.clear()
    for (const pending of openExternalPending.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: { code: 'OPEN_EXTERNAL_BRIDGE_CLOSED', message: 'host runtime closed before native external link response' } })
    }
    openExternalPending.clear()
    try { slowLogDispose?.() } catch (error) { hostErrors.push({ where: 'slowLogDispose', message: errorText(error), at: Date.now() }) }
    slowLogDispose = null
    slowCallLogInstalled = false
    try { restoreFetchPolicy?.() } catch { /* ignore */ }
    restoreFetchPolicy = null
    activeKeystore = null
    resetModelCredentialCrypto()
    try { closeProjectDatabase() } catch (error) { hostErrors.push({ where: 'closeProjectDatabase', message: errorText(error), at: Date.now() }) }
    try { projectAccess.invalidateCurrentSession() } catch { /* ignore */ }
    projectState = emptyProjectState()
    for (const win of BrowserWindow.getAllWindows()) {
      try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore */ }
    }
    activeWindow = null
    try { setSender(null) } catch { /* ignore */ }
    try { installWritingStatsLedger(null) } catch { /* ignore */ }
    if (trackerInstalled) {
      for (const channel of [...channelCatalog.keys()]) {
        try { ipcMain.removeHandler(channel) } catch { /* ignore */ }
      }
    }
    channelCatalog.clear()
    trackerInstalled = false
    try { ipcMain.removeAllListeners() } catch { /* ignore */ }
    try { app.removeAllListeners() } catch { /* ignore */ }
    timings.closeMs = roundMs(performance.now() - t0)
    started = false
    if (activeRuntime === runtime) activeRuntime = null
  }

  function queueDialogResult(kind: 'open' | 'save' | 'messageBox' | 'pickFiles' | 'pickDirectory' | 'saveFile', value: unknown): void {
    const queueKind: DialogQueueKind = kind === 'open' ? 'pickFiles' : kind === 'save' ? 'saveFile' : kind
    dialogQueues[queueKind].push(value)
  }

  function clearDialogQueue(kind?: 'open' | 'save' | 'messageBox' | 'pickFiles' | 'pickDirectory' | 'saveFile'): void {
    if (kind === undefined) {
      for (const key of Object.keys(dialogQueues) as DialogQueueKind[]) dialogQueues[key].length = 0
      return
    }
    const queueKind: DialogQueueKind = kind === 'open' ? 'pickFiles' : kind === 'save' ? 'saveFile' : kind
    dialogQueues[queueKind].length = 0
  }

  const runtime: HostRuntime = {
    dataDir,
    get started() { return started },
    get closed() { return closed },
    router,
    start,
    close,
    handleMessage,
    invoke(channel: string, ...args: unknown[]) {
      return invokeChannel(channel, args)
    },
    invokeFromRenderer(channel: string, ...args: unknown[]) {
      return invokeChannel(channel, args)
    },
    emit(channel: string, ...args: unknown[]) {
      return emitFromRenderer(channel, ...args)
    },
    createProject,
    openProject,
    closeProject,
    requestQuit() {
      app.quit()
    },
    dispatchNotification(target: number | object, event: 'click' | 'close' | 'show' | 'reply' | 'action' | 'failed', ...args: unknown[]) {
      return dispatchNotificationEvent(target as never, event as never, ...args)
    },
    queueDialogResult,
    clearDialogQueue,
    safRequest: requestSaf,
    handleSafResponse,
    notifyRequest: requestNativeNotify,
    handleNotifyResponse,
    handleNotifyAction,
    getPaths,
    getInfo,
    getDiagnostics,
    getShimWarnings,
    clearShimWarnings,
  }

  return runtime
}

export { HOST_BRIDGE_PROTOCOL, HOST_BRIDGE_VERSION }
