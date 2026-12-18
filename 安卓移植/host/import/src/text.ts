// Plain text / Markdown import parsing: encoding detection -> newline normalization -> chapter split ->
// word counts & diagnostics. Pure parsing layer, no DB / LLM.

import { decodeText } from './encoding'
import { ImportError } from './errors'
import { resolveParseLimits } from './limits'
import { isByteInput, displayFileName, toBuffer } from './input'
import {
  duplicateChapterNumbers,
  hasChapterHeadings,
  normalizeNewlines,
  splitChapters,
} from './split'
import type {
  ByteInput,
  ParsedChapter,
  PlainTextParseResult,
  SplitChaptersOptions,
  TextEncodingInfo,
} from './types'

function stringEncodingInfo(): TextEncodingInfo {
  return { encoding: 'utf-8', bom: null, source: 'string', lossy: false, replacementCharacters: 0 }
}

function buildWarnings(encoding: TextEncodingInfo, duplicates: number[]): string[] {
  const warnings: string[] = []
  if (encoding.lossy) warnings.push('lossy_decoding')
  if (encoding.encoding === 'gb18030') warnings.push('decoded_as_gb18030')
  if (duplicates.length > 0) warnings.push('duplicate_chapter_numbers')
  return warnings
}

function summarize(
  format: 'txt' | 'md',
  fileName: string,
  size: number,
  encoding: TextEncodingInfo,
  chapters: ParsedChapter[],
  hasHeadings: boolean,
  empty: boolean,
  titleOnly: boolean,
): PlainTextParseResult {
  const duplicateNumbers = duplicateChapterNumbers(chapters)
  let totalWords = 0
  let contentBytes = 0
  for (const chapter of chapters) {
    totalWords += chapter.wordCount
    contentBytes += Buffer.byteLength(chapter.text, 'utf8')
  }
  return {
    format,
    fileName,
    size,
    encoding,
    chapters,
    chapterCount: chapters.length,
    totalWords,
    contentBytes,
    hasChapterHeadings: hasHeadings,
    empty,
    titleOnly,
    duplicateNumbers,
    warnings: buildWarnings(encoding, duplicateNumbers),
  }
}

/**
 * Parse a plain TXT / Markdown source. Synchronous and deterministic; throws ImportError with a clear code for
 * invalid input, oversized sources/chapters, chapter-count overflow and unsupported encodings.
 * Empty text and title-only text are reported via `empty` / `titleOnly` with `chapters: []` (soft states that
 * upstream import-controller reports as dedicated localized messages).
 */
export function parsePlainText(options: import('./types').ParsePlainTextOptions): PlainTextParseResult {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'options_must_be_object' })
  }
  const hasText = options.text !== undefined
  const hasBuffer = options.buffer !== undefined
  if (hasText && hasBuffer) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'provide_text_or_buffer_not_both' })
  }
  if (!hasText && !hasBuffer) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'text_or_buffer_required' })
  }
  if (hasText && typeof options.text !== 'string') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'text_must_be_string' })
  }
  if (hasBuffer && !isByteInput(options.buffer as ByteInput)) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'buffer_must_be_buffer_or_uint8array' })
  }
  if (options.fileName !== undefined && typeof options.fileName !== 'string') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'fileName_must_be_string' })
  }
  if (options.encoding !== undefined && typeof options.encoding !== 'string') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'encoding_must_be_string' })
  }

  const limits = resolveParseLimits(options.limits)
  const fileName = displayFileName(options.fileName)
  const format: 'txt' | 'md' = /\.(?:md|markdown)$/iu.test(fileName) ? 'md' : 'txt'

  let rawText: string
  let size: number
  let encoding: TextEncodingInfo
  if (hasBuffer) {
    const buffer = toBuffer(options.buffer as ByteInput)
    if (buffer.length > limits.maxFileBytes) {
      throw new ImportError('IMPORT_FILE_TOO_LARGE', { detail: `bytes:${buffer.length},max:${limits.maxFileBytes}` })
    }
    const decoded = decodeText(buffer, options.encoding !== undefined ? { encoding: options.encoding } : {})
    rawText = decoded.text
    encoding = decoded.encoding
    size = buffer.length
  } else {
    rawText = options.text as string
    encoding = stringEncodingInfo()
    size = Buffer.byteLength(rawText, 'utf8')
    if (size > limits.maxFileBytes) {
      throw new ImportError('IMPORT_FILE_TOO_LARGE', { detail: `bytes:${size},max:${limits.maxFileBytes}` })
    }
  }

  const content = normalizeNewlines(rawText)
  const trimmed = content.trim()
  if (trimmed.length === 0) {
    return summarize(format, fileName, size, encoding, [], false, true, false)
  }

  const hasHeadings = hasChapterHeadings(content, { headingMaxLength: limits.headingMaxLength })
  const splitOptions: SplitChaptersOptions = {
    fileName,
    headingMaxLength: limits.headingMaxLength,
    maxChapters: limits.maxChapters,
    maxChapterBytes: limits.maxChapterBytes,
  }
  const chapters = splitChapters(content, splitOptions)
  const titleOnly = hasHeadings && chapters.length === 0
  return summarize(format, fileName, size, encoding, chapters, hasHeadings, false, titleOnly)
}
