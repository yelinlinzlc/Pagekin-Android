import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  loadDatabase, loadKnowledge, useTempDb, tableNames, axisEmbedder,
} from './support/helpers.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()
const { createSqliteKnowledgeStore, KB_TABLES, KB_META_KEYS, sha256Hex, KNOWLEDGE_COPY_MARKER } = kb

function open(ctx, options = {}) {
  const db = new Database(ctx.file)
  ctx.db = db
  const store = createSqliteKnowledgeStore({ db, ...options })
  ctx.store = store
  return { db, store }
}

function close(ctx) {
  try { ctx.store?.close() } catch { /* ignore */ }
  try { ctx.db?.close() } catch { /* ignore */ }
  ctx.store = null
  ctx.db = null
}

test('schema: creates only kb_ tables, stores meta defaults, and survives reopen', async (t) => {
  const ctx = useTempDb(t, 'schema')
  let { db, store } = open(ctx, { now: () => '2026-12-18T00:00:00.000Z' })
  store.ensureSchema()
  assert.deepEqual(tableNames(db), [...KB_TABLES].sort())
  const meta = Object.fromEntries(db.prepare('SELECT key, value FROM kb_meta').all().map(row => [row.key, row.value]))
  assert.equal(meta[KB_META_KEYS.schemaVersion], '1')
  assert.equal(meta[KB_META_KEYS.indexVersion], '0')
  assert.equal(meta[KB_META_KEYS.activeGeneration], '')
  const imported = await store.importText({
    text: '海岬上有一座灯塔。',
    fileName: '地点.txt',
    title: '地点设定',
    sourceType: 'planning',
    chapterNumber: 2,
    sourceRef: 'ref-001',
  })
  assert.equal(imported.success, true)
  assert.equal(imported.chunkCount, 1)
  close(ctx)

  ;({ db, store } = open(ctx))
  const docs = await store.listDocuments()
  assert.equal(docs.length, 1)
  assert.equal(docs[0].id, imported.docId)
  assert.equal(docs[0].title, '地点设定')
  assert.equal(docs[0].sourceType, 'planning')
  assert.equal(docs[0].materialRole, 'author-material')
  assert.equal(docs[0].corpusKind, 'project-knowledge')
  assert.equal(docs[0].chapterNumber, 2)
  assert.equal(docs[0].sourceRef, 'ref-001')
  assert.equal(docs[0].filePath, `${KNOWLEDGE_COPY_MARKER}${imported.docId}`)
  assert.equal(docs[0].copyIndexStatus, 'current')
  assert.equal(docs[0].stale, false)
  const copy = await store.readDocumentCopy(imported.docId)
  assert.equal(copy.available, true)
  assert.equal(copy.content, '海岬上有一座灯塔。')
  assert.equal(copy.indexStatus, 'current')
  assert.equal(copy.contentHash, sha256Hex('海岬上有一座灯塔。'))
})

test('importText: chunks like upstream chunkText, stores title/chapter/source metadata, lists and stats', async (t) => {
  const ctx = useTempDb(t, 'import')
  const { store } = open(ctx, { embedder: axisEmbedder({ chunkSize: 60, chunkOverlap: 5, fingerprint: 'test|fake|chunk' }) })
  const paragraph = (index) => `第${index}段：海岬上有一座灯塔，夜航的船都靠它辨认方向。`
  const longText = Array.from({ length: 6 }, (_, index) => paragraph(index + 1)).join('\n\n')
  const imported = await store.importText({
    text: longText,
    fileName: '第3章 夜航 正文.md',
    title: '夜航',
    sourceType: 'finalized',
    docId: 'doc-final-3',
  })
  assert.equal(imported.success, true)
  assert.equal(imported.docId, 'doc-final-3')
  assert.ok(imported.chunkCount > 1, 'long text must split into multiple chunks')
  assert.equal(imported.replaced, undefined)

  const chunks = await store.getChunks('doc-final-3')
  assert.equal(chunks.length, imported.chunkCount)
  chunks.forEach((chunk, index) => {
    assert.equal(chunk.ordinal, index)
    assert.ok(chunk.text.length > 0)
    assert.ok(chunk.charCount > 0)
    assert.ok(chunk.tokenEstimate > 0)
    assert.equal(chunk.embeddingModel, 'test|fake|chunk')
    assert.equal(chunk.dim, 4)
    assert.equal(chunk.vectorState, 'embedded')
  })
  const joined = chunks.map(chunk => chunk.text).join('\n')
  assert.ok(joined.includes('第1段') && joined.includes('第6段'))

  const docs = await store.listDocuments()
  assert.equal(docs.length, 1)
  assert.equal(docs[0].sourceType, 'finalized')
  assert.equal(docs[0].materialRole, 'finalized-chapter')
  assert.equal(docs[0].chapterNumber, 3)
  assert.equal(docs[0].chapterTitle, '夜航')
  assert.equal(docs[0].revision, 1)
  assert.equal(docs[0].chunkCount, chunks.length)
  assert.equal(docs[0].contentHash, sha256Hex(longText))

  const stats = await store.getKnowledgeStats()
  assert.equal(stats.documentCount, 1)
  assert.equal(stats.totalChunks, chunks.length)
  assert.equal(stats.vectorDimension, 4)
  assert.equal(stats.embeddedChunks, chunks.length)
  assert.equal(stats.vectorlessCount, 0)
  assert.equal(stats.activeGeneration, 1)
  assert.equal(stats.activeModelFingerprint, 'test|fake|chunk')

  const parsed = await store.importText({ text: '第二章正文。', fileName: '第2章 茶馆.txt', materialRole: 'finalized-chapter' })
  const parsedDoc = await store.getDocument(parsed.docId)
  assert.equal(parsedDoc.chapterNumber, 2)
  assert.equal(parsedDoc.chapterTitle, '茶馆')

  assert.deepEqual(await store.importText({ text: '   ', fileName: 'empty.txt' }), { success: false, error: 'KNOWLEDGE_BASE_TEXT_EMPTY' })
  assert.deepEqual(await store.addChunks('bad-chunks', 'bad.txt', []), { success: false, chunkCount: 0, error: 'KNOWLEDGE_BASE_CHUNKS_INVALID' })
  const badVector = await store.addChunks('bad-vector', 'bad.txt', ['a', 'b'], {
    embedding: { vectors: [[1, 0, 0, 0], [Number.NaN, 0, 0, 0]], embeddingSpace: { modelFingerprint: 'test|fake|chunk' } },
  })
  assert.deepEqual(badVector, { success: false, chunkCount: 0, error: 'EMBEDDING_RESPONSE_INVALID' })
  const wrongCount = await store.addChunks('bad-count', 'bad.txt', ['a', 'b'], {
    embedding: { vectors: [[1, 0, 0, 0]], embeddingSpace: { modelFingerprint: 'test|fake|chunk' } },
  })
  assert.deepEqual(wrongCount, { success: false, chunkCount: 0, error: 'EMBEDDING_RESPONSE_INVALID' })
  const duplicate = await store.addChunks('doc-final-3', 'dup.txt', ['dup'])
  assert.equal(duplicate.success, false)
  assert.equal(duplicate.error, 'KNOWLEDGE_DOCUMENT_EXISTS')
  assert.equal((await store.getChunks('doc-final-3')).length, chunks.length)
})

test('persistence: vectors, copies and active embedding space survive close/reopen', async (t) => {
  const ctx = useTempDb(t, 'persist')
  let { db, store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|persist' }) })
  const imported = await store.importText({ text: '海岬上有一座灯塔。', fileName: '地点.txt', materialRole: 'author-material' })
  const docId = imported.docId
  await store.importText({ text: '渡口开着一家茶馆。', fileName: '茶馆.txt', materialRole: 'finalized-chapter', chapterNumber: 2 })
  assert.equal((await store.search('夜航照明', { topK: 1 }))[0].text, '海岬上有一座灯塔。')
  assert.equal(store.getVectorCacheStats().cached, true)
  close(ctx)

  ;({ db, store } = open(ctx))
  const stats = await store.getKnowledgeStats()
  assert.equal(stats.documentCount, 2)
  assert.equal(stats.vectorDimension, 4)
  assert.equal(stats.activeGeneration, 1)
  const registry = store.getEmbeddingSpaces()
  assert.equal(registry.version, 1)
  assert.equal(registry.activeGeneration, 1)
  assert.equal(registry.spaces[0].status, 'active')
  assert.equal(registry.spaces[0].vectorDimension, 4)
  assert.equal(registry.spaces[0].modelFingerprint, 'test|fake|persist')

  const byVector = await store.search('ignored words', {
    topK: 1,
    queryVector: [1, 0.1, 0.1, 0.1],
    embeddingSpace: { modelFingerprint: 'test|fake|persist', distanceMetric: 'l2' },
    mode: 'vector',
  })
  assert.equal(byVector[0].text, '海岬上有一座灯塔。')
  assert.ok(byVector[0].score > 0.9)

  const chunks = await store.getChunks(docId)
  assert.equal(chunks[0].vectorState, 'embedded')
  const raw = db.prepare('SELECT embedding, dim, embedding_model, vector_state FROM kb_chunks WHERE id = ?').get(chunks[0].id)
  assert.equal(raw.dim, 4)
  assert.equal(raw.embedding.byteLength, 16)
  assert.deepEqual(Array.from(kb.decodeVector(raw.embedding, 4)).map(value => Math.round(value * 100) / 100), [1, 0.1, 0.1, 0.1])
  assert.equal((await store.searchKnowledgeFTS('茶馆', { topK: 5 }))[0].fileName, '茶馆.txt')
})

test('copies: hash checks, edit -> stale -> reindex, empty copy stays stale and is excluded from search', async (t) => {
  const ctx = useTempDb(t, 'copy')
  const { store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|copy' }) })
  const imported = await store.importText({ text: '海岬上有一座灯塔。', fileName: '地点.txt', materialRole: 'author-material' })
  const docId = imported.docId
  const before = await store.readDocumentCopy(docId)
  assert.equal(before.indexStatus, 'current')

  assert.deepEqual(await store.saveDocumentCopy(docId, '新内容', 'deadbeef', {}), { success: false, error: 'KNOWLEDGE_BASE_COPY_CHANGED' })
  assert.deepEqual(await store.readDocumentCopy('missing'), { available: false, indexStatus: 'unavailable' })
  assert.equal((await store.saveDocumentCopy('missing', 'x', 'y', {})).error, 'KNOWLEDGE_BASE_COPY_UNAVAILABLE')

  const saved = await store.saveDocumentCopy(docId, '渡口开着一家茶馆。', before.contentHash, {})
  assert.equal(saved.success, true)
  assert.equal(saved.copy.indexStatus, 'current')
  assert.equal(saved.copy.edited, true)
  assert.equal(saved.searchError, undefined)
  const doc = await store.getDocument(docId)
  assert.equal(doc.revision, 2)
  assert.equal(doc.chunkCount, 1)
  assert.equal((await store.searchKnowledgeFTS('灯塔', { topK: 5 })).length, 0)
  assert.equal((await store.searchKnowledgeFTS('茶馆', { topK: 5 }))[0].text, '渡口开着一家茶馆。')
  const chunks = await store.getChunks(docId)
  assert.equal(chunks[0].vectorState, 'pending')
  assert.deepEqual(await store.listStaleDocuments(), [])
  assert.deepEqual(await store.listStaleDocuments({ includeVectorStale: true }), [docId])
  const status = await store.getDocumentStatus(docId)
  assert.equal(status.stale, true)
  assert.equal(status.copyStale, false)
  assert.equal(status.vectorStale, true)
  assert.ok(status.reasons.includes('vectors-missing'))

  const filled = await store.fillDocumentVectors(docId)
  assert.equal(filled.processed, 1)
  assert.equal(filled.remaining, 0)
  assert.equal((await store.getChunks(docId))[0].vectorState, 'embedded')
  assert.equal((await store.search('歇脚饮水', { topK: 1 }))[0].text, '渡口开着一家茶馆。')

  const current = await store.readDocumentCopy(docId)
  const same = await store.saveDocumentCopy(docId, '渡口开着一家茶馆。', current.contentHash, {})
  assert.equal(same.success, true)
  assert.equal(same.copy.indexStatus, 'current')
  assert.equal((await store.getDocument(docId)).revision, 2)

  const empty = await store.saveDocumentCopy(docId, '   ', current.contentHash, {})
  assert.equal(empty.success, true)
  assert.equal(empty.copy.indexStatus, 'stale')
  assert.equal(empty.searchError, 'KNOWLEDGE_BASE_COPY_EMPTY')
  assert.deepEqual(await store.listStaleDocuments(), [docId])
  assert.equal((await store.searchKnowledgeFTS('茶馆', { topK: 5 })).length, 0)
  assert.equal((await store.search('歇脚饮水', { topK: 5 })).length, 0)
  const staleView = await store.readDocumentCopy(docId)
  assert.equal(staleView.indexStatus, 'stale')
  assert.equal(staleView.content, '   ')
})

test('supersedes: replaces matching documents, cleans old chunks/vectors, keeps search consistent', async (t) => {
  const ctx = useTempDb(t, 'supersede')
  const { store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|supersede' }) })
  const old = await store.importText({ text: '旧梦镇的灯塔。', fileName: '同名资料.txt', materialRole: 'author-material' })
  const fresh = await store.importText({
    text: '新雾城的茶馆。',
    fileName: '同名资料.txt',
    materialRole: 'author-material',
    supersedes: document => document.id === old.docId,
  })
  assert.equal(fresh.success, true)
  assert.deepEqual(fresh.replaced, [old.docId])
  assert.deepEqual((await store.listDocuments()).map(doc => doc.id), [fresh.docId])
  assert.equal(await store.getDocumentIntegrity(old.docId), null)
  assert.equal((await store.searchKnowledgeFTS('旧梦镇', { topK: 5 })).length, 0)
  assert.equal((await store.search('歇脚饮水', { topK: 1 }))[0].text, '新雾城的茶馆。')
  const stats = await store.getKnowledgeStats()
  assert.equal(stats.documentCount, 1)
  assert.equal(stats.totalChunks, 1)
})

test('planning material: dedupe, numbered copies, conflicts, confirmed replacement', async (t) => {
  const ctx = useTempDb(t, 'planning')
  const { store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|planning' }) })
  const first = await store.importPlanningMaterial({ text: '旧的灯塔设定。', fileName: '人物.txt', title: '人物设定' })
  assert.equal(first.success, true)
  assert.equal(first.replaced.length, 0)
  const duplicate = await store.importPlanningMaterial({ text: '旧的灯塔设定。', fileName: '人物.txt' })
  assert.equal(duplicate.success, true)
  assert.equal(duplicate.docId, first.docId)
  const second = await store.importPlanningMaterial({ text: '渡口的茶馆设定。', fileName: '人物.txt' })
  assert.equal(second.success, true)
  assert.equal((await store.getDocument(second.docId)).fileName, '人物 (2).txt')

  const conflicts = store.planningImportConflicts(
    [{ fileName: '人物.txt', text: '全新的灯塔设定。' }],
    undefined,
  )
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].fileName, '人物.txt')
  assert.equal(conflicts[0].materialIndex, 0)
  assert.deepEqual(conflicts[0].documents.map(doc => doc.id), [first.docId])
  const copy = await store.readDocumentCopy(first.docId)
  assert.equal(conflicts[0].documents[0].contentHash, copy.contentHash)

  const wrongHash = await store.importPlanningMaterial({
    text: '第三版灯塔设定。', fileName: '人物.txt', replaces: [{ id: first.docId, contentHash: 'wrong' }],
  })
  assert.equal(wrongHash.success, true)
  assert.equal(wrongHash.replaced.length, 0)
  assert.equal((await store.getDocument(wrongHash.docId)).fileName, '人物 (3).txt')
  assert.ok(await store.getDocument(first.docId))

  const replaced = await store.importPlanningMaterial({
    text: '第四版灯塔设定。', fileName: '人物.txt', replaces: [{ id: first.docId, contentHash: copy.contentHash }],
  })
  assert.equal(replaced.success, true)
  assert.deepEqual(replaced.replaced, [first.docId])
  assert.equal(await store.getDocument(first.docId), null)
  assert.equal((await store.getDocument(replaced.docId)).fileName, '人物.txt')
  const names = (await store.listDocuments({ sourceTypes: ['planning'] })).map(doc => doc.fileName).sort()
  assert.deepEqual(names, ['人物 (2).txt', '人物 (3).txt', '人物.txt'])
})

test('reference import: stable key id, idempotency, conflict, no copy, split sourceType', async (t) => {
  const ctx = useTempDb(t, 'reference')
  const { store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|ref' }) })
  const invalid = await store.importReferenceText({ text: 'x', fileName: '参考.txt', stableKey: 'bad key!' })
  assert.deepEqual(invalid, { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_KEY_INVALID' })

  const input = { text: '参考书里也有灯塔。', fileName: '第5章 参考 正文.md', stableKey: 'split:book-1:ch5', chapterNumber: 5 }
  const first = await store.importReferenceText(input)
  assert.equal(first.success, true)
  assert.equal(first.idempotent, false)
  assert.equal(first.docId, sha256Hex('reference-import:split:book-1:ch5'))
  const doc = await store.getDocument(first.docId)
  assert.equal(doc.sourceType, 'split')
  assert.equal(doc.corpusKind, 'reference')
  assert.equal(doc.sourceRef, 'split:book-1:ch5')
  assert.equal(doc.chapterNumber, 5)
  assert.equal(doc.hasCopy, false)
  assert.deepEqual(await store.readDocumentCopy(first.docId), { available: false, indexStatus: 'unavailable' })

  const second = await store.importReferenceText(input)
  assert.deepEqual(second, { success: true, docId: first.docId, chunkCount: 1, idempotent: true })
  const conflict = await store.importReferenceText({ ...input, text: '完全不同的一本书。' })
  assert.deepEqual(conflict, { success: false, error: 'KNOWLEDGE_BASE_REFERENCE_RECEIPT_CONFLICT' })

  assert.equal((await store.search('灯塔', { topK: 5, excludedCorpusKinds: ['reference'] })).length, 0)
  assert.equal((await store.searchKnowledgeFTS('灯塔', { topK: 5, excludedCorpusKinds: ['reference'] })).length, 0)
  assert.equal((await store.searchKnowledgeFTS('灯塔', { topK: 5 })).length, 1)
})

test('delete / clear / stats maintain invariants across all kb_ tables', async (t) => {
  const ctx = useTempDb(t, 'delete')
  const { db, store } = open(ctx, { embedder: axisEmbedder({ fingerprint: 'test|fake|del' }) })
  const a = await store.importText({ text: '海岬上有一座灯塔。', fileName: 'a.txt', materialRole: 'author-material' })
  const b = await store.importText({ text: '渡口开着一家茶馆。', fileName: 'b.txt', materialRole: 'finalized-chapter', chapterNumber: 1 })
  assert.equal(await store.removeDocument(a.docId), true)
  assert.equal(await store.getDocument(a.docId), null)
  assert.equal((await store.getChunks(a.docId)).length, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors').get().n, 0)
  let stats = await store.getKnowledgeStats()
  assert.equal(stats.documentCount, 1)
  assert.equal(stats.totalChunks, 1)
  assert.equal(await store.removeDocument('does-not-exist'), true)

  assert.equal(await store.clearKnowledgeBase(), true)
  stats = await store.getKnowledgeStats()
  assert.equal(stats.documentCount, 0)
  assert.equal(stats.totalChunks, 0)
  assert.equal(stats.vectorDimension, 0)
  assert.equal(stats.activeGeneration, null)
  assert.deepEqual(store.getEmbeddingSpaces(), { version: 1, activeGeneration: null, spaces: [] })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_documents').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_chunks').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_embedding_spaces').get().n, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kb_space_vectors').get().n, 0)
  assert.equal((await store.listDocuments()).length, 0)
  assert.equal((await store.search('灯塔', { topK: 5 })).length, 0)
  const again = await store.importText({ text: '海岬上有一座灯塔。', fileName: 'a.txt', materialRole: 'author-material' })
  assert.equal(again.success, true)
  assert.equal((await store.getKnowledgeStats()).activeGeneration, 1)
  assert.ok(b.docId)
})
