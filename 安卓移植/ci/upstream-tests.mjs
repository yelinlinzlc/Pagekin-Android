#!/usr/bin/env node
// 上游静态检查 / 单测批次（P4-7）：
//   typecheck: pnpm exec tsc --noEmit
//   node:      fast = 选定 mobile/editor/settings 等 13 个 node 单测文件；full = 全部 node 单测（vitest run）
//   browser:   fast = 选定 mobile/shell/settings/library/editor 等基础 .browser.tsx
//              + 动态发现的所有 src/**/mobile*.browser.tsx；
//              full = 全部 .browser.tsx（vitest.browser.config.ts，串行，耗时很长）
// 用法：node 安卓移植/ci/upstream-tests.mjs [--mode fast|full] [--out <file>] [--no-install]
//        [--only typecheck,node,browser] [--verbose]
// 说明：
//   - pnpm 必须是 11.x（上游 pnpm-lock/workspace 格式）；PATH 上的 pnpm 不是 11.x（例如本机全局 9.15.9）时
//     自动回退 `npx --yes pnpm@11.11.0`；也可用环境变量 PAGEKIN_PNPM 指定 pnpm 可执行文件。
//   - 根 node_modules 缺失且未传 --no-install 时先执行 `pnpm install --ignore-scripts --frozen-lockfile`。
//   - browser 步骤：若环境未设置 AI_NOVEL_VITEST_CHROMIUM 且本机没有 Playwright chromium 缓存，
//     Windows/macOS/Linux 上自动探测本机 Edge/Chrome 并作为 vitest 的 executablePath（CI 请先
//     `pnpm exec playwright install --with-deps chromium`，此时会使用 Playwright 自带 chromium）。
//   - 日志：安卓移植/ci/out/logs/upstream-<step>.log；汇总：安卓移植/ci/out/upstream-tests-summary.json。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  repoRoot,
  outDir,
  logsDir,
  ensureDir,
  writeJson,
  readJson,
  relRepo,
  runCommand,
  resolveNodeCli,
  parseVitestSummary,
  parseArgs,
  stripAnsi,
  formatDuration,
  nowIso,
  isWindows,
} from './lib/common.mjs'

const DEFAULT_OUT = path.join(outDir, 'upstream-tests-summary.json')

const FAST_NODE_FILES = [
  'src/components/editor/mobile/__tests__/find-replace-model.test.ts',
  'src/components/editor/mobile/__tests__/mobile-editor-components.test.tsx',
  'src/components/editor/mobile/__tests__/mobile-editor-model.test.ts',
  'src/components/mobile/__tests__/MobileStageNav.test.tsx',
  'src/components/settings/__tests__/model-settings-contract.test.ts',
  'src/components/settings/__tests__/reasoning-policy-settings.test.tsx',
  'src/components/settings/__tests__/settings-branding.test.ts',
  'src/stores/__tests__/editor-discard.test.ts',
  'src/stores/__tests__/editor-exit-save.test.ts',
  'src/stores/__tests__/editor-store-project-tabs.test.ts',
  'src/stores/__tests__/editor-store-save-settle.test.ts',
  'src/services/__tests__/editor-chapter-context.test.ts',
  'src/services/__tests__/editor-inline-generation.test.ts',
]

const FAST_BROWSER_BASE_FILES = [
  'src/components/mobile/__tests__/mobile-stage-nav.browser.tsx',
  'src/components/mobile/__tests__/MobileSheet.browser.tsx',
  'src/components/stage/__tests__/stage-shell-mobile.browser.tsx',
  'src/components/stage/settings/__tests__/settings-mobile.browser.tsx',
  'src/components/stage/library/__tests__/mobile-library.browser.tsx',
  'src/components/stage/library/__tests__/library.browser.tsx',
  'src/components/editor/mobile/__tests__/mobile-editor-components.browser.tsx',
  'src/components/editor/mobile/__tests__/MobileCodeMirrorEditor.browser.tsx',
  'src/components/stage/chapter/__tests__/mobile-chapter-editor.browser.tsx',
  'src/components/stage/chapter/__tests__/mobile-review.browser.tsx',
  'src/components/stage/chapter/__tests__/mobile-annotation.browser.tsx',
]

// 动态纳入 src 下所有 mobile*.browser.tsx（如 mobile-architecture / mobile-blueprint /
// mobile-plot / mobile-tools / mobile-root-shell / mobile-work-menu-stats 及后续 D3-4j 新增），
// 避免新移动套件在 CI fast 模式漏跑。
function discoverMobileBrowserFiles() {
  const found = []
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && /^mobile.*\.browser\.tsx$/iu.test(entry.name)) {
        found.push(path.relative(repoRoot, full).split(path.sep).join('/'))
      }
    }
  }
  walk(path.join(repoRoot, 'src'))
  return found
}

const FAST_BROWSER_FILES = [...new Set([...FAST_BROWSER_BASE_FILES, ...discoverMobileBrowserFiles()])].sort((a, b) => {
  const baseA = FAST_BROWSER_BASE_FILES.indexOf(a)
  const baseB = FAST_BROWSER_BASE_FILES.indexOf(b)
  if (baseA !== -1 && baseB !== -1) return baseA - baseB
  if (baseA !== -1) return -1
  if (baseB !== -1) return 1
  return a.localeCompare(b)
})

const HELP = `用法: node 安卓移植/ci/upstream-tests.mjs [选项]

选项:
  --mode <fast|full>   测试批次（默认 fast）
                         fast: 13 个 node 文件 + 基础 browser 文件 + 全部 mobile*.browser.tsx + tsc
                         full: 全部 node 单测 + 全部 browser 单测 + tsc
  --out <file>         汇总 JSON 路径（默认 安卓移植/ci/out/upstream-tests-summary.json）
  --no-install         不自动执行 pnpm install（默认缺 node_modules 时安装）
  --only <a,b>         只运行指定步骤（typecheck,node,browser）
  --verbose            额外回显 pnpm install 输出（测试步骤始终回显）
  --help, -h           显示帮助

退出码: 0 = 全部通过；1 = 存在失败；2 = 参数/环境错误。`

function fail(message) {
  console.error(`[upstream-tests] ${message}`)
  process.exit(2)
}

function resolvePnpm() {
  const explicit = process.env.PAGEKIN_PNPM
  if (explicit) {
    return { command: explicit, baseArgs: [], shell: isWindows && /\.(cmd|bat)$/iu.test(explicit), version: 'env', source: 'PAGEKIN_PNPM' }
  }
  const probe = spawnSync(isWindows ? 'pnpm.cmd' : 'pnpm', ['--version'], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: isWindows,
    windowsHide: true,
    timeout: 20000,
  })
  const out = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`
  const m = out.match(/\b(11\.\d+\.\d+)\b/u)
  if (probe.status === 0 && m) {
    return { command: 'pnpm', baseArgs: [], shell: isWindows, version: m[1], source: 'path' }
  }
  const npx = resolveNodeCli('npx')
  return {
    command: npx.command,
    baseArgs: [...npx.baseArgs, '--yes', 'pnpm@11.11.0'],
    shell: npx.shell,
    version: '11.11.0',
    source: 'npx-fallback',
  }
}

function detectLocalBrowser(env) {
  if (env.AI_NOVEL_VITEST_CHROMIUM) return { path: env.AI_NOVEL_VITEST_CHROMIUM, source: 'env:AI_NOVEL_VITEST_CHROMIUM' }
  const playwrightDirs = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    isWindows ? path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright') : null,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean)
  for (const dir of playwrightDirs) {
    try {
      if (fs.existsSync(dir) && fs.readdirSync(dir).some((n) => /^chromium/iu.test(n))) return null
    } catch {
      /* ignore */
    }
  }
  const candidates = isWindows
    ? [
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      ]
    : [
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return { path: candidate, source: 'auto-detected-local-browser' }
  }
  return null
}

function pkgVersion(rel) {
  return readJson(path.join(repoRoot, rel, 'package.json'))?.version ?? null
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2), {
      booleans: ['no-install', 'verbose'],
      values: ['mode', 'out', 'only'],
    })
  } catch (error) {
    fail(error.message)
  }
  if (opts.help) {
    console.log(HELP)
    return
  }
  const mode = opts.mode ?? 'fast'
  if (!['fast', 'full'].includes(mode)) fail(`--mode 只能是 fast 或 full（收到: ${mode}）`)
  const allStepNames = ['typecheck', 'node', 'browser']
  const selected = opts.only ? opts.only.split(',').map((s) => s.trim()).filter(Boolean) : allStepNames
  const unknown = selected.filter((s) => !allStepNames.includes(s))
  if (unknown.length) fail(`--only 含未知步骤: ${unknown.join(', ')}（可选: ${allStepNames.join(', ')}）`)
  if (!selected.length) fail('--only 为空')

  const outFile = opts.out ? path.resolve(process.cwd(), opts.out) : DEFAULT_OUT
  ensureDir(logsDir)
  ensureDir(path.dirname(outFile))

  const t0 = Date.now()
  const startedAt = nowIso()
  const notes = []
  const installed = { performed: false, exitCode: null, durationMs: 0, log: null }
  const pnpmInfo = resolvePnpm()
  const pnpmRun = (args) => ({ command: pnpmInfo.command, args: [...pnpmInfo.baseArgs, ...args], shell: pnpmInfo.shell })
  const cmdText = (c) => `${c.command} ${c.args.map((a) => (/[\s"]/u.test(a) ? JSON.stringify(a) : a)).join(' ')}`
  const env = { ...process.env }

  console.log(`[upstream-tests] root=${repoRoot}`)
  console.log(`[upstream-tests] node=${process.version} platform=${process.platform}-${process.arch} mode=${mode}`)
  console.log(`[upstream-tests] pnpm=${pnpmInfo.version} (source=${pnpmInfo.source})`)

  // 1) 安装上游依赖
  if (!fs.existsSync(path.join(repoRoot, 'node_modules'))) {
    if (opts['no-install']) fail('node_modules 不存在且传入了 --no-install；请先执行 pnpm install --ignore-scripts --frozen-lockfile')
    console.log('[upstream-tests] node_modules 缺失，执行 pnpm install --ignore-scripts --frozen-lockfile ...')
    const installLog = path.join(logsDir, 'upstream-pnpm-install.log')
    const res = await runCommand({
      ...pnpmRun(['install', '--ignore-scripts', '--frozen-lockfile']),
      cwd: repoRoot,
      env,
      logFile: installLog,
      echo: Boolean(opts.verbose),
    })
    installed.performed = true
    installed.exitCode = res.exitCode
    installed.durationMs = res.durationMs
    installed.log = relRepo(installLog)
    console.log(`[upstream-tests] pnpm install exit=${res.exitCode} (${formatDuration(res.durationMs)})`)
    if (res.exitCode !== 0) {
      const summary = baseSummary('failed', [])
      summary.error = 'pnpm install 失败'
      writeJson(outFile, summary)
      process.exit(1)
    }
  }

  // 2) 校验 fast 选定文件存在
  if (mode === 'fast') {
    const missing = []
    if (selected.includes('node')) for (const f of FAST_NODE_FILES) if (!fs.existsSync(path.join(repoRoot, f))) missing.push(f)
    if (selected.includes('browser')) for (const f of FAST_BROWSER_FILES) if (!fs.existsSync(path.join(repoRoot, f))) missing.push(f)
    if (missing.length) fail(`fast 模式选定文件不存在（上游可能已重命名）:\n  ${missing.join('\n  ')}`)
  }

  // 3) browser 可执行文件探测
  let browserExec = null
  if (selected.includes('browser')) {
    browserExec = detectLocalBrowser(env)
    if (browserExec && !env.AI_NOVEL_VITEST_CHROMIUM) {
      env.AI_NOVEL_VITEST_CHROMIUM = browserExec.path
      console.log(`[upstream-tests] 未发现 Playwright chromium 缓存，自动使用本机浏览器: ${browserExec.path}`)
      notes.push(`browser 使用本机浏览器 ${browserExec.path}（${browserExec.source}）；CI 请安装 Playwright chromium`)
    } else if (browserExec) {
      console.log(`[upstream-tests] AI_NOVEL_VITEST_CHROMIUM=${browserExec.path}`)
    }
  }

  // 4) 构造步骤
  const stepsPlan = []
  if (selected.includes('typecheck')) {
    stepsPlan.push({ name: 'typecheck', ...pnpmRun(['exec', 'tsc', '--noEmit']), summaryKind: 'typecheck' })
  }
  if (selected.includes('node')) {
    if (mode === 'fast') {
      stepsPlan.push({ name: 'node', ...pnpmRun(['exec', 'vitest', 'run', ...FAST_NODE_FILES]), summaryKind: 'vitest' })
    } else {
      stepsPlan.push({ name: 'node', ...pnpmRun(['exec', 'vitest', 'run']), summaryKind: 'vitest' })
    }
  }
  if (selected.includes('browser')) {
    const base = ['exec', 'vitest', 'run', '--config', 'vitest.browser.config.ts']
    if (mode === 'fast') stepsPlan.push({ name: 'browser', ...pnpmRun([...base, ...FAST_BROWSER_FILES]), summaryKind: 'vitest' })
    else stepsPlan.push({ name: 'browser', ...pnpmRun(base), summaryKind: 'vitest' })
  }

  // 5) 顺序执行
  const stepsOut = []
  let failed = false
  for (const step of stepsPlan) {
    const logFile = path.join(logsDir, `upstream-${step.name}.log`)
    const command = cmdText(step)
    console.log(`\n${'='.repeat(72)}\n[upstream-tests] ${step.name}: ${command}\n${'='.repeat(72)}`)
    const res = await runCommand({
      command: step.command,
      args: step.args,
      cwd: repoRoot,
      env,
      logFile,
      echo: true,
      shell: Boolean(step.shell),
    })
    const combined = `${res.stdout}\n${res.stderr}`
    const stepOut = {
      name: step.name,
      command,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      log: relRepo(logFile),
    }
    if (step.summaryKind === 'vitest') {
      const sum = parseVitestSummary(combined)
      if (sum) stepOut.summary = sum
    } else if (step.summaryKind === 'typecheck') {
      stepOut.summary = { clean: res.exitCode === 0, diagnostics: stripAnsi(combined).trim().split(/\r?\n/u).filter((l) => /error TS\d+/u.test(l)).slice(0, 20) }
      if (stepOut.summary.diagnostics.length === 0) delete stepOut.summary.diagnostics
    }
    stepsOut.push(stepOut)
    if (res.exitCode !== 0) {
      failed = true
      break
    }
  }

  // 6) 汇总
  const summary = {
    schemaVersion: 1,
    kind: 'upstream-tests',
    mode,
    status: failed ? 'failed' : 'passed',
    startedAt,
    finishedAt: nowIso(),
    durationMs: Date.now() - t0,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cwd: relRepo(repoRoot),
    command: ['node', '安卓移植/ci/upstream-tests.mjs', ...process.argv.slice(2)],
    pnpm: { version: pnpmInfo.version, source: pnpmInfo.source, command: pnpmInfo.command },
    tools: {
      typescript: pkgVersion('node_modules/typescript'),
      vitest: pkgVersion('node_modules/vitest'),
      playwright: pkgVersion('node_modules/playwright'),
    },
    install: installed,
    selection:
      mode === 'fast'
        ? {
            nodeFiles: selected.includes('node') ? FAST_NODE_FILES.length : 0,
            browserFiles: selected.includes('browser') ? FAST_BROWSER_FILES.length : 0,
            nodeFileList: selected.includes('node') ? FAST_NODE_FILES : undefined,
            browserFileList: selected.includes('browser') ? FAST_BROWSER_FILES : undefined,
          }
        : { nodeFiles: 'all', browserFiles: 'all' },
    browser: browserExec ? { executablePath: browserExec.path, source: browserExec.source } : { executablePath: null, source: 'playwright-default' },
    notes,
    steps: stepsOut,
  }
  writeJson(outFile, summary)

  console.log(`\n${'='.repeat(72)}\n[upstream-tests] 汇总 (${summary.status})  total ${formatDuration(summary.durationMs)}\n${'='.repeat(72)}`)
  for (const s of stepsOut) {
    let detail = ''
    if (s.summary?.tests) {
      detail = ` files ${s.summary.files?.passed ?? '?'}/${s.summary.files?.total ?? '?'}, tests ${s.summary.tests.passed}/${s.summary.tests.total} passed`
      if (s.summary.tests.failed) detail += `, ${s.summary.tests.failed} failed`
    } else if (s.summary?.clean === true) {
      detail = ' clean'
    }
    console.log(`  ${s.exitCode === 0 ? 'PASS' : 'FAIL'}  ${s.name.padEnd(10)} ${formatDuration(s.durationMs).padStart(7)}${detail}`)
  }
  console.log(`[upstream-tests] summary -> ${outFile}`)
  if (failed) process.exit(1)
}

function baseSummary(status, steps) {
  return {
    schemaVersion: 1,
    kind: 'upstream-tests',
    mode: 'fast',
    status,
    startedAt: nowIso(),
    finishedAt: nowIso(),
    durationMs: 0,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cwd: relRepo(repoRoot),
    steps,
  }
}

main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exit(1)
})
