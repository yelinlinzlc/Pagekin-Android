// Scratch probe used during harness bring-up (not part of the benchmark report).
import fs from 'node:fs'
import path from 'node:path'
import { loadHostBundle, startRuntime, verifySnapshots, tempRoot, readJson } from './lib/harness.mjs'
import { startMockServers, splitChunks } from './lib/mock-servers.mjs'
import { generateChineseText, makeBlueprint, makeCharacter, countDraftUnits } from './lib/text.mjs'

const snap = verifySnapshots()
console.log('snapshots ok', snap.hostEntry.verifiedSha256, snap.hostEntry.verifiedBytes, snap.hostArchive.verifiedSha256)
const runDir = path.join(tempRoot, `probe-${Date.now()}`)
fs.mkdirSync(runDir, { recursive: true })
const dataDir = path.join(runDir, 'data')
const projectsDir = path.join(runDir, 'projects')
fs.mkdirSync(projectsDir, { recursive: true })
const mock = await startMockServers({ embedDim: 64 })
const { runtime, client, invoke, events } = await startRuntime({ dataDir, projectsDir })
const info = await runtime.start()
console.log('started', info.channels.total, info.channels.upstream, info.channels.test, 'timings', info.timings)
const channels = runtime.router.listChannels()
console.log('has project:list?', channels.includes('project:list'), 'has project:recent-list?', channels.includes('project:recent-list'), 'draft-create', channels.includes('db:draft-create'), 'kb:search', channels.includes('kb:search'))
console.log('sample channels', channels.filter(c => c.startsWith('project:')).join(','))

// configure models
const genModel = { id: 'perf-gen', name: 'Perf Gen', provider: 'custom', protocol: 'openai', modelName: 'mock-writer', apiKey: 'sk-local-test-key-1234567890', baseUrl: `${mock.origin}/v1`, temperature: 0.7, maxTokens: 4096, capabilities: { contextWindowTokens: 32768, maxOutputTokens: 4096, reasoning: false, structuredOutput: false, usage: false }, purposes: ['generation'] }
const embModel = { id: 'perf-embed', name: 'Perf Embed', provider: 'custom', protocol: 'openai', modelName: 'mock-embed', apiKey: 'sk-mock-embed-key', baseUrl: `${mock.origin}/v1`, embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 50 }, capabilities: { contextWindowTokens: 8192, maxOutputTokens: 0, reasoning: false, structuredOutput: false, usage: true }, purposes: ['embedding'] }
await invoke('llm:save-model', genModel)
await invoke('llm:save-model', embModel)
await invoke('llm:set-default-model', genModel.id)
await invoke('llm:set-default-embedding-model', embModel.id)
console.log('models saved')

runtime.queueDialogResult('pickDirectory', projectsDir)
const grant = await invoke('dialog:select-folder', 'project-create')
const created = await invoke('project:create', { name: '探针作品', parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'probe-create')
console.log('created', created.success, created.projectPath, created.projectId)
const opened = await invoke('project:open', created.projectPath, 'probe-open')
const pp = opened.project.path
const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
console.log('opened', opened.success, Object.keys(opened.project))
await invoke('db:project-core-update', { writingStyle: '冷峻紧凑', coreOutline: '少年雪夜拾得铜镜。', synopsis: '铜镜旧案。', totalChapters: 50, wordsPerChapter: 2000 }, pp, ctx)
const bp = [makeBlueprint(1, 111), makeBlueprint(2, 222)]
console.log('upsert-many', await invoke('db:blueprint-upsert-many', bp, pp, ctx))
const roster = await invoke('db:character-roster-commit', { intent: 'manual_edit', schemaVersion: 1, operationId: 'probe-char-1', expectedRevision: 0, expectedIdentityRevision: 0, entries: Array.from({ length: 10 }, (_, i) => makeCharacter(i)) }, pp, ctx)
console.log('roster', roster.success, roster.receipt?.revision)
const text = generateChineseText(1001, 2000)
const t0 = performance.now()
const d1 = await invoke('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: text, wordCount: countDraftUnits(text) }, pp, ctx)
console.log('draft-create', d1, 'len', text.length, 'wordCount', countDraftUnits(text), 'ms', (performance.now() - t0).toFixed(2))
const listAll = await invoke('db:draft-list-all', pp, ctx)
console.log('draft-list-all', listAll.length, 'jsonBytes', JSON.stringify(listAll).length)
const full = await invoke('db:draft-get-full', d1.id, pp, ctx)
console.log('get-full', full.content.length, full.wordCount)
const upd = await invoke('db:draft-update-content', d1.id, text + '\n\n补写一段。', countDraftUnits(text + '\n\n补写一段。'), pp, ctx)
console.log('update', upd)
console.log('trash', JSON.stringify(await invoke('chapter:trash-list', pp, ctx)).slice(0, 120))
console.log('writing-stats', Object.keys(await invoke('writing-stats:read')))
const ov = await invoke('project:overview-current', ctx)
console.log('overview', ov.state, ov.totalWords, ov.stages?.map(s => s.id + ':' + s.count))
const recent = await invoke('project:recent-list')
console.log('recent', recent.length, Object.keys(recent[0]))
const peek = await invoke('project:peek-overview', recent[0].previewCapabilityId)
console.log('peek', peek.state, peek.totalWords, peek.name)

// KB import
const docText = generateChineseText(2001, 2300)
const imp = await invoke('kb:import-text', docText, '第1章 雪夜铜镜 正文.md', pp, ctx)
console.log('kb import', imp, 'docLen', docText.length)
const planText = generateChineseText(2002, 2300)
const planImp = await invoke('kb:import-planning-text', planText, '人物小传.md', pp, [], 'probe-plan-1', ctx)
console.log('kb plan import', planImp)
console.log('kb stats', await invoke('kb:stats', pp, ctx))
const hits = await invoke('kb:search', '铜镜', 5, pp, ctx)
console.log('kb search 铜镜 hits', hits.length, hits[0] && { score: hits[0].score, matchedBy: hits[0].matchedBy, ranking: hits[0].ranking, doc: hits[0].fileName, textLen: hits[0].text?.length })
console.log('kb search miss', (await invoke('kb:search', '量子芯片', 5, pp, ctx)).length)
// inspect search modes with FTS only
await invoke('llm:set-default-embedding-model', null)
const ftsHits = await invoke('kb:search', '铜镜', 5, pp, ctx)
console.log('fts only 铜镜', ftsHits.length, ftsHits[0]?.matchedBy, ftsHits[0]?.ranking)
const semCand = await invoke('kb:search', '镜灯', 5, pp, ctx)
console.log('fts only 镜灯', semCand.length)
await invoke('llm:set-default-embedding-model', embModel.id)
const semHits = await invoke('kb:search', '镜灯', 5, pp, ctx)
console.log('semantic 镜灯', semHits.length, semHits[0] && { score: semHits[0].score, matchedBy: semHits[0].matchedBy, ranking: semHits[0].ranking })

// prepare/begin/execute generation probe
const chapterNumber = 1
const selectedBlueprintChapterNumbers = Array.from({ length: 6 }, (_, i) => chapterNumber + i)
const authorInputs = [
  { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
  { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑', coreOutline: '少年雪夜拾得铜镜。', totalChapters: 50, wordsPerChapter: 2000 }) },
  { id: 'draft:target-units', text: '2000' },
]
const KB_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜铜镜' }, { kind: 'events', text: '铜镜旧案' }, { kind: 'names', text: '沈青' }] }
const prepared = await invoke('generation:prepare-draft-context', { chapterNumber, modelId: genModel.id, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs, query: KB_QUERY, selectedDraftIds: [] }, ctx)
console.log('prepared', prepared.preparationId, JSON.stringify(prepared.knowledgeSnapshot.lanes), 'passages', prepared.knowledgeSnapshot.passages.length, prepared.knowledgeSnapshot.passages[0] && { matchedBy: prepared.knowledgeSnapshot.passages[0].matchedBy, fileName: prepared.knowledgeSnapshot.passages[0].fileName, len: prepared.knowledgeSnapshot.passages[0].text.length })
const crypto = await import('node:crypto')
const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex')
const draftText = generateChineseText(3001, 2000)
const parts = splitChunks(draftText, 40)
mock.setStream({ chunks: parts, delayMs: 3 })
const SYSTEM_PROMPT = '你是一位中文网络小说写作助手，只输出正文。'
const USER_PROMPT = ['【章节信息】第1章 雪夜归人', '【要求】写约2000字中文正文，直接输出正文。'].join('\n\n')
const authorUnits = new TextEncoder().encode('作者材料').length
const materialDecision = { version: 1, verdict: 'admitted', promptHash: sha(USER_PROMPT), capacity: { maxInputUnits: 8 * 1024 * 1024, methodVersion: 'utf8-bytes-v1', admittedUnits: authorUnits }, coverage: { required: 1, included: 1, complete: true }, included: [{ sourceId: 'author:required', revision: 1, contentHash: sha('作者材料'), category: 'author', required: true, units: authorUnits }], omitted: [] }
const view = await invoke('generation:begin', { operation: 'chapter-draft', uiActionNonce: 'probe-nonce-1', modelId: genModel.id, chapterNumber, selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs, output: 'visible-text', preparationId: prepared.preparationId, materialDecision }, ctx)
console.log('begin', view.status, view.handle)
const mark = events.length
const startedAt = performance.now()
const receipt = await invoke('generation:execute', { handle: view.handle, invocationNonce: 'probe-exec-1', task: { purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting', budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 2000, segmentable: false }, messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: USER_PROMPT }] } }, ctx)
const execMs = performance.now() - startedAt
const snaps = events.slice(mark).filter(e => e.channel === 'generation:snapshot')
console.log('execute', receipt.outcome.status, receipt.outcome.finishReason, 'contentLen', receipt.outcome.content?.length, 'ms', execMs.toFixed(1), 'snapshots', snaps.length, 'chunks', mock.lastChatRecord?.chunksWritten, 'match', receipt.outcome.content === draftText)
const artifactId = receipt.run.artifacts[0].artifactId
const tComp = performance.now()
const composition = await invoke('generation:compose-visible', view.handle, [artifactId], sha(draftText), 'draft-visible-v3', ctx)
const tC1 = performance.now()
const committed = await invoke('generation:commit-draft', { handle: view.handle, chapterNumber, source: 'write', expectedCompositionHash: sha(draftText) }, ctx)
const tC2 = performance.now()
console.log('compose', (tC1 - tComp).toFixed(1), composition.text.length, 'commit', (tC2 - tC1).toFixed(1), committed.success, committed.id, committed.version)
const fullAfter = await invoke('db:draft-get-full', committed.id, pp, ctx)
console.log('committed full', fullAfter.wordCount, fullAfter.content.length, fullAfter.status)

// archive export probe
const archive = await (await import('./lib/harness.mjs')).loadArchiveBundle()
archive.configureArchiveHost({ dataDir: path.join(runDir, 'archive-host'), notify: () => {} })
const tExp = performance.now()
const exported = await archive.exportProjectArchive({ projectPath: pp, outFile: path.join(runDir, 'probe.ainovel') })
console.log('export', exported.archiveByteSize, 'ms', (performance.now() - tExp).toFixed(1), 'elapsed', exported.elapsedMs)
const inspection = await archive.inspectArchive(exported.archivePath)
console.log('inspect', inspection.archiveByteSize, inspection.projectName, JSON.stringify(inspection.knowledge))
const verified = await archive.verifyArchive(exported.archivePath)
console.log('verify', verified.payloadVerified)
const tRest = performance.now()
const restored = await archive.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: path.join(runDir, 'restored'), now: '2026-12-18T10:00:00.000Z' })
console.log('restore', (performance.now() - tRest).toFixed(1), 'elapsed', restored.elapsedMs, 'path', restored.projectPath, 'knowledge', JSON.stringify(restored.knowledge))

await runtime.close()
await mock.close()
console.log('done; runDir', runDir)
