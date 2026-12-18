// Error model for @pagekin/host-import.
// EPUB codes mirror upstream `electron/services/epub-extraction-service.ts` so the existing import-controller
// i18n mapping (`EPUB_DRM_UNSUPPORTED` / `EPUB_EXPANSION_LIMIT` / `EPUB_INVALID_ARCHIVE`) keeps working.

export type ImportErrorCode =
  | 'IMPORT_INVALID_INPUT'
  | 'IMPORT_FILE_READ_FAILED'
  | 'IMPORT_FILE_TOO_LARGE'
  | 'IMPORT_CHAPTER_COUNT_EXCEEDED'
  | 'IMPORT_CHAPTER_TOO_LARGE'
  | 'TEXT_EMPTY'
  | 'TEXT_TITLE_ONLY'
  | 'TEXT_ENCODING_UNSUPPORTED'
  | 'EPUB_INVALID_ARCHIVE'
  | 'EPUB_DRM_UNSUPPORTED'
  | 'EPUB_EXPANSION_LIMIT'
  | 'EPUB_EMPTY_BOOK'
  | 'EPUB_NO_CHAPTERS'

export type EpubFailureCode = 'EPUB_INVALID_ARCHIVE' | 'EPUB_DRM_UNSUPPORTED' | 'EPUB_EXPANSION_LIMIT'

const DEFAULT_MESSAGES: Record<ImportErrorCode, string> = {
  IMPORT_INVALID_INPUT: 'Invalid input.',
  IMPORT_FILE_READ_FAILED: 'The source file could not be read.',
  IMPORT_FILE_TOO_LARGE: 'The source file exceeds the size limit.',
  IMPORT_CHAPTER_COUNT_EXCEEDED: 'The number of chapters exceeds the import limit.',
  IMPORT_CHAPTER_TOO_LARGE: 'A chapter exceeds the per-chapter byte limit.',
  TEXT_EMPTY: 'The text source is empty.',
  TEXT_TITLE_ONLY: 'The text source has chapter headings but no chapter body text.',
  TEXT_ENCODING_UNSUPPORTED: 'The text encoding is not supported by this runtime.',
  EPUB_INVALID_ARCHIVE: 'The EPUB archive is invalid or unreadable.',
  EPUB_DRM_UNSUPPORTED: 'The EPUB is encrypted or uses unsupported DRM.',
  EPUB_EXPANSION_LIMIT: 'The EPUB exceeds the entry-count or expanded-size safety limit.',
  EPUB_EMPTY_BOOK: 'The EPUB package has no content documents in its spine.',
  EPUB_NO_CHAPTERS: 'The EPUB contains no readable chapter text.',
}

export interface ImportErrorOptions {
  detail?: string
  message?: string
  cause?: unknown
}

export class ImportError extends Error {
  readonly code: ImportErrorCode
  readonly detail?: string

  constructor(code: ImportErrorCode, options: ImportErrorOptions = {}) {
    const base = options.message ?? DEFAULT_MESSAGES[code]
    super(
      options.detail ? `${code}: ${base} (${options.detail})` : `${code}: ${base}`,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    )
    this.name = 'ImportError'
    this.code = code
    this.detail = options.detail
  }
}

export function importErrorCode(error: unknown): ImportErrorCode | undefined {
  return error instanceof ImportError ? error.code : undefined
}

export interface ImportErrorDescription {
  code: ImportErrorCode
  message: string
  detail?: string
}

export function describeImportError(error: unknown): ImportErrorDescription | undefined {
  if (!(error instanceof ImportError)) return undefined
  return {
    code: error.code,
    message: error.message,
    ...(error.detail !== undefined ? { detail: error.detail } : {}),
  }
}
