// Local full-text ranking aligned with upstream `electron/services/knowledge-word-search.ts`:
//  - query terms come from upstream `knowledgeTerms(textKnowledgeQuery(query))` (Chinese bigrams, whole
//    English/number words, punctuation dropped, max 48 terms);
//  - candidate rows are pre-filtered in SQL with `text LIKE '%term%'` (upstream `containsTerm`, same %/_ quirk);
//  - scoring is BM25 (upstream `wordStatistics` / `wordScore`, k1=1.2, b=0.75) over code-point lengths and
//    case-sensitive `occurrences`; ties break by text then fileName (upstream `byRank`).
import { knowledgeTerms, textKnowledgeQuery } from '@upstream/knowledge-query'
import { byRank, firstOfEach, occurrences, wordScore, wordStatistics } from '@upstream/full-text-search'

export function queryTerms(query: string): string[] {
  return knowledgeTerms(textKnowledgeQuery(query))
}

/** Number of Unicode code points (same as upstream `Array.from(text).length` / SQLite `character_length`). */
export function codePointLength(text: string): number {
  let length = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    length += 1
  }
  return length
}

export interface WordRowLike {
  text: string
  fileName: string
}

export interface RankedWord<T> {
  row: T
  score: number
}

/**
 * Ranks rows exactly like upstream `searchWords`/`rankFullText`.
 * `rows` must already be scoped (documents/corpus filters) and, when `terms` is non-empty, pre-filtered by
 * `text LIKE '%term%' OR ...`. `totalRows` is the number of scoped rows before the term filter (used for IDF).
 */
export function rankWordRows<T extends WordRowLike>(
  rows: readonly T[],
  terms: readonly string[],
  totalRows: number,
): Array<RankedWord<T>> {
  const count = rows.length
  if (count === 0) return []
  const termCount = terms.length
  const lengths = new Float64Array(count)
  const counts: Int32Array[] = termCount ? Array.from({ length: termCount }, () => new Int32Array(count)) : []
  const matched: number[] = []
  let characterSum = 0

  for (let row = 0; row < count; row += 1) {
    const text = rows[row]!.text
    lengths[row] = codePointLength(text)
    let found = false
    for (let term = 0; term < termCount; term += 1) {
      const occurrencesInRow = occurrences(text, terms[term]!)
      if (occurrencesInRow > 0) {
        counts[term]![row] = occurrencesInRow
        found = true
      }
    }
    if (found || termCount === 0) {
      matched.push(row)
      characterSum += lengths[row]!
    }
  }
  if (matched.length === 0) return []

  const rowsWithTerm = termCount ? counts.map(column => {
    let found = 0
    for (let row = 0; row < count; row += 1) if (column[row]! > 0) found += 1
    return found
  }) : []
  const averageLength = characterSum / matched.length
  const statistics = wordStatistics(rowsWithTerm, totalRows, averageLength)
  const scored = matched.map((row) => {
    const score = wordScore(statistics, lengths[row]!, term => counts[term]![row]!)
    return { row: rows[row]!, score }
  })
  scored.sort(byRank)
  return scored
}

/** Deduplicates ranked rows by (fileName, text), keeping the first (highest-ranked) occurrence. */
export function distinctWordRows<T extends WordRowLike>(ranked: readonly RankedWord<T>[]): Array<RankedWord<T>> {
  return firstOfEach(ranked, ({ row }) => JSON.stringify([row.fileName, row.text]))
}
