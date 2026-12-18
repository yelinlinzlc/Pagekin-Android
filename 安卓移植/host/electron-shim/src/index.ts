// @pagekin/electron-shim — entry point.
// Named exports mirror the Electron API surface used by Pagekin's upstream electron/ code.
// `import electron from 'electron'` also works (default export object).
import {
  getRuntime,
  __dropRuntimeForTests,
  BrowserWindow,
  Notification,
  Menu,
  NativeImage,
  SessionShim,
  AppShim,
  VirtualWebContents,
  normalizeOpenDialogResult,
  normalizeSaveDialogResult,
  normalizeMessageBoxResult,
  INSECURE_SAFE_STORAGE_PREFIX,
  DEFAULT_APP_VERSION,
  DEFAULT_APP_LOCALE,
} from './core'
import type { HostEnvironment, NotificationPayload, WebContents } from './types'

export * from './types'
export {
  BrowserWindow,
  Notification,
  Menu,
  NativeImage,
  SessionShim,
  AppShim,
  VirtualWebContents,
  normalizeOpenDialogResult,
  normalizeSaveDialogResult,
  normalizeMessageBoxResult,
  INSECURE_SAFE_STORAGE_PREFIX,
  DEFAULT_APP_VERSION,
  DEFAULT_APP_LOCALE,
  __dropRuntimeForTests,
}
export type { ShimRuntime, DialogLike, ShellLike, SafeStorageImpl, WebFrameLike, IpcRendererLike, ContextBridgeLike, NativeImageFactory, SessionModule, NetModule, SyncDialogKind, DockLike } from './core'

const rt = getRuntime()

// ---- host configuration & diagnostics ----
export const configureHost = rt.configureHost
export const getHostEnvironment = rt.getHostEnvironment
export const setHostPlatform = rt.setHostPlatform
export const getHostPlatform = rt.getHostPlatform
export const resetHostForTests = rt.resetHostForTests
export const getShimWarnings = rt.getShimWarnings
export const clearShimWarnings = rt.clearShimWarnings
export const getSentNotifications = rt.getSentNotifications
export const getQuitCalls = rt.getQuitCalls

// ---- Electron-compatible API objects ----
export const app = rt.app
export const commandLine = rt.commandLine
export const ipcMain = rt.ipcMain
export const dialog = rt.dialog
export const shell = rt.shell
export const safeStorage = rt.safeStorage
export const nativeImage = rt.nativeImage
export const session = rt.session
export const net = rt.net
export const webFrame = rt.webFrame
export const ipcRenderer = rt.ipcRenderer
export const contextBridge = rt.contextBridge

// ---- unused upstream Electron exports: warn-on-access Proxy placeholders ----
export const autoUpdater = rt.placeholders.autoUpdater
export const clipboard = rt.placeholders.clipboard
export const globalShortcut = rt.placeholders.globalShortcut
export const powerSaveBlocker = rt.placeholders.powerSaveBlocker
export const Tray = rt.placeholders.Tray
export const screen = rt.placeholders.screen
export const crashReporter = rt.placeholders.crashReporter
export const desktopCapturer = rt.placeholders.desktopCapturer

// ---- host bridge helpers (not part of Electron) ----
/** Invoke an `ipcMain.handle` handler as if the renderer called `ipcRenderer.invoke(channel, ...args)`. */
export const invokeFromRenderer = rt.invokeFromRenderer
/** Deliver an `ipcMain.on` event as if the renderer called `ipcRenderer.send(channel, ...args)`. */
export const emitFromRenderer = rt.emitFromRenderer
/** Set the WebContents-like object used as `event.sender` for subsequent renderer calls (`null` restores the default). */
export const setSender = rt.setSender
/** Get the current event sender (lazily creating a standalone virtual WebContents). */
export const getSender = rt.getSender
/** Bulk-register invoke handlers from a `{ channel: handler }` table (or `{ channels: {...} }`); returns an unregister function. */
export const registerIpcHandlersFrom = rt.registerIpcHandlersFrom

/** Push a preset result consumed by the next `dialog.show*Sync()` call of that kind. */
export const queueSyncDialogResult = rt.queueSyncDialogResult
/** Clear queued sync-dialog presets (all kinds when omitted). */
export const clearSyncDialogQueue = rt.clearSyncDialogQueue

/** Emit a notification event on a live shim Notification (by instance or id); host uses this for Android clicks/closes. */
export const dispatchNotificationEvent = rt.dispatchNotificationEvent

/** Convenience for host bridges: create a standalone virtual WebContents usable with `setSender()`. */
export function createVirtualSender(options: { id?: number; url?: string } = {}): WebContents {
  return new VirtualWebContents({ id: options.id ?? 1, url: options.url ?? 'https://localhost/' })
}

/** Read the APIs recorded by the `contextBridge.exposeInMainWorld` placeholder. */
export function getExposedInMainWorld(): Record<string, unknown> {
  return Object.fromEntries(rt.exposedInMainWorld)
}

const electronDefault = {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Notification,
  safeStorage,
  Menu,
  nativeImage,
  session,
  net,
  webFrame,
  ipcRenderer,
  contextBridge,
  autoUpdater,
  clipboard,
  globalShortcut,
  powerSaveBlocker,
  Tray,
  screen,
  crashReporter,
  desktopCapturer,
}

export default electronDefault

// Compile-time sanity: these types are part of the public surface.
export type ElectronShimDefault = typeof electronDefault
export type { HostEnvironment, NotificationPayload }
