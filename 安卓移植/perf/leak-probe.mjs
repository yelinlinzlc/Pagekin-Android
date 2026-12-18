// Focused memory-growth probe run in a child process with --expose-gc.
// Opens the existing fixture project in a fresh host runtime, repeats saves + KB hybrid searches,
// forces GC at checkpoints and reports heapUsed/RSS after GC so V8 slack does not masquerade as a leak.
// Usage: node --expose-gc leak-probe.mjs <dataDir> <projectsDir> <projectPath> <rounds>
import { startRuntime, verifySnapshots } from './lib/harness.mjs'
import { countDraftUnits } from './lib/text.mjs'

const [dataDir, projectsDir, pp, roundsArg] = process.argv.slice(2)
const rounds = Math.max(1, Number(roundsArg || 40))
verifySnapshots()
const { runtime, invoke } = await startRuntime({ dataDir, projectsDir })
await runtime.start()
const opened = await invoke('project:open', pp, 'req-leak-probe')
if (!opened?.success) throw new Error(`project:open failed: ${JSON.stringify(opened)}`)
let ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
const drafts = await invoke('db:draft-list-all', pp, ctx)
const ids = [drafts[0].id, drafts[Math.floor(drafts.length / 2)].id, drafts[drafts.length - 1].id]
const contents = []
for (const id of ids) contents.push((await invoke('db:draft-get-full', id, pp, ctx)).content)

const mb = (bytes) => Math.round((bytes / 1048576) * 100) / 100
const snap = () => {
  globalThis.gc?.()
  const m = process.memoryUsage()
  return { rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), heapTotalMB: mb(m.heapTotal), externalMB: mb(m.external), arrayBuffersMB: mb(m.arrayBuffers) }
}
const checkpoints = []
const before = snap()
checkpoints.push({ round: 0, ...before })
const queries = ['铜镜旧案', '雪夜灯火', '渡口账本']
const t0 = performance.now()
for (let round = 1; round <= rounds; round += 1) {
  for (let k = 0; k < 3; k += 1) {
    const idx = (round + k) % 3
    const text = contents[idx] + (round % 2 === 0 ? '\n\n补写：铜镜依旧微凉，灯火未歇。' : '')
    const res = await invoke('db:draft-update-content', ids[idx], text, countDraftUnits(text), pp, ctx)
    if (!res?.success) throw new Error(`save failed round=${round}`)
  }
  for (let k = 0; k < 2; k += 1) {
    await invoke('kb:search', queries[(round + k) % queries.length], 5, pp, ctx)
  }
  if (round % 5 === 0) checkpoints.push({ round, ...snap() })
}
const elapsedMs = performance.now() - t0
const after = snap()
const first = checkpoints[1] ?? before
const last = checkpoints[checkpoints.length - 1]
const diag = runtime.getDiagnostics()
const result = {
  rounds, saves: rounds * 3, searches: rounds * 2, elapsedMs: Math.round(elapsedMs),
  gcAvailable: typeof globalThis.gc === 'function',
  before, after,
  heapUsedAfterGcDeltaMB: Math.round((after.heapUsedMB - before.heapUsedMB) * 100) / 100,
  rssDeltaMB: Math.round((after.rssMB - before.rssMB) * 100) / 100,
  firstCheckpointToLastHeapDeltaMB: Math.round((last.heapUsedMB - first.heapUsedMB) * 100) / 100,
  checkpoints,
  hostErrors: diag.hostErrors.length, transportErrors: diag.transportErrors.length,
}
await runtime.close()
process.stdout.write(JSON.stringify(result) + '\n')
