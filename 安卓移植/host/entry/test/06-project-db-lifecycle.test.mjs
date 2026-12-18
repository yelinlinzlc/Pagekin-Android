// P2-5a: upstream work-lifecycle + project-data vertical slice (project:* / db:* / fs:* / unsaved-edits:*).
// Every channel exercised here is registered by real upstream controllers:
//   - registerProjectController (project-controller.ts, 15 channels incl. dialog:select-folder/select-legacy-project)
//   - registerDatabaseController (db-controller.ts, 102 channels)
//   - registerFSController (fs-controller.ts, 8 channels)
//   - registerUnsavedEditsController (unsaved-edits-controller.ts, 3 channels)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHostRuntime, createRendererClient, makeTempDataDir, rmDir } from '../scripts/test-helpers.mjs'

const dataDir = makeTempDataDir('pagekin-host-t06-')
const hookParent = path.join(dataDir, 'hook-parent')
fs.mkdirSync(hookParent, { recursive: true })

const hookCalls = []
let runtime
let client
let runtime2
let client2

const state = {}

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  try { if (runtime2 && !runtime2.closed) await runtime2.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

async function envelope(c, name, ...args) {
  return await c.invokeEnvelope(name, ...args)
}
async function ok(c, name, ...args) {
  const result = await envelope(c, name, ...args)
  assert.equal(result.error, undefined, `${name} must resolve, got ${JSON.stringify(result.error)}`)
  return result.value
}
async function rejected(c, name, ...args) {
  const result = await envelope(c, name, ...args)
  assert.ok(result.error, `${name} must reject, got value ${JSON.stringify(result.value)}`)
  return result.error
}

const BLUEPRINT = {
  chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
  suspenseHook: '镜中多了一道影子', userGuidance: '克制留白', notes: '', notesUpdatedAt: '',
  startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
}
const UNSAVED_EDITS = {
  version: 1, savedAt: '2026-12-18T00:00:00.000Z', activeDraftId: 1, content: '未保存的正文草稿', chapterNumber: 1, updatedAt: '2026-12-18T00:00:00.000Z',
}

test('boot: 294 channels = 273 upstream (project 13 + dialog 3 + db 103 + fs 8 + unsaved-edits 3 + chapter 12 + finalization 2 + usage-stats 3 + user-survey 1 + P2-6b generation suite 69 + P2-7b kb 19 added) + 21 host:*', async () => {
  runtime = createHostRuntime({
    dataDir,
    consoleWarnings: false,
    dialogs: {
      pickDirectory: (options, kind) => { hookCalls.push({ kind, options }); return { canceled: false, filePaths: [hookParent] } },
      pickFiles: () => ({ canceled: false, filePaths: ['/hook/only-in-hook.txt'] }),
      saveFile: () => ({ canceled: false, filePath: '/hook/only-in-hook.json' }),
      showMessageBox: () => ({ response: 1, checkboxChecked: true }),
    },
  })
  client = createRendererClient(runtime)
  const info = await runtime.start()
  assert.equal(info.channels.total, 328)
  assert.equal(info.channels.upstream, 305)
  assert.equal(info.channels.test, 23)
  const catalog = runtime.router.getChannelCatalog()
  const group = (prefix) => catalog.filter((entry) => entry.channel.startsWith(prefix))
  // P2-12: + project:archive-export / project:archive-restore (13 → 15).
  assert.equal(group('project:').length, 15)
  // P2-11: + dialog:select-export-directory / dialog:select-novel-files (3 → 5); fs:grant-* 3 (fs 8 → 11);
  // character-avatar:* 4 (registerCharacterAvatarController).
  // P2-12: + dialog:select-project-archive-export / -archive / -restore-target (5 → 8).
  assert.equal(group('dialog:').length, 8)
  // P1-10: chapter-lifecycle adds 12 chapter:* channels + db:blueprint-set-title (db group 102 → 103),
  // finalization 2, usage-stats 3 (upstream unavailable branch), user-survey 1.
  assert.equal(group('db:').length, 103)
  assert.equal(group('fs:').length, 11)
  assert.equal(group('character-avatar:').length, 4)
  assert.equal(group('unsaved-edits:').length, 3)
  assert.equal(group('chapter:').length, 12)
  assert.equal(group('finalization:').length, 2)
  assert.equal(group('usage-stats:').length, 3)
  assert.equal(group('user-survey:').length, 1)
  for (const ch of ['chapter:trash-list', 'chapter:list-incomplete-deletions', 'chapter:replacement-impacts', 'chapter:reopen', 'finalization:commit', 'db:blueprint-set-title', 'usage-stats:read', 'user-survey:open']) {
    assert.ok(catalog.some((entry) => entry.channel === ch && entry.kind === 'upstream-controller'), `missing P1-10 channel ${ch}`)
  }
  // P2-6b upstream generation suite (registerGenerationController, 69 channels).
  assert.equal(group('generation:').length, 24)
  assert.equal(group('character-proposal:').length, 6)
  assert.equal(group('character-identity:').length, 1)
  assert.equal(group('finalized-character:').length, 7)
  assert.equal(group('finalization-generation:').length, 5)
  assert.equal(group('graph-generation:').length, 8)
  assert.equal(group('legacy-roster:').length, 7)
  assert.equal(group('review-revision:').length, 4)
  assert.equal(group('import-generation:').length, 2)
  assert.equal(group('editor-inline:').length, 5)
  assert.equal(group('llm:').length, 14)
  // P2-7b knowledge base suite (registerKBController: kb:* 19 + dialog:select-knowledge-files 1 = 20 channels).
  assert.equal(group('kb:').length, 19)
  for (const ch of ['kb:import-text', 'kb:import-planning-text', 'kb:import-reference-text', 'kb:search', 'kb:search-writing-context', 'kb:list-documents', 'kb:read-document-copy', 'kb:save-document-copy', 'kb:fill-document-vectors', 'kb:clear-all', 'kb:stats', 'kb:get-vectorless-count', 'kb:get-vector-rebuild-status', 'kb:rebuild-stop', 'kb:tidy-stop', 'kb:backfill-vectors']) {
    assert.ok(group('kb:').some((entry) => entry.channel === ch && entry.kind === 'upstream-controller'), `missing kb channel ${ch}`)
  }
  assert.ok([...group('generation:'), ...group('character-proposal:'), ...group('llm:')].every((entry) => entry.kind === 'upstream-controller'))
  assert.ok(group('db:').every((entry) => entry.kind === 'upstream-controller'))
  assert.ok(group('project:').every((entry) => entry.kind === 'upstream-controller'))
  assert.ok(group('fs:').every((entry) => entry.kind === 'upstream-controller'))
  assert.ok(group('unsaved-edits:').every((entry) => entry.kind === 'upstream-controller'))
  for (const ch of ['dialog:select-export-directory', 'dialog:select-novel-files', 'fs:grant-read-file', 'fs:grant-write-file', 'fs:grant-mkdir', 'character-avatar:choose', 'character-avatar:commit', 'character-avatar:read-batch', 'character-avatar:remove']) {
    assert.ok(catalog.some((entry) => entry.channel === ch && entry.kind === 'upstream-controller'), `missing P2-11 channel ${ch}`)
  }
  assert.equal(group('host:').length, 23)
  assert.ok(group('host:').every((entry) => entry.kind === 'test-adapter'))
  assert.ok(catalog.some((entry) => entry.channel === 'host:saf-probe' && entry.kind === 'test-adapter'))
})

test('dialog hooks: caller pickFiles/pickDirectory/saveFile/showMessageBox drive shim dialog; preset queue takes precedence; fallback canceled', async () => {
  const probeOpen = await ok(client, 'host:dialog-probe', { kind: 'open' })
  assert.deepEqual(probeOpen, { canceled: false, filePaths: ['/hook/only-in-hook.txt'] })
  const probeDirectory = await ok(client, 'host:dialog-probe', { kind: 'directory' })
  assert.deepEqual(probeDirectory, { canceled: false, filePaths: [hookParent] })
  const probeSave = await ok(client, 'host:dialog-probe', { kind: 'save' })
  assert.deepEqual(probeSave, { canceled: false, filePath: '/hook/only-in-hook.json' })
  const probeMessage = await ok(client, 'host:dialog-probe', { kind: 'messageBox', options: { buttons: ['取消', '继续'], cancelId: 0, defaultId: 0 } })
  assert.deepEqual(probeMessage, { response: 1, checkboxChecked: true })
  assert.ok(hookCalls.length >= 1, 'pickDirectory hook should receive dialog calls')
  assert.ok(hookCalls.every((call) => call.kind === 'pickDirectory' && call.options && typeof call.options === 'object'))

  // FIFO preset queue wins over the caller hook.
  runtime.queueDialogResult('pickDirectory', dataDir)
  const queued = await ok(client, 'host:dialog-probe', { kind: 'directory' })
  assert.deepEqual(queued, { canceled: false, filePaths: [dataDir] })
  // Queue drained → hook again.
  const hookedAgain = await ok(client, 'host:dialog-probe', { kind: 'directory' })
  assert.deepEqual(hookedAgain, { canceled: false, filePaths: [hookParent] })
  const calls = runtime.getDiagnostics().dialogCalls
  assert.ok(calls.filter((call) => call.kind === 'pickFiles').length >= 1)
  assert.ok(calls.filter((call) => call.kind === 'saveFile').length >= 1)
  assert.ok(calls.filter((call) => call.kind === 'messageBox').length >= 1)
})

test('project:create via dialog:select-folder grant → neutral state; invalid grant returns structured failure', async () => {
  const grant = await ok(client, 'dialog:select-folder', 'project-create')
  assert.equal(typeof grant.grantId, 'string')
  assert.equal(grant.displayName, 'hook-parent')

  const bad = await ok(client, 'project:create', { name: '坏作品', parentGrantId: 'no-such-grant', genre: '仙侠', targetAudience: '青年' }, 'req-bad')
  assert.equal(bad.success, false)
  assert.equal(bad.error, 'EXTERNAL_FILE_GRANT_NOT_FOUND')
  assert.equal(bad.failure.code, 'EXTERNAL_FILE_GRANT_NOT_FOUND')
  assert.equal(bad.activeProjectPath, null)
  assert.equal(bad.dbReady, true)

  // Grant is single-use: the first (failed-grant) call did not consume it; use it now.
  const created = await ok(client, 'project:create', {
    name: '上游作品·甲', parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
  }, 'req-create-A')
  state.createdA = created
  state.projectPath = created.projectPath
  const databasePath = path.join(created.projectPath, '.ai-novel', 'project.db')
  const manifestPath = path.join(created.projectPath, '.ai-novel', 'project.json')
  assert.equal(created.success, true)
  assert.match(created.projectId, /^[0-9a-f-]{36}$/i)
  assert.equal(created.requestToken, 'req-create-A')
  assert.equal(created.projectPath, path.join(hookParent, '上游作品·甲'))
  assert.equal(created.databaseRestored, true)
  assert.equal(created.dbReady, true)
  assert.equal(created.activeProjectPath, null, 'project:create restores the previous (neutral) state; caller opens explicitly')
  assert.ok(fs.existsSync(databasePath))
  assert.ok(fs.existsSync(manifestPath))
  assert.ok(fs.statSync(path.join(created.projectPath, '.ai-novel', 'prompts')).isDirectory())

  // Recent list now carries the new project; runtime context is neutral with ready db flag.
  const recent = await ok(client, 'project:recent-list')
  const entry = recent.find((item) => item.path === created.projectPath)
  assert.ok(entry, 'recent list should contain the created project')
  assert.equal(entry.projectId, created.projectId)
  assert.equal(typeof entry.previewCapabilityId, 'string')
  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: null, dbReady: true })

  // Second use of the same single-use grant is rejected.
  const replay = await ok(client, 'project:create', { name: '重复授权', parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年' }, 'req-replay')
  assert.equal(replay.success, false)
  assert.equal(replay.failure.code, 'EXTERNAL_FILE_GRANT_NOT_FOUND')
})

test('project:open by recent path starts a real session lease; get-runtime-context / recent-list / peek-overview / overview-current', async () => {
  const opened = await ok(client, 'project:open', state.projectPath, 'req-open-A')
  assert.equal(opened.success, true)
  assert.equal(opened.project.id, state.createdA.projectId)
  assert.equal(opened.project.name, '上游作品·甲')
  assert.equal(opened.project.path, state.projectPath)
  assert.equal(opened.project.novelConfig.genre, '仙侠')
  assert.equal(opened.project.novelConfig.writingLanguage, 'zh-CN')
  assert.match(opened.project.sessionLease, /^[0-9a-f-]{36}$/i)
  assert.equal(opened.dbReady, true)
  assert.equal(opened.databaseRestored, true)
  assert.equal(opened.requestToken, 'req-open-A')
  state.project = opened.project
  state.ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path }
  state.ctxA = { ...state.ctx }

  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: state.projectPath, dbReady: true })

  const recent = await ok(client, 'project:recent-list')
  const entry = recent.find((item) => item.path === state.projectPath)
  assert.ok(entry && typeof entry.previewCapabilityId === 'string')
  state.previewCapabilityId = entry.previewCapabilityId
  const peek = await ok(client, 'project:peek-overview', entry.previewCapabilityId)
  assert.equal(peek.state, 'ready')
  assert.equal(peek.projectId, state.createdA.projectId)
  assert.equal(peek.name, '上游作品·甲')
  assert.deepEqual(await ok(client, 'project:peek-overview', 'bogus-capability'), { state: 'unavailable' })

  const overview = await ok(client, 'project:overview-current', state.ctx)
  assert.equal(overview.state, 'ready')
  assert.equal(overview.projectId, state.createdA.projectId)
  assert.deepEqual(await ok(client, 'project:overview-current'), { state: 'unavailable' })
  assert.deepEqual(await ok(client, 'project:overview-current', { ...state.ctx, leaseId: 'stale' }), { state: 'unavailable' })
})

test('db:project-core-get / update through real session-scoped db-controller; error codes & envelopes', async () => {
  const { ctx, projectPath: pp } = state
  const initial = await ok(client, 'db:project-core-get', pp, ctx)
  assert.equal(initial.projectName, '上游作品·甲')
  assert.equal(initial.genre, '仙侠')
  assert.equal(initial.targetAudience, '青年')
  assert.equal(initial.writingLanguage, 'zh-CN')
  assert.equal(initial.totalChapters, 100)

  const updated = await ok(client, 'db:project-core-update', {
    writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年雪夜拾得旧铜镜。', synopsis: '一枚铜镜牵出旧案。',
    totalChapters: 66, wordsPerChapter: 2800, narrativeThreadDormantChapterThreshold: 5,
  }, pp, ctx)
  assert.deepEqual(updated, { success: true })
  const after = await ok(client, 'db:project-core-get', pp, ctx)
  assert.equal(after.writingStyle, '冷峻紧凑，白描为主')
  assert.equal(after.coreOutline, '少年雪夜拾得旧铜镜。')
  assert.equal(after.totalChapters, 66)
  assert.equal(after.wordsPerChapter, 2800)

  // Mutating channel catches repository errors into the upstream failure envelope.
  const readOnlyField = await ok(client, 'db:project-core-update', { charactersArch: 'hack' }, pp, ctx)
  assert.equal(readOnlyField.success, false)
  assert.equal(readOnlyField.failure.code, 'PROJECT_CORE_WRITE_FAILED')
  assert.equal((await ok(client, 'db:project-core-get', pp, ctx)).charactersArch, '')

  // Session / context validation on non-mutating db channels rejects (coded registered error).
  const stale = await rejected(client, 'db:project-core-get', pp, { ...ctx, leaseId: 'stale-lease' })
  assert.equal(stale.code, 'PROJECT_SESSION_STALE')
  const missingSession = await rejected(client, 'db:project-core-get', pp)
  assert.equal(missingSession.message, 'PROJECT_SESSION_REQUIRED')
  const wrongPath = await rejected(client, 'db:project-core-get', hookParent, ctx)
  assert.equal(wrongPath.message, 'PROJECT_CONTEXT_CHANGED')

  // commit-generated requires a live generation owner (upstream gate preserved).
  const commitGenerated = await ok(client, 'db:project-core-commit-generated', { data: { totalChapters: 1 } }, pp, ctx)
  assert.equal(commitGenerated.success, false)
  assert.equal(commitGenerated.failure.code, 'PROJECT_CORE_WRITE_FAILED')
})

test('db:blueprint-* upsert / upsert-many / get / get-all / commit-range / delete / clear-all', async () => {
  const { ctx, projectPath: pp } = state
  assert.deepEqual(await ok(client, 'db:blueprint-upsert', BLUEPRINT, pp, ctx), { success: true })
  const got = await ok(client, 'db:blueprint-get', 1, pp, ctx)
  assert.equal(got.title, '雪夜归人')
  assert.deepEqual(got.characters, ['沈青'])
  assert.equal(got.startState, '风雪夜归')
  assert.equal(got.povCharacter, '沈青')
  assert.equal((await ok(client, 'db:blueprint-get-all', pp, ctx)).length, 1)

  await ok(client, 'db:blueprint-upsert-many', [BLUEPRINT, { ...BLUEPRINT, chapterNumber: 2, title: '第二章 铜镜微凉' }], pp, ctx)
  assert.equal((await ok(client, 'db:blueprint-get-all', pp, ctx)).length, 2)
  assert.equal((await ok(client, 'db:blueprint-get', 2, pp, ctx)).title, '第二章 铜镜微凉')

  const range = await ok(client, 'db:blueprint-commit-range', {
    mode: 'full', operationId: 'op-blueprint-range-1', startChapter: 1, endChapter: 3,
    blueprints: [BLUEPRINT, { ...BLUEPRINT, chapterNumber: 2, title: '第二章 铜镜微凉' }, { ...BLUEPRINT, chapterNumber: 3, title: '第三章 旧案' }],
  }, pp, ctx)
  assert.equal(range.success, true)
  assert.deepEqual(range.receipt.chapterNumbers, [1, 2, 3])
  assert.equal(range.receipt.idempotent, false)
  assert.equal(range.receipt.mode, 'full')
  assert.equal((await ok(client, 'db:blueprint-get-all', pp, ctx)).length, 3)

  // Idempotent replay of the same operation.
  const replay = await ok(client, 'db:blueprint-commit-range', {
    mode: 'full', operationId: 'op-blueprint-range-1', startChapter: 1, endChapter: 3,
    blueprints: [BLUEPRINT, { ...BLUEPRINT, chapterNumber: 2, title: '第二章 铜镜微凉' }, { ...BLUEPRINT, chapterNumber: 3, title: '第三章 旧案' }],
  }, pp, ctx)
  assert.equal(replay.success, true)
  assert.equal(replay.receipt.idempotent, true)

  assert.deepEqual(await ok(client, 'db:blueprint-delete', 3, pp, ctx), { success: true })
  assert.equal(await ok(client, 'db:blueprint-get', 3, pp, ctx), null)
  assert.equal((await ok(client, 'db:blueprint-get-all', pp, ctx)).length, 2)
  const hints = await ok(client, 'db:blueprint-relationship-hints', [BLUEPRINT], pp, ctx)
  assert.ok(hints && typeof hints === 'object')

  const notes = await ok(client, 'db:blueprint-update-notes', 1, 'x', pp, ctx)
  assert.equal(notes.success, false)
  assert.equal(notes.failure.code, 'IPC_HANDLER_FAILED')

  // clear-all then restore chapter 1/2 for later overview checks.
  assert.deepEqual(await ok(client, 'db:blueprint-clear-all', pp, ctx), { success: true })
  assert.equal((await ok(client, 'db:blueprint-get-all', pp, ctx)).length, 0)
  await ok(client, 'db:blueprint-upsert-many', [BLUEPRINT, { ...BLUEPRINT, chapterNumber: 2, title: '第二章 铜镜微凉' }], pp, ctx)
})

test('db:character-* roster commit/read, character-get-all, continuity timeline/nodes/preflight', async () => {
  const { ctx, projectPath: pp } = state
  assert.deepEqual(await ok(client, 'db:character-get-all', pp, ctx), [])
  const emptyRoster = await ok(client, 'db:character-roster-read', pp, ctx)
  assert.equal(emptyRoster.schemaVersion, 1)
  assert.equal(emptyRoster.revision, 0)
  assert.equal(emptyRoster.status, 'empty')
  assert.deepEqual(emptyRoster.entries, [])

  const characterId = 'draft:11111111-1111-4111-8111-111111111111'
  const committed = await ok(client, 'db:character-roster-commit', {
    intent: 'manual_edit', schemaVersion: 1, operationId: 'op-char-1', expectedRevision: 0, expectedIdentityRevision: 0,
    entries: [{
      characterId, name: '沈青', role: 'protagonist', gender: '男', age: '十七', appearance: '青衫', personality: '沉静',
      background: '药铺学徒', abilities: '', motivation: '查明旧案', relationships: [], arc: '', notes: '',
    }],
  }, pp, ctx)
  assert.equal(committed.success, true)
  assert.equal(committed.receipt.revision, 1)
  assert.equal(committed.receipt.idempotent, false)
  state.characterId = committed.receipt.snapshot.entries[0].characterId
  assert.equal(typeof state.characterId, 'string')

  const characters = await ok(client, 'db:character-get-all', pp, ctx)
  assert.equal(characters.length, 1)
  assert.equal(characters[0].name, '沈青')
  assert.equal(characters[0].role, 'protagonist')
  assert.equal(characters[0].characterId, state.characterId)

  const roster = await ok(client, 'db:character-roster-read', pp, ctx)
  assert.equal(roster.revision, 1)
  assert.equal(roster.status, 'ready')
  assert.equal(roster.entries.length, 1)
  assert.equal(roster.entries[0].name, '沈青')

  const timeline = await ok(client, 'db:character-continuity-timeline', state.characterId, pp, ctx)
  assert.deepEqual(timeline.nodes, [])
  assert.deepEqual(timeline.relations, [])
  assert.ok(Array.isArray(await ok(client, 'db:character-continuity-nodes', [state.characterId], pp, ctx)))
  assert.ok(await ok(client, 'db:character-continuity-preflight-nodes', pp, ctx))
})

test('db:draft-* create/get/list/meta/latest/update/status/delete + review-* + revision-* + narrative/summary helpers', async () => {
  const { ctx, projectPath: pp } = state
  const content1 = '第一章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。'
  const created = await ok(client, 'db:draft-create', {
    chapterNumber: 1, version: 1, source: 'write', content: content1, wordCount: Array.from(content1).length,
  }, pp, ctx)
  assert.deepEqual(created, { success: true, id: 1 })
  state.draftId = created.id

  const full = await ok(client, 'db:draft-get-full', 1, pp, ctx)
  assert.equal(full.content, content1)
  assert.equal(full.chapterNumber, 1)
  assert.equal(full.version, 1)
  assert.equal(full.status, 'draft')
  assert.equal(full.source, 'write')
  assert.equal((await ok(client, 'db:draft-get-latest', 1, pp, ctx)).id, 1)
  const meta = await ok(client, 'db:draft-get-meta', 1, pp, ctx)
  assert.equal(meta.id, 1)
  assert.equal(typeof meta.content, 'undefined')
  assert.equal((await ok(client, 'db:draft-list', 1, pp, ctx)).length, 1)
  const all = await ok(client, 'db:draft-list-all', pp, ctx)
  assert.equal(all.length, 1)
  assert.equal(typeof all[0].content, 'undefined')
  assert.equal(await ok(client, 'db:draft-next-version', 1, pp, ctx), 2)
  assert.equal(await ok(client, 'db:draft-get-finalized', 1, pp, ctx), null)
  assert.ok(Number.isInteger(await ok(client, 'db:draft-get-max-finalized-chapter', pp, ctx)))

  const revised = '第一章 雪夜归人（修订）\n\n雪停时，铜镜里多了一道影子。'
  assert.deepEqual(await ok(client, 'db:draft-update-content', 1, revised, Array.from(revised).length, pp, ctx), { success: true })
  const afterContent = await ok(client, 'db:draft-get-full', 1, pp, ctx)
  assert.equal(afterContent.content, revised)
  assert.equal(afterContent.wordCount, Array.from(revised).length)

  assert.deepEqual(await ok(client, 'db:draft-update-status', 1, 'reviewed', Array.from(revised).length, pp, ctx), { success: true })
  const reviewedDraft = await ok(client, 'db:draft-get-full', 1, pp, ctx)
  assert.equal(reviewedDraft.status, 'reviewed')
  const expectedSource = {
    id: reviewedDraft.id, chapterNumber: reviewedDraft.chapterNumber, version: reviewedDraft.version,
    status: reviewedDraft.status, content: reviewedDraft.content,
  }

  // review-create without expectedSource is rejected as a business failure (upstream SOURCE_DRAFT_CHANGED).
  const noSource = await ok(client, 'db:review-create', { baseDraftId: 1, content: '审阅意见' }, pp, ctx)
  assert.equal(noSource.success, false)
  assert.equal(noSource.failure.code, 'SOURCE_DRAFT_CHANGED')

  const review = await ok(client, 'db:review-create', { baseDraftId: 1, content: '审阅意见：开篇节奏可以再快一点。', expectedSource }, pp, ctx)
  assert.deepEqual(review, { success: true, id: 1, reviewIndex: 1 })
  const latestReview = await ok(client, 'db:review-get-latest', 1, pp, ctx)
  assert.equal(latestReview.id, 1)
  assert.equal(latestReview.content, '审阅意见：开篇节奏可以再快一点。')
  assert.equal(latestReview.sourceDraft.content, revised)
  assert.equal(latestReview.sourceDraft.status, 'reviewed')
  const reviewList = await ok(client, 'db:review-list', 1, pp, ctx)
  assert.equal(reviewList.length, 1)
  assert.equal((await ok(client, 'db:review-get-full', 1, pp, ctx)).content, latestReview.content)
  assert.equal(await ok(client, 'db:review-next-index', 1, pp, ctx), 2)
  assert.equal(await ok(client, 'db:review-cycle-get', 1, pp, ctx), null)
  assert.deepEqual(await ok(client, 'db:annotation-history-list', 1, pp, ctx), [])

  // Revisions: real repository reads; mark-discarded on unknown id is a structured failure.
  assert.deepEqual(await ok(client, 'db:revision-list', 1, pp, ctx), [])
  assert.deepEqual(await ok(client, 'db:revision-get-pending', 1, pp, ctx), [])
  assert.equal(await ok(client, 'db:revision-get-full', 999999, pp, ctx), null)
  const discard = await ok(client, 'db:revision-mark-discarded', 999999, pp, ctx)
  assert.equal(discard.success, false)
  assert.equal(discard.failure.code, 'REVISION_NOT_PENDING')

  // Narrative threads / plot tree / summaries / consistency exemptions / llm history / recovery candidates.
  assert.deepEqual(await ok(client, 'db:narrative-thread-list', pp, ctx), [])
  assert.deepEqual(await ok(client, 'db:narrative-thread-review-candidates', pp, ctx), [])
  const plotTree = await ok(client, 'db:plot-tree-read', pp, ctx)
  assert.equal(plotTree.writingLanguage, 'zh-CN')
  assert.equal(plotTree.blueprints.length, 2)
  assert.deepEqual(await ok(client, 'db:plot-tree-clear', pp, ctx), { success: true })
  assert.deepEqual(await ok(client, 'db:continuity-list-before', 5, pp, ctx), [])
  assert.deepEqual(await ok(client, 'db:continuity-read-source', 1, pp, ctx), { status: 'invalid' })
  assert.deepEqual(await ok(client, 'db:consistency-exemption-list', pp, ctx), [])
  assert.deepEqual(await ok(client, 'db:consistency-exemption-save', 'fact:1', '作者确认', 1, pp, ctx), { success: true })
  const exemptions = await ok(client, 'db:consistency-exemption-list', pp, ctx)
  assert.equal(exemptions.length, 1)
  assert.equal(exemptions[0].stableFactKey, 'fact:1')
  assert.equal(exemptions[0].revoked, false)
  assert.deepEqual(await ok(client, 'db:consistency-exemption-revoke', 'fact:1', 1, pp, ctx), { success: true })
  const exemptionsAfterRevoke = await ok(client, 'db:consistency-exemption-list', pp, ctx)
  assert.equal(exemptionsAfterRevoke.length, 1)
  assert.equal(exemptionsAfterRevoke[0].revoked, true)
  const llmStats = await ok(client, 'db:get-llm-stats', pp, ctx)
  assert.equal(llmStats.totalCalls, 0)
  assert.deepEqual(await ok(client, 'db:get-llm-history', 20, pp, ctx), [])
  assert.deepEqual(await ok(client, 'db:recovery-candidate-list', pp, ctx), [])
  assert.equal(await ok(client, 'db:post-process-get-latest-run', 'draft', '1', pp, ctx), null)
  const finalizedSave = await ok(client, 'db:continuity-save-finalized', {}, pp, ctx)
  assert.equal(finalizedSave.success, false)

  // draft-delete on a second chapter draft.
  const second = await ok(client, 'db:draft-create', { chapterNumber: 2, version: 1, source: 'write', content: '第二章正文', wordCount: 5 }, pp, ctx)
  assert.equal(second.success, true)
  assert.deepEqual(await ok(client, 'db:draft-delete', second.id, pp, ctx), { success: true })
  assert.equal(await ok(client, 'db:draft-get-full', second.id, pp, ctx), null)
})

test('project:save / project:update-config write ProjectCoreRepository through session lease; recent list refreshed', async () => {
  const { ctx, projectPath: pp, project } = state
  const core = await ok(client, 'db:project-core-get', pp, ctx)
  const novelConfig = {
    writingLanguage: core.writingLanguage, genre: '武侠', subGenre: core.subGenre, targetAudience: '大众',
    totalChapters: 88, wordsPerChapter: 3100, creativeStrategy: core.creativeStrategy,
    narrativeThreadDormantChapterThreshold: core.narrativeThreadDormantChapterThreshold,
    plotStructure: core.plotStructure, narrativePOV: core.narrativePov, goldenFinger: core.goldenFinger,
    globalGuidance: core.globalGuidance, coreOutline: '改后大纲：铜镜映出旧案。', worldSetting: core.worldSetting,
    protagonistProfile: core.protagonistProfile, writingStyle: '克制冷峻', referenceWorks: core.referenceWorks,
  }
  const saved = await ok(client, 'project:save', project.id, {
    id: project.id, path: pp, name: '上游作品·甲（改名）', novelConfig, characterStates: core.characterStates,
  }, pp, ctx)
  assert.equal(saved.success, true)
  assert.equal(saved.recentProjectUpdated, true)

  const updated = await ok(client, 'project:update-config', project.id, {
    id: project.id, path: pp, novelConfig: { genre: '仙侠', targetAudience: '青年', totalChapters: 90, wordsPerChapter: 3200, writingStyle: '克制冷峻', coreOutline: '二次更新大纲' },
  }, pp, ctx)
  assert.deepEqual(updated, { success: true })

  const after = await ok(client, 'db:project-core-get', pp, ctx)
  assert.equal(after.projectName, '上游作品·甲（改名）')
  assert.equal(after.genre, '仙侠')
  assert.equal(after.totalChapters, 90)
  assert.equal(after.wordsPerChapter, 3200)
  assert.equal(after.writingStyle, '克制冷峻')
  assert.equal(after.coreOutline, '二次更新大纲')

  // Stale lease on project:save → structured failure (no throw).
  const stale = await ok(client, 'project:save', project.id, { id: project.id, path: pp }, pp, { ...ctx, leaseId: 'stale' })
  assert.equal(stale.success, false)
  assert.equal(stale.failure.code, 'PROJECT_SESSION_STALE')
  const recent = await ok(client, 'project:recent-list')
  assert.equal(recent.find((item) => item.path === pp).name, '上游作品·甲（改名）')
})

test('fs:* boundary checks with project dataRoot: mkdir / write-json / read-json / write-file / read-file / list-dir / check-exists / retire-legacy-prompt', async () => {
  const { ctx, projectPath: pp } = state
  const notesDir = path.join(pp, 'notes')
  assert.deepEqual(await ok(client, 'fs:mkdir', notesDir, pp, ctx), { success: true })
  assert.equal(await ok(client, 'fs:check-exists', notesDir, pp, ctx), true)
  const jsonPath = path.join(notesDir, 'state.json')
  assert.equal(await ok(client, 'fs:check-exists', jsonPath, pp, ctx), false)
  assert.deepEqual(await ok(client, 'fs:write-json', jsonPath, { 中文: '书童', n: 1, nested: [1, 2, 3] }, pp, ctx), { success: true })
  const readJson = await ok(client, 'fs:read-json', jsonPath, pp, ctx)
  assert.deepEqual(readJson, { success: true, data: { 中文: '书童', n: 1, nested: [1, 2, 3] } })

  const txtPath = path.join(notesDir, 'a.txt')
  const wroteFile = await ok(client, 'fs:write-file', txtPath, '你好，书童 🖋️', pp, ctx)
  assert.deepEqual(wroteFile, { success: true, commitState: 'committed' })
  assert.deepEqual(await ok(client, 'fs:read-file', txtPath, pp, ctx), { success: true, content: '你好，书童 🖋️' })

  // write-file creates missing parent directories through secure fs mkdir(parentCapability).
  const nestedTxt = path.join(pp, 'notes', 'deep', 'b.txt')
  assert.equal((await ok(client, 'fs:write-file', nestedTxt, '深层目录', pp, ctx)).success, true)
  assert.equal((await ok(client, 'fs:read-file', nestedTxt, pp, ctx)).content, '深层目录')

  const tree = await ok(client, 'fs:list-dir', notesDir, pp, ctx)
  assert.ok(tree.some((node) => node.name === 'a.txt' && node.isDir === false))
  assert.ok(tree.some((node) => node.name === 'state.json' && node.isDir === false))
  assert.ok(tree.some((node) => node.name === 'deep' && node.isDir === true && Array.isArray(node.children)))

  // Missing file → structured failure (not throw).
  const missing = await ok(client, 'fs:read-file', path.join(notesDir, 'missing.txt'), pp, ctx)
  assert.equal(missing.success, false)
  assert.equal(missing.failure.code, 'PROJECT_FILE_NOT_FOUND')
  const missingJson = await ok(client, 'fs:read-json', path.join(notesDir, 'missing.json'), pp, ctx)
  assert.equal(missingJson.success, false)
  assert.equal(missingJson.data, null)

  // Boundary: outside project dataRoot rejected.
  const outsideRead = await ok(client, 'fs:read-file', path.join(dataDir, 'outside.txt'), pp, ctx)
  assert.equal(outsideRead.success, false)
  assert.equal(outsideRead.failure.code, 'PROJECT_FILE_OUTSIDE_PROJECT')
  const outsideWrite = await ok(client, 'fs:write-file', path.join(dataDir, 'evil.txt'), 'x', pp, ctx)
  assert.equal(outsideWrite.success, false)
  assert.equal(outsideWrite.commitState, 'not_committed')
  assert.equal(outsideWrite.failure.code, 'PROJECT_FILE_OUTSIDE_PROJECT')
  assert.equal(fs.existsSync(path.join(dataDir, 'evil.txt')), false)
  const traversal = await ok(client, 'fs:mkdir', path.join(pp, '..', 'evil-dir'), pp, ctx)
  assert.equal(traversal.success, false)
  assert.equal(fs.existsSync(path.join(dataDir, 'evil-dir')), false)
  const staleRead = await ok(client, 'fs:read-file', txtPath, pp, { ...ctx, leaseId: 'stale' })
  assert.equal(staleRead.success, false)
  assert.equal(staleRead.failure.code, 'PROJECT_SESSION_STALE')
  const noSession = await rejected(client, 'fs:check-exists', txtPath, pp)
  assert.equal(noSession.message, 'PROJECT_SESSION_REQUIRED')

  // retire-legacy-prompt on an empty/missing legacy prompt key is a no-op success.
  const retired = await ok(client, 'fs:retire-legacy-prompt', 'chapter-outline', pp, ctx)
  assert.deepEqual(retired, { success: true })
})

test('unsaved-edits:* write persists JSON under VELA_HOME/unsaved-edits; same-sender read returns null (claimed); set-aside renames', async () => {
  const write = await ok(client, 'unsaved-edits:write', state.project.id, UNSAVED_EDITS)
  assert.deepEqual(write, { success: true })
  const editsFile = path.join(runtime.getPaths().velaHome, 'unsaved-edits', `${state.project.id}.json`)
  assert.ok(fs.existsSync(editsFile))
  assert.deepEqual(JSON.parse(fs.readFileSync(editsFile, 'utf8')), UNSAVED_EDITS)
  // While this renderer claims the project, read returns null (edits live in the renderer, disk copy is a safety net).
  assert.equal(await ok(client, 'unsaved-edits:read', state.project.id), null)
  // Invalid project id → upstream error.
  const bad = await rejected(client, 'unsaved-edits:write', 'not-a-uuid', UNSAVED_EDITS)
  assert.ok(bad.message)
})

test('session switching: create project B while A open rolls back to A; open B via grant → A lease stale; delete B removes dir & recent; reopen A', async () => {
  const projectA = state.project
  const ctxA = state.ctxA
  const ppA = state.projectPath

  // Create B while A is open: upstream trusted rollback boundary keeps A open.
  runtime.queueDialogResult('pickDirectory', hookParent)
  const grantCreateB = await ok(client, 'dialog:select-folder', 'project-create')
  const createdB = await ok(client, 'project:create', {
    name: '上游作品·乙', parentGrantId: grantCreateB.grantId, genre: '武侠', targetAudience: '大众', writingLanguage: 'zh-CN',
  }, 'req-create-B')
  state.createdB = createdB
  assert.equal(createdB.success, true)
  assert.equal(createdB.activeProjectPath, ppA)
  assert.equal(createdB.dbReady, true)
  assert.equal(createdB.databaseRestored, true)
  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: ppA, dbReady: true })
  // A is still open with its original lease.
  assert.equal((await ok(client, 'db:project-core-get', ppA, ctxA)).projectName, '上游作品·甲（改名）')

  // Open B via directory grant (not via recent path) — session switches to B.
  runtime.queueDialogResult('pickDirectory', createdB.projectPath)
  const grantOpenB = await ok(client, 'dialog:select-folder', 'project-open')
  assert.equal(grantOpenB.displayName, '上游作品·乙')
  const openedB = await ok(client, 'project:open', { grantId: grantOpenB.grantId }, 'req-open-B')
  assert.equal(openedB.success, true)
  assert.equal(openedB.project.id, createdB.projectId)
  assert.equal(openedB.project.path, createdB.projectPath)
  const ctxB = { projectId: openedB.project.id, leaseId: openedB.project.sessionLease, projectPath: openedB.project.path }
  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: createdB.projectPath, dbReady: true })
  assert.equal(await ok(client, 'db:project-core-get', createdB.projectPath, ctxB) !== null, true)

  // Old A lease is now stale everywhere (db / project:save / fs).
  const staleDb = await rejected(client, 'db:project-core-get', ppA, ctxA)
  assert.equal(staleDb.code, 'PROJECT_SESSION_STALE')
  // project:save checks the expected project path before the lease → PROJECT_CONTEXT_CHANGED (current open is B).
  const staleSave = await ok(client, 'project:save', projectA.id, { id: projectA.id, path: ppA }, ppA, ctxA)
  assert.equal(staleSave.success, false)
  assert.equal(staleSave.failure.code, 'PROJECT_CONTEXT_CHANGED')
  const staleFs = await ok(client, 'fs:read-file', path.join(ppA, 'notes', 'a.txt'), ppA, ctxA)
  assert.equal(staleFs.success, false)
  assert.equal(staleFs.failure.code, 'PROJECT_SESSION_STALE')
  // B's lease with A's path: path check fires first (current open is B) → PROJECT_CONTEXT_CHANGED.
  const mismatch = await ok(client, 'project:save', projectA.id, { id: projectA.id, path: ppA }, ppA, ctxB)
  assert.equal(mismatch.success, false)
  assert.equal(mismatch.failure.code, 'PROJECT_CONTEXT_CHANGED')
  // B's lease against B's path but A's data identity → PROJECT_SESSION_IDENTITY_MISMATCH.
  const identityMismatch = await ok(client, 'project:save', projectA.id, { id: projectA.id, path: createdB.projectPath }, createdB.projectPath, ctxB)
  assert.equal(identityMismatch.success, false)
  assert.equal(identityMismatch.failure.code, 'PROJECT_SESSION_IDENTITY_MISMATCH')

  // project:delete on B (current session) removes the directory and its recent entry.
  const deleted = await ok(client, 'project:delete', createdB.projectPath, '', '', ctxB)
  assert.equal(deleted.success, true)
  assert.equal(deleted.directoryDeleted, true)
  assert.equal(deleted.databaseRestored, false)
  assert.equal(fs.existsSync(createdB.projectPath), false)
  const recentAfterDelete = await ok(client, 'project:recent-list')
  assert.ok(!recentAfterDelete.some((item) => item.path === createdB.projectPath))
  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: null, dbReady: true })

  // Reopen A via recent path → new lease, data intact.
  const reopenedA = await ok(client, 'project:open', ppA, 'req-open-A2')
  assert.equal(reopenedA.success, true)
  assert.notEqual(reopenedA.project.sessionLease, ctxA.leaseId)
  const ctxA2 = { projectId: reopenedA.project.id, leaseId: reopenedA.project.sessionLease, projectPath: reopenedA.project.path }
  state.ctxA2 = ctxA2
  assert.equal((await ok(client, 'db:project-core-get', ppA, ctxA2)).projectName, '上游作品·甲（改名）')
  assert.equal((await ok(client, 'db:character-get-all', ppA, ctxA2)).length, 1)
  assert.equal((await ok(client, 'db:draft-get-full', 1, ppA, ctxA2)).content.includes('雪停时'), true)
  assert.equal((await ok(client, 'db:review-get-latest', 1, ppA, ctxA2)).content, '审阅意见：开篇节奏可以再快一点。')
  assert.equal((await ok(client, 'db:blueprint-get-all', ppA, ctxA2)).length, 2)
  assert.equal((await ok(client, 'fs:read-json', path.join(ppA, 'notes', 'state.json'), ppA, ctxA2)).data.中文, '书童')

  // recent-remove for a non-existent path is an idempotent success.
  assert.deepEqual(await ok(client, 'project:recent-remove', path.join(dataDir, 'no-such-project')), { success: true })

  // host:dialog-queue (new P2-5a test-adapter) feeds the same preset queue used by runtime.queueDialogResult.
  const queued = await ok(client, 'host:dialog-queue', { kind: 'pickFiles', value: ['/queued/from-channel.txt'] })
  assert.deepEqual(queued, { success: true, kind: 'pickFiles' })
  assert.deepEqual(await ok(client, 'host:dialog-probe', { kind: 'open' }), { canceled: false, filePaths: ['/queued/from-channel.txt'] })
  const badQueue = await rejected(client, 'host:dialog-queue', { kind: 'not-a-dialog-kind', value: 1 })
  assert.ok(badQueue.message)

  // Unknown channel stays UNKNOWN_CHANNEL while new channels exist.
  const unknown = await rejected(client, 'db:not-a-real-channel')
  assert.equal(unknown.code, 'UNKNOWN_CHANNEL')
})

test('db:close (with session context) closes the DB and invalidates the session; close() leaves no handles or errors', async () => {
  const ppA = state.projectPath
  const ctxA2 = state.ctxA2
  assert.deepEqual(await ok(client, 'db:close', ppA, ctxA2), { success: true })
  assert.equal(runtime.getDiagnostics().project.open, false)
  assert.deepEqual(await ok(client, 'project:get-runtime-context'), { activeProjectPath: null, dbReady: true })
  const stale = await rejected(client, 'db:project-core-get', ppA, ctxA2)
  assert.equal(stale.code, 'PROJECT_SESSION_STALE')

  await runtime.close()
  const diag = runtime.getDiagnostics()
  assert.equal(runtime.closed, true)
  assert.equal(diag.project.open, false)
  assert.equal(diag.windowCount, 0)
  assert.equal(diag.slowCallLogInstalled, false)
  assert.deepEqual(diag.hostErrors, [])
  assert.deepEqual(diag.transportErrors, [])
  assert.equal(diag.channels.total, 0)
})

test('restart on same dataDir: recent list persisted, project:open from recent restores DB/session, unsaved-edits readable from new sender, fallback dialogs canceled', async () => {
  const ppA = state.projectPath
  const previousLease = state.ctxA2.leaseId
  runtime2 = createHostRuntime({ dataDir, consoleWarnings: false })
  client2 = createRendererClient(runtime2)
  const info = await runtime2.start()
  assert.equal(info.channels.total, 328)
  assert.equal(info.globalGeneration, runtime.getDiagnostics().globalGeneration)

  // No hooks, no presets → canceled fallback.
  assert.deepEqual(await ok(client2, 'host:dialog-probe', { kind: 'directory' }), { canceled: true, filePaths: [] })
  assert.deepEqual(await ok(client2, 'host:dialog-probe', { kind: 'open' }), { canceled: true, filePaths: [] })

  // No project open after restart.
  assert.deepEqual(await ok(client2, 'project:get-runtime-context'), { activeProjectPath: null, dbReady: true })

  // Recent list came from persisted VELA_HOME/recent-projects.json.
  const recent = await ok(client2, 'project:recent-list')
  const entry = recent.find((item) => item.path === ppA)
  assert.ok(entry, 'recent project should survive restart')
  assert.equal(entry.name, '上游作品·甲（改名）')
  assert.equal(entry.projectId, state.createdA.projectId)

  // Unsaved edits written by the previous runtime's sender are readable from the new sender.
  const unsaved = await ok(client2, 'unsaved-edits:read', state.createdA.projectId)
  assert.deepEqual(unsaved, UNSAVED_EDITS)

  // Open A via recent path (string target) → new lease, DB data persisted in SQLite.
  const reopened = await ok(client2, 'project:open', ppA, 'req-open-A3')
  assert.equal(reopened.success, true)
  assert.equal(reopened.project.id, state.createdA.projectId)
  assert.notEqual(reopened.project.sessionLease, previousLease)
  const ctx = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path }

  const core = await ok(client2, 'db:project-core-get', ppA, ctx)
  assert.equal(core.projectName, '上游作品·甲（改名）')
  assert.equal(core.genre, '仙侠')
  assert.equal(core.totalChapters, 90)
  assert.equal(core.coreOutline, '二次更新大纲')
  assert.equal((await ok(client2, 'db:draft-get-full', 1, ppA, ctx)).content.includes('雪停时'), true)
  assert.equal((await ok(client2, 'db:review-get-latest', 1, ppA, ctx)).content, '审阅意见：开篇节奏可以再快一点。')
  assert.deepEqual((await ok(client2, 'db:blueprint-get-all', ppA, ctx)).map((item) => item.chapterNumber), [1, 2])
  assert.equal((await ok(client2, 'db:character-get-all', ppA, ctx)).length, 1)
  const overview = await ok(client2, 'project:overview-current', ctx)
  assert.equal(overview.state, 'ready')
  assert.equal((await ok(client2, 'fs:read-file', path.join(ppA, 'notes', 'a.txt'), ppA, ctx)).content, '你好，书童 🖋️')

  // set-aside renames the unsaved-edits file to *.bad.
  await ok(client2, 'unsaved-edits:set-aside', state.createdA.projectId)
  const editsDir = path.join(runtime2.getPaths().velaHome, 'unsaved-edits')
  const names = fs.readdirSync(editsDir)
  assert.ok(names.some((name) => name.startsWith(`${state.createdA.projectId}.json.`) && name.endsWith('.bad')))
  assert.ok(!names.includes(`${state.createdA.projectId}.json`))

  await ok(client2, 'db:close', ppA, ctx)
  assert.equal(runtime2.getDiagnostics().project.open, false)
  await runtime2.close()
  const diag2 = runtime2.getDiagnostics()
  assert.deepEqual(diag2.hostErrors, [])
  assert.deepEqual(diag2.transportErrors, [])
  assert.equal(diag2.channels.total, 0)
})
