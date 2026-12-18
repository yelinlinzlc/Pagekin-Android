import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  app, BrowserWindow, configureHost, getHostEnvironment, resetHostForTests, setHostPlatform, getHostPlatform,
  getQuitCalls, getShimWarnings, clearShimWarnings,
} from '../dist/index.mjs'
import { makeTempDir, removeDir } from '../support/helpers.mjs'

let tempDirs = []
function tempDir() {
  const dir = makeTempDir()
  tempDirs.push(dir)
  return dir
}

beforeEach(() => { resetHostForTests() })
afterEach(() => {
  resetHostForTests()
  for (const dir of tempDirs) removeDir(dir)
  tempDirs = []
})

test('default host: version 1.5.6, locale zh-CN, isPackaged true, whenReady resolves', async () => {
  const host = getHostEnvironment()
  assert.equal(host.version, '1.5.6')
  assert.equal(host.locale, 'zh-CN')
  assert.equal(host.isPackaged, true)
  assert.equal(app.getVersion(), '1.5.6')
  assert.equal(app.getLocale(), 'zh-CN')
  assert.equal(app.getSystemLocale(), 'zh-CN')
  assert.equal(app.isPackaged, true)
  assert.equal(app.getName(), 'ai-novel-writer')
  assert.equal(typeof app.isReady(), 'boolean')
  await app.whenReady()
  assert.equal(app.isReady(), true)
  await app.whenReady()
  assert.equal(app.isReady(), true)
  assert.equal(app.dock, undefined)
})

test('configureHost { dataDir } drives appData/userData/temp/logs/home/downloads', () => {
  const dir = tempDir()
  configureHost({ dataDir: dir })
  assert.equal(app.getPath('appData'), dir)
  assert.equal(app.getPath('userData'), dir)
  assert.equal(app.getPath('home'), dir)
  assert.equal(app.getPath('temp'), path.join(dir, 'tmp'))
  assert.equal(app.getPath('logs'), path.join(dir, 'logs'))
  assert.equal(app.getPath('downloads'), path.join(dir, 'downloads'))
  assert.equal(app.getPath('documents'), path.join(dir, 'documents'))
  assert.equal(app.getPath('pictures'), path.join(dir, 'pictures'))
  assert.equal(app.getPath('sessionData'), path.join(dir, 'sessionData'))
  assert.equal(app.getPath('crashDumps'), path.join(dir, 'tmp', 'crashDumps'))
  assert.equal(app.getPath('exe'), process.execPath)
  assert.equal(app.getAppPath(), dir)
  // appData/userData/logs/temp are ensured to exist on demand
  assert.equal(fs.existsSync(path.join(dir, 'logs')), true)
  assert.equal(fs.existsSync(path.join(dir, 'tmp')), true)
  // per-name overrides
  configureHost({ paths: { downloads: path.join(dir, 'dl-custom') } })
  assert.equal(app.getPath('downloads'), path.join(dir, 'dl-custom'))
  // unknown names throw like Electron
  assert.throws(() => app.getPath('nope'), /Failed to get 'nope' path/)
  assert.throws(() => app.setPath('nope', dir), /Failed to set 'nope' as a name/)
})

test('setPath overrides userData (main.ts startup pattern) and resolves relative paths with a warning', () => {
  const dir = tempDir()
  configureHost({ dataDir: dir })
  const userData = path.join(dir, 'ai-novel-writer')
  app.setPath('userData', userData)
  assert.equal(app.getPath('userData'), userData)
  assert.equal(app.getPath('appData'), dir)
  // relative path is resolved against cwd and warned about
  app.setPath('logs', 'relative-logs')
  const resolvedRelative = path.resolve('relative-logs')
  assert.equal(app.getPath('logs'), resolvedRelative)
  fs.rmSync(resolvedRelative, { recursive: true, force: true })
  assert.ok(getShimWarnings().some((w) => w.code === 'app.setPath.relative'))
  assert.throws(() => app.setPath('userData', ''), TypeError)
  // empty/non-string dataDir rejected
  assert.throws(() => configureHost({ dataDir: '' }), TypeError)
})

test('configureHost can override version, locale, isPackaged, appName, platform; process.platform is untouched', () => {
  const originalPlatform = process.platform
  configureHost({ version: '2.3.4', locale: 'en-US', isPackaged: false, appName: 'Pagekin Test' })
  assert.equal(app.getVersion(), '2.3.4')
  assert.equal(app.getLocale(), 'en-US')
  assert.equal(app.isPackaged, false)
  assert.equal(app.getName(), 'Pagekin Test')
  assert.deepEqual(app.getPreferredSystemLanguages(), ['en-US', 'en-US'])
  assert.equal(app.getLocaleCountryCode(), 'US')
  setHostPlatform('android')
  assert.equal(getHostPlatform(), 'android')
  assert.equal(getHostEnvironment().platform, 'android')
  assert.equal(process.platform, originalPlatform, 'setHostPlatform must not mutate process.platform')
  app.setName('Renamed')
  app.setAppUserModelId('com.pagekin.shutong')
  assert.equal(app.getName(), 'Renamed')
  assert.equal(app.getAppUserModelId(), 'com.pagekin.shutong')
})

test('commandLine switch table: appendSwitch/getSwitchValue/hasSwitch/removeSwitch', () => {
  assert.equal(app.commandLine.hasSwitch('user-data-dir'), false)
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), '')
  app.commandLine.appendSwitch('disable-gpu-sandbox')
  assert.equal(app.commandLine.hasSwitch('disable-gpu-sandbox'), true)
  assert.equal(app.commandLine.getSwitchValue('disable-gpu-sandbox'), '')
  app.commandLine.appendSwitch('user-data-dir', '/data/user/0/com.pagekin.shutong/files')
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), '/data/user/0/com.pagekin.shutong/files')
  assert.equal(app.commandLine.hasSwitch('user-data-dir'), true)
  app.commandLine.appendSwitch('--dashed', 'yes')
  assert.equal(app.commandLine.getSwitchValue('dashed'), 'yes')
  app.commandLine.removeSwitch('user-data-dir')
  assert.equal(app.commandLine.hasSwitch('user-data-dir'), false)
  app.commandLine.appendArgument('--plain-arg')
  assert.deepEqual(app.commandLine.args, ['--plain-arg'])
})

test('EventEmitter surface: on/once/off/removeAllListeners', () => {
  const calls = []
  const a = (value) => calls.push(['a', value])
  const b = (value) => calls.push(['b', value])
  app.on('activate', a)
  app.once('second-instance', b)
  app.emit('activate', 1)
  app.emit('second-instance', { argv: [] })
  app.emit('second-instance', { argv: [] })
  app.off('activate', a)
  app.emit('activate', 2)
  assert.deepEqual(calls, [['a', 1], ['b', { argv: [] }]])
})

test('requestSingleInstanceLock defaults to true and honors host override', () => {
  assert.equal(app.requestSingleInstanceLock(), true)
  let seen
  configureHost({ requestSingleInstanceLock: (data) => { seen = data; return false } })
  assert.equal(app.requestSingleInstanceLock({ smoke: true }), false)
  assert.deepEqual(seen, { smoke: true })
})

test('quit(): before-quit -> close windows -> window-all-closed -> will-quit -> quit -> host.quit(0)', () => {
  const dir = tempDir()
  const events = []
  const quits = []
  configureHost({ dataDir: dir, quit: (code) => quits.push(code) })
  const win1 = new BrowserWindow({ show: false })
  const win2 = new BrowserWindow({ show: false })
  for (const [name, win] of [['win1', win1], ['win2', win2]]) {
    win.on('close', () => events.push(`${name}:close`))
    win.on('closed', () => events.push(`${name}:closed`))
  }
  app.on('before-quit', () => events.push('before-quit'))
  app.on('window-all-closed', () => events.push('window-all-closed'))
  app.on('will-quit', () => events.push('will-quit'))
  app.on('quit', (_event, code) => events.push(`quit:${code}`))

  app.quit()

  assert.deepEqual(events, [
    'before-quit', 'win1:close', 'win1:closed', 'win2:close', 'win2:closed',
    'window-all-closed', 'will-quit', 'quit:0',
  ])
  assert.equal(win1.isDestroyed(), true)
  assert.equal(win2.isDestroyed(), true)
  assert.deepEqual(quits, [0])
  assert.deepEqual(getQuitCalls(), [{ kind: 'quit', code: 0 }])
})

test('quit(): before-quit preventDefault cancels without closing windows', () => {
  const quits = []
  configureHost({ quit: (code) => quits.push(code) })
  const win = new BrowserWindow({ show: false })
  app.on('before-quit', (event) => event.preventDefault())
  app.quit()
  assert.equal(win.isDestroyed(), false)
  assert.deepEqual(quits, [])
  assert.equal(app.emit('before-quit', { preventDefault() {} }), true)
})

test('quit(): window close guard cancellation and retry; reentrant app.quit() from window-all-closed is folded', () => {
  const quits = []
  configureHost({ quit: (code) => quits.push(code) })
  const win = new BrowserWindow({ show: false })
  let allowClose = false
  let closeRequests = 0
  win.on('close', (event) => {
    closeRequests += 1
    if (!allowClose) event.preventDefault()
  })
  let willQuitCount = 0
  app.on('will-quit', () => { willQuitCount += 1 })
  app.on('window-all-closed', () => { app.quit() })

  app.quit()
  assert.equal(win.isDestroyed(), false)
  assert.equal(closeRequests, 1)
  assert.deepEqual(quits, [], 'quit is cancelled while a window refuses to close')
  assert.equal(willQuitCount, 0)

  allowClose = true
  app.quit()
  assert.equal(win.isDestroyed(), true)
  assert.deepEqual(quits, [0], 'reentrant quit from window-all-closed does not double-exit')
  assert.equal(willQuitCount, 1)
})

test('quit(): will-quit preventDefault postpones exit; later app.quit() completes it', () => {
  const quits = []
  configureHost({ quit: (code) => quits.push(code) })
  let block = true
  app.on('will-quit', (event) => { if (block) event.preventDefault() })
  app.quit()
  assert.deepEqual(quits, [])
  block = false
  app.quit()
  assert.deepEqual(quits, [0])
})

test('quit() without host.quit still records via getQuitCalls()', () => {
  app.quit()
  assert.deepEqual(getQuitCalls(), [{ kind: 'quit', code: 0 }])
})

test('exit(code): skips before-quit/will-quit, destroys windows without close events, calls host.exit', () => {
  const events = []
  const exits = []
  configureHost({ exit: (code) => exits.push(code) })
  const win = new BrowserWindow({ show: false })
  win.on('close', () => events.push('win:close'))
  win.on('closed', () => events.push('win:closed'))
  app.on('before-quit', () => events.push('before-quit'))
  app.on('will-quit', () => events.push('will-quit'))
  app.on('window-all-closed', () => { events.push('window-all-closed'); app.quit() })
  app.on('quit', (_event, code) => events.push(`quit:${code}`))

  app.exit(3)

  assert.equal(win.isDestroyed(), true)
  assert.deepEqual(events, ['win:closed', 'window-all-closed', 'quit:3'])
  assert.deepEqual(exits, [3])
  assert.deepEqual(getQuitCalls(), [{ kind: 'exit', code: 3 }])
})

test('exit() default host records call and coerces invalid codes to 0', () => {
  app.exit()
  app.exit('not-a-number')
  assert.deepEqual(getQuitCalls(), [{ kind: 'exit', code: 0 }, { kind: 'exit', code: 0 }])
})

test('resetHostForTests clears host, paths, listeners, windows and quit log', () => {
  const dir = tempDir()
  configureHost({ dataDir: dir, version: '9.9.9' })
  app.setPath('userData', path.join(dir, 'x'))
  app.commandLine.appendSwitch('flag', '1')
  app.on('activate', () => { throw new Error('stale listener must be removed') })
  new BrowserWindow({ show: false })
  clearShimWarnings()
  assert.equal(app.getVersion(), '9.9.9')
  assert.equal(BrowserWindow.getAllWindows().length, 1)

  resetHostForTests()

  assert.equal(app.getVersion(), '1.5.6')
  assert.equal(BrowserWindow.getAllWindows().length, 0)
  assert.equal(app.commandLine.hasSwitch('flag'), false)
  assert.notEqual(app.getPath('userData'), path.join(dir, 'x'))
  assert.deepEqual(getQuitCalls(), [])
  assert.doesNotThrow(() => app.emit('activate'))
  assert.equal(app.emit('activate'), false, 'no stale listeners remain')
})
