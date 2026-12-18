// SQLite schema for the P2-7 knowledge store. Only `kb_`-prefixed tables are created in the project DB.
import type { KnowledgeDatabase } from './types'

export const KB_SCHEMA_VERSION = 1

export const KB_TABLES = [
  'kb_documents',
  'kb_chunks',
  'kb_embedding_spaces',
  'kb_space_vectors',
  'kb_meta',
] as const

export const KB_META_KEYS = {
  schemaVersion: 'schema_version',
  indexVersion: 'index_version',
  embeddingModel: 'embedding_model',
  embeddingFingerprint: 'embedding_fingerprint',
  embeddingDim: 'embedding_dim',
  embeddingDistanceMetric: 'embedding_distance_metric',
  activeGeneration: 'active_generation',
  rebuildStatus: 'rebuild_status',
  rebuildGeneration: 'rebuild_generation',
  rebuildModelFingerprint: 'rebuild_model_fingerprint',
  rebuildTotal: 'rebuild_total',
  rebuildDone: 'rebuild_done',
  rebuildProcessed: 'rebuild_processed',
  rebuildFailed: 'rebuild_failed',
  rebuildStartedAt: 'rebuild_started_at',
  rebuildUpdatedAt: 'rebuild_updated_at',
  rebuildStopRequested: 'rebuild_stop_requested',
  rebuildError: 'rebuild_error',
} as const

export const KB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kb_documents (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'legacy',
  source_ref TEXT,
  corpus_kind TEXT NOT NULL DEFAULT 'unknown',
  material_role TEXT,
  chapter_number INTEGER,
  chapter_title TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT,
  file_path TEXT NOT NULL DEFAULT '',
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  copy_present INTEGER NOT NULL DEFAULT 0,
  copy_content TEXT,
  copy_indexed_hash TEXT,
  copy_edited INTEGER NOT NULL DEFAULT 0,
  copy_index_dirty INTEGER NOT NULL DEFAULT 0,
  copy_indexed_revision INTEGER,
  copy_stale INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS kb_documents_source_type_idx ON kb_documents(source_type);
CREATE INDEX IF NOT EXISTS kb_documents_file_name_idx ON kb_documents(file_name);
CREATE INDEX IF NOT EXISTS kb_documents_corpus_kind_idx ON kb_documents(corpus_kind);

CREATE TABLE IF NOT EXISTS kb_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL DEFAULT '',
  corpus_kind TEXT NOT NULL DEFAULT 'unknown',
  ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  char_count INTEGER NOT NULL,
  token_estimate INTEGER NOT NULL,
  embedding BLOB,
  embedding_model TEXT,
  dim INTEGER,
  vector_state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kb_chunks_document_ordinal_idx ON kb_chunks(document_id, ordinal);

CREATE TABLE IF NOT EXISTS kb_embedding_spaces (
  generation INTEGER PRIMARY KEY,
  model_fingerprint TEXT NOT NULL,
  distance_metric TEXT NOT NULL DEFAULT 'l2',
  vector_dimension INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  model_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS kb_embedding_spaces_identity_idx ON kb_embedding_spaces(model_fingerprint, distance_metric);

CREATE TABLE IF NOT EXISTS kb_space_vectors (
  generation INTEGER NOT NULL,
  chunk_id TEXT NOT NULL,
  embedding BLOB NOT NULL,
  dim INTEGER NOT NULL,
  PRIMARY KEY (generation, chunk_id)
);

CREATE TABLE IF NOT EXISTS kb_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

export const KB_META_DEFAULTS: Readonly<Record<string, string>> = {
  [KB_META_KEYS.schemaVersion]: String(KB_SCHEMA_VERSION),
  [KB_META_KEYS.indexVersion]: '0',
  [KB_META_KEYS.embeddingModel]: '',
  [KB_META_KEYS.embeddingFingerprint]: '',
  [KB_META_KEYS.embeddingDim]: '0',
  [KB_META_KEYS.embeddingDistanceMetric]: 'l2',
  [KB_META_KEYS.activeGeneration]: '',
  [KB_META_KEYS.rebuildStatus]: 'idle',
  [KB_META_KEYS.rebuildGeneration]: '',
  [KB_META_KEYS.rebuildModelFingerprint]: '',
  [KB_META_KEYS.rebuildTotal]: '0',
  [KB_META_KEYS.rebuildDone]: '0',
  [KB_META_KEYS.rebuildProcessed]: '0',
  [KB_META_KEYS.rebuildFailed]: '0',
  [KB_META_KEYS.rebuildStartedAt]: '',
  [KB_META_KEYS.rebuildUpdatedAt]: '',
  [KB_META_KEYS.rebuildStopRequested]: '0',
  [KB_META_KEYS.rebuildError]: '',
}

export function ensureKnowledgeSchema(db: KnowledgeDatabase): void {
  db.exec(KB_SCHEMA_SQL)
  const insert = db.prepare('INSERT OR IGNORE INTO kb_meta (key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(KB_META_DEFAULTS)) insert.run(key, value)
}

export function getMeta(db: KnowledgeDatabase, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM kb_meta WHERE key = ?').get(key) as { value?: unknown } | undefined
  return typeof row?.value === 'string' ? row.value : fallback
}

export function getMetaInt(db: KnowledgeDatabase, key: string, fallback = 0): number {
  const parsed = Number.parseInt(getMeta(db, key, ''), 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function setMeta(db: KnowledgeDatabase, key: string, value: string | number | null | undefined): void {
  db.prepare('INSERT INTO kb_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value === null || value === undefined ? '' : String(value))
}

export function getAllMeta(db: KnowledgeDatabase): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM kb_meta').all()
  const meta: Record<string, string> = {}
  for (const row of rows) meta[String(row.key)] = String(row.value ?? '')
  return meta
}

/** Increments the persisted index version (cache invalidation key) and returns the new value. */
export function bumpIndexVersion(db: KnowledgeDatabase): number {
  const next = getMetaInt(db, KB_META_KEYS.indexVersion, 0) + 1
  setMeta(db, KB_META_KEYS.indexVersion, next)
  return next
}

export function withTransaction<T>(db: KnowledgeDatabase, fn: () => T): T {
  if (typeof db.transaction === 'function') {
    return db.transaction(fn)()
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  }
}
