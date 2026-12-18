// Shared test helpers for @pagekin/host-import: programmatic ZIP writer (stored + deflate), EPUB fixture
// assembly helpers, temp workspaces, and cache-busted module loaders. No external downloads.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function loadApi() {
  return import(pathToFileURL(path.join(packageRoot, 'dist', 'pagekin-import.mjs')).href)
}

export async function loadUpstreamOracle() {
  return import(pathToFileURL(path.join(packageRoot, 'artifacts', 'upstream-epub-extraction.mjs')).href)
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

// ---------------------------------------------------------------------------------------------
// ZIP writer (store + deflate, UTF-8 names, no extras) — independent of the implementation under test.
// ---------------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) === 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build a ZIP buffer.
 * entries: array of [name, data, opts?] where opts = { store?: boolean }
 *         or an object map { name: data }.
 * options: { compress?: boolean } — deflate everything except `mimetype` / `store: true` entries.
 */
export function makeZip(entries, options = {}) {
  const list = Array.isArray(entries)
    ? entries
    : Object.entries(entries).map(([name, data]) => [name, data])
  const compressDefault = options.compress === true
  const localChunks = []
  const centralChunks = []
  let offset = 0
  for (const item of list) {
    const [name, raw, opts = {}] = item
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8')
    const nameBytes = Buffer.from(name, 'utf8')
    const store = opts.store === true || name === 'mimetype' || !compressDefault
    const method = store ? 0 : 8
    const payload = store ? data : zlib.deflateRawSync(data, { level: opts.level ?? 6 })
    const checksum = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x5421, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    const localOffset = offset
    localChunks.push(local, nameBytes, payload)
    offset += local.length + nameBytes.length + payload.length

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x5421, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(localOffset, 42)
    centralChunks.push(central, nameBytes)
  }
  const centralDirectory = Buffer.concat(centralChunks)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(list.length, 8)
  end.writeUInt16LE(list.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...localChunks, centralDirectory, end])
}

// ---------------------------------------------------------------------------------------------
// EPUB fixture building blocks
// ---------------------------------------------------------------------------------------------

export function containerXml(opfPath = 'OEBPS/content.opf') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
}

export function opfXml({
  version = '3.0',
  metadata = '',
  manifest = [],
  spine = [],
  spineAttrs = '',
  guide = '',
} = {}) {
  const manifestXml = manifest.map(item => {
    if (typeof item === 'string') return item
    const attrs = [
      `id="${item.id}"`,
      `href="${item.href}"`,
      `media-type="${item.mediaType ?? 'application/xhtml+xml'}"`,
      item.properties ? `properties="${item.properties}"` : '',
    ].filter(Boolean).join(' ')
    return `<item ${attrs}/>`
  }).join('\n    ')
  const spineXml = spine.map(item => {
    if (typeof item === 'string') return item
    return `<itemref idref="${item.idref}"${item.linear ? ` linear="${item.linear}"` : ''}/>`
  }).join('\n    ')
  const spineAttrText = spineAttrs ? ` ${spineAttrs}` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="${version}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    ${metadata}
  </metadata>
  <manifest>
    ${manifestXml}
  </manifest>
  <spine${spineAttrText}>
    ${spineXml}
  </spine>
  ${guide ? `<guide>\n    ${guide}\n  </guide>` : ''}
</package>`
}

export function xhtml({ title, body, headExtra = '', bodyAttrs = '', xmlDeclaration = '<?xml version="1.0" encoding="UTF-8"?>\n' } = {}) {
  const titleTag = title === undefined ? '' : `<title>${title}</title>`
  return `${xmlDeclaration}<html xmlns="http://www.w3.org/1999/xhtml"><head>${titleTag}${headExtra}</head><body${bodyAttrs}>${body}</body></html>`
}

export function utf16le(text, bom = true) {
  const bytes = Buffer.from(text, 'utf16le')
  return bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), bytes]) : bytes
}

export function utf16be(text, bom = true) {
  const le = Buffer.from(text, 'utf16le')
  const be = Buffer.alloc(le.length)
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1]
    be[i + 1] = le[i]
  }
  return bom ? Buffer.concat([Buffer.from([0xfe, 0xff]), be]) : be
}

/** Minimal legal EPUB 3 book: mimetype stored first, container, OPF with metadata/manifest/spine, nav, cover. */
export function buildStandardEpub(overrides = {}) {
  const coverBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4])
  const metadata = overrides.metadata ?? `
    <dc:identifier id="pub-id">urn:uuid:11111111-2222-3333-4444-555555555555</dc:identifier>
    <dc:title>雪夜归人</dc:title>
    <dc:creator>沈青</dc:creator>
    <dc:creator>陆云飞</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>书童出版社</dc:publisher>
    <dc:description>&lt;p&gt;一部关于&lt;b&gt;长安&lt;/b&gt;与旧镜的小说。&lt;/p&gt;</dc:description>
    <dc:subject>仙侠</dc:subject>
    <dc:subject>悬疑</dc:subject>
    <dc:date>2026-12-18</dc:date>
    <meta property="belongs-to-collection">长安系列</meta>
    <meta name="cover" content="cover-img"/>`
  const opf = overrides.opf ?? opfXml({
    version: '3.0',
    metadata,
    manifest: [
      { id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
      { id: 'cover-img', href: 'images/cover.png', mediaType: 'image/png', properties: 'cover-image' },
      { id: 'ch2', href: 'text/chapter-2.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'ch1', href: 'text/chapter-1.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'notes', href: 'text/notes.xhtml', mediaType: 'application/xhtml+xml' },
    ],
    spine: [
      { idref: 'nav' },
      { idref: 'ch1' },
      { idref: 'ch2' },
      { idref: 'notes', linear: 'no' },
    ],
  })
  const nav = overrides.nav ?? xhtml({
    title: '目录',
    body: `<nav epub:type="toc" id="toc"><h1>目录</h1><ol>
      <li><a href="text/chapter-1.xhtml">第一章 雨夜</a></li>
      <li><a href="text/chapter-2.xhtml#part2">第二章 重逢</a>
        <ol><li><a href="text/chapter-2.xhtml#part2a">重逢·其一</a></li></ol>
      </li>
    </ol></nav>`,
  })
  const entries = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opf],
    ['OPS/nav.xhtml', nav],
    ['OPS/text/chapter-1.xhtml', overrides.chapter1 ?? xhtml({
      title: '第一章 雨夜',
      body: `<h1>第一章 雨夜</h1><p>雨落在长安城。她说：“你好，世界。”</p><p>第二段<em>强调</em> &amp; &#x4E16;&#30028;，<strong>再见</strong>。</p><script>var secret = "脚本不应出现"</script><style>.x{color:red}</style>`,
    })],
    ['OPS/text/chapter-2.xhtml', overrides.chapter2 ?? xhtml({
      title: '第二章 重逢',
      body: `<h2>第二章 重逢</h2><p>Café 灯火未熄，陆云飞回来了。</p><p>她说：&ldquo;旧镜还在。&rdquo; &mdash; 完</p>`,
    })],
    ['OPS/text/notes.xhtml', xhtml({ title: '注释', body: '<h2>注释</h2><p>非线性的注释不应导入。</p>' })],
    ['OPS/images/cover.png', overrides.coverBytes ?? coverBytes],
  ]
  if (overrides.extraEntries) entries.push(...overrides.extraEntries)
  return { buffer: makeZip(entries, { compress: overrides.compress === true }), entries, coverBytes, metadata, opf, nav }
}

// ---------------------------------------------------------------------------------------------
// Temp workspace + misc
// ---------------------------------------------------------------------------------------------

export function workspace(prefix = 'pagekin-import-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function writeTempFile(dir, name, data) {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
  return file
}

/** Deterministic pseudo-random generator for fixtures/benchmarks. */
export function makeRandom(seed = 0x12345678) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/** Build a large synthetic EPUB for benchmarks: `count` chapters, each with `paragraphs` paragraphs. */
export function buildLargeEpub(count = 120, paragraphs = 8, compress = true) {
  const manifest = [{ id: 'nav', href: 'nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' }]
  const spine = [{ idref: 'nav' }]
  const entries = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OEBPS/content.opf')],
  ]
  let navItems = ''
  for (let index = 1; index <= count; index++) {
    const id = `ch${index}`
    const href = `text/chapter-${String(index).padStart(4, '0')}.xhtml`
    manifest.push({ id, href, mediaType: 'application/xhtml+xml' })
    spine.push({ idref: id })
    navItems += `<li><a href="${href}">第${index}章 长安夜话${index}</a></li>`
    let body = `<h2>第${index}章 长安夜话${index}</h2>`
    for (let p = 1; p <= paragraphs; p++) {
      body += `<p>第${index}章第${p}段：雨落在长安城的青石板上，灯笼在风里轻轻摇晃，旧镜映出远行人的影子，她说：“这一段路，终究要自己走完。”</p>`
    }
    entries.push([`OEBPS/${href}`, xhtml({ title: `第${index}章 长安夜话${index}`, body })])
  }
  entries.push(['OEBPS/nav.xhtml', xhtml({ title: '目录', body: `<nav epub:type="toc"><ol>${navItems}</ol></nav>` })])
  entries.push(['OEBPS/content.opf', opfXml({
    version: '3.0',
    metadata: '<dc:title>长安夜话</dc:title><dc:creator>测试作者</dc:creator><dc:language>zh-CN</dc:language>',
    manifest,
    spine,
  })])
  return makeZip(entries, { compress })
}
