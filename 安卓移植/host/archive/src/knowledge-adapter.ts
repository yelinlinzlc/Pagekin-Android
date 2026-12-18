// Portable knowledge snapshot adapter (P2-8b): replaces upstream `electron/vector-store.ts` LanceDB portable
// snapshot helpers with the Android SQLite knowledge store (`@pagekin/host-knowledge`, `<project>/.ai-novel/knowledge.db`).
//
// Wired in by `scripts/build.mjs`:
//   - `electron/services/portable-project-assets.ts` and `electron/services/project-restore-service.ts` import
//     `../vector-store` -> this module (readPortableKnowledgeSnapshot / serialize / parse / restore / verify).
//   - `portable-project-assets.ts` also gains `knowledge.db*` in its known-omitted top-level list.
//   - `project-restore-service.ts` also captures generated `knowledge.db*` files after restore so they are installed
//     into the new project copy and cleaned up atomically on failure.
//
// Archive format:
//   - `portable-knowledge-source.json` (upstream `knowledge-source` entry): strict upstream schema, always emitted.
//   - `temp/portable-knowledge-vectors.json` (optional `knowledge-source` entry, only when the KB has documents):
//     embedding space + per-chunk Float32 vectors (base64) + host metadata. Restored to `.ai-novel/temp/...`; upstream
//     desktop omits top-level `temp/` from project assets, so the archive stays desktop-compatible.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'

import {
  createSqliteKnowledgeStore,
  exportPortableKnowledge,
  importPortableKnowledge,
  parseHostPortableKnowledgeVectors,
  parsePortableKnowledgeSnapshot,
  serializeHostPortableKnowledgeVectors,
  serializePortableKnowledgeSnapshot,
  type ExpectedEmbeddingSpace,
  type HostPortableKnowledgeVectors,
  type KnowledgeDatabase,
  type PortableKnowledgeEmbeddingSpace,
  type PortableKnowledgeSnapshot,
} from '@pagekin/host-knowledge'

export { parsePortableKnowledgeSnapshot, serializePortableKnowledgeSnapshot }

import { CANONICAL_PROJECT_DIRECTORY } from '../../../../src/shared/project-format'

export const KNOWLEDGE_DATABASE_FILE = 'knowledge.db'
/** Archive path (and restored `.ai-novel/` relative path) of the optional Android vector/metadata sidecar. */
export const PORTABLE_KNOWLEDGE_VECTORS_PATH = 'temp/portable-knowledge-vectors.json'
const PORTABLE_KNOWLEDGE_SOURCE_PATH = 'portable-knowledge-source.json'

type PortableError = Error & { code?: string }

function fail(code: string): never {
  const error = new Error(code) as PortableError
  error.code = code
  throw error
}

function preserveOrWrapKnowledgeError(error: unknown): never {
  if (error instanceof Error) {
    const code = (error as PortableError).code
    if (typeof code === 'string' && code.startsWith('PORTABLE_KNOWLEDGE')) throw error
    if (/^[A-Z][A-Z0-9_]+$/u.test(error.message) && error.message.startsWith('PORTABLE_KNOWLEDGE')) throw error
  }
  fail('PORTABLE_KNOWLEDGE_INVALID')
}

interface SqliteDb {
  pragma(sql: string, options?: unknown): unknown
  prepare(sql: string): { run(...params: unknown[]): unknown; get(...params: unknown[]): unknown; all(...params: unknown[]): Record<string, unknown>[] }
  exec(sql: string): unknown
  close(): void
}

const Db = Database as unknown as new (file: string, options?: Record<string, unknown>) => SqliteDb

export interface CollectedKnowledgePortable {
  snapshot: PortableKnowledgeSnapshot
  snapshotBytes: Buffer
  vectorBytes: Buffer | null
  stats: { documents: number; chunks: number; vectorChunks: number; hasVectors: boolean }
}

interface CacheEntry {
  key: string
  value: CollectedKnowledgePortable
}

const collectionCache = new Map<string, CacheEntry>()

function normalizePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function statKey(file: string): string {
  try {
    const info = fs.lstatSync(file, { bigint: true })
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) return 'invalid'
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    return 'error'
  }
}

export function clearKnowledgePortableCache(): void {
  collectionCache.clear()
}

function emptyCollection(): CollectedKnowledgePortable {
  const snapshot: PortableKnowledgeSnapshot = { version: 1, documents: [] }
  return {
    snapshot,
    snapshotBytes: serializePortableKnowledgeSnapshot(snapshot),
    vectorBytes: null,
    stats: { documents: 0, chunks: 0, vectorChunks: 0, hasVectors: false },
  }
}

/**
 * Reads `<storageRoot>/knowledge.db` through a temporary physical copy (so the source project is never modified
 * and uncheckpointed WAL data is included) and projects it into the portable snapshot + vector sidecar.
 * Missing `knowledge.db` (including projects that only have a legacy desktop `.ai-novel/lancedb/` directory or
 * `embedding-spaces.json` / `vectors.json`) yields the upstream empty snapshot.
 */
function collectFromStorage(projectStorageRoot: string): CollectedKnowledgePortable {
  const storageRoot = path.resolve(projectStorageRoot)
  const dbPath = path.join(storageRoot, KNOWLEDGE_DATABASE_FILE)
  let info: fs.BigIntStats
  try {
    info = fs.lstatSync(dbPath, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyCollection()
    return fail('PORTABLE_KNOWLEDGE_INVALID')
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) fail('PORTABLE_KNOWLEDGE_INVALID')
  const walPath = `${dbPath}-wal`
  const shmPath = `${dbPath}-shm`
  const key = `${statKey(dbPath)}|${statKey(walPath)}|${statKey(shmPath)}`
  if (key.includes('invalid') || key.includes('error')) fail('PORTABLE_KNOWLEDGE_INVALID')
  const cacheKey = normalizePath(storageRoot)
  const cached = collectionCache.get(cacheKey)
  if (cached && cached.key === key) return cached.value

  let tempDirectory: string | undefined
  let db: SqliteDb | undefined
  let store: ReturnType<typeof createSqliteKnowledgeStore> | undefined
  try {
    tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-archive-kb-'))
    const tempDb = path.join(tempDirectory, KNOWLEDGE_DATABASE_FILE)
    fs.copyFileSync(dbPath, tempDb, fs.constants.COPYFILE_EXCL)
    for (const [source, name] of [[walPath, 'knowledge.db-wal'], [shmPath, 'knowledge.db-shm']] as const) {
      let sidecar: fs.BigIntStats | undefined
      try {
        sidecar = fs.lstatSync(source, { bigint: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      if (!sidecar.isFile() || sidecar.isSymbolicLink() || sidecar.nlink !== 1n) fail('PORTABLE_KNOWLEDGE_INVALID')
      fs.copyFileSync(source, path.join(tempDirectory, name), fs.constants.COPYFILE_EXCL)
    }
    db = new Db(tempDb, { fileMustExist: true })
    db.pragma('foreign_keys = ON')
    store = createSqliteKnowledgeStore({ db: db as unknown as KnowledgeDatabase, autoSchema: false })
    const exported = exportPortableKnowledge(store)
    const snapshotBytes = serializePortableKnowledgeSnapshot(exported.snapshot)
    let vectorBytes: Buffer | null = null
    let stats = { documents: 0, chunks: 0, vectorChunks: 0, hasVectors: false }
    if (exported.stats.documents > 0) {
      vectorBytes = serializeHostPortableKnowledgeVectors(exported.vectors)
      stats = exported.stats
    }
    const value: CollectedKnowledgePortable = {
      snapshot: parsePortableKnowledgeSnapshot(exported.snapshot),
      snapshotBytes,
      vectorBytes,
      stats,
    }
    if (collectionCache.size >= 8) {
      const oldest = collectionCache.keys().next().value
      if (oldest !== undefined) collectionCache.delete(oldest)
    }
    collectionCache.set(cacheKey, { key, value })
    return value
  } catch (error) {
    return preserveOrWrapKnowledgeError(error)
  } finally {
    try { store?.close() } catch { /* ignore */ }
    try { db?.close() } catch { /* ignore */ }
    if (tempDirectory) {
      try { fs.rmSync(tempDirectory, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Hooks consumed by upstream `portable-project-assets.ts`
// ---------------------------------------------------------------------------------------------

export async function readPortableKnowledgeSnapshot(projectStorageRoot: string): Promise<PortableKnowledgeSnapshot> {
  return collectFromStorage(projectStorageRoot).snapshot
}

/** Optional sidecar bytes for the archive (null when the knowledge base has no documents). */
export function getPortableKnowledgeVectorSidecar(
  projectStorageRoot: string,
): { bytes: Buffer; byteSize: number; sha256: string } | null {
  const collected = collectFromStorage(projectStorageRoot)
  if (!collected.vectorBytes) return null
  return {
    bytes: collected.vectorBytes,
    byteSize: collected.vectorBytes.length,
    sha256: createHash('sha256').update(collected.vectorBytes).digest('hex'),
  }
}

// ---------------------------------------------------------------------------------------------
// Hooks consumed by upstream `project-restore-service.ts`
// ---------------------------------------------------------------------------------------------

export interface KnowledgeRestoreContext {
  /** When provided, vector reuse requires the archive embedding space to match this identity/dimension. */
  expectedEmbeddingSpace?: ExpectedEmbeddingSpace
}

const restoreContext = new AsyncLocalStorage<KnowledgeRestoreContext>()

export function runWithKnowledgeRestoreContext<T>(context: KnowledgeRestoreContext, work: () => Promise<T>): Promise<T> {
  return restoreContext.run(context, work)
}

function readVectorsSidecar(storageRoot: string, snapshot: PortableKnowledgeSnapshot): HostPortableKnowledgeVectors | undefined {
  const file = path.join(storageRoot, ...PORTABLE_KNOWLEDGE_VECTORS_PATH.split('/'))
  let info: fs.BigIntStats
  try {
    info = fs.lstatSync(file, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return fail('PORTABLE_KNOWLEDGE_VECTORS_INVALID')
  }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) fail('PORTABLE_KNOWLEDGE_VECTORS_INVALID')
  let decoded: unknown
  try {
    decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)))
  } catch {
    fail('PORTABLE_KNOWLEDGE_VECTORS_INVALID')
  }
  try {
    return parseHostPortableKnowledgeVectors(decoded, snapshot)
  } catch {
    fail('PORTABLE_KNOWLEDGE_VECTORS_INVALID')
  }
}

/**
 * Rebuilds `<storageRoot>/knowledge.db` from a portable knowledge snapshot (+ optional vector sidecar) inside the
 * upstream staging directory. Called by upstream restore BEFORE install; generated files are captured by the
 * patched restore service, installed into the new copy and removed on any failure.
 */
export async function restorePortableKnowledgeSnapshot(
  projectStorageRoot: string,
  value: unknown,
): Promise<PortableKnowledgeSnapshot> {
  const storageRoot = path.resolve(projectStorageRoot)
  const snapshot = parsePortableKnowledgeSnapshot(value)
  const vectors = readVectorsSidecar(storageRoot, snapshot)
  for (const name of [
    KNOWLEDGE_DATABASE_FILE, 'knowledge.db-wal', 'knowledge.db-shm', 'knowledge.db-journal',
    'lancedb', 'embedding-spaces.json', 'vectors.json',
  ]) {
    if (fs.existsSync(path.join(storageRoot, name))) fail('PORTABLE_KNOWLEDGE_TARGET_EXISTS')
  }
  // Upstream restores an empty snapshot to a plain empty knowledge base (no lancedb directory). On Android we keep
  // the existing project tree byte-for-byte identical in that case (no knowledge.db created).
  if (snapshot.documents.length === 0) return snapshot

  const dbPath = path.join(storageRoot, KNOWLEDGE_DATABASE_FILE)
  const context = restoreContext.getStore()
  let db: SqliteDb | undefined
  let store: ReturnType<typeof createSqliteKnowledgeStore> | undefined
  try {
    db = new Db(dbPath)
    db.pragma('foreign_keys = ON')
    store = createSqliteKnowledgeStore({ db: db as unknown as KnowledgeDatabase })
    await importPortableKnowledge(store, snapshot, vectors, {
      ...(context?.expectedEmbeddingSpace ? { expectedEmbeddingSpace: context.expectedEmbeddingSpace } : {}),
    })
    store.close()
    store = undefined
    db.close()
    db = undefined
  } catch (error) {
    return preserveOrWrapKnowledgeError(error)
  } finally {
    try { store?.close() } catch { /* ignore */ }
    try { db?.close() } catch { /* ignore */ }
  }
  clearKnowledgePortableCache()
  let rebuilt: CollectedKnowledgePortable
  try {
    rebuilt = collectFromStorage(storageRoot)
  } catch {
    fail('PORTABLE_KNOWLEDGE_REBUILD_FAILED')
  }
  const expectedBytes = serializePortableKnowledgeSnapshot(snapshot)
  if (!expectedBytes.equals(rebuilt.snapshotBytes)) fail('PORTABLE_KNOWLEDGE_REBUILD_FAILED')
  return snapshot
}

export async function verifyPortableKnowledgeSnapshot(projectStorageRoot: string, value: unknown): Promise<boolean> {
  let expected: Buffer
  try {
    expected = serializePortableKnowledgeSnapshot(parsePortableKnowledgeSnapshot(value))
  } catch {
    return false
  }
  try {
    const storageRoot = path.resolve(projectStorageRoot)
    const dbPath = path.join(storageRoot, KNOWLEDGE_DATABASE_FILE)
    if (!fs.existsSync(dbPath)) {
      return expected.equals(serializePortableKnowledgeSnapshot({ version: 1, documents: [] }))
    }
    return expected.equals(collectFromStorage(storageRoot).snapshotBytes)
  } catch {
    return false
  }
}

export interface RestoredKnowledgeOutcome {
  documents: number
  chunks: number
  vectorChunks: number
  vectorState: 'reused' | 'pending' | 'none'
  embeddingSpace: PortableKnowledgeEmbeddingSpace | null
}

/** Best-effort summary of the knowledge base in a restored project (used for `restoreProjectArchive().knowledge`). */
export function readRestoredKnowledgeOutcome(projectStorageRoot: string): RestoredKnowledgeOutcome | null {
  const storageRoot = path.resolve(projectStorageRoot)
  const snapshotPath = path.join(storageRoot, PORTABLE_KNOWLEDGE_SOURCE_PATH)
  const dbPath = path.join(storageRoot, KNOWLEDGE_DATABASE_FILE)
  if (!fs.existsSync(snapshotPath) && !fs.existsSync(dbPath)) return null
  if (!fs.existsSync(dbPath)) {
    let documents = 0
    let chunks = 0
    try {
      const snapshot = parsePortableKnowledgeSnapshot(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')))
      documents = snapshot.documents.length
      chunks = snapshot.documents.reduce((sum, document) => sum + document.chunks.length, 0)
    } catch {
      return { documents: 0, chunks: 0, vectorChunks: 0, vectorState: 'none', embeddingSpace: null }
    }
    return {
      documents,
      chunks,
      vectorChunks: 0,
      vectorState: documents > 0 ? 'pending' : 'none',
      embeddingSpace: null,
    }
  }
  try {
    const collected = collectFromStorage(storageRoot)
    const { documents, chunks, vectorChunks } = collected.stats
    let embeddingSpace: PortableKnowledgeEmbeddingSpace | null = null
    if (vectorChunks > 0 && collected.vectorBytes) {
      const parsed = parseHostPortableKnowledgeVectors(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(collected.vectorBytes)),
        collected.snapshot,
      )
      embeddingSpace = parsed.embeddingSpace
    }
    return {
      documents,
      chunks,
      vectorChunks,
      vectorState: documents === 0 ? 'none' : vectorChunks === chunks && vectorChunks > 0 ? 'reused' : 'pending',
      embeddingSpace,
    }
  } catch {
    return null
  }
}

export const KNOWLEDGE_STORAGE_RELATIVE = CANONICAL_PROJECT_DIRECTORY
