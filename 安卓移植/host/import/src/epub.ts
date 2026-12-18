// EPUB extraction: reuses upstream `extractEpubChapters` (electron/services/epub-extraction-service.ts) as the
// authoritative chapter-text extractor (ZIP safety, DRM detection, spine order, XHTML decoding, script/style
// stripping) and adds:
//   - rich metadata (dc:title/creator/language/publisher/identifier/description/subjects/date/series, direction)
//   - EPUB3 nav / EPUB2 NCX table of contents (flat, with nesting depth and resolved archive paths)
//   - cover image resolution (EPUB3 cover-image, EPUB2 <meta name="cover">, guide cover page <img>, name fallback)
//   - precise failure classification (missing container/package, empty spine, no readable chapters, corrupt zip)
//   - optional controller-style splitting of embedded chapter headings inside one spine document
//   - post-decoding of common HTML named entities upstream leaves literal.

import path from 'node:path'
import * as yauzl from 'yauzl'
import {
  EpubExtractionError,
  extractEpubChapters,
} from '../../../../electron/services/epub-extraction-service'
import type { EpubChapter as UpstreamEpubChapter } from '../../../../electron/services/epub-extraction-service'
import { countDraftUnits } from '../../../../src/shared/draft-units'
import {
  allElementTexts,
  allTagAttributes,
  decodeEntities,
  decodeResidualEntities,
  firstElementInner,
  firstElementText,
  firstTagAttributes,
  markupToText,
  parseAttributes,
} from './entities'
import { ImportError } from './errors'
import { isZipMagic, readSource } from './input'
import { resolveParseLimits } from './limits'
import { fileStem, hasChapterHeadings, splitChapters } from './split'
import type {
  ByteInput,
  EpubCover,
  EpubExtractionResult,
  EpubMetadata,
  EpubTocEntry,
  ExtractEpubOptions,
  ParsedChapter,
  ParseLimits,
} from './types'

const CONTAINER_PATH = 'META-INF/container.xml'
const DEFAULT_EPUB_MEDIA_TYPES = new Set(['application/xhtml+xml', 'text/html'])

// ---------------------------------------------------------------------------------------------
// ZIP access (independent from upstream's internal reader; yauzl is bundled once)
// ---------------------------------------------------------------------------------------------

interface ZipIndex {
  entries: Map<string, yauzl.Entry>
  duplicateEntries: string[]
  readBuffer(name: string, maxBytes: number): Promise<Buffer | null>
  close(): void
}

function normalizeArchivePath(value: string): string | null {
  if (!value || value.includes('\0') || value.includes('\\')) return null
  const normalized = path.posix.normalize(value.replace(/^\/+/u, ''))
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null
  return normalized
}

function openZipIndex(buffer: Buffer, limits: ParseLimits): Promise<ZipIndex> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: true,
      validateEntrySizes: true,
      strictFileNames: true,
    }, (error, zip) => {
      if (error || !zip) {
        reject(new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'corrupt_zip', cause: error ?? undefined }))
        return
      }
      const entries = new Map<string, yauzl.Entry>()
      const duplicateEntries: string[] = []
      let settled = false
      const fail = (failure: unknown) => {
        if (settled) return
        settled = true
        try { zip.close() } catch { /* ignore */ }
        reject(failure)
      }
      zip.once('error', cause => fail(new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'corrupt_zip', cause })))
      zip.on('entry', (entry: yauzl.Entry) => {
        try {
          if (entry.fileName.endsWith('/')) {
            zip.readEntry()
            return
          }
          if (entries.size >= limits.maxArchiveEntries) {
            throw new ImportError('EPUB_EXPANSION_LIMIT', { detail: `entries>${limits.maxArchiveEntries}` })
          }
          const name = normalizeArchivePath(entry.fileName)
          if (!name) throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'invalid_entry_name' })
          if (entry.isEncrypted()) throw new ImportError('EPUB_DRM_UNSUPPORTED', { detail: 'encrypted_zip_entry' })
          if (entries.has(name)) duplicateEntries.push(name)
          else entries.set(name, entry)
          zip.readEntry()
        } catch (failure) {
          fail(failure)
        }
      })
      zip.once('end', () => {
        if (settled) return
        settled = true
        resolve({
          entries,
          duplicateEntries,
          readBuffer(name: string, maxBytes: number): Promise<Buffer | null> {
            const entry = entries.get(name)
            if (!entry) return Promise.resolve(null)
            return readEntryBuffer(zip, entry, maxBytes)
          },
          close() {
            try { zip.close() } catch { /* ignore */ }
          },
        })
      })
      zip.readEntry()
    })
  })
}

function readEntryBuffer(zip: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<Buffer> {
  if (entry.uncompressedSize > maxBytes) {
    return Promise.reject(new ImportError('EPUB_EXPANSION_LIMIT', {
      detail: `entry:${entry.fileName},bytes:${entry.uncompressedSize},max:${maxBytes}`,
    }))
  }
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'read_failed', cause: error ?? undefined }))
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      let done = false
      const finish = (failure?: unknown) => {
        if (done) return
        done = true
        if (failure !== undefined) reject(failure)
        else resolve(Buffer.concat(chunks))
      }
      stream.on('data', (chunk: Buffer | Uint8Array) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += bytes.length
        if (total > maxBytes) {
          stream.destroy()
          finish(new ImportError('EPUB_EXPANSION_LIMIT', {
            detail: `entry:${entry.fileName},bytes>${maxBytes}`,
          }))
          return
        }
        chunks.push(bytes)
      })
      stream.once('error', cause => finish(new ImportError('EPUB_INVALID_ARCHIVE', {
        detail: 'corrupt_entry', cause,
      })))
      stream.once('end', () => finish())
    })
  })
}

/** Same strict decoding rules as upstream `readEntry`: UTF-16 BOM / `<?` sniff, otherwise fatal UTF-8. */
function decodeEpubText(content: Buffer): string {
  try {
    if (content.length >= 2 && content[0] === 0xff && content[1] === 0xfe) {
      return new TextDecoder('utf-16le', { fatal: true }).decode(content)
    }
    if (content.length >= 2 && content[0] === 0xfe && content[1] === 0xff) {
      return new TextDecoder('utf-16be', { fatal: true }).decode(content)
    }
    if (content.length >= 4 && content[0] === 0x3c && content[1] === 0x00
      && content[2] === 0x3f && content[3] === 0x00) {
      return new TextDecoder('utf-16le', { fatal: true }).decode(content)
    }
    if (content.length >= 4 && content[0] === 0x00 && content[1] === 0x3c
      && content[2] === 0x00 && content[3] === 0x3f) {
      return new TextDecoder('utf-16be', { fatal: true }).decode(content)
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(content)
  } catch (cause) {
    throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'undecodable_document', cause })
  }
}

// ---------------------------------------------------------------------------------------------
// OPF parsing (metadata / manifest / spine / guide)
// ---------------------------------------------------------------------------------------------

interface ManifestItem {
  id: string
  href: string
  mediaType: string
  properties: string
  archivePath: string | null
}

interface SpineRef {
  idref: string
  linear: string
}

interface GuideRef {
  type: string
  href: string
  title: string
}

interface ParsedOpf {
  version: string
  packageDir: string
  metadata: EpubMetadata
  metaAttrs: Array<Record<string, string>>
  manifest: ManifestItem[]
  manifestById: Map<string, ManifestItem>
  manifestByPath: Map<string, ManifestItem>
  spine: SpineRef[]
  spineAttrs: Record<string, string> | null
  guide: GuideRef[]
}

function tokens(value: string | undefined): string[] {
  return (value ?? '').trim().split(/\s+/u).filter(Boolean).map(token => token.toLowerCase())
}

function isHtmlMediaType(mediaType: string): boolean {
  return DEFAULT_EPUB_MEDIA_TYPES.has(mediaType.trim().toLowerCase())
}

function guessImageMediaType(href: string): string {
  const lower = href.toLowerCase()
  if (/\.jpe?g$/u.test(lower)) return 'image/jpeg'
  if (/\.png$/u.test(lower)) return 'image/png'
  if (/\.gif$/u.test(lower)) return 'image/gif'
  if (/\.webp$/u.test(lower)) return 'image/webp'
  if (/\.svg$/u.test(lower)) return 'image/svg+xml'
  if (/\.bmp$/u.test(lower)) return 'image/bmp'
  if (/\.avif$/u.test(lower)) return 'image/avif'
  return 'application/octet-stream'
}

function isImageMediaType(mediaType: string, href: string): boolean {
  const normalized = mediaType.trim().toLowerCase()
  if (normalized.startsWith('image/')) return true
  if (normalized !== '') return false
  return /\.(?:jpe?g|png|gif|webp|svg|bmp|avif)$/iu.test(href)
}

function splitHref(href: string): { relative: string; fragment: string | null } {
  const hash = href.indexOf('#')
  const beforeHash = hash >= 0 ? href.slice(0, hash) : href
  const fragment = hash >= 0 ? href.slice(hash + 1) : null
  const relative = beforeHash.split('?', 1)[0] ?? ''
  return { relative, fragment: fragment ? fragment : null }
}

function resolveArchivePath(baseDir: string, href: string): { path: string | null; fragment: string | null } {
  const { relative, fragment } = splitHref(href)
  if (!relative) return { path: null, fragment }
  let decoded: string
  try {
    decoded = decodeURIComponent(relative)
  } catch {
    return { path: null, fragment }
  }
  if (decoded.includes('\\') || decoded.includes('\0')) return { path: null, fragment }
  const joined = decoded.startsWith('/')
    ? normalizeArchivePath(decoded)
    : normalizeArchivePath(baseDir ? path.posix.join(baseDir, decoded) : decoded)
  return { path: joined, fragment }
}

function metaPropertyTexts(metadataBlock: string, property: string): string[] {
  const results: string[] = []
  const expression = /<(?:[\w-]+:)?meta\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?meta\s*>/giu
  for (const match of metadataBlock.matchAll(expression)) {
    const attrs = parseAttributes(match[1]!)
    if ((attrs.property ?? '').trim().toLowerCase() !== property.toLowerCase()) continue
    const value = markupToText(match[2]!)
    if (value) results.push(value)
  }
  return results
}

function parseOpfMetadata(opf: string): { metadata: EpubMetadata; metaAttrs: Array<Record<string, string>> } {
  const metadataBlock = firstElementInner(opf, 'metadata') ?? opf
  const metaAttrs = allTagAttributes(metadataBlock, 'meta')

  const title = firstElementText(metadataBlock, 'title')
  const authors = allElementTexts(metadataBlock, 'creator')
  const language = firstElementText(metadataBlock, 'language')
  const publisher = firstElementText(metadataBlock, 'publisher')
  const identifier = firstElementText(metadataBlock, 'identifier')
  const description = firstElementText(metadataBlock, 'description')
  const subjects = [...new Set(allElementTexts(metadataBlock, 'subject'))]
  const date = firstElementText(metadataBlock, 'date')

  const seriesMeta = metaAttrs.find(attrs => {
    const name = (attrs.name ?? '').trim().toLowerCase()
    return name === 'calibre:series' || name === 'series'
  })
  const series = metaPropertyTexts(metadataBlock, 'belongs-to-collection')[0]
    ?? (seriesMeta?.content ?? '').trim()

  return {
    metadata: {
      title,
      authors,
      language,
      publisher,
      identifier,
      description,
      subjects,
      date,
      series,
      direction: 'default',
    },
    metaAttrs,
  }
}

function parseOpf(opf: string, packageDir: string): ParsedOpf {
  const parsedMeta = parseOpfMetadata(opf)
  const manifest: ManifestItem[] = []
  const manifestById = new Map<string, ManifestItem>()
  const manifestByPath = new Map<string, ManifestItem>()
  for (const attrs of allTagAttributes(opf, 'item')) {
    const id = (attrs.id ?? '').trim()
    const href = (attrs.href ?? '').trim()
    if (!id || !href || manifestById.has(id)) continue
    const item: ManifestItem = {
      id,
      href,
      mediaType: (attrs['media-type'] ?? '').trim(),
      properties: attrs.properties ?? '',
      archivePath: resolveArchivePath(packageDir, href).path,
    }
    manifest.push(item)
    manifestById.set(id, item)
    if (item.archivePath && !manifestByPath.has(item.archivePath)) manifestByPath.set(item.archivePath, item)
  }

  const spineAttrs = firstTagAttributes(opf, 'spine')
  const spine: SpineRef[] = allTagAttributes(opf, 'itemref').map(attrs => ({
    idref: (attrs.idref ?? '').trim(),
    linear: (attrs.linear ?? '').trim(),
  }))
  const guide: GuideRef[] = allTagAttributes(opf, 'reference').map(attrs => ({
    type: (attrs.type ?? '').trim(),
    href: (attrs.href ?? '').trim(),
    title: (attrs.title ?? '').trim(),
  }))

  const rawDirection = (spineAttrs?.['page-progression-direction'] ?? '').trim().toLowerCase()
  const direction: EpubMetadata['direction'] = rawDirection === 'ltr' || rawDirection === 'rtl' ? rawDirection : 'default'
  const version = (firstTagAttributes(opf, 'package')?.version ?? '').trim()

  return {
    version,
    packageDir,
    metadata: { ...parsedMeta.metadata, direction },
    metaAttrs: parsedMeta.metaAttrs,
    manifest,
    manifestById,
    manifestByPath,
    spine,
    spineAttrs,
    guide,
  }
}

// ---------------------------------------------------------------------------------------------
// TOC (EPUB3 nav / EPUB2 NCX)
// ---------------------------------------------------------------------------------------------

function parseNavToc(doc: string, navPath: string, maxEntries: number, warnings: string[]): EpubTocEntry[] {
  const navBlocks = [...doc.matchAll(/<(?:[\w-]+:)?nav\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?nav\s*>/giu)]
  if (navBlocks.length === 0) return []
  let chosen: string | null = null
  for (const block of navBlocks) {
    const attrs = parseAttributes(block[1]!)
    const type = (attrs['epub:type'] ?? attrs.type ?? '').toLowerCase()
    if (tokens(type).includes('toc')) {
      chosen = block[2]!
      break
    }
  }
  if (chosen === null) chosen = navBlocks[0]![2]!
  const navDir = path.posix.dirname(navPath)
  const baseDir = navDir === '.' ? '' : navDir
  const entries: EpubTocEntry[] = []
  let depth = 0
  let truncated = false
  const tokenPattern = /<(\/?)ol\b[^>]*>|<a\b([^>]*)>([\s\S]*?)<\/a\s*>/giu
  for (const match of chosen.matchAll(tokenPattern)) {
    if (match[1] !== undefined) {
      depth = match[1] === '/' ? Math.max(0, depth - 1) : depth + 1
      continue
    }
    const href = parseAttributes(match[2] ?? '').href?.trim() ?? ''
    const title = markupToText(match[3] ?? '')
    if (!href && !title) continue
    if (entries.length >= maxEntries) {
      truncated = true
      break
    }
    const resolved = resolveArchivePath(baseDir, href)
    entries.push({
      title,
      href,
      path: resolved.path,
      fragment: resolved.fragment,
      depth: Math.max(1, depth),
    })
  }
  if (truncated) warnings.push('toc_truncated')
  return entries
}

function parseNcxToc(doc: string, ncxPath: string, maxEntries: number, warnings: string[]): EpubTocEntry[] {
  const ncxDir = path.posix.dirname(ncxPath)
  const baseDir = ncxDir === '.' ? '' : ncxDir
  const entries: EpubTocEntry[] = []
  const stack: EpubTocEntry[] = []
  let truncated = false
  const tokenPattern = /<(\/?)navPoint\b[^>]*>|<(?:[\w-]+:)?navLabel\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?navLabel\s*>|<(?:[\w-]+:)?content\b([^>]*)>/giu
  for (const match of doc.matchAll(tokenPattern)) {
    if (match[1] !== undefined) {
      if (match[1] === '/') {
        stack.pop()
        continue
      }
      const entry: EpubTocEntry = { title: '', href: '', path: null, fragment: null, depth: stack.length + 1 }
      stack.push(entry)
      if (entries.length < maxEntries) entries.push(entry)
      else truncated = true
      continue
    }
    if (match[2] !== undefined) {
      const current = stack[stack.length - 1]
      if (current && !current.title) {
        const inner = firstElementInner(match[2], 'text') ?? match[2]
        current.title = markupToText(inner)
      }
      continue
    }
    const current = stack[stack.length - 1]
    const attrs = parseAttributes(match[3] ?? '')
    if (current && attrs.src && !current.href) {
      current.href = attrs.src
      const resolved = resolveArchivePath(baseDir, attrs.src)
      current.path = resolved.path
      current.fragment = resolved.fragment
    }
  }
  if (truncated) warnings.push('toc_truncated')
  return entries.filter(entry => entry.title || entry.href)
}

async function parseEpubToc(
  index: ZipIndex,
  opf: ParsedOpf,
  limits: ParseLimits,
  warnings: string[],
): Promise<EpubTocEntry[]> {
  const navItem = opf.manifest.find(item =>
    item.archivePath !== null && isHtmlMediaType(item.mediaType) && tokens(item.properties).includes('nav'))
  if (navItem?.archivePath) {
    try {
      const buffer = await index.readBuffer(navItem.archivePath, limits.maxArchiveEntryBytes)
      if (buffer) {
        const entries = parseNavToc(decodeEpubText(buffer), navItem.archivePath, limits.maxTocEntries, warnings)
        if (entries.length > 0) return entries
      }
    } catch {
      warnings.push('nav_toc_unreadable')
    }
  }
  let ncxItem = opf.manifest.find(item => item.mediaType.trim().toLowerCase() === 'application/x-dtbncx+xml')
  if (!ncxItem && opf.spineAttrs?.toc) {
    ncxItem = opf.manifestById.get(opf.spineAttrs.toc.trim())
  }
  if (ncxItem?.archivePath) {
    try {
      const buffer = await index.readBuffer(ncxItem.archivePath, limits.maxArchiveEntryBytes)
      if (buffer) {
        return parseNcxToc(decodeEpubText(buffer), ncxItem.archivePath, limits.maxTocEntries, warnings)
      }
    } catch {
      warnings.push('ncx_toc_unreadable')
    }
  }
  return []
}

// ---------------------------------------------------------------------------------------------
// Cover
// ---------------------------------------------------------------------------------------------

async function resolveEpubCover(
  index: ZipIndex,
  opf: ParsedOpf,
  limits: ParseLimits,
  readCover: boolean,
  warnings: string[],
): Promise<EpubCover | null> {
  let candidate: { path: string; mediaType: string } | null = null

  // 1. EPUB3 manifest `properties="cover-image"`.
  for (const item of opf.manifest) {
    if (item.archivePath && tokens(item.properties).includes('cover-image')) {
      candidate = { path: item.archivePath, mediaType: item.mediaType || guessImageMediaType(item.href) }
      break
    }
  }

  // 2. EPUB2 `<meta name="cover" content="<manifest-id>"/>`.
  if (!candidate) {
    const meta = opf.metaAttrs.find(attrs => (attrs.name ?? '').trim().toLowerCase() === 'cover')
    const id = (meta?.content ?? '').trim()
    const item = id ? opf.manifestById.get(id) : undefined
    if (item?.archivePath) {
      candidate = { path: item.archivePath, mediaType: item.mediaType || guessImageMediaType(item.href) }
    }
  }

  // 3. guide `<reference type="cover" href="..."/>` (image directly, or an XHTML cover page with <img>/<image>).
  if (!candidate) {
    const guideCover = opf.guide.find(ref => ref.type.toLowerCase() === 'cover' && ref.href)
    if (guideCover) {
      const resolved = resolveArchivePath(opf.packageDir, guideCover.href)
      const targetPath = resolved.path
      if (targetPath && index.entries.has(targetPath)) {
        const item = opf.manifestByPath.get(targetPath)
        if (isImageMediaType(item?.mediaType ?? '', item?.href ?? targetPath)) {
          candidate = { path: targetPath, mediaType: item?.mediaType || guessImageMediaType(targetPath) }
        } else if (isHtmlMediaType(item?.mediaType ?? 'text/html')) {
          try {
            const docBuffer = await index.readBuffer(targetPath, limits.maxArchiveEntryBytes)
            if (docBuffer) {
              const doc = decodeEpubText(docBuffer)
              const rawRef = /<img\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1/iu.exec(doc)?.[2]
                ?? /<image\b[^>]*\b(?:xlink:)?href\s*=\s*(["'])(.*?)\1/iu.exec(doc)?.[2]
              if (rawRef) {
                const pageDir = path.posix.dirname(targetPath)
                const imageRef = resolveArchivePath(pageDir === '.' ? '' : pageDir, decodeEntities(rawRef))
                if (imageRef.path && index.entries.has(imageRef.path)) {
                  const imageItem = opf.manifestByPath.get(imageRef.path)
                  if (!imageItem || isImageMediaType(imageItem.mediaType, imageItem.href)) {
                    candidate = {
                      path: imageRef.path,
                      mediaType: imageItem?.mediaType || guessImageMediaType(imageRef.path),
                    }
                  }
                }
              }
            }
          } catch {
            warnings.push('cover_page_unreadable')
          }
        }
      }
    }
  }

  // 4. Fallback: any image manifest item whose id/href mentions cover.
  if (!candidate) {
    for (const item of opf.manifest) {
      if (!item.archivePath) continue
      if (!isImageMediaType(item.mediaType, item.href)) continue
      if (/cover|封面/iu.test(`${item.id} ${item.href}`)) {
        candidate = { path: item.archivePath, mediaType: item.mediaType || guessImageMediaType(item.href) }
        break
      }
    }
  }

  if (!candidate) return null
  const entry = index.entries.get(candidate.path)
  if (!entry) return null
  const cover: EpubCover = {
    path: candidate.path,
    mediaType: candidate.mediaType || guessImageMediaType(candidate.path),
    size: entry.uncompressedSize,
  }
  if (!readCover) return cover
  if (entry.uncompressedSize > limits.maxCoverBytes) {
    warnings.push('cover_too_large')
    return cover
  }
  try {
    const data = await index.readBuffer(candidate.path, limits.maxCoverBytes)
    if (data) cover.data = data
  } catch {
    warnings.push('cover_unreadable')
  }
  return cover
}

// ---------------------------------------------------------------------------------------------
// Full package info (container -> OPF -> metadata / TOC / cover)
// ---------------------------------------------------------------------------------------------

interface EpubPackageInfo {
  metadata: EpubMetadata
  toc: EpubTocEntry[]
  cover: EpubCover | null
  spineCount: number
  warnings: string[]
}

function emptyMetadata(): EpubMetadata {
  return {
    title: '',
    authors: [],
    language: '',
    publisher: '',
    identifier: '',
    description: '',
    subjects: [],
    date: '',
    series: '',
    direction: 'default',
  }
}

async function parseEpubPackageInfo(
  buffer: Buffer,
  limits: ParseLimits,
  options: { readCover: boolean; readToc: boolean },
): Promise<EpubPackageInfo> {
  const index = await openZipIndex(buffer, limits)
  try {
    if (!index.entries.has(CONTAINER_PATH)) {
      throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'missing_container' })
    }
    const containerBuffer = await index.readBuffer(CONTAINER_PATH, limits.maxArchiveEntryBytes)
    if (!containerBuffer) throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'missing_container' })
    const container = decodeEpubText(containerBuffer)
    const packageRef = firstTagAttributes(container, 'rootfile')?.['full-path']
    if (!packageRef) throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'invalid_container' })
    const packagePath = normalizeArchivePath(packageRef)
    if (!packagePath) throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'invalid_package_path' })
    if (!index.entries.has(packagePath)) {
      throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'missing_package' })
    }
    const opfBuffer = await index.readBuffer(packagePath, limits.maxArchiveEntryBytes)
    if (!opfBuffer) throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'missing_package' })
    const opfText = decodeEpubText(opfBuffer)
    if (!/<(?:[\w-]+:)?package\b/iu.test(opfText)) {
      throw new ImportError('EPUB_INVALID_ARCHIVE', { detail: 'invalid_package' })
    }
    const packageDir = path.posix.dirname(packagePath)
    const opf = parseOpf(opfText, packageDir === '.' ? '' : packageDir)
    const warnings: string[] = []
    const toc = options.readToc ? await parseEpubToc(index, opf, limits, warnings) : []
    const cover = await resolveEpubCover(index, opf, limits, options.readCover, warnings)
    return {
      metadata: opf.metadata,
      toc,
      cover,
      spineCount: opf.spine.length,
      warnings,
    }
  } finally {
    index.close()
  }
}

// ---------------------------------------------------------------------------------------------
// Failure diagnosis (classify upstream EPUB_INVALID_ARCHIVE into actionable codes)
// ---------------------------------------------------------------------------------------------

type DiagnosisCode =
  | 'EPUB_INVALID_ARCHIVE'
  | 'EPUB_DRM_UNSUPPORTED'
  | 'EPUB_EXPANSION_LIMIT'
  | 'EPUB_EMPTY_BOOK'
  | 'EPUB_NO_CHAPTERS'

interface Diagnosis {
  code: DiagnosisCode
  detail: string
}

function diagnosisFromReadError(error: unknown, fallbackDetail: string): Diagnosis {
  if (error instanceof ImportError) {
    if (error.code === 'EPUB_EXPANSION_LIMIT') {
      return { code: 'EPUB_EXPANSION_LIMIT', detail: error.detail ?? 'expansion_limit' }
    }
    if (error.code === 'EPUB_DRM_UNSUPPORTED') {
      return { code: 'EPUB_DRM_UNSUPPORTED', detail: error.detail ?? 'encrypted' }
    }
  }
  return { code: 'EPUB_INVALID_ARCHIVE', detail: fallbackDetail }
}

function hasVisibleDocumentText(document: string): boolean {
  const body = /<(?:[\w-]+:)?body\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?body>/iu.exec(document)?.[1] ?? document
  const stripped = body
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/giu, '')
    .replace(/<[^>]+>/gu, ' ')
  return decodeEntities(stripped, true).replace(/[\s\u00a0\u3000\u200b\ufeff]+/gu, '').length > 0
}

async function diagnoseEpubFailure(buffer: Buffer, limits: ParseLimits): Promise<Diagnosis> {
  if (buffer.length === 0) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'empty_file' }
  if (!isZipMagic(buffer)) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'not_zip' }
  let index: ZipIndex
  try {
    index = await openZipIndex(buffer, limits)
  } catch (error) {
    return diagnosisFromReadError(error, error instanceof ImportError ? (error.detail ?? 'corrupt_zip') : 'corrupt_zip')
  }
  try {
    if (index.duplicateEntries.length > 0) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'duplicate_entry' }
    if (!index.entries.has(CONTAINER_PATH)) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_container' }
    let container: string
    try {
      const containerBuffer = await index.readBuffer(CONTAINER_PATH, limits.maxArchiveEntryBytes)
      if (!containerBuffer) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_container' }
      container = decodeEpubText(containerBuffer)
    } catch (error) {
      return diagnosisFromReadError(error, 'invalid_container')
    }
    const packageRef = firstTagAttributes(container, 'rootfile')?.['full-path']
    if (!packageRef) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'invalid_container' }
    const packagePath = normalizeArchivePath(packageRef)
    if (!packagePath) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'invalid_package_path' }
    if (!index.entries.has(packagePath)) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_package' }
    let opfText: string
    try {
      const opfBuffer = await index.readBuffer(packagePath, limits.maxArchiveEntryBytes)
      if (!opfBuffer) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_package' }
      opfText = decodeEpubText(opfBuffer)
    } catch (error) {
      return diagnosisFromReadError(error, 'invalid_package')
    }
    if (!/<(?:[\w-]+:)?package\b/iu.test(opfText)) {
      return { code: 'EPUB_INVALID_ARCHIVE', detail: 'invalid_package' }
    }
    const packageDir = path.posix.dirname(packagePath)
    const opf = parseOpf(opfText, packageDir === '.' ? '' : packageDir)
    if (opf.spine.length === 0) return { code: 'EPUB_EMPTY_BOOK', detail: 'empty_spine' }

    let contentDocuments = 0
    let documentsWithText = 0
    for (const itemref of opf.spine) {
      if (itemref.linear.toLowerCase() === 'no') continue
      const item = opf.manifestById.get(itemref.idref)
      if (!item) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'broken_spine' }
      if (!isHtmlMediaType(item.mediaType)) continue
      if (tokens(item.properties).includes('nav')) continue
      if (!item.archivePath) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'invalid_href' }
      if (!index.entries.has(item.archivePath)) {
        return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_content_document' }
      }
      contentDocuments++
      let document: string
      try {
        const documentBuffer = await index.readBuffer(item.archivePath, limits.maxArchiveEntryBytes)
        if (!documentBuffer) return { code: 'EPUB_INVALID_ARCHIVE', detail: 'missing_content_document' }
        document = decodeEpubText(documentBuffer)
      } catch (error) {
        return diagnosisFromReadError(error, 'undecodable_document')
      }
      if (hasVisibleDocumentText(document)) documentsWithText++
    }
    if (contentDocuments === 0) return { code: 'EPUB_EMPTY_BOOK', detail: 'no_content_documents' }
    if (documentsWithText === 0) return { code: 'EPUB_NO_CHAPTERS', detail: 'no_readable_chapters' }
    return { code: 'EPUB_INVALID_ARCHIVE', detail: 'unsupported_archive' }
  } catch (error) {
    if (error instanceof ImportError && (error.code === 'EPUB_EXPANSION_LIMIT' || error.code === 'EPUB_DRM_UNSUPPORTED')) {
      return { code: error.code, detail: error.detail ?? 'archive_error' }
    }
    return { code: 'EPUB_INVALID_ARCHIVE', detail: 'invalid_archive' }
  } finally {
    index.close()
  }
}

// ---------------------------------------------------------------------------------------------
// Public extractEpub
// ---------------------------------------------------------------------------------------------

function effectiveText(chapter: UpstreamEpubChapter, decodeExtraEntities: boolean): { title: string; text: string } {
  const title = decodeExtraEntities ? decodeResidualEntities(chapter.title) : chapter.title
  const text = decodeExtraEntities ? decodeResidualEntities(chapter.content) : chapter.content
  return { title, text }
}

function buildChapters(
  rawChapters: UpstreamEpubChapter[],
  limits: ParseLimits,
  options: { splitEmbeddedHeadings: boolean; decodeExtraEntities: boolean },
): { chapters: ParsedChapter[]; duplicateNumbers: number[] } {
  const chapters: ParsedChapter[] = []
  const pushChapter = (number: number, title: string, text: string) => {
    if (chapters.length >= limits.maxChapters) {
      throw new ImportError('IMPORT_CHAPTER_COUNT_EXCEEDED', { detail: `max:${limits.maxChapters}` })
    }
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > limits.maxChapterBytes) {
      throw new ImportError('IMPORT_CHAPTER_TOO_LARGE', { detail: `bytes:${bytes},max:${limits.maxChapterBytes}` })
    }
    chapters.push({
      index: chapters.length + 1,
      number,
      title,
      text,
      wordCount: countDraftUnits(text),
    })
  }

  for (let position = 0; position < rawChapters.length; position++) {
    const { title, text } = effectiveText(rawChapters[position]!, options.decodeExtraEntities)
    if (options.splitEmbeddedHeadings && hasChapterHeadings(text, { headingMaxLength: limits.headingMaxLength })) {
      const remaining = limits.maxChapters - chapters.length
      if (remaining < 1) {
        throw new ImportError('IMPORT_CHAPTER_COUNT_EXCEEDED', { detail: `max:${limits.maxChapters}` })
      }
      const parts = splitChapters(text, {
        headingMaxLength: limits.headingMaxLength,
        maxChapters: remaining,
        maxChapterBytes: limits.maxChapterBytes,
      })
      for (const part of parts) {
        if (chapters.length >= limits.maxChapters) {
          throw new ImportError('IMPORT_CHAPTER_COUNT_EXCEEDED', { detail: `max:${limits.maxChapters}` })
        }
        chapters.push({
          index: chapters.length + 1,
          number: part.number,
          title: part.title,
          text: part.text,
          wordCount: part.wordCount,
        })
      }
      continue
    }
    pushChapter(position + 1, title, text)
  }

  const counts = new Map<number, number>()
  for (const chapter of chapters) counts.set(chapter.number, (counts.get(chapter.number) ?? 0) + 1)
  const duplicateNumbers = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([number]) => number)
    .sort((a, b) => a - b)
  return { chapters, duplicateNumbers }
}

/**
 * Extract an EPUB archive into ordered chapters plus metadata / TOC / cover.
 * Rejects with ImportError codes: EPUB_INVALID_ARCHIVE, EPUB_DRM_UNSUPPORTED, EPUB_EXPANSION_LIMIT,
 * EPUB_EMPTY_BOOK, EPUB_NO_CHAPTERS, IMPORT_FILE_TOO_LARGE, IMPORT_FILE_READ_FAILED, IMPORT_CHAPTER_*.
 */
export async function extractEpub(options: ExtractEpubOptions): Promise<EpubExtractionResult> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'options_must_be_object' })
  }
  const limits = resolveParseLimits(options.limits)
  const source = await readSource(
    { path: options.path, buffer: options.buffer as ByteInput | undefined, fileName: options.fileName },
    limits.maxFileBytes,
  )
  const buffer = source.buffer

  // 1. Upstream extraction is authoritative for chapters / DRM / expansion limits.
  let rawChapters: UpstreamEpubChapter[]
  try {
    rawChapters = await extractEpubChapters(buffer, {
      maxEntries: limits.maxArchiveEntries,
      maxEntryBytes: limits.maxArchiveEntryBytes,
      maxExtractedBytes: limits.maxArchiveExtractedBytes,
    })
  } catch (error) {
    if (error instanceof EpubExtractionError) {
      if (error.code === 'EPUB_DRM_UNSUPPORTED') {
        throw new ImportError('EPUB_DRM_UNSUPPORTED', { detail: 'encrypted_or_drm', cause: error })
      }
      if (error.code === 'EPUB_EXPANSION_LIMIT') {
        throw new ImportError('EPUB_EXPANSION_LIMIT', { detail: 'archive_limits', cause: error })
      }
      const diagnosis = await diagnoseEpubFailure(buffer, limits).catch((): Diagnosis => ({
        code: 'EPUB_INVALID_ARCHIVE',
        detail: 'unreadable',
      }))
      throw new ImportError(diagnosis.code, { detail: diagnosis.detail, cause: error })
    }
    throw error
  }

  // 2. Package info (metadata / TOC / cover). Failure here never discards successfully extracted chapters.
  const warnings: string[] = []
  let info: EpubPackageInfo
  try {
    info = await parseEpubPackageInfo(buffer, limits, {
      readCover: options.includeCover !== false,
      readToc: options.includeToc !== false,
    })
  } catch (error) {
    if (error instanceof ImportError && error.code === 'EPUB_EXPANSION_LIMIT') {
      // Same archive already passed upstream under the same limits; treat as non-fatal metadata warning.
      warnings.push('metadata_unavailable')
    } else {
      warnings.push('metadata_unavailable')
    }
    info = { metadata: emptyMetadata(), toc: [], cover: null, spineCount: rawChapters.length, warnings: [] }
  }
  warnings.push(...info.warnings)

  // 3. Map to public chapters (optional controller-style embedded heading split + entity touch-up).
  const { chapters, duplicateNumbers } = buildChapters(rawChapters, limits, {
    splitEmbeddedHeadings: options.splitEmbeddedHeadings !== false,
    decodeExtraEntities: options.decodeExtraEntities !== false,
  })
  if (chapters.length === 0) {
    throw new ImportError('EPUB_NO_CHAPTERS', { detail: 'no_readable_chapters' })
  }
  if (duplicateNumbers.length > 0) warnings.push('duplicate_chapter_numbers')

  let totalWords = 0
  let contentBytes = 0
  for (const chapter of chapters) {
    totalWords += chapter.wordCount
    contentBytes += Buffer.byteLength(chapter.text, 'utf8')
  }

  const metadata: EpubMetadata = { ...info.metadata }
  if (!metadata.title) {
    metadata.title = chapters[0]?.title || fileStem(source.fileName) || ''
  }
  const cover = info.cover

  return {
    format: 'epub',
    fileName: source.fileName,
    size: source.size,
    metadata,
    chapters,
    toc: info.toc,
    cover,
    chapterCount: chapters.length,
    spineCount: info.spineCount,
    totalWords,
    contentBytes,
    warnings,
  }
}
