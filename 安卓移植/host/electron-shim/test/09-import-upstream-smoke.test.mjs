// Real upstream module smoke tests.
//
// scripts/build-smoke.mjs bundles these upstream modules (read-only) in two integration forms:
//   A. esbuild alias { electron: dist/index.mjs } -> artifacts/smoke/upstream-smoke-alias.mjs
//   B. node_modules/electron shim (electron external) -> artifacts/smoke/node_modules-mode/{app-bundle.mjs,app-bundle.cjs}
// This file imports the bundles, drives upstream functions, and verifies the shim carries them.
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as shim from '../dist/index.mjs'
import {
  app, ipcMain, BrowserWindow, Menu, shell, invokeFromRenderer, setSender, configureHost, resetHostForTests,
  getQuitCalls, getShimWarnings, getHostEnvironment,
} from '../dist/index.mjs'
import { makeTempDir, removeDir, fakePng, captureConsole } from '../support/helpers.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const smokeDir = path.join(projectRoot, 'artifacts', 'smoke')
const aliasBundlePath = path.join(smokeDir, 'upstream-smoke-alias.mjs')
const nmDir = path.join(smokeDir, 'node_modules-mode')
const nmShimEsmPath = path.join(nmDir, 'node_modules', 'electron', 'index.mjs')
const nmShimCjsPath = path.join(nmDir, 'node_modules', 'electron', 'index.cjs')
const nmEsmBundlePath = path.join(nmDir, 'app-bundle.mjs')
const nmCjsBundlePath = path.join(nmDir, 'app-bundle.cjs')

const require = createRequire(import.meta.url)
const tempDirs = []
function tempDir(prefix) {
  const dir = makeTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

let alias
let nmShim
let nmBundle
let cjsBundle
let distCjs
let globalRootAlias
let legacyRootAlias
let globalRootNm

before(async () => {
  for (const file of [aliasBundlePath, nmShimEsmPath, nmShimCjsPath, nmEsmBundlePath, nmCjsBundlePath]) {
    assert.equal(fs.existsSync(file), true, `missing smoke artifact ${path.relative(projectRoot, file)}; run node scripts/build-smoke.mjs`)
  }
  alias = await import(pathToFileURL(aliasBundlePath).href)
  nmShim = await import(pathToFileURL(nmShimEsmPath).href)
  nmBundle = await import(pathToFileURL(nmEsmBundlePath).href)
  cjsBundle = require(nmCjsBundlePath)
  distCjs = require(path.join(projectRoot, 'dist', 'index.cjs'))

  // Each bundle contains its own copy of electron/services/app-data-locator (module state is per bundle).
  // Install a global data locator for the alias bundle and the node_modules ESM bundle so that
  // electron/utils/remembered-dialog.ts can read/write real config files in temp dirs.
  const locatorBase = tempDir('shim-smoke-locator-')
  legacyRootAlias = path.join(locatorBase, 'legacy-alias')
  globalRootAlias = path.join(locatorBase, 'global-alias')
  globalRootNm = path.join(locatorBase, 'global-nm')
  alias.appDataLocator.installGlobalDataLocator(globalRootAlias, 'smoke-alias', legacyRootAlias)
  nmBundle.appDataLocator.installGlobalDataLocator(globalRootNm, 'smoke-nm', path.join(locatorBase, 'legacy-nm'))
})

beforeEach(() => { resetHostForTests() })

after(() => {
  resetHostForTests()
  for (const dir of tempDirs) removeDir(dir)
})

test('smoke artifacts: alias bundle has no leftover electron specifiers; node_modules/electron resolves locally', () => {
  const aliasText = fs.readFileSync(aliasBundlePath, 'utf8')
  assert.equal(/(?:from\s+|require\d*\()\s*["']electron["']/.test(aliasText), false, 'esbuild alias rewrote every electron import')
  const nmEsmText = fs.readFileSync(nmEsmBundlePath, 'utf8')
  assert.match(nmEsmText, /from\s+["']electron["']/, 'node_modules-mode ESM bundle keeps electron external')
  assert.match(fs.readFileSync(nmCjsBundlePath, 'utf8'), /require\(\s*["']electron["']\s*\)/, 'node_modules-mode CJS bundle keeps electron external')

  const fromNmDir = createRequire(path.join(nmDir, 'probe.cjs'))
  assert.equal(fromNmDir.resolve('electron'), nmShimCjsPath)
  const shimPkg = JSON.parse(fs.readFileSync(path.join(nmDir, 'node_modules', 'electron', 'package.json'), 'utf8'))
  assert.equal(shimPkg.main, './index.cjs')
  assert.equal(shimPkg.exports['.'].import, './index.mjs')
  assert.equal(shimPkg.exports['.'].require, './index.cjs')

  const log = fs.readFileSync(path.join(projectRoot, 'artifacts', 'smoke-build.txt'), 'utf8')
  assert.match(log, /leftoverElectronSpecifiers=0/)
  assert.match(log, /upstreamModules=\d+/)

  // namespace import surface (used by upstream `import * as electron` for Object.keys(electron))
  const keys = Object.keys(alias.shim)
  assert.ok(keys.length >= 24, `namespace exports: ${keys.length}`)
  for (const name of ['app', 'BrowserWindow', 'ipcMain', 'dialog', 'shell', 'Notification', 'safeStorage', 'Menu', 'nativeImage', 'session', 'net', 'ipcRenderer', 'contextBridge', 'webFrame']) {
    assert.ok(keys.includes(name), `namespace export ${name}`)
  }
})

test('all shim copies (dist ESM, dist CJS, alias bundle, node_modules shim copy) share one runtime', () => {
  assert.equal(alias.shim.app, app)
  assert.equal(nmShim.app, app)
  assert.equal(nmBundle.shim.app, app)
  assert.equal(cjsBundle.shim.app, app)
  assert.equal(distCjs.app, app)
  assert.equal(alias.shim.ipcMain, ipcMain)
  assert.equal(nmShim.configureHost, shim.configureHost)

  // configuring through one copy is visible through every copy
  distCjs.configureHost({ version: '7.7.7-smoke' })
  assert.equal(alias.shim.app.getVersion(), '7.7.7-smoke')
  assert.equal(cjsBundle.shim.app.getVersion(), '7.7.7-smoke')
  assert.equal(getHostEnvironment().version, '7.7.7-smoke')
  configureHost({ version: '1.5.6' })
  assert.equal(nmShim.app.getVersion(), '1.5.6')
})

test('upstream electron/ipc/handle.ts: handle(), sanitization, publicIpcResult, guardIpcRegistration', async () => {
  const dir = tempDir('shim-smoke-handle-')
  configureHost({ dataDir: dir })
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)

  alias.ipcHandle.handle('smoke:echo', async (event, value) => ({
    value, senderId: event.sender.id, sameFrame: event.senderFrame === event.sender.mainFrame, ports: event.ports.length,
  }))
  assert.deepEqual(await invokeFromRenderer('smoke:echo', { text: '书童', n: 7 }), {
    value: { text: '书童', n: 7 }, senderId: win.webContents.id, sameFrame: true, ports: 0,
  })

  const errSpy = captureConsole('error')
  try {
    // unregistered raw error => generic IPC_HANDLER_FAILED for the renderer, raw error only in the main-process log
    alias.ipcHandle.handle('smoke:throw-raw', () => { throw new Error("SQLITE_CANTOPEN: C:\\Users\\writer\\Books\\A\\project.db") })
    await assert.rejects(invokeFromRenderer('smoke:throw-raw'), (error) => {
      assert.equal(error.message, 'IPC_HANDLER_FAILED')
      assert.equal(error.message.includes('SQLITE'), false)
      return true
    })
    assert.ok(errSpy.calls.some((args) => String(args[0]).includes('smoke:throw-raw')))

    // registered code passes through as the same error instance (class name preserved)
    class ProjectSessionStaleError extends Error {
      constructor() { super('PROJECT_SESSION_STALE'); this.name = 'ProjectSessionStaleError' }
    }
    const stale = new ProjectSessionStaleError()
    alias.ipcHandle.handle('smoke:throw-stale', () => { throw stale })
    await assert.rejects(invokeFromRenderer('smoke:throw-stale'), (error) => error === stale)

    // failed envelope results: raw error text is replaced by IPC_HANDLER_FAILED
    alias.ipcHandle.handle('smoke:fail-envelope', () => ({ success: false, processed: 0, error: 'raw C:\\secret path' }))
    assert.deepEqual(await invokeFromRenderer('smoke:fail-envelope'), { success: false, processed: 0, error: 'IPC_HANDLER_FAILED' })
    alias.ipcHandle.handle('smoke:ok-envelope', () => ({ success: true, docId: 'doc-1' }))
    assert.deepEqual(await invokeFromRenderer('smoke:ok-envelope'), { success: true, docId: 'doc-1' })
  } finally {
    errSpy.restore()
  }

  // guardIpcRegistration(ipcMain, rejectUnlistedIpc(false)): direct ipcMain.handle throws; handle() from handle.ts works
  alias.ipcHandle.guardIpcRegistration(ipcMain, alias.ipcHandle.rejectUnlistedIpc(false))
  const guardErr = captureConsole('error')
  try {
    assert.throws(() => ipcMain.handle('smoke:direct', () => 'nope'), /没有经 electron\/ipc\/handle\.ts 的 handle\(\) 注册/)
    alias.ipcHandle.handle('smoke:through-guard', (_event, left, right) => left * right)
    assert.equal(await invokeFromRenderer('smoke:through-guard', 6, 7), 42)
    // the guard also wraps handleOnce
    alias.ipcHandle.handle('smoke:once-handle', () => 'once-ok')
    assert.equal(await invokeFromRenderer('smoke:once-handle'), 'once-ok')
  } finally {
    guardErr.restore()
    resetHostForTests()
  }

  // packaged variant (rejectUnlistedIpc(true)): direct registration is wrapped in the same sanitizer instead of throwing
  alias.ipcHandle.guardIpcRegistration(ipcMain, alias.ipcHandle.rejectUnlistedIpc(true))
  const packagedSpy = captureConsole('error')
  try {
    ipcMain.handle('smoke:packaged-direct', () => { throw new Error('SQLITE_CANTOPEN C:\\secret') })
    await assert.rejects(invokeFromRenderer('smoke:packaged-direct'), (error) => error.message === 'IPC_HANDLER_FAILED')
    assert.equal(errSpy.calls.length >= 0, true)
  } finally {
    packagedSpy.restore()
    resetHostForTests()
  }
  assert.equal(typeof alias.ipcHandle.publicIpcError, 'function')
  assert.equal(typeof alias.ipcHandle.publicIpcResult, 'function')
})

test('upstream electron/utils/remembered-dialog.ts + app-data-locator: dialog options/return values and remembered dirs', async () => {
  const base = tempDir('shim-smoke-dialog-')
  const dataDir = path.join(base, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const booksDir = path.join(base, 'books')
  const projectDir = path.join(base, 'projects', 'new-book')
  const savesDir = path.join(base, 'saves')
  for (const d of [booksDir, projectDir, savesDir]) fs.mkdirSync(d, { recursive: true })

  const calls = []
  let nextOpen = [path.join(booksDir, 'novel.txt')]
  let nextDir = { canceled: false, filePaths: [projectDir] }
  let nextSave = path.join(savesDir, 'backup.pkarchive')
  configureHost({
    dataDir,
    pickFiles: async (options) => { calls.push(['pickFiles', options]); return nextOpen },
    pickDirectory: async (options) => { calls.push(['pickDirectory', options]); return nextDir },
    saveFile: async (options) => { calls.push(['saveFile', options]); return nextSave },
  })

  // 1) first open: no remembered directory yet -> options pass through untouched
  const openOptions = { title: '选择参考小说文件', properties: ['openFile', 'multiSelections'], filters: [{ name: '小说文件', extensions: ['txt', 'md'] }] }
  const first = await alias.rememberedDialog.showOpenDialogInLastDirectory('import-source', openOptions)
  assert.deepEqual(first, { canceled: false, filePaths: [path.join(booksDir, 'novel.txt')] })
  assert.equal(calls[0][0], 'pickFiles')
  assert.deepEqual(calls[0][1], openOptions)
  assert.equal('defaultPath' in calls[0][1], false)

  // upstream wrote the remembered directory into the global config
  const configPath = path.join(globalRootAlias, 'config.json')
  assert.equal(fs.existsSync(configPath), true)
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  assert.equal(config.dialogDirectories['import-source'], booksDir)

  // 2) second open of the same kind gets defaultPath = remembered directory; canceled keeps memory
  nextOpen = { canceled: true, filePaths: [] }
  const second = await alias.rememberedDialog.showOpenDialogInLastDirectory('import-source', { title: '再次选择', properties: ['openFile'] })
  assert.deepEqual(second, { canceled: true, filePaths: [] })
  assert.equal(calls[1][1].defaultPath, booksDir)
  assert.equal(calls[1][1].title, '再次选择')

  // 3) openDirectory remembers the directory itself (not dirname)
  const pickedDir = await alias.rememberedDialog.showOpenDialogInLastDirectory('project-open', { properties: ['openDirectory', 'createDirectory'] })
  assert.deepEqual(pickedDir, { canceled: false, filePaths: [projectDir] })
  assert.equal(calls[2][0], 'pickDirectory')
  await alias.rememberedDialog.showOpenDialogInLastDirectory('project-open', { properties: ['openDirectory'] })
  assert.equal(calls[3][1].defaultPath, projectDir)

  // 4) save dialog remembers dirname(filePath) and joins remembered dir with defaultPath on the next call
  const saved = await alias.rememberedDialog.showSaveDialogInLastDirectory('project-archive', { defaultPath: 'backup.pkarchive', filters: [{ name: 'AI Novel Archive', extensions: ['pkarchive'] }] })
  assert.deepEqual(saved, { canceled: false, filePath: path.join(savesDir, 'backup.pkarchive') })
  assert.equal(calls[4][0], 'saveFile')
  assert.equal(calls[4][1].defaultPath, 'backup.pkarchive')
  nextSave = null
  const canceledSave = await alias.rememberedDialog.showSaveDialogInLastDirectory('project-archive', { defaultPath: 'second.pkarchive' })
  assert.deepEqual(canceledSave, { canceled: true, filePath: '' })
  assert.equal(calls[5][1].defaultPath, path.join(savesDir, 'second.pkarchive'))

  // 5) no host picker at all: upstream still gets Electron's canceled shape (shim warns instead of crashing)
  resetHostForTests()
  const noHost = await alias.rememberedDialog.showOpenDialogInLastDirectory('import-source', { properties: ['openFile'] })
  assert.deepEqual(noHost, { canceled: true, filePaths: [] })
  assert.ok(getShimWarnings().some((w) => w.code === 'dialog.host-missing'))
})

test('upstream electron/services/import-source-identity-secret.ts: app.getPath(userData) secret file is created and reused', () => {
  const dirA = tempDir('shim-smoke-secret-a-')
  configureHost({ dataDir: dirA })
  const first = alias.importSecret.loadApplicationImportSourceSecret()
  assert.equal(Buffer.isBuffer(first), true)
  assert.equal(first.byteLength, 32)
  const fileA = path.join(dirA, 'import-source-identity.secret')
  assert.equal(fs.existsSync(fileA), true)
  assert.deepEqual(fs.readFileSync(fileA), first)
  const second = alias.importSecret.loadApplicationImportSourceSecret()
  assert.equal(second.equals(first), true, 'existing secret is reused')

  const dirB = tempDir('shim-smoke-secret-b-')
  configureHost({ dataDir: dirB })
  const third = nmBundle.importSecret.loadApplicationImportSourceSecret()
  assert.equal(third.byteLength, 32)
  assert.equal(third.equals(first), false, 'different dataDir gets a different secret')
  assert.equal(fs.existsSync(path.join(dirB, 'import-source-identity.secret')), true)

  // app.setPath('userData', ...) overrides where the secret lands
  const dirC = tempDir('shim-smoke-secret-c-')
  app.setPath('userData', dirC)
  const fourth = alias.importSecret.loadApplicationImportSourceSecret()
  assert.equal(fs.existsSync(path.join(dirC, 'import-source-identity.secret')), true)
  assert.deepEqual(fs.readFileSync(path.join(dirC, 'import-source-identity.secret')), fourth)
})

test('upstream electron/controllers/startup-controller.ts: trusted webContents sender (identity + mainFrame.url) passes', async () => {
  const dir = tempDir('shim-smoke-startup-')
  const opened = []
  const rendererUrl = 'https://localhost/'
  configureHost({ dataDir: dir })
  const win = new BrowserWindow({ show: false })
  await win.loadURL(rendererUrl)
  setSender(win.webContents)
  alias.startupController.registerStartupController({
    ipc: { handle: alias.ipcHandle.handle },
    getTrustedSender: () => win.webContents,
    rendererUrl,
    getGlobalGeneration: () => 'gen-smoke-1',
    getBlockedCode: () => undefined,
    getMissingFileHelper: () => undefined,
    openFileHelperGuide: async (locale) => { opened.push(locale) },
  })

  const state = await invokeFromRenderer('startup:get-state')
  assert.equal(state.state, 'ready')
  assert.equal(state.globalGeneration, 'gen-smoke-1')
  assert.equal(typeof state.launchId, 'string')
  assert.equal(state.appearanceRevisionFloor, undefined)

  // a hash on the renderer URL is ignored by isTrustedStartupSender
  await win.loadURL('https://localhost/#/book/ch-1')
  assert.equal((await invokeFromRenderer('startup:get-state')).state, 'ready')

  // guide opener: trusted call succeeds and forwards the locale
  assert.equal(await invokeFromRenderer('startup:open-file-helper-guide', 'zh-CN'), true)
  assert.deepEqual(opened, ['zh-CN'])

  // a different sender (not the trusted webContents instance) is rejected by the upstream trust check
  setSender(shim.createVirtualSender({ id: 99, url: 'https://localhost/' }))
  assert.deepEqual(await invokeFromRenderer('startup:get-state'), { state: 'blocked' })
  assert.equal(await invokeFromRenderer('startup:open-file-helper-guide', 'zh-CN'), false)
  setSender(win.webContents)
})

test('upstream electron/controllers/window-controller.ts: IPC window ops and close guard + app.quit() handshake', async () => {
  const dir = tempDir('shim-smoke-window-')
  const sent = []
  const quits = []
  configureHost({ dataDir: dir, sendToRenderer: (channel, ...args) => sent.push([channel, ...args]), quit: (code) => quits.push(code) })

  const win = new BrowserWindow({ width: 1440, height: 900, title: '书童' })
  setSender(win.webContents)
  alias.windowController.registerWindowController()
  alias.windowController.installWindowCloseGuard(win)

  // window:minimize / window:toggle-maximize through the real controller handlers
  assert.deepEqual(await invokeFromRenderer('window:minimize'), { success: true })
  assert.equal(win.isMinimized(), true)
  assert.equal(win.isFocused(), false)
  assert.deepEqual(await invokeFromRenderer('window:toggle-maximize'), { success: true, maximized: true })
  assert.equal(win.isMaximized(), true)
  assert.deepEqual(await invokeFromRenderer('window:toggle-maximize'), { success: true, maximized: false })
  assert.equal(win.isMaximized(), false)
  assert.deepEqual(await invokeFromRenderer('window:hold-session-end', null), { success: true })

  // quit attempt #1: intercepted by the close guard, renderer receives window:close-requested
  app.quit()
  assert.equal(win.isDestroyed(), false)
  assert.deepEqual(quits, [], 'quit is held until the renderer answers')
  const request1 = sent.find((entry) => entry[0] === 'window:close-requested')
  assert.ok(request1, 'window:close-requested was sent through host.sendToRenderer')
  assert.match(request1[1].requestId, new RegExp(`^${win.id}:\\d+$`))
  const id1 = request1[1].requestId

  // cancel -> window survives, stale answer afterwards is rejected
  assert.deepEqual(await invokeFromRenderer('window:resolve-close', id1, 'cancel'), { success: true })
  assert.equal(win.isDestroyed(), false)
  assert.deepEqual(await invokeFromRenderer('window:resolve-close', id1, 'proceed'), { success: false })

  // quit attempt #2: a fresh request id is issued; approving it completes destroy + app.quit() -> host.quit(0)
  app.quit()
  const requests = sent.filter((entry) => entry[0] === 'window:close-requested')
  assert.equal(requests.length, 2)
  const id2 = requests[1][1].requestId
  assert.notEqual(id2, id1)
  assert.deepEqual(await invokeFromRenderer('window:resolve-close', id2, 'proceed'), { success: true })
  assert.equal(win.isDestroyed(), true)
  assert.deepEqual(quits, [0], 'host.quit(0) runs exactly once after the renderer approves')
  assert.equal(win.webContents.sentMessages.some((m) => m.channel === 'window:close-requested'), true)

  // window:close when the renderer is gone maps to success: false
  assert.deepEqual(await invokeFromRenderer('window:minimize'), { success: false })
  // invalid decision
  assert.deepEqual(await invokeFromRenderer('window:resolve-close', 'bogus', 'maybe'), { success: false })
})

test('upstream application-menu.ts, avatar-image.ts, official-homepage-navigation.ts work on Menu/nativeImage/shell', async () => {
  alias.applicationMenu.installApplicationMenu()
  const menu = Menu.getApplicationMenu()
  assert.ok(menu && Array.isArray(menu.items))
  // installApplicationMenu() adds { role: 'appMenu' } only on process.platform === 'darwin'
  const expectedItems = process.platform === 'darwin' ? 6 : 5
  assert.equal(menu.items.length, expectedItems, 'fileMenu, editMenu, View, windowMenu, help (+ appMenu only on darwin)')
  assert.deepEqual(menu.items.slice(-5).map((item) => item.role ?? item.label), ['fileMenu', 'editMenu', 'View', 'windowMenu', 'help'])
  assert.equal(menu.items[2].submenu.length, 5)

  const png = fakePng(1024, 512, 4096)
  assert.equal(alias.avatarImage.detectAvatarExtension(png), 'png')
  assert.equal(alias.avatarImage.avatarMime('jpg'), 'image/jpeg')
  assert.equal(alias.avatarImage.avatarMime('webp'), 'image/webp')
  const compressed = alias.avatarImage.compressAvatarImage(png, 'png')
  assert.equal(compressed.bytes, png, 'without an image encoder in the shim, original avatar bytes are kept')
  assert.equal(compressed.extension, 'png')

  const opened = []
  configureHost({ openExternal: async (url) => { opened.push(url); return true } })
  const { OFFICIAL_HOMEPAGE_URL, createOfficialHomepageWindowOpenHandler } = alias.officialHomepageNavigation
  const win = new BrowserWindow({ show: false })
  win.webContents.setWindowOpenHandler(createOfficialHomepageWindowOpenHandler({ openExternal: (url) => shell.openExternal(url) }))
  assert.deepEqual(win.webContents.requestWindowOpen(OFFICIAL_HOMEPAGE_URL), { action: 'deny' })
  assert.deepEqual(win.webContents.requestWindowOpen('https://untrusted.example/'), { action: 'deny' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(opened, [OFFICIAL_HOMEPAGE_URL])
})

test('upstream services/single-instance-runtime.ts: accepted via requestSingleInstanceLock, second-instance focuses window, lock denial quits', () => {
  const dir = tempDir('shim-smoke-single-')
  configureHost({ dataDir: dir })
  const win = new BrowserWindow({ show: false })
  win.minimize()
  assert.equal(win.isMinimized(), true)
  const accepted = alias.singleInstance.configureSingleInstanceRuntime({
    releaseSmokeRequested: false,
    requestLock: () => app.requestSingleInstanceLock(),
    quit: () => app.quit(),
    onSecondInstance: (listener) => { app.on('second-instance', () => listener()) },
    getWindow: () => win,
  })
  assert.equal(accepted, true)
  assert.equal(win.isMinimized(), true, 'configuring does not focus yet')
  app.emit('second-instance', {}, ['pagekin'], process.cwd(), {})
  assert.equal(win.isMinimized(), false, 'second-instance restores the minimized window')
  assert.equal(win.isVisible(), true)
  assert.equal(win.isFocused(), true)
  alias.singleInstance.focusExistingInstance(null)
  alias.singleInstance.focusExistingInstance(undefined)
  win.destroy()

  // host refuses the lock: runtime calls quit() -> app.quit() -> host.quit(0)
  const quits = []
  configureHost({ requestSingleInstanceLock: () => false, quit: (code) => quits.push(code) })
  const second = alias.singleInstance.configureSingleInstanceRuntime({
    releaseSmokeRequested: false,
    requestLock: () => app.requestSingleInstanceLock(),
    quit: () => app.quit(),
    onSecondInstance: () => { throw new Error('must not register when lock is refused') },
    getWindow: () => null,
  })
  assert.equal(second, false)
  assert.deepEqual(quits, [0])
  // releaseSmokeRequested short-circuits before requesting the lock
  assert.equal(alias.singleInstance.configureSingleInstanceRuntime({
    releaseSmokeRequested: true, requestLock: () => { throw new Error('must not be called') }, quit: () => {}, onSecondInstance: () => {}, getWindow: () => null,
  }), true)
})

test('node_modules/electron shim mode: ESM & CJS bundles resolve electron to the local shim package and share the runtime', async () => {
  // ESM bundle (import ... from 'electron') -> nmDir/node_modules/electron/index.mjs
  nmBundle.ipcHandle.handle('nm:echo', async (event, value) => ({ echoed: value, appVersion: nmBundle.shim.app.getVersion(), senderId: event.sender.id }))
  assert.deepEqual(await invokeFromRenderer('nm:echo', '通过node_modules'), { echoed: '通过node_modules', appVersion: '1.5.6', senderId: 1 })

  // CJS bundle (require('electron')) -> nmDir/node_modules/electron/index.cjs, same shared runtime
  assert.equal(typeof cjsBundle.ipcHandle.handle, 'function')
  cjsBundle.ipcHandle.handle('cjs:echo', (_event, left, right) => left + right)
  assert.equal(await invokeFromRenderer('cjs:echo', 20, 22), 42)
  assert.equal(cjsBundle.shim.safeStorage, shim.safeStorage)
  assert.equal(cjsBundle.shim.dialog, shim.dialog)

  // calling through the ESM shim copy also sees handlers registered by the CJS bundle
  assert.equal(await nmShim.invokeFromRenderer('cjs:echo', 1, 2), 3)

  // the desktop electron package inside Pagekin/node_modules is NOT what got resolved
  const resolved = createRequire(path.join(nmDir, 'probe.cjs')).resolve('electron')
  assert.equal(resolved.startsWith(nmDir), true, `resolved electron from ${resolved}`)
  assert.equal(resolved.endsWith(path.join('node_modules', 'electron', 'index.cjs')), true)
})

test('forwarding node_modules/electron shim example (make-node-modules-shim.mjs) resolves and shares the runtime', async () => {
  const exampleDir = path.join(projectRoot, 'artifacts', 'node_modules-shim-example', 'node_modules', 'electron')
  const exampleMjs = path.join(exampleDir, 'index.mjs')
  assert.equal(fs.existsSync(exampleMjs), true, 'build-smoke.mjs generates the forwarding example')
  assert.match(fs.readFileSync(path.join(exampleDir, 'index.mjs'), 'utf8'), /export \* from/)
  assert.match(fs.readFileSync(path.join(exampleDir, 'index.cjs'), 'utf8'), /module\.exports = require\(/)
  const esm = await import(pathToFileURL(exampleMjs).href)
  assert.equal(esm.app, app)
  assert.equal(esm.ipcMain, ipcMain)
  const exampleRequire = createRequire(path.join(projectRoot, 'artifacts', 'node_modules-shim-example', 'probe.cjs'))
  assert.equal(exampleRequire.resolve('electron'), path.join(exampleDir, 'index.cjs'))
  const cjs = exampleRequire('electron')
  assert.equal(cjs.app, app)
  assert.equal(cjs.configureHost, shim.configureHost)
  cjs.configureHost({ locale: 'en-US' })
  assert.equal(esm.app.getLocale(), 'en-US')
})

test('CJS require of the shim package (dist/index.cjs) exposes the same named API and shares state', async () => {
  assert.equal(distCjs.default.app, distCjs.app)
  assert.equal(typeof distCjs.configureHost, 'function')
  distCjs.ipcMain.handle('cjs-shim:ping', () => 'pong')
  assert.equal(await invokeFromRenderer('cjs-shim:ping'), 'pong')
  distCjs.configureHost({ locale: 'ja-JP' })
  assert.equal(app.getLocale(), 'ja-JP')
  assert.equal(alias.shim.app.getLocale(), 'ja-JP')
  distCjs.resetHostForTests()
  assert.equal(app.getLocale(), 'zh-CN')
})
