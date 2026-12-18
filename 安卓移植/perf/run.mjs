#!/usr/bin/env node
// P4-10 host-layer large-book performance benchmark & stress harness.
//
// Usage:
//   node run.mjs --scale small|medium|large|all [--keep]
//                 [--gen-reps N] [--archive-reps N] [--restore-reps N] [--read-reps N] [--write-reps N]
//
// Runs against the frozen host-entry snapshot (perf/snapshot/host-entry) through the real P1-2 JSON bridge
// protocol (ipc:invoke -> handleMessage -> envelope) with only local loopback mock LLM/embedding servers.
// No emulator, no device, no network. Artifacts are written to perf/artifacts/p4-10-<scale>.json.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  perfRoot, androidRoot, pagekinRoot, tempRoot,
  verifySnapshots, loadHostBundle, loadArchiveBundle,
  startRuntime, dbSizeReport, sha256File, runModuleLoadProbe, removeDirSafe, readJson,
} from './lib/harness.mjs'
import { startMockServers, splitChunks } from './lib/mock-servers.mjs'
import {
  generateChineseText, makeBlueprint, makeCharacter, countDraftUnits,
  FTS_HIT_QUERIES, FTS_MISS_QUERIES, SEMANTIC_CANDIDATES,
} from './lib/text.mjs'
import { summarize, round, startMemoryMonitor, sleep } from './lib/stats.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const artifactsDir = path.join(perfRoot, 'artifacts')
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex')
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')

const SCALES = {
  small: {
    chapters: 50, charsPerChapter: 2000, characters: 10, blueprints: 20,
    kbDocs: 50, kbDocChars: 2000, embedDim: 64, seed: 20261218,
    prepareChapter: 20, cancelChapter: 10, genFirstChapter: 11,
  },
  medium: {
    chapters: 200, charsPerChapter: 3000, characters: 30, blueprints: 100,
    kbDocs: 200, kbDocChars: 2000, embedDim: 128, seed: 20261219,
    prepareChapter: 100, cancelChapter: 10, genFirstChapter: 11,
  },
  large: {
    chapters: 450, charsPerChapter: 3500, characters: 50, blueprints: 250,
    kbDocs: 500, kbDocChars: 2000, embedDim: 128, seed: 20261220,
    prepareChapter: 150, cancelChapter: 10, genFirstChapter: 11,
  },
}

function parseArgs(argv) {
  const args = { scale: 'small', keep: false }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--scale') args.scale = argv[++i]
    else if (token === '--keep') args.keep = true
    else if (token === '--gen-reps') args.genReps = Number(argv[++i])
    else if (token === '--archive-reps') args.archiveReps = Number(argv[++i])
    else if (token === '--restore-reps') args.restoreReps = Number(argv[++i])
    else if (token === '--read-reps') args.readReps = Number(argv[++i])
    else if (token === '--write-reps') args.writeReps = Number(argv[++i])
    else if (token === '--label') args.label = argv[++i]
    else if (token === '--help' || token === '-h') args.help = true
    else throw new Error(`unknown argument: ${token}`)
  }
  return args
}

function log(scale, message) {
  console.log(`[${new Date().toISOString().slice(11, 19)}][${scale}] ${message}`)
}

function runChildAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: options.cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { child.kill() } catch { /* ignore */ } }, options.timeoutMs ?? 180000)
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (error) => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: `${stderr}\n${error.message}` }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code ?? -1, stdout, stderr, timedOut }) })
  })
}

function dirBytes(dir) {
  let total = 0
  try {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      try {
        const info = fs.lstatSync(full)
        if (info.isDirectory()) total += dirBytes(full)
        else if (info.isFile()) total += info.size
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return total
}

async function bench(reps, fn) {
  const samples = []
  const metas = []
  for (let i = 0; i < reps; i += 1) {
    const t0 = performance.now()
    const value = await fn(i)
    const ms = performance.now() - t0
    samples.push(ms)
    if (value !== undefined) metas.push(value)
  }
  const summary = summarize(samples)
  return { ...summary, samples: samples.map((v) => round(v)), metas }
}

function machineInfo() {
  const cpus = os.cpus()
  return {
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCount: cpus.length,
    totalMemBytes: os.totalmem(),
    totalMemGB: round(os.totalmem() / 1024 ** 3, 2),
    freeMemGB: round(os.freemem() / 1024 ** 3, 2),
    node: process.version,
    v8: process.versions.v8,
    sqlite: process.versions.sqlite ?? null,
    hostname: os.hostname(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

function mainHelp() {
  console.log(`P4-10 host performance benchmark
  node run.mjs --scale small|medium|large|all [--keep]
               [--read-reps N] [--write-reps N] [--gen-reps N] [--archive-reps N] [--restore-reps N]`)
}

async function runScale(scaleName, cliArgs) {
  if (!SCALES[scaleName]) throw new Error(`unknown scale: ${scaleName}`)
  const cfg = SCALES[scaleName]
  const readReps = cliArgs.readReps ?? 15
  const writeReps = cliArgs.writeReps ?? 10
  const genReps = cliArgs.genReps ?? 10
  const archiveReps = cliArgs.archiveReps ?? 10
  const restoreReps = cliArgs.restoreReps ?? 10
  const prepareReps = cliArgs.prepareReps ?? 10
  const coldRestarts = 10

  const startedAt = new Date()
  const stamp = startedAt.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')
  const snapshots = verifySnapshots()
  const runDir = path.join(tempRoot, `${scaleName}-${stamp}`)
  const dataDir = path.join(runDir, 'data')
  const projectsDir = path.join(runDir, 'projects')
  const createParentDir = path.join(runDir, 'created-projects')
  const archivesDir = path.join(runDir, 'archives')
  const restoreDir = path.join(runDir, 'restores')
  const archiveHostDir = path.join(runDir, 'archive-host')
  for (const dir of [dataDir, projectsDir, createParentDir, archivesDir, restoreDir, archiveHostDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  log(scaleName, `runDir=${runDir}`)
  log(scaleName, `snapshots host-entry=${snapshots.hostEntry.verifiedSha256.slice(0, 12)} (${snapshots.hostEntry.verifiedBytes} B) archive=${snapshots.hostArchive.verifiedSha256.slice(0, 12)} (${snapshots.hostArchive.verifiedBytes} B)`)

  const artifact = {
    meta: {
      task: 'P4-10 host-layer large-book performance benchmark',
      scale: scaleName,
      label: cliArgs.label ?? null,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      durationMs: null,
      runDir,
      config: {
        ...cfg,
        seedBase: cfg.seed,
        readReps, writeReps, genReps, prepareReps, archiveReps, restoreReps, coldRestarts,
        generation: { chapters: genReps, targetUnits: 2000, draftChars: 2000, streamChunks: 40, streamDelayMs: 4, cancelDelayMs: 80 },
        transport: 'JSON envelope via runtime.handleMessage (same P1-2 protocol as WebView bridge); createRendererClient-compatible inbound JSON.stringify/parse',
      },
      machine: machineInfo(),
      snapshots,
      nodeTargetNote: 'Target device runtime is Node 24.5.0 / SQLite 3.50.3; this benchmark runs on local Node v26.13.0 / SQLite 3.54.0 (no device/emulator used).',
    },
    phases: {},
    ops: {},
    fixture: {},
    boot: {},
    kb: {},
    generation: {},
    archive: {},
    lifecycle: {},
    memory: {},
    diagnostics: {},
    issues: [],
  }

  // ---------------------------------------------------------------------------------------------
  // 0. Fresh-process module load probe + empty RSS
  // ---------------------------------------------------------------------------------------------
  const probeRuns = []
  for (let i = 0; i < 3; i += 1) probeRuns.push(runModuleLoadProbe())
  const preImportUsage = process.memoryUsage()
  const tImport0 = performance.now()
  const hostBundle = await loadHostBundle()
  const inProcessImportMs = performance.now() - tImport0
  const postImportUsage = process.memoryUsage()
  artifact.boot = {
    moduleProbe: {
      runs: probeRuns,
      importMs: summarize(probeRuns.map((r) => r.importMs)),
      rssAfterMB: summarize(probeRuns.map((r) => r.rssAfterMB)),
      heapUsedAfterMB: summarize(probeRuns.map((r) => r.heapUsedAfterMB)),
      exportCount: probeRuns[0]?.exportCount,
      exports: probeRuns[0]?.exports,
    },
    inProcessImportMs: round(inProcessImportMs),
    rssBeforeImportMB: round(preImportUsage.rss / 1048576, 2),
    rssAfterImportMB: round(postImportUsage.rss / 1048576, 2),
    heapUsedAfterImportMB: round(postImportUsage.heapUsed / 1048576, 2),
    node: process.version,
    sqlite: process.versions.sqlite ?? null,
  }
  log(scaleName, `module probe importMs p50=${artifact.boot.moduleProbe.importMs.p50} rssAfter=${artifact.boot.moduleProbe.rssAfterMB.p50}MB`)

  const monitor = startMemoryMonitor(50)
  const mock = await startMockServers({ embedDim: cfg.embedDim })
  let rt = await startRuntime({ dataDir, projectsDir })
  let runtime = rt.runtime
  let invoke = rt.invoke
  let events = rt.events
  let client = rt.client
  const tStart0 = performance.now()
  const info = await runtime.start()
  const startMs = performance.now() - tStart0
  const afterStartUsage = monitor.sample()
  artifact.boot.runtimeStart = {
    startMsInProcess: round(startMs),
    hostTimings: { ...info.timings, startMs: round(startMs) },
    channels: { total: info.channels.total, upstream: info.channels.upstream, test: info.channels.test },
    hasProjectListChannel: runtime.router.hasChannel('project:list'),
    projectChannels: info.channels.upstreamChannels.filter((c) => c.startsWith('project:')),
    kbChannels: info.channels.upstreamChannels.filter((c) => c.startsWith('kb:')),
    generationChannels: info.channels.upstreamChannels.filter((c) => c.startsWith('generation:')),
    rssAfterStartMB: afterStartUsage.rssMB,
    heapUsedAfterStartMB: afterStartUsage.heapUsedMB,
    schemaVersion: info.schemaVersion,
    protocol: info.protocol,
    version: info.version,
  }
  log(scaleName, `runtime started: ${info.channels.total} channels (${info.channels.upstream} upstream + ${info.channels.test} host), start=${startMs.toFixed(1)}ms, rss=${afterStartUsage.rssMB}MB`)

  const finishArtifact = async (status = 'ok') => {
    artifact.meta.finishedAt = new Date().toISOString()
    artifact.meta.durationMs = Math.round(performance.now() - runStartedPerf)
    artifact.meta.status = status
    const memStop = monitor.stop()
    artifact.memory.overall = memStop
    artifact.diagnostics.system = {
      node: process.version,
      sqlite: process.versions.sqlite ?? null,
      rssAfterAllMB: memStop.end.rssMB,
      heapUsedAfterAllMB: memStop.end.heapUsedMB,
    }
    try {
      if (rt) {
        const diag = runtime.getDiagnostics()
        artifact.diagnostics.final = {
          hostErrors: diag.hostErrors,
          transportErrors: diag.transportErrors,
          slowCallLogInstalled: diag.slowCallLogInstalled,
          windowCount: diag.windowCount,
          notifications: diag.notifications.length,
          dialogCalls: diag.dialogCalls.length,
          projectOpen: diag.project.open,
        }
      }
    } catch (error) {
      artifact.diagnostics.finalError = String(error?.message ?? error)
    }
    try {
      if (runtime && !runtime.closed) await runtime.close()
    } catch { /* ignore */ }
    try { await mock.close() } catch { /* ignore */ }
    artifact.memory.overall = monitor.stop()
    try {
      if (fs.existsSync(pp)) artifact.fixture.dbSizesAfterClose = dbSizeReport(pp)
    } catch { /* ignore */ }
    if (!cliArgs.keep) removeDirSafe(runDir)
    const outFile = path.join(artifactsDir, `p4-10-${scaleName}.json`)
    const stamped = path.join(artifactsDir, `p4-10-${scaleName}-${stamp}.json`)
    fs.writeFileSync(outFile, JSON.stringify(artifact, null, 2), 'utf8')
    fs.writeFileSync(stamped, JSON.stringify(artifact, null, 2), 'utf8')
    return artifact
  }

  const runStartedPerf = performance.now()
  let pp = null
  let projectId = null
  let ctx = null
  let draftIds = []
  let chapterTexts = []
  let genModel = null
  let embModel = null
  const phase = (name) => { artifact.phases[name] = monitor.sample(); return artifact.phases[name] }

  try {
    // -------------------------------------------------------------------------------------------
    // 1. Model config + fixture project build (all writes through real bridge channels)
    // -------------------------------------------------------------------------------------------
    genModel = {
      id: `perf-gen-${scaleName}`, name: '本地 Mock 写作模型', provider: 'custom', protocol: 'openai',
      modelName: 'mock-writer', apiKey: 'sk-local-test-key-1234567890', baseUrl: `${mock.origin}/v1`,
      temperature: 0.7, maxTokens: 4096,
      capabilities: { contextWindowTokens: 32768, maxOutputTokens: 4096, reasoning: false, structuredOutput: false, usage: false },
      purposes: ['generation'],
    }
    embModel = {
      id: `perf-embed-${scaleName}`, name: 'Mock Embedding 模型', provider: 'custom', protocol: 'openai',
      modelName: 'mock-embed', apiKey: 'sk-mock-embed-key', baseUrl: `${mock.origin}/v1`,
      embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 50 },
      capabilities: { contextWindowTokens: 8192, maxOutputTokens: 0, reasoning: false, structuredOutput: false, usage: true },
      purposes: ['embedding'],
    }
    await invoke('llm:save-model', genModel)
    await invoke('llm:save-model', embModel)
    await invoke('llm:set-default-model', genModel.id)
    await invoke('llm:set-default-embedding-model', embModel.id)

    log(scaleName, 'building fixture project via real channels...')
    const fixtureBuild = { insertionMethod: 'real upstream channels via bridge ipc:invoke (dialog:select-folder grant -> project:create -> project:open -> db:* -> kb:*)', phases: {} }
    const tBuild0 = performance.now()

    async function createProjectViaGrant(parentDir, name) {
      runtime.queueDialogResult('pickDirectory', parentDir)
      const tGrant = performance.now()
      const grant = await invoke('dialog:select-folder', 'project-create')
      const grantMs = performance.now() - tGrant
      const tCreate = performance.now()
      const created = await invoke('project:create', {
        name, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
      }, `req-create-${name}`)
      const createMs = performance.now() - tCreate
      return { created, grantMs, createMs }
    }
    const tOpenBefore = performance.now()
    const { created, grantMs, createMs } = await createProjectViaGrant(projectsDir, `P4-10大书-${scaleName}`)
    if (!created?.success) throw new Error(`project:create failed: ${JSON.stringify(created)}`)
    const tOpen = performance.now()
    const opened = await invoke('project:open', created.projectPath, 'req-open-fixture')
    const openMs = performance.now() - tOpen
    if (!opened?.success) throw new Error(`project:open failed: ${JSON.stringify(opened)}`)
    pp = opened.project.path
    projectId = opened.project.id
    ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
    fixtureBuild.phases.createProject = { grantMs: round(grantMs), createInvokeMs: round(createMs), createTimings: created.timings, projectId, projectPath: pp }
    fixtureBuild.phases.openProject = { openInvokeMs: round(openMs) }

    // project core
    const tCore = performance.now()
    const coreResult = await invoke('db:project-core-update', {
      writingStyle: '冷峻紧凑，白描为主，克制留白',
      coreOutline: '少年沈青在雪夜拾得一枚旧铜镜，由此卷入二十年前的旧案，与同伴一路追查真相。',
      synopsis: '一枚铜镜，一桩旧案，一个雪夜归人。',
      worldSetting: '架空古代江湖，以青石镇、渡口与古城为主要舞台。',
      protagonistProfile: '沈青，药铺学徒，沉静果决。',
      totalChapters: cfg.chapters,
      wordsPerChapter: cfg.charsPerChapter,
      narrativeThreadDormantChapterThreshold: 5,
    }, pp, ctx)
    if (coreResult?.success === false) throw new Error(`project-core-update failed: ${JSON.stringify(coreResult)}`)
    fixtureBuild.phases.projectCoreUpdateMs = round(performance.now() - tCore)

    // blueprints (N rows)
    const blueprints = Array.from({ length: cfg.blueprints }, (_, index) => makeBlueprint(index + 1, cfg.seed + 101 + index))
    const tBp = performance.now()
    const bpResult = await invoke('db:blueprint-upsert-many', blueprints, pp, ctx)
    if (bpResult?.success === false) throw new Error(`blueprint-upsert-many failed: ${JSON.stringify(bpResult)}`)
    fixtureBuild.phases.blueprints = { count: blueprints.length, ms: round(performance.now() - tBp) }

    // characters
    const rosterEntries = Array.from({ length: cfg.characters }, (_, index) => makeCharacter(index))
    const tRoster = performance.now()
    const rosterResult = await invoke('db:character-roster-commit', {
      intent: 'manual_edit', schemaVersion: 1, operationId: `perf-roster-${scaleName}`, expectedRevision: 0, expectedIdentityRevision: 0,
      entries: rosterEntries,
    }, pp, ctx)
    if (!rosterResult?.success) throw new Error(`character-roster-commit failed: ${JSON.stringify(rosterResult)}`)
    fixtureBuild.phases.characterRoster = { count: cfg.characters, ms: round(performance.now() - tRoster), revision: rosterResult.receipt?.revision }

    // chapters: drafts with content + wordCount (countDraftUnits on JS side, same algorithm as renderer)
    const chapterCreateSamples = []
    const chapterWordCountSamples = []
    let totalChars = 0
    let totalUnits = 0
    const tChapters = performance.now()
    for (let ch = 1; ch <= cfg.chapters; ch += 1) {
      const seed = cfg.seed * 31 + ch * 7919
      const text = generateChineseText(seed, cfg.charsPerChapter)
      const tWc = performance.now()
      const wc = countDraftUnits(text)
      chapterWordCountSamples.push(performance.now() - tWc)
      const t0 = performance.now()
      const createdDraft = await invoke('db:draft-create', { chapterNumber: ch, version: 1, source: 'write', content: text, wordCount: wc }, pp, ctx)
      chapterCreateSamples.push(performance.now() - t0)
      if (!createdDraft?.success) throw new Error(`db:draft-create ch=${ch} failed: ${JSON.stringify(createdDraft)}`)
      draftIds.push(createdDraft.id)
      chapterTexts.push(text)
      totalChars += text.length
      totalUnits += wc
      if (ch % 100 === 0) log(scaleName, `  chapters ${ch}/${cfg.chapters} created`)
    }
    fixtureBuild.phases.chapters = {
      count: cfg.chapters, charsPerChapter: cfg.charsPerChapter, totalChars, totalDraftUnits: totalUnits,
      totalMs: round(performance.now() - tChapters),
      perChapterMs: summarize(chapterCreateSamples),
      wordCountComputeMs: summarize(chapterWordCountSamples),
      firstDraftId: draftIds[0], midDraftId: draftIds[Math.floor(draftIds.length / 2)], lastDraftId: draftIds[draftIds.length - 1],
    }

    // knowledge base docs via kb:import-text (finalized chapters) + kb:import-planning-text (author material)
    const kbImportSamples = []
    let finalizedIndex = 0
    const kbDocPlan = []
    for (let i = 0; i < cfg.kbDocs; i += 1) {
      const text = generateChineseText(cfg.seed * 53 + i * 104729, cfg.kbDocChars)
      if (i % 5 === 0) {
        const fileName = `人物小传-${String(i).padStart(3, '0')}.md`
        kbDocPlan.push({ kind: 'planning', fileName, chars: text.length })
        const t0 = performance.now()
        const res = await invoke('kb:import-planning-text', text, fileName, pp, [], `perf-plan-${scaleName}-${i}`, ctx)
        kbImportSamples.push(performance.now() - t0)
        if (!res?.success) throw new Error(`kb:import-planning-text i=${i} failed: ${JSON.stringify(res)}`)
      } else {
        finalizedIndex += 1
        const title = `${['雪夜', '青石', '铜镜', '渡口', '雨声', '长街', '灯火', '旧案', '药铺', '山门'][finalizedIndex % 10]}${['铜镜', '旧案', '灯火', '账本', '回廊', '少年', '渡船', '长剑'][finalizedIndex % 8]}`
        const fileName = `第${finalizedIndex}章 ${title} 正文.md`
        kbDocPlan.push({ kind: 'finalized', fileName, chars: text.length })
        const t0 = performance.now()
        const res = await invoke('kb:import-text', text, fileName, pp, ctx)
        kbImportSamples.push(performance.now() - t0)
        if (!res?.success) throw new Error(`kb:import-text i=${i} failed: ${JSON.stringify(res)}`)
      }
      if ((i + 1) % 100 === 0) log(scaleName, `  kb docs ${i + 1}/${cfg.kbDocs} imported`)
    }
    const kbStatsAfterImport = await invoke('kb:stats', pp, ctx)
    const kbImportRequests = mock.stats.embeddingRequests
    const kbImportInputs = mock.stats.embedInputs
    fixtureBuild.phases.kbImport = {
      docs: cfg.kbDocs, docChars: cfg.kbDocChars, perDocMs: summarize(kbImportSamples),
      totalMs: round(kbImportSamples.reduce((a, b) => a + b, 0)),
      stats: kbStatsAfterImport, embeddingRequests: kbImportRequests, embeddedInputs: kbImportInputs,
      planningDocs: kbDocPlan.filter((d) => d.kind === 'planning').length,
      finalizedDocs: kbDocPlan.filter((d) => d.kind === 'finalized').length,
    }
    fixtureBuild.totalMs = round(performance.now() - tBuild0)
    artifact.fixture = {
      ...fixtureBuild,
      dbSizesAfterBuild: dbSizeReport(pp),
      payloadBytes: {
        draftListAll: await (async () => jsonBytes(await invoke('db:draft-list-all', pp, ctx)))(),
        blueprintGetAll: jsonBytes(await invoke('db:blueprint-get-all', pp, ctx)),
      },
    }
    mock.resetStats()
    phase('afterFixtureBuild')
    log(scaleName, `fixture built in ${(fixtureBuild.totalMs / 1000).toFixed(1)}s: chapters=${cfg.chapters} (${totalChars} chars / ${totalUnits} units), KB=${kbStatsAfterImport.documentCount} docs / ${kbStatsAfterImport.totalChunks} chunks / dim ${kbStatsAfterImport.vectorDimension}, db=${round(artifact.fixture.dbSizesAfterBuild.totalBytes / 1048576, 2)}MB`)

    // -------------------------------------------------------------------------------------------
    // 2. Chapter / project read + save ops
    // -------------------------------------------------------------------------------------------
    const ops = artifact.ops
    const payloads = {}
    const recordOp = (name, result, extra = {}) => {
      ops[name] = { ...result, ...extra }
      return ops[name]
    }

    // draft-list-all (chapter list metadata)
    {
      const first = await invoke('db:draft-list-all', pp, ctx)
      payloads.draftListAllBytes = jsonBytes(first)
      const t0 = performance.now(); JSON.parse(JSON.stringify(first)); payloads.draftListAllJsonRoundTripMs = round(performance.now() - t0)
      const res = await bench(readReps, async () => (await invoke('db:draft-list-all', pp, ctx)).length)
      recordOp('db:draft-list-all', res, { count: first.length, payloadBytes: payloads.draftListAllBytes, jsonRoundTripMs: payloads.draftListAllJsonRoundTripMs })
    }
    {
      const first = await invoke('db:blueprint-get-all', pp, ctx)
      payloads.blueprintGetAllBytes = jsonBytes(first)
      const t0 = performance.now(); JSON.parse(JSON.stringify(first)); payloads.blueprintGetAllJsonRoundTripMs = round(performance.now() - t0)
      const res = await bench(readReps, async () => (await invoke('db:blueprint-get-all', pp, ctx)).length)
      recordOp('db:blueprint-get-all', res, { count: first.length, payloadBytes: payloads.blueprintGetAllBytes, jsonRoundTripMs: payloads.blueprintGetAllJsonRoundTripMs })
    }
    {
      const first = await invoke('db:draft-authority-sequence', pp, ctx)
      const res = await bench(writeReps, async () => (await invoke('db:draft-authority-sequence', pp, ctx)).status)
      recordOp('db:draft-authority-sequence', res, { sampleStatus: first?.status })
    }
    // draft-get-full first/mid/last
    for (const [label, id] of [['first', draftIds[0]], ['middle', draftIds[Math.floor(draftIds.length / 2)]], ['last', draftIds[draftIds.length - 1]]]) {
      const first = await invoke('db:draft-get-full', id, pp, ctx)
      const bytes = jsonBytes(first)
      const t0 = performance.now(); JSON.parse(JSON.stringify(first)); const jsonMs = round(performance.now() - t0)
      const res = await bench(readReps, async () => (await invoke('db:draft-get-full', id, pp, ctx)).content.length)
      recordOp(`db:draft-get-full[${label}]`, res, { draftId: id, contentChars: first.content.length, payloadBytes: bytes, jsonRoundTripMs: jsonMs })
      if (label === 'first') recordOp('db:draft-full-json-roundtrip', { n: 1, p50: jsonMs, p95: jsonMs, payloadBytes: bytes }, { note: 'JSON.stringify+parse of the draft-get-full response payload only (outbound wire copy estimate)' })
    }
    {
      const res = await bench(writeReps, async () => (await invoke('chapter:trash-list', pp, ctx)).entries.length)
      recordOp('chapter:trash-list', res, { note: 'trash not seeded; empty list (query + channel path exercised)' })
    }
    {
      const res = await bench(writeReps, async () => (await invoke('writing-stats:read')).today)
      recordOp('writing-stats:read', res)
    }
    {
      const first = await invoke('project:overview-current', ctx)
      const res = await bench(writeReps, async () => (await invoke('project:overview-current', ctx)).totalWords)
      recordOp('project:overview-current', res, { totalWords: first.totalWords, stages: first.stages })
    }
    {
      const recent = await invoke('project:recent-list')
      const entry = recent.find((item) => item.path === pp)
      payloads.recentListBytes = jsonBytes(recent)
      const res = await bench(readReps, async () => (await invoke('project:recent-list')).length)
      recordOp('project:recent-list', res, { count: recent.length, payloadBytes: payloads.recentListBytes, note: 'bundle has no project:list channel; project:recent-list is the project list channel' })
      const res2 = await bench(readReps, async () => (await invoke('project:get-runtime-context')).activeProjectPath === pp)
      recordOp('project:get-runtime-context', res2)
      // peek-overview copies the project DB to a scratch snapshot; each recent-list call revokes older preview
      // capabilities (revokeRecentPreviewCapabilities), so fetch a fresh capability before every peek and time only peek.
      const peekSamples = []
      let peekFirst = null
      const peekCount = Math.max(10, writeReps)
      for (let i = 0; i < peekCount; i += 1) {
        const fresh = await invoke('project:recent-list')
        const freshEntry = fresh.find((item) => item.path === pp)
        const t0 = performance.now()
        const peek = await invoke('project:peek-overview', freshEntry.previewCapabilityId)
        peekSamples.push(performance.now() - t0)
        if (i === 0) { peekFirst = peek; payloads.peekOverviewBytes = jsonBytes(peek) }
        if (peek?.state !== 'ready') throw new Error(`project:peek-overview returned state=${peek?.state}`)
      }
      recordOp('project:peek-overview', { ...summarize(peekSamples), samples: peekSamples.map((v) => round(v)) }, {
        state: peekFirst.state, totalWords: peekFirst.totalWords, payloadBytes: payloads.peekOverviewBytes,
        note: 'fresh previewCapabilityId fetched via untimed project:recent-list before each timed peek; peek copies project.db(+wal/shm) to a scratch snapshot, verifies bytes and aggregates',
      })
    }
    // save single chapter via db:draft-update-content (wordCount computed renderer-side with countDraftUnits)
    {
      const saveSamples = []
      const wcSamples = []
      const targetIds = [draftIds[0], draftIds[Math.floor(draftIds.length / 2)], draftIds[draftIds.length - 1]]
      for (let i = 0; i < writeReps; i += 1) {
        const id = targetIds[i % targetIds.length]
        const chapterIdx = [0, Math.floor(draftIds.length / 2), draftIds.length - 1][i % 3]
        const baseText = chapterTexts[chapterIdx]
        const newText = baseText.replace(/补写[^。]*。$/, '').slice(0, Math.max(100, baseText.length - 12)) + `\n\n补写第十二段：沈青在雪夜里又听见了铜镜的回声，灯火摇晃，旧案的线索渐渐清晰（修订 ${i}）。`
        const tWc = performance.now()
        const wc = countDraftUnits(newText)
        wcSamples.push(performance.now() - tWc)
        const t0 = performance.now()
        const res = await invoke('db:draft-update-content', id, newText, wc, pp, ctx)
        saveSamples.push(performance.now() - t0)
        if (!res?.success) throw new Error(`db:draft-update-content failed: ${JSON.stringify(res)}`)
        chapterTexts[chapterIdx] = newText
      }
      // restore original chapter texts so later archive/restore sizes are deterministic-ish (optional; keep saves as real state)
      recordOp('db:draft-update-content', { ...summarize(saveSamples), samples: saveSamples.map((v) => round(v)) }, {
        wordCountComputeMs: summarize(wcSamples),
        inboundPayloadBytesApprox: jsonBytes({ content: chapterTexts[0] }),
        note: 'channel payload includes content + wordCount; host also runs recordWriting (draft-get-full before image + countDraftUnits before/after + writing-stats.json write)',
      })
    }
    // write amplification check: verify saved last/mid/first content persisted
    {
      const fullFirst = await invoke('db:draft-get-full', draftIds[0], pp, ctx)
      const ok = fullFirst.content === chapterTexts[0]
      if (!ok) artifact.issues.push('saved chapter[0] content mismatch after db:draft-update-content')
    }
    phase('afterChapterOps')
    log(scaleName, `chapter ops done: list-all p50=${ops['db:draft-list-all'].p50}ms (payload ${ops['db:draft-list-all'].payloadBytes}B), get-full[mid] p50=${ops['db:draft-get-full[middle]'].p50}ms, save p50=${ops['db:draft-update-content'].p50}ms, peek p50=${ops['project:peek-overview'].p50}ms`)

    // -------------------------------------------------------------------------------------------
    // 3. Knowledge base searches + prepare-draft-context
    // -------------------------------------------------------------------------------------------
    const kb = artifact.kb
    const kbSnapshotBefore = await invoke('kb:stats', pp, ctx)
    kb.stats = kbSnapshotBefore

    // 3a. Pure FTS path: temporarily unset default embedding model so kb:search falls back to searchKnowledgeFTS
    await invoke('llm:set-default-embedding-model', null)
    mock.resetStats()
    const ftsHitSamples = []
    const ftsHitMeta = []
    for (let i = 0; i < readReps; i += 1) {
      const query = FTS_HIT_QUERIES[i % FTS_HIT_QUERIES.length]
      const t0 = performance.now()
      const hits = await invoke('kb:search', query, 5, pp, ctx)
      ftsHitSamples.push(performance.now() - t0)
      ftsHitMeta.push({ query, hits: hits.length, topScore: hits[0]?.score ?? null, matchedBy: hits[0]?.matchedBy ?? null, ranking: hits[0]?.ranking ?? null, payloadBytes: jsonBytes(hits) })
    }
    if (ftsHitMeta.some((m) => m.hits === 0)) artifact.issues.push(`FTS hit query returned 0 hits: ${JSON.stringify(ftsHitMeta.filter((m) => m.hits === 0))}`)
    kb.ftsHit = { ...summarize(ftsHitSamples), samples: ftsHitSamples.map((v) => round(v)), queries: ftsHitMeta }

    // Synthetic prose can contain accidental word-boundary bigrams (e.g. 烽火+箭雨 → 火箭), so verify
    // miss candidates against the actual corpus at runtime and keep only queries with zero FTS hits.
    const ftsMissCandidates = [
      ...FTS_MISS_QUERIES, '卫星导航', '基因编辑', '区块链', '人工智能', '航天飞机', '核聚变', '互联网', '服务器',
      '晶体结构', '量子计算', '深海探测', '芯片制造', '股票交易', '宏观经济', '沙漠绿洲',
    ]
    const ftsMissProbe = []
    const ftsMissQueries = []
    for (const query of ftsMissCandidates) {
      const hits = await invoke('kb:search', query, 5, pp, ctx)
      ftsMissProbe.push({ query, hits: hits.length })
      if (hits.length === 0 && !ftsMissQueries.includes(query)) ftsMissQueries.push(query)
      if (ftsMissQueries.length >= 5) break
    }
    if (ftsMissQueries.length === 0) throw new Error('no zero-hit FTS miss query candidate found')
    kb.ftsMissProbe = ftsMissProbe
    kb.ftsMissQueries = ftsMissQueries
    const ftsMissSamples = []
    const ftsMissMeta = []
    for (let i = 0; i < writeReps; i += 1) {
      const query = ftsMissQueries[i % ftsMissQueries.length]
      const t0 = performance.now()
      const hits = await invoke('kb:search', query, 5, pp, ctx)
      ftsMissSamples.push(performance.now() - t0)
      ftsMissMeta.push({ query, hits: hits.length, payloadBytes: jsonBytes(hits) })
    }
    if (ftsMissMeta.some((m) => m.hits !== 0)) artifact.issues.push(`FTS miss query returned hits: ${JSON.stringify(ftsMissMeta.filter((m) => m.hits !== 0))}`)
    kb.ftsMiss = { ...summarize(ftsMissSamples), samples: ftsMissSamples.map((v) => round(v)), queries: ftsMissMeta }

    // writing-context query under FTS-only
    {
      const samples = []
      const meta = []
      for (let i = 0; i < writeReps; i += 1) {
        const query = FTS_HIT_QUERIES[(i + 2) % FTS_HIT_QUERIES.length]
        const t0 = performance.now()
        const hits = await invoke('kb:search-writing-context', query, 5, pp, ctx)
        samples.push(performance.now() - t0)
        meta.push({ query, hits: hits.length, payloadBytes: jsonBytes(hits) })
      }
      kb.ftsWritingContext = { ...summarize(samples), samples: samples.map((v) => round(v)), queries: meta }
    }

    // pick a semantic-only query: FTS-only must return 0 hits (no bigram term in any chunk)
    const semanticCandidates = [...SEMANTIC_CANDIDATES]
    const chars = ['镜', '雪', '铜', '铺', '渡', '竹', '账', '剑', '青', '灯', '案', '雨', '钟', '药', '茶', '纸', '墨', '印', '锁', '船', '桥', '碑', '炉', '马', '旗', '书', '门', '窗', '井', '江', '山', '云']
    for (let i = 0; i < chars.length; i += 1) {
      for (let j = 0; j < chars.length; j += 1) {
        if (i !== j) semanticCandidates.push(chars[i] + chars[j])
      }
    }
    let semanticQuery = null
    const semanticProbe = []
    for (const query of semanticCandidates) {
      const hits = await invoke('kb:search', query, 5, pp, ctx)
      semanticProbe.push({ query, hits: hits.length })
      if (hits.length === 0) { semanticQuery = query; break }
      if (semanticProbe.length >= 120) break
    }
    if (!semanticQuery) {
      semanticQuery = '镜灯'
      artifact.issues.push('no zero-FTS-hit semantic query candidate found; using 镜灯')
    }
    kb.semanticQuery = semanticQuery
    kb.semanticQueryProbeCount = semanticProbe.length
    await invoke('llm:set-default-embedding-model', embModel.id)

    // 3b. hybrid search (embedding configured): query embedding hits local mock + vector + words
    mock.resetStats()
    {
      const samples = []
      const meta = []
      for (let i = 0; i < readReps; i += 1) {
        const query = FTS_HIT_QUERIES[i % FTS_HIT_QUERIES.length]
        mock.stats.embedRecords.length = 0
        const t0 = performance.now()
        const hits = await invoke('kb:search', query, 5, pp, ctx)
        samples.push(performance.now() - t0)
        const embedLatency = mock.stats.embedRecords.at(-1)?.latencyMs ?? null
        meta.push({ query, hits: hits.length, topScore: hits[0]?.score ?? null, matchedBy: hits[0]?.matchedBy ?? null, ranking: hits[0]?.ranking ?? null, embedLatencyMs: embedLatency === null ? null : round(embedLatency), payloadBytes: jsonBytes(hits) })
      }
      kb.hybridSearch = {
        ...summarize(samples), samples: samples.map((v) => round(v)), queries: meta,
        embedLatencyMs: summarize(meta.map((m) => m.embedLatencyMs ?? 0)),
        embeddingRequests: mock.stats.embeddingRequests,
      }
    }
    // 3c. semantic-only search (query with zero FTS terms hits docs only via mock vectors)
    {
      const samples = []
      const meta = []
      for (let i = 0; i < readReps; i += 1) {
        mock.stats.embedRecords.length = 0
        const t0 = performance.now()
        const hits = await invoke('kb:search', semanticQuery, 5, pp, ctx)
        samples.push(performance.now() - t0)
        const embedLatency = mock.stats.embedRecords.at(-1)?.latencyMs ?? null
        meta.push({ hits: hits.length, topScore: hits[0]?.score ?? null, matchedBy: hits[0]?.matchedBy ?? null, ranking: hits[0]?.ranking ?? null, embedLatencyMs: embedLatency === null ? null : round(embedLatency), payloadBytes: jsonBytes(hits) })
      }
      if (meta.some((m) => m.hits === 0)) artifact.issues.push(`semantic query ${semanticQuery} returned 0 hits with embedding configured`)
      kb.semanticSearch = {
        ...summarize(samples), samples: samples.map((v) => round(v)), query: semanticQuery, results: meta,
        embedLatencyMs: summarize(meta.map((m) => m.embedLatencyMs ?? 0)),
      }
    }
    // 3d. search-writing-context hybrid
    {
      const samples = []
      const meta = []
      for (let i = 0; i < writeReps; i += 1) {
        const query = FTS_HIT_QUERIES[(i + 1) % FTS_HIT_QUERIES.length]
        const t0 = performance.now()
        const hits = await invoke('kb:search-writing-context', query, 5, pp, ctx)
        samples.push(performance.now() - t0)
        meta.push({ query, hits: hits.length, topScore: hits[0]?.score ?? null, matchedBy: hits[0]?.matchedBy ?? null, payloadBytes: jsonBytes(hits) })
      }
      kb.hybridWritingContext = { ...summarize(samples), samples: samples.map((v) => round(v)), queries: meta }
    }
    // 3e. kb list documents / stats
    {
      const docs = await invoke('kb:list-documents', pp, ctx)
      kb.listDocuments = { ...(await bench(10, async () => (await invoke('kb:list-documents', pp, ctx)).length)), count: docs.length, payloadBytes: jsonBytes(docs) }
    }
    phase('afterKbSearch')
    log(scaleName, `kb search p50: ftsHit=${kb.ftsHit.p50}ms ftsMiss=${kb.ftsMiss.p50}ms hybrid=${kb.hybridSearch.p50}ms semantic(${semanticQuery})=${kb.semanticSearch.p50}ms (payloadFts=${kb.ftsHit.queries[0].payloadBytes}B)`)

    // 3f. prepare-draft-context with KB recall (dedicated loop at prepareChapter)
    const prepareChapter = cfg.prepareChapter
    const makeAuthorInputs = (ch, title) => [
      { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: ch, title, keyEvents: '雪夜拾得铜镜，旧案线索浮现', characters: ['沈青', '陆沉'], povCharacter: '沈青' }) },
      { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: cfg.chapters, wordsPerChapter: cfg.charsPerChapter }) },
      { id: 'draft:target-units', text: '2000' },
    ]
    const KB_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜铜镜' }, { kind: 'events', text: '铜镜旧案' }, { kind: 'names', text: '沈青' }] }
    let preparedSample = null
    {
      const samples = []
      const meta = []
      for (let i = 0; i < prepareReps; i += 1) {
        const req = {
          chapterNumber: prepareChapter, modelId: genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
          authorInputs: makeAuthorInputs(prepareChapter, `第${prepareChapter}章 雪夜铜镜`), query: KB_QUERY, selectedDraftIds: [],
        }
        mock.stats.embedRecords.length = 0
        const t0 = performance.now()
        const prepared = await invoke('generation:prepare-draft-context', req, ctx)
        samples.push(performance.now() - t0)
        const snap = prepared.knowledgeSnapshot
        const embedLatency = mock.stats.embedRecords.at(-1)?.latencyMs ?? null
        meta.push({
          passages: snap.passages.length, lanes: snap.lanes, ranking: snap.ranking,
          snapshotBytes: jsonBytes(snap), embedLatencyMs: embedLatency === null ? null : round(embedLatency),
          preparationId: i === 0 ? prepared.preparationId : undefined,
        })
        if (i === 0) preparedSample = prepared
      }
      kb.prepareDraftContext = {
        ...summarize(samples), samples: samples.map((v) => round(v)),
        chapterNumber: prepareChapter,
        passages: meta[0]?.passages, lanes: meta[0]?.lanes, ranking: meta[0]?.ranking,
        snapshotBytes: meta[0]?.snapshotBytes, embedLatencyMs: summarize(meta.map((m) => m.embedLatencyMs ?? 0)),
      }
      if ((meta[0]?.passages ?? 0) === 0) artifact.issues.push(`prepare-draft-context returned 0 KB passages at chapter ${prepareChapter}`)
    }
    phase('afterPrepare')
    log(scaleName, `prepare-draft-context p50=${kb.prepareDraftContext.p50}ms passages=${kb.prepareDraftContext.passages} lanes=${JSON.stringify(kb.prepareDraftContext.lanes)}`)

    // -------------------------------------------------------------------------------------------
    // 4. Generation pipeline: prepare -> begin -> execute (mock SSE) -> compose -> commit
    // -------------------------------------------------------------------------------------------
    const gen = artifact.generation
    gen.iterations = []
    gen.config = artifact.meta.config.generation
    const SYSTEM_PROMPT = '你是一位中文网络小说写作助手，只输出正文。'
    const authorUnitsBytes = new TextEncoder().encode('作者材料').length
    const makeUserPrompt = (ch, title) => [
      `【章节信息】第${ch}章 ${title}`,
      '【作品设定】仙侠；冷峻紧凑，白描为主；少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
      '【要求】写约2000字中文正文，分为多段，直接输出正文。',
    ].join('\n\n')
    const makeMaterialDecision = (prompt) => ({
      version: 1, verdict: 'admitted', promptHash: sha256(prompt),
      capacity: { maxInputUnits: 8 * 1024 * 1024, methodVersion: 'utf8-bytes-v1', admittedUnits: authorUnitsBytes },
      coverage: { required: 1, included: 1, complete: true },
      included: [{ sourceId: 'author:required', revision: 1, contentHash: sha256('作者材料'), category: 'author', required: true, units: authorUnitsBytes }],
      omitted: [],
    })
    const genSamples = { prepare: [], begin: [], execute: [], compose: [], commit: [], snapshotCount: [], firstSnapshotMs: [], completedSnapshotMs: [], textChars: [], draftUnits: [] }
    const genChapters = Array.from({ length: genReps }, (_, i) => cfg.genFirstChapter + i)
    for (let i = 0; i < genReps; i += 1) {
      const ch = genChapters[i]
      const title = `雪夜铜镜${i + 1}`
      const authorInputs = makeAuthorInputs(ch, title)
      const genReq = {
        chapterNumber: ch, modelId: genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
        authorInputs, query: KB_QUERY, selectedDraftIds: [],
      }
      const tPrep = performance.now()
      const prepared = await invoke('generation:prepare-draft-context', genReq, ctx)
      genSamples.prepare.push(performance.now() - tPrep)
      const selectedBlueprintChapterNumbers = Array.from({ length: 6 }, (_, k) => ch + k)
      const tBegin = performance.now()
      const view = await invoke('generation:begin', {
        operation: 'chapter-draft', uiActionNonce: `perf-${scaleName}-begin-${i}`, modelId: genModel.id, chapterNumber: ch,
        selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers,
        promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs,
        output: 'visible-text', preparationId: prepared.preparationId, materialDecision: makeMaterialDecision(makeUserPrompt(ch, title)),
      }, ctx)
      genSamples.begin.push(performance.now() - tBegin)
      if (view.status !== 'running') throw new Error(`generation:begin not running: ${JSON.stringify(view.status)}`)

      const draftText = generateChineseText(cfg.seed * 97 + i * 10007 + ch, 2000)
      const chunks = splitChunks(draftText, 40)
      mock.setStream({ chunks, delayMs: 4 })
      const userPrompt = makeUserPrompt(ch, title)
      const markEvents = events.length
      const chatBefore = mock.stats.chatRequests
      const tExec = performance.now()
      const receipt = await invoke('generation:execute', {
        handle: view.handle, invocationNonce: `perf-${scaleName}-exec-${i}`,
        task: {
          purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
          budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 2000, segmentable: false },
          messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userPrompt }],
        },
      }, ctx)
      const execMs = performance.now() - tExec
      genSamples.execute.push(execMs)
      if (receipt.outcome.status !== 'completed' || receipt.outcome.finishReason !== 'stop' || receipt.outcome.content !== draftText) {
        throw new Error(`generation:execute unexpected outcome: status=${receipt.outcome.status} finish=${receipt.outcome.finishReason} len=${receipt.outcome.content?.length}/${draftText.length}`)
      }
      const snaps = events.slice(markEvents).filter((e) => e.channel === 'generation:snapshot')
      const startedAtMs = Date.now() - Math.round(execMs)
      const firstSnap = snaps[0]
      const completedSnap = snaps.find((e) => e.payload?.status === 'completed')
      genSamples.snapshotCount.push(snaps.length)
      if (firstSnap) genSamples.firstSnapshotMs.push(firstSnap.at - startedAtMs)
      if (completedSnap) genSamples.completedSnapshotMs.push(completedSnap.at - startedAtMs)
      genSamples.textChars.push(draftText.length)
      const units = countDraftUnits(draftText)
      genSamples.draftUnits.push(units)
      const artifactId = receipt.run.artifacts[0].artifactId
      const tComp = performance.now()
      const composition = await invoke('generation:compose-visible', view.handle, [artifactId], sha256(draftText), 'draft-visible-v3', ctx)
      genSamples.compose.push(performance.now() - tComp)
      if (composition.text !== draftText) throw new Error('compose-visible text mismatch')
      const tCommit = performance.now()
      const committed = await invoke('generation:commit-draft', { handle: view.handle, chapterNumber: ch, source: 'write', expectedCompositionHash: sha256(draftText) }, ctx)
      genSamples.commit.push(performance.now() - tCommit)
      if (!committed?.success) throw new Error(`generation:commit-draft failed: ${JSON.stringify(committed)}`)
      const full = await invoke('db:draft-get-full', committed.id, pp, ctx)
      if (full.content !== draftText || full.wordCount !== units) {
        throw new Error(`committed draft mismatch: wordCount=${full.wordCount} expected=${units} contentMatch=${full.content === draftText}`)
      }
      gen.iterations.push({
        i, chapterNumber: ch, preparationPassages: prepared.knowledgeSnapshot.passages.length,
        snapshotCount: snaps.length, firstSnapshotMs: firstSnap ? firstSnap.at - startedAtMs : null,
        completedSnapshotMs: completedSnap ? completedSnap.at - startedAtMs : null,
        executeMs: round(execMs), mockChatRequests: mock.stats.chatRequests - chatBefore,
        mockChunksWritten: mock.lastChatRecord?.chunksWritten, draftChars: draftText.length, draftUnits: units,
        committedId: committed.id, version: committed.version,
      })
      if (i === 0 || i === genReps - 1) log(scaleName, `  gen #${i + 1}/${genReps} ch=${ch}: prepare=${round(genSamples.prepare.at(-1))}ms begin=${round(genSamples.begin.at(-1))}ms execute=${round(execMs)}ms (snapshots=${snaps.length}) compose=${round(genSamples.compose.at(-1))}ms commit=${round(genSamples.commit.at(-1))}ms units=${units}`)
    }
    gen.summary = {
      prepare: summarize(genSamples.prepare),
      begin: summarize(genSamples.begin),
      execute: summarize(genSamples.execute),
      compose: summarize(genSamples.compose),
      commit: summarize(genSamples.commit),
      totalPipeline: summarize(genSamples.prepare.map((v, i) => v + genSamples.begin[i] + genSamples.execute[i] + genSamples.compose[i] + genSamples.commit[i])),
      snapshotCount: summarize(genSamples.snapshotCount),
      firstSnapshotMs: summarize(genSamples.firstSnapshotMs),
      completedSnapshotMs: summarize(genSamples.completedSnapshotMs),
      draftChars: summarize(genSamples.textChars),
      draftUnits: summarize(genSamples.draftUnits),
    }
    gen.summarySamples = Object.fromEntries(Object.entries(genSamples).map(([k, v]) => [k, v.map((x) => round(x))]))
    phase('afterGeneration')
    log(scaleName, `generation summary: prep=${gen.summary.prepare.p50}/${gen.summary.prepare.p95} begin=${gen.summary.begin.p50}/${gen.summary.begin.p95} exec=${gen.summary.execute.p50}/${gen.summary.execute.p95} commit=${gen.summary.commit.p50}/${gen.summary.commit.p95} (p50/p95 ms)`)

    // cancel once
    {
      const ch = cfg.cancelChapter
      const title = '取消路径测试'
      const authorInputs = makeAuthorInputs(ch, title)
      const prepared = await invoke('generation:prepare-draft-context', {
        chapterNumber: ch, modelId: genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
        authorInputs, query: KB_QUERY, selectedDraftIds: [],
      }, ctx)
      const selectedBlueprintChapterNumbers = Array.from({ length: 6 }, (_, k) => ch + k)
      const view = await invoke('generation:begin', {
        operation: 'chapter-draft', uiActionNonce: `perf-${scaleName}-cancel-begin`, modelId: genModel.id, chapterNumber: ch,
        selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers,
        promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs,
        output: 'visible-text', preparationId: prepared.preparationId, materialDecision: makeMaterialDecision(makeUserPrompt(ch, title)),
      }, ctx)
      const cancelText = generateChineseText(cfg.seed * 131 + ch, 2000)
      const cancelChunks = splitChunks(cancelText, 30)
      mock.setStream({ chunks: cancelChunks, delayMs: 80 })
      const markEvents = events.length
      const execPromise = invoke('generation:execute', {
        handle: view.handle, invocationNonce: `perf-${scaleName}-cancel-exec`,
        task: {
          purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
          budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 2000, segmentable: false },
          messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: makeUserPrompt(ch, title) }],
        },
      }, ctx).then((receipt) => ({ ok: true, receipt }), (error) => ({ ok: false, error }))
      const execStarted = Date.now()
      const waitStart = Date.now()
      while (Date.now() - waitStart < 5000) {
        const snapshotCount = events.slice(markEvents).filter((e) => e.channel === 'generation:snapshot').length
        const req = mock.lastChatRecord
        if (snapshotCount >= 2 && req && req.chunksWritten >= 2) break
        await sleep(10)
      }
      const cancelT0 = performance.now()
      const cancelView = await invoke('generation:cancel', view.handle, ctx)
      const cancelCallMs = performance.now() - cancelT0
      const execResult = await execPromise
      const closeDeadline = Date.now() + 1500
      while (Date.now() < closeDeadline && !mock.lastChatRecord?.clientClosedEarly && !mock.lastChatRecord?.finished) await sleep(10)
      const cancelReturnedAt = Date.now()
      await sleep(150)
      const snaps = events.slice(markEvents).filter((e) => e.channel === 'generation:snapshot')
      const lateSnaps = snaps.filter((e) => e.at > cancelReturnedAt + 80)
      const draftListCh = await invoke('db:draft-list', ch, pp, ctx)
      gen.cancel = {
        chapterNumber: ch,
        cancelStatus: cancelView?.status,
        cancelCallMs: round(cancelCallMs),
        waitToCancelMs: cancelReturnedAt - execStarted,
        executeOutcome: execResult.ok ? { status: execResult.receipt.outcome.status, finishReason: execResult.receipt.outcome.finishReason, runStatus: execResult.receipt.run.status } : { error: String(execResult.error) },
        snapshots: snaps.length,
        lateSnapshotsAfter80ms: lateSnaps.length,
        mockChunksWritten: mock.lastChatRecord?.chunksWritten,
        mockTotalChunks: cancelChunks.length + 4,
        clientClosedEarly: mock.lastChatRecord?.clientClosedEarly,
        chapterDraftVersionsAfterCancel: draftListCh.map((d) => d.version),
      }
      mock.resetStats()
    }
    phase('afterCancel')
    log(scaleName, `cancel: call=${gen.cancel.cancelCallMs}ms status=${gen.cancel.cancelStatus} chunks=${gen.cancel.mockChunksWritten}/${gen.cancel.mockTotalChunks} closedEarly=${gen.cancel.clientClosedEarly}`)

    // -------------------------------------------------------------------------------------------
    // 5. Project lifecycle: create x10, warm close/reopen x10
    // -------------------------------------------------------------------------------------------
    const lifecycle = artifact.lifecycle
    {
      const grantSamples = []
      const createSamples = []
      for (let i = 0; i < 10; i += 1) {
        runtime.queueDialogResult('pickDirectory', createParentDir)
        const tg = performance.now()
        const grant = await invoke('dialog:select-folder', 'project-create')
        grantSamples.push(performance.now() - tg)
        const t0 = performance.now()
        const created = await invoke('project:create', {
          name: `perf-${scaleName}-create-${i}`, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
        }, `req-create-${scaleName}-${i}`)
        createSamples.push(performance.now() - t0)
        if (!created?.success) throw new Error(`project:create[${i}] failed: ${JSON.stringify(created)}`)
      }
      const stillOpen = await invoke('db:project-core-get', pp, ctx)
      lifecycle.projectCreate = {
        selectFolderMs: summarize(grantSamples),
        createInvokeMs: summarize(createSamples),
        samples: createSamples.map((v) => round(v)),
        activeProjectPreserved: stillOpen?.projectName?.length > 0,
        createdCount: 10,
      }
      log(scaleName, `project:create x10 p50=${lifecycle.projectCreate.createInvokeMs.p50}ms p95=${lifecycle.projectCreate.createInvokeMs.p95}ms (active fixture preserved=${lifecycle.projectCreate.activeProjectPreserved})`)
    }
    {
      const closeSamples = []
      const openSamples = []
      const firstSearchSamples = []
      const firstSearchMeta = []
      for (let i = 0; i < 10; i += 1) {
        const tc = performance.now()
        const closed = await invoke('db:close', pp, ctx)
        closeSamples.push(performance.now() - tc)
        if (!closed?.success) throw new Error(`db:close failed: ${JSON.stringify(closed)}`)
        const to = performance.now()
        const reopened = await invoke('project:open', pp, `req-warm-${scaleName}-${i}`)
        openSamples.push(performance.now() - to)
        if (!reopened?.success) throw new Error(`project:open warm failed: ${JSON.stringify(reopened)}`)
        ctx = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path }
        mock.stats.embedRecords.length = 0
        const ts = performance.now()
        const hits = await invoke('kb:search', FTS_HIT_QUERIES[i % FTS_HIT_QUERIES.length], 5, pp, ctx)
        const firstMs = performance.now() - ts
        firstSearchSamples.push(firstMs)
        firstSearchMeta.push({ hits: hits.length, embedLatencyMs: round(mock.stats.embedRecords.at(-1)?.latencyMs ?? 0) })
      }
      lifecycle.warmReopen = {
        closeInvokeMs: summarize(closeSamples),
        openInvokeMs: summarize(openSamples),
        openSamples: openSamples.map((v) => round(v)),
        firstKbSearchAfterReopenMs: summarize(firstSearchSamples),
        firstKbSearchMeta: firstSearchMeta,
        note: 'first kb:search after reopen includes opening knowledge.db and rebuilding the Float32 vector cache',
      }
      log(scaleName, `warm close/open x10: close=${lifecycle.warmReopen.closeInvokeMs.p50}ms open=${lifecycle.warmReopen.openInvokeMs.p50}/${lifecycle.warmReopen.openInvokeMs.p95}ms firstKbSearch=${lifecycle.warmReopen.firstKbSearchAfterReopenMs.p50}ms`)
    }
    phase('afterLifecycle')
    artifact.fixture.dbSizesBeforeArchive = dbSizeReport(pp)

    // -------------------------------------------------------------------------------------------
    // 6. Archive: export (with + without vector sidecar), inspect, verify, restore
    // -------------------------------------------------------------------------------------------
    const archive = await loadArchiveBundle()
    const archiveHostState = archive.configureArchiveHost({ dataDir: archiveHostDir, notify: () => {} })
    const arch = artifact.archive
    arch.hostState = { dataDir: archiveHostState.dataDir, version: archiveHostState.version, platform: archiveHostState.platform }
    const exportSamples = []
    const exportNoVectorSamples = []
    const exportPaths = []
    const exportNoVectorPaths = []
    const vectorSidecarPath = 'temp/portable-knowledge-vectors.json'
    for (let i = 0; i < archiveReps; i += 1) {
      const outFile = path.join(archivesDir, `with-vectors-${i}.ainovel`)
      const t0 = performance.now()
      const result = await archive.exportProjectArchive({ projectPath: pp, outFile, now: '2026-12-18T10:00:00.000Z' })
      exportSamples.push(performance.now() - t0)
      exportPaths.push({ path: result.archivePath, bytes: result.archiveByteSize, elapsedMs: result.elapsedMs })
      const outNoVec = path.join(archivesDir, `no-vectors-${i}.ainovel`)
      const t1 = performance.now()
      const result2 = await archive.exportProjectArchive({
        projectPath: pp, outFile: outNoVec, now: '2026-12-18T10:00:00.000Z',
        assets: archive.createPortableProjectAssetProvider(),
      })
      exportNoVectorSamples.push(performance.now() - t1)
      exportNoVectorPaths.push({ path: result2.archivePath, bytes: result2.archiveByteSize, elapsedMs: result2.elapsedMs })
      if (i === 0) log(scaleName, `  archive export #1: withVectors=${result.archiveByteSize}B (${round(exportSamples.at(-1))}ms) noVectors=${result2.archiveByteSize}B (${round(exportNoVectorSamples.at(-1))}ms)`)
    }
    arch.exportWithVectors = { ...summarize(exportSamples), samples: exportSamples.map((v) => round(v)), bytes: exportPaths[0].bytes, archivePath: exportPaths[0].path }
    arch.exportWithoutVectors = {
      ...summarize(exportNoVectorSamples), samples: exportNoVectorSamples.map((v) => round(v)),
      bytes: exportNoVectorPaths[0].bytes, archivePath: exportNoVectorPaths[0].path,
      note: 'assets = createPortableProjectAssetProvider() (upstream provider, excludes Android temp/portable-knowledge-vectors.json sidecar)',
    }
    arch.sizeDeltaBytes = arch.exportWithVectors.bytes - arch.exportWithoutVectors.bytes
    arch.timeDeltaMs = round(arch.exportWithVectors.p50 - arch.exportWithoutVectors.p50)
    const mainArchive = arch.exportWithVectors.archivePath
    const noVecArchive = arch.exportWithoutVectors.archivePath

    // inspect / verify
    const inspectSamples = []
    const verifySamples = []
    let inspection = null
    let verified = null
    for (let i = 0; i < archiveReps; i += 1) {
      const t0 = performance.now()
      const res = await archive.inspectArchive(mainArchive)
      inspectSamples.push(performance.now() - t0)
      if (i === 0) inspection = res
      const t1 = performance.now()
      const res2 = await archive.verifyArchive(mainArchive)
      verifySamples.push(performance.now() - t1)
      if (i === 0) verified = res2
    }
    arch.inspect = {
      ...summarize(inspectSamples), samples: inspectSamples.map((v) => round(v)),
      archiveByteSize: inspection?.archiveByteSize, knowledge: inspection?.knowledge,
      entries: inspection?.entries?.map((e) => ({ path: e.path, byteSize: e.byteSize, disposition: e.disposition })) ?? null,
    }
    arch.verify = {
      ...summarize(verifySamples), samples: verifySamples.map((v) => round(v)),
      payloadVerified: verified?.payloadVerified, knowledge: verified?.knowledge,
    }
    const inspectNoVec = await archive.inspectArchive(noVecArchive)
    arch.inspectWithoutVectors = { archiveByteSize: inspectNoVec.archiveByteSize, knowledge: inspectNoVec.knowledge }

    // restore with vectors (xN)
    const restoreSamples = []
    const restoreKnowledge = []
    let restoredSamplePath = null
    for (let i = 0; i < restoreReps; i += 1) {
      const batchDir = path.join(restoreDir, `with-${i}`)
      fs.mkdirSync(batchDir, { recursive: true })
      const t0 = performance.now()
      const restored = await archive.restoreProjectArchive({ archivePath: mainArchive, targetParentDir: batchDir, now: '2026-12-18T10:00:00.000Z' })
      restoreSamples.push(performance.now() - t0)
      restoreKnowledge.push(restored.knowledge)
      if (i === 0) {
        restoredSamplePath = restored.projectPath
        log(scaleName, `  restore #1: ${round(restoreSamples.at(-1))}ms elapsed=${restored.elapsedMs}ms knowledge=${JSON.stringify(restored.knowledge)}`)
      }
    }
    arch.restoreWithVectors = {
      ...summarize(restoreSamples), samples: restoreSamples.map((v) => round(v)),
      knowledgeFirst: restoreKnowledge[0],
      vectorStates: [...new Set(restoreKnowledge.map((k) => k?.vectorState))],
      restoredSampleBytes: restoredSamplePath ? dirBytes(restoredSamplePath) : null,
      restoredSamplePath,
    }
    // restore without vectors (vectorless archive -> pending)
    const restoreNoVecSamples = []
    const restoreNoVecKnowledge = []
    for (let i = 0; i < 3; i += 1) {
      const batchDir = path.join(restoreDir, `no-${i}`)
      fs.mkdirSync(batchDir, { recursive: true })
      const t0 = performance.now()
      const restored = await archive.restoreProjectArchive({ archivePath: noVecArchive, targetParentDir: batchDir, now: '2026-12-18T10:00:00.000Z' })
      restoreNoVecSamples.push(performance.now() - t0)
      restoreNoVecKnowledge.push(restored?.knowledge ?? null)
    }
    arch.restoreWithoutVectors = {
      ...summarize(restoreNoVecSamples), samples: restoreNoVecSamples.map((v) => round(v)),
      knowledgeFirst: restoreNoVecKnowledge[0],
      vectorStates: [...new Set(restoreNoVecKnowledge.map((k) => k?.vectorState))],
    }
    // restored copy sizes
    try {
      if (restoredSamplePath) {
        const root = path.join(restoredSamplePath, '.ai-novel')
        const files = {}
        for (const name of fs.readdirSync(root)) {
          try { const st = fs.statSync(path.join(root, name)); if (st.isFile()) files[name] = st.size } catch { /* ignore */ }
        }
        arch.restoredSampleFiles = files
      }
    } catch { /* ignore */ }
    phase('afterArchive')
    log(scaleName, `archive: export(withVec)=${arch.exportWithVectors.p50}/${arch.exportWithVectors.p95}ms (${arch.exportWithVectors.bytes}B) noVec=${arch.exportWithoutVectors.p50}ms (${arch.exportWithoutVectors.bytes}B) inspect=${arch.inspect.p50}ms verify=${arch.verify.p50}ms restore=${arch.restoreWithVectors.p50}/${arch.restoreWithVectors.p95}ms state=${arch.restoreWithVectors.vectorStates.join(',')}`)

    // -------------------------------------------------------------------------------------------
    // 7. Cold runtime restart x5 on the same dataDir
    // -------------------------------------------------------------------------------------------
    const coldStartSamples = []
    const coldOpenSamples = []
    const coldFirstSearchSamples = []
    const coldSearchMeta = []
    const coldTimings = []
    for (let i = 0; i < coldRestarts; i += 1) {
      await runtime.close()
      rt = await startRuntime({ dataDir, projectsDir })
      runtime = rt.runtime
      invoke = rt.invoke
      events = rt.events
      client = rt.client
      const tS = performance.now()
      const startInfo = await runtime.start()
      coldStartSamples.push(performance.now() - tS)
      coldTimings.push({ startMs: startInfo.timings.startMs, globalMigrationMs: startInfo.timings.globalMigrationMs, controllerRegisterMs: startInfo.timings.controllerRegisterMs, channels: startInfo.channels.total })
      const tO = performance.now()
      const reopened = await invoke('project:open', pp, `req-cold-${scaleName}-${i}`)
      coldOpenSamples.push(performance.now() - tO)
      if (!reopened?.success) throw new Error(`project:open cold failed: ${JSON.stringify(reopened)}`)
      ctx = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path }
      mock.stats.embedRecords.length = 0
      const tQ = performance.now()
      const hits = await invoke('kb:search', FTS_HIT_QUERIES[i % FTS_HIT_QUERIES.length], 5, pp, ctx)
      coldFirstSearchSamples.push(performance.now() - tQ)
      coldSearchMeta.push({ hits: hits.length, embedLatencyMs: round(mock.stats.embedRecords.at(-1)?.latencyMs ?? 0) })
    }
    lifecycle.coldRestart = {
      startMs: summarize(coldStartSamples),
      openProjectMs: summarize(coldOpenSamples),
      firstKbSearchAfterColdOpenMs: summarize(coldFirstSearchSamples),
      firstKbSearchMeta: coldSearchMeta,
      startTimings: coldTimings,
      samples: { startMs: coldStartSamples.map((v) => round(v)), openMs: coldOpenSamples.map((v) => round(v)), firstKbSearchMs: coldFirstSearchSamples.map((v) => round(v)) },
      count: coldRestarts,
    }
    artifact.boot.runtimeStart.startSamplesMs = [round(startMs), ...coldStartSamples.map((v) => round(v))]
    artifact.boot.runtimeStart.startSummary = summarize(artifact.boot.runtimeStart.startSamplesMs)
    phase('afterColdRestarts')
    log(scaleName, `cold restart x${coldRestarts}: start=${lifecycle.coldRestart.startMs.p50}ms open=${lifecycle.coldRestart.openProjectMs.p50}/${lifecycle.coldRestart.openProjectMs.p95}ms firstKbSearch=${lifecycle.coldRestart.firstKbSearchAfterColdOpenMs.p50}ms`)

    // -------------------------------------------------------------------------------------------
    // 8. Memory growth check: repeated saves + searches
    // -------------------------------------------------------------------------------------------
    {
      const mem0 = monitor.sample()
      const saveTimes = []
      const searchTimes = []
      const memoryAt = []
      const memSamples = [{ step: 0, ...monitor.sample() }]
      const leakChapters = [0, Math.floor(draftIds.length / 2), draftIds.length - 1]
      for (let i = 0; i < 200; i += 1) {
        const idx = i % 3
        const id = draftIds[leakChapters[idx]]
        const baseText = chapterTexts[leakChapters[idx]]
        const newText = baseText + (i % 2 === 0 ? '\n\n补写：铜镜依旧微凉。' : '')
        const wc = countDraftUnits(newText)
        const t0 = performance.now()
        const res = await invoke('db:draft-update-content', id, newText, wc, pp, ctx)
        saveTimes.push(performance.now() - t0)
        if (!res?.success) throw new Error(`leak-loop save failed at ${i}`)
        if ((i + 1) % 50 === 0) memSamples.push({ step: i + 1, kind: 'save', ...monitor.sample() })
      }
      for (let i = 0; i < 100; i += 1) {
        const query = i % 3 === 0 ? FTS_HIT_QUERIES[i % FTS_HIT_QUERIES.length] : i % 3 === 1 ? FTS_HIT_QUERIES[(i + 2) % FTS_HIT_QUERIES.length] : FTS_HIT_QUERIES[(i + 4) % FTS_HIT_QUERIES.length]
        const t0 = performance.now()
        await invoke('kb:search', query, 5, pp, ctx)
        searchTimes.push(performance.now() - t0)
        if ((i + 1) % 25 === 0) memSamples.push({ step: i + 1, kind: 'search', ...monitor.sample() })
      }
      const mem1 = monitor.sample()
      const gc = typeof globalThis.gc === 'function'
      if (gc) globalThis.gc()
      const memAfterGc = gc ? monitor.sample() : null
      artifact.memory.growthCheck = {
        saves: 200, searches: 100,
        saveTimesMs: summarize(saveTimes), searchTimesMs: summarize(searchTimes),
        before: mem0, after: mem1, afterGc: memAfterGc,
        deltaRssMB: round(mem1.rssMB - mem0.rssMB, 2), deltaHeapUsedMB: round(mem1.heapUsedMB - mem0.heapUsedMB, 2),
        deltaExternalMB: round(mem1.externalMB - mem0.externalMB, 2),
        afterGcDeltaHeapUsedMB: memAfterGc ? round(memAfterGc.heapUsedMB - mem0.heapUsedMB, 2) : null,
        gcForced: gc,
        samples: memSamples,
      }
      artifact.fixture.dbSizesAfterStress = dbSizeReport(pp)
      log(scaleName, `memory growth check: RSS ${mem0.rssMB}→${mem1.rssMB}MB (Δ${round(mem1.rssMB - mem0.rssMB, 2)}MB), heapUsed ${mem0.heapUsedMB}→${mem1.heapUsedMB}MB, saves p50=${artifact.memory.growthCheck.saveTimesMs.p50}ms, searches p50=${artifact.memory.growthCheck.searchTimesMs.p50}ms`)
    }
    phase('afterStress')

    // -------------------------------------------------------------------------------------------
    // 9. Verify restored-with-vectors copy opens via host runtime & KB semantic search works
    // -------------------------------------------------------------------------------------------
    if (restoredSamplePath) {
      try {
        runtime.queueDialogResult('pickDirectory', restoredSamplePath)
        const grant = await invoke('dialog:select-folder', 'project-open')
        const t0 = performance.now()
        const openedRestored = await invoke('project:open', { grantId: grant.grantId }, 'req-open-restored')
        const openMs = performance.now() - t0
        if (openedRestored?.success) {
          const rctx = { projectId: openedRestored.project.id, leaseId: openedRestored.project.sessionLease, projectPath: openedRestored.project.path }
          const rpp = openedRestored.project.path
          const drafts = await invoke('db:draft-list-all', rpp, rctx)
          const kbStatsRestored = await invoke('kb:stats', rpp, rctx)
          const semHits = await invoke('kb:search', semanticQuery, 5, rpp, rctx)
          arch.restoredOpenCheck = {
            openMs: round(openMs), drafts: drafts.length, kbStats: kbStatsRestored,
            semanticQuery, semanticHits: semHits.length, topMatchedBy: semHits[0]?.matchedBy ?? null,
            restoredPath: rpp,
          }
        } else {
          arch.restoredOpenCheck = { error: `project:open restored failed: ${JSON.stringify(openedRestored)}` }
        }
      } catch (error) {
        arch.restoredOpenCheck = { error: String(error?.message ?? error) }
        artifact.issues.push(`restored open check failed: ${String(error?.message ?? error)}`)
      }
    }

    // final diagnostics
    try {
      const diag = runtime.getDiagnostics()
      artifact.diagnostics.runtime = {
        hostErrors: diag.hostErrors, transportErrors: diag.transportErrors,
        hostErrorCount: diag.hostErrors.length, transportErrorCount: diag.transportErrors.length,
      }
      if (diag.hostErrors.length > 0) artifact.issues.push(`hostErrors: ${JSON.stringify(diag.hostErrors)}`)
      if (diag.transportErrors.length > 0) artifact.issues.push(`transportErrors: ${JSON.stringify(diag.transportErrors)}`)
    } catch { /* ignore */ }

    // 10. Focused --expose-gc leak probe in a fresh child process on the same fixture dataDir
    try {
      await runtime.close()
      const probeScript = path.join(here, 'leak-probe.mjs')
      // async spawn so this process' mock HTTP server stays responsive for the child's embedding requests
      const probe = await runChildAsync(process.execPath, ['--expose-gc', probeScript, dataDir, projectsDir, pp, '40'], { cwd: here, timeoutMs: 180000 })
      const line = String(probe.stdout || '').trim().split(/\r?\n/).pop()
      if (probe.status === 0 && line) {
        artifact.memory.leakProbe = JSON.parse(line)
        log(scaleName, `leak probe (--expose-gc, 40 rounds = 120 saves + 80 searches): heapUsed ${artifact.memory.leakProbe.before.heapUsedMB}→${artifact.memory.leakProbe.after.heapUsedMB}MB (Δ${artifact.memory.leakProbe.heapUsedAfterGcDeltaMB}MB), checkpoint Δ${artifact.memory.leakProbe.firstCheckpointToLastHeapDeltaMB}MB, rss Δ${artifact.memory.leakProbe.rssDeltaMB}MB`)
      } else {
        artifact.memory.leakProbe = { error: (probe.stderr || probe.stdout || `exit ${probe.status}`).slice(0, 1200) }
        artifact.issues.push(`leak probe failed: ${artifact.memory.leakProbe.error}`)
      }
    } catch (error) {
      artifact.memory.leakProbe = { error: String(error?.message ?? error) }
      artifact.issues.push(`leak probe failed: ${String(error?.message ?? error)}`)
    }

    return await finishArtifact('ok')
  } catch (error) {
    artifact.issues.push(`FATAL: ${error?.stack ?? error}`)
    log(scaleName, `FAILED: ${error?.stack ?? error}`)
    try { return await finishArtifact('failed') } catch { throw error }
  }
}

async function runAllScales(cliArgs) {
  const scales = ['small', 'medium', 'large']
  const results = []
  for (const scale of scales) {
    const argv = [fileURLToPath(import.meta.url), '--scale', scale]
    if (cliArgs.keep) argv.push('--keep')
    for (const key of ['genReps', 'archiveReps', 'restoreReps', 'readReps', 'writeReps']) {
      if (cliArgs[key] !== undefined) argv.push(`--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(cliArgs[key]))
    }
    log('all', `>>> running scale=${scale}`)
    const child = spawnSync(process.execPath, argv, { stdio: 'inherit', cwd: here })
    if (child.status !== 0) throw new Error(`scale ${scale} exited with ${child.status}`)
    const file = path.join(artifactsDir, `p4-10-${scale}.json`)
    results.push({ scale, file: readJson(file) })
  }
  const summary = { generatedAt: new Date().toISOString(), scales: {} }
  for (const { scale, file } of results) summary.scales[scale] = file
  fs.writeFileSync(path.join(artifactsDir, 'p4-10-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  console.log('all scales done → artifacts/p4-10-summary.json')
}

const cli = parseArgs(process.argv.slice(2))
fs.mkdirSync(artifactsDir, { recursive: true })
if (cli.scale === 'all') {
  await runAllScales(cli)
} else {
  if (cli.help) { mainHelp(); process.exit(0) }
  await runScale(cli.scale, cli)
}
