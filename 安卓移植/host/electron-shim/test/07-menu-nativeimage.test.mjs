import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  Menu, nativeImage, resetHostForTests, getShimWarnings, clearShimWarnings,
} from '../dist/index.mjs'
import { makeTempDir, removeDir, fakePng, fakeJpeg } from '../support/helpers.mjs'

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('Menu.buildFromTemplate records items; setApplicationMenu/getApplicationMenu manage the app menu', () => {
  const template = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [] },
  ]
  const menu = Menu.buildFromTemplate(template)
  assert.equal(menu.items.length, 5)
  assert.equal(menu.items[0].role, 'fileMenu')
  assert.equal(menu.items[2].label, 'View')
  assert.equal(menu.items[2].submenu.length, 5)
  assert.equal(menu.items[2].submenu[3].type, 'separator')
  assert.equal(menu.template, template)
  assert.equal(Menu.getApplicationMenu(), null)

  Menu.setApplicationMenu(menu)
  assert.equal(Menu.getApplicationMenu(), menu)
  assert.equal(Menu.getApplicationMenu().items.length, 5)

  Menu.setApplicationMenu(null)
  assert.equal(Menu.getApplicationMenu(), null)
  assert.equal(Menu.getApplicationMenu(), null)

  assert.throws(() => Menu.buildFromTemplate('not-an-array'), TypeError)
  assert.throws(() => new Menu('nope'), TypeError)
  assert.throws(() => Menu.setApplicationMenu({ items: 'not-array' }), TypeError)
  assert.throws(() => Menu.setApplicationMenu('nope'), TypeError)
})

test('Menu instance helpers: append/insert/getMenuItemById/popup warning', () => {
  const menu = new Menu([{ id: 'open', label: '打开' }, { id: 'quit', label: '退出' }])
  menu.append({ id: 'about', label: '关于' })
  menu.insert(1, { id: 'save', label: '保存' })
  assert.deepEqual(menu.items.map((i) => i.id), ['open', 'save', 'quit', 'about'])
  assert.equal(menu.getMenuItemById('save').label, '保存')
  assert.equal(menu.getMenuItemById('missing'), null)
  assert.doesNotThrow(() => menu.popup({ window: null }))
  menu.popup()
  menu.closePopup()
  Menu.sendActionToFirstResponder('undo:')
  const codes = getShimWarnings().map((w) => w.code)
  assert.equal(codes.filter((c) => c === 'menu.placeholder').length, 2, 'popup + sendActionToFirstResponder warnings')
  assert.equal(getShimWarnings().filter((w) => w.message.includes('popup')).length, 1, 'popup warning is recorded once')
})

test('nativeImage.createFromBuffer sniffs PNG dimensions and supports geometry methods (no encoder)', () => {
  const png = fakePng(1000, 500)
  const image = nativeImage.createFromBuffer(png)
  assert.equal(image.isEmpty(), false)
  assert.deepEqual(image.getSize(), { width: 1000, height: 500 })
  assert.equal(image.getAspectRatio(), 2)
  assert.deepEqual(image.getScaleFactors(), [1])

  const byWidth = image.resize({ width: 256, quality: 'good' })
  assert.deepEqual(byWidth.getSize(), { width: 256, height: 128 })
  assert.deepEqual(image.getSize(), { width: 1000, height: 500 }, 'resize returns a new image')
  assert.deepEqual(image.resize({ height: 100 }).getSize(), { width: 200, height: 100 })
  assert.deepEqual(image.resize({ width: 300, height: 300 }).getSize(), { width: 300, height: 300 })
  assert.deepEqual(image.resize({}).getSize(), { width: 1000, height: 500 })
  assert.deepEqual(image.crop({ x: 0, y: 0, width: 64, height: 32 }).getSize(), { width: 64, height: 32 })
  assert.deepEqual(image.crop({ width: 99999, height: 99999 }).getSize(), { width: 1000, height: 500 })

  clearShimWarnings()
  const encoded = byWidth.toPNG()
  assert.equal(Buffer.isBuffer(encoded), true)
  assert.equal(encoded.byteLength, 0, 'no image codec in the shim: empty buffer signals "cannot re-encode"')
  assert.equal(byWidth.toJPEG(82).byteLength, 0)
  assert.equal(byWidth.toBitmap().byteLength, 0)
  assert.equal(byWidth.toPNG().byteLength, 0)
  assert.equal(byWidth.toDataURL().startsWith('data:image/png;base64,'), true)
  const warnings = getShimWarnings().filter((w) => w.code === 'nativeImage.no-encoder')
  assert.equal(warnings.length, 1, 'no-encoder warning recorded once')
  assert.match(warnings[0].message, /图像编码器/)
})

test('nativeImage supports JPEG/GIF/WebP headers, empty/invalid buffers, template flag', () => {
  assert.deepEqual(nativeImage.createFromBuffer(fakeJpeg(128, 64)).getSize(), { width: 128, height: 64 })
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x00, 0x10, 0x00, 0x00, 0x00, 0x00])
  assert.deepEqual(nativeImage.createFromBuffer(gif).getSize(), { width: 32, height: 16 })
  // VP8X WebP: canvas width-1 = 0x0000FF (256), height-1 = 0x00003F (64)
  const webp = Buffer.alloc(30)
  webp.write('RIFF', 0, 'ascii'); webp.write('WEBP', 8, 'ascii'); webp.write('VP8X', 12, 'ascii')
  webp[24] = 0xff; webp[25] = 0x00; webp[26] = 0x00; webp[27] = 0x3f; webp[28] = 0; webp[29] = 0
  assert.deepEqual(nativeImage.createFromBuffer(webp).getSize(), { width: 256, height: 64 })

  const empty = nativeImage.createEmpty()
  assert.equal(empty.isEmpty(), true)
  assert.deepEqual(empty.getSize(), { width: 0, height: 0 })
  assert.equal(empty.getAspectRatio(), 1)
  assert.equal(empty.resize({ width: 10 }).isEmpty(), true)
  assert.equal(empty.crop({ width: 5, height: 5 }).isEmpty(), true)
  assert.equal(empty.toPNG().byteLength, 0)
  assert.equal(empty.isTemplateImage(), false)
  empty.setTemplateImage(true)
  assert.equal(empty.isTemplateImage(), true)

  const garbage = nativeImage.createFromBuffer(Buffer.from('not an image at all'))
  assert.equal(garbage.isEmpty(), true)
  assert.equal(nativeImage.createFromBuffer('not-buffer').isEmpty(), true)
  // explicit size overrides sniffing (createFromBuffer options)
  assert.deepEqual(nativeImage.createFromBuffer(Buffer.from('raw-bytes'), { width: 12, height: 34 }).getSize(), { width: 12, height: 34 })
  assert.deepEqual(nativeImage.createFromBuffer(Buffer.from('raw'), { width: 12, height: 34, scaleFactor: 2 }).getScaleFactors(), [2])
})

test('nativeImage.createFromPath / createFromDataURL / createFromBitmap / createThumbnailFromPath', async () => {
  const dir = makeTempDir()
  try {
    const file = path.join(dir, 'avatar.png')
    fs.writeFileSync(file, fakePng(300, 200))
    const fromPath = nativeImage.createFromPath(file)
    assert.equal(fromPath.isEmpty(), false)
    assert.deepEqual(fromPath.getSize(), { width: 300, height: 200 })
    assert.equal(nativeImage.createFromPath(path.join(dir, 'missing.png')).isEmpty(), true)

    const dataUrl = 'data:image/png;base64,' + fakePng(48, 24).toString('base64')
    assert.deepEqual(nativeImage.createFromDataURL(dataUrl).getSize(), { width: 48, height: 24 })
    assert.equal(nativeImage.createFromDataURL('not-a-data-url').isEmpty(), true)

    assert.deepEqual(nativeImage.createFromBitmap(Buffer.alloc(64), { width: 4, height: 4 }).getSize(), { width: 4, height: 4 })
    assert.equal(nativeImage.createFromBitmap(Buffer.alloc(64), { width: 0, height: 4 }).isEmpty(), true)
    assert.equal(nativeImage.createFromNamedImage('NSImageNameInfo').isEmpty(), true)

    const thumb = await nativeImage.createThumbnailFromPath(file, { width: 64, height: 64 })
    assert.deepEqual(thumb.getSize(), { width: 64, height: 64 })
    const noThumb = await nativeImage.createThumbnailFromPath(path.join(dir, 'missing.png'), { width: 64, height: 64 })
    assert.equal(noThumb.isEmpty(), true)
  } finally {
    removeDir(dir)
  }
})

test('avatar compression fallback: upstream algorithm keeps original bytes when toPNG() is empty', () => {
  // Mirrors electron/services/avatar-image.ts compressAvatarImage() decision logic.
  function compressLikeUpstream(bytes, extension) {
    const unchanged = () => ({ bytes, extension })
    try {
      const image = nativeImage.createFromBuffer(bytes)
      if (!image || image.isEmpty()) return unchanged()
      const { width, height } = image.getSize()
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return unchanged()
      const resized = Math.max(width, height) > 256
        ? width >= height ? image.resize({ width: 256, quality: 'good' }) : image.resize({ height: 256, quality: 'good' })
        : image
      const encoded = extension === 'png' ? resized.toPNG() : resized.toJPEG(82)
      return encoded.byteLength > 0 && encoded.byteLength < bytes.byteLength
        ? { bytes: encoded, extension: extension === 'png' ? 'png' : 'jpg' }
        : unchanged()
    } catch {
      return unchanged()
    }
  }
  const big = fakePng(1024, 512, 2048)
  const result = compressLikeUpstream(big, 'png')
  assert.equal(result.bytes, big, 'original buffer preserved when the shim cannot re-encode')
  assert.equal(result.extension, 'png')
  const small = fakePng(128, 128)
  assert.equal(compressLikeUpstream(small, 'jpg').bytes, small)
})
