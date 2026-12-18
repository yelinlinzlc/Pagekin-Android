// P2-14 (A-01): host-side detection of "project data written by a newer app version".
//
// Upstream `src/shared/startup-contract.ts` defines `StartupState.versionGate?: StartupVersionGate
// { projectName?: string }`; `RendererStartup.tsx` (mobile) renders the dedicated version-gate panel
// (「这部作品由更高版本的书童创建。请先升级应用，数据不会被改动。」) when `startup:get-state` returns it.
//
// Detection basis (all read-only, fail-soft, never modifies project/global data):
//   1. Recent projects (`recent-projects.json`, most recent first — the "上次作品" the mobile startup checks).
//      - `.ai-novel/project.json`: manifest `schemaVersion` / `storageVersion` > SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION (1).
//      - `.ai-novel/project.db`: read-only `PRAGMA user_version` > CURRENT_DESKTOP_SCHEMA_VERSION (13); falls back
//        to reading the SQLite header bytes 60..63 (big-endian uint32 user_version) when a read-only open fails.
//   2. Fallback: direct subdirectories of `<dataDir>/projects` containing `.ai-novel/` (when recent list has none).
// Unreadable / corrupt / missing files are ignored (not a version gate). Normal current-version projects never match.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { CANONICAL_PROJECT_DATABASE, CANONICAL_PROJECT_DIRECTORY } from '../../../../src/shared/project-format'

export const SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION = 1

export interface StartupVersionGateLike {
  projectName?: string
}

export type VersionGateReason = 'project_manifest_newer' | 'project_db_newer'

export interface ProjectVersionInspection {
  newer: boolean
  reason?: VersionGateReason
  projectName?: string
}

const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_SCANNED_PROJECTS = 200
const SQLITE_HEADER_MAGIC = 'SQLite format 3\u0000'

interface SqliteLike {
  pragma(sql: string, options?: { simple?: boolean }): unknown
  close(): void
}
type SqliteCtor = new (file: string, options?: Record<string, unknown>) => SqliteLike

const require = createRequire(import.meta.url)

/** Reads SQLite header bytes 60..63 (PRAGMA user_version, big-endian uint32). */
function readUserVersionFromHeader(dbPath: string): number | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(dbPath, 'r')
    const buffer = Buffer.alloc(100)
    const read = fs.readSync(fd, buffer, 0, 100, 0)
    if (read < 100) return null
    if (buffer.subarray(0, 16).toString('latin1') !== SQLITE_HEADER_MAGIC) return null
    return buffer.readUInt32BE(60)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function readUserVersionReadOnly(dbPath: string): number | null {
  let db: SqliteLike | null = null
  try {
    const Database = require('better-sqlite3') as SqliteCtor
    db = new Database(dbPath, { readonly: true, fileMustExist: true })
    const raw = db.pragma('user_version', { simple: true })
    const value = typeof raw === 'number' ? raw : Number(raw)
    if (Number.isInteger(value) && value >= 0) return value
  } catch {
    // fall through to the raw header read (e.g. WAL -shm missing on a read-only open)
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
  return readUserVersionFromHeader(dbPath)
}

/** Read-only inspection of one project directory for a newer manifest schema or DB user_version. */
export function inspectProjectVersion(projectPath: string, supportedSchema: number, fallbackName?: string): ProjectVersionInspection {
  let root: string
  try {
    root = path.resolve(projectPath)
  } catch {
    return { newer: false }
  }
  const namePart = fallbackName ? { projectName: fallbackName } : {}
  const manifestPath = path.join(root, CANONICAL_PROJECT_DIRECTORY, 'project.json')
  try {
    if (fs.existsSync(manifestPath)) {
      const info = fs.lstatSync(manifestPath)
      if (info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= MAX_MANIFEST_BYTES) {
        const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>
          for (const value of [record.schemaVersion, record.storageVersion]) {
            if (typeof value === 'number' && Number.isFinite(value) && value > SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION) {
              return { newer: true, reason: 'project_manifest_newer', ...namePart }
            }
          }
        }
      }
    }
  } catch {
    // unreadable manifest is not a version gate
  }
  try {
    const dbPath = path.join(root, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE)
    if (fs.existsSync(dbPath)) {
      const info = fs.lstatSync(dbPath)
      if (info.isFile() && !info.isSymbolicLink()) {
        const userVersion = readUserVersionReadOnly(dbPath)
        if (userVersion !== null && Number.isInteger(userVersion) && userVersion > supportedSchema) {
          return { newer: true, reason: 'project_db_newer', ...namePart }
        }
      }
    }
  } catch {
    // unreadable database is not a version gate
  }
  return { newer: false }
}

export interface DetectStartupVersionGateOptions {
  recentProjects?: unknown
  projectsDir?: string | null
  supportedSchema: number
}

/**
 * Returns `{ projectName? }` when the most recently used (or any recent / projectsDir) project is newer than
 * this app; returns `null` for normal data. Never throws.
 */
export function detectStartupVersionGate(options: DetectStartupVersionGateOptions): StartupVersionGateLike | null {
  try {
    const supported = Number.isInteger(options.supportedSchema) && options.supportedSchema >= 0 ? options.supportedSchema : 0
    const recent = Array.isArray(options.recentProjects) ? options.recentProjects : []
    for (const entry of recent) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      if (typeof record.path !== 'string' || !record.path.trim()) continue
      const resolved = path.resolve(record.path)
      const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : path.basename(resolved)
      if (inspectProjectVersion(resolved, supported, name).newer) return { projectName: name }
    }
    if (typeof options.projectsDir === 'string' && options.projectsDir.trim()) {
      try {
        const root = path.resolve(options.projectsDir)
        if (fs.existsSync(root)) {
          const entries = fs.readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
            .slice(0, MAX_SCANNED_PROJECTS)
          for (const entry of entries) {
            const candidate = path.join(root, entry.name)
            if (!fs.existsSync(path.join(candidate, CANONICAL_PROJECT_DIRECTORY))) continue
            if (inspectProjectVersion(candidate, supported, entry.name).newer) return { projectName: entry.name }
          }
        }
      } catch {
        // ignore unreadable projectsDir
      }
    }
  } catch {
    // fail-soft: never block startup because of a version probe
  }
  return null
}
