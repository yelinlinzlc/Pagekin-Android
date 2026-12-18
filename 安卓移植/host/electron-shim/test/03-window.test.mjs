import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app, BrowserWindow, configureHost, resetHostForTests, getShimWarnings, clearShimWarnings, invokeFromRenderer, setSender, ipcMain,
} from '../dist/index.mjs'

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('new BrowserWindow records options, registers in getAllWindows/fromWebContents/fromId', () => {
  const options = {
    width: 1440, height: 900, minWidth: 1024, minHeight: 640, title: '书童', frame: false,
    backgroundColor: '#1e1e1e', webPreferences: { preload: '/x/preload.mjs', nodeIntegration: false, contextIsolation: true },
  }
  const win = new BrowserWindow(options)
  assert.equal(win.options.width, 1440)
  assert.equal(win.options.title, '书童')
  assert.deepEqual(win.options.webPreferences, options.webPreferences)
  assert.notEqual(win.options.webPreferences, options.webPreferences, 'options are defensively copied')
  assert.ok(win.id > 0)
  assert.ok(win.webContents.id > 0)
  assert.equal(win.isDestroyed(), false)
  assert.equal(win.isFocused(), true, 'visible window starts focused')
  assert.equal(win.isVisible(), true)
  assert.deepEqual(BrowserWindow.getAllWindows(), [win])
  assert.equal(BrowserWindow.fromWebContents(win.webContents), win)
  assert.equal(BrowserWindow.fromId(win.id), win)
  assert.equal(BrowserWindow.getFocusedWindow(), win)
  assert.equal(win.webContents.owner, win)

  const hidden = new BrowserWindow({ show: false })
  assert.equal(hidden.isFocused(), false)
  assert.equal(hidden.isVisible(), false)
  assert.deepEqual(BrowserWindow.getAllWindows(), [win, hidden])
  assert.equal(BrowserWindow.getFocusedWindow(), win)
  assert.equal(BrowserWindow.fromWebContents({ id: 1 }), null)
  assert.equal(BrowserWindow.fromWebContents(null), null)
  assert.throws(() => new BrowserWindow(null), TypeError)
})

test('webContents.send forwards (channel, ...args) to host.sendToRenderer and records sentMessages', () => {
  const calls = []
  configureHost({ sendToRenderer: (channel, ...args) => { calls.push([channel, ...args]) } })
  const win = new BrowserWindow({ show: false })
  win.webContents.send('update:state', { phase: 'idle' })
  win.webContents.send('writing-stats:changed', { words: 1 }, 'extra')
  assert.deepEqual(calls, [
    ['update:state', { phase: 'idle' }],
    ['writing-stats:changed', { words: 1 }, 'extra'],
  ])
  assert.deepEqual(win.webContents.sentMessages.map((m) => m.channel), ['update:state', 'writing-stats:changed'])
  assert.deepEqual(win.webContents.sentMessages[1].args, [{ words: 1 }, 'extra'])
  assert.throws(() => win.webContents.send(123), TypeError)
})

test('webContents.send without host and with throwing/rejecting host never crashes upstream', async () => {
  const win = new BrowserWindow({ show: false })
  assert.doesNotThrow(() => win.webContents.send('no:host', 1))
  assert.equal(win.webContents.sentMessages.length, 1)

  configureHost({ sendToRenderer: () => { throw new Error('bridge down') } })
  assert.doesNotThrow(() => win.webContents.send('host:throws', 2))
  assert.ok(getShimWarnings().some((w) => w.code === 'sendToRenderer.failed'))

  clearShimWarnings()
  configureHost({ sendToRenderer: async () => { throw new Error('bridge rejected') } })
  win.webContents.send('host:rejects', 3)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(getShimWarnings().some((w) => w.code === 'sendToRenderer.failed'))
})

test('close() can be prevented; destroy closes webContents, emits closed/destroyed, and window-all-closed only when last window closes', () => {
  const events = []
  const win1 = new BrowserWindow({ show: false })
  const win2 = new BrowserWindow({ show: false })
  win1.webContents.once('destroyed', () => events.push('wc1:destroyed'))
  win2.webContents.once('destroyed', () => events.push('wc2:destroyed'))
  win1.on('close', (event) => { events.push('win1:close'); event.preventDefault() })
  win1.on('closed', () => events.push('win1:closed'))
  win2.on('closed', () => events.push('win2:closed'))
  app.on('window-all-closed', () => events.push('all-closed'))
  app.on('browser-window-closed', () => events.push('app:browser-window-closed'))

  win1.close()
  assert.equal(win1.isDestroyed(), false, 'preventDefault keeps the window alive')
  assert.deepEqual(events, ['win1:close'])

  win2.close()
  assert.equal(win2.isDestroyed(), true)
  assert.equal(win2.webContents.isDestroyed(), true)
  assert.deepEqual(events, ['win1:close', 'wc2:destroyed', 'win2:closed', 'app:browser-window-closed'])
  assert.deepEqual(BrowserWindow.getAllWindows(), [win1])
  assert.equal(BrowserWindow.fromWebContents(win2.webContents), null)

  // force-destroy bypasses the close listener
  win1.destroy()
  assert.equal(win1.isDestroyed(), true)
  assert.deepEqual(events, [
    'win1:close', 'wc2:destroyed', 'win2:closed', 'app:browser-window-closed',
    'wc1:destroyed', 'win1:closed', 'app:browser-window-closed', 'all-closed',
  ])
  assert.deepEqual(BrowserWindow.getAllWindows(), [])
  // idempotent destroy/close
  win1.destroy()
  win1.close()
  assert.equal(events.length, 8)

  // sending on a destroyed webContents is dropped with a warning
  const sent = []
  configureHost({ sendToRenderer: (channel) => sent.push(channel) })
  assert.doesNotThrow(() => win1.webContents.send('late:message'))
  assert.deepEqual(sent, [])
  assert.ok(getShimWarnings().some((w) => w.code === 'webContents.send.destroyed'))
})

test('app events: browser-window-created/focus/blur and window state helpers', () => {
  const events = []
  app.on('browser-window-created', (_event, win) => events.push(['created', win.id]))
  app.on('browser-window-focus', (_event, win) => events.push(['app-focus', win.id]))
  app.on('browser-window-blur', (_event, win) => events.push(['app-blur', win.id]))

  const win = new BrowserWindow({ width: 1000, height: 700, title: 'old', show: false })
  assert.deepEqual(events, [['created', win.id]], 'show:false does not emit focus')
  win.on('focus', () => events.push(['win-focus', win.id]))
  win.on('blur', () => events.push(['win-blur', win.id]))

  win.show()
  assert.equal(win.isVisible(), true)
  assert.equal(win.isFocused(), true)
  win.focus()
  assert.equal(win.isFocused(), true)
  assert.deepEqual(events, [['created', win.id], ['win-focus', win.id], ['app-focus', win.id]])

  win.minimize()
  assert.equal(win.isMinimized(), true)
  assert.equal(win.isFocused(), false)
  assert.deepEqual(events.slice(3), [['win-blur', win.id], ['app-blur', win.id]])
  win.restore()
  assert.equal(win.isMinimized(), false)
  win.focus()
  assert.equal(win.isFocused(), true)

  win.blur()
  assert.equal(win.isFocused(), false)
  win.hide()
  assert.equal(win.isVisible(), false)

  assert.equal(win.isMaximized(), false)
  win.maximize()
  assert.equal(win.isMaximized(), true)
  win.unmaximize()
  assert.equal(win.isMaximized(), false)
  win.setFullScreen(true)
  assert.equal(win.isFullScreen(), true)
  win.setMenuBarVisibility(false)
  assert.equal(win.isMenuBarVisible(), false)
  win.setTitle('新标题')
  assert.equal(win.getTitle(), '新标题')
  win.setBounds({ x: 10, y: 20, width: 300, height: 200 })
  assert.deepEqual(win.getBounds(), { x: 10, y: 20, width: 300, height: 200 })
  assert.deepEqual(win.getSize(), [300, 200])

  const win2 = new BrowserWindow({ show: false })
  assert.equal(BrowserWindow.getAllWindows().length, 2)
  win2.destroy()
  assert.equal(BrowserWindow.getFocusedWindow(), null)
})

test('loadURL/loadFile are recorded and update webContents.mainFrame.url without doing I/O', async () => {
  const win = new BrowserWindow({ show: false })
  await Promise.resolve()
  assert.equal(win.webContents.getURL(), 'about:blank')
  assert.equal(win.webContents.isLoadingMainFrame(), false)

  await win.loadURL('https://localhost/')
  assert.equal(win.webContents.getURL(), 'https://localhost/')
  assert.equal(win.webContents.mainFrame.url, 'https://localhost/')
  assert.deepEqual(win.loadHistory, [{ kind: 'url', value: 'https://localhost/', options: undefined }])

  const file = path.join(path.sep, 'data', 'index.html')
  await win.loadFile(file)
  assert.equal(win.loadHistory.length, 2)
  assert.equal(win.loadHistory[1].kind, 'file')
  assert.equal(win.webContents.getURL(), pathToFileURL(path.resolve(file)).href)
})

test('will-navigate is cancellable; did-navigate fires when allowed', async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('https://localhost/')
  const seen = []
  win.webContents.on('will-navigate', (event, url) => { seen.push(['will', url, event.url]); event.preventDefault() })
  const blocked = win.webContents.simulateNavigation('https://evil.example/')
  assert.equal(blocked.prevented, true)
  assert.equal(win.webContents.getURL(), 'https://localhost/')
  assert.deepEqual(seen, [['will', 'https://evil.example/', 'https://evil.example/']])

  // preventRendererNavigation-style listener that always calls preventDefault
  const win2 = new BrowserWindow({ show: false })
  win2.webContents.on('will-navigate', (event) => event.preventDefault())
  assert.equal(win2.webContents.simulateNavigation('https://elsewhere.example/').prevented, true)
  assert.equal(win2.webContents.getURL(), 'about:blank')

  const win3 = new BrowserWindow({ show: false })
  const nav = []
  win3.webContents.on('did-navigate', (_event, url, code, text) => nav.push([url, code, text]))
  const allowed = win3.webContents.simulateNavigation('https://localhost/#/book')
  assert.deepEqual(allowed, { prevented: false, url: 'https://localhost/#/book' })
  assert.equal(win3.webContents.getURL(), 'https://localhost/#/book')
  assert.deepEqual(nav, [['https://localhost/#/book', 200, 'OK']])
})

test('setWindowOpenHandler is stored and requestWindowOpen invokes it; default denies', () => {
  const win = new BrowserWindow({ show: false })
  assert.throws(() => win.webContents.setWindowOpenHandler('nope'), TypeError)
  assert.deepEqual(win.webContents.requestWindowOpen('https://example.com/'), { action: 'deny' })
  assert.equal(win.webContents.windowOpenRequests.length, 1)
  assert.equal(win.webContents.windowOpenRequests[0].url, 'https://example.com/')

  const details = []
  win.webContents.setWindowOpenHandler((info) => {
    details.push(info)
    return info.url.startsWith('https://official.example/') ? { action: 'allow', overrideBrowserWindowOptions: { width: 500 } } : { action: 'deny' }
  })
  assert.equal(typeof win.webContents.windowOpenHandler, 'function')
  assert.deepEqual(win.webContents.requestWindowOpen('https://official.example/home', { disposition: 'foreground-tab' }), {
    action: 'allow', overrideBrowserWindowOptions: { width: 500 },
  })
  assert.deepEqual(win.webContents.requestWindowOpen('https://other.example/'), { action: 'deny' })
  assert.equal(details[0].url, 'https://official.example/home')
  assert.equal(details[0].disposition, 'foreground-tab')
  assert.equal(details[0].referrer.url, 'about:blank')
  assert.equal(details[1].disposition, 'new-window')

  // invalid handler responses are treated as deny
  win.webContents.setWindowOpenHandler(() => 'garbage')
  assert.deepEqual(win.webContents.requestWindowOpen('https://x.example/'), { action: 'deny' })
})

test('webContents crash/navigation events drive the close guard listeners used by window-controller', async () => {
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)
  let gone = 0
  let navigated = 0
  win.webContents.on('render-process-gone', () => { gone += 1 })
  win.webContents.on('did-navigate', () => { navigated += 1 })
  assert.equal(win.webContents.isCrashed(), false)
  win.webContents.simulateCrash('oom')
  assert.equal(win.webContents.isCrashed(), true)
  assert.equal(win.webContents.crashedReason, 'oom')
  assert.equal(gone, 1)
  win.webContents.simulateNavigation('https://localhost/next')
  assert.equal(navigated, 1)

  // once('destroyed') fires when sender window closes (file grants rely on this)
  let destroyedOnce = 0
  win.webContents.once('destroyed', () => { destroyedOnce += 1 })
  win.destroy()
  assert.equal(destroyedOnce, 1)
  assert.equal(win.webContents.isDestroyed(), true)
})

test('invoke with BrowserWindow as sender resolves fromWebContents and window state', async () => {
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)
  ipcMain.handle('window:minimize', async (event) => {
    const target = BrowserWindow.fromWebContents(event.sender)
    target?.minimize()
    return { success: !!target }
  })
  assert.deepEqual(await invokeFromRenderer('window:minimize'), { success: true })
  assert.equal(win.isMinimized(), true)
})
