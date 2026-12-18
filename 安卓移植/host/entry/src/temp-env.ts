// ARM64-01: the upstream SQLite project migration / project-peek use
//   `path.join(fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir()), 'VibeCodingScratch', 'ai-novel-writer')`
// On Android (real devices, Android 15) `/tmp` exists but is NOT writable by the app, so `mkdirSync` fails with
// EACCES. MEmu Android 9 happened to allow `/tmp`, hiding the bug. Fix: point LOCALAPPDATA / TMPDIR / TEMP / TMP
// at an app-private writable directory before any upstream module performs filesystem work.
import fs from 'node:fs'
import path from 'node:path'

export const TEMP_ENV_KEYS = ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP'] as const

export interface TempEnvironmentResult {
  tmpDir: string
  changed: string[]
  env: Record<string, string | undefined>
}

function isWritableDirectory(dir: string): boolean {
  if (typeof dir !== 'string' || dir.length === 0) return false
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.statSync(dir).isDirectory()) return false
    const probe = path.join(dir, `.pagekin-write-probe-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
    const fd = fs.openSync(probe, 'w')
    try { fs.writeSync(fd, 'ok') } finally { fs.closeSync(fd) }
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/**
 * Ensures `<dataDir>/tmp` exists and is writable, then points the process temp environment at it:
 * - On Android (`platform === 'android'`) all four variables are always overridden (app-private dir).
 * - On desktop/test hosts a variable is only overridden when it is missing, points to a non-directory, or the
 *   directory is not writable (e.g. simulated `LOCALAPPDATA` pointing at a blocked/nonexistent path). Existing
 *   writable values (real Windows LOCALAPPDATA / system tmp) are preserved so desktop tooling is unaffected.
 */
export function ensureWritableTempEnvironment(
  dataDir: string,
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): TempEnvironmentResult {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('ensureWritableTempEnvironment: dataDir required')
  const root = path.resolve(dataDir)
  fs.mkdirSync(root, { recursive: true })
  const tmpDir = path.join(root, 'tmp')
  fs.mkdirSync(tmpDir, { recursive: true })
  if (!isWritableDirectory(tmpDir)) {
    throw Object.assign(new Error(`PAGEKIN_TMP_UNWRITABLE: ${tmpDir}`), { code: 'PAGEKIN_TMP_UNWRITABLE' })
  }
  const changed: string[] = []
  for (const key of TEMP_ENV_KEYS) {
    const current = typeof env[key] === 'string' ? env[key]!.trim() : ''
    const shouldOverride = platform === 'android'
      || !current
      || path.resolve(current) !== tmpDir && !isWritableDirectory(current)
      || path.resolve(current) === path.resolve(root) // LOCALAPPDATA pointing at dataDir itself is still fine, but prefer tmp
    if (shouldOverride && env[key] !== tmpDir) {
      env[key] = tmpDir
      changed.push(key)
    }
  }
  return { tmpDir, changed, env }
}
