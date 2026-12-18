import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadUpstreamOracle,
  buildStandardEpub,
  makeZip,
  containerXml,
  opfXml,
  xhtml,
  utf16le,
  workspace,
  writeTempFile,
} from './helpers.mjs'

const api = await loadApi()
const upstream = await loadUpstreamOracle()

async function expectImportError(promise, code, detailPart) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof api.ImportError, `expected ImportError, got ${error}`)
    assert.equal(error.code, code)
    if (detailPart !== undefined) assert.ok(String(error.detail).includes(detailPart), `detail ${error.detail} should include ${detailPart}`)
    return true
  })
}

test('extractEpub: standard EPUB 3 book — spine order, XHTML decoding, metadata, nav TOC, cover', async () => {
  const book = buildStandardEpub()
  const result = await api.extractEpub({ buffer: book.buffer, fileName: '长篇参考.epub' })

  assert.equal(result.format, 'epub')
  assert.equal(result.fileName, '长篇参考.epub')
  assert.equal(result.size, book.buffer.length)

  // Chapters: manifest order is ch2,ch1, but spine order is nav(跳过),ch1,ch2,notes(linear=no 跳过).
  assert.equal(result.chapterCount, 2)
  assert.equal(result.spineCount, 4)
  assert.deepEqual(result.chapters.map(chapter => [chapter.index, chapter.number, chapter.title]), [
    [1, 1, '雨夜'],
    [2, 2, '重逢'],
  ])
  const text1 = '雨落在长安城。她说：“你好，世界。”\n\n第二段强调 & 世界，再见。'
  const text2 = 'Café 灯火未熄，陆云飞回来了。\n\n她说：“旧镜还在。” — 完'
  assert.equal(result.chapters[0].text, text1)
  assert.equal(result.chapters[1].text, text2)
  assert.ok(!result.chapters[0].text.includes('脚本不应出现'))
  assert.ok(!result.chapters[0].text.includes('color:red'))
  assert.ok(!result.chapters.some(chapter => chapter.text.includes('非线性的注释')))
  assert.equal(result.chapters[0].wordCount, api.countDraftUnits(text1))
  assert.equal(result.chapters[1].wordCount, api.countDraftUnits(text2))
  assert.equal(result.totalWords, result.chapters[0].wordCount + result.chapters[1].wordCount)
  assert.equal(result.contentBytes, Buffer.byteLength(text1, 'utf8') + Buffer.byteLength(text2, 'utf8'))
  assert.deepEqual(result.warnings, [])

  // Metadata
  assert.deepEqual(result.metadata, {
    title: '雪夜归人',
    authors: ['沈青', '陆云飞'],
    language: 'zh-CN',
    publisher: '书童出版社',
    identifier: 'urn:uuid:11111111-2222-3333-4444-555555555555',
    description: '一部关于长安与旧镜的小说。',
    subjects: ['仙侠', '悬疑'],
    date: '2026-12-18',
    series: '长安系列',
    direction: 'default',
  })

  // EPUB3 nav TOC with nested depth and fragment handling
  assert.deepEqual(result.toc, [
    { title: '第一章 雨夜', href: 'text/chapter-1.xhtml', path: 'OPS/text/chapter-1.xhtml', fragment: null, depth: 1 },
    { title: '第二章 重逢', href: 'text/chapter-2.xhtml#part2', path: 'OPS/text/chapter-2.xhtml', fragment: 'part2', depth: 1 },
    { title: '重逢·其一', href: 'text/chapter-2.xhtml#part2a', path: 'OPS/text/chapter-2.xhtml', fragment: 'part2a', depth: 2 },
  ])

  // Cover (EPUB3 properties="cover-image" + EPUB2 <meta name="cover"> both point to the same item)
  assert.ok(result.cover)
  assert.equal(result.cover.path, 'OPS/images/cover.png')
  assert.equal(result.cover.mediaType, 'image/png')
  assert.equal(result.cover.size, book.coverBytes.length)
  assert.ok(Buffer.isBuffer(result.cover.data))
  assert.ok(result.cover.data.equals(book.coverBytes))

  // decodeExtraEntities:false keeps upstream-literal named entities
  const literal = await api.extractEpub({ buffer: book.buffer, fileName: '长篇参考.epub', decodeExtraEntities: false })
  assert.ok(literal.chapters[1].text.includes('&ldquo;旧镜还在。&rdquo; &mdash; 完'))

  // includeCover:false / includeToc:false
  const light = await api.extractEpub({ buffer: book.buffer, fileName: '长篇参考.epub', includeCover: false, includeToc: false })
  assert.equal(light.cover.path, 'OPS/images/cover.png')
  assert.equal(light.cover.data, undefined)
  assert.deepEqual(light.toc, [])

  // TOC entry cap is enforced with a warning instead of failing chapter extraction
  const truncated = await api.extractEpub({ buffer: book.buffer, fileName: '长篇参考.epub', limits: { maxTocEntries: 1 } })
  assert.equal(truncated.toc.length, 1)
  assert.ok(truncated.warnings.includes('toc_truncated'))
  assert.equal(truncated.chapterCount, 2)
})

test('extractEpub: single spine document with many embedded headings respects maxChapters', async () => {
  const headings = Array.from({ length: 12 }, (_, i) => `<h2>第${i + 1}章 标题${i + 1}</h2><p>正文${i + 1}。</p>`).join('')
  const buffer = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/book.opf')],
    ['OPS/book.opf', opfXml({
      metadata: '<dc:title>多章单文档</dc:title>',
      manifest: [{ id: 'novel', href: 'novel.xhtml', mediaType: 'application/xhtml+xml' }],
      spine: [{ idref: 'novel' }],
    })],
    ['OPS/novel.xhtml', xhtml({ title: 'novel', body: headings })],
  ])
  const all = await api.extractEpub({ buffer, fileName: 'many.epub' })
  assert.equal(all.chapterCount, 12)
  assert.deepEqual(all.chapters.map(ch => ch.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.equal(all.chapters[11].title, '标题12')
  assert.equal(all.chapters[11].text, '正文12。')
  await expectImportError(api.extractEpub({ buffer, fileName: 'many.epub', limits: { maxChapters: 5 } }), 'IMPORT_CHAPTER_COUNT_EXCEEDED')
})

test('extractEpub raw mode matches upstream extractEpubChapters exactly (bundled oracle)', async () => {
  const book = buildStandardEpub()
  const upstreamChapters = await upstream.extractEpubChapters(book.buffer)
  const raw = await api.extractEpub({
    buffer: book.buffer,
    fileName: '长篇参考.epub',
    splitEmbeddedHeadings: false,
    decodeExtraEntities: false,
  })
  assert.deepEqual(
    raw.chapters.map(chapter => ({ title: chapter.title, text: chapter.text })),
    upstreamChapters.map(chapter => ({ title: chapter.title, text: chapter.content })),
  )
  assert.equal(raw.chapters[0].title, '第一章 雨夜')
  assert.ok(raw.chapters[0].text.startsWith('第一章 雨夜\n\n雨落在长安城'))
  assert.ok(raw.chapters[1].text.includes('&ldquo;旧镜还在。&rdquo; &mdash; 完'))

  // Default extraction equals raw upstream after residual entity decoding + heading split (titles become 雨夜/重逢).
  const split = await api.extractEpub({ buffer: book.buffer, fileName: '长篇参考.epub' })
  assert.deepEqual(split.chapters.map(chapter => chapter.title), ['雨夜', '重逢'])
})

test('extractEpub: nested dirs, non-latin URL-encoded filenames, deflate, UTF-16LE entry, missing title, empty chapter, embedded heading split', async () => {
  const firstHref = 'Text/%E7%AC%AC%E4%B8%80%E7%AB%A0%20%E5%88%9D%E9%81%87.xhtml'
  // The nav document lives at OEBPS/Text/nav.xhtml, so its link is relative to OEBPS/Text/.
  const firstHrefFromNav = '%E7%AC%AC%E4%B8%80%E7%AB%A0%20%E5%88%9D%E9%81%87.xhtml'
  const entries = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OEBPS/content.opf')],
    ['OEBPS/content.opf', opfXml({
      version: '3.0',
      metadata: '<dc:language>zh-CN</dc:language>',
      manifest: [
        { id: 'nav', href: 'Text/nav.xhtml', mediaType: 'application/xhtml+xml', properties: 'nav' },
        { id: 'a', href: firstHref, mediaType: 'application/xhtml+xml' },
        { id: 'b', href: 'Text/untitled.xhtml', mediaType: 'application/xhtml+xml' },
        { id: 'c', href: 'Text/empty.xhtml', mediaType: 'application/xhtml+xml' },
        { id: 'd', href: 'Text/plain.html', mediaType: 'text/html' },
        { id: 'e', href: 'Text/%E5%8D%B7%E4%B8%80/%E5%BC%80%E7%AF%87.xhtml', mediaType: 'application/xhtml+xml' },
        { id: 'notes', href: 'Text/notes.xhtml', mediaType: 'application/xhtml+xml' },
      ],
      spine: [
        { idref: 'nav' }, { idref: 'a' }, { idref: 'b' }, { idref: 'c' },
        { idref: 'd' }, { idref: 'e' }, { idref: 'notes', linear: 'no' },
      ],
    })],
    ['OEBPS/Text/nav.xhtml', xhtml({ title: '目录', body: `<nav epub:type="toc"><ol><li><a href="${firstHrefFromNav}">初遇</a></li></ol></nav>` })],
    ['OEBPS/Text/第一章 初遇.xhtml', utf16le(xhtml({
      title: '初遇',
      body: '<h1>第一章 初遇</h1><p>夜里下起了雪，灯笼映着旧城墙。</p>',
    }))],
    ['OEBPS/Text/untitled.xhtml', xhtml({ body: '<p>无题正文，只有一段。</p>' })],
    ['OEBPS/Text/empty.xhtml', xhtml({ body: '<p>   </p><script>var x = 1</script>' })],
    ['OEBPS/Text/plain.html', '<html><body><h1>第三章 归途</h1><p>最后一段。</p><h1>第四章 长安</h1><p>风雪停了，他回头看了一眼。</p></body></html>'],
    ['OEBPS/Text/卷一/开篇.xhtml', xhtml({ body: '<p>卷一的开篇，没有标题标签。</p>' })],
    ['OEBPS/Text/notes.xhtml', xhtml({ body: '<p>非线性注释，不应导入。</p>' })],
  ]
  const buffer = makeZip(entries, { compress: true })

  const result = await api.extractEpub({ buffer, fileName: '嵌套变体.epub' })
  assert.equal(result.chapterCount, 5)
  assert.deepEqual(result.chapters.map(chapter => [chapter.index, chapter.number, chapter.title, chapter.text]), [
    [1, 1, '初遇', '夜里下起了雪，灯笼映着旧城墙。'],
    [2, 2, 'untitled', '无题正文，只有一段。'],
    [3, 3, '归途', '最后一段。'],
    [4, 4, '长安', '风雪停了，他回头看了一眼。'],
    // No-heading spine doc #4 (raw index 3) keeps upstream controller number = index + 1 = 4 → duplicate with 第四章.
    [5, 4, '开篇', '卷一的开篇，没有标题标签。'],
  ])
  assert.deepEqual(result.metadata.title, '初遇', 'missing dc:title falls back to first chapter title')
  assert.deepEqual(result.metadata.authors, [])
  assert.equal(result.metadata.direction, 'default')
  assert.deepEqual(result.warnings, ['duplicate_chapter_numbers'])
  assert.deepEqual(result.toc, [
    {
      title: '初遇',
      href: firstHrefFromNav,
      path: 'OEBPS/Text/第一章 初遇.xhtml',
      fragment: null,
      depth: 1,
    },
  ])
  assert.equal(result.cover, null)

  // Raw upstream-parity mode: one entry per non-empty spine document, titles from <title>/<h1>/file name.
  const raw = await api.extractEpub({ buffer, fileName: '嵌套变体.epub', splitEmbeddedHeadings: false, decodeExtraEntities: false })
  assert.deepEqual(
    raw.chapters.map(chapter => ({ title: chapter.title, text: chapter.text })),
    (await upstream.extractEpubChapters(buffer)).map(chapter => ({ title: chapter.title, text: chapter.content })),
  )
  assert.deepEqual(raw.chapters.map(chapter => chapter.title), ['第一章 初遇', 'untitled', '第三章 归途', '开篇'])
  assert.equal(raw.chapters[1].text, '无题正文，只有一段。')
  assert.equal(raw.chapters[3].text, '卷一的开篇，没有标题标签。')
  // No dc:title in raw mode → first spine chapter title includes the heading line.
  assert.equal(raw.metadata.title, '第一章 初遇')
})

test('extractEpub: EPUB 2 — NCX TOC, guide cover page <img>, RTL spine, calibre series, font obfuscation allowed', async () => {
  const coverBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01, 0x02])
  const opf = opfXml({
    version: '2.0',
    metadata: `
      <dc:title>铜镜记</dc:title>
      <dc:creator>佚名</dc:creator>
      <dc:language>zh-CN</dc:language>
      <meta name="calibre:series" content="古镜录"/>
      <meta name="cover" content="missing-id"/>`,
    manifest: [
      { id: 'ncx', href: 'toc.ncx', mediaType: 'application/x-dtbncx+xml' },
      { id: 'c1', href: 'chapters/c1.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'c2', href: 'chapters/c2.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'font1', href: 'fonts/book.ttf', mediaType: 'font/ttf' },
      { id: 'coverpage', href: 'art/coverpage.xhtml', mediaType: 'application/xhtml+xml' },
      { id: 'img1', href: 'art/front.jpg', mediaType: 'image/jpeg' },
    ],
    spineAttrs: 'toc="ncx" page-progression-direction="rtl"',
    spine: [{ idref: 'c1' }, { idref: 'c2' }],
    guide: '<reference type="cover" href="art/coverpage.xhtml" title="封面"/>',
  })
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:test"/></head>
  <docTitle><text>铜镜记</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1">
      <navLabel><text>第一章 铜镜</text></navLabel>
      <content src="chapters/c1.xhtml"/>
      <navPoint id="n1a" playOrder="2">
        <navLabel><text>铜镜·其一</text></navLabel>
        <content src="chapters/c1.xhtml#s1"/>
      </navPoint>
    </navPoint>
    <navPoint id="n2" playOrder="3">
      <navLabel><text>尾声</text></navLabel>
      <content src="chapters/c2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`
  const encryption = `<encryption xmlns="http://www.w3.org/2001/04/xmlenc#">
    <EncryptedData>
      <EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
      <CipherData><CipherReference URI="fonts/book.ttf"/></CipherData>
    </EncryptedData>
  </encryption>`
  const buffer = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('content.opf')],
    ['META-INF/encryption.xml', encryption],
    ['content.opf', opf],
    ['toc.ncx', ncx],
    ['chapters/c1.xhtml', xhtml({ title: '第一章 铜镜', body: '<h1>第一章 铜镜</h1><p>铜镜微凉，照见旧人。</p>' })],
    ['chapters/c2.xhtml', xhtml({ title: '尾声', body: '<p>尾声正文，一切归于平静。</p>' })],
    ['fonts/book.ttf', Buffer.from([0, 1, 2, 3, 4, 5])],
    ['art/coverpage.xhtml', xhtml({ title: '封面', body: '<div><img src="front.jpg" alt="封面"/></div>' })],
    ['art/front.jpg', coverBytes],
  ], { compress: true })

  const result = await api.extractEpub({ buffer, fileName: '铜镜记.epub' })
  assert.equal(result.metadata.title, '铜镜记')
  assert.deepEqual(result.metadata.authors, ['佚名'])
  assert.equal(result.metadata.series, '古镜录')
  assert.equal(result.metadata.direction, 'rtl')
  assert.deepEqual(result.chapters.map(chapter => [chapter.number, chapter.title, chapter.text]), [
    [1, '铜镜', '铜镜微凉，照见旧人。'],
    [2, '尾声', '尾声正文，一切归于平静。'],
  ])
  assert.deepEqual(result.toc, [
    { title: '第一章 铜镜', href: 'chapters/c1.xhtml', path: 'chapters/c1.xhtml', fragment: null, depth: 1 },
    { title: '铜镜·其一', href: 'chapters/c1.xhtml#s1', path: 'chapters/c1.xhtml', fragment: 's1', depth: 2 },
    { title: '尾声', href: 'chapters/c2.xhtml', path: 'chapters/c2.xhtml', fragment: null, depth: 1 },
  ])
  assert.ok(result.cover)
  assert.equal(result.cover.path, 'art/front.jpg')
  assert.equal(result.cover.mediaType, 'image/jpeg')
  assert.equal(result.cover.size, coverBytes.length)
  assert.ok(result.cover.data.equals(coverBytes))
})

test('extractEpub: cover resolution variants — EPUB2 meta name=cover, guide image, oversized cover skipped, guide page without img', async () => {
  const makeBook = (metadata, manifest, guide = '', extraEntries = []) => makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/book.opf')],
    ['OPS/book.opf', opfXml({
      version: '2.0',
      metadata: `<dc:title>封面测试</dc:title>${metadata}`,
      manifest: [
        { id: 'c1', href: 'c1.xhtml', mediaType: 'application/xhtml+xml' },
        ...manifest,
      ],
      spine: [{ idref: 'c1' }],
      guide,
    })],
    ['OPS/c1.xhtml', xhtml({ title: '第一章', body: '<h1>第一章 开始</h1><p>正文。</p>' })],
    ...extraEntries,
  ])

  // meta name="cover" pointing at a non-"cover"-named image
  const viaMeta = await api.extractEpub({
    buffer: makeBook('<meta name="cover" content="front"/>', [{ id: 'front', href: 'pics/aaa.jpg', mediaType: 'image/jpeg' }], '', [['OPS/pics/aaa.jpg', Buffer.from([1, 2, 3])]]),
    fileName: 'a.epub',
  })
  assert.equal(viaMeta.cover.path, 'OPS/pics/aaa.jpg')
  assert.equal(viaMeta.cover.size, 3)

  // guide reference pointing directly at an image
  const viaGuide = await api.extractEpub({
    buffer: makeBook('', [{ id: 'pic', href: 'pics/bbb.png', mediaType: 'image/png' }], '<reference type="cover" href="pics/bbb.png"/>', [['OPS/pics/bbb.png', Buffer.from([9, 8, 7, 6])]]),
    fileName: 'b.epub',
  })
  assert.equal(viaGuide.cover.path, 'OPS/pics/bbb.png')
  assert.equal(viaGuide.cover.mediaType, 'image/png')

  // oversized cover: metadata kept, bytes skipped, warning emitted
  const bigCover = Buffer.alloc(64, 7)
  const tooBig = await api.extractEpub({
    buffer: makeBook('<meta name="cover" content="front"/>', [{ id: 'front', href: 'pics/big.jpg', mediaType: 'image/jpeg' }], '', [['OPS/pics/big.jpg', bigCover]]),
    fileName: 'c.epub',
    limits: { maxCoverBytes: 16 },
  })
  assert.equal(tooBig.cover.size, 64)
  assert.equal(tooBig.cover.data, undefined)
  assert.ok(tooBig.warnings.includes('cover_too_large'))
  assert.equal(tooBig.chapters.length, 1)

  // guide cover page exists but has no <img> → no cover, no crash
  const noImage = await api.extractEpub({
    buffer: makeBook('', [{ id: 'coverpage', href: 'cover.xhtml', mediaType: 'application/xhtml+xml' }], '<reference type="cover" href="cover.xhtml"/>', [['OPS/cover.xhtml', xhtml({ title: 'Cover', body: '<p>Cover</p>' })]]),
    fileName: 'd.epub',
  })
  assert.equal(noImage.cover, null)

  // fallback by manifest id/href naming
  const byName = await api.extractEpub({
    buffer: makeBook('', [{ id: 'img', href: 'images/book-cover.png', mediaType: 'image/png' }], '', [['OPS/images/book-cover.png', Buffer.from([5, 5])]]),
    fileName: 'e.epub',
  })
  assert.equal(byName.cover.path, 'OPS/images/book-cover.png')
})

test('extractEpub: corrupt / non-epub / truncated / missing container / missing package / zip-slip errors', async () => {
  const book = buildStandardEpub()
  const opf = book.opf

  await expectImportError(api.extractEpub({ buffer: Buffer.from('not a zip archive'), fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'not_zip')
  await expectImportError(api.extractEpub({ buffer: Buffer.alloc(0), fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'empty_file')
  await expectImportError(api.extractEpub({ buffer: book.buffer.subarray(0, Math.floor(book.buffer.length * 0.6)), fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE')
  // Truncated central directory (EOCD cut off)
  await expectImportError(api.extractEpub({ buffer: book.buffer.subarray(0, book.buffer.length - 10), fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE')
  // Invalid UTF-8 bytes inside an XHTML chapter → upstream strict decoding rejects as invalid archive
  const badUtf8 = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opfXml({
      metadata: '<dc:title>坏编码</dc:title>',
      manifest: [{ id: 'c1', href: 'c1.xhtml' }],
      spine: [{ idref: 'c1' }],
    })],
    ['OPS/c1.xhtml', Buffer.concat([Buffer.from('<html><body><p>'), Buffer.from([0xc3, 0x28, 0xff]), Buffer.from('</p></body></html>')])],
  ])
  await expectImportError(api.extractEpub({ buffer: badUtf8, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'undecodable_document')

  const noContainer = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['OPS/package.opf', opf],
    ['OPS/text/chapter-1.xhtml', xhtml({ body: '<p>正文</p>' })],
  ])
  await expectImportError(api.extractEpub({ buffer: noContainer, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'missing_container')

  const noPackage = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/missing.opf')],
  ])
  await expectImportError(api.extractEpub({ buffer: noPackage, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'missing_package')

  const badContainer = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<container><rootfiles></rootfiles></container>'],
  ])
  await expectImportError(api.extractEpub({ buffer: badContainer, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'invalid_container')

  const zipSlip = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['../evil.txt', 'should never be read'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opf],
  ])
  // yauzl's strictFileNames rejects `../evil.txt` while indexing (error event) → corrupt_zip / invalid_entry_name.
  await expectImportError(api.extractEpub({ buffer: zipSlip, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE')

  const duplicateEntry = buildStandardEpub({
    extraEntries: [['OPS/text/chapter-1.xhtml', xhtml({ title: '重复', body: '<p>重复条目</p>' })]],
  })
  await expectImportError(api.extractEpub({ buffer: duplicateEntry.buffer, fileName: 'dup.epub' }), 'EPUB_INVALID_ARCHIVE', 'duplicate_entry')

  const missingContent = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opfXml({
      metadata: '<dc:title>缺章节</dc:title>',
      manifest: [{ id: 'c1', href: 'missing.xhtml' }],
      spine: [{ idref: 'c1' }],
    })],
  ])
  await expectImportError(api.extractEpub({ buffer: missingContent, fileName: 'x.epub' }), 'EPUB_INVALID_ARCHIVE', 'missing_content_document')
})

test('extractEpub: DRM is rejected with EPUB_DRM_UNSUPPORTED; invalid encryption metadata is invalid archive', async () => {
  const encryption = `<encryption xmlns="http://www.w3.org/2001/04/xmlenc#">
    <EncryptedData>
      <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
      <CipherData><CipherReference URI="OPS/text/chapter-1.xhtml"/></CipherData>
    </EncryptedData>
  </encryption>`
  const protectedBook = buildStandardEpub({ extraEntries: [['META-INF/encryption.xml', encryption]] })
  await expectImportError(api.extractEpub({ buffer: protectedBook.buffer, fileName: 'protected.epub' }), 'EPUB_DRM_UNSUPPORTED')

  const malformed = buildStandardEpub({ extraEntries: [['META-INF/encryption.xml', '<encryption/>']] })
  await expectImportError(api.extractEpub({ buffer: malformed.buffer, fileName: 'malformed.epub' }), 'EPUB_INVALID_ARCHIVE')
})

test('extractEpub: empty spine / no content documents / no readable text / limits / oversized chapter', async () => {
  const wrap = (opf) => makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opf],
  ])

  const emptySpine = wrap(opfXml({
    metadata: '<dc:title>空书</dc:title>',
    manifest: [{ id: 'c1', href: 'c1.xhtml' }],
    spine: [],
  }))
  await expectImportError(api.extractEpub({ buffer: emptySpine, fileName: 'empty.epub' }), 'EPUB_EMPTY_BOOK', 'empty_spine')

  const onlyNav = wrap(opfXml({
    metadata: '<dc:title>只有目录</dc:title>',
    manifest: [
      { id: 'nav', href: 'nav.xhtml', properties: 'nav' },
      { id: 'c1', href: 'c1.xhtml' },
    ],
    spine: [{ idref: 'nav' }, { idref: 'c1', linear: 'no' }],
  }))
  await expectImportError(api.extractEpub({ buffer: onlyNav, fileName: 'nav.epub' }), 'EPUB_EMPTY_BOOK', 'no_content_documents')

  const blankBook = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/package.opf')],
    ['OPS/package.opf', opfXml({
      metadata: '<dc:title>空白章节</dc:title>',
      manifest: [{ id: 'c1', href: 'c1.xhtml' }],
      spine: [{ idref: 'c1' }],
    })],
    ['OPS/c1.xhtml', xhtml({ title: '空章', body: '<p> \n </p><script>var secret = 1</script><!-- nothing -->' })],
  ])
  await expectImportError(api.extractEpub({ buffer: blankBook, fileName: 'blank.epub' }), 'EPUB_NO_CHAPTERS', 'no_readable_chapters')

  const book = buildStandardEpub()
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxArchiveEntries: 3 } }), 'EPUB_EXPANSION_LIMIT')
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxArchiveEntryBytes: 64 } }), 'EPUB_EXPANSION_LIMIT')
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxFileBytes: 64 } }), 'IMPORT_FILE_TOO_LARGE')
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxChapterBytes: 8 } }), 'IMPORT_CHAPTER_TOO_LARGE')
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxChapters: 1 } }), 'IMPORT_CHAPTER_COUNT_EXCEEDED')
  await expectImportError(api.extractEpub({ buffer: book.buffer, fileName: 'x.epub', limits: { maxChapters: 0 } }), 'IMPORT_INVALID_INPUT', 'invalid_limit')
  await expectImportError(api.extractEpub({}), 'IMPORT_INVALID_INPUT')
  await expectImportError(api.extractEpub(null), 'IMPORT_INVALID_INPUT')
  await expectImportError(api.extractEpub({ buffer: 'not-bytes' }), 'IMPORT_INVALID_INPUT')
})

test('extractEpub: path input, Uint8Array input, missing/unreadable path, Uint8Array file', async () => {
  const dir = workspace()
  try {
    const book = buildStandardEpub()
    const file = writeTempFile(dir, '磁盘上的书.epub', book.buffer)
    const fromPath = await api.extractEpub({ path: file })
    assert.equal(fromPath.fileName, '磁盘上的书.epub')
    assert.equal(fromPath.chapterCount, 2)
    assert.equal(fromPath.metadata.title, '雪夜归人')

    // fileName override wins over path basename
    const renamed = await api.extractEpub({ path: file, fileName: '自定义.epub' })
    assert.equal(renamed.fileName, '自定义.epub')

    // Uint8Array (not Buffer) input
    const fromTypedArray = await api.extractEpub({ buffer: new Uint8Array(book.buffer), fileName: 'typed.epub' })
    assert.deepEqual(fromTypedArray.chapters, fromPath.chapters)

    await expectImportError(api.extractEpub({ path: path.join(dir, 'missing.epub') }), 'IMPORT_FILE_READ_FAILED')
    await expectImportError(api.extractEpub({ path: dir }), 'IMPORT_FILE_READ_FAILED', 'not_a_file')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
