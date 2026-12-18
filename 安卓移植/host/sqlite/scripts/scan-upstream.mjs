// Scans upstream Pagekin/electron non-test TypeScript sources for better-sqlite3 usage.
// Read-only: only reads electron/**. Writes artifacts/upstream-scan.{json,md} in this project.
// Usage: node scripts/scan-upstream.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const pagekinRoot = path.resolve(projectRoot, '../../..')
const electronRoot = path.join(pagekinRoot, 'electron')
const artifacts = path.join(projectRoot, 'artifacts')
fs.mkdirSync(artifacts, { recursive: true })

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      walk(p, out)
    } else if (entry.name.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(p)
    }
  }
  return out
}

const files = walk(electronRoot)
const rel = (f) => path.relative(pagekinRoot, f).replaceAll('\\', '/')
const hits = new Map()
const addHit = (key, file, sample) => {
  if (!hits.has(key)) hits.set(key, { count: 0, files: new Set(), samples: [] })
  const h = hits.get(key)
  h.count++
  h.files.add(rel(file))
  if (sample && h.samples.length < 5) h.samples.push(sample.trim().slice(0, 180))
}

const sqliteRefFiles = []
const importForms = {}
const pragmas = new Map()
const constructorCalls = []
const backupCalls = []
const transactionChains = new Map()
const errorLiterals = new Set()
const errorMentions = []
const sqlFeatureHits = { RETURNING: 0, STRICT: 0, json: 0, jsonb: 0, json_arrow: 0, window_over: 0, with_recursive: 0, savepoint_sql: 0, on_conflict: 0, generated: 0 }
const namedParamSqlSamples = new Set()
const objectBindCalls = []
const arraySpreadBindCalls = []
const methodFiles = new Map()
const typeImportFiles = []
const createRequireFiles = []

const sqliteMethodNames = ['pragma', 'exec', 'prepare', 'transaction', 'backup', 'close', 'open', 'defaultSafeIntegers', 'loadExtension', 'function', 'aggregate', 'table', 'serialize', 'unsafeMode', 'checkpoint']
const stmtMethodNames = ['run', 'get', 'all', 'iterate', 'pluck', 'raw', 'bind', 'columns', 'safeIntegers', 'expand']
const dbProps = ['inTransaction', 'open', 'name', 'memory', 'readonly']

for (const file of files) {
  const s = fs.readFileSync(file, 'utf8')
  if (!/better-sqlite3/.test(s)) {
    // include files that interact with db objects through types like `db: ...Database`? we only count direct users of sqlite typing or .prepare()
    if (!/\.prepare\(|\.pragma\(|\.inTransaction\b|\.backup\(/.test(s)) continue
  }
  if (/better-sqlite3/.test(s)) sqliteRefFiles.push(rel(file))
  if (/import type .*better-sqlite3/.test(s) || /import\('better-sqlite3'\)/.test(s)) typeImportFiles.push(rel(file))
  if (/createRequire\(import\.meta\.url\)/.test(s) && /better-sqlite3/.test(s)) createRequireFiles.push(rel(file))

  // import forms
  for (const m of s.matchAll(/import\s+type\s+(?:([\w$]+)|\{([^}]*)\})\s+from\s+['"]better-sqlite3['"]/g)) {
    const form = m[1] ? `import type ${m[1]} from 'better-sqlite3'` : `import type {${m[2].replace(/\s+/g, ' ').trim()}} from 'better-sqlite3'`
    importForms[form] = (importForms[form] ?? 0) + 1
  }
  for (const m of s.matchAll(/^import\s+(?!type\b)(?:([\w$]+)|\{([^}]*)\})\s+from\s+['"]better-sqlite3['"]/gm)) {
    const form = m[1] ? `import ${m[1]} from 'better-sqlite3'` : `import {${m[2].replace(/\s+/g, ' ').trim()}} from 'better-sqlite3'`
    importForms[form] = (importForms[form] ?? 0) + 1
  }
  for (const m of s.matchAll(/import\s*\(\s*['"]better-sqlite3['"]\s*\)/g)) {
    importForms["import('better-sqlite3')"] = (importForms["import('better-sqlite3')"] ?? 0) + 1
  }
  for (const m of s.matchAll(/require\(\s*['"]better-sqlite3['"]\s*\)/g)) {
    const key = "createRequire(import.meta.url) -> require('better-sqlite3')"
    importForms[key] = (importForms[key] ?? 0) + 1
  }

  // constructor calls
  for (const m of s.matchAll(/new\s+(?:Database|Sqlite|BetterSqlite3)\s*\(([^;\n]*?)\)/g)) {
    const line = s.slice(0, m.index).split('\n').length
    const snippet = m[0].replace(/\s+/g, ' ').slice(0, 200)
    constructorCalls.push({ file: rel(file), line, snippet })
    addHit('new Database(...)', file, snippet)
    for (const opt of ['fileMustExist', 'readonly', 'readOnly', 'timeout', 'verbose', 'nativeBinding']) {
      if (new RegExp('\\b' + opt + '\\b').test(m[1])) addHit('ctor option: ' + opt, file, snippet)
    }
  }

  // pragma calls
  for (const m of s.matchAll(/\.pragma\(\s*(['"`])([\s\S]*?)\1\s*(?:,\s*(\{[^}]*\}))?\s*\)/g)) {
    const key = m[2].replace(/\$\{[^}]*\}/g, '${…}').replace(/\s+/g, ' ').trim()
    const entry = pragmas.get(key) ?? { count: 0, files: new Set(), simple: 0 }
    entry.count++
    entry.files.add(rel(file))
    if (m[3] && /simple/.test(m[3])) entry.simple++
    pragmas.set(key, entry)
    addHit('.pragma()', file, m[0])
  }
  for (const m of s.matchAll(/\.pragma\(\s*`([^`]*)`/g)) {
    const key = m[1].replace(/\$\{[^}]*\}/g, '${…}').replace(/\s+/g, ' ').trim()
    const entry = pragmas.get(key) ?? { count: 0, files: new Set(), simple: 0 }
    entry.count++
    entry.files.add(rel(file))
    pragmas.set(key, entry)
    addHit('.pragma()', file, m[0])
  }

  // method tokens (all `.name(` occurrences inside sqlite-touching files; refined below by name)
  for (const name of [...sqliteMethodNames, ...stmtMethodNames]) {
    const re = new RegExp('\\.' + name + '\\(', 'g')
    const matches = [...s.matchAll(re)]
    if (!matches.length) continue
    const entry = methodFiles.get(name) ?? { tokenCount: 0, files: new Set(), chained: 0 }
    entry.tokenCount += matches.length
    for (const mm of matches) {
      entry.files.add(rel(file))
      const before = s.slice(Math.max(0, mm.index - 60), mm.index)
      if (name !== 'prepare' && /(prepare\([^)]*\)|\.pluck\(\)|\.raw\(\)|\.safeIntegers\([^)]*\)|\b(stmt|statement|read|write|insert|update|select|query|tx|del|byId|find|lookup|exists)\b)/i.test(before)) entry.chained++
      addHit('.' + name + '(', file, s.slice(Math.max(0, mm.index - 40), mm.index + 80))
    }
    methodFiles.set(name, entry)
  }

  // props
  for (const p of dbProps) {
    const re = new RegExp('\\.' + p + '\\b', 'g')
    const matches = [...s.matchAll(re)]
    if (matches.length) {
      addHit('.' + p + ' (property)', file, s.slice(Math.max(0, matches[0].index - 30), matches[0].index + 40))
    }
  }
  if (/lastInsertRowid/.test(s)) addHit('lastInsertRowid', file, (s.match(/.{0,40}lastInsertRowid.{0,40}/) || [''])[0])
  if (/\.changes\b/.test(s)) addHit('.changes', file, (s.match(/.{0,40}\.changes\b.{0,40}/) || [''])[0])

  // transaction chains `.transaction(...).immediate()` etc.
  for (const m of s.matchAll(/\.transaction\([\s\S]{0,400}?\)\s*\.\s*(immediate|deferred|exclusive)\s*\(\)/g)) {
    const key = m[1]
    const entry = transactionChains.get(key) ?? { count: 0, files: new Set() }
    entry.count++
    entry.files.add(rel(file))
    transactionChains.set(key, entry)
  }

  // backup calls
  for (const m of s.matchAll(/\.backup\(([^;\n]*)\)/g)) {
    backupCalls.push({ file: rel(file), line: s.slice(0, m.index).split('\n').length, snippet: m[0].slice(0, 160) })
  }

  // errors
  for (const m of s.matchAll(/['"`](SQLITE_[A-Z0-9_]+)['"`]/g)) errorLiterals.add(m[1])
  for (const m of s.matchAll(/SqliteError/g)) errorMentions.push(rel(file))

  // SQL feature counts (rough)
  sqlFeatureHits.RETURNING += (s.match(/\bRETURNING\b/g) || []).length
  sqlFeatureHits.STRICT += (s.match(/\)\s*STRICT\b/g) || []).length
  sqlFeatureHits.json += (s.match(/\bjson_extract\s*\(|\bjson_each\s*\(|\bjson_type\s*\(|\bjson_valid\s*\(|\bjson_group_|\bjson_object\s*\(|\bjson_array\s*\(/g) || []).length
  sqlFeatureHits.jsonb += (s.match(/\bjsonb\s*\(/g) || []).length
  sqlFeatureHits.json_arrow += (s.match(/->>?/g) || []).length
  sqlFeatureHits.window_over += (s.match(/\bOVER\s*\(/g) || []).length
  sqlFeatureHits.with_recursive += (s.match(/\bWITH\s+RECURSIVE\b/gi) || []).length
  sqlFeatureHits.savepoint_sql += (s.match(/\bSAVEPOINT\b/gi) || []).length
  sqlFeatureHits.on_conflict += (s.match(/\bON\s+CONFLICT\b/gi) || []).length
  sqlFeatureHits.generated += (s.match(/\bGENERATED\s+ALWAYS\b/gi) || []).length

  // object bind calls: .run({...}) / .get({...}) etc. (heuristic)
  for (const m of s.matchAll(/\.(run|get|all|iterate)\(\s*\{([^{}]{0,400})\}/g)) {
    if (objectBindCalls.length < 40) objectBindCalls.push({ file: rel(file), line: s.slice(0, m.index).split('\n').length, call: (m[1] + '(' + m[2].slice(0, 140) + '}').replace(/\s+/g, ' ') })
  }
  // spread bind: .run(...arr) / .all(...row)
  for (const m of s.matchAll(/\.(run|get|all)\(\s*\.\.\.([A-Za-z_$][\w$]*)\s*\)/g)) {
    if (arraySpreadBindCalls.length < 30) arraySpreadBindCalls.push({ file: rel(file), line: s.slice(0, m.index).split('\n').length, call: m[0] })
  }
  // named SQL params heuristic `@name` inside SQL strings
  for (const m of s.matchAll(/['"`]([^'"`]*[@:$][A-Za-z_][A-Za-z0-9_]*[^'"`]*)['"`]/g)) {
    const text = m[1]
    if (/SELECT|INSERT|UPDATE|DELETE|WHERE|VALUES|SET/i.test(text) && /[@:$][A-Za-z_][A-Za-z0-9_]*/.test(text) && namedParamSqlSamples.size < 25) {
      const params = [...text.matchAll(/([@:$])([A-Za-z_][A-Za-z0-9_]*)/g)].map(x => x[0])
      if (params.some(p => !p.startsWith('$') || /[A-Za-z_]/.test(p[1]))) {
        namedParamSqlSamples.add(rel(file) + ' :: ' + [...new Set(params)].slice(0, 8).join(' '))
      }
    }
  }
}

const tokenCounters = {
  '.immediate()': /\.immediate\s*\(\s*\)/g,
  '.deferred()': /\.deferred\s*\(\s*\)/g,
  '.exclusive()': /\.exclusive\s*\(\s*\)/g,
  '.transaction(': /\.transaction\s*\(/g,
  '.pluck()': /\.pluck\s*\(\s*\)/g,
  '.pluck().get()': /\.pluck\(\)\s*\.\s*get\(/g,
  '.pluck().all()': /\.pluck\(\)\s*\.\s*all\(/g,
  '.pluck().iterate()': /\.pluck\(\)\s*\.\s*iterate\(/g,
  '.safeIntegers()': /\.safeIntegers\s*\(\s*\)/g,
  '.raw()': /\.raw\s*\(\s*\)/g,
  '.iterate(': /\.iterate\s*\(/g,
  '.backup(': /\.backup\s*\(/g,
  '.pragma(': /\.pragma\s*\(/g,
  '.prepare(': /\.prepare\s*\(/g,
  '.exec(': /\.exec\s*\(/g,
  '.inTransaction': /\.inTransaction\b/g,
  '.close(': /\.close\s*\(/g,
  '.run(': /\.run\s*\(/g,
  '.get(': /\.get\s*\(/g,
  '.all(': /\.all\s*\(/g,
}
const tokenSummary = {}
for (const [key, re] of Object.entries(tokenCounters)) {
  const entry = { count: 0, files: new Set() }
  for (const file of files) {
    const s = fs.readFileSync(file, 'utf8')
    const m = s.match(re)
    if (m) { entry.count += m.length; entry.files.add(rel(file)) }
  }
  tokenSummary[key] = { count: entry.count, fileCount: entry.files.size, files: [...entry.files].sort() }
}

// Summarize methods: distinguish sqlite-ish usage counts
const methodSummary = {}
for (const name of [...sqliteMethodNames, ...stmtMethodNames]) {
  const e = methodFiles.get(name)
  if (!e) continue
  methodSummary[name] = { tokenCount: e.tokenCount, files: [...e.files].sort(), chainedNear: e.chained }
}

const report = {
  scannedAt: new Date().toISOString(),
  electronNonTestFiles: files.length,
  sqliteRefFiles: [...new Set(sqliteRefFiles)].sort(),
  sqliteRefFileCount: new Set(sqliteRefFiles).size,
  typeImportFiles,
  createRequireFiles,
  importForms,
  constructorCalls,
  pragmas: Object.fromEntries([...pragmas.entries()].sort().map(([k, v]) => [k, { count: v.count, simple: v.simple, files: [...v.files] }])),
  transactionChains: Object.fromEntries([...transactionChains.entries()].map(([k, v]) => [k, { count: v.count, files: [...v.files] }])),
  backupCalls,
  errorLiterals: [...errorLiterals].sort(),
  sqliteErrorMentionFiles: [...new Set(errorMentions)].sort(),
  sqlFeatures: sqlFeatureHits,
  hits: Object.fromEntries([...hits.entries()].sort((a, b) => b[1].count - a[1].count).map(([k, v]) => [k, { count: v.count, files: [...v.files].sort(), samples: v.samples }])),
  tokenSummary,
  methodSummary,
  objectBindCalls,
  arraySpreadBindCalls,
  namedParamSqlSamples: [...namedParamSqlSamples],
}

fs.writeFileSync(path.join(artifacts, 'upstream-scan.json'), JSON.stringify(report, null, 2))

const md = []
md.push('# 上游 better-sqlite3 用法扫描（自动生成）', '', `- 扫描时间: ${report.scannedAt}`, `- electron 非测试 .ts 文件: ${report.electronNonTestFiles}`, `- 引用 better-sqlite3 的非测试文件: ${report.sqliteRefFileCount}`, '')
md.push('## import 形态', '')
for (const [k, v] of Object.entries(importForms).sort((a, b) => b[1] - a[1])) md.push(`- ${v}× \`${k}\``)
md.push('', '## 构造调用', '')
for (const c of constructorCalls) md.push(`- \`${c.file}:${c.line}\` — \`${c.snippet}\``)
md.push('', '## PRAGMA 使用', '', '| PRAGMA | 次数 | simple | 文件 |', '| --- | --- | --- | --- |')
for (const [k, v] of Object.entries(report.pragmas)) md.push(`| \`${k}\` | ${v.count} | ${v.simple} | ${v.files.map(f => f.replace('electron/', '')).join(', ')} |`)
md.push('', '## 核心命中（.method( / 属性 / 选项）', '', '| 命中 | 次数 | 文件数 | 样例 |', '| --- | --- | --- | --- |')
for (const [k, v] of Object.entries(report.hits)) md.push(`| \`${k}\` | ${v.count} | ${v.files.length} | ${v.samples[0] ? '`' + v.samples[0].replaceAll('|', '\\|').replaceAll('\n', ' ') + '`' : ''} |`)
md.push('', '## 关键 token 计数（文本匹配，非测试文件）', '', '| token | 次数 | 文件数 |', '| --- | --- | --- |')
for (const [k, v] of Object.entries(tokenSummary)) md.push(`| \`${k}\` | ${v.count} | ${v.fileCount} |`)
md.push('', '## 方法 token 统计（含同名非 sqlite 方法，需结合样例判读）', '')
for (const [k, v] of Object.entries(methodSummary)) md.push(`- \`.${k}(\`: ${v.tokenCount} 次 / ${v.files.length} 文件；`)
md.push('', '## 事务链', '')
for (const [k, v] of Object.entries(report.transactionChains)) md.push(`- \`.${k}()\`: ${v.count} 次 / ${v.files.length} 文件`)
md.push('', '## backup 调用', '')
for (const c of backupCalls) md.push(`- \`${c.file}:${c.line}\` — \`${c.snippet}\``)
md.push('', '## 错误码字面量', '', report.errorLiterals.length ? report.errorLiterals.map(c => '`' + c + '`').join(', ') : '(无)')
md.push('', '## 对象绑定（启发式，前 40 条）', '')
for (const c of objectBindCalls) md.push(`- \`${c.file}:${c.line}\` — \`${c.call}\``)
if (arraySpreadBindCalls.length) { md.push('', '## 展开数组绑定', ''); for (const c of arraySpreadBindCalls) md.push(`- \`${c.file}:${c.line}\` — \`${c.call}\``) }
md.push('', '## 命名参数 SQL 样例', '')
for (const s of namedParamSqlSamples) md.push(`- ${s}`)
md.push('', '## SQL 特性计数（全非测试源码文本）', '', '```json', JSON.stringify(sqlFeatureHits, null, 2), '```')
fs.writeFileSync(path.join(artifacts, 'upstream-scan.md'), md.join('\n'))
console.log('scanned files:', files.length, 'refs:', report.sqliteRefFileCount)
console.log('hits:', [...hits.entries()].sort((a, b) => b[1].count - a[1].count).map(([k, v]) => `${k}=${v.count}`).join(', '))
console.log('methods:', Object.entries(methodSummary).map(([k, v]) => `${k}:${v.tokenCount}/${v.files.length}f`).join(', '))
console.log('pragmas:', [...pragmas.keys()].join(' | '))
console.log('errorLiterals:', [...errorLiterals].sort().join(', '))
console.log('txChains:', [...transactionChains.entries()].map(([k, v]) => `${k}=${v.count}`).join(', '))
console.log('ctorCalls:', constructorCalls.length, 'backupCalls:', backupCalls.length)
