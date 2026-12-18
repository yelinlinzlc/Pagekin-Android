// Shared P2-7b knowledge-base plumbing for the Android host entry.
//
// The upstream `electron/knowledge-base.ts` is backed by LanceDB native binaries; on Android the host swaps it
// for `@pagekin/host-knowledge` (`host/knowledge/dist/index.mjs`): a SQLite store holding the `kb_*` tables.
//
// Storage location: `<projectDataRoot>/knowledge.db` (`<project>/.ai-novel/knowledge.db`), a dedicated SQLite
// database per project opened through the host SQLite adapter (`better-sqlite3` shim). It deliberately does NOT
// live inside the canonical project database (`project.db`): upstream `verifyOpenedSchema` / `probeSchema`
// fingerprints `sqlite_master` against the recognized desktop schema set, so extra `kb_*` tables in project.db
// make the project fail to reopen with `UNRECOGNIZED_SCHEMA`. A sibling `knowledge.db` mirrors upstream's
// separate `.ai-novel/lancedb/` directory and keeps project.db byte-fingerprint compatible with upstream.
//
// This module owns:
//   - the per-project store cache (`Map<normalizedProjectPath, { store, db, dbPath }>`),
//   - current-project validation (mirrors upstream `assertExpectedProjectPath`),
//   - embedder construction from upstream `{ protocol, model }` config,
//   - legacy `vectors.json` migration barrier (`LEGACY_VECTOR_MIGRATION_BLOCKED`),
//   - failure-code mapping compatible with `electron/knowledge-base-failure.ts`,
//   - disposal on `onProjectDatabaseBeforeClose` (stop rebuild, clear cache, close knowledge.db).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  createModelEmbedder,
  createSqliteKnowledgeStore,
  embeddingSpaceFor,
  hasRequiredApiKey,
  knowledgeFailureCode,
  type KnowledgeDatabase,
  type KnowledgeEmbedder,
  type SqliteKnowledgeStore,
} from '@pagekin/host-knowledge'
import { getCurrentProjectPath, getProjectDb, onProjectDatabaseBeforeClose } from '../../../../../electron/database'
import { getProjectDataRoot } from '../../../../../electron/services/project-data-locator'
import { assertExpectedProjectPath } from '../../../../../electron/utils/project-context'
import {
  LEGACY_VECTOR_MIGRATION_BLOCKED,
  LegacyVectorMigrationBlockedError,
} from '../../../../../electron/services/knowledge-base-migration-error'
import type { EmbeddingModel } from '../../../../../src/shared/embedding-options'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

export { LEGACY_VECTOR_MIGRATION_BLOCKED, LegacyVectorMigrationBlockedError }

export type EmbeddingProtocol = 'openai' | 'gemini'
export interface ConfiguredEmbedding {
  protocol: EmbeddingProtocol
  model: EmbeddingModel
}

interface StoreEntry {
  store: SqliteKnowledgeStore
  db: import('better-sqlite3').Database
  dbPath: string
  projectPath: string
}

const KNOWLEDGE_DB_FILE = 'knowledge.db'
// Keyed by normalized project path; each entry owns a dedicated knowledge.db connection.
const stores = new Map<string, StoreEntry>()

function normalizePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function openEntry(projectPath: string): StoreEntry {
  const root = getProjectDataRoot(projectPath)
  const dbPath = path.join(root, KNOWLEDGE_DB_FILE)
  const db = new Database(dbPath)
  try {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
  } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error
  }
  const store = createSqliteKnowledgeStore({ db: db as unknown as KnowledgeDatabase })
  return { store, db, dbPath, projectPath }
}

/** Returns the SQLite knowledge store bound to the currently-open project (opens `<dataRoot>/knowledge.db`). */
export function getKnowledgeStore(projectPath: string): SqliteKnowledgeStore {
  assertExpectedProjectPath(getCurrentProjectPath(), projectPath)
  if (!getProjectDb()) throw new Error('PROJECT_NOT_OPEN')
  const key = normalizePath(projectPath)
  let entry = stores.get(key)
  if (!entry) {
    entry = openEntry(projectPath)
    stores.set(key, entry)
  }
  return entry.store
}

/**
 * Resolves the store from a project storage root (`<project>/.ai-novel`), used by the generation knowledge
 * source adapter (which receives `projectStorageRoot` just like upstream `generation-knowledge-source.ts`).
 */
export function getKnowledgeStoreForRoot(projectStorageRoot: string): SqliteKnowledgeStore {
  if (typeof projectStorageRoot !== 'string' || !path.isAbsolute(projectStorageRoot)) {
    throw new Error('GENERATION_KNOWLEDGE_ABSOLUTE_ROOT_REQUIRED')
  }
  const absolute = path.resolve(projectStorageRoot)
  const projectPath = path.dirname(absolute)
  let actualRoot: string
  try {
    actualRoot = getProjectDataRoot(projectPath)
  } catch {
    throw new Error('GENERATION_KNOWLEDGE_READ_FAILED')
  }
  if (normalizePath(actualRoot) !== normalizePath(absolute)) throw new Error('GENERATION_KNOWLEDGE_READ_FAILED')
  return getKnowledgeStore(projectPath)
}

function disposeEntry(entry: StoreEntry): void {
  const closeDb = () => {
    try { entry.db.close() } catch { /* already closed */ }
  }
  try { entry.store.requestStopRebuild() } catch { /* ignore */ }
  let running = false
  try { running = entry.store.getRebuildProgress().status === 'running' } catch { running = false }
  if (!running) {
    try { entry.store.close() } catch { /* ignore */ }
    closeDb()
    return
  }
  // An in-flight rebuild may still write its last progress/stop marker; wait for it to settle before closing.
  void entry.store.stopRebuild().catch(() => undefined).finally(() => {
    try { entry.store.close() } catch { /* ignore */ }
    closeDb()
  })
}

export function closeKnowledgeStoreForProject(projectPath: string): void {
  const key = normalizePath(projectPath)
  const entry = stores.get(key)
  if (!entry) return
  stores.delete(key)
  disposeEntry(entry)
}

// Upstream `database.closeProjectDatabase()` invokes listeners synchronously before closing project.db.
// Stop any in-flight rebuild, drop cached statements/vectors and close the project's knowledge.db.
onProjectDatabaseBeforeClose(({ projectPath }) => {
  closeKnowledgeStoreForProject(projectPath)
})

export function ensureKnowledgeMigration(projectPath: string): void {
  const root = getProjectDataRoot(projectPath)
  for (const name of ['vectors.json', 'vectors.json.migration-journal.json']) {
    if (fs.existsSync(path.join(root, name))) {
      throw new LegacyVectorMigrationBlockedError(LEGACY_VECTOR_MIGRATION_BLOCKED)
    }
  }
}

export function knowledgeFailureDetails(error: unknown): { error: string; errorCode?: typeof LEGACY_VECTOR_MIGRATION_BLOCKED } {
  const code = (error as { code?: unknown } | null)?.code
  if (error instanceof LegacyVectorMigrationBlockedError || code === LEGACY_VECTOR_MIGRATION_BLOCKED) {
    return { error: LEGACY_VECTOR_MIGRATION_BLOCKED, errorCode: LEGACY_VECTOR_MIGRATION_BLOCKED }
  }
  // Upstream `EmbeddingRequestError` carries a `refusal` (e.g. EMBEDDING_KEY_REJECTED) that should surface as-is.
  const refusal = (error as { refusal?: unknown } | null)?.refusal
  if (typeof refusal === 'string' && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u.test(refusal)) return { error: refusal }
  return { error: knowledgeFailureCode(error) }
}

/** Embedder for query/import/rebuild operations; `null` when no usable embedding endpoint is configured. */
export function createEmbedderForModel(protocol: EmbeddingProtocol, model: EmbeddingModel): KnowledgeEmbedder | null {
  if (!model || !hasRequiredApiKey(model) || !String(model.baseUrl ?? '').trim()) return null
  return createModelEmbedder({ protocol, model })
}

/** Embedder with model identity even when unconfigured (needed for `getVectorlessCount` space matching). */
export function createIdentityEmbedder(protocol: EmbeddingProtocol, model: EmbeddingModel): KnowledgeEmbedder {
  return createModelEmbedder({ protocol, model })
}

export function isSameEmbeddingSpace(protocol: EmbeddingProtocol, model: EmbeddingModel, fingerprint: string): boolean {
  return embeddingSpaceFor(protocol, model).modelFingerprint === fingerprint
}
