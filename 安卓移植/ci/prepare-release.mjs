#!/usr/bin/env node
// 安卓发布准备脚本（P4-13）：
//   1) 校验 --version / --code（semver-ish X.Y.Z[-suffix]，versionCode 为正整数且严格大于当前值；
//      拒绝占位版本 1.0 / 1）；
//   2) 精确更新 安卓移植/app/android/app/build.gradle 的 versionName / versionCode（其余格式原样保留）；
//   3) 把 安卓移植/release-docs/ 的 LICENSE、NOTICES.md、PRIVACY.md、SOURCE_OFFER.md、licenses/** 复制到
//      安卓移植/app/www/（保留源文件，不删除/不覆盖其它资产）；若
//      安卓移植/app/android/app/src/main/assets/public 已存在，也同步上述文档到该目录（仅新增/更新这些文档）；
//   4) 输出变更摘要（旧→新版本号、复制文件与字节数）；幂等：已一致时提示无变化并 exit 0。
//
// 用法：node 安卓移植/ci/prepare-release.mjs --version <X.Y.Z[-suffix]> --code <int> [--dry-run]
// 退出码：0 = 成功（含 --dry-run / 无变化）；1 = 未预期错误；2 = 参数/校验/环境错误。
// 注意：只改 build.gradle 版本字段与合规文档副本；不运行 Gradle / cap sync / deploy；不删除任何文件。
import fs from 'node:fs'
import path from 'node:path'
import { portRoot, repoRoot, relRepo, formatBytes } from './lib/common.mjs'

const APP_DIR = path.join(portRoot, 'app')
const BUILD_GRADLE = path.join(APP_DIR, 'android', 'app', 'build.gradle')
const RELEASE_DOCS_DIR = path.join(portRoot, 'release-docs')
const WWW_DIR = path.join(APP_DIR, 'www')
const ASSETS_PUBLIC_DIR = path.join(APP_DIR, 'android', 'app', 'src', 'main', 'assets', 'public')
const COMPLIANCE_FILES = ['LICENSE', 'NOTICES.md', 'PRIVACY.md', 'SOURCE_OFFER.md']
const COMPLIANCE_LICENSES_DIR = 'licenses'

const CODE_LINE_RE = /^(\s*versionCode\s+)(\d+)(\s*(?:\/\/.*)?)$/u
const NAME_LINE_RE = /^(\s*versionName\s+)(["'])([^"']+)(\2)(\s*(?:\/\/.*)?)$/u
// semver-ish：X.Y.Z 或 X.Y.Z-suffix（suffix 仅字母数字与 . - 分段，避免 .. 与路径字符）
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/u
const PLACEHOLDER_VERSIONS = new Set(['1', '1.0'])
const MAX_VERSION_CODE = 2100000000

const HELP = `用法: node 安卓移植/ci/prepare-release.mjs --version <X.Y.Z[-suffix]> --code <int> [选项]

选项:
  --version <X.Y.Z[-suffix]>  新 versionName（semver-ish，如 1.5.6-android.1；拒绝占位 1.0 / 1）
  --code <int>                新 versionCode（正整数，必须严格大于 build.gradle 当前值）
  --dry-run                   只打印 build.gradle diff 与将复制的合规文档，不写任何文件
  --help, -h                  显示帮助

行为:
  1) 精确替换 安卓移植/app/android/app/build.gradle 的 versionCode / versionName（其余格式保持不变）
  2) 复制 安卓移植/release-docs/{LICENSE,NOTICES.md,PRIVACY.md,SOURCE_OFFER.md,licenses/**} 到
     安卓移植/app/www/；若 安卓移植/app/android/app/src/main/assets/public 存在，也同步上述文档
     （仅新增/更新这些文档，不删除/覆盖其它资产；release-docs 源文件保留）
  3) 版本与文档均已一致时为幂等无操作（提示无变化）；--dry-run 只打印 diff/清单
  4) 不运行 Gradle / cap sync / deploy，不构建、不部署

退出码: 0 = 成功（含 --dry-run / 无变化）；1 = 未预期错误；2 = 参数/校验/环境错误。`

function fail(message) {
  console.error(`[prepare-release] ERROR: ${message}`)
  process.exit(2)
}

function parseCli(argv) {
  const opts = { version: null, code: null, dryRun: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
      continue
    }
    if (!arg.startsWith('--')) fail(`意外的位置参数: ${arg}（--help 查看用法）`)
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    const inline = eq >= 0 ? arg.slice(eq + 1) : null
    const readValue = () => {
      if (inline !== null) {
        if (inline === '') fail(`${name} 需要非空值`)
        return inline
      }
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) fail(`${name} 需要值`)
      return v
    }
    switch (name) {
      case '--version':
        opts.version = readValue()
        break
      case '--code':
        opts.code = readValue()
        break
      case '--dry-run':
        if (inline !== null) fail('--dry-run 不接受值')
        opts.dryRun = true
        break
      default:
        fail(`未知选项: ${name}（--help 查看用法）`)
    }
  }
  return opts
}

function readBuildGradle() {
  let text = ''
  try {
    text = fs.readFileSync(BUILD_GRADLE, 'utf8')
  } catch (error) {
    fail(`无法读取 ${relRepo(BUILD_GRADLE)}: ${error.message}`)
  }
  const lines = text.split('\n')
  const nameHits = []
  const codeHits = []
  lines.forEach((rawLine, idx) => {
    const cr = rawLine.endsWith('\r') ? '\r' : ''
    const body = cr ? rawLine.slice(0, -1) : rawLine
    const nm = body.match(NAME_LINE_RE)
    if (nm) nameHits.push({ idx, cr, body, match: nm, lineNo: idx + 1 })
    const cm = body.match(CODE_LINE_RE)
    if (cm) codeHits.push({ idx, cr, body, match: cm, lineNo: idx + 1 })
  })
  if (nameHits.length !== 1) {
    fail(`build.gradle 中 versionName 匹配到 ${nameHits.length} 处（期望恰好 1 处，如 versionName "1.0"）`)
  }
  if (codeHits.length !== 1) {
    fail(`build.gradle 中 versionCode 匹配到 ${codeHits.length} 处（期望恰好 1 处，如 versionCode 1）`)
  }
  const versionName = nameHits[0].match[3]
  const versionCodeRaw = codeHits[0].match[2]
  const versionCode = Number(versionCodeRaw)
  if (!versionName || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/u.test(versionName) || versionName.includes('..')) {
    fail(`build.gradle 当前 versionName 非法: ${versionName ?? '(missing)'}`)
  }
  if (!/^[1-9]\d*$/u.test(versionCodeRaw) || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    fail(`build.gradle 当前 versionCode 不是正整数: ${versionCodeRaw}`)
  }
  const appIdMatch = text.match(/applicationId\s+["']([^"']+)["']/u)
  return {
    text,
    lines,
    nameHit: nameHits[0],
    codeHit: codeHits[0],
    versionName,
    versionCode,
    applicationId: appIdMatch ? appIdMatch[1] : null,
  }
}

function validateRequest(opts, current) {
  if (opts.version === null && opts.code === null) {
    fail('缺少参数：--version 与 --code（--help 查看用法）')
  }
  if (opts.version === null) fail(`缺少参数：--version <X.Y.Z[-suffix]>（当前 build.gradle 为 ${current.versionName} / ${current.versionCode}）`)
  if (opts.code === null) fail(`缺少参数：--code <int>（当前 build.gradle 为 ${current.versionName} / ${current.versionCode}）`)

  const version = opts.version
  const codeRaw = opts.code
  if (PLACEHOLDER_VERSIONS.has(version)) {
    fail(`--version "${version}" 是占位版本，不能作为最终发布版本；请使用 X.Y.Z[-suffix]（如 1.5.6-android.1）`)
  }
  if (!VERSION_RE.test(version) || version.includes('..')) {
    fail(`--version 格式非法: ${JSON.stringify(version)}（要求 X.Y.Z 或 X.Y.Z-suffix，如 1.5.6-android.1 / 1.0.0-rc.1；拒绝占位 1.0 / 1）`)
  }
  if (!/^[1-9]\d*$/u.test(codeRaw)) {
    fail(`--code 必须为正整数（收到: ${JSON.stringify(codeRaw)}）`)
  }
  const code = Number(codeRaw)
  if (!Number.isSafeInteger(code)) fail(`--code 超出安全整数范围: ${codeRaw}`)
  if (code > MAX_VERSION_CODE) fail(`--code 超出 Android versionCode 上限 ${MAX_VERSION_CODE}（收到: ${code}）`)

  const sameVersion = version === current.versionName
  const sameCode = code === current.versionCode
  const alreadyApplied = sameVersion && sameCode
  if (!alreadyApplied && code <= current.versionCode) {
    fail(`versionCode 必须严格大于当前值 ${current.versionCode}（收到: ${code}${sameVersion ? '；versionName 未变化时 versionCode 仍需递增' : ''}）`)
  }

  const warnings = []
  if (!/-android\.\d+$/u.test(version)) {
    warnings.push(`versionName "${version}" 不符合推荐约定 <上游版本>-android.<构建号>（如 1.5.6-android.1）；如为有意采用的版本方案可忽略。`)
  }
  const androidMatch = version.match(/^(\d+)\.(\d+)\.(\d+)-android\.(\d+)$/u)
  if (androidMatch) {
    const [major, minor, patch, build] = androidMatch.slice(1).map(Number)
    const expected = major * 1000000 + minor * 10000 + patch * 100 + build
    if (expected !== code) {
      warnings.push(`versionCode ${code} 与清单公式（主*1_000_000+次*10_000+修订*100+构建号）计算的 ${expected} 不一致（仅提示；请确保相对上一版严格递增）。`)
    }
  }
  return { version, code, alreadyApplied, warnings }
}

function buildGradleUpdate(current, version, code) {
  const newLines = current.lines.slice()
  const changedLines = []
  const updateName = nameHit => {
    const [body, prefix, q, oldValue, q2, tail] = nameHit.match
    const newBody = `${prefix}${q}${version}${q2}${tail}`
    if (newBody === body) return false
    newLines[nameHit.idx] = newBody + nameHit.cr
    changedLines.push({ lineNo: nameHit.lineNo, field: 'versionName', oldValue, newValue: version, oldBody: body, newBody })
    return true
  }
  const updateCode = codeHit => {
    const [body, prefix, oldValue, tail] = codeHit.match
    const newBody = `${prefix}${code}${tail}`
    if (newBody === body) return false
    newLines[codeHit.idx] = newBody + codeHit.cr
    changedLines.push({ lineNo: codeHit.lineNo, field: 'versionCode', oldValue, newValue: String(code), oldBody: body, newBody })
    return true
  }
  updateName(current.nameHit)
  updateCode(current.codeHit)
  changedLines.sort((a, b) => a.lineNo - b.lineNo)
  const newText = changedLines.length ? newLines.join('\n') : current.text
  return { newText, changedLines, changed: changedLines.length > 0 }
}

function walkFiles(dir, prefix = '') {
  const out = []
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(abs, rel))
    else if (entry.isFile()) out.push({ rel, abs })
  }
  return out
}

function collectReleaseDocs() {
  if (!fs.existsSync(RELEASE_DOCS_DIR)) fail(`release-docs 目录不存在: ${relRepo(RELEASE_DOCS_DIR)}`)
  const docs = []
  for (const name of COMPLIANCE_FILES) {
    const abs = path.join(RELEASE_DOCS_DIR, name)
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail(`缺少发布文档: ${relRepo(abs)}`)
    docs.push({ rel: name, abs, bytes: fs.statSync(abs).size })
  }
  const licDir = path.join(RELEASE_DOCS_DIR, COMPLIANCE_LICENSES_DIR)
  if (!fs.existsSync(licDir) || !fs.statSync(licDir).isDirectory()) fail(`缺少发布文档目录: ${relRepo(licDir)}`)
  const licFiles = walkFiles(licDir, COMPLIANCE_LICENSES_DIR)
  if (!licFiles.length) fail(`发布文档目录为空: ${relRepo(licDir)}`)
  for (const f of licFiles) docs.push({ rel: f.rel, abs: f.abs, bytes: fs.statSync(f.abs).size })
  return docs
}

function planDocsForTarget(docs, targetRoot) {
  let targetExists = false
  try {
    targetExists = fs.existsSync(targetRoot) && fs.statSync(targetRoot).isDirectory()
  } catch {
    targetExists = false
  }
  const items = docs.map(doc => {
    const dst = path.join(targetRoot, ...doc.rel.split('/'))
    let state = 'add'
    try {
      if (fs.existsSync(dst) && fs.statSync(dst).isFile()) {
        const same = fs.readFileSync(dst).equals(fs.readFileSync(doc.abs))
        state = same ? 'unchanged' : 'update'
      }
    } catch {
      state = 'add'
    }
    return { rel: doc.rel, src: doc.abs, dst, bytes: doc.bytes, state }
  })
  return { targetRoot, target: relRepo(targetRoot), exists: targetExists, items }
}

function applyDocsPlan(plan, { dryRun }) {
  const result = {
    target: plan.target,
    totalDocs: plan.items.length,
    changedFiles: 0,
    changedBytes: 0,
    copiedFiles: 0,
    copiedBytes: 0,
    unchangedFiles: 0,
    files: [],
  }
  for (const item of plan.items) {
    if (item.state === 'unchanged') {
      result.unchangedFiles++
      result.files.push({ rel: item.rel, action: 'unchanged', bytes: item.bytes })
      continue
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(item.dst), { recursive: true })
      fs.copyFileSync(item.src, item.dst)
      result.copiedFiles++
      result.copiedBytes += item.bytes
    }
    result.changedFiles++
    result.changedBytes += item.bytes
    result.files.push({ rel: item.rel, action: dryRun ? `would-${item.state}` : item.state, bytes: item.bytes })
  }
  return result
}

function main() {
  const opts = parseCli(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP)
    return
  }

  const current = readBuildGradle()
  const req = validateRequest(opts, current)
  const docs = collectReleaseDocs()
  if (!fs.existsSync(WWW_DIR) || !fs.statSync(WWW_DIR).isDirectory()) {
    fail(`目标目录不存在: ${relRepo(WWW_DIR)}（请先部署上游 www）`)
  }

  const plans = [planDocsForTarget(docs, WWW_DIR)]
  const assetsPublicExists = fs.existsSync(ASSETS_PUBLIC_DIR) && fs.statSync(ASSETS_PUBLIC_DIR).isDirectory()
  if (assetsPublicExists) plans.push(planDocsForTarget(docs, ASSETS_PUBLIC_DIR))

  const gradleUpdate = buildGradleUpdate(current, req.version, req.code)

  // 所有校验与计划在写入前完成；--dry-run 绝不会进行任何写操作。
  console.log(`[prepare-release] 模式: ${opts.dryRun ? 'dry-run（不写任何文件）' : '写入模式'}`)
  console.log(`[prepare-release] 仓库根: ${repoRoot}`)
  console.log(
    `[prepare-release] build.gradle: ${relRepo(BUILD_GRADLE)}` +
      (current.applicationId ? ` (applicationId=${current.applicationId})` : ''),
  )
  for (const w of req.warnings) console.log(`[prepare-release] WARN: ${w}`)

  if (gradleUpdate.changed) {
    console.log(
      `[prepare-release] 版本变更${opts.dryRun ? '（diff，未写入）' : ''}: ` +
        `versionName ${current.versionName} -> ${req.version}, versionCode ${current.versionCode} -> ${req.code}`,
    )
    for (const ch of gradleUpdate.changedLines) {
      console.log(`  - ${ch.lineNo}: ${ch.oldBody}`)
      console.log(`  + ${ch.lineNo}: ${ch.newBody}`)
    }
    if (!opts.dryRun) {
      fs.writeFileSync(BUILD_GRADLE, gradleUpdate.newText, 'utf8')
      console.log(`[prepare-release] 已写入 ${relRepo(BUILD_GRADLE)}（仅替换 versionName/versionCode 字段）`)
    }
  } else {
    console.log(
      `[prepare-release] build.gradle 版本无变化: versionName="${current.versionName}" versionCode=${current.versionCode}` +
        (req.alreadyApplied ? '（已是目标版本）' : ''),
    )
  }

  const docResults = []
  for (const plan of plans) {
    const result = applyDocsPlan(plan, { dryRun: opts.dryRun })
    docResults.push(result)
    const verb = opts.dryRun ? '将复制' : '已复制'
    console.log(
      `[prepare-release] 合规文档 -> ${result.target}: ${verb} ${result.changedFiles} 个文件（${result.changedBytes} B / ${formatBytes(result.changedBytes)}），` +
        `已一致 ${result.unchangedFiles} 个（未改动）`,
    )
    for (const f of result.files) {
      if (f.action === 'unchanged') continue
      const label = opts.dryRun ? `  [dry-run] ${f.action}: ${result.target}/${f.rel} (${f.bytes} B)` : `  [${f.action}] ${result.target}/${f.rel} (${f.bytes} B)`
      console.log(label)
    }
  }
  if (!assetsPublicExists) {
    console.log(
      `[prepare-release] 可选同步跳过: ${relRepo(ASSETS_PUBLIC_DIR)} 不存在（仅复制到 ${relRepo(WWW_DIR)}）`,
    )
  }

  const anyChange = gradleUpdate.changed || docResults.some(r => r.changedFiles > 0)
  const summary = {
    dryRun: opts.dryRun,
    repoRoot,
    buildGradle: relRepo(BUILD_GRADLE),
    version: {
      from: current.versionName,
      to: req.version,
      codeFrom: current.versionCode,
      codeTo: req.code,
      changed: gradleUpdate.changed,
      alreadyApplied: req.alreadyApplied,
      placeholderFrom: current.versionName === '1.0' && current.versionCode === 1,
    },
    docs: {
      source: relRepo(RELEASE_DOCS_DIR),
      sourceFiles: docs.length,
      targets: docResults.map(r => ({
        target: r.target,
        totalDocs: r.totalDocs,
        changedFiles: r.changedFiles,
        changedBytes: r.changedBytes,
        copiedFiles: r.copiedFiles,
        copiedBytes: r.copiedBytes,
        unchangedFiles: r.unchangedFiles,
      })),
      assetsPublicSynced: assetsPublicExists,
      assetsPublicSkippedReason: assetsPublicExists ? null : 'assets/public 不存在',
    },
    warnings: req.warnings,
    changed: anyChange,
  }
  if (!anyChange) {
    console.log('[prepare-release] 无变化（版本号与合规文档均已与目标一致）。')
  } else {
    console.log(
      `[prepare-release] ${opts.dryRun ? 'dry-run 完成' : '完成'}: ` +
        `build.gradle ${gradleUpdate.changed ? (opts.dryRun ? '将更新' : '已更新') : '无变化'}；合规文档 ` +
        docResults.map(r => `${r.target} ${opts.dryRun ? '将复制' : '已复制'} ${r.changedFiles} 个（${r.changedBytes} B）`).join('；'),
    )
  }
  console.log(`[prepare-release] 摘要: ${JSON.stringify(summary, null, 2)}`)
}

main()
