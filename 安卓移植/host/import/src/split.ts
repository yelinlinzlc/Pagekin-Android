// Chapter heading recognition and TXT/MD chapter splitting.
//
// Adapted from the pure logic embedded in upstream `electron/controllers/import-controller.ts`
// (RE_CN_CHAPTER / RE_EN_CHAPTER / RE_MD_HEADING, chineseNumToArabic, extractChapterNumber, isChapterHeading,
// extractTitle, splitSingleFileContent, hasChapterHeadings). Those helpers are module-private there and the
// controller module pulls in Electron/DB dependencies, so this file carries a faithful standalone port and
// extends it:
//   - Chinese numerals also accept 〇 / 两 / 万, and 第X回 / 第X节 headings are recognized;
//   - 序章 / 序言 / 楔子 / 引子 / 前言 / 后记 / 尾声 / 终章 / 番外 / Prologue / Epilogue headings are recognized;
//   - Markdown headings (`#`..`######`) wrapping any recognized heading are recognized (upstream: `#{1,3}` + 章/Chapter);
//   - heading candidates are rejected when the trimmed line is longer than `headingMaxLength` or contains `。`
//     (prevents paragraphs that merely start with 第一章… from splitting the book);
//   - CRLF / CR input is normalized to LF before splitting.
// Core 第X章 / Chapter N / whole-book / title-only / duplicate-number semantics stay identical to upstream.

import { countDraftUnits } from '../../../../src/shared/draft-units'
import { ImportError } from './errors'
import {
  IMPORT_HEADING_MAX_LENGTH,
  IMPORT_MAX_CHAPTER_BYTES,
  IMPORT_MAX_CHAPTERS,
} from './limits'
import type { HeadingOptions, ParsedChapter, SplitChaptersOptions } from './types'

const CN_NUMBER_CHARS = '零〇一二两三四五六七八九十百千万\\d'
const CN_NUMBER_CLASS = `[${CN_NUMBER_CHARS}]`

const RE_CN_CHAPTER = new RegExp(`^第(${CN_NUMBER_CLASS}+)章[\\s：:·—-]*(.*)$`, 'u')
const RE_CN_HUI = new RegExp(`^第(${CN_NUMBER_CLASS}+)回[\\s：:·—-]*(.*)$`, 'u')
const RE_CN_SECTION = new RegExp(`^第(${CN_NUMBER_CLASS}+)节[\\s：:·—-]*(.*)$`, 'u')
const RE_EN_CHAPTER = /^Chapter\s+(\d+)[\s：:·—-]*(.*)$/iu
const RE_SPECIAL = /^(序章|序言|楔子|引子|前言|后记|尾声|终章|番外(?:[零〇一二两三四五六七八九十百千万\d]+)?|Prologue|Epilogue)(?:[\s：:·—-]+(.*))?$/iu
const RE_MD_HEADING = /^(#{1,6})\s+(.+)$/u

export const DEFAULT_WHOLE_BOOK_TITLE = '正文'

export type ChapterHeadingKind = 'chapter' | 'hui' | 'section' | 'english' | 'special'

export interface HeadingMatch {
  kind: ChapterHeadingKind
  /** 0 when the heading carries no number (序章/楔子/番外...); caller falls back to the running ordinal. */
  number: number
  title: string
  /** True when the heading was written as a Markdown heading (`## 第1章 …`). */
  markdown: boolean
  /** Heading text without Markdown `#` markers. */
  text: string
}

/** Convert a Chinese numeral (or ASCII digits) to an integer. Supports 万; 两/〇 are aliases of 二/零. */
export function chineseNumToArabic(value: string): number {
  if (/^\d+$/u.test(value)) return Number.parseInt(value, 10)
  const digits: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
    五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  }
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
  let total = 0
  let section = 0
  let current = 0
  let seen = false
  for (const char of value) {
    if (char in digits) {
      current = digits[char]!
      seen = true
      continue
    }
    if (char === '万') {
      section += current
      total += (section || 1) * 10000
      section = 0
      current = 0
      seen = true
      continue
    }
    const unit = units[char]
    if (unit !== undefined) {
      if (current === 0 && unit === 10 && section === 0 && total === 0) current = 1
      section += current * unit
      current = 0
      seen = true
    }
  }
  return seen ? total + section + current : 0
}

/** Extract a chapter number from any line / file name (search, not anchored; upstream-compatible). */
export function extractChapterNumber(line: string): number {
  const cnMatch = line.match(new RegExp(`第(${CN_NUMBER_CLASS}+)[章回节]`, 'u'))
  if (cnMatch) return chineseNumToArabic(cnMatch[1]!)
  const enMatch = line.match(/Chapter\s+(\d+)/iu)
  if (enMatch) return Number.parseInt(enMatch[1]!, 10)
  return 0
}

function resolveHeadingMaxLength(options?: HeadingOptions): number {
  const value = options?.headingMaxLength ?? IMPORT_HEADING_MAX_LENGTH
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'invalid_limit:headingMaxLength' })
  }
  return value
}

function matchPlainHeading(trimmed: string, maxLength: number): Omit<HeadingMatch, 'markdown'> | null {
  if (trimmed.length === 0 || trimmed.length > maxLength || trimmed.includes('。')) return null

  const rules: Array<{ kind: ChapterHeadingKind; regex: RegExp; numeric: boolean }> = [
    { kind: 'chapter', regex: RE_CN_CHAPTER, numeric: true },
    { kind: 'hui', regex: RE_CN_HUI, numeric: true },
    { kind: 'section', regex: RE_CN_SECTION, numeric: true },
    { kind: 'english', regex: RE_EN_CHAPTER, numeric: true },
    { kind: 'special', regex: RE_SPECIAL, numeric: false },
  ]
  for (const rule of rules) {
    const match = rule.regex.exec(trimmed)
    if (!match) continue
    const number = rule.numeric ? chineseNumToArabic(match[1]!) : 0
    const trailing = (match[2] ?? '').trim()
    return {
      kind: rule.kind,
      number,
      title: trailing || trimmed,
      text: trimmed,
    }
  }
  return null
}

function matchHeading(line: string, maxLength: number): HeadingMatch | null {
  const trimmed = line.trim()
  if (trimmed.length === 0) return null
  const md = RE_MD_HEADING.exec(trimmed)
  if (md) {
    const inner = md[2]!.trim()
    if (inner.length === 0 || inner.length > maxLength || inner.includes('。')) return null
    const innerMatch = matchPlainHeading(inner, maxLength)
    if (!innerMatch) return null
    // For `## 第1章 雪夜` -> `雪夜`; for a bare `## 第1章` -> `第1章` (Markdown markers stripped).
    return { ...innerMatch, markdown: true, text: inner }
  }
  const match = matchPlainHeading(trimmed, maxLength)
  return match ? { ...match, markdown: false } : null
}

export function isChapterHeading(line: string, options?: HeadingOptions): boolean {
  if (typeof line !== 'string') return false
  return matchHeading(line, resolveHeadingMaxLength(options)) !== null
}

export function hasChapterHeadings(text: string, options?: HeadingOptions): boolean {
  if (typeof text !== 'string') return false
  const maxLength = resolveHeadingMaxLength(options)
  return normalizeNewlines(text).split('\n').some(line => matchHeading(line, maxLength) !== null)
}

/** Upstream-compatible title extraction, extended with the additional heading kinds. */
export function extractChapterTitle(line: string, options?: HeadingOptions): string {
  const trimmed = line.trim()
  const match = matchHeading(trimmed, resolveHeadingMaxLength(options))
  return match ? match.title : trimmed
}

/** Normalize CRLF / CR to LF and strip leading BOM characters. */
export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF+/u, '').replace(/\r\n?/gu, '\n')
}

/** Extract the file stem (last path segment without its final extension). */
export function fileStem(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/u, '')
  return base.replace(/\.[^.]*$/u, '').trim()
}

function validatePositiveInt(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: `invalid_limit:${name}` })
  }
}

function buildChapter(
  index: number,
  number: number,
  title: string,
  text: string,
  maxChapterBytes: number,
): ParsedChapter {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > maxChapterBytes) {
    throw new ImportError('IMPORT_CHAPTER_TOO_LARGE', { detail: `bytes:${bytes},max:${maxChapterBytes}` })
  }
  return { index, number, title, text, wordCount: countDraftUnits(text) }
}

/**
 * Pure chapter splitter.
 *
 * - Text with recognized headings is split exactly like upstream `splitSingleFileContent` (heading line becomes
 *   title/number, body is trimmed, title-only chapters are dropped, unnumbered headings take the running ordinal).
 * - Text without headings yields one whole-book chapter titled from the file stem (upstream controller fallback).
 * - Headings with no body at all yield `[]` (title-only source; caller reports it via parsePlainText.titleOnly).
 */
export function splitChapters(text: string, options: SplitChaptersOptions = {}): ParsedChapter[] {
  if (typeof text !== 'string') throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'text_expected' })
  const maxChapters = options.maxChapters ?? IMPORT_MAX_CHAPTERS
  const maxChapterBytes = options.maxChapterBytes ?? IMPORT_MAX_CHAPTER_BYTES
  const maxHeadingLength = options.headingMaxLength ?? IMPORT_HEADING_MAX_LENGTH
  validatePositiveInt(maxChapters, 'maxChapters')
  validatePositiveInt(maxChapterBytes, 'maxChapterBytes')
  validatePositiveInt(maxHeadingLength, 'headingMaxLength')

  const normalized = normalizeNewlines(text)
  const trimmed = normalized.trim()
  if (trimmed.length === 0) return []

  const lines = normalized.split('\n')
  const headingLines = lines.filter(line => matchHeading(line, maxHeadingLength) !== null)
  const fileName = typeof options.fileName === 'string' ? options.fileName : ''

  if (headingLines.length === 0) {
    const stem = fileStem(fileName)
    const number = (stem ? extractChapterNumber(stem) : 0) || 1
    return [buildChapter(1, number, stem || DEFAULT_WHOLE_BOOK_TITLE, trimmed, maxChapterBytes)]
  }

  const chapters: ParsedChapter[] = []
  let current: { headerLine: string; lines: string[] } | null = null
  let autoNumber = 0

  const flush = (chapter: { headerLine: string; lines: string[] }) => {
    // Upstream increments autoNumber before the empty-body check, so ordinals include title-only headings.
    autoNumber++
    const headingMatch = matchHeading(chapter.headerLine, maxHeadingLength)
    const parsedNumber = headingMatch ? headingMatch.number : extractChapterNumber(chapter.headerLine)
    const number = parsedNumber || autoNumber
    const body = chapter.lines.join('\n').trim()
    if (body.length === 0) return
    if (chapters.length >= maxChapters) {
      throw new ImportError('IMPORT_CHAPTER_COUNT_EXCEEDED', { detail: `max:${maxChapters}` })
    }
    const title = headingMatch ? headingMatch.title : chapter.headerLine.trim()
    chapters.push(buildChapter(chapters.length + 1, number, title, body, maxChapterBytes))
  }

  for (const line of lines) {
    if (matchHeading(line, maxHeadingLength) !== null) {
      if (current) flush(current)
      current = { headerLine: line, lines: [] }
    } else if (current) {
      current.lines.push(line)
    } else {
      // Leading non-heading line becomes a provisional header (upstream quirk: a multi-line preface becomes a
      // chapter titled by its first line; a single title line with no body is dropped as title-only).
      current = { headerLine: line, lines: [] }
    }
  }
  if (current) flush(current)
  return chapters
}

/** Duplicate chapter numbers in a chapter list, sorted ascending. */
export function duplicateChapterNumbers(chapters: ReadonlyArray<{ number: number }>): number[] {
  const counts = new Map<number, number>()
  for (const chapter of chapters) {
    counts.set(chapter.number, (counts.get(chapter.number) ?? 0) + 1)
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([number]) => number).sort((a, b) => a - b)
}
