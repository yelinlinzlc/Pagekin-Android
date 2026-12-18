// P2-8b: knowledge-base archive benchmark (30 docs / ~60 chunks / 64-dim fake vectors, 3 iterations).
// Measures export / inspect / verify / restore timings and archive / sidecar sizes. Writes artifacts/bench-knowledge.json.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const archiveRoot = path.resolve(here, '..')
const api = await import(pathToFileURL(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')).href)
const fixtures = await import(pathToFileURL(path.join(archiveRoot, 'artifacts', 'test-fixture-builder.mjs')).href)
const sqlite = await import(pathToFileURL(path.join(archiveRoot, '..', 'sqlite', 'dist', 'index.mjs')).href)
const knowledge = await import(pathToFileURL(path.join(archiveRoot, '..', 'knowledge', 'dist', 'index.mjs')).href)
const Database = sqlite.default

const DIM = 64
const FP = 'bench|mock-embed|64'
const embedder = {
  modelFingerprint: FP,
  modelName: 'bench-mock-64',
  distanceMetric: 'l2',
  dimension: DIM,
  configured: () => true,
  embed(texts) {
    return texts.map(text => {
      const vector = new Array(DIM)
      let state = 2166136261
      for (let index = 0; index < text.length; index += 1) state = Math.imul(state ^ text.charCodeAt(index), 16777619) >>> 0
      for (let index = 0; index < DIM; index += 1) {
        state = Math.imul(state ^ (index + 1), 16777619) >>> 0
        vector[index] = Math.fround(((state / 0xffffffff) * 2 - 1))
      }
      return vector
    })
  },
}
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

async function seedKnowledge(info) {
  const kbPath = path.join(info.storageRoot, 'knowledge.db')
  const db = new Database(kbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  const store = knowledge.createSqliteKnowledgeStore({ db, embedder })
  for (let index = 0; index < 30; index += 1) {
    const role = index % 3
    const text = `第${index + 1}节 渡口档案：林澈在雨夜清点账本与银两，铜钥匙开启北门旧仓，灯塔照亮渡船归路，`
      + `这一段记录第${index + 1}份资料的细节，用于验证知识库归档次数的统计、全文检索与向量复用，内容长度足以形成稳定的分块与向量。`
      + `补充记录：渡口老人讲述当年旧事，账本页码与银两数目一一对应（编号 ${index + 1}）。`
    await store.importText({
      text,
      fileName: `档案-${String(index + 1).padStart(2, '0')}.txt`,
      title: `档案 ${index + 1}`,
      sourceType: role === 0 ? 'planning' : role === 1 ? 'finalized' : 'reference',
      ...(role === 0 ? { materialRole: 'author-material', corpusKind: 'project-knowledge' } : {}),
      ...(role === 1 ? { materialRole: 'finalized-chapter', corpusKind: 'project-knowledge', chapterNumber: index + 1 } : {}),
      ...(role === 2 ? { corpusKind: 'reference' } : {}),
      chunkSize: 120,
      chunkOverlap: 0,
    })
  }
  const kbStats = await store.getKnowledgeStats()
  store.close()
  db.close()
  return { kbPath, kbStats, sourceBytes: fs.statSync(kbPath).size }
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-archive-bench-kb-'))
try {
  const iterations = 3
  const timings = { fixtureMs: [], seedKbMs: [], exportMs: [], inspectMs: [], verifyMs: [], restoreMs: [] }
  const sizes = []
  let lastSummary = null
  for (let i = 0; i < iterations; i += 1) {
    const tCreate = performance.now()
    const info = fixtures.createFixtureProject({
      parentDir: path.join(base, `p${i}`, 'projects'), name: '铜钥匙', seed: true, rawAssets: true,
    })
    timings.fixtureMs.push(performance.now() - tCreate)
    const tSeed = performance.now()
    const seeded = await seedKnowledge(info)
    timings.seedKbMs.push(performance.now() - tSeed)

    const exported = await api.exportProjectArchive({
      projectPath: info.root,
      outDir: path.join(base, `p${i}`, 'out'),
      snapshotGeneration: `bench-kb-${i}`,
      now: '2026-12-18T10:00:00.000Z',
    })
    timings.exportMs.push(exported.elapsedMs)
    const light = await api.inspectArchive(exported.archivePath)
    timings.inspectMs.push(light.elapsedMs)
    const verified = await api.verifyArchive(exported.archivePath)
    timings.verifyMs.push(verified.elapsedMs)
    const restored = await api.restoreProjectArchive({
      archivePath: exported.archivePath,
      targetParentDir: path.join(base, `p${i}`, 'restore'),
      now: '2026-12-19T01:02:03.000Z',
    })
    timings.restoreMs.push(restored.elapsedMs)
    sizes.push(exported.archiveByteSize)
    if (i === iterations - 1) {
      const restoredKb = path.join(restored.projectPath, '.ai-novel', 'knowledge.db')
      lastSummary = {
        sourceKnowledgeDbBytes: seeded.sourceBytes,
        restoredKnowledgeDbBytes: fs.statSync(restoredKb).size,
        knowledgeDocuments: seeded.kbStats.documentCount,
        knowledgeChunks: seeded.kbStats.totalChunks,
        embeddedChunks: seeded.kbStats.embeddedChunks,
        vectorDimension: seeded.kbStats.vectorDimension,
        restoredKnowledge: restored.knowledge,
        archiveEntries: verified.entries.map(entry => ({ path: entry.path, byteSize: entry.byteSize })),
        inspectKnowledge: verified.knowledge,
      }
    }
  }
  const report = {
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, platform: process.platform, arch: process.arch, esbuild: JSON.parse(fs.readFileSync(path.join(archiveRoot, 'artifacts', 'build-meta.json'), 'utf8')).esbuild },
    scenario: {
      documents: 30, chunkSize: 120, vectorDimension: DIM, embedder: FP,
      fixture: 'seeded project (draft/outbox/characters/avatar/raw assets) + 30 SQLite knowledge docs with fake vectors',
      iterations,
    },
    bundle: {
      bytes: fs.statSync(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')).size,
      sha256: createHash('sha256').update(fs.readFileSync(path.join(archiveRoot, 'dist', 'pagekin-archive.mjs'))).digest('hex'),
    },
    archiveBytes: { values: sizes, avg: Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length) },
    timingsMs: Object.fromEntries(Object.entries(timings).map(([key, values]) => [key, stats(values)])),
    lastSummary,
  }
  fs.writeFileSync(path.join(archiveRoot, 'artifacts', 'bench-knowledge.json'), `${JSON.stringify(report, null, 2)}\n`)
  const lines = [
    `bundle ${report.bundle.bytes}B sha256=${report.bundle.sha256}`,
    `archiveBytes avg=${report.archiveBytes.avg} values=${sizes.join(',')}`,
    ...Object.entries(timings).map(([key, values]) => `${key}: min=${round(Math.min(...values))} median=${round(stats(values).median)} avg=${round(values.reduce((a, b) => a + b, 0) / values.length)} max=${round(Math.max(...values))}`),
    `kb: docs=${lastSummary.knowledgeDocuments} chunks=${lastSummary.knowledgeChunks} vectors=${lastSummary.embeddedChunks} dim=${lastSummary.vectorDimension}`,
    `entries: ${verifiedLine(lastSummary)}`,
  ].join('\n')
  fs.writeFileSync(path.join(archiveRoot, 'artifacts', 'bench-knowledge-run.txt'), `${lines}\n`)
  console.log(lines)
} finally {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

function verifiedLine(summary) {
  return summary.archiveEntries.map(entry => `${entry.path}=${entry.byteSize}`).join(', ')
}
