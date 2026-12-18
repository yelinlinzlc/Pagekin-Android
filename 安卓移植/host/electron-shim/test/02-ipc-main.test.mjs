import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  app, ipcMain, BrowserWindow, invokeFromRenderer, emitFromRenderer, setSender, getSender, createVirtualSender,
  registerIpcHandlersFrom, resetHostForTests, configureHost, getHostEnvironment,
} from '../dist/index.mjs'

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('handle + invokeFromRenderer: args pass through, event has sender/senderFrame/ports', async () => {
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)
  let seenEvent
  ipcMain.handle('demo:add', async (event, left, right) => {
    seenEvent = event
    return left + right
  })
  assert.equal(await invokeFromRenderer('demo:add', 2, 3), 5)
  assert.equal(seenEvent.sender, win.webContents)
  assert.equal(seenEvent.sender.id, win.webContents.id)
  assert.ok(Number.isSafeInteger(seenEvent.sender.id) && seenEvent.sender.id > 0)
  assert.equal(seenEvent.senderFrame, win.webContents.mainFrame)
  assert.deepEqual(seenEvent.ports, [])
  assert.equal('preventDefault' in seenEvent, false, 'invoke events are plain IpcMainInvokeEvent shapes')
  assert.equal(BrowserWindow.fromWebContents(seenEvent.sender), win)
})

test('sync handlers and undefined results are supported; handler errors propagate unchanged', async () => {
  ipcMain.handle('demo:sync', (_event, value) => value)
  ipcMain.handle('demo:none', () => undefined)
  assert.equal(await invokeFromRenderer('demo:sync', '书童'), '书童')
  assert.equal(await invokeFromRenderer('demo:none'), undefined)

  class ProjectSessionStaleError extends Error {
    constructor() { super('PROJECT_SESSION_STALE'); this.name = 'ProjectSessionStaleError'; this.code = 'PROJECT_SESSION_STALE' }
  }
  const stale = new ProjectSessionStaleError()
  ipcMain.handle('demo:stale', () => { throw stale })
  await assert.rejects(invokeFromRenderer('demo:stale'), (error) => error === stale)

  ipcMain.handle('demo:async-reject', async () => { throw new Error('KNOWLEDGE_BASE_DISK_FULL') })
  await assert.rejects(invokeFromRenderer('demo:async-reject'), /KNOWLEDGE_BASE_DISK_FULL/)
})

test('duplicate handle/handleOnce registration throws Electron message and keeps the original handler', async () => {
  ipcMain.handle('demo:dup', () => 'first')
  assert.throws(() => ipcMain.handle('demo:dup', () => 'second'), /Attempted to register a second handler for 'demo:dup'/)
  assert.throws(() => ipcMain.handleOnce('demo:dup', () => 'third'), /Attempted to register a second handler for 'demo:dup'/)
  assert.equal(await invokeFromRenderer('demo:dup'), 'first')

  ipcMain.handleOnce('demo:once', () => 'only-once')
  assert.throws(() => ipcMain.handle('demo:once', () => 'x'), /Attempted to register a second handler for 'demo:once'/)
  assert.equal(await invokeFromRenderer('demo:once'), 'only-once')
  await assert.rejects(invokeFromRenderer('demo:once'), /No handler registered for 'demo:once'/)
  // after a handleOnce fired the channel can be registered again
  ipcMain.handle('demo:once', () => 'again')
  assert.equal(await invokeFromRenderer('demo:once'), 'again')
})

test('invalid listener/channel types throw TypeError', () => {
  assert.throws(() => ipcMain.handle('demo:x', 'not-a-function'), TypeError)
  assert.throws(() => ipcMain.handle('', () => {}), TypeError)
  assert.throws(() => ipcMain.on('demo:x', null), TypeError)
  assert.doesNotThrow(() => ipcMain.handleOnce('   ', () => {}))
})

test('removeHandler and missing handler => rejects with Electron-like message', async () => {
  await assert.rejects(invokeFromRenderer('demo:missing'), /No handler registered for 'demo:missing'/)
  ipcMain.handle('demo:temp', () => 'ok')
  assert.equal(await invokeFromRenderer('demo:temp'), 'ok')
  ipcMain.removeHandler('demo:temp')
  await assert.rejects(invokeFromRenderer('demo:temp'), /No handler registered for 'demo:temp'/)
  ipcMain.removeHandler('demo:never-registered') // no-op
})

test('on/once/emitFromRenderer: event shape, once semantics, off/removeAllListeners', () => {
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)
  const got = []
  const onceGot = []
  const listener = (event, ...args) => got.push({ event, args })
  ipcMain.on('demo:event', listener)
  assert.equal(emitFromRenderer('demo:event', 'a', 1), true)
  assert.equal(emitFromRenderer('demo:unknown'), false)
  assert.equal(got.length, 1)
  assert.equal(got[0].event.sender, win.webContents)
  assert.equal(got[0].event.senderFrame, win.webContents.mainFrame)
  assert.equal(typeof got[0].event.preventDefault, 'function')
  assert.equal(typeof got[0].event.reply, 'function')
  got[0].event.preventDefault()
  assert.equal(got[0].event.defaultPrevented, true)
  assert.deepEqual(got[0].args, ['a', 1])

  ipcMain.once('demo:event', (_event, value) => onceGot.push(value))
  emitFromRenderer('demo:event', 'b')
  emitFromRenderer('demo:event', 'c')
  assert.deepEqual(onceGot, ['b'], 'once listener fires exactly once')
  assert.deepEqual(got.map((entry) => entry.args), [['a', 1], ['b'], ['c']])

  ipcMain.off('demo:event', listener)
  emitFromRenderer('demo:event', 'd')
  assert.equal(got.length, 3)

  ipcMain.on('demo:event', listener)
  ipcMain.on('demo:event', listener)
  ipcMain.removeListener('demo:event', listener)
  emitFromRenderer('demo:event', 'e')
  assert.equal(got.length, 4, 'removeListener removes one registration')
  ipcMain.removeAllListeners('demo:event')
  assert.equal(emitFromRenderer('demo:event', 'f'), false)
  assert.equal(got.length, 4)

  ipcMain.on('demo:a', listener)
  ipcMain.on('demo:b', listener)
  ipcMain.removeAllListeners()
  assert.equal(emitFromRenderer('demo:a'), false)
  assert.equal(emitFromRenderer('demo:b'), false)
})

test('reply() on an ipcMain event sends back to the sender webContents', () => {
  const win = new BrowserWindow({ show: false })
  setSender(win.webContents)
  let replyEvent
  ipcMain.on('demo:reply', (event) => { replyEvent = event })
  emitFromRenderer('demo:reply')
  replyEvent.reply('demo:reply-back', { ok: true })
  const sent = win.webContents.sentMessages.at(-1)
  assert.equal(sent.channel, 'demo:reply-back')
  assert.deepEqual(sent.args, [{ ok: true }])
})

test('setSender / default sender / createVirtualSender', async () => {
  const events = []
  ipcMain.handle('demo:who', (event) => {
    events.push(event)
    return event.sender.id
  })
  assert.equal(await invokeFromRenderer('demo:who'), 1)
  assert.equal(events[0].sender.mainFrame.url, 'https://localhost/')
  assert.equal(events[0].senderFrame, events[0].sender.mainFrame)
  assert.equal(typeof events[0].sender.isDestroyed, 'function')
  assert.equal(events[0].sender.isDestroyed(), false)

  const custom = createVirtualSender({ id: 42, url: 'https://appassets.androidplatform.net/' })
  assert.equal(setSender(custom), custom)
  assert.equal(getSender(), custom)
  assert.equal(await invokeFromRenderer('demo:who'), 42)
  assert.equal(events[1].sender.mainFrame.url, 'https://appassets.androidplatform.net/')
  assert.equal(setSender(null), null)
  assert.equal(await invokeFromRenderer('demo:who'), 1)
  assert.throws(() => setSender(123), TypeError)
})

test('upstream wrappers may reassign ipcMain.handle/handleOnce; resetHostForTests restores canonical methods', async () => {
  const originalHandle = ipcMain.handle
  const originalHandleOnce = ipcMain.handleOnce
  let wrapped = 0
  ipcMain.handle = (channel, listener) => originalHandle(channel, (event, ...args) => { wrapped += 1; return listener(event, ...args) })
  ipcMain.handleOnce = (channel, listener) => originalHandleOnce(channel, (event, ...args) => { wrapped += 1; return listener(event, ...args) })
  ipcMain.handle('demo:wrapped', () => 'ok')
  assert.equal(await invokeFromRenderer('demo:wrapped'), 'ok')
  assert.equal(wrapped, 1)
  ipcMain.handleOnce('demo:wrapped-once', () => 'once')
  assert.equal(await invokeFromRenderer('demo:wrapped-once'), 'once')
  assert.equal(wrapped, 2)

  resetHostForTests()
  assert.equal(ipcMain.handle, originalHandle, 'method refs are restored to the canonical functions after reset')
  assert.equal(ipcMain.handleOnce, originalHandleOnce)
  ipcMain.handle('demo:after-reset', () => 'fresh')
  assert.equal(await invokeFromRenderer('demo:after-reset'), 'fresh')
  assert.throws(() => ipcMain.handle('demo:after-reset', () => 'dup'), /Attempted to register a second handler/)
})

test('registerIpcHandlersFrom: object / { channels } forms, rollback on duplicate, unregister function', async () => {
  const handlers = {
    'bulk:one': () => 1,
    'bulk:two': async (_event, value) => value * 2,
  }
  const unregister = registerIpcHandlersFrom(handlers)
  assert.equal(await invokeFromRenderer('bulk:one'), 1)
  assert.equal(await invokeFromRenderer('bulk:two', 21), 42)
  unregister()
  await assert.rejects(invokeFromRenderer('bulk:one'), /No handler registered/)
  await assert.rejects(invokeFromRenderer('bulk:two'), /No handler registered/)

  const unregister2 = registerIpcHandlersFrom({ channels: { 'bulk:three': (_event, value) => value + 1 } })
  assert.equal(await invokeFromRenderer('bulk:three', 1), 2)
  unregister2()
  await assert.rejects(invokeFromRenderer('bulk:three'), /No handler registered/)
})

test('registerIpcHandlersFrom throws on bad handler and rolls back earlier registrations', async () => {
  assert.throws(() => registerIpcHandlersFrom({ 'bulk:good': () => 1, 'bulk:bad': 'nope' }), TypeError)
  await assert.rejects(invokeFromRenderer('bulk:good'), /No handler registered/)

  ipcMain.handle('bulk:dup', () => 'original')
  assert.throws(() => registerIpcHandlersFrom({ 'bulk:new': () => 1, 'bulk:dup': () => 2 }), /second handler/)
  await assert.rejects(invokeFromRenderer('bulk:new'), /No handler registered/)
  assert.equal(await invokeFromRenderer('bulk:dup'), 'original')
  assert.throws(() => registerIpcHandlersFrom(null), TypeError)
})

test('configureHost is shared state across imports (version bump visible through app)', () => {
  configureHost({ version: '3.0.0', paths: { downloads: '/tmp/shim-downloads' } })
  assert.equal(getHostEnvironment().version, '3.0.0')
  assert.equal(app.getVersion(), '3.0.0')
  assert.equal(app.getPath('downloads'), '/tmp/shim-downloads')
})
