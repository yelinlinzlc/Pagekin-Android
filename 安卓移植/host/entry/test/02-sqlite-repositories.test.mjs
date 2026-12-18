import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import Database from '../node_modules/better-sqlite3/index.mjs'
import {
  createHostRuntime,
  createRendererClient,
  makeTempDataDir,
  rmDir,
  distBundle,
} from '../scripts/test-helpers.mjs'

const dataDir = makeTempDataDir('pagekin-host-t02-')
const projectName = '雪中悍刀行·测试'
let runtime
let client
let project
let projectPath
let databasePath
let draft1Id
let draft2Id
let runtime2

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  try { if (runtime2 && !runtime2.closed) await runtime2.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

test('createProject runs upstream project-access + createProjectDatabase + initProjectDatabase (migration 0→13) with real shims', async () => {
  runtime = createHostRuntime({ dataDir, consoleWarnings: false })
  client = createRendererClient(runtime)
  const info = await runtime.start()
  assert.equal(info.blockedCode, null)

  const result = await client.invoke('host:create-project', {
    name: projectName,
    genre: '武侠',
    targetAudience: '大众',
    writingLanguage: 'zh-CN',
  })
  project = result
  projectPath = result.projectPath
  databasePath = result.databasePath

  assert.equal(result.success, true)
  assert.match(result.projectId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.equal(result.projectPath, path.join(dataDir, 'projects', projectName))
  assert.equal(result.databasePath, path.join(result.projectPath, '.ai-novel', 'project.db'))
  assert.ok(fs.existsSync(result.databasePath))
  assert.ok(fs.existsSync(path.join(result.projectPath, '.ai-novel', 'project.json')))
  assert.ok(fs.statSync(path.join(result.projectPath, '.ai-novel', 'prompts')).isDirectory())
  assert.deepEqual(result.admission, { sealedRootCount: 0 })
  assert.ok(result.timings.createDatabaseMs > 0)
  assert.ok(result.timings.initDatabaseMs >= 0)
  assert.ok(result.timings.totalMs >= result.timings.createDatabaseMs)

  // Real canonical manifest format from src/shared/project-format.ts.
  const manifest = JSON.parse(fs.readFileSync(path.join(result.projectPath, '.ai-novel', 'project.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.kind, 'ai-novel-project')
  assert.equal(manifest.storageFormat, 'ai-novel')
  assert.equal(manifest.storageVersion, 1)
  assert.equal(manifest.projectId, result.projectId)
  assert.ok(Number.isFinite(Date.parse(manifest.createdAt)))

  const diag = runtime.getDiagnostics()
  assert.equal(diag.project.open, true)
  assert.equal(diag.project.projectId, result.projectId)
  assert.equal(diag.project.projectPath, result.projectPath)
  assert.equal(diag.project.schemaVersion, 13)
  assert.equal(diag.project.userVersion, 13)
  assert.equal(diag.project.tableCount, 55)
  assert.equal(diag.project.journalMode, 'wal')
  assert.equal(diag.timings.lastProjectCreateMs, result.timings.totalMs)
  assert.equal(diag.timings.lastProjectMigrationMs, result.timings.createDatabaseMs)
  assert.equal(diag.timings.lastProjectInitMs, result.timings.initDatabaseMs)
  console.log(`[02] project create total=${result.timings.totalMs}ms migration(createProjectDatabase)=${result.timings.createDatabaseMs}ms init(initProjectDatabase)=${result.timings.initDatabaseMs}ms`)

  // `createRequire(import.meta.url)('better-sqlite3')` inside the bundle must resolve to our shim + host/sqlite adapter,
  // never to Pagekin's desktop better-sqlite3 native package.
  const bundleRequire = createRequire(pathToFileURL(distBundle))
  assert.ok(bundleRequire.resolve('better-sqlite3').replace(/\\/g, '/').toLowerCase().endsWith('/host/entry/node_modules/better-sqlite3/index.cjs'))
  assert.ok(bundleRequire.resolve('electron').replace(/\\/g, '/').toLowerCase().endsWith('/host/entry/node_modules/electron/index.cjs'))
  const loaded = Object.keys(bundleRequire.cache).map((key) => key.replace(/\\/g, '/').toLowerCase())
  assert.ok(loaded.some((key) => key.endsWith('/host/entry/node_modules/better-sqlite3/index.cjs')), 'better-sqlite3 shim not loaded via createRequire')
  assert.ok(loaded.some((key) => key.endsWith('/host/sqlite/dist/index.cjs')), 'host/sqlite CJS adapter not loaded via createRequire')
  assert.ok(!loaded.some((key) => key.includes('/pagekin/node_modules/better-sqlite3/')), 'desktop better-sqlite3 must not be loaded')
})

test('host:db-info reaches CURRENT_DESKTOP_SCHEMA_VERSION with user_version=13, 55 tables, WAL, generation_runs', async () => {
  const info = await client.invoke('host:db-info')
  assert.equal(info.schemaVersion, 13)
  assert.equal(info.userVersion, 13)
  assert.equal(info.schemaCurrent, true)
  assert.equal(info.tableCount, 55)
  assert.equal(info.viewCount, 4)
  assert.equal(info.hasGenerationRuns, true)
  assert.equal(info.hasProjectCore, true)
  assert.equal(info.hasDrafts, true)
  assert.equal(info.hasDraftsView, true)
  assert.equal(info.hasContents, true)
  assert.equal(info.journalMode.toLowerCase(), 'wal')
  assert.equal(info.integrity, 'ok')
  assert.equal(info.foreignKeyCheckCount, 0)
  assert.equal(info.currentProjectPath, projectPath)
  for (const table of ['generation_runs', 'project_core', 'drafts_all', 'contents', 'import_runs', 'characters', 'blueprints', 'llm_calls']) {
    assert.ok(info.tables.includes(table), `missing table ${table}`)
  }
  assert.ok(info.views.includes('drafts'))
})

test('real ProjectCoreRepository init/update/get via ipc:invoke', async () => {
  const initial = await client.invoke('host:project-core-get')
  assert.equal(initial.projectName, projectName)
  assert.equal(initial.genre, '武侠')
  assert.equal(initial.targetAudience, '大众')
  assert.equal(initial.totalChapters, 100)
  assert.equal(initial.wordsPerChapter, 3000)
  assert.equal(initial.writingLanguage, 'zh-CN')
  assert.equal(initial.creativeStrategy, 'auto')
  assert.equal(initial.narrativeThreadDormantChapterThreshold, 3)
  assert.equal(initial.charactersArch, '')

  const updated = await client.invoke('host:project-core-update', {
    writingStyle: '冷峻紧凑，白描为主',
    coreOutline: '少年在雪夜拾得旧铜镜，卷入江湖旧案。',
    synopsis: '一枚铜镜牵出二十年前的旧案。',
    goldenFinger: '能看见物件上残留的旧影。',
    totalChapters: 120,
    wordsPerChapter: 2800,
    narrativeThreadDormantChapterThreshold: 5,
  })
  assert.equal(updated.writingStyle, '冷峻紧凑，白描为主')
  assert.equal(updated.coreOutline, '少年在雪夜拾得旧铜镜，卷入江湖旧案。')
  assert.equal(updated.synopsis, '一枚铜镜牵出二十年前的旧案。')
  assert.equal(updated.totalChapters, 120)
  assert.equal(updated.wordsPerChapter, 2800)
  assert.equal(updated.narrativeThreadDormantChapterThreshold, 5)
  const reread = await client.invoke('host:project-core-get')
  assert.deepEqual(reread, updated)

  // Upstream read-only guard: charactersArch may not be updated.
  const rejected = await client.invokeEnvelope('host:project-core-update', { charactersArch: 'evil' })
  assert.equal(rejected.error.message, 'IPC_HANDLER_FAILED')
  const reread2 = await client.invoke('host:project-core-get')
  assert.equal(reread2.charactersArch, '')
  assert.equal(reread2.writingStyle, '冷峻紧凑，白描为主')
})

test('real DraftRepository create/get/list/update-content via ipc:invoke', async () => {
  const content1 = '第一章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。'
  const created1 = await client.invoke('host:draft-create', {
    chapterNumber: 1,
    source: 'write',
    content: content1,
    wordCount: Array.from(content1).length,
  })
  draft1Id = created1.id
  assert.equal(typeof draft1Id, 'number')
  assert.equal(created1.draft.id, draft1Id)
  assert.equal(created1.draft.chapterNumber, 1)
  assert.equal(created1.draft.version, 1)
  assert.equal(created1.draft.content, content1)
  assert.equal(created1.draft.wordCount, Array.from(content1).length)
  assert.deepEqual(created1.draft.sourceDependencies, [])
  assert.equal(created1.draft.dependenciesStale, false)

  const content2 = '第一章 雪夜归人（重写）\n\n风雪更急，铜镜微凉。'
  const created2 = await client.invoke('host:draft-create', {
    chapterNumber: 1,
    source: 'rewrite',
    content: content2,
    wordCount: Array.from(content2).length,
  })
  draft2Id = created2.id
  assert.equal(created2.draft.chapterNumber, 1)
  assert.equal(created2.draft.version, 2)
  assert.equal(created2.draft.source, 'rewrite')

  const full = await client.invoke('host:draft-get', draft1Id)
  assert.equal(full.id, draft1Id)
  assert.equal(full.content, content1)

  const all = await client.invoke('host:draft-list')
  assert.ok(Array.isArray(all))
  assert.ok(all.some((draft) => draft.id === draft1Id))
  assert.ok(all.some((draft) => draft.id === draft2Id))
  assert.ok(all.every((draft) => typeof draft.content === 'undefined'), 'listAll returns meta without content')

  const revised = '第一章 雪夜归人（修订）\n\n雪停时，铜镜里多了一道影子。'
  const updated = await client.invoke('host:draft-update-content', draft1Id, revised, Array.from(revised).length)
  assert.equal(updated.id, draft1Id)
  assert.equal(updated.content, revised)
  assert.equal(updated.wordCount, Array.from(revised).length)

  // Unregistered error messages are sanitized by upstream handle() to IPC_HANDLER_FAILED.
  const missing = await client.invokeEnvelope('host:draft-get', 999999)
  assert.equal(missing.error.message, 'IPC_HANDLER_FAILED')
  assert.equal(missing.error.code, 'HANDLER_ERROR')

  const invalid = await client.invokeEnvelope('host:draft-create', { chapterNumber: 0, content: 'x' })
  assert.equal(invalid.error.message, 'IPC_HANDLER_FAILED')
})

test('close releases DB; data persists after close and reopens through host:project-open in a new runtime', async () => {
  await runtime.close()
  assert.equal(runtime.closed, true)
  const closedDiag = runtime.getDiagnostics()
  assert.equal(closedDiag.project.open, false)
  assert.equal(closedDiag.windowCount, 0)
  assert.equal(closedDiag.slowCallLogInstalled, false)

  // Direct read with the host SQLite adapter (CJS/ESM dist) after close.
  const reader = new Database(databasePath, { readonly: true, fileMustExist: true })
  try {
    assert.equal(Number(reader.pragma('user_version', { simple: true })), 13)
    assert.equal(String(reader.pragma('integrity_check', { simple: true })), 'ok')
    const table = reader.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'generation_runs'").get()
    assert.ok(table)
    const core = reader.prepare('SELECT project_name, writing_style, total_chapters FROM project_core WHERE id = ?').get('main')
    assert.equal(core.project_name, projectName)
    assert.equal(core.writing_style, '冷峻紧凑，白描为主')
    assert.equal(core.total_chapters, 120)
    const draft = reader.prepare('SELECT d.id, c.body, d.version FROM drafts_all d JOIN contents c ON c.id = d.content_id WHERE d.id = ?').get(draft1Id)
    assert.equal(draft.id, draft1Id)
    assert.equal(draft.version, 1)
    assert.ok(draft.body.includes('雪停时'))
    assert.equal(Number(reader.prepare('SELECT COUNT(*) AS c FROM drafts_all WHERE chapter_number = 1').get().c), 2)
  } finally {
    reader.close()
  }

  // New runtime on the same dataDir (same global generation) reopens the project via real initProjectDatabase.
  runtime2 = createHostRuntime({ dataDir, consoleWarnings: false })
  try {
    const client2 = createRendererClient(runtime2)
    const info2 = await runtime2.start()
    assert.equal(info2.globalGeneration, runtime.getDiagnostics().globalGeneration)
    assert.equal(await client2.invoke('host:project-core-get'), null)

    const notOpen = await client2.invokeEnvelope('host:db-info')
    assert.equal(notOpen.error.message, 'PROJECT_NOT_OPEN')

    const opened = await client2.invoke('host:open-project', projectPath)
    assert.equal(opened.success, true)
    assert.equal(opened.projectId, project.projectId)
    assert.equal(opened.projectPath, projectPath)
    assert.ok(opened.timingMs > 0)

    const core = await client2.invoke('host:project-core-get')
    assert.equal(core.projectName, projectName)
    assert.equal(core.writingStyle, '冷峻紧凑，白描为主')
    assert.equal(core.synopsis, '一枚铜镜牵出二十年前的旧案。')
    assert.equal(core.genre, '武侠')

    const draft = await client2.invoke('host:draft-get', draft1Id)
    assert.ok(draft.content.includes('雪停时'))
    const draft2 = await client2.invoke('host:draft-get', draft2Id)
    assert.equal(draft2.version, 2)
    assert.ok(draft2.content.includes('重写'))

    const dbInfo = await client2.invoke('host:db-info')
    assert.equal(dbInfo.userVersion, 13)
    assert.equal(dbInfo.tableCount, 55)
    assert.equal(dbInfo.currentProjectPath, projectPath)

    const badOpen = await client2.invokeEnvelope('host:open-project', path.join(dataDir, 'does-not-exist'))
    assert.ok(badOpen.error)
    assert.equal(typeof badOpen.error.code, 'string')

    // Close project through channel, DB file remains readable.
    await client2.invoke('host:close-project')
    assert.equal(runtime2.getDiagnostics().project.open, false)
    const again = new Database(databasePath, { readonly: true, fileMustExist: true })
    try {
      assert.equal(Number(again.pragma('user_version', { simple: true })), 13)
    } finally {
      again.close()
    }
  } finally {
    await runtime2.close()
  }
})
