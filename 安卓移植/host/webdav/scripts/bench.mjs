// Benchmark for @pagekin/host-webdav (loopback mock WebDAV, real host/archive export + restore).
// 3 rounds on fresh data dirs/projects: real fixture project -> backup (binding mode) -> list -> restore-copy.
// Writes artifacts/bench-report.json and artifacts/bench-run.txt.

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const webdavRoot = path.resolve(here, '..')

const helpers = await import(pathToFileURL(path.join(webdavRoot, 'test', 'helpers.mjs')).href)
const { startMockWebDav } = await import(pathToFileURL(path.join(webdavRoot, 'test', 'mock-webdav.mjs')).href)

const api = await helpers.loadApi()
const ROUNDS = 3
const BOOK = 'cloud-book-bench'
const roundResults = []

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const sum = sorted.reduce((acc, value) => acc + value, 0)
  const round = value => Math.round(value * 10) / 10
  return {
    min: round(sorted[0]),
    median: round(sorted[Math.floor(sorted.length / 2)]),
    avg: round(sum / sorted.length),
    max: round(sorted[sorted.length - 1]),
    rounds: sorted.map(round),
  }
}

for (let round = 0; round < ROUNDS; round += 1) {
  const base = helpers.workspace(`pk-webdav-bench-${round}-`)
  const dataDir = path.join(base, 'host-data')
  const dav = await startMockWebDav()
  try {
    const fixtureStarted = performance.now()
    const info = await helpers.createFixtureProject(path.join(base, 'projects'), `基准书${round + 1}`)
    const fixtureMs = performance.now() - fixtureStarted
    const keys = helpers.testKeystore(api)
    api.configureWebdavHost({ dataDir, keystore: keys.hooks })
    const accountId = helpers.randomUUID()
    api.saveCredential({ accountId, ...helpers.accountOf(dav) })
    api.confirmBinding({
      localProjectId: info.projectId, localEndpointAccountId: accountId, cloudBookId: BOOK,
      lastSelectedParentGenerationIds: [], expectedRevision: null,
    })

    const backupStarted = performance.now()
    const backup = await api.backupProject({
      projectPath: info.root,
      localProjectId: info.projectId,
      disclosureConfirmed: true,
      operationId: helpers.randomUUID(),
    })
    const backupWallMs = performance.now() - backupStarted

    const listStarted = performance.now()
    const listed = await api.listBackups({ accountId, cloudBookId: BOOK })
    const listWallMs = performance.now() - listStarted

    const restoreStarted = performance.now()
    const restore = await api.restoreBackupAsCopy({
      accountId,
      cloudBookId: BOOK,
      generationId: backup.generation.generationId,
      targetParentDir: path.join(base, 'restores'),
      operationId: helpers.randomUUID(),
    })
    const restoreWallMs = performance.now() - restoreStarted

    roundResults.push({
      round,
      fixtureProjectMs: Math.round(fixtureMs * 10) / 10,
      archiveByteSize: backup.archiveByteSize,
      archiveSha256: backup.archiveSha256,
      backup: {
        wallMs: Math.round(backupWallMs * 10) / 10,
        elapsedMs: backup.elapsedMs,
      },
      list: { wallMs: Math.round(listWallMs * 10) / 10, generationCount: listed.length },
      restore: {
        wallMs: Math.round(restoreWallMs * 10) / 10,
        elapsedMs: restore.elapsedMs,
        downloadMs: restore.download.elapsedMs,
        downloadBytes: restore.download.archiveByteSize,
        state: restore.state,
      },
      stagingFilesLeft: helpers.listFiles(path.join(dataDir, 'cloud-backup-staging')).length,
      restoredRootExists: fs.existsSync(path.join(path.join(base, 'restores'), path.basename(info.root))),
    })
  } finally {
    await dav.stop()
  }
}

const archiveSizes = roundResults.map(item => item.archiveByteSize)
const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  esbuild: JSON.parse(fs.readFileSync(path.join(webdavRoot, 'artifacts', 'build-meta.json'), 'utf8')).esbuild,
  bundleBytes: fs.statSync(path.join(webdavRoot, 'dist', 'pagekin-webdav.mjs')).size,
  rounds: ROUNDS,
  archiveByteSize: { min: Math.min(...archiveSizes), max: Math.max(...archiveSizes), rounds: archiveSizes },
  timingMs: {
    fixtureProject: stats(roundResults.map(item => item.fixtureProjectMs)),
    backupProject: stats(roundResults.map(item => item.backup.wallMs)),
    listBackups: stats(roundResults.map(item => item.list.wallMs)),
    restoreBackupAsCopy: stats(roundResults.map(item => item.restore.wallMs)),
    restoreDownloadOnly: stats(roundResults.map(item => item.restore.downloadMs)),
  },
  roundResults,
}
fs.writeFileSync(path.join(webdavRoot, 'artifacts', 'bench-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')

const lines = [
  `node ${process.version} ${process.platform}/${process.arch} rounds=${ROUNDS}`,
  `archive bytes: min=${report.archiveByteSize.min} max=${report.archiveByteSize.max} (${archiveSizes.join(', ')})`,
  `backupProject (export + WebDAV upload + binding): median ${report.timingMs.backupProject.median} ms (min ${report.timingMs.backupProject.min} / max ${report.timingMs.backupProject.max})`,
  `listBackups (PROPFIND + verify archives): median ${report.timingMs.listBackups.median} ms`,
  `restoreBackupAsCopy (download + restore + binding): median ${report.timingMs.restoreBackupAsCopy.median} ms; download-only median ${report.timingMs.restoreDownloadOnly.median} ms`,
  ...roundResults.map(item => `round ${item.round + 1}: archive=${item.archiveByteSize}B backup=${item.backup.wallMs}ms list=${item.list.wallMs}ms restore=${item.restore.wallMs}ms (download ${item.restore.downloadMs}ms) stagingLeft=${item.stagingFilesLeft} restored=${item.restoredRootExists}`),
]
fs.writeFileSync(path.join(webdavRoot, 'artifacts', 'bench-run.txt'), lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
