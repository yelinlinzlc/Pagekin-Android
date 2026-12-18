// SQL text analysis used by the adapter for better-sqlite3-compatible validation:
//  - statement count (better-sqlite3 refuses multi-statement prepare; node:sqlite silently prepares the first)
//  - named parameter names (`:name`, `@name`, `$name`) for missing-parameter validation
//  - number of anonymous positional parameter slots (`?`, `?NNN`)
// The lexer skips whitespace, `--` and `/* */` comments, single-quoted strings, and quoted identifiers
// (`"..."`, `` `...` ``, `[...]`), mirroring SQLite's tokenizer closely enough for real-world SQL.

export interface SqlInfo {
  /** Distinct named parameter names (prefix stripped), in first-appearance order. */
  readonly named: readonly string[]
  /** Number of positional parameter slots (parameter indexes that have no name). */
  readonly positionalSlots: number
  /** Number of top-level non-empty statements. */
  readonly statementCount: number
}

const EMPTY_INFO: SqlInfo = Object.freeze({ named: Object.freeze([]), positionalSlots: 0, statementCount: 0 })

function isIdChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    || code === 95 /* _ */ || code === 36 /* $ */ || code >= 0x80
}

export function analyzeSql(sql: string): SqlInfo {
  const n = sql.length
  let i = 0
  let hasContent = false
  let statementCount = 0
  let maxIndex = 0
  const indexNames: Array<string | null | undefined> = []
  const named: string[] = []
  const seen = new Map<string, number>()

  while (i < n) {
    const code = sql.charCodeAt(i)
    // whitespace
    if (code <= 32) { i++; continue }
    // line comment
    if (code === 45 /* - */ && sql.charCodeAt(i + 1) === 45) {
      i += 2
      while (i < n && sql.charCodeAt(i) !== 10) i++
      continue
    }
    // block comment
    if (code === 47 /* / */ && sql.charCodeAt(i + 1) === 42 /* * */) {
      i += 2
      while (i < n && !(sql.charCodeAt(i) === 42 && sql.charCodeAt(i + 1) === 47)) i++
      i = Math.min(n, i + 2)
      continue
    }
    // single-quoted string
    if (code === 39 /* ' */) {
      hasContent = true
      i++
      while (i < n) {
        if (sql.charCodeAt(i) === 39) {
          if (sql.charCodeAt(i + 1) === 39) { i += 2; continue }
          i++
          break
        }
        i++
      }
      continue
    }
    // double-quoted identifier/string
    if (code === 34 /* " */) {
      hasContent = true
      i++
      while (i < n) {
        if (sql.charCodeAt(i) === 34) {
          if (sql.charCodeAt(i + 1) === 34) { i += 2; continue }
          i++
          break
        }
        i++
      }
      continue
    }
    // backtick-quoted identifier
    if (code === 96 /* ` */) {
      hasContent = true
      i++
      while (i < n) {
        if (sql.charCodeAt(i) === 96) {
          if (sql.charCodeAt(i + 1) === 96) { i += 2; continue }
          i++
          break
        }
        i++
      }
      continue
    }
    // bracket-quoted identifier
    if (code === 91 /* [ */) {
      hasContent = true
      i++
      while (i < n && sql.charCodeAt(i) !== 93 /* ] */) i++
      if (i < n) i++
      continue
    }
    // statement separator
    if (code === 59 /* ; */) {
      if (hasContent) { statementCount++; hasContent = false }
      i++
      continue
    }
    // positional parameter
    if (code === 63 /* ? */) {
      hasContent = true
      let j = i + 1
      let num = 0
      while (j < n) {
        const d = sql.charCodeAt(j)
        if (d < 48 || d > 57) break
        num = num * 10 + (d - 48)
        j++
      }
      if (j > i + 1 && num > 0) {
        if (num > maxIndex) maxIndex = num
        if (indexNames[num] === undefined) indexNames[num] = null
      } else {
        maxIndex++
        indexNames[maxIndex] = null
      }
      i = j
      continue
    }
    // named parameter (:name, @name, $name)
    if (code === 58 /* : */ || code === 64 /* @ */ || code === 36 /* $ */) {
      let j = i + 1
      while (j < n && isIdChar(sql.charCodeAt(j))) j++
      if (j === i + 1) { hasContent = true; i++; continue }
      hasContent = true
      const name = sql.slice(i + 1, j)
      if (!seen.has(name)) {
        maxIndex++
        indexNames[maxIndex] = name
        seen.set(name, maxIndex)
        named.push(name)
      }
      i = j
      continue
    }
    // unquoted identifier / keyword: consume the whole run so an embedded '$' (e.g. `foo$bar`) is not a parameter
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 0x80) {
      hasContent = true
      i++
      while (i < n && isIdChar(sql.charCodeAt(i))) i++
      continue
    }
    hasContent = true
    i++
  }
  if (hasContent) statementCount++

  let positionalSlots = 0
  for (let k = 1; k <= maxIndex; k++) if (indexNames[k] == null) positionalSlots++
  return { named, positionalSlots, statementCount }
}

const CACHE_LIMIT = 2048
const cache = new Map<string, SqlInfo>()

export function getSqlInfo(sql: string): SqlInfo {
  if (sql.length === 0) return EMPTY_INFO
  const cached = cache.get(sql)
  if (cached !== undefined) return cached
  const info = analyzeSql(sql)
  if (cache.size >= CACHE_LIMIT) cache.clear()
  cache.set(sql, info)
  return info
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Heuristic only (node:sqlite has no sqlite3_stmt_readonly equivalent exposed); upstream production code does not read stmt.readonly. */
export function guessReadonlySql(sql: string): boolean {
  const n = sql.length
  let i = 0
  while (i < n) {
    const code = sql.charCodeAt(i)
    if (code <= 32 || code === 59) { i++; continue }
    if (code === 45 && sql.charCodeAt(i + 1) === 45) {
      i += 2
      while (i < n && sql.charCodeAt(i) !== 10) i++
      continue
    }
    if (code === 47 && sql.charCodeAt(i + 1) === 42) {
      i += 2
      while (i < n && !(sql.charCodeAt(i) === 42 && sql.charCodeAt(i + 1) === 47)) i++
      i = Math.min(n, i + 2)
      continue
    }
    break
  }
  let j = i
  while (j < n) {
    const c = sql.charCodeAt(j)
    if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) break
    j++
  }
  const first = sql.slice(i, j).toUpperCase()
  if (first === 'SELECT' || first === 'VALUES' || first === 'EXPLAIN') return true
  if (first === 'PRAGMA') return !sql.includes('=')
  if (first === 'WITH') {
    // WITH ... SELECT is read-only; WITH ... INSERT/UPDATE/DELETE/REPLACE is not. Coarse keyword scan.
    return !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql.replace(/'(?:[^']|'')*'/g, "''"))
  }
  return false
}
