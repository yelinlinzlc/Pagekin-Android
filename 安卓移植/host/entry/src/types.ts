import type { IpcMain, ShimWarning } from 'electron'
import type { HostKeystoreHooks } from './keystore'
import type { WritingLanguage } from '../../../../src/shared/writing-language'

export const HOST_BRIDGE_PROTOCOL = 1
export const HOST_BRIDGE_VERSION = '0.2.0'

export type ChannelKind = 'upstream-controller' | 'test-adapter'

export interface ChannelCatalogEntry {
  channel: string
  kind: ChannelKind
}

export interface WireErrorShape {
  message: string
  code: string
  remoteName?: string
  data?: unknown
}

export interface IpcResultEnvelope {
  id: unknown
  value?: unknown
  error?: WireErrorShape
}

/** P1-2 compatible web → node message shape (`nodejs.send({ eventName, args })`). */
export interface HostInboundMessage {
  eventName: string
  args?: unknown[]
}

/**
 * Transport for host → web messages.
 * - `sendToRenderer(channel, payload)`: semantic event callback (`ipc:event` payload is `{ channel, payload }`).
 * - `postMessage(eventName, payload)`: raw Capacitor-style `channel.post(eventName, payload)`; when present it is
 *   used for everything (`ipc:event`, `ipc:result`, `bridge:ready`), which is the exact P1-2 wire format.
 * - `sendResult(result)`: optional result sink when neither `postMessage` nor `sendResult` exists; otherwise
 *   `handleMessage()` resolves to the `ipc:result` envelope for the caller to deliver.
 */
export interface HostTransportObject {
  sendToRenderer?: (channel: string, payload: unknown) => void
  postMessage?: (eventName: string, ...args: unknown[]) => void
  post?: (eventName: string, ...args: unknown[]) => void
  sendResult?: (result: IpcResultEnvelope) => void
}

export type HostTransport = HostTransportObject | ((channel: string, payload: unknown) => void)

export interface CreateProjectInput {
  name?: string
  genre?: string
  targetAudience?: string
  writingLanguage?: WritingLanguage
  /** Parent directory that will contain the new project directory. Defaults to `<dataDir>/projects`. */
  parentDir?: string
}

export interface ProjectCreateResult {
  success: true
  projectId: string
  projectPath: string
  databasePath: string
  admission: { sealedRootCount: number }
  timings: {
    createDatabaseMs: number
    initDatabaseMs: number
    totalMs: number
  }
}

export interface ProjectOpenResult {
  success: true
  projectId: string
  projectPath: string
  admission: { sealedRootCount: number }
  timingMs: number
}

export interface HostRuntimeOptions {
  /** App-private data root (simulates `app.datadir()`); local tests pass a temp directory. */
  dataDir: string
  transport?: HostTransport
  locale?: string
  version?: string
  isPackaged?: boolean
  appName?: string
  /** Renderer URL compared by upstream `startup-controller` sender trust checks. Default `https://localhost/`. */
  rendererUrl?: string
  /** Overrides `<dataDir>/legacy-source` passed to upstream global data migration as legacy source root. */
  legacySourceDir?: string
  /** Overrides upstream canonical global data target (`AI_NOVEL_APP_DATA_HOME`). */
  canonicalTargetDir?: string
  /** Project parent directory for `createProject()`. Defaults to `<dataDir>/projects`. */
  projectsDir?: string
  /**
   * Keystore hooks for `safeStorage`. P2-12 T1 fail-closed: when omitted, safeStorage is unavailable unless
   * `allowTestKeystore` is true or `PAGEKIN_ALLOW_TEST_KEYSTORE=1` (local tests/smoke only). Production device
   * entry injects a real Android Keystore-backed keystore or leaves it unavailable.
   */
  keystore?: HostKeystoreHooks
  /** Explicit local-test switch: inject the deterministic public-seed test keystore when `keystore` is omitted. */
  allowTestKeystore?: boolean
  /** Explicit switch: register the 22 `host:*` test/adaptation channels (default: only when PAGEKIN_TEST_CHANNELS=1). */
  testChannels?: boolean
  /** P2-12: enable the WebView↔native update broker (Android device entry). Disabled by default for local tests. */
  update?: HostUpdateOptions
  /** P2-13: enable the WebView↔native stage notification broker (Android device entry). Disabled by default for local tests. */
  notify?: HostNotifyOptions
  /** Enable the WebView↔native external-link broker (`host:open-external-request` → PagekinPlatform.openExternalUrl). */
  externalLinks?: HostExternalLinksOptions
  /** P2-13: app identity passed from native boot config (bridge-shim env → Node entry → runtime). */
  appInfo?: HostAppInfo
  /** P2-13: Android app cache dir (`/data/data/<pkg>/cache`); only `<cacheDir>/updates` is counted/cleared. */
  cacheDir?: string
  /**
   * P2-5a dialog hooks (caller-supplied `pickFiles` / `pickDirectory` / `saveFile` / `showMessageBox`).
   * Resolution order for every shim dialog call: FIFO preset queue (`queueDialogResult`) → caller hook → SAF hook
   * (when `saf.enabled`) → safe fallback (canceled / cancelId). On Android the device entry passes `saf.enabled`
   * so unmocked dialogs are answered by the real system DocumentsUI through the WebView↔native bridge.
   */
  dialogs?: HostDialogHooks
  /**
   * P2-11 real SAF bridge (host → WebView `host:saf-request` → Capacitor PagekinPlatform → `saf:response`).
   * Disabled by default so local tests/smoke keep the deterministic preset/hook/fallback behavior.
   */
  saf?: HostSafOptions
  /** Report shim warnings to console (default false; warnings remain available through diagnostics). */
  consoleWarnings?: boolean
  /** Called after upstream `app.quit()` finishes or `app.exit(code)` is invoked. */
  onQuit?: (code: number, kind: 'quit' | 'exit') => void
}

export interface HostUpdateOptions {
  /** Enables `host:update-request` → WebView bridge-shim → PagekinPlatform update methods. */
  enabled?: boolean
}

export interface HostNotifyOptions {
  /** Enables `host:notify-request` → WebView bridge-shim → PagekinPlatform.showStageNotification. */
  enabled?: boolean
}

export interface HostExternalLinksOptions {
  /** Enables `host:open-external-request` → WebView bridge-shim → PagekinPlatform.openExternalUrl (system browser). */
  enabled?: boolean
}

export interface HostAppInfo {
  versionName?: string
  versionCode?: number
  channel?: string
}

export interface HostNotifyBridgeState {
  enabled: boolean
  requests: number
  responses: number
  ok: number
  errors: number
  timeouts: number
  lateResponses: number
  delivered: number
  denied: number
  fallback: number
  lastAction: string | null
  lastError: string | null
  lastDeniedReason: string | null
  lastResult: unknown
}

export interface HostNotificationActionRecord {
  action?: string
  notificationKey?: string | null
  notificationId?: number | null
  runId?: string | null
  chapterNumber?: number | null
  route?: unknown
  channelId?: string | null
  title?: string | null
  at?: number | null
  deliveryId?: string | null
  source?: string | null
  receivedAt: number
}

export interface HostPaths {
  dataDir: string
  appData: string
  userData: string
  legacySourceDir: string
  canonicalTargetDir: string | null
  velaHome: string | null
  globalConfigPath: string | null
  projectsDir: string
  /** ARM64-01: app-private temp dir (LOCALAPPDATA/TMPDIR/TEMP/TMP point here on Android). */
  tmpDir: string
}

export interface ProjectDiagnostics {
  open: boolean
  projectId: string | null
  projectPath: string | null
  databasePath: string | null
  schemaVersion: number | null
  userVersion: number | null
  tableCount: number | null
  journalMode: string | null
}

export interface HostTimings {
  startMs: number | null
  globalMigrationMs: number | null
  controllerRegisterMs: number | null
  windowSetupMs: number | null
  lastProjectCreateMs: number | null
  lastProjectMigrationMs: number | null
  lastProjectInitMs: number | null
  lastProjectOpenMs: number | null
  closeMs: number | null
}

export interface HostDiagnostics {
  node: string
  platform: string
  sqliteVersion: string | null
  started: boolean
  closed: boolean
  dataDir: string
  paths: HostPaths
  globalGeneration: string | null
  blockedCode: string | null
  project: ProjectDiagnostics
  channels: {
    total: number
    upstream: number
    test: number
    upstreamChannels: string[]
    testChannels: string[]
  }
  timings: HostTimings
  quitCalls: Array<{ kind: 'quit' | 'exit'; code: number }>
  openExternalCalls: Array<{ url: string; at: number }>
  openExternalBridge: {
    enabled: boolean
    requests: number
    ok: number
    errors: number
    timeouts: number
    lateResponses: number
    lastUrl: string | null
    lastError: string | null
  }
  notifications: Array<{
    id: number
    title: string
    body: string
    silent?: boolean
    at: number
    channel?: string | null
    kind?: string | null
    route?: unknown
    routeInferred?: boolean
    runId?: string | null
    chapterNumber?: number | null
    actions?: Array<{ id: string; label?: string }>
    delivered?: boolean | null
    native?: Record<string, unknown> | null
  }>
  notifyBridge: HostNotifyBridgeState
  notifyActions: HostNotificationActionRecord[]
  dialogCalls: Array<{ kind: string; at: number }>
  safeStorage: { available: boolean; backend: string | null; real?: boolean; source?: string }
  /** P2-14 (M-06): models.json apiKey at-rest encryption diagnostics (no keys/ciphertext recorded). */
  modelCredentials: {
    keystoreAvailable: boolean
    encryptedKeys: number
    legacyPlaintextKeys: number
    migrated: boolean
    decryptFailures: number
    writeBlocked: number
    lastError: string | null
  }
  httpProxyCompat: 'native' | 'polyfilled'
  windowCount: number
  slowCallLogInstalled: boolean
  outgoingEvents: Array<{ channel: string; payload: unknown; at: number }>
  hostErrors: Array<{ where: string; message: string; at: number }>
  transportErrors: Array<{ kind: string; channel: string; message: string; at: number }>
  shimWarnings: ShimWarning[]
  saf: HostSafState
  updateBridge: {
    requests: number
    responses: number
    ok: number
    errors: number
    timeouts: number
    lateResponses: number
    lastAction: string | null
    lastError: string | null
    hello: number
  }
}

export interface HostRuntimeInfo {
  ok: true
  protocol: number
  version: string
  node: string
  platform: string
  arch: string
  dataDir: string
  pid: number
  bootAt: number
  globalGeneration: string | null
  blockedCode: string | null
  channels: { total: number; upstream: number; test: number; upstreamChannels: string[]; testChannels: string[] }
  schemaVersion: number
  timings: HostTimings
  paths: HostPaths
}

export interface HostRouter {
  ipcMain: IpcMain
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  listChannels(): string[]
  hasChannel(channel: string): boolean
  getChannelCatalog(): ChannelCatalogEntry[]
}

/** Context passed to the test/adaptation channel module (all channels here are marked `test-adapter`). */
export interface TestChannelContext {
  info(): HostRuntimeInfo
  diagnostics(): HostDiagnostics
  createProject(input: CreateProjectInput): ProjectCreateResult
  openProject(projectPath: string): ProjectOpenResult
  closeProject(): void
  queueDialogResult(kind: DialogQueueKind, value: unknown): void
  /** P2-11: raw host→WebView→native SAF request (used by `host:saf-probe`). */
  safRequest(action: SafNativeAction, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<SafNativeResponse>
  /** P2-13: raw host→WebView→native notification request (used by `host:notify-probe`). */
  notifyRequest(action: NotifyNativeAction, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<NotifyNativeResponse>
}

export type NotifyNativeAction = 'show' | 'cancel' | 'get-status'

export interface NotifyNativeError {
  code: string
  message?: string
}

export interface NotifyNativeResponse {
  requestId?: string
  ok: boolean
  result?: unknown
  error?: NotifyNativeError
}

export type DialogQueueKind = 'pickFiles' | 'pickDirectory' | 'saveFile' | 'messageBox'

/** Caller-supplied dialog hook. May be async; receives the raw Electron dialog options and the dialog kind. */
export type HostDialogHook = (options: unknown, kind: DialogQueueKind) => unknown

export interface HostDialogHooks {
  pickFiles?: HostDialogHook
  pickDirectory?: HostDialogHook
  saveFile?: HostDialogHook
  showMessageBox?: HostDialogHook
}

// ---- P2-11 SAF bridge ----
export type SafNativeAction =
  | 'pickFiles'
  | 'pickDirectory'
  | 'saveFile'
  | 'writeTreeFile'
  | 'createTreeDirectory'
  | 'writeUriFile'
  | 'getSafState'

export interface SafNativeError {
  code: string
  message?: string
}

/** Raw answer delivered by the WebView (`saf:response` message) for one `host:saf-request`. */
export interface SafNativeResponse {
  requestId?: string
  ok: boolean
  result?: unknown
  error?: SafNativeError
}

export interface HostSafOptions {
  /** Enables the real SAF dialog hooks + response broker (Android device entry only). */
  enabled?: boolean
  /** Timeout for interactive picker actions (user is inside DocumentsUI). Default 180000 ms. */
  pickerTimeoutMs?: number
  /** Timeout for host↔WebView↔native mirroring actions (tree writes / mkdir). Default 30000 ms. */
  opTimeoutMs?: number
  /** Bounds forwarded to native `pickDirectory` staging copy. */
  copyMaxFiles?: number
  copyMaxBytes?: number
  copyMaxDepth?: number
}

export interface HostSafState {
  enabled: boolean
  requests: number
  responses: number
  ok: number
  canceled: number
  errors: number
  timeouts: number
  lateResponses: number
  pending: number
  lastAction: string | null
  lastAt: number | null
  lastError: string | null
  lastPick: Record<string, unknown> | null
  grants: Array<{ grantId: string; kind: string; treeUri?: string; rootPath?: string; displayName?: string; at: number }>
  saves: Array<{ stagingPath: string; uri: string; name: string; at: number }>
}

export interface HostRuntime {
  readonly dataDir: string
  readonly started: boolean
  readonly closed: boolean
  readonly router: HostRouter
  start(): Promise<HostRuntimeInfo>
  close(): Promise<void>
  /** Handles P1-2 bridge messages (`ipc:invoke` / `ipc:send` / `ipc:handshake`); never rejects. */
  handleMessage(message: HostInboundMessage | string, ...rest: unknown[]): Promise<unknown>
  /** Direct in-process invoke of a registered channel (rejects on failure). */
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  invokeFromRenderer(channel: string, ...args: unknown[]): Promise<unknown>
  emit(channel: string, ...args: unknown[]): boolean
  createProject(input?: CreateProjectInput): ProjectCreateResult
  openProject(projectPath: string): ProjectOpenResult
  closeProject(): void
  requestQuit(): void
  dispatchNotification(target: number | object, event: 'click' | 'close' | 'show' | 'reply' | 'action' | 'failed', ...args: unknown[]): boolean
  queueDialogResult(kind: 'open' | 'save' | 'messageBox' | 'pickFiles' | 'pickDirectory' | 'saveFile', value: unknown): void
  clearDialogQueue(kind?: 'open' | 'save' | 'messageBox' | 'pickFiles' | 'pickDirectory' | 'saveFile'): void
  /** P2-11: send a raw SAF request to the WebView/native plugin and await its `saf:response`. */
  safRequest(action: SafNativeAction, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<SafNativeResponse>
  /** P2-11: resolve a pending SAF request from a `saf:response` message (called by `handleMessage`). */
  handleSafResponse(payload: unknown): { ok: boolean; matched: boolean }
  /** P2-13: raw host→WebView→native notification request (bridge `host:notify-request`). */
  notifyRequest(action: NotifyNativeAction, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<NotifyNativeResponse>
  /** P2-13: resolve a pending notification request from a `notify:response` message. */
  handleNotifyResponse(payload: unknown): { ok: boolean; matched: boolean }
  /** P2-13: record a native click/stop action forwarded by bridge-shim (`notify:action`). */
  handleNotifyAction(payload: unknown): { ok: boolean; recorded: boolean }
  getPaths(): HostPaths
  getInfo(): HostRuntimeInfo
  getDiagnostics(): HostDiagnostics
  getShimWarnings(): ShimWarning[]
  clearShimWarnings(): void
}
