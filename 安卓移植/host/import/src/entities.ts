// XML/HTML helpers shared by the EPUB information parser (metadata / TOC / cover / diagnostics).
// The upstream epub-extraction-service keeps its own private copies; this module adds the extra named HTML
// entities that upstream leaves literal (`&mdash;` -> `—`) and small regex-based attribute/element readers.

const BASIC_NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
}

/** HTML named entities that upstream `decodeEntities` does not know. Basics are intentionally excluded. */
const EXTRA_NAMED: Readonly<Record<string, string>> = {
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  ldquo: '\u201C',
  rdquo: '\u201D',
  lsquo: '\u2018',
  rsquo: '\u2019',
  laquo: '\u00AB',
  raquo: '\u00BB',
  bull: '\u2022',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  times: '\u00D7',
  divide: '\u00F7',
  deg: '\u00B0',
  plusmn: '\u00B1',
  frac12: '\u00BD',
  frac14: '\u00BC',
  frac34: '\u00BE',
  sup1: '\u00B9',
  sup2: '\u00B2',
  sup3: '\u00B3',
  sect: '\u00A7',
  para: '\u00B6',
  dagger: '\u2020',
  Dagger: '\u2021',
  larr: '\u2190',
  rarr: '\u2192',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  hearts: '\u2665',
  spades: '\u2660',
  clubs: '\u2663',
  diams: '\u2666',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '\u200C',
  zwj: '\u200D',
  shy: '',
  alpha: '\u03B1',
  beta: '\u03B2',
  gamma: '\u03B3',
  delta: '\u03B4',
  epsilon: '\u03B5',
  zeta: '\u03B6',
  eta: '\u03B7',
  theta: '\u03B8',
  iota: '\u03B9',
  kappa: '\u03BA',
  lambda: '\u03BB',
  mu: '\u03BC',
  nu: '\u03BD',
  xi: '\u03BE',
  omicron: '\u03BF',
  pi: '\u03C0',
  rho: '\u03C1',
  sigma: '\u03C3',
  tau: '\u03C4',
  upsilon: '\u03C5',
  phi: '\u03C6',
  chi: '\u03C7',
  psi: '\u03C8',
  omega: '\u03C9',
  Omega: '\u03A9',
  Delta: '\u0394',
  Sigma: '\u03A3',
  Pi: '\u03A0',
}

const EXTRA_NAMED_LOWER: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(EXTRA_NAMED).map(([name, value]) => [name.toLowerCase(), value]),
)

function decodeEntityBody(body: string, includeExtra: boolean): string | null {
  if (body[0] !== '#') {
    const lower = body.toLowerCase()
    if (lower in BASIC_NAMED) return BASIC_NAMED[lower]!
    if (includeExtra) {
      const extra = EXTRA_NAMED[body] ?? EXTRA_NAMED_LOWER[lower]
      if (extra !== undefined) return extra
    }
    return null
  }
  const hexadecimal = body[1]?.toLowerCase() === 'x'
  const codePoint = Number.parseInt(body.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10)
  if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return null
  if (codePoint === 0) return '\uFFFD'
  try {
    return String.fromCodePoint(codePoint)
  } catch {
    return null
  }
}

/** Decode numeric entities, the five XML basics plus nbsp, and (optionally) the extra HTML named entities. */
export function decodeEntities(value: string, includeExtra = true): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity, body: string) => {
    const decoded = decodeEntityBody(body, includeExtra)
    return decoded ?? entity
  })
}

/**
 * Decode only the extra named entities upstream leaves behind (never numeric or the basic five, so a literal
 * `&amp;mdash;` that upstream turned into `&mdash;` is still decoded, matching normal XHTML intent).
 */
export function decodeResidualEntities(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(/&([a-z][a-z0-9]*);/giu, (entity, body: string) => {
    const extra = EXTRA_NAMED[body] ?? EXTRA_NAMED_LOWER[body.toLowerCase()]
    return extra ?? entity
  })
}

const BLOCK_TAGS = /<\/?(?:p|div|br|li|h[1-6]|tr|td|th|blockquote|section|article)\b[^>]*>/giu

function stripMarkupTags(value: string): string {
  return value
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/giu, ' ')
    .replace(BLOCK_TAGS, ' ')
    .replace(/<[^>]+>/gu, '')
}

/**
 * Strip comments, script/style blocks and tags, decode entities, collapse whitespace.
 * Escaped HTML inside metadata (e.g. `<dc:description>&lt;p&gt;…&lt;/p&gt;</dc:description>`) is stripped
 * after entity decoding as well.
 */
export function markupToText(markup: string, includeExtra = true): string {
  let text = decodeEntities(stripMarkupTags(markup), includeExtra)
  if (/<\/?[a-z][^>]*>/iu.test(text)) {
    text = decodeEntities(stripMarkupTags(text), includeExtra)
  }
  return text.replace(/\s+/gu, ' ').trim()
}

/** Same attribute regex as upstream `attributes()`. */
export function parseAttributes(source: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const match of source.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gu)) {
    result[match[1]!.toLowerCase()] = decodeEntities(match[3]!)
  }
  return result
}

export function firstTagAttributes(xml: string, localName: string): Record<string, string> | null {
  const expression = new RegExp(`<(?:[\\w-]+:)?${localName}\\b([^>]*)>`, 'iu')
  const match = expression.exec(xml)
  return match ? parseAttributes(match[1]!) : null
}

export function allTagAttributes(xml: string, localName: string): Array<Record<string, string>> {
  const expression = new RegExp(`<(?:[\\w-]+:)?${localName}\\b([^>]*)>`, 'giu')
  return [...xml.matchAll(expression)].map(match => parseAttributes(match[1]!))
}

export function firstElementInner(xml: string, localName: string): string | null {
  const expression = new RegExp(
    `<(?:[\\w-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${localName}\\s*>`,
    'iu',
  )
  const match = expression.exec(xml)
  return match ? match[1]! : null
}

export function allElementInners(xml: string, localName: string): string[] {
  const expression = new RegExp(
    `<(?:[\\w-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${localName}\\s*>`,
    'giu',
  )
  return [...xml.matchAll(expression)].map(match => match[1]!)
}

export function firstElementText(xml: string, localName: string): string {
  const inner = firstElementInner(xml, localName)
  return inner === null ? '' : markupToText(inner)
}

export function allElementTexts(xml: string, localName: string): string[] {
  return allElementInners(xml, localName).map(inner => markupToText(inner)).filter(Boolean)
}
