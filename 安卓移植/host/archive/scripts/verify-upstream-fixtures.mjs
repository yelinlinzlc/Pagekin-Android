// Optional CLI smoke: inspects (with payload verification) and restores the real desktop fixture archives from
// Pagekin/test/fixtures/portable into a temporary folder, checks the upgraded schema with host/sqlite and prints
// a JSON summary. Exit code 0 when all three fixtures restore to schema 13.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const archiveRoot = path.resolve(here, '..')
const pagekinRoot = path.resolve(archiveRoot, '../../..')
const api = await import(pathToFileURL(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')).href)
const sqlite = await import(pathToFileURL(path.join(archiveRoot, '..', 'sqlite', 'dist', 'index.mjs')).href)
const Database = sqlite.default

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-archive-fixture-smoke-'))
const results = []
let ok = true
try {
  for (const file of ['schema7-hard-deleted-middle.ainovel', 'schema8-continuity-baseline.ainovel', 'schema11-review-cycle.ainovel']) {
    const archivePath = path.join(pagekinRoot, 'test', 'fixtures', 'portable', file)
    try {
      const inspection = await api.inspectArchive(archivePath, { verifyPayload: true })
      const restored = await api.restoreProjectArchive({ archivePath, targetParentDir: path.join(base, 'restored') })
      const db = new Database(path.join(restored.projectPath, '.ai-novel', 'project.db'), { readonly: true, fileMustExist: true })
      let check
      try {
        check = {
          userVersion: db.pragma('user_version', { simple: true }),
          integrity: db.pragma('integrity_check', { simple: true }),
          tables: db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n,
          views: db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='view'").get().n,
          drafts: db.prepare('SELECT COUNT(*) AS n FROM drafts_all').get().n,
        }
      } finally { db.close() }
      const pass = check.userVersion === 13 && check.integrity === 'ok' && check.tables === 55 && check.views === 4
      ok &&= pass
      results.push({
        file, ok: pass, sourceSchemaVersion: inspection.sourceSchemaVersion, projectName: inspection.projectName,
        payloadVerified: inspection.payloadVerified, entries: inspection.entries.length,
        archiveBytes: inspection.archiveByteSize, inspectVerifyMs: inspection.elapsedMs,
        restoreMs: restored.elapsedMs, targetProjectId: restored.receipt.targetProjectId, ...check,
      })
    } catch (error) {
      ok = false
      results.push({ file, ok: false, error: error?.message ?? String(error), code: error?.code })
    }
  }
} finally {
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* ignore */ }
}
console.log(JSON.stringify({ node: process.version, fixtures: results }, null, 2))
if (!ok) process.exit(1)
