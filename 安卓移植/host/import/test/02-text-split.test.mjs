import test from 'node:test'
import assert from 'node:assert/strict'

import { loadApi, utf16le, utf16be } from './helpers.mjs'
import {
  referenceSplitSingleFileContent,
  referenceHasChapterHeadings,
  referenceIsChapterHeading,
  referenceExtractTitle,
} from './upstream-reference-split.mjs'

const api = await loadApi()

const GB18030_SAMPLE_HEX = 'b5da31d5c220b3a4b0b20d0ad3eac2e4d4dab3a4b0b2b3c7a1a30d0acbfdcbb5a3baa1b0c4e3bac3a3accac0bde7a1a3a1b10d0ab5da32d5c220d6d8b7ea0d0ab5c6bbf0ceb4cfa8a3acb9cac8cbb9e9c0b4a1a30d0a'

test('splitChapters / parsePlainText: 第X章, 第X节, Chapter N, 序章/楔子/番外, Markdown headings, duplicate numbers', () => {
  const sample = [
    '序章 雪夜',
    '大雪落了三天。',
    '',
    '第一章 初遇',
    '雨落在长安。',
    '',
    '第二段。',
    '第2章 重逢',
    'Café 重逢。',
    '第二章 铜镜',
    '重复章节号的正文。',
    '第3节 小节标题',
    '节正文。',
    '第三章：终局',
    '终局正文！',
    'Chapter 4 The Return',
    'English body.',
    'CHAPTER 5 - Last',
    'Another body.',
    '## 第6章 Markdown 标题',
    'MD body one.',
    '### Chapter 7 MD English',
    'MD body two.',
    '# 番外一 如果',
    '番外正文。',
    '番外',
    '没有编号的番外。',
  ].join('\n')

  const result = api.parsePlainText({ text: sample, fileName: '测试书.txt' })
  assert.equal(result.format, 'txt')
  assert.equal(result.fileName, '测试书.txt')
  assert.equal(result.hasChapterHeadings, true)
  assert.equal(result.empty, false)
  assert.equal(result.titleOnly, false)
  assert.equal(result.chapterCount, 12)
  assert.deepEqual(result.chapters.map(ch => [ch.index, ch.number, ch.title, ch.text]), [
    [1, 1, '雪夜', '大雪落了三天。'],
    [2, 1, '初遇', '雨落在长安。\n\n第二段。'],
    [3, 2, '重逢', 'Café 重逢。'],
    [4, 2, '铜镜', '重复章节号的正文。'],
    [5, 3, '小节标题', '节正文。'],
    [6, 3, '终局', '终局正文！'],
    [7, 4, 'The Return', 'English body.'],
    [8, 5, 'Last', 'Another body.'],
    [9, 6, 'Markdown 标题', 'MD body one.'],
    [10, 7, 'MD English', 'MD body two.'],
    [11, 11, '如果', '番外正文。'],
    [12, 12, '番外', '没有编号的番外。'],
  ])
  assert.deepEqual(result.duplicateNumbers, [1, 2, 3])
  assert.deepEqual(result.warnings, ['duplicate_chapter_numbers'])
  for (const chapter of result.chapters) {
    assert.equal(chapter.wordCount, api.countDraftUnits(chapter.text))
  }
  assert.equal(result.totalWords, result.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0))
  assert.equal(result.contentBytes, result.chapters.reduce((sum, chapter) => sum + Buffer.byteLength(chapter.text, 'utf8'), 0))

  // splitChapters is the same pure function used by parsePlainText
  assert.deepEqual(api.splitChapters(sample), result.chapters)
})

test('heading recognition: isChapterHeading / extractChapterNumber / extractChapterTitle / chineseNumToArabic', () => {
  const headings = [
    '第一章 雨夜', '  第12章：归来  ', '第123节 小节', '第一回 回目', '第1章雪夜', '第1章',
    'Chapter 3', 'chapter 99 - End', '序章', '序章 雪夜', '楔子：起', '尾声', '番外', '番外二 后日谈',
    'Prologue', 'Epilogue: End', '## 第3章 标题', '### Chapter 4 Four', '# 楔子', '####### 第3章 不算',
  ]
  for (const line of headings.slice(0, -1)) {
    assert.equal(api.isChapterHeading(line), true, `should be heading: ${line}`)
  }
  const nonHeadings = [
    '', '   ', '普通正文一行。', '第一章的内容很简单，他翻了过去。', '## 随便一个 Markdown 标题',
    'Chapter Three', '第1章 结束。', '番外一。',
  ]
  for (const line of nonHeadings) {
    assert.equal(api.isChapterHeading(line, { headingMaxLength: 60 }), false, `should NOT be heading: ${line}`)
  }
  // `第3章` alone is a valid heading; length guard rejects overlong candidates.
  assert.equal(api.isChapterHeading('第3章'), true)
  assert.equal(api.isChapterHeading(`第1章 ${'很长的标题'.repeat(20)}`), false)
  // Title punctuation like ？ is allowed, but a sentence-ending 。 marks it as prose.
  assert.equal(api.isChapterHeading('第1章 谁在那儿？'), true)
  assert.equal(api.isChapterHeading('第1章 结束。'), false)

  assert.equal(api.extractChapterNumber('第四章 铜镜'), 4)
  assert.equal(api.extractChapterNumber('第一百零五章 归途'), 105)
  assert.equal(api.extractChapterNumber('第一千零一十章'), 1010)
  assert.equal(api.extractChapterNumber('第一万零三章'), 10003)
  assert.equal(api.extractChapterNumber('Chapter 27 - Something'), 27)
  assert.equal(api.extractChapterNumber('第7节 小节'), 7)
  assert.equal(api.extractChapterNumber('小说_第12章_标题'), 12)
  assert.equal(api.extractChapterNumber('序章'), 0)
  assert.equal(api.chineseNumToArabic('十'), 10)
  assert.equal(api.chineseNumToArabic('二十三'), 23)
  assert.equal(api.chineseNumToArabic('一百零五'), 105)
  assert.equal(api.chineseNumToArabic('两千三百'), 2300)
  assert.equal(api.chineseNumToArabic('十二万三千'), 123000)
  assert.equal(api.chineseNumToArabic('42'), 42)

  assert.equal(api.extractChapterTitle('第一章 雨夜'), '雨夜')
  assert.equal(api.extractChapterTitle('第1章'), '第1章')
  assert.equal(api.extractChapterTitle('## 第1章 雪夜'), '雪夜')
  assert.equal(api.extractChapterTitle('Chapter 3 - The End'), 'The End')
  assert.equal(api.extractChapterTitle('序章'), '序章')
  assert.equal(api.hasChapterHeadings('纯正文\n没有任何标题'), false)
  assert.equal(api.hasChapterHeadings('书名\n\n第一章 开始\n正文'), true)
})

test('parity with verbatim upstream splitSingleFileContent on core heading styles', () => {
  const samples = [
    // Chinese + English + Markdown headings, blank lines, duplicates, punctuation
    '第一章 初遇\n雨落在长安城。\n\n她说：“你好。”\nChapter 2 The Return\nEnglish body.\n第二章 重逢\nCafé 灯火未熄。\n## 第3章 尾声\n最后一段。\n',
    // Multi-line preface before the first heading (upstream quirk: first line becomes title, rest body)
    '书名\n作者：某某\n\n第1章 开始\n正文内容。\n第2章 继续\n更多正文。\n',
    // Title-only headings dropped, autoNumber still advances
    '第1章 只有标题\n第2章 仍然只有标题',
    '第1章 只有标题\n第2章 开始\n正文。\n',
    // Chinese numerals, numeric digits, leading zeros, duplicate numbers
    '第十章 十\n正文十。\n第二十三章 二十三\n正文二十三。\n第一百零五章 一百零五\n正文一百零五。\n第001章 零一\n正文。\n',
    '第1章 A\n甲\n第1章 B\n乙\n第1章 C\n丙\n',
    'Chapter 01 One\nbody one\nChapter 12 Twelve\nbody twelve\n',
    '### 第3章 尾声\n正文三。\n',
  ]
  for (const sample of samples) {
    assert.equal(api.hasChapterHeadings(sample), referenceHasChapterHeadings(sample))
    const expected = referenceSplitSingleFileContent(sample, 5000).map(ch => ({
      number: ch.number,
      title: ch.title,
      text: ch.content,
      wordCount: ch.wordCount,
    }))
    const actual = api.splitChapters(sample).map(ch => ({
      number: ch.number,
      title: ch.title,
      text: ch.text,
      wordCount: ch.wordCount,
    }))
    assert.deepEqual(actual, expected, `parity mismatch for sample:\n${sample}`)
  }

  assert.equal(referenceIsChapterHeading('第一章 雨夜'), true)
  assert.equal(referenceExtractTitle('第一章 雨夜'), '雨夜')
  // Deliberate divergence: bare Markdown heading without trailing title strips `###` markers
  assert.equal(referenceExtractTitle('### 第3章'), '### 第3章')
  assert.equal(api.extractChapterTitle('### 第3章'), '第3章')
})

test('CRLF / CR / LF equivalence and paragraph preservation', () => {
  const lf = '第1章 开始\n第一段。\n\n第二段。\n  缩进行  \n\n\n第三段。\n第2章 继续\n正文二。\n'
  const crlf = lf.replace(/\n/g, '\r\n')
  const cr = lf.replace(/\n/g, '\r')
  const a = api.parsePlainText({ text: lf, fileName: 'a.txt' })
  const b = api.parsePlainText({ text: crlf, fileName: 'a.txt' })
  const c = api.parsePlainText({ text: cr, fileName: 'a.txt' })
  assert.deepEqual(b.chapters, a.chapters)
  assert.deepEqual(c.chapters, a.chapters)
  assert.equal(a.chapters[0].text, '第一段。\n\n第二段。\n  缩进行  \n\n\n第三段。')
  assert.equal(a.chapters[1].text, '正文二。')
})

test('whole book without headings: file stem title, chapter number from file name, md/txt format', () => {
  const text = '这是整本书的第一段。\n\n第二段，也没有章节标题。\r\n第三段。\r\n'
  const a = api.parsePlainText({ text, fileName: '第12章 归途.txt' })
  assert.equal(a.format, 'txt')
  assert.equal(a.hasChapterHeadings, false)
  assert.equal(a.chapterCount, 1)
  assert.deepEqual(a.chapters.map(ch => [ch.index, ch.number, ch.title]), [[1, 12, '第12章 归途']])
  assert.equal(a.chapters[0].text, '这是整本书的第一段。\n\n第二段，也没有章节标题。\n第三段。')
  assert.equal(a.chapters[0].wordCount, api.countDraftUnits(a.chapters[0].text))

  const noName = api.parsePlainText({ text: '无标题正文。' })
  assert.equal(noName.chapterCount, 1)
  assert.equal(noName.chapters[0].title, '正文')
  assert.equal(noName.chapters[0].number, 1)

  const viaPathName = api.parsePlainText({ text: '正文。', fileName: 'D:\\书稿\\小说_第3章_草稿.txt' })
  assert.equal(viaPathName.fileName, '小说_第3章_草稿.txt')
  assert.equal(viaPathName.chapters[0].title, '小说_第3章_草稿')
  assert.equal(viaPathName.chapters[0].number, 3)

  const md = api.parsePlainText({ text: '# 书名\n\n只是一段 Markdown 散文，没有任何章节标记。\n', fileName: '笔记.md' })
  assert.equal(md.format, 'md')
  assert.equal(md.chapterCount, 1)
  assert.equal(md.chapters[0].title, '笔记')
  assert.equal(md.chapters[0].text, '# 书名\n\n只是一段 Markdown 散文，没有任何章节标记。')
})

test('empty text and title-only text are reported as soft states (empty / titleOnly)', () => {
  const empty = api.parsePlainText({ text: '', fileName: 'empty.txt' })
  assert.equal(empty.empty, true)
  assert.equal(empty.titleOnly, false)
  assert.equal(empty.chapterCount, 0)
  assert.deepEqual(empty.chapters, [])
  assert.equal(empty.totalWords, 0)
  assert.deepEqual(empty.duplicateNumbers, [])
  assert.deepEqual(empty.warnings, [])
  assert.equal(empty.encoding.source, 'string')

  const whitespace = api.parsePlainText({ text: '\uFEFF \r\n\t \n', fileName: 'blank.txt' })
  assert.equal(whitespace.empty, true)
  assert.equal(whitespace.titleOnly, false)
  assert.equal(whitespace.chapterCount, 0)

  const emptyBuffer = api.parsePlainText({ buffer: Buffer.alloc(0), fileName: 'empty.txt' })
  assert.equal(emptyBuffer.empty, true)
  assert.equal(emptyBuffer.encoding.encoding, 'utf-8')
  assert.equal(emptyBuffer.encoding.source, 'utf8-valid')

  const titleOnly = api.parsePlainText({ text: '第1章 只有标题\n第2章 仍然只有标题', fileName: 'title-only.txt' })
  assert.equal(titleOnly.empty, false)
  assert.equal(titleOnly.hasChapterHeadings, true)
  assert.equal(titleOnly.titleOnly, true)
  assert.equal(titleOnly.chapterCount, 0)
  assert.deepEqual(titleOnly.chapters, [])

  const blankBodies = api.parsePlainText({ text: '第1章 标题\n\n\n第2章 另一个标题\n   \n', fileName: 'blank-bodies.txt' })
  assert.equal(blankBodies.titleOnly, true)
  assert.equal(blankBodies.chapterCount, 0)
})

test('encoding: UTF-8 BOM, UTF-16LE/BE BOM, UTF-16 without BOM, GB18030 auto-detect, BOM/forced options', () => {
  const text = '第1章 长安\n雨落在长安城。\n她说：“你好，世界。”\n第2章 重逢\n灯火未熄，故人归来。\n'
  const expected = api.parsePlainText({ text, fileName: '书.txt' })
  assert.equal(expected.chapterCount, 2)
  assert.deepEqual(expected.chapters.map(ch => [ch.number, ch.title, ch.text]), [
    [1, '长安', '雨落在长安城。\n她说：“你好，世界。”'],
    [2, '重逢', '灯火未熄，故人归来。'],
  ])

  // UTF-8 with BOM
  const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
  const bomResult = api.parsePlainText({ buffer: utf8Bom, fileName: '书.txt' })
  assert.deepEqual(bomResult.encoding, { encoding: 'utf-8', bom: 'utf-8', source: 'bom', lossy: false, replacementCharacters: 0 })
  assert.deepEqual(bomResult.chapters, expected.chapters)
  assert.equal(bomResult.size, utf8Bom.length)

  // UTF-16LE with BOM
  const leResult = api.parsePlainText({ buffer: utf16le(text), fileName: '书.txt' })
  assert.deepEqual(leResult.encoding, { encoding: 'utf-16le', bom: 'utf-16le', source: 'bom', lossy: false, replacementCharacters: 0 })
  assert.deepEqual(leResult.chapters, expected.chapters)

  // UTF-16BE with BOM
  const beResult = api.parsePlainText({ buffer: utf16be(text), fileName: '书.txt' })
  assert.deepEqual(beResult.encoding, { encoding: 'utf-16be', bom: 'utf-16be', source: 'bom', lossy: false, replacementCharacters: 0 })
  assert.deepEqual(beResult.chapters, expected.chapters)

  // UTF-16LE without BOM (ASCII-leading content lets the NUL-pattern sniffer pick the endianness)
  const noBomLe = utf16le('Chapter 1 One\r\nbody text\r\nChapter 2 Two\r\nmore body\r\n', false)
  const noBomResult = api.parsePlainText({ buffer: noBomLe, fileName: 'ascii.txt' })
  assert.deepEqual(noBomResult.encoding, { encoding: 'utf-16le', bom: null, source: 'utf16-heuristic', lossy: false, replacementCharacters: 0 })
  assert.deepEqual(noBomResult.chapters.map(ch => [ch.number, ch.title, ch.text]), [
    [1, 'One', 'body text'],
    [2, 'Two', 'more body'],
  ])

  // GB18030 (no BOM), CRLF line endings
  const gbBuffer = Buffer.from(GB18030_SAMPLE_HEX, 'hex')
  const gbResult = api.parsePlainText({ buffer: gbBuffer, fileName: 'gbk.txt' })
  assert.deepEqual(gbResult.encoding, { encoding: 'gb18030', bom: null, source: 'gb18030-heuristic', lossy: false, replacementCharacters: 0 })
  assert.deepEqual(gbResult.chapters, expected.chapters)
  assert.deepEqual(gbResult.warnings, ['decoded_as_gb18030'])

  // Forced encoding wins over detection (GB18030 bytes forced as big5 would garble, so verify forced utf-8 on BOM-less)
  const forced = api.parsePlainText({ buffer: Buffer.from('第1章 标题\n正文。', 'utf8'), fileName: 'a.txt', encoding: 'utf-8' })
  assert.equal(forced.encoding.source, 'forced')
  assert.equal(forced.encoding.encoding, 'utf-8')
  const gbkAlias = api.parsePlainText({ buffer: gbBuffer, fileName: 'gbk.txt', encoding: 'gbk' })
  assert.equal(gbkAlias.encoding.encoding, 'gb18030')
  assert.equal(gbkAlias.encoding.source, 'forced')
  assert.deepEqual(gbkAlias.chapters, expected.chapters)
})

test('encoding: bad-byte tolerance — lossy UTF-8 and lossy GB18030 never throw; UTF-32 and unknown forced encodings reject clearly', () => {
  // UTF-8 text with two invalid bytes in the middle: keep the valid UTF-8, replace bad bytes
  const bad = Buffer.concat([
    Buffer.from('第1章 开始\n正文第一段，', 'utf8'),
    Buffer.from([0xff, 0x80]),
    Buffer.from('，结束。', 'utf8'),
  ])
  const lossy = api.parsePlainText({ buffer: bad, fileName: 'bad.txt' })
  assert.equal(lossy.encoding.encoding, 'utf-8')
  assert.equal(lossy.encoding.source, 'utf8-lossy')
  assert.equal(lossy.encoding.lossy, true)
  assert.equal(lossy.encoding.replacementCharacters, 2)
  assert.equal(lossy.chapterCount, 1)
  assert.equal(lossy.chapters[0].title, '开始')
  assert.ok(lossy.chapters[0].text.includes('\uFFFD\uFFFD'))
  assert.ok(lossy.chapters[0].text.startsWith('正文第一段，'))
  assert.ok(lossy.chapters[0].text.endsWith('，结束。'))
  assert.ok(lossy.warnings.includes('lossy_decoding'))

  // GB18030 text with one trailing invalid byte 0xFF → still recognised as GB18030, lossy
  const gbBuffer = Buffer.from(GB18030_SAMPLE_HEX, 'hex')
  const gbLossyBuffer = Buffer.concat([gbBuffer, Buffer.from([0xff])])
  const gbLossy = api.parsePlainText({ buffer: gbLossyBuffer, fileName: 'gbk-bad.txt' })
  assert.equal(gbLossy.encoding.encoding, 'gb18030')
  assert.equal(gbLossy.encoding.lossy, true)
  assert.equal(gbLossy.encoding.replacementCharacters, 1)
  assert.equal(gbLossy.chapterCount, 2)
  assert.equal(gbLossy.chapters[0].title, '长安')
  assert.ok(gbLossy.warnings.includes('lossy_decoding'))

  // Pure binary garbage does not crash: falls back to lossy UTF-8
  const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x80, 0x81, 0x82])
  const garbage = api.parsePlainText({ buffer: binary, fileName: 'garbage.txt' })
  assert.equal(garbage.chapterCount, 1)
  assert.ok(garbage.encoding.encoding)

  // UTF-32 BOM is explicitly unsupported
  assert.throws(
    () => api.parsePlainText({ buffer: Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x41, 0x00, 0x00, 0x00]), fileName: 'u32.txt' }),
    error => error instanceof api.ImportError && error.code === 'TEXT_ENCODING_UNSUPPORTED',
  )
  // Unknown forced encoding
  assert.throws(
    () => api.parsePlainText({ buffer: Buffer.from('abc'), fileName: 'x.txt', encoding: 'x-not-a-real-encoding' }),
    error => error instanceof api.ImportError && error.code === 'TEXT_ENCODING_UNSUPPORTED',
  )
  assert.throws(
    () => api.parsePlainText({ buffer: Buffer.from('abc'), fileName: 'x.txt', encoding: '' }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT',
  )
})

test('parsePlainText limits and invalid input', () => {
  const tooMany = Array.from({ length: 4 }, (_, i) => `第${i + 1}章 标题${i + 1}\n正文${i + 1}。`).join('\n')
  assert.throws(
    () => api.parsePlainText({ text: tooMany, fileName: 'a.txt', limits: { maxChapters: 2 } }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_CHAPTER_COUNT_EXCEEDED',
  )
  assert.equal(api.parsePlainText({ text: tooMany, fileName: 'a.txt', limits: { maxChapters: 4 } }).chapterCount, 4)

  const big = '第1章 大章\n' + '字'.repeat(100)
  assert.throws(
    () => api.parsePlainText({ text: big, fileName: 'a.txt', limits: { maxChapterBytes: 50 } }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_CHAPTER_TOO_LARGE',
  )
  assert.throws(
    () => api.parsePlainText({ buffer: Buffer.from('abc'), fileName: 'a.txt', limits: { maxFileBytes: 2 } }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_FILE_TOO_LARGE',
  )
  assert.throws(
    () => api.parsePlainText({ text: 'abcdef', fileName: 'a.txt', limits: { maxFileBytes: 3 } }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_FILE_TOO_LARGE',
  )
  assert.throws(() => api.parsePlainText({}), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.throws(() => api.parsePlainText({ text: 'a', buffer: Buffer.from('a') }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.throws(() => api.parsePlainText({ text: 42 }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.throws(() => api.parsePlainText({ buffer: 'not bytes' }), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.throws(() => api.parsePlainText(null), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.throws(() => api.splitChapters(123), error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT')
  assert.deepEqual(api.splitChapters('   \n\n '), [])
  assert.throws(
    () => api.parsePlainText({ text: 'abc', fileName: 'a.txt', limits: { maxChapters: 0 } }),
    error => error instanceof api.ImportError && error.code === 'IMPORT_INVALID_INPUT',
  )
})
