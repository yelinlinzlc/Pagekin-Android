// Source loading, file-name normalization and format detection shared by extractEpub / parsePlainText /
// inspectFile.

import fs from 'node:fs/promises'
import { ImportError } from './errors'
import type { ByteInput, ImportFormat } from './types'

export function toBuffer(input: ByteInput): Buffer {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'buffer_expected' })
}

export function isByteInput(value: unknown): value is ByteInput {
  return Buffer.isBuffer(value) || value instanceof Uint8Array
}

/** Last path segment (handles both / and \ regardless of host platform). */
export function displayFileName(value: string | undefined | null): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.replace(/^.*[\\/]/u, '')
}

export function isZipMagic(buffer: Uint8Array): boolean {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) return false
  const third = buffer[2]
  const fourth = buffer[3]
  return (third === 0x03 && fourth === 0x04)
    || (third === 0x05 && fourth === 0x06)
    || (third === 0x07 && fourth === 0x08)
}

/**
 * Format decision mirrors upstream import-controller (`path.extname(...) === '.epub'` is the only thing that
 * selects EPUB parsing); `.md`/`.markdown` select markdown, everything else is plain text. When there is no
 * recognized extension, ZIP magic selects EPUB.
 */
export function detectFormat(fileName: string, buffer: Uint8Array): ImportFormat {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.epub')) return 'epub'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md'
  if (lower.endsWith('.txt') || lower.endsWith('.text')) return 'txt'
  return isZipMagic(buffer) ? 'epub' : 'txt'
}

export function formatFromName(fileName: string): ImportFormat {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.epub')) return 'epub'
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md'
  return 'txt'
}

export interface SourceInput {
  path?: string
  buffer?: ByteInput
  fileName?: string
}

export interface LoadedSource {
  buffer: Buffer
  /** Base file name (directory components stripped); empty string when unknown. */
  fileName: string
  size: number
}

/** Validate that an input object has a usable source (throws IMPORT_INVALID_INPUT otherwise). */
export function assertSourceShape(input: unknown, detailPrefix = ''): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: `${detailPrefix}input_must_be_object` })
  }
  const candidate = input as SourceInput
  if (candidate.buffer !== undefined) {
    if (!isByteInput(candidate.buffer)) {
      throw new ImportError('IMPORT_INVALID_INPUT', { detail: `${detailPrefix}buffer_must_be_buffer_or_uint8array` })
    }
    if (candidate.fileName !== undefined && typeof candidate.fileName !== 'string') {
      throw new ImportError('IMPORT_INVALID_INPUT', { detail: `${detailPrefix}fileName_must_be_string` })
    }
    return
  }
  if (typeof candidate.path !== 'string' || candidate.path.trim() === '') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: `${detailPrefix}path_or_buffer_required` })
  }
  if (candidate.fileName !== undefined && typeof candidate.fileName !== 'string') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: `${detailPrefix}fileName_must_be_string` })
  }
}

/** Load `{ path | buffer, fileName }` into a Buffer with a hard byte cap. Buffer wins when both are present. */
export async function readSource(input: SourceInput, maxBytes: number): Promise<LoadedSource> {
  assertSourceShape(input)
  const source = input as SourceInput
  const rawFileName = typeof source.fileName === 'string' && source.fileName.trim() !== ''
    ? source.fileName
    : (typeof source.path === 'string' ? source.path : '')
  const fileName = displayFileName(rawFileName)

  if (source.buffer !== undefined) {
    const buffer = toBuffer(source.buffer)
    if (buffer.length > maxBytes) {
      throw new ImportError('IMPORT_FILE_TOO_LARGE', { detail: `bytes:${buffer.length},max:${maxBytes}` })
    }
    return { buffer, fileName, size: buffer.length }
  }

  const filePath = source.path as string
  let stats
  try {
    stats = await fs.stat(filePath)
  } catch (error) {
    throw new ImportError('IMPORT_FILE_READ_FAILED', {
      detail: `stat:${(error as NodeJS.ErrnoException).code ?? 'error'}`,
      cause: error,
    })
  }
  if (!stats.isFile()) {
    throw new ImportError('IMPORT_FILE_READ_FAILED', { detail: 'not_a_file' })
  }
  if (stats.size > maxBytes) {
    throw new ImportError('IMPORT_FILE_TOO_LARGE', { detail: `bytes:${stats.size},max:${maxBytes}` })
  }
  let buffer: Buffer
  try {
    buffer = await fs.readFile(filePath)
  } catch (error) {
    throw new ImportError('IMPORT_FILE_READ_FAILED', {
      detail: `read:${(error as NodeJS.ErrnoException).code ?? 'error'}`,
      cause: error,
    })
  }
  if (buffer.length > maxBytes) {
    throw new ImportError('IMPORT_FILE_TOO_LARGE', { detail: `bytes:${buffer.length},max:${maxBytes}` })
  }
  return { buffer, fileName, size: buffer.length }
}
