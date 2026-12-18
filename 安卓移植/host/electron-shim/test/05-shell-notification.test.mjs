import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  shell, Notification, BrowserWindow, configureHost, resetHostForTests, getSentNotifications, getShimWarnings,
  clearShimWarnings, dispatchNotificationEvent,
} from '../dist/index.mjs'

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('shell.openExternal delegates to host.openExternal and resolves true by default', async () => {
  const calls = []
  configureHost({ openExternal: async (url, options) => { calls.push([url, options]) } })
  assert.equal(await shell.openExternal('https://github.com/pagekin', { activate: true }), true)
  assert.deepEqual(calls, [['https://github.com/pagekin', { activate: true }]])

  assert.equal(await shell.openExternal('https://example.com/'), true)
  configureHost({ openExternal: () => false })
  assert.equal(await shell.openExternal('https://example.com/a'), false)
  configureHost({ openExternal: () => Promise.resolve(false) })
  assert.equal(await shell.openExternal('https://example.com/b'), false)
  configureHost({ openExternal: () => true })
  assert.equal(await shell.openExternal('https://example.com/c'), true)
})

test('shell.openExternal default (no host) resolves true; errors and bad urls reject', async () => {
  assert.equal(await shell.openExternal('https://example.com/'), true)
  configureHost({ openExternal: () => { throw new Error('no browser activity') } })
  await assert.rejects(shell.openExternal('https://example.com/'), /no browser activity/)
  configureHost({ openExternal: async () => { throw new Error('activity not found') } })
  await assert.rejects(shell.openExternal('https://example.com/'), /activity not found/)
  configureHost({})
  await assert.rejects(shell.openExternal(''), TypeError)
  await assert.rejects(shell.openExternal(42), TypeError)
})

test('shell.showItemInFolder is a no-op and never touches host.openExternal', async () => {
  let opened = 0
  configureHost({ openExternal: () => { opened += 1; return true } })
  assert.doesNotThrow(() => shell.showItemInFolder('/data/books/a.txt'))
  assert.throws(() => shell.showItemInFolder(null), TypeError)
  assert.equal(opened, 0)
  assert.match(await shell.openPath('/x'), /not implemented/)
  assert.ok(getShimWarnings().some((w) => w.code === 'shell.placeholder'))
})

test('Notification: constructor options, show() -> host.notify(payload), show event, no duplicate notify', () => {
  const notified = []
  configureHost({ notify: (payload) => { notified.push(payload) } })
  const n = new Notification({ title: '第 3 章审稿完成', body: '回到书童查看结果。', silent: true, icon: '/icon.png' })
  assert.equal(n.title, '第 3 章审稿完成')
  assert.equal(n.body, '回到书童查看结果。')
  assert.equal(n.silent, true)
  assert.equal(n.icon, '/icon.png')
  assert.ok(n.id > 0)
  assert.equal(n.shown, false)
  assert.equal(n.closed, false)
  const events = []
  n.on('show', () => events.push('show'))
  n.on('click', () => events.push('click'))
  n.on('close', () => events.push('close'))
  n.show()
  assert.equal(n.shown, true)
  assert.deepEqual(events, ['show'])
  assert.equal(notified.length, 1)
  const payload = notified[0]
  assert.equal(payload.id, n.id)
  assert.equal(payload.title, '第 3 章审稿完成')
  assert.equal(payload.body, '回到书童查看结果。')
  assert.equal(payload.silent, true)
  assert.equal(payload.icon, '/icon.png')
  assert.equal(payload.notification, n)
  assert.equal(payload.options.title, '第 3 章审稿完成')
  assert.equal(getSentNotifications().length, 1)
  assert.equal(getSentNotifications()[0].notification, n)

  n.show()
  assert.equal(notified.length, 1, 'show() is idempotent')
  // defaults: silent=false, strings empty
  const bare = new Notification()
  assert.equal(bare.title, '')
  assert.equal(bare.body, '')
  assert.equal(bare.silent, false)
  assert.throws(() => new Notification(null), TypeError)
})

test('Notification click/close events via the instance and via dispatchNotificationEvent(id, event)', () => {
  const notified = []
  configureHost({ notify: (payload) => notified.push(payload) })
  const n = new Notification({ title: 't', body: 'b' })
  const events = []
  n.on('click', () => events.push('click'))
  n.on('close', () => events.push('close'))
  n.show()

  // host keeps payload.notification and emits on it directly
  notified[0].notification.emit('click')
  assert.deepEqual(events, ['click'])

  // or keeps payload.id and routes through dispatchNotificationEvent()
  assert.equal(dispatchNotificationEvent(n.id, 'click'), true)
  assert.equal(dispatchNotificationEvent(n.id, 'close'), true)
  assert.equal(n.closed, true)
  assert.deepEqual(events, ['click', 'click', 'close'])
  assert.equal(dispatchNotificationEvent(9999, 'click'), false)
  assert.equal(dispatchNotificationEvent(n, 'unknown-event'), false)

  // manual close() emits close once; show() on a closed notification is ignored with a warning
  n.close()
  n.close()
  assert.deepEqual(events, ['click', 'click', 'close'])
  clearShimWarnings()
  n.show()
  assert.ok(getShimWarnings().some((w) => w.code === 'notification.show.closed'))

  // a fresh notification is unaffected by another's close
  const m = new Notification({ title: 'm', body: 'b' })
  m.show()
  assert.equal(m.shown, true)
})

test('Notification.handleActivation callback fires on notification click (Windows activation pattern)', () => {
  configureHost({ notify: () => {} })
  let activations = 0
  Notification.handleActivation(() => { activations += 1 })
  const win = new BrowserWindow({ show: false })
  win.minimize()
  const n = new Notification({ title: '完成', body: '生成完成' })
  n.on('click', () => {
    if (!win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
  })
  n.show()
  dispatchNotificationEvent(n.id, 'click')
  assert.equal(activations, 1)
  assert.equal(win.isMinimized(), false)
  assert.equal(win.isFocused(), true)
  assert.equal(win.isVisible(), true)

  // close does not trigger activation; a throwing activation callback is contained and recorded
  Notification.handleActivation(() => { throw new Error('activation handler boom') })
  assert.doesNotThrow(() => n.emit('click'))
  assert.ok(getShimWarnings().some((w) => w.code === 'notification.activation.failed'))
  assert.equal(Notification.triggerActivation(), undefined)
  assert.throws(() => Notification.handleActivation('nope'), TypeError)
  Notification.handleActivation(() => {})
  resetHostForTests()
})

test('Notification.isSupported() defaults true and honors host.notificationSupported=false', () => {
  assert.equal(Notification.isSupported(), true)
  configureHost({ notificationSupported: false })
  assert.equal(Notification.isSupported(), false)
  resetHostForTests()
  assert.equal(Notification.isSupported(), true)
})

test('Notification without host.notify records the payload + warning; throwing/rejecting host.notify is contained', async () => {
  const n = new Notification({ title: '无宿主', body: '仅记录' })
  let shows = 0
  n.on('show', () => { shows += 1 })
  assert.doesNotThrow(() => n.show())
  assert.equal(shows, 1)
  assert.equal(getSentNotifications().length, 1)
  assert.equal(getSentNotifications()[0].title, '无宿主')
  assert.ok(getShimWarnings().some((w) => w.code === 'notification.no-host'))

  clearShimWarnings()
  configureHost({ notify: () => { throw new Error('plugin missing') } })
  const m = new Notification({ title: 't', body: 'b' })
  assert.doesNotThrow(() => m.show())
  assert.equal(m.shown, true)
  assert.ok(getShimWarnings().some((w) => w.code === 'notification.notify.failed'))

  clearShimWarnings()
  configureHost({ notify: async () => { throw new Error('plugin rejected') } })
  const k = new Notification({ title: 't', body: 'b' })
  k.show()
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(getShimWarnings().some((w) => w.code === 'notification.notify.failed'))
})
