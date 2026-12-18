import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import * as ns from '../dist/index.mjs'
import {
  session, net, webFrame, ipcRenderer, contextBridge, resetHostForTests, getShimWarnings, clearShimWarnings,
  getExposedInMainWorld, default as electronDefault, app, BrowserWindow, ipcMain, dialog, shell, Notification,
  safeStorage, Menu, nativeImage, autoUpdater, clipboard, globalShortcut, powerSaveBlocker, Tray, screen,
  crashReporter, desktopCapturer,
} from '../dist/index.mjs'

beforeEach(() => {
  resetHostForTests()
  clearShimWarnings()
})
afterEach(() => { resetHostForTests() })

test('module surface: named exports and default object mirror Electron API names', () => {
  for (const [name, value] of Object.entries({
    app, BrowserWindow, ipcMain, dialog, shell, Notification, safeStorage, Menu, nativeImage, autoUpdater,
    clipboard, globalShortcut, powerSaveBlocker, Tray, screen, crashReporter, desktopCapturer,
    session, net, webFrame, ipcRenderer, contextBridge,
  })) {
    assert.ok(value !== undefined, `${name} is exported`)
    assert.equal(electronDefault[name], value, `default.${name} === named ${name}`)
  }
  assert.equal(electronDefault.app, app)
  assert.equal(electronDefault.BrowserWindow, BrowserWindow)
  assert.equal(typeof ns.configureHost, 'function')
  assert.equal(typeof ns.resetHostForTests, 'function')
  assert.equal(typeof ns.invokeFromRenderer, 'function')
  assert.equal(typeof ns.emitFromRenderer, 'function')
  assert.equal(typeof ns.setSender, 'function')
  assert.equal(typeof ns.registerIpcHandlersFrom, 'function')
})

test('session: defaultSession/fromPartition cache, setProxy records warning and resolves', async () => {
  assert.equal(typeof session.defaultSession.setProxy, 'function')
  assert.equal(session.fromPartition('persist:book'), session.fromPartition('persist:book'))
  assert.notEqual(session.fromPartition('persist:book'), session.defaultSession)
  assert.equal(session.fromPath('/somewhere'), session.defaultSession)

  await session.defaultSession.setProxy({ proxyRules: 'http=127.0.0.1:7890', mode: 'fixed_servers' })
  assert.deepEqual(session.defaultSession.proxyConfig, { proxyRules: 'http=127.0.0.1:7890', mode: 'fixed_servers' })
  await session.defaultSession.setProxy({ proxyRules: 'http=127.0.0.1:7890', mode: 'fixed_servers' })
  const warns = getShimWarnings().filter((w) => w.code === 'session.setProxy')
  assert.equal(warns.length, 1, 'setProxy warning is recorded once per session')
  assert.match(warns[0].message, /不设置系统代理/)

  assert.equal(await session.defaultSession.resolveProxy('https://example.com'), 'DIRECT')
  assert.equal(await session.defaultSession.clearCache(), undefined)
  assert.equal(await session.defaultSession.clearStorageData({ storages: ['cookies'] }), undefined)

  let handler
  session.defaultSession.setPermissionRequestHandler((...args) => { handler = args })
  session.defaultSession.setPermissionCheckHandler(() => true)
  session.defaultSession.setCertificateVerifyProc(() => 0)
  assert.equal(typeof session.defaultSession.handlers.permissionRequest, 'function')
  assert.equal(session.defaultSession.handlers.permissionCheck(), true)
  session.defaultSession.setUserAgent('Pagekin-Android/1.0')
  assert.equal(session.defaultSession.userAgent, 'Pagekin-Android/1.0')
  const codes = getShimWarnings().map((w) => w.code)
  assert.ok(codes.includes('session.placeholder'))
})

test('net: fetch delegates to Node global fetch, isOnline true, request/resolveHost fail loudly', async () => {
  assert.equal(net.isOnline(), true)
  const response = await net.fetch('data:text/plain;charset=utf-8,hello%20pagekin')
  assert.equal(await response.text(), 'hello pagekin')
  assert.equal(typeof net.fetch, 'function')

  assert.throws(() => net.request({ url: 'https://example.com' }), /not implemented/)
  await assert.rejects(net.resolveHost('example.com'), /not implemented/)
  const codes = getShimWarnings().map((w) => w.code)
  assert.ok(codes.includes('net.request'))
  assert.ok(codes.includes('net.resolveHost'))
})

test('unused Electron exports are warn-on-access Proxy placeholders (never silent)', () => {
  assert.equal(autoUpdater.then, undefined, 'await must not hang on placeholders')
  assert.equal(getShimWarnings().length, 0, 'reading .then is not recorded as a warning')

  const read = clipboard.readText()
  assert.ok(read !== undefined)
  const codes = getShimWarnings().map((w) => w.code)
  assert.ok(codes.includes('placeholder.access'))
  const msg = getShimWarnings()[0].message
  assert.match(msg, /electron\.clipboard\.readText/)
  assert.match(msg, /占位 Proxy/)

  clearShimWarnings()
  const tray = new Tray({ title: 'x' })
  assert.ok(tray !== undefined)
  tray.setToolTip('x')
  assert.ok(getShimWarnings().some((w) => w.code === 'placeholder.call' && w.message.includes('new electron.Tray()')))
  assert.ok(getShimWarnings().some((w) => w.code === 'placeholder.access' && w.message.includes('Tray().setToolTip')))

  assert.ok(String(screen) !== '')
  assert.equal(String(globalShortcut).length > 0, true)
})

test('webFrame: in-memory zoom state placeholder with warning, validates numbers', () => {
  assert.equal(webFrame.getZoomLevel(), 0)
  assert.ok(Math.abs(webFrame.getZoomFactor() - 1) < 1e-9)
  webFrame.setZoomLevel(2)
  assert.equal(webFrame.getZoomLevel(), 2)
  assert.ok(Math.abs(webFrame.getZoomFactor() - 1.44) < 1e-9)
  webFrame.setZoomFactor(1.2)
  assert.ok(Math.abs(webFrame.getZoomLevel() - 1) < 1e-9)
  assert.throws(() => webFrame.setZoomLevel(Number.NaN), TypeError)
  assert.throws(() => webFrame.setZoomFactor(0), TypeError)
  const warns = getShimWarnings().filter((w) => w.code === 'webFrame.placeholder')
  assert.equal(warns.length, 1)
  assert.match(warns[0].message, /不驱动 Android WebView/)
})

test('ipcRenderer: invoke rejects, send/sendSync warn, local EventEmitter listeners still work', async () => {
  await assert.rejects(ipcRenderer.invoke('project:list'), /ipcRenderer is not available in the Node host/)
  assert.doesNotThrow(() => ipcRenderer.send('client:log', { level: 'info' }))
  assert.equal(ipcRenderer.sendSync('config:get', {}), undefined)
  let got
  const listener = (value) => { got = value }
  ipcRenderer.on('demo:event', listener)
  ipcRenderer.emit('demo:event', { ok: true })
  assert.deepEqual(got, { ok: true })
  ipcRenderer.removeListener('demo:event', listener)
  const codes = getShimWarnings().map((w) => w.code)
  assert.ok(codes.filter((c) => c === 'ipcRenderer.placeholder').length >= 3)
})

test('contextBridge.exposeInMainWorld records the API and warns; re-exposing replaces', () => {
  const api = { invoke: () => {}, on: () => () => {}, once: () => {}, send: () => {} }
  contextBridge.exposeInMainWorld('aiNovelAPI', api)
  assert.equal(getExposedInMainWorld().aiNovelAPI, api)
  contextBridge.exposeInMainWorld('aiNovelAPI', api)
  assert.equal(getShimWarnings().filter((w) => w.code === 'contextBridge.placeholder').length, 1)
  assert.throws(() => contextBridge.exposeInMainWorld('', {}), TypeError)
})
