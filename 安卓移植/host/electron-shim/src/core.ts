// Core implementation of @pagekin/electron-shim.
//
// All mutable state lives in a single runtime object stored on `globalThis[Symbol.for(...)]`.
// This keeps multiple copies of the shim (ESM bundle, CJS require, esbuild-inlined alias bundle,
// node_modules/electron shim) sharing one host configuration, one ipcMain registry and one window list.
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  BrowserWindowConstructorOptions,
  ConfigureHostOptions,
  FileFilter,
  HostEnvironment,
  HostPlatform,
  IpcHandlerMap,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  IpcMainInvokeListener,
  IpcMainListener,
  IpcRouterLike,
  MessageBoxOptions,
  MessageBoxReturnValue,
  NativeImageResizeOptions,
  NativeImageSize,
  NotificationConstructorOptions,
  NotificationEventName,
  NotificationPayload,
  OpenDialogOptions,
  OpenDialogReturnValue,
  SaveDialogOptions,
  SaveDialogReturnValue,
  ShimWarning,
  WebContents,
  WebFrameMainLike,
  WindowOpenHandler,
  WindowOpenHandlerDetails,
  WindowOpenHandlerResponse,
} from './types'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const RUNTIME_KEY = Symbol.for('pagekin.electron-shim.runtime.v1')
export const INSECURE_SAFE_STORAGE_PREFIX = 'shim-insecure-v1:'
export const DEFAULT_APP_VERSION = '1.5.6'
export const DEFAULT_APP_LOCALE = 'zh-CN'

const KNOWN_PATHS = [
  'home', 'appData', 'userData', 'sessionData', 'temp', 'exe', 'module',
  'desktop', 'documents', 'downloads', 'music', 'pictures', 'videos', 'recent', 'logs', 'crashDumps',
] as const
type KnownPathName = (typeof KNOWN_PATHS)[number]
const KNOWN_PATH_SET = new Set<string>(KNOWN_PATHS)
const ENSURED_DIR_PATHS = new Set<string>(['appData', 'userData', 'logs', 'temp'])

const CORE_HOST_KEYS = new Set(['dataDir', 'platform', 'version', 'locale', 'isPackaged', 'appName'])
const OPTIONAL_HOST_KEYS = new Set([
  'appPath', 'homeDir', 'tmpDir', 'sendToRenderer', 'openExternal',
  'pickFiles', 'pickDirectory', 'saveFile', 'showMessageBox',
  'pickFilesSync', 'pickDirectorySync', 'saveFileSync', 'showMessageBoxSync',
  'notify', 'notificationSupported', 'keystoreEncrypt', 'keystoreDecrypt', 'keystoreAvailable',
  'keystoreBackend', 'allowInsecureSafeStorageFallback', 'requestSingleInstanceLock', 'quit', 'exit',
  'consoleWarnings', 'onWarning',
])

export type SyncDialogKind = 'open' | 'save' | 'messageBox'

type AppEventLike = { defaultPrevented: boolean; preventDefault(): void }
type QuitCall = { kind: 'quit' | 'exit'; code: number }

function createAppEvent(): AppEventLike {
  const event: AppEventLike = {
    defaultPrevented: false,
    preventDefault() { event.defaultPrevented = true },
  }
  return event
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return Boolean(value) && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { then?: unknown }).then === 'function'
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function normalizeSwitchName(name: string): string {
  return String(name).replace(/^-+/, '')
}

function cloneDialogOptions(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw }
  if (Array.isArray(raw.filters)) {
    out.filters = raw.filters.map((filter) => {
      const f = (filter ?? {}) as FileFilter
      return { ...f, extensions: Array.isArray(f.extensions) ? [...f.extensions] : f.extensions }
    })
  }
  if (Array.isArray(raw.properties)) out.properties = [...raw.properties]
  return out
}

function isWindowLike(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { isDestroyed?: unknown; webContents?: unknown }
  return typeof candidate.isDestroyed === 'function' && 'webContents' in candidate
}

function dialogOptionsFromArgs(args: unknown[]): Record<string, unknown> {
  let raw: unknown
  if (args.length >= 2 && (args[0] === null || args[0] === undefined || isWindowLike(args[0]))) raw = args[1]
  else raw = args[0]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return cloneDialogOptions(raw as Record<string, unknown>)
}

function splitDevicePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

/** Normalizes whatever `host.pickFiles/pickDirectory` returned into Electron's OpenDialogReturnValue shape. */
export function normalizeOpenDialogResult(value: unknown): OpenDialogReturnValue {
  if (value === null || value === undefined || value === false || value === true) return { canceled: true, filePaths: [] }
  if (typeof value === 'string') return value.length > 0 ? { canceled: false, filePaths: [value] } : { canceled: true, filePaths: [] }
  if (Array.isArray(value)) {
    const paths = splitDevicePaths(value)
    return paths.length > 0 ? { canceled: false, filePaths: paths } : { canceled: true, filePaths: [] }
  }
  if (typeof value === 'object') {
    const obj = value as { canceled?: unknown; filePaths?: unknown; filePath?: unknown }
    if (obj.canceled === true) return { canceled: true, filePaths: [] }
    let paths = splitDevicePaths(obj.filePaths)
    if (paths.length === 0 && typeof obj.filePath === 'string' && obj.filePath.length > 0) paths = [obj.filePath]
    return paths.length > 0 ? { canceled: false, filePaths: paths } : { canceled: true, filePaths: [] }
  }
  return { canceled: true, filePaths: [] }
}

/** Normalizes whatever `host.saveFile` returned into Electron's SaveDialogReturnValue shape. */
export function normalizeSaveDialogResult(value: unknown): SaveDialogReturnValue {
  if (value === null || value === undefined || typeof value === 'boolean') return { canceled: true, filePath: '' }
  if (typeof value === 'string') return value.length > 0 ? { canceled: false, filePath: value } : { canceled: true, filePath: '' }
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item.length > 0)
    return first ? { canceled: false, filePath: first } : { canceled: true, filePath: '' }
  }
  if (typeof value === 'object') {
    const obj = value as { canceled?: unknown; filePath?: unknown; filePaths?: unknown }
    if (obj.canceled === true) return { canceled: true, filePath: '' }
    let filePath = typeof obj.filePath === 'string' ? obj.filePath : ''
    if (!filePath && Array.isArray(obj.filePaths)) filePath = splitDevicePaths(obj.filePaths)[0] ?? ''
    return filePath.length > 0 ? { canceled: false, filePath } : { canceled: true, filePath: '' }
  }
  return { canceled: true, filePath: '' }
}

function defaultMessageBoxResponse(options: Record<string, unknown>): number {
  if (typeof options.cancelId === 'number' && Number.isFinite(options.cancelId)) return options.cancelId
  if (typeof options.defaultId === 'number' && Number.isFinite(options.defaultId)) return options.defaultId
  return 0
}

export function normalizeMessageBoxResult(value: unknown, options: Record<string, unknown>): MessageBoxReturnValue {
  if (typeof value === 'number' && Number.isFinite(value)) return { response: value, checkboxChecked: false }
  if (value && typeof value === 'object') {
    const obj = value as { response?: unknown; checkboxChecked?: unknown }
    if (typeof obj.response === 'number' && Number.isFinite(obj.response)) {
      return { response: obj.response, checkboxChecked: obj.checkboxChecked === true }
    }
  }
  return { response: defaultMessageBoxResponse(options), checkboxChecked: options.checkboxChecked === true }
}

// ---------------------------------------------------------------------------
// Image header sniffing (no image codec; gives nativeImage placeholders real dimensions)
// ---------------------------------------------------------------------------

function sniffImageSize(bytes: Uint8Array): NativeImageSize | null {
  // PNG: 8-byte signature + IHDR width/height at offsets 16/20
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    if (width > 0 && height > 0) return { width, height }
  }
  // GIF: logical screen descriptor
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = bytes[6]! | (bytes[7]! << 8)
    const height = bytes[8]! | (bytes[9]! << 8)
    if (width > 0 && height > 0) return { width, height }
  }
  // JPEG: scan markers for SOFn
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue }
      const marker = bytes[i + 1]!
      if (marker === 0xff) { i += 1; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const length = (bytes[i + 2]! << 8) | bytes[i + 3]!
      if (length < 2) break
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof) {
        const height = (bytes[i + 5]! << 8) | bytes[i + 6]!
        const width = (bytes[i + 7]! << 8) | bytes[i + 8]!
        if (width > 0 && height > 0) return { width, height }
        break
      }
      if (marker === 0xda) break
      i += 2 + length
    }
  }
  // WebP (RIFF....WEBP)
  if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (chunk === 'VP8 ') {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L') {
      const b0 = bytes[21]!, b1 = bytes[22]!, b2 = bytes[23]!, b3 = bytes[24]!
      const width = 1 + (((b1 & 0x3f) << 8) | b0)
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8X') {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      if (width > 0 && height > 0) return { width, height }
    }
  }
  return null
}

function computeResize(current: NativeImageSize, width?: number, height?: number): NativeImageSize {
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? Math.round(width) : undefined
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? Math.round(height) : undefined
  if (w !== undefined && h !== undefined) return { width: w, height: h }
  if (w !== undefined) return { width: w, height: Math.max(1, Math.round(current.height * (w / current.width))) }
  if (h !== undefined) return { width: Math.max(1, Math.round(current.width * (h / current.height))), height: h }
  return { width: current.width, height: current.height }
}

// ---------------------------------------------------------------------------
// NativeImage / Menu / Session (pure-ish classes; runtime access via getRuntime())
// ---------------------------------------------------------------------------

export type NativeImageSource =
  | { kind: 'empty' }
  | { kind: 'buffer'; bytes: number }
  | { kind: 'path'; filePath: string }
  | { kind: 'dataURL' }
  | { kind: 'bitmap' }
  | { kind: 'resized'; from: NativeImageSource; origin: 'resize' | 'crop' }
  | { kind: 'thumbnail' }

/**
 * Placeholder NativeImage. It sniffs PNG/JPEG/GIF/WebP headers for real dimensions, but ships no
 * image codec: `toPNG()/toJPEG()/toBitmap()` return an empty Buffer so upstream avatar compression
 * (`electron/services/avatar-image.ts`) falls back to the original bytes instead of corrupting them.
 */
export class NativeImage {
  constructor(
    readonly source: NativeImageSource = { kind: 'empty' },
    readonly size: NativeImageSize | null = null,
    readonly scaleFactor = 1,
  ) {}

  isEmpty(): boolean { return this.size === null }
  getSize(): NativeImageSize { return this.size ? { width: this.size.width, height: this.size.height } : { width: 0, height: 0 } }
  getAspectRatio(): number { return this.size && this.size.height > 0 ? this.size.width / this.size.height : 1 }
  getScaleFactors(): number[] { return [this.scaleFactor] }
  resize(options: NativeImageResizeOptions = {}): NativeImage {
    if (!this.size) return new NativeImage({ kind: 'empty' }, null, this.scaleFactor)
    const next = computeResize(this.size, options.width, options.height)
    return new NativeImage({ kind: 'resized', from: this.source, origin: 'resize' }, next, this.scaleFactor)
  }
  crop(rect: { x?: number; y?: number; width?: number; height?: number }): NativeImage {
    if (!this.size || !rect || typeof rect !== 'object') return new NativeImage({ kind: 'empty' }, null, this.scaleFactor)
    const width = Math.min(this.size.width, Math.max(1, Math.round(Number(rect.width) || this.size.width)))
    const height = Math.min(this.size.height, Math.max(1, Math.round(Number(rect.height) || this.size.height)))
    return new NativeImage({ kind: 'resized', from: this.source, origin: 'crop' }, { width, height }, this.scaleFactor)
  }
  toPNG(_options?: unknown): Buffer {
    getRuntime().warnOnce('nativeImage.no-encoder', 'nativeImage.no-encoder', 'nativeImage.toPNG()/toJPEG(): 垫片不含图像编码器，返回空 Buffer（compressAvatarImage 会保留原图字节）')
    return Buffer.alloc(0)
  }
  toJPEG(_quality: number): Buffer {
    getRuntime().warnOnce('nativeImage.no-encoder', 'nativeImage.no-encoder', 'nativeImage.toPNG()/toJPEG(): 垫片不含图像编码器，返回空 Buffer（compressAvatarImage 会保留原图字节）')
    return Buffer.alloc(0)
  }
  toBitmap(_options?: unknown): Buffer { return Buffer.alloc(0) }
  toDataURL(_options?: unknown): string { return 'data:image/png;base64,' }
  isTemplateImage(): boolean { return this.templateImage }
  setTemplateImage(option: boolean): void { this.templateImage = option === true }
  addRepresentation(_options: unknown): void { /* no-op */ }
  private templateImage = false
}

export interface NativeImageFactory {
  createEmpty(): NativeImage
  createFromPath(filePath: string): NativeImage
  createFromBuffer(buffer: Buffer | Uint8Array, options?: { width?: number; height?: number; scaleFactor?: number }): NativeImage
  createFromDataURL(dataUrl: string): NativeImage
  createFromBitmap(buffer: Buffer | Uint8Array, options: { width: number; height: number; scaleFactor?: number }): NativeImage
  createFromNamedImage(name: string): NativeImage
  createThumbnailFromPath(filePath: string, size: NativeImageSize): Promise<NativeImage>
}

export function createNativeImageFactory(): NativeImageFactory {
  const factory: NativeImageFactory = {
    createEmpty: () => new NativeImage({ kind: 'empty' }, null, 1),
    createFromPath(filePath: string): NativeImage {
      try {
        const data = fs.readFileSync(String(filePath))
        const size = sniffImageSize(data)
        if (!size) return factory.createEmpty()
        return new NativeImage({ kind: 'path', filePath: String(filePath) }, size, 1)
      } catch {
        return factory.createEmpty()
      }
    },
    createFromBuffer(buffer: Buffer | Uint8Array, options?: { width?: number; height?: number; scaleFactor?: number }): NativeImage {
      if (!(buffer instanceof Uint8Array)) return factory.createEmpty()
      const scaleFactor = typeof options?.scaleFactor === 'number' && options.scaleFactor > 0 ? options.scaleFactor : 1
      if (typeof options?.width === 'number' && options.width > 0 && typeof options?.height === 'number' && options.height > 0) {
        return new NativeImage({ kind: 'buffer', bytes: buffer.byteLength }, { width: Math.round(options.width), height: Math.round(options.height) }, scaleFactor)
      }
      const size = sniffImageSize(buffer)
      if (!size) return factory.createEmpty()
      return new NativeImage({ kind: 'buffer', bytes: buffer.byteLength }, size, scaleFactor)
    },
    createFromDataURL(dataUrl: string): NativeImage {
      const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(String(dataUrl))
      if (!match) return factory.createEmpty()
      try {
        const bytes = match[2] ? Buffer.from(match[3]!, 'base64') : Buffer.from(decodeURIComponent(match[3]!), 'utf8')
        const image = factory.createFromBuffer(bytes)
        return image.isEmpty() ? image : new NativeImage({ kind: 'dataURL' }, image.size, image.scaleFactor)
      } catch {
        return factory.createEmpty()
      }
    },
    createFromBitmap(buffer: Buffer | Uint8Array, options: { width: number; height: number; scaleFactor?: number }): NativeImage {
      if (!(buffer instanceof Uint8Array) || !options || !(options.width > 0) || !(options.height > 0)) return factory.createEmpty()
      return new NativeImage({ kind: 'bitmap' }, { width: Math.round(options.width), height: Math.round(options.height) }, options.scaleFactor && options.scaleFactor > 0 ? options.scaleFactor : 1)
    },
    createFromNamedImage(_name: string): NativeImage {
      return factory.createEmpty()
    },
    createThumbnailFromPath(filePath: string, size: NativeImageSize): Promise<NativeImage> {
      try {
        const stat = fs.statSync(String(filePath))
        if (!stat.isFile()) return Promise.resolve(factory.createEmpty())
        const width = size && Number(size.width) > 0 ? Math.round(Number(size.width)) : 0
        const height = size && Number(size.height) > 0 ? Math.round(Number(size.height)) : 0
        return Promise.resolve(width > 0 && height > 0 ? new NativeImage({ kind: 'thumbnail' }, { width, height }, 1) : factory.createEmpty())
      } catch {
        return Promise.resolve(factory.createEmpty())
      }
    },
  }
  return factory
}

export type MenuItemLike = { [key: string]: unknown; id?: string; label?: string; role?: string; submenu?: unknown }

function normalizeMenuItem(item: unknown): MenuItemLike {
  if (!item || typeof item !== 'object') return {}
  return { ...(item as MenuItemLike) }
}

export class Menu {
  readonly items: MenuItemLike[]
  template: MenuItemLike[]

  constructor(template: MenuItemLike[] = []) {
    if (!Array.isArray(template)) throw new TypeError('Menu expects an array of menu items')
    this.template = template
    this.items = template.map(normalizeMenuItem)
  }

  static buildFromTemplate(template: MenuItemLike[]): Menu {
    if (!Array.isArray(template)) throw new TypeError('Menu.buildFromTemplate expects an array')
    const menu = new Menu(template)
    menu.template = template
    return menu
  }

  static setApplicationMenu(menu: Menu | null): void {
    if (menu !== null && menu !== undefined && (typeof menu !== 'object' || !Array.isArray((menu as Menu).items))) {
      throw new TypeError('Menu.setApplicationMenu expects a Menu or null')
    }
    getRuntime().setApplicationMenu(menu ?? null)
  }

  static getApplicationMenu(): Menu | null {
    return getRuntime().getApplicationMenu()
  }

  static sendActionToFirstResponder(action: string): void {
    getRuntime().warnOnce('menu.sendActionToFirstResponder', 'menu.placeholder', `Menu.sendActionToFirstResponder('${String(action)}') 在 Node 宿主为 no-op`)
  }

  append(item: MenuItemLike): void { this.items.push(normalizeMenuItem(item)) }
  insert(pos: number, item: MenuItemLike): void { this.items.splice(pos, 0, normalizeMenuItem(item)) }
  getMenuItemById(id: string): MenuItemLike | null { return this.items.find((item) => item.id === id) ?? null }
  popup(_options?: unknown): void {
    getRuntime().warnOnce('menu.popup', 'menu.placeholder', 'Menu.popup() 在 Node 宿主为 no-op')
  }
  closePopup(): void { /* no-op */ }
}

/** Placeholder Session: records proxy/permission config and warns; Android cannot set a system proxy. */
export class SessionShim {
  proxyConfig: unknown = null
  userAgent: string | null = null
  handlers: Record<string, unknown> = {}

  constructor(readonly name: string) {}

  setProxy(config: unknown): Promise<void> {
    this.proxyConfig = config && typeof config === 'object' ? { ...(config as object) } : null
    getRuntime().warnOnce(`session.${this.name}.setProxy`, 'session.setProxy', 'session.setProxy() 仅记录配置，不设置系统代理；安卓请使用 electron-network-proxy（undici dispatcher）')
    return Promise.resolve()
  }
  resolveProxy(_url: string): Promise<string> { return Promise.resolve('DIRECT') }
  clearCache(): Promise<void> { return Promise.resolve() }
  clearStorageData(_options?: unknown): Promise<void> { return Promise.resolve() }
  setPermissionRequestHandler(handler: unknown): void {
    this.handlers.permissionRequest = handler
    getRuntime().warnOnce('session.setPermissionRequestHandler', 'session.placeholder', 'session.setPermissionRequestHandler() 仅记录回调（WebView 权限由 Android 壳管理）')
  }
  setPermissionCheckHandler(handler: unknown): void {
    this.handlers.permissionCheck = handler
    getRuntime().warnOnce('session.setPermissionCheckHandler', 'session.placeholder', 'session.setPermissionCheckHandler() 仅记录回调（WebView 权限由 Android 壳管理）')
  }
  setCertificateVerifyProc(handler: unknown): void {
    this.handlers.certificateVerifyProc = handler
    getRuntime().warnOnce('session.setCertificateVerifyProc', 'session.placeholder', 'session.setCertificateVerifyProc() 仅记录回调（未实现证书校验钩子）')
  }
  setUserAgent(userAgent: string): void { this.userAgent = String(userAgent) }
  reset(): void { this.proxyConfig = null; this.userAgent = null; this.handlers = {} }
}

export interface SessionModule {
  readonly defaultSession: SessionShim
  fromPartition(partition: string): SessionShim
  fromPath(path: string): SessionShim
}

export interface NetModule {
  fetch(input: unknown, init?: unknown): Promise<unknown>
  isOnline(): boolean
  request(options: unknown): never
  resolveHost(host: string, options?: unknown): Promise<never>
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export interface DockLike {
  setIcon(icon: string): void
  setBadge(text: string): void
  bounce(type?: string): number
  cancelBounce(id: number): void
  setMenu(menu: unknown): void
  getBadge(): string
}

export class CommandLineShim {
  readonly switches = new Map<string, string>()
  readonly args: string[] = []

  appendSwitch(name: string, value?: string): void {
    const key = normalizeSwitchName(name)
    if (value === undefined) this.switches.set(key, '')
    else this.switches.set(key, String(value))
  }
  appendArgument(value: string): void { this.args.push(String(value)) }
  hasSwitch(name: string): boolean { return this.switches.has(normalizeSwitchName(name)) }
  getSwitchValue(name: string): string { return this.switches.get(normalizeSwitchName(name)) ?? '' }
  removeSwitch(name: string): void { this.switches.delete(normalizeSwitchName(name)) }
  reset(): void { this.switches.clear(); this.args.length = 0 }
}

export class AppShim extends EventEmitter {
  constructor() {
    super()
    this.setMaxListeners(0)
  }

  private get rt(): ShimRuntime { return getRuntime() }

  get isPackaged(): boolean { return this.rt.host.isPackaged !== false }
  get commandLine(): CommandLineShim { return this.rt.commandLine }
  /** macOS-only in Electron; always undefined on the Android/Node host. */
  get dock(): DockLike | undefined { return undefined }

  getPath(name: string): string { return this.rt.getPath(name) }
  setPath(name: string, value: string): void { this.rt.setPath(name, value) }
  getAppPath(): string { return this.rt.host.appPath ?? this.rt.host.dataDir }

  getVersion(): string { return this.rt.host.version }
  getName(): string { return this.rt.host.appName }
  setName(name: string): void { this.rt.host.appName = String(name) }
  getLocale(): string { return this.rt.host.locale }
  getSystemLocale(): string { return this.rt.host.locale }
  getPreferredSystemLanguages(): string[] { return [this.rt.host.locale, 'en-US'] }
  getLocaleCountryCode(): string { return (this.rt.host.locale.split(/[-_]/)[1] ?? '').toUpperCase() }

  isReady(): boolean { return this.rt.isReady() }
  whenReady(): Promise<void> { this.rt.markReady(); return Promise.resolve() }
  requestSingleInstanceLock(additionalData?: Record<string, unknown>): boolean { return this.rt.requestSingleInstanceLock(additionalData) }
  releaseSingleInstanceLock(): void { /* no-op */ }

  setAppUserModelId(id: string): void { this.rt.appUserModelId = String(id) }
  getAppUserModelId(): string { return this.rt.appUserModelId ?? '' }

  quit(): void { this.rt.quit() }
  exit(code = 0): void { this.rt.exit(code) }
  relaunch(_options?: unknown): void {
    this.rt.warnOnce('app.relaunch', 'app.placeholder', 'app.relaunch() 在 Node 宿主为 no-op（由 Android 壳负责重启）')
  }
  focus(_options?: unknown): void {
    const wins = this.rt.getWindows()
    const target = wins.find((win) => win.isFocused()) ?? wins[0]
    target?.focus()
  }
  hide(): void { /* no-op (macOS) */ }
  show(): void { /* no-op (macOS) */ }
  disableHardwareAcceleration(): void { /* no-op */ }
  getLoginItemSettings(): { openAtLogin: boolean } { return { openAtLogin: false } }
  setLoginItemSettings(_settings: unknown): void { /* no-op */ }
  addRecentDocument(_filePath: string): void { /* no-op */ }
  clearRecentDocuments(): void { /* no-op */ }
  getAppMetrics(): unknown[] { return [] }
}

// ---------------------------------------------------------------------------
// WebContents / BrowserWindow
// ---------------------------------------------------------------------------

export class VirtualWebContents extends EventEmitter implements WebContents {
  readonly id: number
  readonly mainFrame: WebFrameMainLike
  owner: BrowserWindow | null = null
  destroyed = false
  crashed = false
  loadingMainFrame = false
  crashedReason: string | null = null
  readonly sentMessages: Array<{ channel: string; args: unknown[] }> = []
  readonly windowOpenRequests: WindowOpenHandlerDetails[] = []
  windowOpenHandler: WindowOpenHandler | null = null

  constructor(options: { id: number; url?: string }) {
    super()
    this.setMaxListeners(0)
    this.id = options.id
    this.mainFrame = { url: options.url ?? 'about:blank', routingId: 1, frameTreeNodeId: options.id, processId: 0 }
  }

  setURL(url: string): void { this.mainFrame.url = String(url) }
  getURL(): string { return this.mainFrame.url }

  send(channel: string, ...args: unknown[]): void {
    if (typeof channel !== 'string') throw new TypeError('webContents.send expects a string channel')
    if (this.destroyed) {
      getRuntime().warnOnce(`webContents.send.destroyed.${channel}`, 'webContents.send.destroyed', `webContents(${this.id}).send('${channel}') 在销毁后调用，已丢弃`)
      return
    }
    getRuntime().deliverToRenderer(this, channel, args)
  }

  isDestroyed(): boolean { return this.destroyed }
  isCrashed(): boolean { return this.crashed }
  isLoadingMainFrame(): boolean { return !this.destroyed && this.loadingMainFrame }
  isLoading(): boolean { return this.isLoadingMainFrame() }

  setWindowOpenHandler(handler: WindowOpenHandler): void {
    if (typeof handler !== 'function') throw new TypeError('setWindowOpenHandler expects a function')
    this.windowOpenHandler = handler
  }

  requestWindowOpen(url: string, details: Partial<WindowOpenHandlerDetails> = {}): WindowOpenHandlerResponse {
    const full: WindowOpenHandlerDetails = {
      url: String(url), frameName: '', disposition: 'new-window', features: '',
      referrer: { url: this.getURL(), policy: 'strict-origin-when-cross-origin' }, ...details,
    }
    this.windowOpenRequests.push(full)
    const handler = this.windowOpenHandler
    if (!handler) return { action: 'deny' }
    const response = handler(full)
    if (response && typeof response === 'object' && (response.action === 'allow' || response.action === 'deny')) return response
    return { action: 'deny' }
  }

  simulateNavigation(url: string): { prevented: boolean; url: string } {
    const target = String(url)
    let prevented = false
    const event = {
      url: target,
      defaultPrevented: false,
      preventDefault() { prevented = true; event.defaultPrevented = true },
    }
    this.emit('will-navigate', event, target, false, true, this.mainFrame.processId ?? 0, this.mainFrame.routingId ?? 0)
    if (prevented) return { prevented: true, url: this.mainFrame.url }
    this.mainFrame.url = target
    this.emit('did-navigate', event, target, 200, 'OK')
    return { prevented: false, url: target }
  }

  simulateCrash(reason = 'crashed'): void {
    if (this.destroyed) return
    this.crashed = true
    this.crashedReason = String(reason)
    this.emit('render-process-gone', { preventDefault() {} }, { reason: this.crashedReason, exitCode: 1 })
  }

  executeJavaScript(_code: string, _userGesture?: boolean): Promise<unknown> { return Promise.resolve(undefined) }
  openDevTools(_options?: unknown): void {
    getRuntime().warnOnce('webContents.openDevTools', 'webContents.openDevTools', 'webContents.openDevTools() 在 Node 宿主为 no-op')
  }
  closeDevTools(): void { /* no-op */ }
  reload(): void { /* no-op: the WebView owns real navigation */ }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.loadingMainFrame = false
    try {
      this.emit('destroyed')
    } finally {
      this.removeAllListeners()
    }
  }
}

function cloneWindowOptions(options: BrowserWindowConstructorOptions): BrowserWindowConstructorOptions {
  const out: BrowserWindowConstructorOptions = { ...options }
  if (options.webPreferences && typeof options.webPreferences === 'object') out.webPreferences = { ...options.webPreferences }
  return out
}

export class BrowserWindow extends EventEmitter {
  readonly id: number
  readonly options: BrowserWindowConstructorOptions
  readonly webContents: VirtualWebContents
  readonly loadHistory: Array<{ kind: 'url' | 'file'; value: string; options?: unknown }> = []
  private _destroyed = false
  private _minimized = false
  private _maximized = false
  private _focused = false
  private _visible: boolean
  private _fullScreen = false
  private _menuBarVisible = true
  private _title: string
  private _bounds: { x: number; y: number; width: number; height: number }

  constructor(options: BrowserWindowConstructorOptions = {}, ..._rest: unknown[]) {
    super()
    this.setMaxListeners(0)
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('BrowserWindow options must be an object')
    }
    const rt = getRuntime()
    this.id = rt.allocateWindowId()
    this.options = cloneWindowOptions(options)
    this._visible = this.options.show !== false
    this._title = typeof this.options.title === 'string' ? this.options.title : 'Pagekin'
    const width = typeof this.options.width === 'number' && this.options.width > 0 ? Math.round(this.options.width) : 800
    const height = typeof this.options.height === 'number' && this.options.height > 0 ? Math.round(this.options.height) : 600
    this._bounds = { x: 0, y: 0, width, height }
    this.webContents = new VirtualWebContents({ id: rt.allocateWebContentsId(), url: 'about:blank' })
    this.webContents.owner = this
    if (this._visible) this._focused = true
    rt.attachWindow(this)
  }

  // ---- loading (virtual: recorded, never performs I/O) ----
  loadURL(url: string, options?: unknown): Promise<void> {
    const target = String(url)
    this.loadHistory.push({ kind: 'url', value: target, options })
    this.webContents.setURL(target)
    this.webContents.loadingMainFrame = false
    return Promise.resolve()
  }
  loadFile(filePath: string, options?: unknown): Promise<void> {
    let resolved = String(filePath)
    try { resolved = path.resolve(resolved) } catch { /* keep */ }
    let url: string
    try { url = pathToFileURL(resolved).href } catch { url = resolved }
    this.loadHistory.push({ kind: 'file', value: resolved, options })
    this.webContents.setURL(url)
    this.webContents.loadingMainFrame = false
    return Promise.resolve()
  }

  // ---- lifecycle ----
  isDestroyed(): boolean { return this._destroyed }
  destroy(): void {
    if (this._destroyed) return
    this._destroyed = true
    this._focused = false
    const rt = getRuntime()
    const remaining = rt.removeWindow(this)
    this.webContents.destroy()
    try {
      this.emit('closed')
    } finally {
      this.removeAllListeners()
    }
    rt.emitAppEvent('browser-window-closed', createAppEvent(), this)
    if (remaining === 0) rt.emitAppEvent('window-all-closed')
  }
  close(): void {
    if (this._destroyed) return
    let prevented = false
    const event = { get defaultPrevented() { return prevented }, preventDefault() { prevented = true } }
    this.emit('close', event)
    if (prevented) return
    this.destroy()
  }

  // ---- window state ----
  focus(): void {
    if (this._destroyed) return
    if (this._focused) return
    this._focused = true
    const rt = getRuntime()
    this.emit('focus')
    rt.emitAppEvent('browser-window-focus', createAppEvent(), this)
  }
  blur(): void {
    if (this._destroyed || !this._focused) return
    this._focused = false
    const rt = getRuntime()
    this.emit('blur')
    rt.emitAppEvent('browser-window-blur', createAppEvent(), this)
  }
  isFocused(): boolean { return !this._destroyed && this._focused }
  show(): void {
    if (this._destroyed) return
    this._visible = true
    this.focus()
  }
  showInactive(): void {
    if (this._destroyed) return
    this._visible = true
  }
  hide(): void {
    if (this._destroyed) return
    this._visible = false
    this.blur()
  }
  isVisible(): boolean { return !this._destroyed && this._visible }
  minimize(): void {
    if (this._destroyed) return
    this._minimized = true
    this.blur()
  }
  restore(): void { this._minimized = false }
  isMinimized(): boolean { return this._minimized }
  maximize(): void { if (!this._destroyed) this._maximized = true }
  unmaximize(): void { this._maximized = false }
  isMaximized(): boolean { return this._maximized }
  setFullScreen(flag: boolean): void { this._fullScreen = flag === true }
  isFullScreen(): boolean { return this._fullScreen }
  setMenuBarVisibility(visible: boolean): void { this._menuBarVisible = Boolean(visible) }
  isMenuBarVisible(): boolean { return this._menuBarVisible }
  setTitle(title: string): void { this._title = String(title) }
  getTitle(): string { return this._title }
  setBounds(bounds: Partial<{ x: number; y: number; width: number; height: number }>): void {
    if (!bounds || typeof bounds !== 'object') return
    if (typeof bounds.x === 'number') this._bounds.x = Math.round(bounds.x)
    if (typeof bounds.y === 'number') this._bounds.y = Math.round(bounds.y)
    if (typeof bounds.width === 'number' && bounds.width > 0) this._bounds.width = Math.round(bounds.width)
    if (typeof bounds.height === 'number' && bounds.height > 0) this._bounds.height = Math.round(bounds.height)
  }
  getBounds(): { x: number; y: number; width: number; height: number } { return { ...this._bounds } }
  setSize(width: number, height: number): void { this.setBounds({ width, height }) }
  getSize(): [number, number] { return [this._bounds.width, this._bounds.height] }

  // ---- statics ----
  static getAllWindows(): BrowserWindow[] { return getRuntime().getWindows() }
  static getFocusedWindow(): BrowserWindow | null { return getRuntime().getWindows().find((win) => win.isFocused()) ?? null }
  static fromWebContents(webContents: WebContents | null | undefined): BrowserWindow | null {
    if (!webContents) return null
    return getRuntime().getWindows().find((win) => win.webContents === webContents) ?? null
  }
  static fromId(id: number): BrowserWindow | null { return getRuntime().getWindowById(id) }
}

// ---------------------------------------------------------------------------
// Notification
// ---------------------------------------------------------------------------

export class Notification extends EventEmitter {
  readonly id: number
  readonly options: NotificationConstructorOptions
  readonly title: string
  readonly body: string
  readonly silent: boolean
  readonly icon?: string
  shown = false
  closed = false

  constructor(options: NotificationConstructorOptions = {}) {
    super()
    this.setMaxListeners(0)
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Notification options must be an object')
    }
    const rt = getRuntime()
    this.id = rt.nextNotificationId()
    this.options = { ...options }
    this.title = typeof options.title === 'string' ? options.title : ''
    this.body = typeof options.body === 'string' ? options.body : ''
    this.silent = options.silent === true
    this.icon = typeof options.icon === 'string' ? options.icon : undefined
    rt.registerNotification(this)
    // The first click listener mirrors Electron's Windows activation hook: host code that calls
    // `notification.emit('click')` / `dispatchNotificationEvent(id, 'click')` also triggers handleActivation().
    this.on('click', () => { rt.triggerNotificationActivation() })
  }

  show(): void {
    if (this.closed) {
      getRuntime().warnOnce(`notification.show.closed.${this.id}`, 'notification.show.closed', 'Notification.show(): 通知已关闭，忽略')
      return
    }
    if (this.shown) return
    const rt = getRuntime()
    this.shown = true
    const payload: NotificationPayload = {
      id: this.id, title: this.title, body: this.body, silent: this.silent, icon: this.icon,
      options: this.options, notification: this,
    }
    rt.recordSentNotification(payload)
    this.emit('show')
    const fn = rt.host.notify
    if (typeof fn === 'function') {
      try {
        const result: unknown = fn(payload)
        if (isThenable(result)) {
          result.then(undefined, (error: unknown) => rt.warn('notification.notify.failed', `host.notify 异步失败: ${describeError(error)}`))
        }
      } catch (error) {
        rt.warn('notification.notify.failed', `host.notify 抛出错误: ${describeError(error)}`)
      }
    } else {
      rt.warnOnce('notification.no-host', 'notification.no-host', `Notification.show(): 未注入 host.notify，仅记录通知「${this.title}」`)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }

  static isSupported(): boolean { return getRuntime().host.notificationSupported !== false }

  static handleActivation(callback: () => void): void {
    if (typeof callback !== 'function') throw new TypeError('Notification.handleActivation expects a function')
    getRuntime().setNotificationActivation(callback)
  }

  static triggerActivation(): void { getRuntime().triggerNotificationActivation() }
}

// ---------------------------------------------------------------------------
// Shared runtime
// ---------------------------------------------------------------------------

export interface ShimRuntime {
  host: HostEnvironment
  app: AppShim
  commandLine: CommandLineShim
  appUserModelId: string | null
  ipcMain: IpcMain
  dialog: DialogLike
  shell: ShellLike
  Notification: typeof Notification
  safeStorage: SafeStorageImpl
  Menu: typeof Menu
  nativeImage: NativeImageFactory
  session: SessionModule
  net: NetModule
  webFrame: WebFrameLike
  ipcRenderer: IpcRendererLike
  contextBridge: ContextBridgeLike
  exposedInMainWorld: Map<string, unknown>
  placeholders: Record<string, unknown>

  configureHost(patch?: ConfigureHostOptions): HostEnvironment
  getHostEnvironment(): HostEnvironment
  setHostPlatform(platform: HostPlatform): HostPlatform
  getHostPlatform(): HostPlatform
  resetHostForTests(): void
  getShimWarnings(): ShimWarning[]
  clearShimWarnings(): void
  getSentNotifications(): NotificationPayload[]
  getQuitCalls(): QuitCall[]
  warn(code: string, message: string): void
  warnOnce(key: string, code: string, message: string): void

  getPath(name: string): string
  setPath(name: string, value: string): void
  isReady(): boolean
  markReady(): void
  requestSingleInstanceLock(additionalData?: Record<string, unknown>): boolean
  quit(): void
  exit(code?: number): void

  invokeFromRenderer(channel: string, ...args: unknown[]): Promise<unknown>
  emitFromRenderer(channel: string, ...args: unknown[]): boolean
  setSender(sender: WebContents | null | undefined): WebContents | null
  getSender(): WebContents
  registerIpcHandlersFrom(router: IpcHandlerMap | IpcRouterLike): () => void

  allocateWindowId(): number
  allocateWebContentsId(): number
  attachWindow(win: BrowserWindow): void
  removeWindow(win: BrowserWindow): number
  getWindows(): BrowserWindow[]
  getWindowById(id: number): BrowserWindow | null
  emitAppEvent(name: string, ...args: unknown[]): boolean
  deliverToRenderer(webContents: VirtualWebContents, channel: string, args: unknown[]): void

  queueSyncDialogResult(kind: SyncDialogKind, value: unknown): void
  clearSyncDialogQueue(kind?: SyncDialogKind): void

  nextNotificationId(): number
  registerNotification(notification: Notification): void
  recordSentNotification(payload: NotificationPayload): void
  dispatchNotificationEvent(target: Notification | number, event: NotificationEventName, ...args: unknown[]): boolean
  setNotificationActivation(callback: (() => void) | null): void
  triggerNotificationActivation(): void

  setApplicationMenu(menu: Menu | null): void
  getApplicationMenu(): Menu | null
}

export interface DialogLike {
  showOpenDialog(...args: unknown[]): Promise<OpenDialogReturnValue>
  showOpenDialogSync(...args: unknown[]): string[] | undefined
  showSaveDialog(...args: unknown[]): Promise<SaveDialogReturnValue>
  showSaveDialogSync(...args: unknown[]): string | undefined
  showMessageBox(...args: unknown[]): Promise<MessageBoxReturnValue>
  showMessageBoxSync(...args: unknown[]): number
  showErrorBox(title: string, content: string): void
}

export interface ShellLike {
  openExternal(url: string, options?: Record<string, unknown>): Promise<boolean>
  showItemInFolder(fullPath: string): void
  openPath(targetPath: string): Promise<string>
  trashItem(targetPath: string): Promise<void>
  beep(): void
}

export interface SafeStorageImpl {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend(): string
}

export interface WebFrameLike {
  setZoomLevel(level: number): void
  getZoomLevel(): number
  setZoomFactor(factor: number): void
  getZoomFactor(): number
}

export type IpcRendererLike = EventEmitter & {
  invoke(channel: string, ...args: unknown[]): Promise<never>
  send(channel: string, ...args: unknown[]): void
  sendSync(channel: string, ...args: unknown[]): undefined
}

export interface ContextBridgeLike {
  exposeInMainWorld(key: string, api: unknown): void
}

function createDefaultHost(): HostEnvironment {
  return {
    dataDir: path.join(os.tmpdir(), 'pagekin-electron-shim'),
    platform: process.platform,
    version: DEFAULT_APP_VERSION,
    locale: DEFAULT_APP_LOCALE,
    isPackaged: true,
    appName: 'ai-novel-writer',
    paths: {},
  }
}

function createWarnProxy(rt: ShimRuntime, name: string): unknown {
  const fn = function placeholder(): void { /* invoked through proxy */ }
  const proxy: unknown = new Proxy(fn, {
    get(target, prop) {
      if (prop === 'then' || prop === 'toJSON') return undefined
      if (typeof prop === 'symbol') return prop === Symbol.toStringTag ? `ElectronShimPlaceholder(${name})` : undefined
      if (prop === 'prototype') return target.prototype
      if (prop === 'name') return name
      if (prop === 'length') return 0
      if (prop === 'toString') return () => `[ElectronShimPlaceholder ${name}]`
      if (prop === 'valueOf') return () => undefined
      const child = `${name}.${String(prop)}`
      rt.warnOnce(`placeholder.access.${child}`, 'placeholder.access', `electron.${child} 是占位 Proxy（未实现；上游非测试代码未使用）`)
      return createWarnProxy(rt, child)
    },
    apply() {
      rt.warnOnce(`placeholder.call.${name}`, 'placeholder.call', `electron.${name}() 是占位 Proxy，调用不会生效（未实现）`)
      return createWarnProxy(rt, `${name}()`)
    },
    construct() {
      rt.warnOnce(`placeholder.call.${name}`, 'placeholder.call', `new electron.${name}() 是占位 Proxy，调用不会生效（未实现）`)
      return createWarnProxy(rt, `new ${name}()`) as object
    },
  })
  return proxy
}

function createRuntime(): ShimRuntime {
  // ---- mutable state ----
  const warnings: ShimWarning[] = []
  const onceKeys = new Set<string>()
  const consolePrinted = new Set<string>()
  const pathOverrides = new Map<string, string>()
  const quitCalls: QuitCall[] = []
  const windows: BrowserWindow[] = []
  let nextWindowSeq = 1
  let nextWebContentsSeq = 1
  let ready = false
  let quitActive = false
  let exiting = false
  let appUserModelId: string | null = null

  const invokeHandlers = new Map<string, { listener: IpcMainInvokeListener; once: boolean }>()
  const eventListeners = new Map<string, Array<{ listener: IpcMainListener; once: boolean }>>()
  let currentSender: WebContents | null = null

  const syncQueue: Record<SyncDialogKind, unknown[]> = { open: [], save: [], messageBox: [] }

  let nextNotificationSeq = 0
  const createdNotifications = new Map<number, Notification>()
  const sentNotifications: NotificationPayload[] = []
  let notificationActivation: (() => void) | null = null

  let applicationMenu: Menu | null = null
  const sessions = new Map<string, SessionShim>()
  const defaultSession = new SessionShim('default')
  const webFrameState = { zoomLevel: 0 }
  const exposedInMainWorld = new Map<string, unknown>()
  const placeholders: Record<string, unknown> = {}
  const commandLine = new CommandLineShim()
  const nativeImage = createNativeImageFactory()

  const app = new AppShim()

  // ---- warnings ----
  function consoleWarningsEnabled(): boolean {
    if (typeof rt.host.consoleWarnings === 'boolean') return rt.host.consoleWarnings
    return process.env.NODE_ENV !== 'test'
  }

  function recordWarning(code: string, message: string, key = code): void {
    const warning: ShimWarning = { code, message, at: Date.now() }
    warnings.push(warning)
    if (warnings.length > 300) warnings.splice(0, warnings.length - 300)
    const hook = rt.host.onWarning
    if (typeof hook === 'function') {
      try { hook(warning) } catch { /* diagnostics hook must never break shim */ }
    }
    if (consoleWarningsEnabled() && !consolePrinted.has(key)) {
      consolePrinted.add(key)
      console.warn(`[electron-shim] ${message}`)
    }
  }

  function warn(code: string, message: string): void {
    recordWarning(code, message, `${code}#${Date.now()}`)
  }

  function warnOnce(key: string, code: string, message: string): void {
    if (onceKeys.has(key)) return
    onceKeys.add(key)
    recordWarning(code, message, key)
  }

  // ---- host config ----
  function configureHost(patch: ConfigureHostOptions = {}): HostEnvironment {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('configureHost expects an object')
    const record = patch as Record<string, unknown>
    for (const key of Object.keys(record)) {
      const value = record[key]
      if (key === 'paths') continue
      if (value === undefined) {
        if (OPTIONAL_HOST_KEYS.has(key)) delete (rt.host as unknown as Record<string, unknown>)[key]
        continue
      }
      if (CORE_HOST_KEYS.has(key)) {
        if (key === 'isPackaged') {
          if (typeof value !== 'boolean') throw new TypeError('configureHost: isPackaged must be a boolean')
        } else if (typeof value !== 'string' || (key === 'dataDir' && value.length === 0)) {
          throw new TypeError(`configureHost: ${key} must be ${key === 'dataDir' ? 'a non-empty string' : 'a string'}`)
        }
      }
      (rt.host as unknown as Record<string, unknown>)[key] = value
    }
    if (patch.paths && typeof patch.paths === 'object') {
      for (const [name, value] of Object.entries(patch.paths)) {
        if (value === undefined) delete rt.host.paths[name]
        else rt.host.paths[name] = String(value)
      }
    }
    return rt.host
  }

  function getHostEnvironment(): HostEnvironment {
    return { ...rt.host, paths: { ...rt.host.paths } }
  }

  // ---- paths ----
  function basePath(name: string): string {
    const dataDir = rt.host.dataDir
    const hostPaths = rt.host.paths ?? {}
    const configured = hostPaths[name]
    if (typeof configured === 'string' && configured.length > 0) return configured
    switch (name) {
      case 'appData': return dataDir
      case 'userData': return hostPaths.userData ?? pathOverrides.get('userData') ?? dataDir
      case 'home': return hostPaths.home ?? rt.host.homeDir ?? dataDir
      case 'temp': return hostPaths.temp ?? rt.host.tmpDir ?? path.join(dataDir, 'tmp')
      case 'sessionData': return pathOverrides.get('userData') ?? hostPaths.sessionData ?? path.join(dataDir, 'sessionData')
      case 'logs': return path.join(dataDir, 'logs')
      case 'downloads': return path.join(dataDir, 'downloads')
      case 'documents': return path.join(dataDir, 'documents')
      case 'desktop': return path.join(dataDir, 'desktop')
      case 'music': return path.join(dataDir, 'music')
      case 'pictures': return path.join(dataDir, 'pictures')
      case 'videos': return path.join(dataDir, 'videos')
      case 'recent': return path.join(hostPaths.appData ?? dataDir, 'recent')
      case 'crashDumps': return path.join(hostPaths.temp ?? rt.host.tmpDir ?? path.join(dataDir, 'tmp'), 'crashDumps')
      case 'exe': return process.execPath
      case 'module': return process.execPath
      default: return path.join(dataDir, name)
    }
  }

  function getPath(name: string): string {
    if (typeof name !== 'string' || !KNOWN_PATH_SET.has(name)) {
      throw new Error(`Failed to get '${String(name)}' path.`)
    }
    const overridden = pathOverrides.get(name)
    const resolved = overridden !== undefined ? overridden : basePath(name)
    if (ENSURED_DIR_PATHS.has(name)) {
      try { fs.mkdirSync(resolved, { recursive: true }) } catch { /* best-effort like Electron's userData dir */ }
    }
    return resolved
  }

  function setPath(name: string, value: string): void {
    if (typeof name !== 'string' || !KNOWN_PATH_SET.has(name)) {
      throw new Error(`Failed to set '${String(name)}' as a name.`)
    }
    if (typeof value !== 'string' || value.length === 0) throw new TypeError('app.setPath expects a non-empty path string')
    let resolved = value
    if (!path.isAbsolute(value)) {
      resolved = path.resolve(value)
      warnOnce(`app.setPath.relative.${name}`, 'app.setPath.relative', `app.setPath('${name}', '${value}') 收到相对路径，已解析为 ${resolved}`)
    }
    pathOverrides.set(name, resolved)
  }

  // ---- app lifecycle ----
  function markReady(): void {
    if (ready) return
    ready = true
    app.emit('ready', createAppEvent())
  }

  function scheduleReady(): void {
    queueMicrotask(() => { if (!ready) markReady() })
  }

  function requestSingleInstanceLock(additionalData?: Record<string, unknown>): boolean {
    const fn = rt.host.requestSingleInstanceLock
    if (typeof fn === 'function') return fn(additionalData) !== false
    return true
  }

  function callHostQuit(code: number): void {
    quitCalls.push({ kind: 'quit', code })
    if (quitCalls.length > 50) quitCalls.splice(0, quitCalls.length - 50)
    const fn = rt.host.quit
    if (typeof fn === 'function') {
      try { fn(code) } catch (error) { warn('host.quit.failed', `host.quit 抛出错误: ${describeError(error)}`) }
    }
  }

  function callHostExit(code: number): void {
    quitCalls.push({ kind: 'exit', code })
    if (quitCalls.length > 50) quitCalls.splice(0, quitCalls.length - 50)
    const fn = rt.host.exit
    if (typeof fn === 'function') {
      try { fn(code) } catch (error) { warn('host.exit.failed', `host.exit 抛出错误: ${describeError(error)}`) }
    }
  }

  /**
   * Virtual Electron quit sequence:
   *   before-quit (cancellable) -> close every live window (close listeners may preventDefault)
   *   -> if no window remains: will-quit (cancellable) -> quit -> host.quit(0)
   * `window-all-closed` listeners frequently call app.quit() re-entrantly; that call is folded into
   * the active sequence instead of restarting it.
   */
  function quit(): void {
    if (exiting || quitActive) return
    const beforeEvent = createAppEvent()
    app.emit('before-quit', beforeEvent)
    if (beforeEvent.defaultPrevented) return
    quitActive = true
    try {
      for (const win of windows.slice()) {
        if (!win.isDestroyed()) win.close()
      }
      if (windows.length > 0) return
      const willEvent = createAppEvent()
      app.emit('will-quit', willEvent)
      if (willEvent.defaultPrevented) return
      app.emit('quit', createAppEvent(), 0)
      callHostQuit(0)
    } finally {
      quitActive = false
    }
  }

  function exit(code = 0): void {
    const exitCode = typeof code === 'number' && Number.isFinite(code) ? code : 0
    if (exiting) return
    exiting = true
    try {
      for (const win of windows.slice()) {
        if (!win.isDestroyed()) win.destroy()
      }
      app.emit('quit', createAppEvent(), exitCode)
      callHostExit(exitCode)
    } finally {
      exiting = false
    }
  }

  // ---- windows ----
  function emitAppEvent(name: string, ...args: unknown[]): boolean {
    return app.emit(name, ...args)
  }

  function allocateWindowId(): number { return nextWindowSeq++ }
  function allocateWebContentsId(): number { return nextWebContentsSeq++ }

  function attachWindow(win: BrowserWindow): void {
    windows.push(win)
    emitAppEvent('browser-window-created', createAppEvent(), win)
    if (win.isFocused()) emitAppEvent('browser-window-focus', createAppEvent(), win)
  }

  function removeWindow(win: BrowserWindow): number {
    const index = windows.indexOf(win)
    if (index >= 0) windows.splice(index, 1)
    return windows.length
  }

  function getWindows(): BrowserWindow[] { return windows.slice() }
  function getWindowById(id: number): BrowserWindow | null { return windows.find((win) => win.id === id) ?? null }

  function deliverToRenderer(webContents: VirtualWebContents, channel: string, args: unknown[]): void {
    webContents.sentMessages.push({ channel, args: args.slice() })
    if (webContents.sentMessages.length > 500) webContents.sentMessages.splice(0, webContents.sentMessages.length - 500)
    const fn = rt.host.sendToRenderer
    if (typeof fn !== 'function') return
    try {
      const result: unknown = fn(channel, ...args)
      if (isThenable(result)) {
        result.then(undefined, (error: unknown) => warn('sendToRenderer.failed', `host.sendToRenderer 异步失败: ${describeError(error)}`))
      }
    } catch (error) {
      warn('sendToRenderer.failed', `host.sendToRenderer 抛出错误: ${describeError(error)}`)
    }
  }

  // ---- ipcMain ----
  function assertChannel(channel: unknown): asserts channel is string {
    if (typeof channel !== 'string' || channel.length === 0) throw new TypeError('IPC channel must be a non-empty string')
  }
  function assertListener(listener: unknown): void {
    if (typeof listener !== 'function') throw new TypeError(`Expected handler to be a function, got ${typeof listener}`)
  }

  function rawHandle(channel: string, listener: IpcMainInvokeListener): void {
    assertChannel(channel)
    assertListener(listener)
    if (invokeHandlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    invokeHandlers.set(channel, { listener, once: false })
  }
  function rawHandleOnce(channel: string, listener: IpcMainInvokeListener): void {
    assertChannel(channel)
    assertListener(listener)
    if (invokeHandlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    invokeHandlers.set(channel, { listener, once: true })
  }
  function rawRemoveHandler(channel: string): void {
    if (typeof channel === 'string') invokeHandlers.delete(channel)
  }
  function rawOn(this: IpcMain | void, channel: string, listener: IpcMainListener): IpcMain {
    assertChannel(channel)
    assertListener(listener)
    const list = eventListeners.get(channel) ?? []
    list.push({ listener, once: false })
    eventListeners.set(channel, list)
    return ipcMain
  }
  function rawOnce(channel: string, listener: IpcMainListener): IpcMain {
    assertChannel(channel)
    assertListener(listener)
    const list = eventListeners.get(channel) ?? []
    list.push({ listener, once: true })
    eventListeners.set(channel, list)
    return ipcMain
  }
  function rawOff(channel: string, listener: IpcMainListener): IpcMain {
    if (typeof channel !== 'string') return ipcMain
    const list = eventListeners.get(channel)
    if (!list) return ipcMain
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]!.listener === listener) { list.splice(i, 1); break }
    }
    if (list.length === 0) eventListeners.delete(channel)
    return ipcMain
  }
  function rawRemoveAllListeners(channel?: string): IpcMain {
    if (channel === undefined) eventListeners.clear()
    else eventListeners.delete(channel)
    return ipcMain
  }

  // Canonical, writable ipcMain object. Upstream wraps `ipcMain.handle` / `handleOnce` at runtime
  // (guardIpcRegistration, observeUsage, installIpcSlowCallLog); resetHostForTests() restores these refs.
  const ipcMain: IpcMain = {
    handle: rawHandle,
    handleOnce: rawHandleOnce,
    on: rawOn as unknown as IpcMain['on'],
    once: rawOnce,
    off: rawOff,
    removeListener: rawOff,
    removeAllListeners: rawRemoveAllListeners,
    removeHandler: rawRemoveHandler,
  }

  function createIpcMainEvent(sender: WebContents): IpcMainEvent {
    const event: IpcMainEvent = {
      sender,
      senderFrame: (sender as { mainFrame?: WebFrameMainLike }).mainFrame ?? null,
      ports: [],
      frameId: (sender as { mainFrame?: WebFrameMainLike }).mainFrame?.routingId ?? 0,
      processId: 0,
      returnValue: undefined,
      defaultPrevented: false,
      preventDefault() { event.defaultPrevented = true },
      reply(channel: string, ...args: unknown[]) { sender.send(channel, ...args) },
    }
    return event
  }

  function createIpcMainInvokeEvent(sender: WebContents): IpcMainInvokeEvent {
    return {
      sender,
      senderFrame: (sender as { mainFrame?: WebFrameMainLike }).mainFrame ?? null,
      ports: [],
    }
  }

  function defaultSender(): WebContents {
    return new VirtualWebContents({ id: 1, url: 'https://localhost/' })
  }

  function getSender(): WebContents {
    if (!currentSender) currentSender = defaultSender()
    return currentSender
  }

  function setSender(sender: WebContents | null | undefined): WebContents | null {
    if (sender === null || sender === undefined) { currentSender = null; return null }
    if (typeof sender !== 'object') throw new TypeError('setSender expects a WebContents-like object or null')
    currentSender = sender
    return sender
  }

  async function invokeFromRenderer(channel: string, ...args: unknown[]): Promise<unknown> {
    const entry = invokeHandlers.get(channel)
    if (!entry) throw new Error(`No handler registered for '${channel}'`)
    if (entry.once) invokeHandlers.delete(channel)
    const event = createIpcMainInvokeEvent(getSender())
    return await entry.listener(event, ...args)
  }

  function emitFromRenderer(channel: string, ...args: unknown[]): boolean {
    const list = eventListeners.get(channel)
    if (!list || list.length === 0) return false
    const snapshot = list.slice()
    const sender = getSender()
    const event = createIpcMainEvent(sender)
    for (const entry of snapshot) {
      if (entry.once) {
        const current = eventListeners.get(channel)
        if (current) {
          const index = current.indexOf(entry)
          if (index >= 0) current.splice(index, 1)
          if (current.length === 0) eventListeners.delete(channel)
        }
      } else {
        const current = eventListeners.get(channel)
        if (!current || !current.includes(entry)) continue
      }
      entry.listener(event, ...args)
    }
    return true
  }

  function registerIpcHandlersFrom(router: IpcHandlerMap | IpcRouterLike): () => void {
    if (!router || typeof router !== 'object') throw new TypeError('registerIpcHandlersFrom expects an object')
    const maybe = router as Partial<IpcRouterLike>
    const map: IpcHandlerMap = maybe.channels && typeof maybe.channels === 'object' && !Array.isArray(maybe.channels)
      ? maybe.channels
      : router as IpcHandlerMap
    const registered: string[] = []
    try {
      for (const [channel, handler] of Object.entries(map)) {
        if (typeof handler !== 'function') throw new TypeError(`registerIpcHandlersFrom: handler for '${channel}' must be a function`)
        ipcMain.handle(channel, handler)
        registered.push(channel)
      }
    } catch (error) {
      for (const channel of registered) rawRemoveHandler(channel)
      throw error
    }
    return () => { for (const channel of registered) rawRemoveHandler(channel) }
  }

  // ---- dialog ----
  function openDialogTarget(options: Record<string, unknown>): 'pickFiles' | 'pickDirectory' {
    const properties = options.properties
    return Array.isArray(properties) && properties.includes('openDirectory') ? 'pickDirectory' : 'pickFiles'
  }

  function syncHostFn(name: 'pickFilesSync' | 'pickDirectorySync' | 'saveFileSync' | 'showMessageBoxSync'): ((options: never) => unknown) | undefined {
    const fn = (rt.host as unknown as Record<string, unknown>)[name]
    return typeof fn === 'function' ? fn as (options: never) => unknown : undefined
  }

  /**
   * Synchronous dialog resolution order:
   *   1. explicit host.<name>Sync
   *   2. FIFO preset queue (queueSyncDialogResult)
   *   3. async host.<name> only if it returns a non-thenable value synchronously
   * Otherwise records a warning and returns SYNC_UNAVAILABLE.
   */
  const SYNC_UNAVAILABLE = Symbol('sync-dialog-unavailable')
  function resolveSync(kind: SyncDialogKind, asyncName: string, syncName: 'pickFilesSync' | 'pickDirectorySync' | 'saveFileSync' | 'showMessageBoxSync', options: Record<string, unknown>): unknown {
    const explicit = syncHostFn(syncName)
    if (explicit) return explicit(options as never)
    const queue = syncQueue[kind]
    if (queue.length > 0) return queue.shift()
    const asyncFn = (rt.host as unknown as Record<string, unknown>)[asyncName]
    if (typeof asyncFn === 'function') {
      const result: unknown = (asyncFn as (opts: Record<string, unknown>) => unknown)(options)
      if (!isThenable(result)) return result
      warnOnce(`dialog.sync-async.${asyncName}`, 'dialog.sync-host-async', `${syncName}Sync 无法等待异步 host.${asyncName}；请注入 host.${syncName} 或使用 queueSyncDialogResult()`)
      return SYNC_UNAVAILABLE
    }
    warnOnce(`dialog.no-host.${asyncName}`, 'dialog.host-missing', `dialog 没有可用的 host.${asyncName}，返回取消`)
    return SYNC_UNAVAILABLE
  }

  async function showOpenDialog(...args: unknown[]): Promise<OpenDialogReturnValue> {
    const options = dialogOptionsFromArgs(args)
    const target = openDialogTarget(options)
    const fn = rt.host[target]
    if (typeof fn !== 'function') {
      warnOnce(`dialog.no-host.${target}`, 'dialog.host-missing', `dialog.showOpenDialog: 未注入 host.${target}，返回 { canceled: true, filePaths: [] }`)
      return { canceled: true, filePaths: [] }
    }
    const raw: unknown = await fn(options as OpenDialogOptions)
    return normalizeOpenDialogResult(raw)
  }

  function showOpenDialogSync(...args: unknown[]): string[] | undefined {
    const options = dialogOptionsFromArgs(args)
    const target = openDialogTarget(options)
    const syncName = target === 'pickDirectory' ? 'pickDirectorySync' : 'pickFilesSync'
    const raw = resolveSync('open', target, syncName, options)
    if (raw === SYNC_UNAVAILABLE) return undefined
    const normalized = normalizeOpenDialogResult(raw)
    return normalized.canceled ? undefined : normalized.filePaths
  }

  async function showSaveDialog(...args: unknown[]): Promise<SaveDialogReturnValue> {
    const options = dialogOptionsFromArgs(args)
    const fn = rt.host.saveFile
    if (typeof fn !== 'function') {
      warnOnce('dialog.no-host.saveFile', 'dialog.host-missing', 'dialog.showSaveDialog: 未注入 host.saveFile，返回 { canceled: true, filePath: \'\' }')
      return { canceled: true, filePath: '' }
    }
    const raw: unknown = await fn(options as SaveDialogOptions)
    return normalizeSaveDialogResult(raw)
  }

  function showSaveDialogSync(...args: unknown[]): string | undefined {
    const options = dialogOptionsFromArgs(args)
    const raw = resolveSync('save', 'saveFile', 'saveFileSync', options)
    if (raw === SYNC_UNAVAILABLE) return undefined
    const normalized = normalizeSaveDialogResult(raw)
    return normalized.canceled ? undefined : normalized.filePath
  }

  async function showMessageBox(...args: unknown[]): Promise<MessageBoxReturnValue> {
    const options = dialogOptionsFromArgs(args)
    const fn = rt.host.showMessageBox
    if (typeof fn !== 'function') {
      const fallback = normalizeMessageBoxResult(undefined, options)
      warnOnce('dialog.no-host.showMessageBox', 'dialog.host-missing', `dialog.showMessageBox: 未注入 host.showMessageBox，返回安全默认 response=${fallback.response}（cancelId）`)
      return fallback
    }
    const raw: unknown = await fn(options as MessageBoxOptions)
    return normalizeMessageBoxResult(raw, options)
  }

  function showMessageBoxSync(...args: unknown[]): number {
    const options = dialogOptionsFromArgs(args)
    const raw = resolveSync('messageBox', 'showMessageBox', 'showMessageBoxSync', options)
    if (raw === SYNC_UNAVAILABLE) return defaultMessageBoxResponse(options)
    return normalizeMessageBoxResult(raw, options).response
  }

  function showErrorBox(title: string, content: string): void {
    recordWarning('dialog.showErrorBox', `dialog.showErrorBox: ${String(title)} — ${String(content)}`, `dialog.showErrorBox.${String(title)}`)
  }

  const dialog: DialogLike = {
    showOpenDialog, showOpenDialogSync, showSaveDialog, showSaveDialogSync,
    showMessageBox, showMessageBoxSync, showErrorBox,
  }

  // ---- shell ----
  const shell: ShellLike = {
    openExternal(url: string, options?: Record<string, unknown>): Promise<boolean> {
      if (typeof url !== 'string' || url.length === 0) return Promise.reject(new TypeError('shell.openExternal expects a non-empty URL string'))
      const fn = rt.host.openExternal
      if (typeof fn !== 'function') return Promise.resolve(true)
      try {
        const result: unknown = fn(url, options && typeof options === 'object' ? { ...options } : undefined)
        return Promise.resolve(result).then((value) => (typeof value === 'boolean' ? value : true))
      } catch (error) {
        return Promise.reject(error)
      }
    },
    showItemInFolder(fullPath: string): void {
      if (typeof fullPath !== 'string') throw new TypeError('shell.showItemInFolder expects a path string')
      // No-op: Android has no file-manager reveal concept.
    },
    openPath(targetPath: string): Promise<string> {
      warnOnce('shell.openPath', 'shell.placeholder', `shell.openPath('${String(targetPath)}') 未实现（no-op）`)
      return Promise.resolve('electron-shim: shell.openPath is not implemented')
    },
    trashItem(targetPath: string): Promise<void> {
      warnOnce('shell.trashItem', 'shell.placeholder', `shell.trashItem('${String(targetPath)}') 未实现（no-op）`)
      return Promise.resolve()
    },
    beep(): void { /* no-op */ },
  }

  // ---- safeStorage ----
  function hasHostKeystore(): boolean {
    return typeof rt.host.keystoreEncrypt === 'function'
      && typeof rt.host.keystoreDecrypt === 'function'
      && rt.host.keystoreAvailable !== false
  }
  function insecureFallbackAllowed(): boolean {
    if (typeof rt.host.allowInsecureSafeStorageFallback === 'boolean') return rt.host.allowInsecureSafeStorageFallback
    return process.env.NODE_ENV === 'test'
  }
  const INSECURE_WARNING = 'safeStorage 正在使用不安全的开发回退（shim-insecure-v1: 前缀 + base64，未加密）；仅限测试/开发，生产必须注入 host.keystoreEncrypt / host.keystoreDecrypt'

  const safeStorage: SafeStorageImpl = {
    isEncryptionAvailable(): boolean {
      return hasHostKeystore() || insecureFallbackAllowed()
    },
    encryptString(plainText: string): Buffer {
      if (typeof plainText !== 'string') throw new TypeError('safeStorage.encryptString expects a string')
      if (hasHostKeystore()) {
        const out = rt.host.keystoreEncrypt!(plainText)
        if (Buffer.isBuffer(out)) return Buffer.from(out)
        if (out instanceof Uint8Array) return Buffer.from(out)
        if (typeof out === 'string') return Buffer.from(out, 'base64')
        throw new TypeError('host.keystoreEncrypt 必须返回 Buffer / Uint8Array / base64 字符串')
      }
      if (insecureFallbackAllowed()) {
        warnOnce('safeStorage.insecure-fallback.encrypt', 'safeStorage.insecure-fallback', INSECURE_WARNING)
        return Buffer.from(INSECURE_SAFE_STORAGE_PREFIX + Buffer.from(plainText, 'utf8').toString('base64'), 'utf8')
      }
      throw new Error('safeStorage.encryptString: 未注入宿主机 Keystore（host.keystoreEncrypt / host.keystoreDecrypt），且未启用不安全开发回退（仅 NODE_ENV=test 或 configureHost({ allowInsecureSafeStorageFallback: true }) 时允许）')
    },
    decryptString(encrypted: Buffer): string {
      const input: unknown = encrypted
      if (!(input instanceof Uint8Array)) throw new TypeError('safeStorage.decryptString expects a Buffer')
      const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      if (hasHostKeystore()) {
        const out = rt.host.keystoreDecrypt!(buffer)
        if (typeof out !== 'string') throw new TypeError('host.keystoreDecrypt 必须返回字符串')
        return out
      }
      const text = buffer.toString('utf8')
      if (text.startsWith(INSECURE_SAFE_STORAGE_PREFIX)) {
        if (!insecureFallbackAllowed()) {
          throw new Error('safeStorage.decryptString: 密文来自不安全开发回退，但当前未启用 allowInsecureSafeStorageFallback，拒绝解密')
        }
        warnOnce('safeStorage.insecure-fallback.decrypt', 'safeStorage.insecure-fallback', INSECURE_WARNING)
        return Buffer.from(text.slice(INSECURE_SAFE_STORAGE_PREFIX.length), 'base64').toString('utf8')
      }
      if (insecureFallbackAllowed()) {
        throw new Error('safeStorage.decryptString: 未注入宿主机 Keystore，且密文不是不安全开发回退格式（shim-insecure-v1:）')
      }
      throw new Error('safeStorage.decryptString: 未注入宿主机 Keystore（host.keystoreDecrypt），且未启用不安全开发回退（仅 NODE_ENV=test 或 configureHost({ allowInsecureSafeStorageFallback: true }) 时允许）')
    },
    getSelectedStorageBackend(): string {
      if (hasHostKeystore()) return rt.host.keystoreBackend ?? (rt.host.platform === 'android' ? 'android_keystore' : 'host_keystore')
      if (insecureFallbackAllowed()) return 'insecure_fallback'
      return 'unknown'
    },
  }

  // ---- session / net / webFrame / renderer placeholders ----
  const session: SessionModule = {
    defaultSession,
    fromPartition(partition: string): SessionShim {
      const key = String(partition)
      let existing = sessions.get(key)
      if (!existing) { existing = new SessionShim(key); sessions.set(key, existing) }
      return existing
    },
    fromPath(_path: string): SessionShim { return defaultSession },
  }

  const net: NetModule = {
    fetch(input: unknown, init?: unknown): Promise<unknown> {
      const globalFetch = (globalThis as { fetch?: (input: unknown, init?: unknown) => Promise<unknown> }).fetch
      if (typeof globalFetch !== 'function') return Promise.reject(new Error('electron-shim: global fetch is not available in this Node runtime'))
      return globalFetch.call(globalThis, input, init)
    },
    isOnline(): boolean { return true },
    request(_options: unknown): never {
      warnOnce('net.request', 'net.request', 'net.request() 未实现；请使用 net.fetch() 或 undici')
      throw new Error('electron-shim: net.request is not implemented (use net.fetch or undici)')
    },
    resolveHost(_host: string, _options?: unknown): Promise<never> {
      warnOnce('net.resolveHost', 'net.resolveHost', 'net.resolveHost() 未实现；请使用 node:dns')
      return Promise.reject(new Error('electron-shim: net.resolveHost is not implemented (use node:dns)'))
    },
  }

  const webFrame: WebFrameLike = {
    setZoomLevel(level: number): void {
      if (typeof level !== 'number' || !Number.isFinite(level)) throw new TypeError('webFrame.setZoomLevel expects a finite number')
      webFrameState.zoomLevel = level
      warnOnce('webFrame.noop', 'webFrame.placeholder', 'webFrame 缩放状态仅保存在宿主内存，不驱动 Android WebView（请用界面字号或 WebView 缩放桥）')
    },
    getZoomLevel(): number { return webFrameState.zoomLevel },
    setZoomFactor(factor: number): void {
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) throw new TypeError('webFrame.setZoomFactor expects a positive number')
      webFrameState.zoomLevel = Math.log(factor) / Math.log(1.2)
    },
    getZoomFactor(): number { return Math.pow(1.2, webFrameState.zoomLevel) },
  }

  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke(channel: string, ..._args: unknown[]): Promise<never> {
      warnOnce('ipcRenderer.invoke', 'ipcRenderer.placeholder', 'ipcRenderer.invoke 在 Node 宿主不可用；WebView 侧由 app/www/bridge-shim.js 提供 window.aiNovelAPI')
      return Promise.reject(new Error('electron-shim: ipcRenderer is not available in the Node host; use the WebView bridge (window.aiNovelAPI)'))
    },
    send(channel: string, ..._args: unknown[]): void {
      warnOnce('ipcRenderer.send', 'ipcRenderer.placeholder', `ipcRenderer.send('${String(channel)}') 在 Node 宿主不可用（no-op）`)
    },
    sendSync(_channel: string, ..._args: unknown[]): undefined {
      warnOnce('ipcRenderer.sendSync', 'ipcRenderer.placeholder', 'ipcRenderer.sendSync 在 Node 宿主不可用（返回 undefined）')
      return undefined
    },
  }) as IpcRendererLike
  ipcRenderer.setMaxListeners(0)

  const contextBridge: ContextBridgeLike = {
    exposeInMainWorld(key: string, api: unknown): void {
      if (typeof key !== 'string' || key.length === 0) throw new TypeError('contextBridge.exposeInMainWorld expects a non-empty key')
      exposedInMainWorld.set(key, api)
      warnOnce(`contextBridge.${key}`, 'contextBridge.placeholder', `contextBridge.exposeInMainWorld('${key}') 在 Node 宿主仅记录 API（WebView 侧由 bridge-shim.js 提供 window.aiNovelAPI）`)
    },
  }

  for (const name of ['autoUpdater', 'clipboard', 'globalShortcut', 'powerSaveBlocker', 'Tray', 'screen', 'crashReporter', 'desktopCapturer']) {
    placeholders[name] = createWarnProxy({ warnOnce } as unknown as ShimRuntime, name)
  }

  // ---- notification helpers ----
  function dispatchNotificationEvent(target: Notification | number, event: NotificationEventName, ...args: unknown[]): boolean {
    const instance = typeof target === 'number' ? createdNotifications.get(target) : target
    if (!instance || typeof (instance as { emit?: unknown }).emit !== 'function') return false
    if (event === 'close') instance.closed = true
    return instance.emit(event, ...args)
  }

  // ---- runtime object ----
  const rt: ShimRuntime = {
    host: createDefaultHost(),
    app, commandLine, appUserModelId: null, ipcMain, dialog, shell,
    Notification, safeStorage, Menu, nativeImage, session, net, webFrame, ipcRenderer, contextBridge,
    exposedInMainWorld, placeholders,
    configureHost, getHostEnvironment,
    setHostPlatform(platform: HostPlatform): HostPlatform {
      if (typeof platform !== 'string' || platform.length === 0) throw new TypeError('setHostPlatform expects a platform string')
      rt.host.platform = platform
      return platform
    },
    getHostPlatform(): HostPlatform { return rt.host.platform },
    resetHostForTests, getShimWarnings, clearShimWarnings, getSentNotifications, getQuitCalls,
    warn, warnOnce,
    getPath, setPath, isReady: () => ready, markReady,
    requestSingleInstanceLock, quit, exit,
    invokeFromRenderer, emitFromRenderer, setSender, getSender, registerIpcHandlersFrom,
    allocateWindowId, allocateWebContentsId, attachWindow, removeWindow, getWindows, getWindowById,
    emitAppEvent, deliverToRenderer,
    queueSyncDialogResult(kind: SyncDialogKind, value: unknown): void {
      if (!(kind in syncQueue)) throw new TypeError(`queueSyncDialogResult: unknown kind '${String(kind)}'`)
      syncQueue[kind].push(value)
    },
    clearSyncDialogQueue(kind?: SyncDialogKind): void {
      if (kind === undefined) { syncQueue.open.length = 0; syncQueue.save.length = 0; syncQueue.messageBox.length = 0 }
      else if (kind in syncQueue) syncQueue[kind].length = 0
    },
    nextNotificationId: () => ++nextNotificationSeq,
    registerNotification(notification: Notification): void { createdNotifications.set(notification.id, notification) },
    recordSentNotification(payload: NotificationPayload): void {
      sentNotifications.push(payload)
      if (sentNotifications.length > 200) sentNotifications.splice(0, sentNotifications.length - 200)
    },
    dispatchNotificationEvent,
    setNotificationActivation(callback: (() => void) | null): void { notificationActivation = callback },
    triggerNotificationActivation(): void {
      if (!notificationActivation) return
      try { notificationActivation() } catch (error) { warn('notification.activation.failed', `Notification.handleActivation 回调抛出错误: ${describeError(error)}`) }
    },
    setApplicationMenu(menu: Menu | null): void { applicationMenu = menu },
    getApplicationMenu: () => applicationMenu,
  }

  // getAppUserModelId reads rt.appUserModelId, which is a plain property on rt; keep it in sync.
  Object.defineProperty(rt, 'appUserModelId', {
    get: () => appUserModelId,
    set: (value: string | null) => { appUserModelId = value },
    enumerable: true,
    configurable: true,
  })

  function getShimWarnings(): ShimWarning[] { return warnings.map((warning) => ({ ...warning })) }
  function clearShimWarnings(): void { warnings.length = 0; onceKeys.clear(); consolePrinted.clear() }
  function getSentNotifications(): NotificationPayload[] { return sentNotifications.slice() }
  function getQuitCalls(): QuitCall[] { return quitCalls.map((call) => ({ ...call })) }

  function resetHostForTests(): void {
    // Stop timers/listeners from the previous test scenario first.
    app.removeAllListeners()
    ready = false
    quitActive = false
    exiting = false
    appUserModelId = null
    rt.host = createDefaultHost()
    pathOverrides.clear()
    commandLine.reset()
    quitCalls.length = 0

    invokeHandlers.clear()
    eventListeners.clear()
    ipcMain.handle = rawHandle
    ipcMain.handleOnce = rawHandleOnce
    ipcMain.on = rawOn as unknown as IpcMain['on']
    ipcMain.once = rawOnce
    ipcMain.off = rawOff
    ipcMain.removeListener = rawOff
    ipcMain.removeAllListeners = rawRemoveAllListeners
    ipcMain.removeHandler = rawRemoveHandler
    currentSender = null

    for (const win of windows.slice()) {
      try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore listener errors during reset */ }
    }
    windows.length = 0
    nextWindowSeq = 1
    nextWebContentsSeq = 1

    syncQueue.open.length = 0
    syncQueue.save.length = 0
    syncQueue.messageBox.length = 0

    nextNotificationSeq = 0
    createdNotifications.clear()
    sentNotifications.length = 0
    notificationActivation = null

    applicationMenu = null
    sessions.clear()
    defaultSession.reset()
    webFrameState.zoomLevel = 0
    exposedInMainWorld.clear()
    ipcRenderer.removeAllListeners()

    warnings.length = 0
    onceKeys.clear()
    consolePrinted.clear()

    scheduleReady()
  }

  scheduleReady()
  return rt
}

/** Returns the process-wide shared runtime, creating it on first use. */
export function getRuntime(): ShimRuntime {
  const globalObject = globalThis as unknown as Record<symbol, ShimRuntime | undefined>
  const existing = globalObject[RUNTIME_KEY]
  if (existing) return existing
  const created = createRuntime()
  globalObject[RUNTIME_KEY] = created
  return created
}

/** Test-only escape hatch: drops the shared runtime so a fresh one is created on next access. */
export function __dropRuntimeForTests(): void {
  const globalObject = globalThis as unknown as Record<symbol, ShimRuntime | undefined>
  delete globalObject[RUNTIME_KEY]
}

export { createWarnProxy }
