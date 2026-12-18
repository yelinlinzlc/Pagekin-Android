// Parse limits for @pagekin/host-import. Archive limits reuse the upstream constants verbatim so the host
// package and the desktop import-controller agree on the ZIP/expansion safety envelope.
import {
  EPUB_MAX_ARCHIVE_ENTRIES,
  EPUB_MAX_ENTRY_BYTES,
  EPUB_MAX_EXTRACTED_BYTES,
} from '../../../../electron/services/epub-extraction-service'
import { ImportError } from './errors'
import type { ParseLimits } from './types'

/** Same envelope as upstream `src/shared/import-limits.ts` (MAX_IMPORT_TOTAL_BYTES). */
export const IMPORT_MAX_FILE_BYTES = 128 * 1024 * 1024
/** Same envelope as upstream `src/shared/import-limits.ts` (MAX_IMPORT_CHAPTERS). */
export const IMPORT_MAX_CHAPTERS = 5_000
/** Same envelope as upstream `electron/services/import-inspection-store.ts` (MAX_IMPORT_CHAPTER_BYTES). */
export const IMPORT_MAX_CHAPTER_BYTES = 16 * 1024 * 1024
export const IMPORT_MAX_COVER_BYTES = 8 * 1024 * 1024
export const IMPORT_MAX_TOC_ENTRIES = 10_000
export const IMPORT_HEADING_MAX_LENGTH = 60
export const IMPORT_PREVIEW_LIMIT = 8
export const IMPORT_PREVIEW_TEXT_LENGTH = 80

export {
  EPUB_MAX_ARCHIVE_ENTRIES,
  EPUB_MAX_ENTRY_BYTES,
  EPUB_MAX_EXTRACTED_BYTES,
}

export const DEFAULT_PARSE_LIMITS: Readonly<ParseLimits> = Object.freeze({
  maxFileBytes: IMPORT_MAX_FILE_BYTES,
  maxArchiveEntries: EPUB_MAX_ARCHIVE_ENTRIES,
  maxArchiveEntryBytes: EPUB_MAX_ENTRY_BYTES,
  maxArchiveExtractedBytes: EPUB_MAX_EXTRACTED_BYTES,
  maxChapters: IMPORT_MAX_CHAPTERS,
  maxChapterBytes: IMPORT_MAX_CHAPTER_BYTES,
  maxCoverBytes: IMPORT_MAX_COVER_BYTES,
  maxTocEntries: IMPORT_MAX_TOC_ENTRIES,
  headingMaxLength: IMPORT_HEADING_MAX_LENGTH,
  previewLimit: IMPORT_PREVIEW_LIMIT,
})

export function resolveParseLimits(overrides?: Partial<ParseLimits>): ParseLimits {
  const limits: ParseLimits = { ...DEFAULT_PARSE_LIMITS }
  if (overrides === undefined || overrides === null) return limits
  if (typeof overrides !== 'object') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'limits_not_object' })
  }
  for (const key of Object.keys(limits) as Array<keyof ParseLimits>) {
    const value = overrides[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new ImportError('IMPORT_INVALID_INPUT', { detail: `invalid_limit:${key}` })
    }
    limits[key] = value
  }
  return limits
}
