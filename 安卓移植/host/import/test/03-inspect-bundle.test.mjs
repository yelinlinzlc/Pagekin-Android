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
  workspace,
  writeTempFile,
  packageRoot,
} from './helpers.mjs'

const api = await loadApi()
const upstream = await loadUpstreamOracle()
const GB18030_SAMPLE_HEX = 'b5da31d5c220b3a4b0b20d0ad3eac2e4d4dab3a4b0b2b3c7a1a30d0acbfdcbb5a3baa1b0c4e3bac3a3accac0bde7a1a3a1b10d0ab5da32d5c220d6d8b7ea0d0ab5c6bbf0ceb4cfa8a3acb9cac8cbb9e9c0b4a1a30d0a'

test('inspectFile(epub): format, size, chapter count, preview, metadata summary, cover/toc flags', async () => {
  const book = buildStandardEpub()
  const info = await api.inspectFile({ buffer: book.buffer, fileName: '长篇参考.epub' })
  assert.equal(info.ok, true)
  assert.equal(info.format, 'epub')
  assert.equal(info.fileName, '长篇参考.epub')
  assert.equal(info.size, book.buffer.length)
  assert.equal(info.chapterCount, 2)
  assert.equal(info.spineCount, 4)
  assert.equal(info.previewRemaining, 0)
  assert.equal(info.hasCover, true)
  assert.deepEqual(info.cover, { path: 'OPS/images/cover.png', mediaType: 'image/png', size: book.coverBytes.length })
  assert.equal(info.tocCount, 3)
  assert.deepEqual(info.duplicateNumbers, [])
  assert.deepEqual(info.warnings, [])
  assert.deepEqual(info.metadata, {
    title: '雪夜归人',
    authors: ['沈青', '陆云飞'],
    language: 'zh-CN',
    publisher: '书童出版社',
    series: '长安系列',
    direction: 'default',
  })
  assert.equal(info.encoding, undefined)
  assert.equal('error' in info, false)
  assert.equal(info.preview.length, 2)
  assert.deepEqual(info.preview.map(ch => [ch.index, ch.number, ch.title]), [[1, 1, '雨夜'], [2, 2, '重逢']])
  assert.ok(info.preview[0].textPreview.startsWith('雨落在长安城。她说'))
  assert.ok(!info.preview[0].textPreview.includes('\n'))
  assert.equal(info.preview[0].wordCount, api.countDraftUnits('雨落在长安城。她说：“你好，世界。”\n\n第二段强调 & 世界，再见。'))
  assert.equal(info.totalWords, info.preview[0].wordCount + info.preview[1].wordCount)
  assert.ok(info.contentBytes > 0)

  // previewLimit + previewTextLength overrides (code-point safe)
  const limited = await api.inspectFile({ buffer: book.buffer, fileName: '长篇参考.epub', limits: { previewLimit: 1 }, previewTextLength: 5 })
  assert.equal(limited.preview.length, 1)
  assert.equal(limited.previewRemaining, 1)
  assert.equal(Array.from(limited.preview[0].textPreview).length, 5)
  assert.equal(limited.preview[0].textPreview, '雨落在长安')
})

test('inspectFile(epub): splitEmbeddedHeadings default splits one spine document like the import workflow', async () => {
  const singleDocBook = makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', containerXml('OPS/book.opf')],
    ['OPS/book.opf', opfXml({
      metadata: '<dc:title>单文档多章</dc:title>',
      manifest: [{ id: 'novel', href: 'novel.xhtml', mediaType: 'application/xhtml+xml' }],
      spine: [{ idref: 'novel' }],
    })],
    ['OPS/novel.xhtml', xhtml({
      title: 'novel',
      body: '<h1>第一章 雨夜</h1><p>雨落长安，陆云飞归来。</p><h1>第二章 重逢</h1><p>Café 中，她听见旧日歌声。</p>',
    })],
  ])
  const split = await api.inspectFile({ buffer: singleDocBook, fileName: 'single.epub' })
  assert.equal(split.ok, true)
  assert.equal(split.chapterCount, 2)
  assert.equal(split.spineCount, 1)
  assert.deepEqual(split.preview.map(ch => ch.title), ['雨夜', '重逢'])
  assert.deepEqual(split.preview.map(ch => ch.number), [1, 2])
  assert.equal(split.metadata.title, '单文档多章')

  const raw = await api.inspectFile({ buffer: singleDocBook, fileName: 'single.epub', splitEmbeddedHeadings: false })
  assert.equal(raw.ok, true)
  assert.equal(raw.chapterCount, 1)
  assert.equal(raw.preview[0].title, '第一章 雨夜')
  assert.ok(raw.preview[0].textPreview.startsWith('第一章 雨夜 雨落长安'))
})

test('inspectFile(txt/md): encoding probe, 8-chapter preview cap, duplicate numbers, empty/titleOnly soft states', async () => {
  // GB18030 source with 10 chapters, chapter 3 duplicated (number 3 twice → 11 headings total? keep 10 with one duplicate)
  const chapterText = [
    '第1章 开始', '第一章正文。', '第2章 继续', '第二章正文，\n\n第二段。',
    '第3章 铜镜', '第三章正文。', '第3章 重号', '重号正文。',
    '第4章 四', '正文四。', '第5章 五', '正文五。', '第6章 六', '正文六。',
    '第7章 七', '正文七。', '第8章 八', '正文八。', '第9章 九', '正文九。',
  ].join('\n')
  // Encode to GB18030 via a small pure-JS bridge is unavailable; instead verify encoding probe with the fixed
  // GB18030 sample and preview cap with a UTF-8 10-chapter text.
  const gb = api.parsePlainText({ buffer: Buffer.from(GB18030_SAMPLE_HEX, 'hex'), fileName: 'gbk.txt' })
  const gbInfo = await api.inspectFile({ buffer: Buffer.from(GB18030_SAMPLE_HEX, 'hex'), fileName: 'gbk.txt' })
  assert.equal(gbInfo.ok, true)
  assert.equal(gbInfo.format, 'txt')
  assert.equal(gbInfo.encoding.encoding, 'gb18030')
  assert.equal(gbInfo.encoding.source, 'gb18030-heuristic')
  assert.equal(gbInfo.chapterCount, gb.chapterCount)
  assert.deepEqual(gbInfo.preview.map(ch => ch.title), ['长安', '重逢'])
  assert.ok(gbInfo.warnings.includes('decoded_as_gb18030'))

  const utf8 = Buffer.from(chapterText, 'utf8')
  const info = await api.inspectFile({ buffer: utf8, fileName: '十兄弟.txt' })
  assert.equal(info.ok, true)
  assert.equal(info.format, 'txt')
  assert.equal(info.encoding.encoding, 'utf-8')
  assert.equal(info.encoding.source, 'utf8-valid')
  assert.equal(info.chapterCount, 10)
  assert.equal(info.preview.length, 8)
  assert.equal(info.previewRemaining, 2)
  assert.deepEqual(info.duplicateNumbers, [3])
  assert.ok(info.warnings.includes('duplicate_chapter_numbers'))
  assert.equal(info.preview[0].title, '开始')
  assert.equal(info.preview[0].textPreview, '第一章正文。')
  assert.equal(info.preview[2].title, '铜镜')
  assert.equal(info.preview[3].title, '重号')
  assert.equal(info.preview[3].number, 3)
  assert.equal(info.hasChapterHeadings, true)
  assert.equal(info.empty, false)
  assert.equal(info.titleOnly, false)

  const mdInfo = await api.inspectFile({ buffer: Buffer.from('# 书名\n\n## 第1章 初见\n正文。\n', 'utf8'), fileName: 'story.md' })
  assert.equal(mdInfo.ok, true)
  assert.equal(mdInfo.format, 'md')
  assert.equal(mdInfo.chapterCount, 1)
  assert.equal(mdInfo.preview[0].title, '初见')

  // Empty / title-only text sources: ok:false with dedicated codes, but encoding and flags are still reported.
  const emptyInfo = await api.inspectFile({ buffer: Buffer.from(''), fileName: 'empty.txt' })
  assert.equal(emptyInfo.ok, false)
  assert.equal(emptyInfo.error.code, 'TEXT_EMPTY')
  assert.equal(emptyInfo.empty, true)
  assert.equal(emptyInfo.titleOnly, false)
  assert.equal(emptyInfo.encoding.encoding, 'utf-8')
  assert.equal(emptyInfo.chapterCount, 0)
  assert.deepEqual(emptyInfo.preview, [])
  assert.equal(emptyInfo.previewRemaining, 0)

  const titleOnlyInfo = await api.inspectFile({ buffer: Buffer.from('第1章 只有标题\n第2章 也没有正文', 'utf8'), fileName: 'titles.txt' })
  assert.equal(titleOnlyInfo.ok, false)
  assert.equal(titleOnlyInfo.error.code, 'TEXT_TITLE_ONLY')
  assert.equal(titleOnlyInfo.titleOnly, true)
  assert.equal(titleOnlyInfo.empty, false)
  assert.equal(titleOnlyInfo.hasChapterHeadings, true)
  assert.equal(titleOnlyInfo.chapterCount, 0)
  assert.equal(titleOnlyInfo.encoding.source, 'utf8-valid')
})

test('inspectFile: content failures return ok:false with codes instead of throwing', async () => {
  const dir = workspace()
  try {
    const book = buildStandardEpub()
    const corrupt = await api.inspectFile({ buffer: Buffer.from('not a zip'), fileName: 'bad.epub' })
    assert.equal(corrupt.ok, false)
    assert.equal(corrupt.format, 'epub')
    assert.equal(corrupt.error.code, 'EPUB_INVALID_ARCHIVE')
    assert.ok(corrupt.error.message.includes('EPUB_INVALID_ARCHIVE'))
    assert.equal(corrupt.error.detail, 'not_zip')
    assert.equal(corrupt.size, Buffer.byteLength('not a zip'))
    assert.equal(corrupt.chapterCount, 0)
    assert.deepEqual(corrupt.preview, [])
    assert.equal(corrupt.previewRemaining, 0)
    assert.deepEqual(corrupt.warnings, [])

    const protectedBook = buildStandardEpub({
      extraEntries: [['META-INF/encryption.xml', `<encryption><EncryptedData>
        <EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/>
        <CipherData><CipherReference URI="OPS/text/chapter-1.xhtml"/></CipherData>
      </EncryptedData></encryption>`]],
    })
    const drm = await api.inspectFile({ buffer: protectedBook.buffer, fileName: 'protected.epub' })
    assert.equal(drm.ok, false)
    assert.equal(drm.error.code, 'EPUB_DRM_UNSUPPORTED')

    const emptySpine = makeZip([
      ['mimetype', 'application/epub+zip'],
      ['META-INF/container.xml', containerXml('OPS/book.opf')],
      ['OPS/book.opf', opfXml({ metadata: '<dc:title>空</dc:title>', manifest: [{ id: 'c1', href: 'c1.xhtml' }], spine: [] })],
    ])
    const emptyBook = await api.inspectFile({ buffer: emptySpine, fileName: 'empty-book.epub' })
    assert.equal(emptyBook.ok, false)
    assert.equal(emptyBook.error.code, 'EPUB_EMPTY_BOOK')
    assert.equal(emptyBook.error.detail, 'empty_spine')

    const tooLarge = await api.inspectFile({ buffer: book.buffer, fileName: 'big.epub', limits: { maxFileBytes: 16 } })
    assert.equal(tooLarge.ok, false)
    assert.equal(tooLarge.error.code, 'IMPORT_FILE_TOO_LARGE')

    const badEncoding = await api.inspectFile({ buffer: Buffer.from('abc'), fileName: 'x.txt', encoding: 'no-such-encoding' })
    assert.equal(badEncoding.ok, false)
    assert.equal(badEncoding.format, 'txt')
    assert.equal(badEncoding.error.code, 'TEXT_ENCODING_UNSUPPORTED')

    const chapterOverflow = await api.inspectFile({ buffer: Buffer.from('第1章 A\n甲\n第2章 B\n乙', 'utf8'), fileName: 'x.txt', limits: { maxChapters: 1 } })
    assert.equal(chapterOverflow.ok, false)
    assert.equal(chapterOverflow.error.code, 'IMPORT_CHAPTER_COUNT_EXCEEDED')

    const missing = await api.inspectFile({ path: path.join(dir, 'missing.txt') })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'IMPORT_FILE_READ_FAILED')
    assert.equal(missing.fileName, 'missing.txt')

    const directory = await api.inspectFile({ path: dir })
    assert.equal(directory.ok, false)
    assert.equal(directory.error.code, 'IMPORT_FILE_READ_FAILED')
    assert.equal(directory.error.detail, 'not_a_file')

    // Programmer errors still reject
    await assert.rejects(api.inspectFile({}), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
    await assert.rejects(api.inspectFile({ buffer: 123 }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
    await assert.rejects(api.inspectFile({ buffer: book.buffer, limits: { previewLimit: 0 } }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
    await assert.rejects(api.inspectFile({ buffer: book.buffer, previewTextLength: 0 }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('inspectFile: format detection (extension first, ZIP magic fallback) and path input', async () => {
  const dir = workspace()
  try {
    const book = buildStandardEpub()
    const epubMedia = await api.inspectFile({ buffer: book.buffer, fileName: 'no-extension' })
    assert.equal(epubMedia.format, 'epub')
    assert.equal(epubMedia.ok, true)

    const textNoName = await api.inspectFile({ buffer: Buffer.from('第1章 开始\n正文。', 'utf8') })
    assert.equal(textNoName.format, 'txt')
    assert.equal(textNoName.ok, true)
    assert.equal(textNoName.fileName, '')

    // Extension decides: a .md filename with ZIP bytes is treated as text (matches upstream controller: only .epub is EPUB).
    const mdWithZip = await api.inspectFile({ buffer: book.buffer, fileName: 'weird.md' })
    assert.equal(mdWithZip.format, 'md')
    assert.equal(mdWithZip.ok, true)

    const file = writeTempFile(dir, '磁盘.epub', book.buffer)
    const fromPath = await api.inspectFile({ path: file })
    assert.equal(fromPath.ok, true)
    assert.equal(fromPath.fileName, '磁盘.epub')
    assert.equal(fromPath.chapterCount, 2)

    const textFile = writeTempFile(dir, '文本.txt', Buffer.from('Chapter 1 One\nbody\nChapter 2 Two\nbody2', 'utf8'))
    const textFromPath = await api.inspectFile({ path: textFile })
    assert.equal(textFromPath.ok, true)
    assert.equal(textFromPath.fileName, '文本.txt')
    assert.equal(textFromPath.chapterCount, 2)
    assert.deepEqual(textFromPath.preview.map(ch => ch.title), ['One', 'Two'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('public API surface, ImportError helpers, upstream re-exports', async () => {
  const expectedFunctions = [
    'inspectFile', 'extractEpub', 'parsePlainText', 'splitChapters', 'hasChapterHeadings', 'isChapterHeading',
    'extractChapterNumber', 'extractChapterTitle', 'chineseNumToArabic', 'duplicateChapterNumbers', 'normalizeNewlines',
    'decodeText', 'detectTextEncoding', 'importErrorCode', 'describeImportError', 'resolveParseLimits',
    'detectFormat', 'displayFileName', 'isZipMagic', 'extractEpubChapters', 'countDraftUnits',
  ]
  for (const name of expectedFunctions) assert.equal(typeof api[name], 'function', `${name} should be exported as function`)
  assert.equal(typeof api.EpubExtractionError, 'function')
  assert.equal(typeof api.ImportError, 'function')
  assert.equal(api.DEFAULT_PARSE_LIMITS.maxChapters, 5_000)
  assert.equal(api.DEFAULT_PARSE_LIMITS.maxFileBytes, 128 * 1024 * 1024)
  assert.equal(api.DEFAULT_PARSE_LIMITS.maxArchiveEntries, 10_000)
  assert.equal(api.DEFAULT_PARSE_LIMITS.maxArchiveEntryBytes, 32 * 1024 * 1024)
  assert.equal(api.DEFAULT_PARSE_LIMITS.maxArchiveExtractedBytes, 128 * 1024 * 1024)
  assert.equal(api.IMPORT_MAX_CHAPTER_BYTES, 16 * 1024 * 1024)
  assert.equal(api.EPUB_MAX_ARCHIVE_ENTRIES, 10_000)
  assert.equal(api.countDraftUnits('雨落长安，陆云飞归来。'), 9)
  assert.equal(api.countDraftUnits('Café 灯火未熄'), 5)
  assert.equal(api.DRAFT_UNIT_ALGORITHM_VERSION, 3)

  const error = new api.ImportError('EPUB_INVALID_ARCHIVE', { detail: 'missing_container' })
  assert.equal(error.name, 'ImportError')
  assert.equal(error.code, 'EPUB_INVALID_ARCHIVE')
  assert.equal(error.detail, 'missing_container')
  assert.ok(error.message.includes('EPUB_INVALID_ARCHIVE'))
  assert.ok(error.message.includes('missing_container'))
  assert.equal(api.importErrorCode(error), 'EPUB_INVALID_ARCHIVE')
  assert.equal(api.importErrorCode(new Error('x')), undefined)
  assert.deepEqual(api.describeImportError(error), {
    code: 'EPUB_INVALID_ARCHIVE',
    message: error.message,
    detail: 'missing_container',
  })
  assert.equal(api.describeImportError(new Error('x')), undefined)

  // The re-exported upstream extractor is the real implementation: rejects bad archive with the upstream error class.
  await assert.rejects(
    api.extractEpubChapters(Buffer.from('not a zip')),
    rejection => rejection instanceof api.EpubExtractionError && rejection.code === 'EPUB_INVALID_ARCHIVE',
  )
  // Upstream oracle bundle exposes the same API shape.
  assert.equal(typeof upstream.extractEpubChapters, 'function')
  assert.equal(typeof upstream.EpubExtractionError, 'function')
})

test('bundle artifact: build meta, leftovers, upstream inputs, comparison oracle, size', async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(packageRoot, 'artifacts', 'build-meta.json'), 'utf8'))
  const distPath = path.join(packageRoot, 'dist', 'pagekin-import.mjs')
  const text = fs.readFileSync(distPath, 'utf8')
  assert.equal(meta.bytes, fs.statSync(distPath).size)
  assert.equal(meta.outfile, 'dist/pagekin-import.mjs')
  assert.ok(meta.bytes > 50_000 && meta.bytes < 500_000, `unexpected bundle size ${meta.bytes}`)
  assert.equal(meta.inputCount, meta.allInputs.length)
  assert.equal(meta.upstreamElectronModuleCount, 1)
  assert.deepEqual(meta.upstreamElectronModules.map(p => p.replace(/\\/g, '/').split('/').pop()), ['epub-extraction-service.ts'])
  assert.equal(meta.upstreamSrcModuleCount, 1)
  assert.deepEqual(meta.upstreamSrcModules.map(p => p.replace(/\\/g, '/').split('/').pop()), ['draft-units.ts'])
  assert.ok(meta.ownModules.length >= 10)
  assert.ok(meta.thirdPartyModules.some(p => p.includes('node_modules/yauzl/')))
  assert.ok(meta.thirdPartyModules.some(p => p.includes('node_modules/fd-slicer/')))
  assert.ok(meta.thirdPartyModules.some(p => p.includes('node_modules/buffer-crc32/')))
  assert.ok(meta.thirdPartyModules.some(p => p.includes('node_modules/pend/')))
  assert.deepEqual(meta.leftoverSpecifiers, {
    staticElectronImports: 0,
    requireElectronCalls: 0,
    dynamicImportElectron: 0,
    staticYauzlImports: 0,
    requireYauzlCalls: 0,
    staticBetterSqlite3Imports: 0,
    staticLancedbImports: 0,
    staticApacheArrowImports: 0,
    staticNodeImports: meta.leftoverSpecifiers.staticNodeImports,
  })
  assert.ok(meta.leftoverSpecifiers.staticNodeImports > 0)

  // The banner provides require() for bundled CJS dependencies (yauzl chain) in ESM output.
  assert.ok(text.includes('createRequire'))
  assert.ok(!/from\s+["']electron["']/.test(text))
  assert.ok(!/from\s+["']yauzl["']/.test(text))
  assert.ok(!/from\s+["']better-sqlite3["']/.test(text))
  assert.ok(!text.includes('@lancedb/lancedb'))
  assert.ok(!text.includes('apache-arrow'))

  // Comparison oracle artifact used by parity tests
  const comparison = meta.comparison
  assert.equal(comparison.outfile, 'artifacts/upstream-epub-extraction.mjs')
  assert.equal(comparison.bytes, fs.statSync(path.join(packageRoot, 'artifacts', 'upstream-epub-extraction.mjs')).size)
  assert.ok(comparison.inputs.some(p => p.includes('epub-extraction-service.ts')))
})
