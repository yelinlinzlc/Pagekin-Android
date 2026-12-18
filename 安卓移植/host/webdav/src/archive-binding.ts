// Default archive adapter: re-uses the P2-8 `@pagekin/host-archive` high-level API (read-only import of its
// TypeScript source; esbuild bundles it into this package's single dist file together with the real upstream
// archive/restore services and migrations). Embedding hosts or tests can inject a different adapter through
// `configureWebdavHost({ archive })`.

import {
  exportProjectArchive as hostArchiveExport,
  restoreProjectArchive as hostArchiveRestore,
  ensureArchiveHost,
} from '../../archive/src/index'
import type { ArchiveAdapter } from './types'

export const bundledArchiveAdapter: ArchiveAdapter = {
  async exportProjectArchive(options) {
    ensureArchiveHost()
    const result = await hostArchiveExport({
      projectPath: options.projectPath,
      outFile: options.outFile,
      attemptParentPath: options.attemptParentPath,
      snapshotGeneration: options.snapshotGeneration,
      now: options.now,
      signal: options.signal,
      onProgress: options.onProgress as never,
    })
    return result
  },
  async restoreProjectArchive(options) {
    ensureArchiveHost()
    const result = await hostArchiveRestore({
      archivePath: options.archivePath,
      targetRoot: options.targetRoot,
      targetParentDir: options.targetParentDir,
      suggestedName: options.suggestedName,
      newProjectId: options.newProjectId,
      now: options.now,
      signal: options.signal,
      onProgress: options.onProgress as never,
    })
    return result
  },
}
