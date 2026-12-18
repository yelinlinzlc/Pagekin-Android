import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadDatabase, loadKnowledge, useTempDb,
} from './support/helpers.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()
const { createSqliteKnowledgeStore } = kb

// Every text contains the shared query word 渡口 so both paths would match if not filtered.
// All vectors are identical so ranking ties are broken deterministically; filters are asserted as sets.
const embedder = {
  modelFingerprint: 'test|timeline|flat',
  distanceMetric: 'l2',
  dimension: 2,
  embed: async (texts) => texts.map(() => [1, 0]),
}

async function buildFixture(t) {
  const ctx = useTempDb(t, 'timeline')
  const db = new Database(ctx.file)
  ctx.db = db
  const store = createSqliteKnowledgeStore({ db, embedder })
  ctx.store = store
  const add = async (type, fileName, marker, extra = {}) => {
    const result = await store.importText({ text: `${marker} 渡口的旧船。`, fileName, sourceType: type, materialRole: type === 'finalized' ? 'finalized-chapter' : type === 'planning' ? 'author-material' : undefined, ...extra })
    assert.equal(result.success, true)
    return result.docId
  }
  const ids = {
    ch1: await add('finalized', '第1章 甲.txt', 'MARK_CH1', { chapterNumber: 1 }),
    ch2: await add('finalized', '第2章 乙.txt', 'MARK_CH2', { chapterNumber: 2 }),
    ch3: await add('finalized', '第3章 丙.txt', 'MARK_CH3', { chapterNumber: 3 }),
    ch4: await add('finalized', '第4章 丁.txt', 'MARK_CH4', { chapterNumber: 4 }),
    noChapter: await add('finalized', '终章 无章号.txt', 'MARK_FINAL_NOC'),
    plan: await add('planning', '设定.md', 'MARK_PLAN', { chapterNumber: 5 }),
    ref: await add('reference', '参考.md', 'MARK_REF', { chapterNumber: 1 }),
  }
  const split = await store.importReferenceText({ text: 'MARK_SPLIT 渡口的旧船。', fileName: '第2章 拆书 正文.md', stableKey: 'split:book:2' })
  ids.split = split.docId
  ids.legacy = 'linked-legacy'
  await store.addChunks(ids.legacy, 'legacy.txt', ['MARK_LEGACY 渡口的旧船。'], {
    embedding: { vectors: [[1, 0]], embeddingSpace: { modelFingerprint: 'test|timeline|flat', distanceMetric: 'l2' } },
    corpusKind: 'unknown',
  })
  return { ctx, store, ids }
}

const markers = (hits) => hits.map(hit => hit.text.split(' ')[0]).sort()

test('timeline isolation: beforeChapter N excludes finalized chapters >= N and unknown-chapter finals on both paths', async (t) => {
  const { store, ids } = await buildFixture(t)

  for (const mode of ['vector', 'fts', 'hybrid']) {
    const hits = await store.search('渡口', { topK: 50, mode, filters: { beforeChapter: 3 } })
    assert.deepEqual(markers(hits), ['MARK_CH1', 'MARK_CH2', 'MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'], `mode=${mode}`)
    assert.ok(hits.every(hit => hit.score > 0 || hit.score === 0.5))
  }
  // searchKnowledgeFTS with the same filter is isolated too
  const fts = await store.searchKnowledgeFTS('渡口', { topK: 50, filters: { beforeChapter: 3 } })
  assert.deepEqual(markers(fts), ['MARK_CH1', 'MARK_CH2', 'MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'])

  // beforeChapter 1: no finalized chapter is earlier than chapter 1; others remain
  assert.deepEqual(markers(await store.search('渡口', { topK: 50, mode: 'vector', filters: { beforeChapter: 1 } })), ['MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'])
  // beforeChapter 5: chapters 1..4 allowed, unknown-chapter finalized doc still excluded
  assert.deepEqual(markers(await store.search('渡口', { topK: 50, mode: 'vector', filters: { beforeChapter: 5 } })), ['MARK_CH1', 'MARK_CH2', 'MARK_CH3', 'MARK_CH4', 'MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'])
  assert.ok(ids.noChapter)
})

test('upstream lane semantics: lanes author/history with beforeChapter drops references and maps earlier finals to history', async (t) => {
  const { store } = await buildFixture(t)
  for (const mode of ['vector', 'fts']) {
    const hits = await store.search('渡口', { topK: 50, mode, filters: { beforeChapter: 3, lanes: ['author', 'history'] } })
    assert.deepEqual(markers(hits), ['MARK_CH1', 'MARK_CH2', 'MARK_LEGACY', 'MARK_PLAN'], `mode=${mode}`)
    const authorOnly = await store.search('渡口', { topK: 50, mode, filters: { beforeChapter: 3, lanes: ['author'] } })
    assert.deepEqual(markers(authorOnly), ['MARK_LEGACY', 'MARK_PLAN'], `mode=${mode}`)
    const historyOnly = await store.search('渡口', { topK: 50, mode, filters: { beforeChapter: 3, lanes: ['history'] } })
    assert.deepEqual(markers(historyOnly), ['MARK_CH1', 'MARK_CH2'], `mode=${mode}`)
  }
  // chapterNumber alias works for lanes
  const viaChapterNumber = await store.search('渡口', { topK: 50, mode: 'vector', filters: { chapterNumber: 3, lanes: ['author', 'history'] } })
  assert.deepEqual(markers(viaChapterNumber), ['MARK_CH1', 'MARK_CH2', 'MARK_LEGACY', 'MARK_PLAN'])
  // lanes without any chapter number is rejected explicitly
  await assert.rejects(() => store.search('渡口', { filters: { lanes: ['author'] } }), /KNOWLEDGE_TIMELINE_CHAPTER_REQUIRED/)
})

test('linkedChapters map overrides stored chapterNumber and enables legacy linked docs (upstream knowledgeLaneOf)', async (t) => {
  const { store, ids } = await buildFixture(t)
  // ch1 claims stored chapter 1 but is linked to chapter 5 -> excluded for beforeChapter 3
  // ch3 stored chapter 3 but linked to chapter 1 -> enters history
  // legacy doc (no materialRole) linked to chapter 2 -> finalized-chapter role, history
  // other finalized docs are absent from the map -> excluded (chapter unknown)
  const linkedChapters = new Map([
    [ids.ch1, 5],
    [ids.ch3, 1],
    [ids.legacy, 2],
    [ids.plan, 9], // materialRole author-material wins: still author lane
  ])
  const hits = await store.search('渡口', { topK: 50, mode: 'vector', filters: { beforeChapter: 3, lanes: ['author', 'history'], linkedChapters } })
  assert.deepEqual(markers(hits), ['MARK_CH3', 'MARK_LEGACY', 'MARK_PLAN'])

  // without lanes, beforeChapter + linkedChapters restricts only finalized-chapter docs
  const timeline = await store.search('渡口', { topK: 50, mode: 'vector', filters: { beforeChapter: 3, linkedChapters } })
  assert.deepEqual(markers(timeline), ['MARK_CH3', 'MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'])

  // plain object form is accepted too
  const objectForm = await store.search('渡口', { topK: 50, mode: 'fts', filters: { beforeChapter: 3, lanes: ['history'], linkedChapters: { [ids.ch2]: 2, [ids.ch4]: 4 } } })
  assert.deepEqual(markers(objectForm), ['MARK_CH2'])

  // listDocuments supports the same filters
  const docs = await store.listDocuments({ beforeChapter: 3, lanes: ['history'], linkedChapters })
  assert.deepEqual(docs.map(doc => doc.id).sort(), [ids.ch3, ids.legacy].sort())
})

test('filter dimensions: sourceTypes, corpus kinds, materialRoles, roles, documentIds/excludeDocumentIds', async (t) => {
  const { store, ids } = await buildFixture(t)
  const query = (filters, extra = {}) => store.search('渡口', { topK: 50, mode: 'vector', filters, ...extra })
  const fts = (filters, extra = {}) => store.searchKnowledgeFTS('渡口', { topK: 50, filters, ...extra })

  assert.deepEqual(markers(await query({ sourceTypes: ['finalized'] })), ['MARK_CH1', 'MARK_CH2', 'MARK_CH3', 'MARK_CH4', 'MARK_FINAL_NOC'])
  assert.deepEqual(markers(await query({ sourceTypes: ['finalized'], beforeChapter: 3 })), ['MARK_CH1', 'MARK_CH2'])
  assert.deepEqual(markers(await query({ sourceTypes: ['reference', 'split'] })), ['MARK_REF', 'MARK_SPLIT'])
  const withoutReference = ['MARK_CH1', 'MARK_CH2', 'MARK_CH3', 'MARK_CH4', 'MARK_FINAL_NOC', 'MARK_LEGACY', 'MARK_PLAN']
  assert.deepEqual(markers(await query({ excludeSourceTypes: ['reference', 'split'] })), withoutReference)
  assert.deepEqual(markers(await query({ excludeCorpusKinds: ['reference'] })), withoutReference)
  assert.deepEqual(markers(await query({}, { excludedCorpusKinds: ['reference'] })), withoutReference)
  assert.deepEqual(markers(await fts({ excludeCorpusKinds: ['reference'] })), withoutReference)
  assert.deepEqual(markers(await query({ materialRoles: ['finalized-chapter'] })), ['MARK_CH1', 'MARK_CH2', 'MARK_CH3', 'MARK_CH4', 'MARK_FINAL_NOC'])
  // NULL material_role covers legacy chunks and reference/split documents
  assert.deepEqual(markers(await query({ materialRoles: [null] })), ['MARK_LEGACY', 'MARK_REF', 'MARK_SPLIT'])
  assert.deepEqual(markers(await query({ roles: ['reference'] })), ['MARK_REF', 'MARK_SPLIT'])
  assert.deepEqual(markers(await query({ roles: ['author-material'] })), ['MARK_LEGACY', 'MARK_PLAN'])
  assert.deepEqual(markers(await query({ documentIds: [ids.ch2, ids.ref] })), ['MARK_CH2', 'MARK_REF'])
  assert.deepEqual(markers(await query({ excludeDocumentIds: [ids.ch1, ids.ch2, ids.ch3, ids.ch4] })), ['MARK_FINAL_NOC', 'MARK_LEGACY', 'MARK_PLAN', 'MARK_REF', 'MARK_SPLIT'])
  // empty inclusion list means no results; empty exclusion list means no restriction
  assert.deepEqual(await query({ sourceTypes: [] }), [])
  assert.deepEqual(await fts({ documentIds: [] }), [])
  assert.equal((await query({ excludeDocumentIds: [] })).length, 9)
  // combined with corpus exclusion from the upstream argument
  assert.deepEqual(markers(await query({ sourceTypes: ['finalized'], beforeChapter: 4 }, { excludedCorpusKinds: ['reference'] })), ['MARK_CH1', 'MARK_CH2', 'MARK_CH3'])
})

test('stale copies are excluded from vector, FTS and hybrid searches', async (t) => {
  const { store, ids } = await buildFixture(t)
  const copy = await store.readDocumentCopy(ids.ch1)
  const saved = await store.saveDocumentCopy(ids.ch1, '   ', copy.contentHash, {})
  assert.equal(saved.copy.indexStatus, 'stale')
  for (const mode of ['vector', 'fts', 'hybrid']) {
    const hits = await store.search('渡口', { topK: 50, mode, filters: { sourceTypes: ['finalized'], beforeChapter: 2 } })
    assert.deepEqual(hits, [], `stale doc must disappear in mode=${mode}`)
  }
  const hits = await store.search('渡口', { topK: 50, mode: 'vector', filters: { sourceTypes: ['finalized'], beforeChapter: 3 } })
  assert.deepEqual(markers(hits), ['MARK_CH2'])
})
