// Host adapter for upstream `electron/services/project-sqlite-host.ts` (redirected by an esbuild plugin in
// scripts/build.mjs for every `electron/services/*` → `./project-sqlite-host` import).
//
// Upstream runs `verifyCanonicalProjectData()` (project:open on another project) and `project:peek-overview`
// through `new Worker(<bundle-dir>/project-sqlite-worker.js)`. In a single-file ESM host bundle there is no
// sibling worker script on disk, so the worker job is executed in-process with the exact same steps as
// `electron/services/project-sqlite-worker.ts` (openProjectSqlite → tidyReviewProofs → readonly ledger check;
// peek → readPeekSnapshot). It is still 100% upstream repository/service code; only the Worker transport is
// replaced. Dynamic imports keep module init order identical to the worker (project-peek <-> this module cycle
// resolves at call time).
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

export interface ProjectSqliteWorkerOptions {
  workerScript?: string
  electronExports?: string[]
}

export interface OpenedProjectSqlite {
  identity: { database: string; wal: string }
  ledgerNeedsAdmission: boolean
}

export interface ProjectSqliteJob {
  kind: 'open' | 'peek'
  databasePath: string
  request?: unknown
}

export function serializeWorkerError(error: unknown): { name: string; message: string; code?: string } {
  const failure = error instanceof Error ? error : new Error(String(error))
  const code = (failure as { code?: unknown }).code
  return {
    name: failure.name,
    message: failure.message,
    ...(typeof code === 'string' ? { code } : {}),
  }
}

async function openInProcess(databasePath: string): Promise<OpenedProjectSqlite> {
  const [migration, ledger, proofs] = await Promise.all([
    import('../../../../../electron/services/sqlite-project-migration'),
    import('../../../../../electron/repositories/generation-ledger-admission'),
    import('../../../../../electron/services/review-proof-tidy'),
  ])
  let identity = migration.openProjectSqlite({ databasePath })
  if (proofs.tidyReviewProofs(databasePath)) identity = migration.openProjectSqlite({ databasePath })
  const reader = new Database(databasePath, { readonly: true, fileMustExist: true })
  try {
    return { identity, ledgerNeedsAdmission: ledger.ledgerNeedsAdmission(reader) }
  } finally {
    reader.close()
  }
}

export async function runProjectSqliteJobInWorker<J extends ProjectSqliteJob>(
  job: J,
  _options: Partial<ProjectSqliteWorkerOptions> = {},
): Promise<unknown> {
  if (job.kind === 'open') return await openInProcess(job.databasePath)
  const peek = await import('../../../../../electron/services/project-peek')
  return peek.readPeekSnapshot(job.request as Parameters<typeof peek.readPeekSnapshot>[0])
}
