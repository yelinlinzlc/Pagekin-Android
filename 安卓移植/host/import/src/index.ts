// @pagekin/host-import — standalone EPUB / TXT / MD parsing layer for the Pagekin Android host (P2-10).
// See README.md for API, upstream reuse map, error codes and known gaps.

// Public API
export { extractEpub } from './epub'
export { parsePlainText } from './text'
export { inspectFile } from './inspect'
export {
  splitChapters,
  hasChapterHeadings,
  isChapterHeading,
  extractChapterNumber,
  extractChapterTitle,
  chineseNumToArabic,
  duplicateChapterNumbers,
  normalizeNewlines,
  fileStem,
  DEFAULT_WHOLE_BOOK_TITLE,
  type ChapterHeadingKind,
  type HeadingMatch,
} from './split'
export { decodeText, detectTextEncoding, type DecodeTextOptions, type DecodeTextResult } from './encoding'
export {
  ImportError,
  importErrorCode,
  describeImportError,
  type ImportErrorCode,
  type ImportErrorDescription,
  type ImportErrorOptions,
  type EpubFailureCode,
} from './errors'
export {
  DEFAULT_PARSE_LIMITS,
  resolveParseLimits,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_CHAPTERS,
  IMPORT_MAX_CHAPTER_BYTES,
  IMPORT_MAX_COVER_BYTES,
  IMPORT_MAX_TOC_ENTRIES,
  IMPORT_HEADING_MAX_LENGTH,
  IMPORT_PREVIEW_LIMIT,
  IMPORT_PREVIEW_TEXT_LENGTH,
  EPUB_MAX_ARCHIVE_ENTRIES,
  EPUB_MAX_ENTRY_BYTES,
  EPUB_MAX_EXTRACTED_BYTES,
} from './limits'
export { detectFormat, displayFileName, isZipMagic, type LoadedSource, type SourceInput } from './input'
export type {
  ByteInput,
  EpubCover,
  EpubExtractionResult,
  EpubMetadata,
  EpubTocEntry,
  ExtractEpubOptions,
  FileInspection,
  HeadingOptions,
  ImportErrorInfo,
  ImportFormat,
  ImportPreviewChapter,
  InspectFileOptions,
  ParseLimits,
  ParsePlainTextOptions,
  ParsedChapter,
  PlainTextParseResult,
  SplitChaptersOptions,
  TextEncodingInfo,
  TextEncodingName,
} from './types'

// Upstream real code bundled read-only (authoritative chapter extraction + word counting):
export {
  extractEpubChapters,
  EpubExtractionError,
  type EpubChapter,
  type EpubExtractionErrorCode,
  type EpubExtractionLimits,
} from '../../../../electron/services/epub-extraction-service'
export { countDraftUnits, DRAFT_UNIT_ALGORITHM_VERSION } from '../../../../src/shared/draft-units'
