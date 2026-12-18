#!/usr/bin/env node
// 宿主持久层测试汇总（P4-7）：按顺序运行 host/sqlite、electron-shim、entry、llm、knowledge。
// 用法：node 安卓移植/ci/host-tests.mjs [--out <file>] [--no-install] [--only sqlite,entry] [--verbose]
// 说明：
//   - 各包 test 脚本以各自 package.json 为准：sqlite(build + node --test)、electron-shim(npm test)、
//     entry(build + node --test + smoke)、llm(npm test = build + node --test + smoke)、
//     knowledge(npm test = build + build-compat + node --expose-gc --test)。
//   - 若包内缺少 node_modules 且存在 package-lock.json，默认执行 `npm ci --ignore-scripts --no-audit --no-fund`
//     （--no-install 可关闭）。esbuild/tsc 在根 node_modules 缺失时自动回退到 host/llm 等子包已安装的副本，
//     通过 ESBUILD_PATH / TSC_PATH 传给 sqlite/electron-shim 的构建脚本（CI 上无需安装根目录依赖）。
//   - 每步输出写入 安卓移植/ci/out/logs/<pkg>-<step>.log，汇总写入 安卓移植/ci/out/host-tests-summary.json。
import fs from 'node:fs'
import path from 'node:path'
import {
  ciDir,
  repoRoot,
  portRoot,
  outDir,
  logsDir,
  ensureDir,
  writeJson,
  relRepo,
  runCommand,
  resolveNodeCli,
  parseNodeTestSummary,
  parseArgs,
  stripAnsi,
  formatDuration,
  formatBytes,
  nowIso,
} from './lib/common.mjs'

const HOST_DIR = path.join(portRoot, 'host')
const DEFAULT_OUT = path.join(outDir, 'host-tests-summary.json')

const HELP = `用法: node 安卓移植/ci/host-tests.mjs [选项]

选项:
  --out <file>       汇总 JSON 输出路径（默认 安卓移植/ci/out/host-tests-summary.json）
  --no-install       不自动执行 npm ci（默认在缺 node_modules 且存在 package-lock.json 时安装）
  --only <a,b>       只运行指定包（sqlite,electron-shim,entry,llm,knowledge）
  --verbose          额外回显 npm ci 输出（测试步骤始终回显）
  --help, -h         显示帮助

退出码: 0 = 全部通过；1 = 存在失败；2 = 参数/环境错误。`

const npmCli = resolveNodeCli('npm')
const nodeStep = (args) => ({ command: process.execPath, args })
const npmStep = (args) => ({ command: npmCli.command, args: [...npmCli.baseArgs, ...args], shell: npmCli.shell })

const PACKAGES = [
  {
    name: 'sqlite',
    dir: 'host/sqlite',
    description: 'better-sqlite3 → node:sqlite 适配层',
    steps: [
      { name: 'build', ...nodeStep(['scripts/build.mjs']) },
      { name: 'test', ...nodeStep(['--test']), parse: 'node-test' },
    ],
  },
  {
    name: 'electron-shim',
    dir: 'host/electron-shim',
    description: 'Electron API 垫片（npm test：build + smoke + tsc + node --test）',
    steps: [{ name: 'test', ...npmStep(['test']), parse: 'node-test' }],
  },
  {
    name: 'entry',
    dir: 'host/entry',
    description: '宿主入口垂直切片（build + node --test + smoke）',
    steps: [
      { name: 'build', ...nodeStep(['scripts/build.mjs']) },
      { name: 'test', ...nodeStep(['--test', 'test/']), parse: 'node-test' },
      { name: 'smoke', ...nodeStep(['dist/pagekin-host.mjs', '--smoke']), parse: 'smoke-json' },
    ],
  },
  {
    name: 'llm',
    dir: 'host/llm',
    description: 'LLM 协议层（npm test：build + node --test + smoke）',
    steps: [{ name: 'test', ...npmStep(['test']), parse: 'node-test+smoke' }],
  },
  {
    name: 'knowledge',
    dir: 'host/knowledge',
    description: '知识库 SQLite 替代层（npm test：build + build-compat + node --expose-gc --test）',
    steps: [{ name: 'test', ...npmStep(['test']), parse: 'node-test' }],
  },
]

function fail(message) {
  console.error(`[host-tests] ${message}`)
  process.exit(2)
}

function extractJsonObject(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2), {
      booleans: ['no-install', 'verbose'],
      values: ['out', 'only'],
    })
  } catch (error) {
    fail(error.message)
  }
  if (opts.help) {
    console.log(HELP)
    return
  }

  const selected = opts.only
    ? opts.only.split(',').map((s) => s.trim()).filter(Boolean)
    : PACKAGES.map((p) => p.name)
  const known = new Set(PACKAGES.map((p) => p.name))
  const unknown = selected.filter((n) => !known.has(n))
  if (unknown.length) fail(`--only 含未知包: ${unknown.join(', ')}（可选: ${[...known].join(', ')}）`)
  if (!selected.length) fail('--only 为空')

  const outFile = opts.out ? path.resolve(process.cwd(), opts.out) : DEFAULT_OUT
  ensureDir(logsDir)
  ensureDir(path.dirname(outFile))

  const startedAt = nowIso()
  const t0 = Date.now()
  const installs = []
  const packages = selected.map((n) => PACKAGES.find((p) => p.name === n))

  console.log(`[host-tests] root=${repoRoot}`)
  console.log(`[host-tests] node=${process.version} platform=${process.platform}-${process.arch}`)
  console.log(`[host-tests] packages=${selected.join(' -> ')}`)

  // 1) 安装各包依赖（仅缺 node_modules 且有 lockfile 的包）
  if (!opts['no-install']) {
    for (const pkg of packages) {
      const dir = path.join(portRoot, pkg.dir)
      const nm = path.join(dir, 'node_modules')
      const lock = path.join(dir, 'package-lock.json')
      if (!fs.existsSync(lock) || fs.existsSync(nm)) continue
      const logFile = path.join(logsDir, `${pkg.name}-npm-ci.log`)
      console.log(`\n[host-tests] install ${pkg.name}: npm ci --ignore-scripts --no-audit --no-fund`)
      const res = await runCommand({
        ...npmStep(['ci', '--ignore-scripts', '--no-audit', '--no-fund']),
        cwd: dir,
        logFile,
        echo: Boolean(opts.verbose),
      })
      installs.push({
        package: pkg.name,
        command: `npm ci --ignore-scripts --no-audit --no-fund`,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        log: relRepo(logFile),
      })
      if (res.exitCode !== 0) console.error(`[host-tests] npm ci 失败: ${pkg.name} (exit ${res.exitCode})`)
    }
  }

  // 2) 解析 esbuild / tsc 路径（根 node_modules 缺失时回退到子包已安装的副本）
  const toolEnv = { ...process.env }
  delete toolEnv.npm_config_prefix
  const tools = {}
  const firstExisting = (list) => list.find((p) => p && fs.existsSync(p)) ?? null
  const esbuildCandidates = [
    toolEnv.ESBUILD_PATH,
    path.join(repoRoot, 'node_modules', 'esbuild'),
    ...['llm', 'knowledge', 'entry'].map((n) => path.join(HOST_DIR, n, 'node_modules', 'esbuild')),
    path.join(portRoot, 'poc', 'node-host', 'node_modules', 'esbuild'),
  ]
  const esbuildFound = firstExisting(esbuildCandidates)
  if (esbuildFound) {
    toolEnv.ESBUILD_PATH = esbuildFound
    tools.esbuild = esbuildFound.startsWith(repoRoot) ? relRepo(esbuildFound) : esbuildFound
  }
  const tscCandidates = [
    toolEnv.TSC_PATH,
    path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
    ...['llm', 'knowledge', 'entry'].map((n) => path.join(HOST_DIR, n, 'node_modules', 'typescript', 'bin', 'tsc')),
  ]
  const tscFound = firstExisting(tscCandidates)
  if (tscFound) {
    toolEnv.TSC_PATH = tscFound
    tools.tsc = tscFound.startsWith(repoRoot) ? relRepo(tscFound) : tscFound
  }

  // 3) 顺序执行
  let failed = false
  for (const pkg of packages) {
    const dir = path.join(portRoot, pkg.dir)
    const installFailed = installs.some((i) => i.package === pkg.name && i.exitCode !== 0)
    const pkgOut = {
      name: pkg.name,
      description: pkg.description,
      dir: relRepo(dir),
      status: 'passed',
      durationMs: 0,
      tests: null,
      smoke: null,
      steps: [],
    }
    if (!fs.existsSync(dir)) {
      pkgOut.status = 'failed'
      pkgOut.error = `目录不存在: ${relRepo(dir)}`
      failed = true
      results.push(pkgOut)
      continue
    }
    if (installFailed) {
      pkgOut.status = 'failed'
      pkgOut.error = 'npm ci 失败，跳过测试步骤'
      failed = true
      pkgOut.durationMs = 0
      results.push(pkgOut)
      continue
    }

    console.log(`\n${'='.repeat(72)}\n[host-tests] ${pkg.name} — ${pkg.description}\n${'='.repeat(72)}`)
    const pkgStart = Date.now()
    for (const step of pkg.steps) {
      const logFile = path.join(logsDir, `${pkg.name}-${step.name}.log`)
      const cmdText = `${step.command} ${step.args.map((a) => (/[\s"]/u.test(a) ? JSON.stringify(a) : a)).join(' ')}`
      console.log(`\n[host-tests] ${pkg.name}/${step.name}: ${cmdText}`)
      const res = await runCommand({
        command: step.command,
        args: step.args,
        cwd: dir,
        env: toolEnv,
        logFile,
        echo: true,
        shell: Boolean(step.shell),
      })
      const stepOut = {
        name: step.name,
        command: cmdText,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        log: relRepo(logFile),
      }
      const combined = `${res.stdout}\n${res.stderr}`
      if (step.parse === 'node-test' || step.parse === 'node-test+smoke') {
        const sum = parseNodeTestSummary(combined)
        if (sum) {
          stepOut.tests = sum
          pkgOut.tests = sum
        }
        const smokeMatch = stripAnsi(combined).match(/smoke\s+(\d+)\/(\d+)/u)
        if (smokeMatch) {
          stepOut.smoke = { passed: Number(smokeMatch[1]), total: Number(smokeMatch[2]) }
          pkgOut.smoke = stepOut.smoke
        }
      } else if (step.parse === 'smoke-json') {
        const json = extractJsonObject(res.stdout)
        if (json && Array.isArray(json.checks)) {
          const checksPassed = json.checks.filter((c) => c && c.ok === true).length
          const smoke = { ok: json.ok === true, checksPassed, checksTotal: json.checks.length }
          stepOut.smoke = smoke
          pkgOut.smoke = smoke
        } else {
          stepOut.smoke = { ok: false, parsed: false }
          pkgOut.smoke = stepOut.smoke
        }
      }
      pkgOut.steps.push(stepOut)
      if (res.exitCode !== 0) {
        pkgOut.status = 'failed'
        pkgOut.failedStep = step.name
        failed = true
        break
      }
    }
    pkgOut.durationMs = Date.now() - pkgStart
    results.push(pkgOut)
  }

  // 4) 汇总
  const totals = {
    packages: results.length,
    passedPackages: results.filter((p) => p.status === 'passed').length,
    failedPackages: results.filter((p) => p.status === 'failed').length,
    tests: 0,
    pass: 0,
    fail: 0,
    skipped: 0,
    smokeChecks: 0,
    smokeChecksPassed: 0,
  }
  for (const p of results) {
    if (p.tests) {
      totals.tests += p.tests.tests ?? 0
      totals.pass += p.tests.pass ?? 0
      totals.fail += p.tests.fail ?? 0
      totals.skipped += p.tests.skipped ?? 0
    }
    if (p.smoke) {
      if (typeof p.smoke.checksTotal === 'number') {
        totals.smokeChecks += p.smoke.checksTotal
        totals.smokeChecksPassed += p.smoke.checksPassed
      } else if (typeof p.smoke.total === 'number') {
        totals.smokeChecks += p.smoke.total
        totals.smokeChecksPassed += p.smoke.passed
      }
    }
  }
  const status = failed || totals.fail > 0 || totals.failedPackages > 0 ? 'failed' : 'passed'
  const summary = {
    schemaVersion: 1,
    kind: 'host-tests',
    status,
    startedAt,
    finishedAt: nowIso(),
    durationMs: Date.now() - t0,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cwd: relRepo(repoRoot),
    command: ['node', '安卓移植/ci/host-tests.mjs', ...process.argv.slice(2)],
    tools,
    installs,
    packages: results,
    totals,
  }
  writeJson(outFile, summary)

  console.log(`\n${'='.repeat(72)}\n[host-tests] 汇总 (${status})  total ${formatDuration(summary.durationMs)}\n${'='.repeat(72)}`)
  for (const p of results) {
    const t = p.tests ? `${p.tests.pass ?? '?'}/${p.tests.tests ?? '?'} tests` : 'no-test-summary'
    const s = p.smoke
      ? typeof p.smoke.checksTotal === 'number'
        ? ` smoke ${p.smoke.checksPassed}/${p.smoke.checksTotal}${p.smoke.ok ? '' : ' (FAIL)'}`
        : ` smoke ${p.smoke.passed}/${p.smoke.total}`
      : ''
    console.log(`  ${p.status === 'passed' ? 'PASS' : 'FAIL'}  ${p.name.padEnd(14)} ${formatDuration(p.durationMs).padStart(7)}  ${t}${s}${p.error ? `  (${p.error})` : ''}`)
  }
  console.log(`  TOTAL: packages ${totals.passedPackages}/${totals.packages} passed, tests ${totals.pass}/${totals.tests} passed, smoke checks ${totals.smokeChecksPassed}/${totals.smokeChecks}`)
  console.log(`[host-tests] summary -> ${outFile}`)

  if (status !== 'passed') process.exit(1)
}

const results = []
main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exit(1)
})
