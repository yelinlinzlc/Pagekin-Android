// Public types for @pagekin/electron-shim.
// Only types live here; runtime code is in core.ts.
import type { EventEmitter } from 'node:events'

export type HostPlatform = NodeJS.Platform | 'android' | (string & {})

export interface ShimWarning {
  code: string
  message: string
  at: number
}

export interface FileFilter {
  name: string
  extensions: string[]
}

export type OpenDialogProperty =
  | 'openFile'
  | 'openDirectory'
  | 'multiSelections'
  | 'showHiddenFiles'
  | 'createDirectory'
  | 'promptToCreate'
  | 'noResolveAliases'
  | 'treatPackageAsDirectory'
  | 'dontAddToRecent'
  | (string & {})

export interface OpenDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: FileFilter[]
  properties?: OpenDialogProperty[]
  message?: string
  securityScopedBookmarks?: boolean
  [key: string]: unknown
}

export interface OpenDialogReturnValue {
  canceled: boolean
  filePaths: string[]
  bookmarks?: string[]
}

export interface SaveDialogOptions {
  title?: string
  defaultPath?: string
  buttonLabel?: string
  filters?: FileFilter[]
  properties?: string[]
  message?: string
  nameFieldLabel?: string
  showsTagField?: boolean
  securityScopedBookmarks?: boolean
  [key: string]: unknown
}

export interface SaveDialogReturnValue {
  canceled: boolean
  filePath: string
  bookmark?: string
}

export interface MessageBoxOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning' | (string & {})
  buttons?: string[]
  defaultId?: number
  cancelId?: number
  title?: string
  message?: string
  detail?: string
  checkboxLabel?: string
  checkboxChecked?: boolean
  noLink?: boolean
  normalizeAccessKeys?: boolean
  [key: string]: unknown
}

export interface MessageBoxReturnValue {
  response: number
  checkboxChecked: boolean
}

export interface BrowserWindowConstructorOptions {
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
  title?: string
  icon?: string
  frame?: boolean
  show?: boolean
  backgroundColor?: string
  webPreferences?: Record<string, unknown>
  [key: string]: unknown
}

export interface WindowOpenHandlerDetails {
  url: string
  frameName?: string
  disposition?: string
  features?: string
  referrer?: { url: string; policy: string }
  postBody?: { data: unknown[]; contentType?: string }
}

export type WindowOpenHandlerResponse =
  | { action: 'allow'; overrideBrowserWindowOptions?: BrowserWindowConstructorOptions; outlivesOpener?: boolean }
  | { action: 'deny' }

export type WindowOpenHandler = (details: WindowOpenHandlerDetails) => WindowOpenHandlerResponse

export interface NativeImageResizeOptions {
  width?: number
  height?: number
  quality?: 'good' | 'better' | 'best' | (string & {})
}

export interface NativeImageSize {
  width: number
  height: number
}

export interface NotificationConstructorOptions {
  title?: string
  subtitle?: string
  body?: string
  silent?: boolean
  icon?: string
  hasReply?: boolean
  timeoutType?: 'default' | 'never' | (string & {})
  replyPlaceholder?: string
  sound?: string
  urgency?: 'normal' | 'critical' | 'low' | (string & {})
  actions?: Array<{ type: 'button'; text: string }>
  closeButtonText?: string
  toastXml?: string
  [key: string]: unknown
}

export type NotificationEventName = 'show' | 'click' | 'close' | 'reply' | 'action' | 'failed'

export interface NotificationLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  once?(event: string, listener: (...args: unknown[]) => void): unknown
  emit?(event: string, ...args: unknown[]): boolean
}

/** Payload handed to `host.notify(payload)` when `new Notification(...).show()` runs. */
export interface NotificationPayload {
  id: number
  title: string
  body: string
  silent: boolean
  icon?: string
  options: NotificationConstructorOptions
  /**
   * The live shim instance. Host bridges should keep it (or its numeric `id`) and call
   * `dispatchNotificationEvent(id, 'click' | 'close')` when Android reports an interaction.
   */
  notification: NotificationLike
}

export interface MenuItemConstructorOptions {
  id?: string
  label?: string
  type?: string
  role?: string
  submenu?: MenuItemConstructorOptions[] | unknown
  click?: (...args: unknown[]) => void
  [key: string]: unknown
}

/** Host-side platform capabilities. Every field is optional except `dataDir` and defaults. */
export interface HostEnvironment {
  /** App-private data root (Android: `context.filesDir`). `userData`/`appData` default to this directory. */
  dataDir: string
  /** Logical platform reported by the shim. Does NOT mutate `process.platform`. */
  platform: HostPlatform
  version: string
  locale: string
  isPackaged: boolean
  appName: string
  /** Optional app root returned by `app.getAppPath()`. */
  appPath?: string
  homeDir?: string
  tmpDir?: string
  /** Per-name overrides for `app.getPath(name)`; `app.setPath()` takes precedence. */
  paths: Record<string, string | undefined>

  // ---- renderer / window ----
  /** Receives `webContents.send(channel, ...args)`. P2-2 should post `ipc:event { channel, payload }`. */
  sendToRenderer?: (channel: string, ...args: unknown[]) => void

  // ---- shell ----
  openExternal?: (url: string, options?: Record<string, unknown>) => unknown

  // ---- dialog (async; may return a Promise or a plain value) ----
  pickFiles?: (options: OpenDialogOptions) => unknown
  pickDirectory?: (options: OpenDialogOptions) => unknown
  saveFile?: (options: SaveDialogOptions) => unknown
  showMessageBox?: (options: MessageBoxOptions) => unknown

  // ---- dialog (sync variants) ----
  pickFilesSync?: (options: OpenDialogOptions) => unknown
  pickDirectorySync?: (options: OpenDialogOptions) => unknown
  saveFileSync?: (options: SaveDialogOptions) => unknown
  showMessageBoxSync?: (options: MessageBoxOptions) => unknown

  // ---- notifications ----
  notify?: (payload: NotificationPayload) => unknown
  notificationSupported?: boolean

  // ---- safeStorage (synchronous, Keystore-backed on Android) ----
  keystoreEncrypt?: (plainText: string) => Buffer | Uint8Array | string
  keystoreDecrypt?: (encrypted: Buffer) => string
  keystoreAvailable?: boolean
  keystoreBackend?: string
  /** Development-only plaintext-ish fallback. Default: allowed only when `NODE_ENV === 'test'`. */
  allowInsecureSafeStorageFallback?: boolean

  // ---- app lifecycle ----
  requestSingleInstanceLock?: (additionalData?: Record<string, unknown>) => boolean
  quit?: (code?: number) => void
  exit?: (code?: number) => void

  // ---- diagnostics ----
  /** Mirror recorded warnings to `console.warn` (default: true unless `NODE_ENV === 'test'`). */
  consoleWarnings?: boolean
  onWarning?: (warning: ShimWarning) => void
}

export type ConfigureHostOptions = Partial<HostEnvironment>

export interface WebFrameMainLike {
  url: string
  routingId?: number
  frameTreeNodeId?: number
  processId?: number
  [key: string]: unknown
}

export type IpcMainListener = (event: IpcMainEvent, ...args: any[]) => void
export type IpcMainInvokeListener = (event: IpcMainInvokeEvent, ...args: any[]) => unknown

export interface IpcMainEvent {
  readonly sender: WebContents
  readonly senderFrame: WebFrameMainLike | null
  readonly ports: unknown[]
  readonly frameId?: number
  readonly processId?: number
  returnValue: unknown
  defaultPrevented: boolean
  preventDefault(): void
  reply?(channel: string, ...args: unknown[]): void
}

export interface IpcMainInvokeEvent {
  readonly sender: WebContents
  readonly senderFrame: WebFrameMainLike | null
  readonly ports: unknown[]
}

export interface WebContents extends EventEmitter {
  readonly id: number
  readonly mainFrame: WebFrameMainLike
  send(channel: string, ...args: unknown[]): void
  isDestroyed(): boolean
  isCrashed(): boolean
  isLoadingMainFrame(): boolean
  isLoading(): boolean
  getURL(): string
  setWindowOpenHandler(handler: WindowOpenHandler): void
  destroy(): void
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  openDevTools(options?: unknown): void
  closeDevTools(): void
  reload(): void
  /** Non-Electron helper: simulate a renderer `window.open()` request through the registered handler. */
  requestWindowOpen(url: string, details?: Partial<WindowOpenHandlerDetails>): WindowOpenHandlerResponse
  /** Non-Electron helper: emit `will-navigate` (cancellable) and, if not prevented, `did-navigate`. */
  simulateNavigation(url: string): { prevented: boolean; url: string }
  /** Non-Electron helper: mark the renderer crashed and emit `render-process-gone`. */
  simulateCrash(reason?: string): void
}

export interface IpcMain {
  handle(channel: string, listener: IpcMainInvokeListener): void
  handleOnce(channel: string, listener: IpcMainInvokeListener): void
  on(channel: string, listener: IpcMainListener): this
  once(channel: string, listener: IpcMainListener): this
  off(channel: string, listener: IpcMainListener): this
  removeListener(channel: string, listener: IpcMainListener): this
  removeAllListeners(channel?: string): this
  removeHandler(channel: string): void
}

export type IpcHandlerMap = Record<string, IpcMainInvokeListener>

export interface IpcRouterLike {
  channels: IpcHandlerMap
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend(): string
}

export interface CompressedAvatarResult {
  bytes: Buffer
  extension: 'png' | 'jpg' | 'jpeg' | 'webp'
}
