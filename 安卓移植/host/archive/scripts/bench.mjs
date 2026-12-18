// Performance / size benchmark for @pagekin/host-archive (P2-8 report data).
// Creates real fixture projects (seeded + minimal), exports, inspects, verifies and restores (3 iterations each),
// plus restores the three upstream desktop fixture archives. Writes artifacts/bench-report.json.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const archiveRoot = path.resolve(here, '..')
const pagekinRoot = path.resolve(archiveRoot, '../../..')
const api = await import(pathToFileURL(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')).href)
const fixtures = await import(pathToFileURL(path.join(archiveRoot, 'artifacts', 'test-fixture-builder.mjs')).href)
const sqlite = await import(pathToFileURL(path.join(archiveRoot, '..', 'sqlite', 'dist', 'index.mjs')).href)
const Database = sqlite.default

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-archive-bench-'))
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const sum = values.reduce((acc, value) => acc + value, 0)
  return {
    runs: values.length,
    min: +Math.min(...values).toFixed(3),
    median: +sorted[Math.floor(sorted.length / 2)].toFixed(3),
    avg: +(sum / values.length).toFixed(3),
    max: +Math.max(...values).toFixed(3),
    values: values.map(value => +value.toFixed(3)),
  }
}
const round = value => +value.toFixed(3)

try {
  const iterations = 3
  const pipeline = { fixtureCreateMs: [], exportMs: [], inspectLightMs: [], verifyPayloadMs: [], restoreMs: [] }
  const sizes = []
  for (let i = 0; i < iterations; i += 1) {
    const tCreate = performance.now()
    const info = fixtures.createFixtureProject({ parentDir: path.join(base, `p${i}`, 'projects'), name: '铜钥匙' })
    pipeline.fixtureCreateMs.push(performance.now() - tCreate)
    const exported = await api.exportProjectArchive({
      projectPath: info.root,
      outDir: path.join(base, `p${i}`, 'out'),
      snapshotGeneration: `bench-${i}`,
      now: '2026-12-18T10:00:00.000Z',
    })
    pipeline.exportMs.push(exported.elapsedMs)
    const light = await api.inspectArchive(exported.archivePath)
    pipeline.inspectLightMs.push(light.elapsedMs)
    const verified = await api.verifyArchive(exported.archivePath)
    pipeline.verifyPayloadMs.push(verified.elapsedMs)
    const restored = await api.restoreProjectArchive({
      archivePath: exported.archivePath,
      targetParentDir: path.join(base, `p${i}`, 'restore'),
    })
    pipeline.restoreMs.push(restored.elapsedMs)
    sizes.push(exported.archiveByteSize)
  }

  // Minimal project (unseeded) pipeline, single run.
  const tMin = performance.now()
  const minimal = fixtures.createFixtureProject({ parentDir: path.join(base, 'min', 'projects'), name: '空白书', seed: false, rawAssets: false })
  const minimalCreateMs = performance.now() - tMin
  const minimalExport = await api.exportProjectArchive({ projectPath: minimal.root, outDir: path.join(base, 'min', 'out'), now: '2026-12-18T10:00:00.000Z' })
  const minimalInspect = await api.verifyArchive(minimalExport.archivePath)
  const minimalRestore = await api.restoreProjectArchive({ archivePath: minimalExport.archivePath, targetParentDir: path.join(base, 'min', 'restore') })

  const upstreamFixtures = []
  for (const file of ['schema7-hard-deleted-middle.ainovel', 'schema8-continuity-baseline.ainovel', 'schema11-review-cycle.ainovel']) {
    const archivePath = path.join(pagekinRoot, 'test', 'fixtures', 'portable', file)
    const inspection = await api.inspectArchive(archivePath, { verifyPayload: true })
    const restored = await api.restoreProjectArchive({ archivePath, targetParentDir: path.join(base, 'upstream-restore') })
    const db = new Database(path.join(restored.projectPath, '.ai-novel', 'project.db'), { readonly: true, fileMustExist: true })
    let userVersion
    try { userVersion = db.pragma('user_version', { simple: true }) } finally { db.close() }
    upstreamFixtures.push({
      file,
      archiveByteSize: fs.statSync(archivePath).size,
      sourceSchemaVersion: inspection.sourceSchemaVersion,
      inspectVerifyMs: inspection.elapsedMs,
      restoreMs: restored.elapsedMs,
      restoredUserVersion: userVersion,
      targetProjectId: restored.receipt.targetProjectId,
    })
  }

  const build = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'artifacts', 'build-meta.json'), 'utf8'))
  const bundleSha256 = createHash('sha256').update(fs.readFileSync(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs'))).digest('hex')
  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      sqlite: (() => { const db = new Database(':memory:'); try { return db.prepare('select sqlite_version() as v').get().v } finally { db.close() } })(),
      esbuild: build.esbuild,
    },
    bundle: {
      file: 'dist/pagekin-archive.mjs',
      bytes: fs.statSync(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')).size,
      sha256: bundleSha256,
      inputCount: build.inputCount,
      upstreamElectronModules: build.upstreamElectronModuleCount,
      upstreamSrcModules: build.upstreamSrcModuleCount,
      ownModules: build.ownModules.length,
      thirdPartyModules: build.thirdPartyModules.length,
    },
    seededPipeline: {
      iterations,
      fixture: 'seeded (1 finalized draft + outbox + 2 characters + avatar + 4 raw assets + generation/import rows)',
      archiveBytes: { values: sizes, avg: Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length) },
      timingsMs: {
        fixtureCreate: stats(pipeline.fixtureCreateMs),
        export: stats(pipeline.exportMs),
        inspectLight: stats(pipeline.inspectLightMs),
        verifyPayload: stats(pipeline.verifyPayloadMs),
        restore: stats(pipeline.restoreMs),
      },
    },
    minimalPipeline: {
      fixture: 'minimal (no seed rows, no raw assets)',
      fixtureCreateMs: round(minimalCreateMs),
      archiveByteSize: minimalExport.archiveByteSize,
      archiveEntries: minimalInspect.entries.length,
      exportMs: minimalExport.elapsedMs,
      verifyPayloadMs: minimalInspect.elapsedMs,
      restoreMs: minimalRestore.elapsedMs,
    },
    upstreamDesktopFixtures: upstreamFixtures,
  }
  const output = path.join(archiveRoot, 'artifacts', 'bench-report.json')
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(report, null, 2))
} finally {
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* ignore */ }
}
