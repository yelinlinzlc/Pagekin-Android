import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadDatabase, loadKnowledge, tmpRoot } from './support/helpers.mjs'
import { runBenchmarkScenario } from './support/benchmark.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()

function dirFor(label) {
  fs.mkdirSync(tmpRoot, { recursive: true })
  const dir = fs.mkdtempSync(`${tmpRoot}/bench-test-${label}-`)
  return dir
}

function saveResult(dir, result) {
  fs.writeFileSync(`${dir}/result.json`, JSON.stringify(result, null, 2))
  fs.copyFileSync(`${dir}/result.json`, `${tmpRoot}/../${result.label.replace('test-', 'bench-test-')}.json`)
}

function report(t, result) {
  const line = [
    `[bench ${result.label}] chunks=${result.chunks} dim=${result.dim} file=${result.import.fileMB}MB import=${result.import.ms}ms (${result.import.chunksPerSecond}/s)`,
    `coldCache p50=${result.coldCacheSearch.p50}ms p95=${result.coldCacheSearch.p95}ms coldReopen=${result.coldReopenSearchMs}ms`,
    `warmVector p50=${result.warmVectorSearch.p50}ms p95=${result.warmVectorSearch.p95}ms`,
    `filtered p50=${result.warmFilteredVectorSearch.p50}ms p95=${result.warmFilteredVectorSearch.p95}ms`,
    `hybrid p50=${result.warmHybridSearch.p50}ms p95=${result.warmHybridSearch.p95}ms`,
    `ftsTypical p50=${result.ftsTypical.p50}ms p95=${result.ftsTypical.p95}ms`,
    `cacheMatrix=${result.memory.cacheMatrixMB}MB totalJsDelta=${result.memory.totalJsDeltaMB}MB rss=${result.memory.rssMB}MB`,
  ].join('\n  ')
  t.diagnostic(line)
  console.log(line)
}

test('benchmark: 10,000 chunks x 384 dims — cold build, warm p50/p95, filtered/hybrid/FTS latency, memory budgets', async (t) => {
  const dir = dirFor('10k-384')
  try {
    const result = await runBenchmarkScenario({
      Database, kb, dir, label: 'test-10k-384', chunks: 10_000, dim: 384, docs: 100,
      topK: 5, warmIterations: 30, coldIterations: 4, ftsIterations: 6,
    })
    report(t, result)
    assert.equal(result.chunks, 10_000)
    assert.equal(result.dim, 384)
    assert.equal(result.docs, 100)
    // import: 10k vectors written with BLOB storage (sanity bound, measured ~0.25s locally)
    assert.ok(result.import.ms < 5000, `import took ${result.import.ms}ms`)
    // cold cache build (read 10k BLOBs + build Float32 matrix + scan) target <= 200ms locally
    assert.ok(result.coldReopenSearchMs <= 300, `cold reopen search ${result.coldReopenSearchMs}ms > 300ms budget`)
    assert.ok(result.coldCacheSearch.p95 <= 300, `cold cache p95 ${result.coldCacheSearch.p95}ms > 300ms budget`)
    // warm vector search target <= 100ms on mid-range hardware; locally ~2ms
    assert.ok(result.warmVectorSearch.p50 <= 50, `warm p50 ${result.warmVectorSearch.p50}ms > 50ms budget`)
    assert.ok(result.warmVectorSearch.p95 <= 100, `warm p95 ${result.warmVectorSearch.p95}ms > 100ms budget`)
    // filtered (timeline isolation) SQL candidate selection + scan stays within the 200ms interactive budget
    assert.ok(result.warmFilteredVectorSearch.p95 <= 200, `filtered p95 ${result.warmFilteredVectorSearch.p95}ms > 200ms budget`)
    // hybrid = query embedding + vector + FTS + fusion
    assert.ok(result.warmHybridSearch.p95 <= 250, `hybrid p95 ${result.warmHybridSearch.p95}ms > 250ms budget`)
    assert.ok(result.ftsTypical.p95 <= 250, `fts p95 ${result.ftsTypical.p95}ms > 250ms budget`)
    // cached matrix footprint: 10000 * 384 * 4 bytes = 14.65 MB (+ inverse norms 40KB)
    const expectedMatrixMB = (10_000 * 384 * 4) / (1024 * 1024)
    assert.ok(Math.abs(result.memory.cacheMatrixMB - expectedMatrixMB) < 0.2, `cache matrix ${result.memory.cacheMatrixMB}MB vs expected ${expectedMatrixMB.toFixed(2)}MB`)
    assert.equal(result.memory.cacheRows, 10_000)
    assert.equal(result.memory.cacheDim, 384)
    // heap/external growth across import + cache + queries stays bounded (includes GC slack from 10k JS vectors);
    // the deterministic cache footprint is asserted above via cacheMatrixMB
    assert.ok(result.memory.totalJsDeltaMB < 400, `total JS delta ${result.memory.totalJsDeltaMB}MB`)
    // persist benchmark evidence under artifacts
    saveResult(dir, result)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

test('benchmark: 10,000 chunks x 1536 dims — warm vector latency and memory footprint', async (t) => {
  const dir = dirFor('10k-1536')
  try {
    const result = await runBenchmarkScenario({
      Database, kb, dir, label: 'test-10k-1536', chunks: 10_000, dim: 1536, docs: 100,
      topK: 5, warmIterations: 10, coldIterations: 2, ftsIterations: 2,
    })
    report(t, result)
    assert.equal(result.chunks, 10_000)
    assert.equal(result.dim, 1536)
    assert.ok(result.coldReopenSearchMs <= 500, `1536 cold reopen ${result.coldReopenSearchMs}ms > 500ms budget`)
    assert.ok(result.warmVectorSearch.p50 <= 100, `1536 warm p50 ${result.warmVectorSearch.p50}ms > 100ms budget`)
    assert.ok(result.warmVectorSearch.p95 <= 150, `1536 warm p95 ${result.warmVectorSearch.p95}ms > 150ms budget`)
    assert.ok(result.warmFilteredVectorSearch.p95 <= 250, `1536 filtered p95 ${result.warmFilteredVectorSearch.p95}ms > 250ms budget`)
    const expectedMatrixMB = (10_000 * 1536 * 4) / (1024 * 1024)
    assert.ok(Math.abs(result.memory.cacheMatrixMB - expectedMatrixMB) < 0.3, `cache matrix ${result.memory.cacheMatrixMB}MB vs expected ${expectedMatrixMB.toFixed(2)}MB`)
    assert.equal(result.memory.cacheRows, 10_000)
    saveResult(dir, result)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

test('benchmark: 20,000 chunks x 384 dims — stays inside the interactive budget', async (t) => {
  const dir = dirFor('20k-384')
  try {
    const result = await runBenchmarkScenario({
      Database, kb, dir, label: 'test-20k-384', chunks: 20_000, dim: 384, docs: 200,
      topK: 5, warmIterations: 15, coldIterations: 2, ftsIterations: 3,
    })
    report(t, result)
    assert.equal(result.chunks, 20_000)
    assert.ok(result.warmVectorSearch.p95 <= 100, `20k warm p95 ${result.warmVectorSearch.p95}ms > 100ms budget`)
    assert.ok(result.coldReopenSearchMs <= 500, `20k cold reopen ${result.coldReopenSearchMs}ms > 500ms budget`)
    assert.ok(result.warmFilteredVectorSearch.p95 <= 200, `20k filtered p95 ${result.warmFilteredVectorSearch.p95}ms > 200ms budget`)
    assert.ok(result.warmHybridSearch.p95 <= 350, `20k hybrid p95 ${result.warmHybridSearch.p95}ms > 350ms budget`)
    saveResult(dir, result)
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
