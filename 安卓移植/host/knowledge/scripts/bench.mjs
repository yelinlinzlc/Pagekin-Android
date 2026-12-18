// Throughput/memory benchmark for @pagekin/host-knowledge.
// Usage: node --expose-gc scripts/bench.mjs [--out artifacts/bench.json] [--scenarios 10000x384,10000x1536,20000x384]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const artifactsDir = path.join(projectRoot, 'artifacts')
const tmpDir = path.join(artifactsDir, 'bench-tmp')

const args = process.argv.slice(2)
function argValue(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const scenariosArg = argValue('--scenarios', process.env.KB_BENCH_SCENARIOS ?? '10000x384,10000x1536,20000x384')
const outFile = path.resolve(projectRoot, argValue('--out', 'artifacts/bench.json'))
const warmIterations = Number(argValue('--warm', process.env.KB_BENCH_WARM ?? '50'))

const { default: Database } = await import(pathToFileURL(path.join(projectRoot, '..', 'sqlite', 'dist', 'index.mjs')).href)
const kb = await import(pathToFileURL(path.join(projectRoot, 'dist', 'index.mjs')).href)
const { runBenchmarkScenario } = await import(pathToFileURL(path.join(projectRoot, 'test', 'support', 'benchmark.mjs')).href)

fs.mkdirSync(tmpDir, { recursive: true })
const scenarios = scenariosArg.split(',').map(part => part.trim()).filter(Boolean).map((spec) => {
  const match = /^(\d+)x(\d+)$/.exec(spec)
  if (!match) throw new Error(`invalid scenario ${spec} (expected <chunks>x<dim>)`)
  return { label: spec.replace('x', '-x-'), chunks: Number(match[1]), dim: Number(match[2]), docs: Math.max(10, Math.round(Number(match[1]) / 100)) }
})

const results = []
for (const scenario of scenarios) {
  const docs = scenario.docs
  const result = await runBenchmarkScenario({
    Database, kb, dir: tmpDir,
    label: `bench-${scenario.chunks}-${scenario.dim}`,
    chunks: scenario.chunks, dim: scenario.dim, docs,
    warmIterations,
    memorySample: true,
  })
  results.push(result)
  console.log(`[${result.label}] chunks=${result.chunks} dim=${result.dim} file=${result.import.fileMB}MB import=${result.import.ms}ms (${result.import.chunksPerSecond}/s)`)
  console.log(`  coldCache=${JSON.stringify(result.coldCacheSearch)} coldReopen=${result.coldReopenSearchMs}ms`)
  console.log(`  warmVector=${JSON.stringify(result.warmVectorSearch)} filtered=${JSON.stringify(result.warmFilteredVectorSearch)}`)
  console.log(`  hybrid=${JSON.stringify(result.warmHybridSearch)}`)
  console.log(`  ftsTypical=${JSON.stringify(result.ftsTypical)} ftsWorst=${JSON.stringify(result.ftsWorstCase)}`)
  console.log(`  memory cacheMatrix=${result.memory.cacheMatrixMB}MB totalJsDelta=${result.memory.totalJsDeltaMB}MB (heapDelta=${result.memory.heapDeltaMB}MB, arrayBuffersDelta=${result.memory.arrayBuffersDeltaMB}MB) rssDelta=${result.memory.rssDeltaMB}MB heap=${result.memory.heapUsedMB}MB external=${result.memory.externalMB}MB rss=${result.memory.rssMB}MB`)
}

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  sqlite: process.versions.sqlite,
  platform: `${process.platform}-${process.arch}`,
  gcExposed: typeof globalThis.gc === 'function',
  warmIterations,
  adapter: 'host/sqlite/dist/index.mjs (node:sqlite DatabaseSync)',
  results,
}
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`)
console.log(`wrote ${path.relative(projectRoot, outFile)}`)

// remove temporary DB files after the run to keep the workspace small
try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
