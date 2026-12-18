// Read-only scan of upstream `electron/` non-test sources for `electron` module usage.
// Usage: node scripts/scan-upstream.mjs [--json out.json] [--md out.md]
// Default upstream root: ../../../electron (relative to this script's project root).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const upstreamRoot = path.resolve(process.env.PAGEKIN_UPSTREAM_ROOT || path.join(root, '../../../electron'))

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      walk(full, out)
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !/\.(test|spec)\.ts$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

const VALUE_SYMBOLS = [
  'app', 'BrowserWindow', 'ipcMain', 'dialog', 'shell', 'Notification', 'safeStorage',
  'Menu', 'nativeImage', 'session', 'net', 'ipcRenderer', 'contextBridge', 'webFrame',
]

const files = walk(upstreamRoot)
const fileRecords = []
const byMethod = new Map()
const typeImports = new Map()
const unmatchedElectronImports = []
let importLinesTotal = 0

function add(map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

/** Strips line comments, block comments and string/template literal bodies from one source line. */
function stripNonCode(line, state) {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i)
      if (end < 0) return out
      state.inBlockComment = false
      i = end + 2
      continue
    }
    const ch = line[i]
    const next = line[i + 1]
    if (ch === '/' && next === '*') { state.inBlockComment = true; i += 2; continue }
    if (ch === '/' && next === '/') break
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i += 1
      while (i < line.length) {
        if (line[i] === '\\') { i += 2; continue }
        if (line[i] === quote) { i += 1; break }
        i += 1
      }
      out += '""'
      continue
    }
    out += ch
    i += 1
  }
  return out
}

/** Parses `import <clause> from 'electron'`; returns null for other lines. */
function parseElectronImport(line) {
  const m = /^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+['"]electron['"]\s*;?\s*$/.exec(line)
  if (!m) return null
  const typeOnly = Boolean(m[1])
  const clause = m[2]
  const named = []
  let namespace
  let defaultName
  const brace = clause.match(/\{([\s\S]*)\}/)
  if (brace) {
    for (const part of brace[1].split(',')) {
      const cleaned = part.replace(/^\s*type\s+/, '').trim()
      if (!cleaned) continue
      const [orig, alias] = cleaned.split(/\s+as\s+/).map((s) => s.trim())
      named.push({ orig, alias: alias || orig, typeOnly: /^\s*type\s+/.test(part) })
    }
    const rest = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, '').trim()
    if (rest && !rest.startsWith('*')) defaultName = rest
  }
  const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)
  if (ns) namespace = ns[1]
  if (!brace && !ns) defaultName = clause.trim()
  return { typeOnly, named, namespace, defaultName }
}

for (const full of files) {
  const rel = path.relative(path.resolve(upstreamRoot, '..'), full).replace(/\\/g, '/')
  const text = fs.readFileSync(full, 'utf8')
  const lines = text.split(/\r?\n/)
  const imports = []
  const importLineSet = new Set()
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/from\s+['"]electron['"]/.test(line)) {
      const parsed = parseElectronImport(line)
      if (!parsed) { unmatchedElectronImports.push({ file: rel, line: i + 1, text: line.trim() }); continue }
      imports.push({ line: i + 1, raw: line.trim(), ...parsed })
      // multi-line import statements: mark all lines until `from 'electron'`
      let start = i
      while (start > 0 && !/^\s*import\b/.test(lines[start])) start -= 1
      for (let k = start; k <= i; k += 1) importLineSet.add(k)
      importLinesTotal += 1
    }
  }
  if (imports.length === 0) continue

  // local identifier -> canonical value symbol
  const valueLocals = new Map()
  const namespaceLocals = new Map() // '* as electron' local name
  const typeNames = new Set()
  for (const imp of imports) {
    for (const entry of imp.named) {
      if (imp.typeOnly || entry.typeOnly) { typeNames.add(entry.orig); add(typeImports, entry.orig, { file: rel, line: imp.line, local: entry.alias }); continue }
      if (VALUE_SYMBOLS.includes(entry.orig)) valueLocals.set(entry.alias, entry.orig)
      else add(typeImports, entry.orig, { file: rel, line: imp.line, local: entry.alias, mixedValueImport: true })
    }
    if (!imp.typeOnly && imp.namespace) namespaceLocals.set(imp.namespace, imp.namespace)
    if (!imp.typeOnly && imp.defaultName) valueLocals.set(imp.defaultName, 'default')
  }

  const usages = []
  const state = { inBlockComment: false }
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (importLineSet.has(idx)) { stripNonCode(lines[idx], state); continue }
    const rawLine = lines[idx]
    const code = stripNonCode(rawLine, state).trim()
    if (!code) continue
    const lineNo = idx + 1
    for (const [local, canonical] of valueLocals) {
      if (canonical === 'default') continue
      const escaped = local.replace(/\$/g, '\\$')
      const memberRe = new RegExp(`(^|[^\\w$.])${escaped}\\s*(?:\\?\\.|\\.)\\s*([A-Za-z_$][\\w$]*)`, 'g')
      let matched = false
      let mm
      while ((mm = memberRe.exec(code))) {
        matched = true
        add(byMethod, `${canonical}.${mm[2]}`, { file: rel, line: lineNo, text: rawLine.trim() })
      }
      const newRe = new RegExp(`\\bnew\\s+${escaped}\\b`, 'g')
      while ((mm = newRe.exec(code))) {
        matched = true
        add(byMethod, `${canonical}.new`, { file: rel, line: lineNo, text: rawLine.trim() })
      }
      if (!matched) {
        const bareRe = new RegExp(`(^|[^\\w$.])${escaped}(?![\\w$])`)
        if (bareRe.test(code)) add(byMethod, `${canonical}.<reference>`, { file: rel, line: lineNo, text: rawLine.trim() })
      }
      if (matched) usages.push({ line: lineNo, symbol: canonical, text: rawLine.trim() })
    }
    for (const [local] of namespaceLocals) {
      const re = new RegExp(`\\b${local}\\s*(?:\\?\\.|\\.)\\s*([A-Za-z_$][\\w$]*)`, 'g')
      let mm
      let matched = false
      while ((mm = re.exec(code))) { matched = true; add(byMethod, `electron.${mm[1]}`, { file: rel, line: lineNo, text: rawLine.trim() }) }
      if (/Object\.keys\(\s*[A-Za-z_$][\w$]*\s*\)/.test(code) && new RegExp(`Object\\.keys\\(\\s*${local}\\s*\\)`).test(code)) {
        matched = true
        add(byMethod, 'electron.Object.keys(namespace)', { file: rel, line: lineNo, text: rawLine.trim() })
      }
      if (matched) usages.push({ line: lineNo, symbol: 'electron', text: rawLine.trim() })
    }
    // WebContents member usage on event.sender / target.webContents
    if (/\b(sender|webContents)\b/.test(code)) {
      const re = /\b(sender|webContents)\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g
      let mm
      while ((mm = re.exec(code))) add(byMethod, `WebContents.${mm[2]}`, { file: rel, line: lineNo, text: rawLine.trim() })
    }
  }

  // de-duplicate usages per (line, symbol)
  const seen = new Set()
  const dedupedUsages = usages.filter((u) => {
    const key = `${u.line}:${u.symbol}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  fileRecords.push({
    file: rel,
    typeOnly: imports.every((imp) => imp.typeOnly),
    imports,
    typeNames: [...typeNames],
    usages: dedupedUsages,
  })
}

// ---- markdown ----
const md = []
md.push('# Upstream `electron/` → `electron` module usage scan')
md.push('')
md.push(`扫描范围：\`${upstreamRoot.replace(/\\/g, '/')}\` 下非测试 \`.ts\`（排除 \`__tests__\`、\`*.test.ts\`、\`*.spec.ts\`、\`*.d.ts\`）。`)
md.push('')
md.push(`- 扫描的非测试 .ts 文件：**${files.length}**`)
md.push(`- 引用 \`electron\` 的文件：**${fileRecords.length}**（其中仅类型导入 ${fileRecords.filter((r) => r.typeOnly).length} 个，含运行时值导入 ${fileRecords.filter((r) => !r.typeOnly).length} 个）`)
md.push(`- \`import ... from 'electron'\` 语句：${importLinesTotal} 条；未解析：${unmatchedElectronImports.length}`)
md.push(`- 仅类型导入的符号：${[...typeImports.keys()].sort().join(', ')}`)
md.push('')
md.push('## 按 API / 成员汇总（仅运行时值引用，去重后）')
md.push('')
md.push('| API / 成员 | 命中次数 | 使用文件 |')
md.push('| --- | ---: | --- |')
for (const [key, entries] of [...byMethod.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  if (key.endsWith('.<reference>')) continue
  const fileSet = [...new Set(entries.map((e) => e.file))].sort()
  md.push(`| \`${key}\` | ${entries.length} | ${fileSet.map((f) => `\`${f.replace(/^electron\//, '')}\``).join('、')} |`)
}
const bareRefs = [...byMethod.entries()].filter(([key]) => key.endsWith('.<reference>'))
if (bareRefs.length) {
  md.push('')
  md.push('裸引用（非成员访问，通常是作为值传递或对象拷贝）：')
  md.push('')
  for (const [key, entries] of bareRefs) md.push(`- \`${key}\`: ${[...new Set(entries.map((e) => `${e.file}:${e.line} → ${e.text.replace(/`/g, 'ˋ')}`))].join('；')}`)
}
md.push('')
md.push('## 按文件明细')
md.push('')
for (const rec of fileRecords) {
  md.push(`### \`${rec.file}\`${rec.typeOnly ? '（仅类型导入）' : ''}`)
  md.push('')
  for (const imp of rec.imports) md.push(`- L${imp.line}: \`${imp.raw}\`${imp.typeOnly ? ' （type-only）' : ''}`)
  if (!rec.typeOnly) {
    md.push('')
    md.push('| 行 | 符号 | 代码 |')
    md.push('| ---: | --- | --- |')
    for (const u of rec.usages) md.push(`| ${u.line} | ${u.symbol} | \`${u.text.replace(/\|/g, '\\|').replace(/`/g, 'ˋ')}\` |`)
  }
  md.push('')
}

const jsonOut = {
  upstreamRoot: upstreamRoot.replace(/\\/g, '/'),
  totalScannedFiles: files.length,
  filesWithElectronImports: fileRecords.map((r) => ({ file: r.file, typeOnly: r.typeOnly, imports: r.imports })),
  byMethod: Object.fromEntries([...byMethod.entries()].map(([k, v]) => [k, v])),
  typeImports: Object.fromEntries([...typeImports.entries()].map(([k, v]) => [k, v])),
  unmatchedElectronImports,
}

const args = process.argv.slice(2)
const jsonIdx = args.indexOf('--json')
const mdIdx = args.indexOf('--md')
const jsonOutPath = jsonIdx >= 0 ? args[jsonIdx + 1] : path.join(root, 'artifacts/upstream-scan.json')
const mdOutPath = mdIdx >= 0 ? args[mdIdx + 1] : path.join(root, 'artifacts/upstream-scan.md')
fs.mkdirSync(path.dirname(jsonOutPath), { recursive: true })
fs.mkdirSync(path.dirname(mdOutPath), { recursive: true })
fs.writeFileSync(jsonOutPath, JSON.stringify(jsonOut, null, 2))
fs.writeFileSync(mdOutPath, md.join('\n'))

console.log(`scanned ${files.length} files; ${fileRecords.length} reference electron (${fileRecords.filter((r) => r.typeOnly).length} type-only); imports=${importLinesTotal}; methods=${byMethod.size}`)
console.log(`json -> ${jsonOutPath}`)
console.log(`md   -> ${mdOutPath}`)
