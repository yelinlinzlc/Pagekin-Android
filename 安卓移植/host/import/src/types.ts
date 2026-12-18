// Public types for @pagekin/host-import.

export type ImportFormat = 'epub' | 'txt' | 'md'

export type ByteInput = Buffer | Uint8Array

export interface ParseLimits {
  /** Maximum source file bytes accepted before any decoding / archive work. */
  maxFileBytes: number
  /** Upstream EPUB ZIP entry-count limit. */
  maxArchiveEntries: number
  /** Upstream EPUB per-entry expanded byte limit. */
  maxArchiveEntryBytes: number
  /** Upstream EPUB cumulative expanded byte limit. */
  maxArchiveExtractedBytes: number
  /** Maximum chapters produced by a text/MD or EPUB split. */
  maxChapters: number
  /** Maximum UTF-8 bytes of any single produced chapter text. */
  maxChapterBytes: number
  maxCoverBytes: number
  maxTocEntries: number
  /** Maximum trimmed line length accepted as a chapter heading (guards against long paragraphs). */
  headingMaxLength: number
  /** Number of chapters shown in inspectFile preview. */
  previewLimit: number
}

export interface ParsedChapter {
  /** 1-based ordinal in the returned chapter list. */
  index: number
  /**
   * Chapter number derived from the heading (第X章/第X回/第X节/Chapter N) or the file name (no-heading book),
   * falling back to the running ordinal when the heading carries no number (序章/楔子/番外...).
   * Numbers may repeat in raw split output (duplicate headings); see `duplicateNumbers`.
   */
  number: number
  title: string
  /** Chapter body without the heading line, trimmed, LF newlines. */
  text: string
  /** `countDraftUnits(text)` from the upstream shared word-count algorithm. */
  wordCount: number
}

export type TextEncodingName = string

export interface TextEncodingInfo {
  /** Canonical `TextDecoder` encoding used to decode the bytes. */
  encoding: TextEncodingName
  bom: 'utf-8' | 'utf-16le' | 'utf-16be' | 'utf-32le' | 'utf-32be' | null
  source: 'bom' | 'utf8-valid' | 'utf16-heuristic' | 'gb18030-heuristic' | 'utf8-lossy' | 'forced' | 'string'
  /** True when invalid bytes were replaced with U+FFFD. */
  lossy: boolean
  /** Number of U+FFFD characters present after decoding (0 when clean). */
  replacementCharacters: number
}

export interface EpubMetadata {
  title: string
  authors: string[]
  language: string
  publisher: string
  identifier: string
  description: string
  subjects: string[]
  date: string
  series: string
  /** Spine `page-progression-direction` (ltr / rtl / default). */
  direction: 'ltr' | 'rtl' | 'default'
}

export interface EpubTocEntry {
  title: string
  /** Raw href/src attribute from the nav or NCX document. */
  href: string
  /** Archive path resolved against the nav/NCX document directory (fragment stripped), or null when unresolvable. */
  path: string | null
  fragment: string | null
  /** 1-based nesting depth (nested <ol> in EPUB3 nav, nested <navPoint> in EPUB2 NCX). */
  depth: number
}

export interface EpubCover {
  /** Archive path of the cover image. */
  path: string
  mediaType: string
  size: number
  /** Image bytes; omitted when `includeCover: false`, when the cover exceeds maxCoverBytes, or on read failure. */
  data?: Buffer
}

export interface EpubExtractionResult {
  format: 'epub'
  fileName: string
  size: number
  metadata: EpubMetadata
  chapters: ParsedChapter[]
  toc: EpubTocEntry[]
  cover: EpubCover | null
  chapterCount: number
  /** Number of `<itemref>` entries declared by the package spine. */
  spineCount: number
  totalWords: number
  /** Sum of UTF-8 byte lengths of all chapter texts. */
  contentBytes: number
  warnings: string[]
}

export interface PlainTextParseResult {
  format: 'txt' | 'md'
  fileName: string
  /** Size in bytes of the source buffer (UTF-8 byte length for string input). */
  size: number
  encoding: TextEncodingInfo
  chapters: ParsedChapter[]
  chapterCount: number
  totalWords: number
  /** Sum of UTF-8 byte lengths of all chapter texts. */
  contentBytes: number
  hasChapterHeadings: boolean
  /** True when the source has no visible text after trimming. */
  empty: boolean
  /** True when headings were found but every chapter body is empty. */
  titleOnly: boolean
  /** Chapter numbers that appear more than once in `chapters`, sorted ascending. */
  duplicateNumbers: number[]
  warnings: string[]
}

export interface ImportPreviewChapter {
  index: number
  number: number
  title: string
  wordCount: number
  /** First `previewTextLength` characters of the chapter text with whitespace collapsed. */
  textPreview: string
}

export interface ImportErrorInfo {
  code: import('./errors').ImportErrorCode
  message: string
  detail?: string
}

export interface FileInspection {
  fileName: string
  format: ImportFormat
  size: number
  ok: boolean
  error?: ImportErrorInfo
  encoding?: TextEncodingInfo
  chapterCount: number
  totalWords: number
  contentBytes: number
  preview: ImportPreviewChapter[]
  previewRemaining: number
  empty?: boolean
  titleOnly?: boolean
  hasChapterHeadings?: boolean
  duplicateNumbers?: number[]
  metadata?: Pick<EpubMetadata, 'title' | 'authors' | 'language' | 'publisher' | 'series' | 'direction'>
  hasCover?: boolean
  cover?: { path: string; mediaType: string; size: number } | null
  tocCount?: number
  spineCount?: number
  warnings: string[]
}

export interface ExtractEpubOptions {
  /** Source file path; ignored when `buffer` is given. */
  path?: string
  buffer?: ByteInput
  fileName?: string
  /**
   * Split embedded chapter headings inside a spine document like the upstream import-controller does.
   * Default true. Set false for raw upstream `extractEpubChapters` parity (one entry per spine document).
   */
  splitEmbeddedHeadings?: boolean
  /** Read cover image bytes into `cover.data`. Default true. */
  includeCover?: boolean
  /** Parse EPUB3 nav / EPUB2 NCX table of contents. Default true. */
  includeToc?: boolean
  /** Decode common HTML named entities left over by upstream extraction (&mdash; &hellip; &ldquo; ...). Default true. */
  decodeExtraEntities?: boolean
  limits?: Partial<ParseLimits>
}

export interface ParsePlainTextOptions {
  /** Exactly one of `text` or `buffer` must be provided. */
  text?: string
  buffer?: ByteInput
  fileName?: string
  /** Force an encoding (e.g. 'gb18030', 'utf-8', 'utf-16le'); default auto-detect. Ignored for string `text` input. */
  encoding?: string
  limits?: Partial<ParseLimits>
}

export interface SplitChaptersOptions {
  /** Used only when the text has no chapter headings (whole-book title / chapter number fallback). */
  fileName?: string
  headingMaxLength?: number
  maxChapters?: number
  maxChapterBytes?: number
}

export interface HeadingOptions {
  headingMaxLength?: number
}

export interface InspectFileOptions {
  path?: string
  buffer?: ByteInput
  fileName?: string
  encoding?: string
  splitEmbeddedHeadings?: boolean
  limits?: Partial<ParseLimits>
  previewTextLength?: number
}
