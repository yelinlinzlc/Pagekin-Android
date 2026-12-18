// Text encoding detection & tolerant decoding for plain TXT / MD import sources.
// Uses only Node's built-in TextDecoder (full-ICU supports gb18030 / gbk / big5 / shift_jis / euc-kr).
// Upstream `windowsSafeFileSystem.readText` is strict UTF-8 only and rejects GBK files with
// SECURE_FS_INVALID_TEXT; this module adds BOM handling, UTF-16 without BOM sniffing, GB18030 fallback and a
// lossy UTF-8 fallback that never throws on bad bytes.

import { ImportError } from './errors'
import type { ByteInput, TextEncodingInfo } from './types'

export interface DecodeTextResult {
  text: string
  encoding: TextEncodingInfo
}

export interface DecodeTextOptions {
  /** Force an encoding, or leave undefined / 'auto' for detection. */
  encoding?: string
}

function toBuffer(input: ByteInput): Buffer {
  if (Buffer.isBuffer(input)) return input
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'buffer_expected' })
}

function createDecoder(encoding: string, fatal: boolean): TextDecoder | null {
  try {
    return new TextDecoder(encoding, { fatal })
  } catch {
    return null
  }
}

type BomInfo = {
  name: 'utf-8' | 'utf-16le' | 'utf-16be' | 'utf-32le' | 'utf-32be'
  length: number
}

function detectBom(bytes: Buffer): BomInfo | null {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) {
      return { name: 'utf-32be', length: 4 }
    }
    if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00) {
      return { name: 'utf-32le', length: 4 }
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { name: 'utf-8', length: 3 }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { name: 'utf-16le', length: 2 }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { name: 'utf-16be', length: 2 }
  }
  return null
}

function countReplacements(text: string): number {
  let count = 0
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 0xfffd) count++
  }
  return count
}

function stripLeadingBom(text: string): string {
  let index = 0
  while (index < text.length && text.charCodeAt(index) === 0xfeff) index++
  return index === 0 ? text : text.slice(index)
}

/** Loose plausibility check used to accept a GB18030 decode candidate instead of mis-decoding binary data. */
function isPlausibleDecodedText(text: string): boolean {
  if (text.length === 0) return true
  let bad = 0
  let total = 0
  for (const char of text) {
    total++
    const cp = char.codePointAt(0)!
    if (cp === 0xfffd) { bad++; continue }
    if (cp < 0x20 && char !== '\n' && char !== '\r' && char !== '\t' && char !== '\f') { bad++; continue }
    if (cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) { bad++; continue }
    if (cp >= 0xe000 && cp <= 0xf8ff) { bad++; continue }
  }
  return total > 0 && bad / total <= 0.05
}

function sniffUtf16WithoutBom(bytes: Buffer): 'utf-16le' | 'utf-16be' | null {
  const length = Math.min(bytes.length, 4096)
  if (length < 4) return null
  const pairs = Math.floor(length / 2)
  let evenZero = 0
  let oddZero = 0
  for (let offset = 0; offset + 1 < length; offset += 2) {
    if (bytes[offset] === 0) evenZero++
    if (bytes[offset + 1] === 0) oddZero++
  }
  const threshold = Math.max(2, Math.floor(pairs * 0.3))
  const tolerance = Math.floor(pairs * 0.05)
  if (oddZero >= threshold && evenZero <= tolerance) return 'utf-16le'
  if (evenZero >= threshold && oddZero <= tolerance) return 'utf-16be'
  return null
}

function normalizeForcedEncoding(value: string): string {
  const normalized = value.trim().toLowerCase()
  switch (normalized) {
    case '': throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'empty_encoding' })
    case 'utf8':
    case 'utf-8':
      return 'utf-8'
    case 'utf16':
    case 'utf-16':
    case 'utf16le':
    case 'utf-16le':
    case 'ucs2':
    case 'ucs-2':
      return 'utf-16le'
    case 'utf16be':
    case 'utf-16be':
      return 'utf-16be'
    case 'gbk':
    case 'gb2312':
    case 'gb-2312':
    case 'gb18030':
    case 'gb-18030':
    case 'cp936':
      return 'gb18030'
    case 'big5':
    case 'big5-hkscs':
      return 'big5'
    case 'shift-jis':
    case 'shift_jis':
    case 'sjis':
      return 'shift_jis'
    case 'euckr':
    case 'euc-kr':
      return 'euc-kr'
    default:
      return normalized
  }
}

function decodeStrictThenLossy(
  bytes: Buffer,
  encoding: string,
): { text: string; lossy: boolean; replacements: number; canonical: string } | null {
  const fatalDecoder = createDecoder(encoding, true)
  const lossyDecoder = createDecoder(encoding, false)
  if (!fatalDecoder || !lossyDecoder) return null
  const canonical = fatalDecoder.encoding
  try {
    const text = stripLeadingBom(fatalDecoder.decode(bytes))
    return { text, lossy: false, replacements: 0, canonical }
  } catch {
    const text = stripLeadingBom(lossyDecoder.decode(bytes))
    const replacements = countReplacements(text)
    return { text, lossy: replacements > 0, replacements, canonical }
  }
}

function info(
  encoding: string,
  bom: TextEncodingInfo['bom'],
  source: TextEncodingInfo['source'],
  lossy: boolean,
  replacementCharacters: number,
): TextEncodingInfo {
  return { encoding, bom, source, lossy, replacementCharacters }
}

/**
 * Detect encoding of `input` and decode it. Never throws on malformed bytes; throws
 * TEXT_ENCODING_UNSUPPORTED only for unsupported forced encodings or UTF-32 BOM input (both explicit).
 */
export function decodeText(input: ByteInput, options: DecodeTextOptions = {}): DecodeTextResult {
  const bytes = toBuffer(input)
  const requested = options.encoding?.trim()
  if (options.encoding !== undefined && requested === '') {
    throw new ImportError('IMPORT_INVALID_INPUT', { detail: 'empty_encoding' })
  }
  const forced = requested !== undefined && requested.toLowerCase() !== 'auto'

  if (forced) {
    const normalized = normalizeForcedEncoding(requested)
    const bom = detectBom(bytes)
    let payload = bytes
    let bomName: TextEncodingInfo['bom'] = null
    if (bom) {
      if (bom.name === 'utf-32le' || bom.name === 'utf-32be') {
        throw new ImportError('TEXT_ENCODING_UNSUPPORTED', { detail: `bom:${bom.name}` })
      }
      if (bom.name === normalized) {
        payload = bytes.subarray(bom.length)
        bomName = bom.name
      }
    }
    const decoder = createDecoder(normalized, false)
    if (!decoder) {
      throw new ImportError('TEXT_ENCODING_UNSUPPORTED', { detail: `encoding:${requested}` })
    }
    const text = stripLeadingBom(decoder.decode(payload))
    const replacements = countReplacements(text)
    return {
      text,
      encoding: info(decoder.encoding, bomName, 'forced', replacements > 0, replacements),
    }
  }

  if (bytes.length === 0) {
    return { text: '', encoding: info('utf-8', null, 'utf8-valid', false, 0) }
  }

  const bom = detectBom(bytes)
  if (bom) {
    if (bom.name === 'utf-32le' || bom.name === 'utf-32be') {
      throw new ImportError('TEXT_ENCODING_UNSUPPORTED', { detail: `bom:${bom.name}` })
    }
    const decoded = decodeStrictThenLossy(bytes.subarray(bom.length), bom.name)
    if (decoded) {
      return {
        text: decoded.text,
        encoding: info(decoded.canonical, bom.name, 'bom', decoded.lossy, decoded.replacements),
      }
    }
  }

  const utf16 = bom ? null : sniffUtf16WithoutBom(bytes)
  if (utf16) {
    const decoded = decodeStrictThenLossy(bytes, utf16)
    if (decoded && !decoded.lossy) {
      return {
        text: decoded.text,
        encoding: info(decoded.canonical, null, 'utf16-heuristic', false, 0),
      }
    }
  }

  const utf8Fatal = createDecoder('utf-8', true)
  if (utf8Fatal) {
    try {
      const text = stripLeadingBom(utf8Fatal.decode(bytes))
      return { text, encoding: info('utf-8', null, 'utf8-valid', false, 0) }
    } catch {
      // Not valid UTF-8: compare lossy UTF-8 against GB18030 next.
    }
  }

  const utf8Lossy = createDecoder('utf-8', false)
  if (!utf8Lossy) {
    throw new ImportError('TEXT_ENCODING_UNSUPPORTED', { detail: 'decoder:utf-8' })
  }
  const utf8LossyText = stripLeadingBom(utf8Lossy.decode(bytes))
  const utf8Replacements = countReplacements(utf8LossyText)
  const utf8Ratio = utf8Replacements / Math.max(1, utf8LossyText.length)

  const gbDecoder = createDecoder('gb18030', false)
  if (gbDecoder && utf8Replacements > 0) {
    const candidate = stripLeadingBom(gbDecoder.decode(bytes))
    const gbReplacements = countReplacements(candidate)
    if (isPlausibleDecodedText(candidate)) {
      // GBK/GB18030 text usually produces dense U+FFFD when mis-read as UTF-8 (each double-byte sequence fails).
      // UTF-8 text with a few bad bytes produces sparse replacements, so it is kept as UTF-8 lossy instead of being
      // garbled into GB18030 mojibake.
      const gbExplainsBytes = gbReplacements === 0
        ? (utf8Ratio >= 0.2 || (utf8Replacements >= 3 && utf8Ratio >= 0.01))
        : (utf8Ratio >= 0.2 && gbReplacements <= Math.max(1, Math.floor(utf8Replacements / 4)))
      if (gbExplainsBytes) {
        return {
          text: candidate,
          encoding: info(gbDecoder.encoding, null, 'gb18030-heuristic', gbReplacements > 0, gbReplacements),
        }
      }
    }
  }

  return {
    text: utf8LossyText,
    encoding: info('utf-8', null, 'utf8-lossy', true, utf8Replacements),
  }
}

/** Encoding probe without returning the text (still decodes internally). */
export function detectTextEncoding(input: ByteInput, options: DecodeTextOptions = {}): TextEncodingInfo {
  return decodeText(input, options).encoding
}
