// Verbatim copy of the pure chapter-splitting logic in upstream
// electron/controllers/import-controller.ts (lines ~51-57, 132-233) used as a parity oracle in tests.
// These functions are module-private upstream; this copy must stay byte-for-byte faithful to upstream logic.
// wordCount is computed with the bundled upstream countDraftUnits.

import { countDraftUnits } from '../dist/pagekin-import.mjs'

const RE_CN_CHAPTER = /^第[一二三四五六七八九十百千零\d]+章[\s：:·—-]*(.*)/
const RE_EN_CHAPTER = /^Chapter\s+(\d+)[\s：:·—-]*(.*)/i
const RE_MD_HEADING = /^#{1,3}\s+(?:第[一二三四五六七八九十百千零\d]+章|Chapter\s+\d+)[\s：:·—-]*(.*)/i
const CHAPTER_PATTERNS = [RE_CN_CHAPTER, RE_EN_CHAPTER, RE_MD_HEADING]

function chineseNumToArabic(str) {
  const map = {
    '零': 0, '一': 1, '二': 2, '三': 3, '四': 4,
    '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    '十': 10, '百': 100, '千': 1000,
  }
  const n = parseInt(str)
  if (!isNaN(n)) return n
  let result = 0
  let current = 0
  for (const ch of str) {
    const val = map[ch]
    if (val === undefined) continue
    if (val >= 10) {
      if (current === 0) current = 1
      current *= val
      result += current
      current = 0
    } else {
      current = val
    }
  }
  return result + current
}

export function referenceExtractChapterNumber(line) {
  const cnMatch = line.match(/第([一二三四五六七八九十百千零\d]+)章/)
  if (cnMatch) return chineseNumToArabic(cnMatch[1])
  const enMatch = line.match(/Chapter\s+(\d+)/i)
  if (enMatch) return parseInt(enMatch[1])
  return 0
}

export function referenceIsChapterHeading(line) {
  const trimmed = line.trim()
  return CHAPTER_PATTERNS.some(re => re.test(trimmed))
}

export function referenceExtractTitle(line) {
  const trimmed = line.trim()
  for (const re of CHAPTER_PATTERNS) {
    const match = trimmed.match(re)
    if (match) {
      const title = match[match.length - 1]?.trim()
      if (title) return title
      return trimmed
    }
  }
  return trimmed
}

export function referenceHasChapterHeadings(content) {
  const lines = content.split('\n')
  return lines.some(line => referenceIsChapterHeading(line))
}

/** Upstream `splitSingleFileContent` verbatim (including autoNumber/title-only/preamble semantics). */
export function referenceSplitSingleFileContent(content, maxChapters) {
  const lines = content.split('\n')
  const chapters = []
  let currentChapter = null
  let autoNumber = 0

  const appendChapter = (chapter) => {
    if (chapters.length >= maxChapters) {
      throw new Error('IMPORT_CHAPTER_COUNT_EXCEEDED')
    }
    chapters.push(chapter)
  }

  for (const line of lines) {
    if (referenceIsChapterHeading(line)) {
      if (currentChapter) {
        autoNumber++
        const num = referenceExtractChapterNumber(currentChapter.headerLine) || autoNumber
        const text = currentChapter.lines.join('\n').trim()
        if (text.length > 0) {
          appendChapter({
            number: num,
            title: referenceExtractTitle(currentChapter.headerLine),
            content: text,
            wordCount: countDraftUnits(text),
          })
        }
      }
      currentChapter = { headerLine: line, lines: [] }
    } else if (currentChapter) {
      currentChapter.lines.push(line)
    } else {
      if (!currentChapter) {
        currentChapter = { headerLine: line, lines: [] }
      }
    }
  }

  if (currentChapter) {
    autoNumber++
    const num = referenceExtractChapterNumber(currentChapter.headerLine) || autoNumber
    const text = currentChapter.lines.join('\n').trim()
    if (text.length > 0) {
      appendChapter({
        number: num,
        title: referenceExtractTitle(currentChapter.headerLine),
        content: text,
        wordCount: countDraftUnits(text),
      })
    }
  }
  return chapters
}
