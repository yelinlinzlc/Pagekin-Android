import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  dialog, BrowserWindow, configureHost, resetHostForTests, getShimWarnings, clearShimWarnings,
  queueSyncDialogResult, clearSyncDialogQueue,
} from '../dist/index.mjs'

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('showOpenDialog maps to host.pickFiles, forwards normalized options, returns { canceled, filePaths }', async () => {
  const received = []
  configureHost({
    pickFiles: async (options) => { received.push(options); return ['/books/a.txt', '/books/b.epub'] },
  })
  const options = {
    title: '选择参考小说文件',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '小说文件', extensions: ['txt', 'md', 'epub'] }, { name: '所有文件', extensions: ['*'] }],
  }
  const result = await dialog.showOpenDialog(options)
  assert.deepEqual(result, { canceled: false, filePaths: ['/books/a.txt', '/books/b.epub'] })
  assert.equal(received.length, 1)
  assert.deepEqual(received[0], options)
  assert.notEqual(received[0], options, 'options object is cloned')
  assert.notEqual(received[0].filters, options.filters)
  assert.notEqual(received[0].properties, options.properties)
  received[0].title = 'mutated by host'
  assert.equal(options.title, '选择参考小说文件')
})

test('openDirectory property routes to host.pickDirectory (not pickFiles)', async () => {
  const calls = []
  configureHost({
    pickFiles: async () => { calls.push('pickFiles'); return ['/wrong'] },
    pickDirectory: async (options) => { calls.push(['pickDirectory', options.properties]); return { canceled: false, filePaths: ['/projects/new-book'] } },
  })
  const result = await dialog.showOpenDialog({ title: '选择项目保存位置', properties: ['openDirectory', 'createDirectory'] })
  assert.deepEqual(result, { canceled: false, filePaths: ['/projects/new-book'] })
  assert.deepEqual(calls, [['pickDirectory', ['openDirectory', 'createDirectory']]])
})

test('showOpenDialog normalizes host return variants and cancellations', async () => {
  let next
  configureHost({ pickFiles: async () => next })
  for (const [value, expected] of [
    [null, { canceled: true, filePaths: [] }],
    [undefined, { canceled: true, filePaths: [] }],
    [false, { canceled: true, filePaths: [] }],
    ['', { canceled: true, filePaths: [] }],
    [[], { canceled: true, filePaths: [] }],
    [{ canceled: true, filePaths: ['/ignored'] }, { canceled: true, filePaths: [] }],
    [{ canceled: false, filePaths: [] }, { canceled: true, filePaths: [] }],
    ['/single/file.txt', { canceled: false, filePaths: ['/single/file.txt'] }],
    [['/a', '', 42, '/b'], { canceled: false, filePaths: ['/a', '/b'] }],
    [{ filePaths: ['/c'] }, { canceled: false, filePaths: ['/c'] }],
    [{ filePath: '/d' }, { canceled: false, filePaths: ['/d'] }],
  ]) {
    next = value
    assert.deepEqual(await dialog.showOpenDialog({ properties: ['openFile'] }), expected, `value=${JSON.stringify(value)}`)
  }
  // a synchronous (non-Promise) host value works too
  configureHost({ pickFiles: () => '/sync/value.txt' })
  assert.deepEqual(await dialog.showOpenDialog({ properties: ['openFile'] }), { canceled: false, filePaths: ['/sync/value.txt'] })
})

test('showSaveDialog maps to host.saveFile and returns { canceled, filePath }', async () => {
  const received = []
  let next = '/exports/书童存档.pkarchive'
  configureHost({ saveFile: async (options) => { received.push(options); return next } })
  const options = {
    title: '导出项目存档', defaultPath: 'project-backup.pkarchive',
    filters: [{ name: 'AI Novel Archive', extensions: ['pkarchive'] }], properties: ['createDirectory'],
  }
  assert.deepEqual(await dialog.showSaveDialog(options), { canceled: false, filePath: '/exports/书童存档.pkarchive' })
  assert.deepEqual(received[0], options)

  for (const [value, expected] of [
    [null, { canceled: true, filePath: '' }],
    [undefined, { canceled: true, filePath: '' }],
    [false, { canceled: true, filePath: '' }],
    ['', { canceled: true, filePath: '' }],
    [{ canceled: true, filePath: '/ignored' }, { canceled: true, filePath: '' }],
    [{ canceled: false, filePath: '' }, { canceled: true, filePath: '' }],
    [{ filePath: '/from/object.bin' }, { canceled: false, filePath: '/from/object.bin' }],
    [{ filePaths: ['/from/array.bin'] }, { canceled: false, filePath: '/from/array.bin' }],
    [['/first.bin', '/second.bin'], { canceled: false, filePath: '/first.bin' }],
  ]) {
    next = value
    assert.deepEqual(await dialog.showSaveDialog(options), expected, `value=${JSON.stringify(value)}`)
  }
})

test('dialog overloads accept (browserWindow, options) as well as (options)', async () => {
  const seen = []
  configureHost({ pickFiles: async (options) => { seen.push(['open', options]); return ['/picked'] }, saveFile: (options) => { seen.push(['save', options]); return '/saved' } })
  const win = new BrowserWindow({ show: false })
  assert.deepEqual(await dialog.showOpenDialog(win, { properties: ['openFile'], title: 't' }), { canceled: false, filePaths: ['/picked'] })
  assert.deepEqual(await dialog.showSaveDialog(win, { defaultPath: 'a.txt' }), { canceled: false, filePath: '/saved' })
  assert.deepEqual(seen, [['open', { properties: ['openFile'], title: 't' }], ['save', { defaultPath: 'a.txt' }]])
})

test('no host picker: returns canceled results, records a warning, never crashes', async () => {
  assert.deepEqual(await dialog.showOpenDialog({ properties: ['openFile'] }), { canceled: true, filePaths: [] })
  assert.deepEqual(await dialog.showOpenDialog({ properties: ['openDirectory'] }), { canceled: true, filePaths: [] })
  assert.deepEqual(await dialog.showSaveDialog({ defaultPath: 'x' }), { canceled: true, filePath: '' })
  const warnings = getShimWarnings().filter((w) => w.code === 'dialog.host-missing')
  assert.equal(warnings.length, 3, 'one warning per missing host picker (pickFiles/pickDirectory/saveFile)')
  // repeated calls are deduplicated
  await dialog.showOpenDialog({ properties: ['openFile'] })
  assert.equal(getShimWarnings().filter((w) => w.code === 'dialog.host-missing').length, 3)
})

test('host picker rejection propagates to the caller (upstream controllers catch it)', async () => {
  configureHost({ pickFiles: async () => { throw new Error('picker failed') } })
  await assert.rejects(dialog.showOpenDialog({ properties: ['openFile'] }), /picker failed/)
  configureHost({ saveFile: () => { throw new Error('no SAF activity') } })
  await assert.rejects(dialog.showSaveDialog({}), /no SAF activity/)
})

test('showMessageBox: host mapping, safety default (cancelId), overload and checkbox', async () => {
  let received
  let next
  configureHost({ showMessageBox: async (options) => { received = options; return next } })
  const options = {
    type: 'warning', buttons: ['取消', '开始导入'], defaultId: 0, cancelId: 0,
    message: '请先保存并关闭旧版程序。', detail: '导入时别打开旧项目。',
  }
  next = 1
  assert.deepEqual(await dialog.showMessageBox(options), { response: 1, checkboxChecked: false })
  assert.deepEqual(received, options)
  next = { response: 1, checkboxChecked: true }
  assert.deepEqual(await dialog.showMessageBox(options), { response: 1, checkboxChecked: true })

  const win = new BrowserWindow({ show: false })
  next = 0
  assert.deepEqual(await dialog.showMessageBox(win, { message: 'm', cancelId: 1, defaultId: 0 }), { response: 0, checkboxChecked: false })

  // no host: default response = cancelId (or defaultId), so destructive confirmations default to cancel
  configureHost({ showMessageBox: undefined })
  const w = await dialog.showMessageBox({ message: 'm', buttons: ['取消', '开始'], defaultId: 0, cancelId: 0, checkboxChecked: true })
  assert.deepEqual(w, { response: 0, checkboxChecked: true })
  assert.ok(getShimWarnings().some((x) => x.code === 'dialog.host-missing' && x.message.includes('showMessageBox')))
  assert.deepEqual(await dialog.showMessageBox({ message: 'm', buttons: ['a', 'b'], defaultId: 1 }), { response: 1, checkboxChecked: false })
  assert.deepEqual(await dialog.showMessageBox({ message: 'm' }), { response: 0, checkboxChecked: false })
})

test('showOpenDialogSync / showSaveDialogSync use host *Sync callbacks', () => {
  configureHost({
    pickFilesSync: (options) => (options.title === 'cancel' ? null : ['/sync/a.txt', '/sync/b.txt']),
    pickDirectorySync: () => ({ canceled: false, filePaths: ['/sync/dir'] }),
    saveFileSync: () => '/sync/out.pkarchive',
  })
  assert.deepEqual(dialog.showOpenDialogSync({ properties: ['openFile'], title: 'ok' }), ['/sync/a.txt', '/sync/b.txt'])
  assert.equal(dialog.showOpenDialogSync({ properties: ['openFile'], title: 'cancel' }), undefined)
  assert.deepEqual(dialog.showOpenDialogSync({ properties: ['openDirectory'] }), ['/sync/dir'])
  assert.equal(dialog.showSaveDialogSync({ defaultPath: 'x' }), '/sync/out.pkarchive')

  configureHost({ saveFileSync: () => ({ canceled: true, filePath: '/ignored' }) })
  assert.equal(dialog.showSaveDialogSync({}), undefined)
})

test('sync dialogs consume FIFO presets from queueSyncDialogResult before async host callbacks', () => {
  configureHost({ pickFiles: async () => ['/async-not-used'] })
  queueSyncDialogResult('open', ['/preset/1.txt'])
  queueSyncDialogResult('open', { canceled: true })
  queueSyncDialogResult('open', '/preset/3.txt')
  assert.deepEqual(dialog.showOpenDialogSync({ properties: ['openFile'] }), ['/preset/1.txt'])
  assert.equal(dialog.showOpenDialogSync({ properties: ['openFile'] }), undefined)
  assert.deepEqual(dialog.showOpenDialogSync({ properties: ['openFile'] }), ['/preset/3.txt'])

  // queue exhausted: async host callback returns a Promise => cannot wait synchronously => undefined + warning
  clearShimWarnings()
  assert.equal(dialog.showOpenDialogSync({ properties: ['openFile'] }), undefined)
  assert.ok(getShimWarnings().some((w) => w.code === 'dialog.sync-host-async'))

  // save presets
  configureHost({ saveFile: async () => '/async.bin' })
  queueSyncDialogResult('save', '/preset/out.bin')
  queueSyncDialogResult('save', null)
  assert.equal(dialog.showSaveDialogSync({}), '/preset/out.bin')
  assert.equal(dialog.showSaveDialogSync({}), undefined)

  // messageBox queue
  queueSyncDialogResult('messageBox', 1)
  assert.equal(dialog.showMessageBoxSync({ buttons: ['a', 'b'], cancelId: 0 }), 1)

  clearSyncDialogQueue('open')
  clearSyncDialogQueue()
})

test('sync dialogs accept a non-thenable async-host return value and warn when no host exists', () => {
  configureHost({ pickFiles: () => ['/direct/sync.txt'] })
  assert.deepEqual(dialog.showOpenDialogSync({ properties: ['openFile'] }), ['/direct/sync.txt'])
  assert.equal(getShimWarnings().some((w) => w.code === 'dialog.sync-host-async'), false)

  configureHost({})
  clearShimWarnings()
  assert.equal(dialog.showOpenDialogSync({ properties: ['openDirectory'] }), undefined)
  assert.equal(dialog.showSaveDialogSync({}), undefined)
  assert.equal(dialog.showMessageBoxSync({ cancelId: 2 }), 2)
  const codes = getShimWarnings().map((w) => w.code)
  assert.ok(codes.includes('dialog.host-missing'))
})

test('showErrorBox records a warning without throwing', () => {
  assert.doesNotThrow(() => dialog.showErrorBox('启动失败', '配置已保留'))
  assert.ok(getShimWarnings().some((w) => w.code === 'dialog.showErrorBox' && w.message.includes('启动失败')))
})
