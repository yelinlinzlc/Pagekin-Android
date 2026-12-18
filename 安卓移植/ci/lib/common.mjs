// Shared helpers for Pagekin Android CI scripts (纯 Node 24 内置模块，无第三方依赖).
// 路径约定：本文件位于 <Pagekin>/安卓移植/ci/lib/common.mjs，repoRoot = <Pagekin>。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

export const isWindows = process.platform === 'win32'
export const ciDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const repoRoot = path.resolve(ciDir, '..', '..')
export const portRoot = path.join(repoRoot, '安卓移植')
export const outDir = path.join(ciDir, 'out')
export const logsDir = path.join(outDir, 'logs')

export function nowIso() {
  return new Date().toISOString()
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file))
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function toPosix(p) {
  return p.split(path.sep).join('/')
}

export function relRepo(p) {
  return toPosix(path.relative(repoRoot, p))
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms)) return 'n/a'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatBytes(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MiB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${n} B`
}

export function sha256File(file) {
  const hash = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024)
    let n
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

export function stripAnsi(s) {
  return String(s ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

/**
 * 定位随 Node 安装的 npm / npx CLI，用 process.execPath 直接执行，避免 Windows 上
 * PowerShell ExecutionPolicy 禁止 npm.ps1 以及 Node 对 .cmd 的 shell 限制。
 */
export function resolveNodeCli(tool) {
  const nodeDir = path.dirname(process.execPath)
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', `${tool}-cli.js`),
    path.join(nodeDir, 'node_modules', 'npm', 'bin', `${tool}.js`),
  ]
  for (const cli of candidates) {
    if (fs.existsSync(cli)) return { command: process.execPath, baseArgs: [cli], shell: false, resolved: cli }
  }
  return { command: isWindows ? `${tool}.cmd` : tool, baseArgs: [], shell: isWindows, resolved: null }
}

export function quoteArg(a) {
  const s = String(a)
  return /[\s"]/u.test(s) ? JSON.stringify(s) : s
}

/**
 * 运行外部命令：流式回显到控制台 + 写日志文件，返回 exitCode / 耗时 / 完整输出。
 */
export function runCommand({
  command,
  args = [],
  cwd = repoRoot,
  env = process.env,
  logFile = null,
  echo = true,
  shell = false,
}) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    let logStream = null
    if (logFile) {
      ensureDir(path.dirname(logFile))
      logStream = fs.createWriteStream(logFile, { flags: 'w', encoding: 'utf8' })
      logStream.write(`$ ${command} ${args.map(quoteArg).join(' ')}\n# cwd: ${cwd}\n# startedAt: ${new Date(startedAt).toISOString()}\n\n`)
    }
    const logWrite = (s) => {
      if (logStream) logStream.write(s)
    }
    const finish = (exitCode, signal, extra = {}) => {
      const durationMs = Date.now() - startedAt
      logWrite(`\n# exitCode=${exitCode} signal=${signal ?? ''} durationMs=${durationMs}\n`)
      if (logStream) logStream.end()
      resolve({ exitCode, signal: signal ?? null, durationMs, ...extra })
    }

    let child
    try {
      child = spawn(command, args, { cwd, env, shell, windowsHide: true })
    } catch (error) {
      logWrite(`\n# spawn error: ${error?.message ?? error}\n`)
      if (logStream) logStream.end()
      resolve({
        exitCode: 127,
        signal: null,
        durationMs: Date.now() - startedAt,
        stdout: '',
        stderr: String(error?.stack ?? error),
        spawnError: true,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let done = false
    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      stdout += text
      if (echo) process.stdout.write(text)
      logWrite(text)
    })
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8')
      stderr += text
      if (echo) process.stderr.write(text)
      logWrite(text)
    })
    child.on('error', (error) => {
      if (done) return
      done = true
      stderr += `\n[spawn error] ${error.message}\n`
      finish(127, null, { stdout, stderr, spawnError: true, error: error.message })
    })
    child.on('close', (code, signal) => {
      if (done) return
      done = true
      const exitCode = typeof code === 'number' ? code : signal ? 1 : 0
      finish(exitCode, signal, { stdout, stderr })
    })
  })
}

/** Node `node --test` 汇总行解析（spec: `ℹ tests N` / tap: `# tests N`）。 */
export function parseNodeTestSummary(raw) {
  const text = stripAnsi(raw)
  const read = (label) => {
    const m = text.match(new RegExp(`^(?:ℹ|#)\\s*${label}\\s+(\\d+)\\s*$`, 'm'))
    return m ? Number(m[1]) : null
  }
  const tests = read('tests')
  if (tests === null) return null
  return {
    tests,
    pass: read('pass'),
    fail: read('fail'),
    skipped: read('skipped'),
    cancelled: read('cancelled'),
    todo: read('todo'),
  }
}

function parseVitestLine(text, label) {
  const m = text.match(new RegExp(`^\\s*${label}\\s+(.+?)\\s+\\((\\d+)\\)\\s*$`, 'm'))
  if (!m) return null
  const out = { total: Number(m[2]), passed: 0, failed: 0, skipped: 0, todo: 0 }
  for (const part of m[1].split('|').map((s) => s.trim())) {
    const mm = part.match(/^(\d+)\s+(passed|failed|skipped|todo)$/u)
    if (mm) out[mm[2]] = Number(mm[1])
  }
  return out
}

/** Vitest 汇总解析：`Test Files  N passed (N)` / `Tests  N passed (N)`。 */
export function parseVitestSummary(raw) {
  const text = stripAnsi(raw)
  const tests = parseVitestLine(text, 'Tests')
  const files = parseVitestLine(text, 'Test Files')
  if (!tests && !files) return null
  return { tests, files }
}

export function parseArgs(argv, { booleans = [], values = [], aliases = {} } = {}) {
  const out = {}
  const booleanSet = new Set(booleans)
  const valueSet = new Set(values)
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i]
    if (aliases[arg]) arg = aliases[arg]
    if (arg === '--help' || arg === '-h') {
      out.help = true
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq >= 0 ? arg.slice(0, eq) : arg
      const inline = eq >= 0 ? arg.slice(eq + 1) : null
      const key = name.slice(2)
      if (booleanSet.has(key)) {
        if (inline !== null) throw new Error(`option ${name} does not take a value`)
        out[key] = true
      } else if (valueSet.has(key)) {
        const value = inline !== null ? inline : argv[++i]
        if (value === undefined || value.startsWith('--')) throw new Error(`option ${name} requires a value`)
        out[key] = value
      } else {
        throw new Error(`unknown option: ${name}`)
      }
    } else {
      throw new Error(`unexpected positional argument: ${arg}`)
    }
  }
  return out
}

export function tmpHome() {
  return os.homedir()
}
