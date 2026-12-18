// Read-only archive inspection (`inspectArchive` / `verifyArchive`).
//
// Reuses upstream `portable-project-format` manifest parser / path policy and mirrors the structural checks of
// upstream `extractPortableProjectArchive` without writing the payload to disk. With `verifyPayload: true` every
// payload is streamed and checked against the manifest SHA-256 and the ZIP CRC-32, which is exactly what upstream
// extraction verifies before installing a copy.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import * as yauzl from 'yauzl'
import Database from 'better-sqlite3'

import {
  DEFAULT_PORTABLE_ARCHIVE_LIMITS,
  parsePortableProjectManifest,
  portablePathKey,
  PORTABLE_PROJECT_FORMAT_VERSION,
  PORTABLE_SOURCE_SCHEMA_VERSION,
  type PortableArchiveLimits,
  type PortableEntryDisposition,
  type PortableProjectManifest,
} from '../../../../electron/services/portable-project-format'
import {
  PortableProjectArchiveError,
  type PortableProjectArchiveErrorCode,
} from '../../../../electron/services/portable-project-archive'
import { CANONICAL_PROJECT_DATABASE } from '../../../../src/shared/project-format'
import {
  parseHostPortableKnowledgeVectors,
  parsePortableKnowledgeSnapshot,
} from '@pagekin/host-knowledge'
import { PORTABLE_KNOWLEDGE_VECTORS_PATH } from './knowledge-adapter'

const MANIFEST_PATH = 'manifest.json'
const PORTABLE_KNOWLEDGE_SOURCE_PATH = 'portable-knowledge-source.json'
const PORTABLE_MANIFEST_MAX_BYTES = 16 * 1024 * 1024
const KNOWLEDGE_ENTRY_MAX_BYTES = 256 * 1024 * 1024
const COPY_CHUNK_BYTES = 1024 * 1024
const ZIP64_EXTRA = 0x0001
const UINT32_MAX = 0xffffffff
const UTF8_FLAG = 0x0800
const DATA_DESCRIPTOR_FLAG = 0x0008

interface CentralEntry {
  name: string
  entry: RawEntry
}

type RawEntry = yauzl.Entry & { fileName: Buffer; fileComment: Buffer }

function fail(code: PortableProjectArchiveErrorCode): never {
  throw new PortableProjectArchiveError(code)
}

function resolveLimits(input?: Partial<PortableArchiveLimits>): PortableArchiveLimits {
  const resolved = { ...DEFAULT_PORTABLE_ARCHIVE_LIMITS, ...input }
  if (Object.values(resolved).some(value => !Number.isSafeInteger(value) || value <= 0)) {
    fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
  }
  return resolved
}

const CRC_TABLE = new Uint32Array(256)
for (let index = 0; index < CRC_TABLE.length; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  CRC_TABLE[index] = value >>> 0
}

function updateCrc(crc: number, bytes: Buffer): number {
  let value = crc
  for (const byte of bytes) value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 0xff]!
  return value
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function normalizeRealPath(value: string): string {
  const normalized = path.normalize(value).replace(/^\\\\\?\\/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function sameFile(left: fs.BigIntStats, right: fs.BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs
}

function decodeEntryName(entry: RawEntry, maxPathBytes: number): string {
  if ((entry.generalPurposeBitFlag & UTF8_FLAG) === 0 || entry.fileName.length === 0
    || entry.fileName.length > maxPathBytes) fail('PORTABLE_ARCHIVE_INVALID')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(entry.fileName)
  } catch {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
}

function assertEntryMetadata(entry: RawEntry): void {
  if (entry.isEncrypted() || entry.compressionMethod !== 0
    || (entry.generalPurposeBitFlag & ~(UTF8_FLAG | DATA_DESCRIPTOR_FLAG)) !== 0
    || entry.fileComment.length !== 0 || entry.internalFileAttributes !== 0) {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
  const creator = entry.versionMadeBy >>> 8
  const unixType = (entry.externalFileAttributes >>> 16) & 0xf000
  if ((entry.externalFileAttributes & 0x10) !== 0 || (entry.externalFileAttributes & 0x400) !== 0
    || (creator === 3 && unixType !== 0x8000)) {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
  const expectedZip64Bytes = (entry.uncompressedSize >= UINT32_MAX ? 8 : 0)
    + (entry.compressedSize >= UINT32_MAX ? 8 : 0)
    + (entry.relativeOffsetOfLocalHeader >= UINT32_MAX ? 8 : 0)
  if (entry.versionNeededToExtract > 45 || entry.extraFields.length !== (expectedZip64Bytes ? 1 : 0)
    || (expectedZip64Bytes > 0 && (entry.extraFields[0]?.id !== ZIP64_EXTRA
      || entry.extraFields[0].data.length !== expectedZip64Bytes))) {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
}

/** Same random-access reader strategy as upstream `portable-project-archive.ts` (pins one file descriptor). */
class FileArchiveReader extends yauzl.RandomAccessReader {
  constructor(private readonly descriptor: number) {
    super()
  }

  _readStreamForRange(start: number, end: number): Readable {
    const descriptor = this.descriptor
    return Readable.from((async function* () {
      let position = start
      while (position < end) {
        const chunk = Buffer.allocUnsafe(Math.min(COPY_CHUNK_BYTES, end - position))
        const bytesRead = await new Promise<number>((resolve, reject) => {
          fs.read(descriptor, chunk, 0, chunk.length, position, (error, count) => error ? reject(error) : resolve(count))
        })
        if (bytesRead === 0) return
        position += bytesRead
        yield chunk.subarray(0, bytesRead)
      }
    })())
  }

  close(callback: (error: Error | null) => void): void {
    setImmediate(callback, null)
  }
}

function openZip(descriptor: number, size: number): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromRandomAccessReader(new FileArchiveReader(descriptor), size, {
      autoClose: false,
      lazyEntries: true,
      decodeStrings: false,
      validateEntrySizes: true,
    }, (error, zip) => error || !zip ? reject(error ?? new Error('missing zip')) : resolve(zip))
  })
}

function indexZip(zip: yauzl.ZipFile, limits: PortableArchiveLimits): Promise<CentralEntry[]> {
  return new Promise((resolve, reject) => {
    const indexed: CentralEntry[] = []
    let settled = false
    const failIndex = (error: unknown) => {
      if (settled) return
      settled = true
      try { zip.close() } catch { /* ignore */ }
      reject(error)
    }
    zip.once('error', () => failIndex(new PortableProjectArchiveError('PORTABLE_ARCHIVE_INVALID')))
    zip.on('entry', raw => {
      try {
        if (indexed.length >= limits.maxEntries + 1) fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
        const entry = raw as RawEntry
        assertEntryMetadata(entry)
        const name = decodeEntryName(entry, limits.maxPathBytes)
        if (name.endsWith('/')) fail('PORTABLE_ARCHIVE_INVALID')
        indexed.push({ name, entry })
        zip.readEntry()
      } catch (error) {
        failIndex(error)
      }
    })
    zip.once('end', () => {
      if (settled) return
      settled = true
      resolve(indexed)
    })
    zip.readEntry()
  })
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => error || !stream
      ? reject(new PortableProjectArchiveError('PORTABLE_ARCHIVE_INVALID')) : resolve(stream))
  })
}

async function readEntryBytes(
  zip: yauzl.ZipFile,
  entry: RawEntry,
  limits: PortableArchiveLimits,
  maxBytes = PORTABLE_MANIFEST_MAX_BYTES,
): Promise<Buffer> {
  const cap = Math.min(limits.maxEntryBytes, maxBytes)
  if (entry.uncompressedSize > cap) {
    fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
  }
  const stream = await openEntry(zip, entry)
  const chunks: Buffer[] = []
  let bytesRead = 0
  let crc = 0xffffffff
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
    bytesRead += chunk.length
    if (bytesRead > entry.uncompressedSize || bytesRead > cap) {
      stream.destroy()
      fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
    }
    crc = updateCrc(crc, chunk)
    chunks.push(chunk)
  }
  if (bytesRead !== entry.uncompressedSize || ((crc ^ 0xffffffff) >>> 0) !== entry.crc32) {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
  return Buffer.concat(chunks, bytesRead)
}

async function verifyPayloadEntry(
  zip: yauzl.ZipFile,
  item: CentralEntry,
  expected: PortableProjectManifest['entries'][number],
): Promise<void> {
  const stream = await openEntry(zip, item.entry)
  const digest = createHash('sha256')
  let checksum = 0xffffffff
  let written = 0
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
    written += chunk.length
    if (written > expected.byteSize) {
      stream.destroy()
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    digest.update(chunk)
    checksum = updateCrc(checksum, chunk)
  }
  if (written !== expected.byteSize || digest.digest('hex') !== expected.sha256
    || ((checksum ^ 0xffffffff) >>> 0) !== item.entry.crc32) {
    fail('PORTABLE_ARCHIVE_INVALID')
  }
}

function writeAllSync(descriptor: number, bytes: Buffer): void {
  let offset = 0
  while (offset < bytes.length) {
    const written = fs.writeSync(descriptor, bytes, offset, bytes.length - offset)
    if (written <= 0) throw new Error('WRITE_FAILED')
    offset += written
  }
}

async function readProjectNameFromEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<string | null> {
  const tempFile = path.join(os.tmpdir(), `pagekin-archive-inspect-${randomUUID()}.db`)
  try {
    const stream = await openEntry(zip, entry)
    const descriptor = fs.openSync(tempFile, 'wx', 0o600)
    try {
      for await (const value of stream) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
        writeAllSync(descriptor, chunk)
      }
      fs.fsyncSync(descriptor)
    } finally {
      fs.closeSync(descriptor)
    }
    const database = new (Database as unknown as new (file: string, options?: Record<string, unknown>) => {
      prepare(sql: string): { get(...params: unknown[]): unknown }
      close(): void
    })(tempFile, { readonly: true, fileMustExist: true })
    try {
      const row = database.prepare("SELECT project_name FROM project_core WHERE id = 'main'").get() as
        { project_name?: unknown } | undefined
      const name = typeof row?.project_name === 'string' ? row.project_name.trim() : ''
      return name || null
    } finally {
      database.close()
    }
  } catch {
    return null
  } finally {
    try { fs.unlinkSync(tempFile) } catch { /* ignore */ }
  }
}

async function hashFileStream(file: string): Promise<string> {
  const digest = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk as Buffer)
  return digest.digest('hex')
}

function emptyKnowledgeInspection(present = false): ArchiveKnowledgeInspection {
  return {
    present,
    valid: true,
    error: null,
    documentCount: 0,
    chunkCount: 0,
    hasVectors: false,
    vectorChunkCount: 0,
    embeddingSpace: null,
    vectorState: 'none',
  }
}

async function inspectKnowledgeEntries(
  zip: yauzl.ZipFile,
  limits: PortableArchiveLimits,
  knowledgeItem: { item: CentralEntry; expected: PortableProjectManifest['entries'][number] } | undefined,
  vectorsItem: { item: CentralEntry; expected: PortableProjectManifest['entries'][number] } | undefined,
  knowledgeLookalikePath: boolean,
): Promise<ArchiveKnowledgeInspection> {
  if (!knowledgeItem) {
    if (knowledgeLookalikePath) return { ...emptyKnowledgeInspection(true), valid: false, error: 'PORTABLE_RESTORE_INVALID' }
    return emptyKnowledgeInspection(false)
  }
  if (knowledgeItem.expected.disposition !== 'knowledge-source') {
    return { ...emptyKnowledgeInspection(true), valid: false, error: 'PORTABLE_RESTORE_INVALID' }
  }
  let snapshot: ReturnType<typeof parsePortableKnowledgeSnapshot>
  try {
    const bytes = await readEntryBytes(zip, knowledgeItem.item.entry, limits, KNOWLEDGE_ENTRY_MAX_BYTES)
    snapshot = parsePortableKnowledgeSnapshot(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  } catch (error) {
    if (error instanceof PortableProjectArchiveError) throw error
    return { ...emptyKnowledgeInspection(true), valid: false, error: 'PORTABLE_KNOWLEDGE_INVALID' }
  }
  const documentCount = snapshot.documents.length
  const chunkCount = snapshot.documents.reduce((sum, document) => sum + document.chunks.length, 0)
  let valid = true
  let errorCode: string | null = null
  let hasVectors = false
  let vectorChunkCount = 0
  let embeddingSpace: ArchiveKnowledgeInspection['embeddingSpace'] = null
  if (vectorsItem) {
    try {
      const bytes = await readEntryBytes(zip, vectorsItem.item.entry, limits, KNOWLEDGE_ENTRY_MAX_BYTES)
      const parsed = parseHostPortableKnowledgeVectors(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
        snapshot,
      )
      vectorChunkCount = parsed.documents.reduce((sum, document) => sum + document.vectors.length, 0)
      hasVectors = parsed.embeddingSpace !== null && vectorChunkCount > 0
      embeddingSpace = parsed.embeddingSpace
    } catch (error) {
      if (error instanceof PortableProjectArchiveError) throw error
      valid = false
      errorCode = 'PORTABLE_KNOWLEDGE_VECTORS_INVALID'
      hasVectors = false
      vectorChunkCount = 0
      embeddingSpace = null
    }
  }
  return {
    present: true,
    valid,
    error: errorCode,
    documentCount,
    chunkCount,
    hasVectors,
    vectorChunkCount,
    embeddingSpace,
    vectorState: documentCount === 0
      ? 'none'
      : hasVectors ? (vectorChunkCount === chunkCount ? 'ready' : 'partial') : 'vectorless',
  }
}

export interface InspectArchiveOptions {
  limits?: Partial<PortableArchiveLimits>
  /** Stream every payload and verify SHA-256 + CRC-32 + size against the manifest (default false). */
  verifyPayload?: boolean
  /** Best-effort read of `project_core.project_name` from the archived `project.db` (default true). */
  includeProjectName?: boolean
}

export interface InspectedArchiveEntry {
  path: string
  byteSize: number
  compressedSize: number
  sha256: string
  disposition: PortableEntryDisposition
  payloadVerified: boolean
}

export interface ArchiveKnowledgeInspection {
  /** True when the archive contains a `portable-knowledge-source.json` entry (Android exports always do; old desktop fixtures may not). */
  present: boolean
  /** False when the knowledge snapshot (or its optional vector sidecar) is malformed; restore rejects these with `PORTABLE_RESTORE_INVALID`. */
  valid: boolean
  error: string | null
  documentCount: number
  chunkCount: number
  /** True when the optional `temp/portable-knowledge-vectors.json` sidecar carries at least one reusable vector. */
  hasVectors: boolean
  vectorChunkCount: number
  embeddingSpace: {
    modelFingerprint: string
    distanceMetric: string
    vectorDimension: number
    modelName: string
  } | null
  /**
   * `ready` = every chunk has a vector in the sidecar (restore reuses them when the model/dimension matches);
   * `partial` = only some chunks have vectors (restore imports text-only/pending for a coherent rebuild);
   * `vectorless` = documents without vectors (desktop text-only snapshot / rebuild pending); `none` = no documents.
   */
  vectorState: 'ready' | 'partial' | 'vectorless' | 'none'
}

export interface ArchiveInspection {
  archivePath: string
  archiveByteSize: number
  archiveSha256: string
  manifestSha256: string
  formatVersion: number
  sourceSchemaVersion: number
  /** True when the archive schema is the current upstream export schema (13). Older ones are upgraded on restore. */
  currentSourceSchema: boolean
  originProjectId: string
  snapshotGeneration: string
  createdAt: string
  declaredUncompressedBytes: number
  declaredCompressedBytes: number
  entries: InspectedArchiveEntry[]
  semanticCounts: Readonly<Record<string, number>>
  omittedItems: PortableProjectManifest['omittedItems']
  transferReceiptIds: readonly string[]
  historyProjectionIds: readonly string[]
  projectName: string | null
  knowledge: ArchiveKnowledgeInspection
  payloadVerified: boolean
  elapsedMs: number
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Reads and structurally validates a portable project archive without extracting it.
 * Throws `PortableProjectArchiveError` (`PORTABLE_ARCHIVE_INVALID` / `_LIMIT_EXCEEDED` / `_SOURCE_UNSAFE` /
 * `_SOURCE_CHANGED`), or an `ENOENT`-coded `PORTABLE_RESTORE_ARCHIVE_MISSING` error when the file does not exist.
 */
export async function inspectArchive(archivePath: string, options: InspectArchiveOptions = {}): Promise<ArchiveInspection> {
  const startedAt = performance.now()
  if (typeof archivePath !== 'string' || !archivePath.trim()) {
    throw Object.assign(new Error('PORTABLE_RESTORE_ARCHIVE_MISSING'), { code: 'PORTABLE_RESTORE_ARCHIVE_MISSING' })
  }
  const limits = resolveLimits(options.limits)
  const absolute = path.resolve(archivePath)

  let before: fs.BigIntStats
  try {
    before = fs.lstatSync(absolute, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw Object.assign(new Error('PORTABLE_RESTORE_ARCHIVE_MISSING'), {
        code: 'PORTABLE_RESTORE_ARCHIVE_MISSING',
        path: absolute,
      })
    }
    fail('PORTABLE_ARCHIVE_SOURCE_UNSAFE')
  }
  if (!before.isFile() || before.isSymbolicLink()
    || normalizeRealPath(fs.realpathSync.native(absolute)) !== normalizeRealPath(absolute)) {
    fail('PORTABLE_ARCHIVE_SOURCE_UNSAFE')
  }

  const payloadVerified = options.verifyPayload === true
  const includeProjectName = options.includeProjectName !== false
  const descriptor = fs.openSync(absolute, 'r')
  let zip: yauzl.ZipFile | undefined
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true })
    if (!sameFile(before, opened)) fail('PORTABLE_ARCHIVE_SOURCE_CHANGED')
    try {
      zip = await openZip(descriptor, Number(opened.size))
    } catch (error) {
      if (error instanceof PortableProjectArchiveError) throw error
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    if (zip.entryCount === 0 || zip.entryCount > limits.maxEntries + 1
      || (Buffer.isBuffer(zip.comment) ? zip.comment.length !== 0 : zip.comment !== '')) {
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    const indexed = await indexZip(zip, limits)
    if (indexed.length !== zip.entryCount || indexed[0]?.name !== MANIFEST_PATH
      || indexed.slice(1).some(item => item.name === MANIFEST_PATH)) fail('PORTABLE_ARCHIVE_INVALID')

    const pathKeys = new Set<string>()
    let compressedBytes = 0
    let uncompressedBytes = 0
    for (const item of indexed.slice(1)) {
      const key = portablePathKey(item.name, limits.maxPathBytes)
      if (key === MANIFEST_PATH || pathKeys.has(key)) fail('PORTABLE_ARCHIVE_INVALID')
      pathKeys.add(key)
      if (item.entry.uncompressedSize > limits.maxEntryBytes
        || item.entry.compressedSize > limits.maxDeclaredCompressedBytes
        || item.entry.uncompressedSize / Math.max(1, item.entry.compressedSize) > limits.maxCompressionRatio) {
        fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
      }
      uncompressedBytes += item.entry.uncompressedSize
      compressedBytes += item.entry.compressedSize
      if (!Number.isSafeInteger(uncompressedBytes) || uncompressedBytes > limits.maxTotalBytes
        || !Number.isSafeInteger(compressedBytes) || compressedBytes > limits.maxDeclaredCompressedBytes) {
        fail('PORTABLE_ARCHIVE_LIMIT_EXCEEDED')
      }
    }

    const manifestBytes = await readEntryBytes(zip, indexed[0]!.entry, limits)
    let decoded: string
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)
    } catch {
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    let manifestValue: unknown
    try {
      manifestValue = JSON.parse(decoded)
    } catch {
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    let manifest: PortableProjectManifest
    try {
      manifest = parsePortableProjectManifest(manifestValue, limits)
    } catch (error) {
      // Same mapping as upstream extractPortableProjectArchive: only a newer/unsupported format/schema keeps its
      // dedicated code, everything else is an invalid archive.
      if (error instanceof Error && error.message === 'PORTABLE_SCHEMA_UNSUPPORTED') {
        fail('PORTABLE_SCHEMA_UNSUPPORTED')
      }
      fail('PORTABLE_ARCHIVE_INVALID')
    }
    if (manifest.declaredUncompressedBytes !== uncompressedBytes
      || manifest.declaredCompressedBytes !== compressedBytes
      || manifest.entries.length !== indexed.length - 1) fail('PORTABLE_ARCHIVE_INVALID')

    const payloads = indexed.slice(1)
    const entries: InspectedArchiveEntry[] = []
    let databaseEntry: yauzl.Entry | undefined
    let knowledgeItem: { item: CentralEntry; expected: PortableProjectManifest['entries'][number] } | undefined
    let vectorsItem: { item: CentralEntry; expected: PortableProjectManifest['entries'][number] } | undefined
    let knowledgeLookalikePath = false
    for (const [index, item] of payloads.entries()) {
      const expected = manifest.entries[index]
      if (!expected || expected.path !== item.name || expected.byteSize !== item.entry.uncompressedSize) {
        fail('PORTABLE_ARCHIVE_INVALID')
      }
      if (portablePathKey(expected.path) === portablePathKey(CANONICAL_PROJECT_DATABASE)) {
        databaseEntry = item.entry
      }
      if (expected.path === PORTABLE_KNOWLEDGE_SOURCE_PATH) {
        knowledgeItem = { item, expected }
      } else if (portablePathKey(expected.path) === portablePathKey(PORTABLE_KNOWLEDGE_SOURCE_PATH)) {
        knowledgeLookalikePath = true
      }
      if (expected.path === PORTABLE_KNOWLEDGE_VECTORS_PATH) {
        vectorsItem = { item, expected }
      }
      if (payloadVerified) await verifyPayloadEntry(zip, item, expected)
      entries.push({
        path: expected.path,
        byteSize: expected.byteSize,
        compressedSize: item.entry.compressedSize,
        sha256: expected.sha256,
        disposition: expected.disposition,
        payloadVerified,
      })
    }

    const knowledge = await inspectKnowledgeEntries(zip, limits, knowledgeItem, vectorsItem, knowledgeLookalikePath)

    const projectName = includeProjectName && databaseEntry
      ? await readProjectNameFromEntry(zip, databaseEntry)
      : null

    const after = fs.fstatSync(descriptor, { bigint: true })
    const afterPath = fs.lstatSync(absolute, { bigint: true })
    if (!sameFile(before, after) || !sameFile(before, afterPath)) fail('PORTABLE_ARCHIVE_SOURCE_CHANGED')
    const archiveSha256 = await hashFileStream(absolute)
    const finalPath = fs.lstatSync(absolute, { bigint: true })
    if (!sameFile(before, finalPath)) fail('PORTABLE_ARCHIVE_SOURCE_CHANGED')

    return {
      archivePath: absolute,
      archiveByteSize: Number(before.size),
      archiveSha256,
      manifestSha256: sha256Hex(manifestBytes),
      formatVersion: manifest.formatVersion ?? PORTABLE_PROJECT_FORMAT_VERSION,
      sourceSchemaVersion: manifest.sourceSchemaVersion,
      currentSourceSchema: manifest.sourceSchemaVersion === PORTABLE_SOURCE_SCHEMA_VERSION,
      originProjectId: manifest.originProjectId,
      snapshotGeneration: manifest.snapshotGeneration,
      createdAt: manifest.createdAt,
      declaredUncompressedBytes: manifest.declaredUncompressedBytes,
      declaredCompressedBytes: manifest.declaredCompressedBytes,
      entries,
      semanticCounts: manifest.semanticCounts,
      omittedItems: manifest.omittedItems,
      transferReceiptIds: manifest.transferReceiptIds,
      historyProjectionIds: manifest.historyProjectionIds,
      projectName,
      knowledge,
      payloadVerified,
      elapsedMs: roundMs(performance.now() - startedAt),
    }
  } catch (error) {
    if (error instanceof PortableProjectArchiveError) throw error
    if (error instanceof Error && error.message === 'PORTABLE_SCHEMA_UNSUPPORTED') {
      throw new PortableProjectArchiveError('PORTABLE_SCHEMA_UNSUPPORTED')
    }
    if (['EACCES', 'EPERM', 'ENOSPC', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw new PortableProjectArchiveError('PORTABLE_ARCHIVE_TARGET_UNWRITABLE')
    }
    throw new PortableProjectArchiveError('PORTABLE_ARCHIVE_INVALID')
  } finally {
    try { zip?.close() } catch { /* ignore */ }
    try { fs.closeSync(descriptor) } catch { /* ignore */ }
  }
}

/** Full validation: structural inspection + payload SHA-256 / CRC-32 / size verification against the manifest. */
export async function verifyArchive(
  archivePath: string,
  options: Omit<InspectArchiveOptions, 'verifyPayload'> = {},
): Promise<ArchiveInspection> {
  return inspectArchive(archivePath, { ...options, verifyPayload: true })
}

/** Best-effort project name lookup from an archive; never throws. */
export async function readArchiveProjectName(archivePath: string): Promise<string | null> {
  try {
    const inspection = await inspectArchive(archivePath, { includeProjectName: true, verifyPayload: false })
    return inspection.projectName
  } catch {
    return null
  }
}
