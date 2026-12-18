import { describe, expect, it } from 'vitest'
import {
  compileFindPattern,
  countAfterReplace,
  cycleMatchIndex,
  findMatches,
  matchAtIndex,
  matchCount,
  matchIndexAt,
  nearestMatchIndex,
  replaceAllMatches,
  replaceMatchAt,
} from '../find-replace-model'

describe('find-replace-model：匹配计算', () => {
  it('字面量查询按位置返回全部匹配，默认忽略大小写，可区分大小写', () => {
    expect(findMatches('林岚站在空荡的站台上，林岚抬头。', '林岚')).toEqual({
      matches: [{ from: 0, to: 2 }, { from: 11, to: 13 }],
      invalid: false,
    })
    expect(findMatches('The cat and the CAT', 'cat').matches).toHaveLength(2)
    expect(findMatches('The cat and the CAT', 'cat', { caseSensitive: true }).matches).toEqual([{ from: 4, to: 7 }])
  })

  it('转义正则元字符，按字面量处理', () => {
    const text = 'a.b axb a+b aab'
    expect(findMatches(text, 'a.b').matches).toEqual([{ from: 0, to: 3 }])
    expect(findMatches(text, 'a+b').matches).toEqual([{ from: 8, to: 11 }])
    expect(matchCount(text, 'a.b')).toBe(1)
  })

  it('正则模式支持分组、全词匹配；非法正则返回 invalid 而不是抛错', () => {
    expect(findMatches('第1章 第22章 第333章', '第\\d+章', { regexp: true }).matches).toHaveLength(3)
    expect(findMatches('cat catalog cat', 'cat', { wholeWord: true }).matches).toEqual([{ from: 0, to: 3 }, { from: 12, to: 15 }])
    expect(compileFindPattern('(unclosed', { regexp: true })).toEqual({ regex: null, invalid: true })
    expect(findMatches('abc', '(unclosed', { regexp: true })).toEqual({ matches: [], invalid: true })
    expect(findMatches('abc', '')).toEqual({ matches: [], invalid: false })
  })

  it('零宽正则不会死循环，也不产生可替换区间', () => {
    expect(findMatches('aaa', '(?=a)', { regexp: true })).toEqual({ matches: [], invalid: false })
    expect(findMatches('ab', 'x*', { regexp: true })).toEqual({ matches: [], invalid: false })
  })
})

describe('find-replace-model：循环索引', () => {
  it('下一处 / 上一处到头循环，0 或越界时落在首/尾', () => {
    expect(cycleMatchIndex(1, 5, 1)).toBe(2)
    expect(cycleMatchIndex(5, 5, 1)).toBe(1)
    expect(cycleMatchIndex(3, 5, -1)).toBe(2)
    expect(cycleMatchIndex(1, 5, -1)).toBe(5)
    expect(cycleMatchIndex(0, 5, 1)).toBe(1)
    expect(cycleMatchIndex(0, 5, -1)).toBe(5)
    expect(cycleMatchIndex(99, 5, 1)).toBe(1)
    expect(cycleMatchIndex(99, 5, -1)).toBe(5)
    expect(cycleMatchIndex(1, 0, 1)).toBe(0)
    expect(cycleMatchIndex(1, 0, -1)).toBe(0)
  })

  it('按选区/光标定位匹配索引，越界返回 null / 0', () => {
    const matches = findMatches('one two one two one', 'one').matches // 0, 8, 16
    expect(matchAtIndex(matches, 1)).toEqual({ from: 0, to: 3 })
    expect(matchAtIndex(matches, 3)).toEqual({ from: 16, to: 19 })
    expect(matchAtIndex(matches, 0)).toBeNull()
    expect(matchAtIndex(matches, 4)).toBeNull()
    expect(matchIndexAt(matches, 8, 11)).toBe(2)
    expect(matchIndexAt(matches, 8, 10)).toBe(0)
    expect(nearestMatchIndex(matches, 0)).toBe(1)
    expect(nearestMatchIndex(matches, 5)).toBe(2)
    expect(nearestMatchIndex(matches, 20)).toBe(1)
    expect(nearestMatchIndex([], 0)).toBe(0)
  })
})

describe('find-replace-model：替换', () => {
  it('replaceMatchAt 只替换指定一处并返回计数', () => {
    const text = '林岚走了，林岚回头。'
    const matches = findMatches(text, '林岚').matches
    expect(replaceMatchAt(text, matches, 2, '她')).toEqual({ text: '林岚走了，她回头。', count: 1 })
    expect(replaceMatchAt(text, matches, 1, '')).toEqual({ text: '走了，林岚回头。', count: 1 })
    expect(replaceMatchAt(text, matches, 3, '她')).toBeNull()
    expect(replaceMatchAt(text, matches, 0, '她')).toBeNull()
  })

  it('replaceAllMatches 一次替换全部，替换文本按字面量处理（不展开 $&/$1）', () => {
    const result = replaceAllMatches('a.b a.b a.b', 'a.b', '$&-[X]')
    expect(result).toEqual({ text: '$&-[X] $&-[X] $&-[X]', count: 3 })
    expect(replaceAllMatches('abc', 'z', 'x')).toEqual({ text: 'abc', count: 0 })
    expect(replaceAllMatches('abc', '(bad', 'x', { regexp: true })).toEqual({ text: 'abc', count: 0 })
    expect(replaceAllMatches('Cat cat', 'cat', 'dog', { caseSensitive: true })).toEqual({ text: 'Cat dog', count: 1 })
    expect(replaceAllMatches('一段话。二段话。', '。', '！')).toEqual({ text: '一段话！二段话！', count: 2 })
  })

  it('替换后计数与当前查询一致', () => {
    const text = '林岚走了，林岚回头。'
    const replaced = replaceMatchAt(text, findMatches(text, '林岚').matches, 1, '她')
    expect(replaced).not.toBeNull()
    expect(countAfterReplace(replaced!.text, '林岚')).toBe(1)
    expect(countAfterReplace(replaceAllMatches(text, '林岚', '她').text, '林岚')).toBe(0)
  })
})
