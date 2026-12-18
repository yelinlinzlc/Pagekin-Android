/**
 * 移动端查找替换纯逻辑（D3-5 / 09 D-06）。
 * 不依赖 DOM / CodeMirror，供 MobileFindReplacePanel 受控 UI 与 CodeMirrorEditor 移动模式共用，便于 Node 单测。
 */

export interface FindMatch {
  from: number
  to: number
}

export interface FindOptions {
  caseSensitive?: boolean
  regexp?: boolean
  wholeWord?: boolean
}

export interface FindResult {
  matches: FindMatch[]
  /** 正则写法有误（仅 regexp 模式） */
  invalid: boolean
}

export interface CompileFindResult {
  regex: RegExp | null
  invalid: boolean
}

export interface ReplaceOutcome {
  text: string
  count: number
}

function escapeRegExp(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把查询编译成正则；空查询返回 regex=null、invalid=false。
 * 语义对齐桌面 FindPanel / @codemirror/search：
 * - 字面量模式转义元字符；正则模式原样编译；
 * - 全词匹配用 \b 包裹（与 CodeMirror 一致，CJK 连续文本的行为同桌面）；
 * - 默认忽略大小写（i），区分大小写时不带 i。
 */
export function compileFindPattern(query: string, options: FindOptions = {}): CompileFindResult {
  if (query === '') return { regex: null, invalid: false }
  const { caseSensitive = false, regexp = false, wholeWord = false } = options
  const body = regexp ? query : escapeRegExp(query)
  const source = wholeWord ? `\\b(?:${body})\\b` : body
  const flags = caseSensitive ? 'g' : 'gi'
  try {
    return { regex: new RegExp(source, flags), invalid: false }
  } catch {
    return { regex: null, invalid: true }
  }
}

/** 返回文档里所有匹配（按位置升序、互不重叠）；空查询返回空数组；非法正则 invalid=true。 */
export function findMatches(text: string, query: string, options: FindOptions = {}): FindResult {
  const compiled = compileFindPattern(query, options)
  if (compiled.invalid) return { matches: [], invalid: true }
  if (!compiled.regex) return { matches: [], invalid: false }
  const regex = new RegExp(compiled.regex.source, compiled.regex.flags)
  const matches: FindMatch[] = []
  for (let next = regex.exec(text); next !== null; next = regex.exec(text)) {
    const from = next.index
    const to = from + next[0].length
    if (to === from) {
      // 零宽匹配不产生可替换区间，推进 lastIndex 防止死循环
      if (regex.lastIndex === text.length) break
      regex.lastIndex += 1
      continue
    }
    matches.push({ from, to })
  }
  return { matches, invalid: false }
}

export function matchCount(text: string, query: string, options: FindOptions = {}): number {
  return findMatches(text, query, options).matches.length
}

/** 循环索引（1 基）。total<=0 返回 0；current 越界或为 0 时，下一处取 1、上一处取 total。 */
export function cycleMatchIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return 0
  if (direction === 1) return current < 1 || current >= total ? 1 : current + 1
  return current <= 1 || current > total ? total : current - 1
}

/** 按 1 基索引取匹配；越界返回 null。 */
export function matchAtIndex(matches: readonly FindMatch[], index: number): FindMatch | null {
  if (index < 1 || index > matches.length) return null
  return matches[index - 1] ?? null
}

/** 当前选区恰好等于某匹配时返回其 1 基索引，否则 0。 */
export function matchIndexAt(matches: readonly FindMatch[], from: number, to: number = from): number {
  const index = matches.findIndex(match => match.from === from && match.to === to)
  return index < 0 ? 0 : index + 1
}

/** 输入查询时定位：取光标位置或其后的第一处，没有则回到第 1 处；无匹配返回 0。 */
export function nearestMatchIndex(matches: readonly FindMatch[], position: number): number {
  if (matches.length === 0) return 0
  const index = matches.findIndex(match => match.from >= position)
  return index < 0 ? 1 : index + 1
}

/** 替换指定 1 基索引的一处匹配，返回替换后的全文与替换数；索引无效返回 null。 */
export function replaceMatchAt(
  text: string,
  matches: readonly FindMatch[],
  index: number,
  replacement: string,
): ReplaceOutcome | null {
  const match = matchAtIndex(matches, index)
  if (!match) return null
  return {
    text: text.slice(0, match.from) + replacement + text.slice(match.to),
    count: 1,
  }
}

/** 全部替换（从后往前拼接，避免偏移）；替换文本按字面量处理，不解析 $1 等反向引用。 */
export function replaceAllMatches(
  text: string,
  query: string,
  replacement: string,
  options: FindOptions = {},
): ReplaceOutcome {
  const { matches } = findMatches(text, query, options)
  if (matches.length === 0) return { text, count: 0 }
  let output = text
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const match = matches[i]!
    output = output.slice(0, match.from) + replacement + output.slice(match.to)
  }
  return { text: output, count: matches.length }
}

/** 替换指定匹配后，在“替换完成后的全文”里重新计算匹配列表，返回计数（供 UI 立即刷新）。 */
export function countAfterReplace(
  replacedText: string,
  query: string,
  options: FindOptions = {},
): number {
  return findMatches(replacedText, query, options).matches.length
}
