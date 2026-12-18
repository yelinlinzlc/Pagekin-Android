// inspectFile: one-call preview used by import UI / workflow before deciding to start an import run.
// Never throws for content problems (corrupt EPUB, DRM, limits, unreadable file): returns ok:false with a
// structured error { code, message, detail }. Only programmer errors (missing path/buffer, invalid limits,
// invalid previewTextLength) reject with IMPORT_INVALID_INPUT.

import { extractEpub } from './epub'
import { ImportError } from './errors'
import { parsePlainText } from './text'
import {
  assertSourceShape,
  detectFormat,
  displayFileName,
  formatFromName,
  readSource,
} from './input'
import { IMPORT_PREVIEW_TEXT_LENGTH, resolveParseLimits } from './limits'
import { duplicateChapterNumbers } from './split'
import type {
  FileInspection,
  ImportFormat,
  ImportPreviewChapter,
  InspectFileOptions,
  ParsedChapter,
} from './types'

function collapsePreview(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  const characters = Array.from(collapsed)
  return characters.length <= maxLength ? collapsed : characters.slice(0, maxLength).join('')
}

function previewOf(chapters: ParsedChapter[], limit: number, textLength: number): ImportPreviewChapter[] {
  return chapters.slice(0, limit).map(chapter => ({
    index: chapter.index,
    number: chapter.number,
    title: chapter.title,
    wordCount: chapter.wordCount,
    textPreview: collapsePreview(chapter.text, textLength),
  }))
}

function failureInspection(
  fileName: string,
  format: ImportFormat,
  size: number,
  error: ImportError,
): FileInspection {
  return {
    fileName,
    format,
    size,
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...(error.detail !== undefined ? { detail: error.detail } : {}),
    },
    chapterCount: 0,
    totalWords: 0,
    contentBytes: 0,
    preview: [],
    previewRemaining: 0,
    warnings: [],
  }
}

export async function inspectFile(options: InspectFileOptions): Promise<FileInspection> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'options_must_be_object' })
  }
  assertSourceShape(options)
  if (options.encoding !== undefined && typeof options.encoding !== 'string') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'encoding_must_be_string' })
  }
  const limits = resolveParseLimits(options.limits)
  const previewTextLength = options.previewTextLength ?? IMPORT_PREVIEW_TEXT_LENGTH
  if (!Number.isSafeInteger(previewTextLength) || previewTextLength < 1) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'invalid_previewTextLength' })
  }

  const hintedName = displayFileName(
    typeof options.fileName === 'string' && options.fileName.trim() !== ''
      ? options.fileName
      : (typeof options.path === 'string' ? options.path : ''),
  )

  let source: { buffer: Buffer; fileName: string; size: number }
  try {
    source = await readSource(
      { path: options.path, buffer: options.buffer, fileName: options.fileName },
      limits.maxFileBytes,
    )
  } catch (error) {
    if (error instanceof ImportError && error.code !== 'IMPORT_INVALID_INPUT') {
      return failureInspection(hintedName, formatFromName(hintedName), 0, error)
    }
    throw error
  }

  const { buffer, fileName, size } = source
  const format = detectFormat(fileName, buffer)

  if (format === 'epub') {
    try {
      const result = await extractEpub({
        buffer,
        fileName,
        splitEmbeddedHeadings: options.splitEmbeddedHeadings !== false,
        includeCover: false,
        includeToc: true,
        limits: options.limits,
      })
      const preview = previewOf(result.chapters, limits.previewLimit, previewTextLength)
      return {
        fileName,
        format,
        size,
        ok: true,
        chapterCount: result.chapterCount,
        totalWords: result.totalWords,
        contentBytes: result.contentBytes,
        preview,
        previewRemaining: Math.max(0, result.chapterCount - preview.length),
        duplicateNumbers: duplicateChapterNumbers(result.chapters),
        metadata: {
          title: result.metadata.title,
          authors: [...result.metadata.authors],
          language: result.metadata.language,
          publisher: result.metadata.publisher,
          series: result.metadata.series,
          direction: result.metadata.direction,
        },
        hasCover: result.cover !== null,
        cover: result.cover
          ? { path: result.cover.path, mediaType: result.cover.mediaType, size: result.cover.size }
          : null,
        tocCount: result.toc.length,
        spineCount: result.spineCount,
        warnings: [...result.warnings],
      }
    } catch (error) {
      if (error instanceof ImportError && error.code !== 'IMPORT_INVALID_INPUT') {
        return failureInspection(fileName, format, size, error)
      }
      throw error
    }
  }

  try {
    const result = parsePlainText({
      buffer,
      fileName,
      ...(options.encoding !== undefined ? { encoding: options.encoding } : {}),
      limits: options.limits,
    })
    const preview = previewOf(result.chapters, limits.previewLimit, previewTextLength)
    // Empty / title-only text sources are reported as ok:false with dedicated codes (matching upstream
    // import-controller's `error.importSelectionEmpty` / `error.importSelectionTitleOnly` paths) while still
    // carrying encoding + preview-relevant flags for the UI.
    const softError = result.empty
      ? new ImportError('TEXT_EMPTY')
      : (result.titleOnly ? new ImportError('TEXT_TITLE_ONLY') : null)
    return {
      fileName,
      format,
      size,
      ok: softError === null,
      ...(softError
        ? {
            error: {
              code: softError.code,
              message: softError.message,
              ...(softError.detail !== undefined ? { detail: softError.detail } : {}),
            },
          }
        : {}),
      encoding: result.encoding,
      chapterCount: result.chapterCount,
      totalWords: result.totalWords,
      contentBytes: result.contentBytes,
      preview,
      previewRemaining: Math.max(0, result.chapterCount - preview.length),
      empty: result.empty,
      titleOnly: result.titleOnly,
      hasChapterHeadings: result.hasChapterHeadings,
      duplicateNumbers: result.duplicateNumbers,
      warnings: [...result.warnings],
    }
  } catch (error) {
    if (error instanceof ImportError && error.code !== 'IMPORT_INVALID_INPUT') {
      return failureInspection(fileName, format, size, error)
    }
    throw error
  }
}
