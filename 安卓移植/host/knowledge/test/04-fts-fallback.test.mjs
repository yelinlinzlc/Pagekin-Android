import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  loadDatabase, loadKnowledge, useTempDb, compatBundle, knowledgeRoot, axisEmbedder,
} from './support/helpers.mjs'

const Database = await loadDatabase()
const kb = await loadKnowledge()
const upstream = await import(pathToFileURL(compatBundle).href)
const {
  createSqliteKnowledgeStore, createModelEmbedder, embeddingSpaceFor, sha256Hex,
  rankWordRows, queryTerms, codePointLength, textKnowledgeQuery, knowledgeTerms,
} = kb

function open(ctx, options = {}) {
  const db = new Database(ctx.file)
  ctx.db = db
  const store = createSqliteKnowledgeStore({ db, ...options })
  ctx.store = store
  return { db, store }
}

const WORDS = ['渡口', '灯塔', '账本', '旧船', '守夜人', '雾', '的', '林岚', '沈渡', '盐引', 'A3', '2049', 'Lantern', '，', '。', '\n', '、', '“', '”', '𠮷', '哈哈哈哈', '第12号仓', 'file_name', 'fileXname', '100%', '1000']
const QUERIES = {
  单字: '雾',
  几乎每段都有的字: '的',
  单个词: '渡口',
  叠字: '哈哈',
  生僻字: '𠮷',
  多个二字词: '渡口 灯塔 账本',
  一句话: '守夜人在渡口的旧船里藏了账本，林岚和沈渡去灯塔找盐引',
  混英文数字: '林岚 A3 2049 Lantern 第12号仓',
  带标点: '“渡口”、灯塔。',
  带下划线和百分号: 'file_name 100% a_b %雾% 渡口 灯塔 账本',
  只有标点: '，。',
  查不到: '骆驼 沙漠',
}

function wordsFrom(seed) {
  let state = seed
  return () => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return state / 2_147_483_648 }
}

function likeMatches(text, term) {
  // same LIKE semantics for [a-z] case-insensitive ASCII + %/_ wildcards as SQLite/upstream containsTerm
  const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')
  return new RegExp(pattern, 'is').test(text)
}

function referenceRanking(rows, terms, totalRows) {
  const filtered = terms.length > 0 ? rows.filter(row => terms.some(term => likeMatches(row.text, term))) : rows
  const ranked = upstream.rankFullText(filtered, terms, totalRows)
  const positive = terms.length ? ranked.filter(item => item.score > 0) : ranked
  const seen = new Set()
  const out = []
  for (const item of positive) {
    const key = JSON.stringify([item.row.fileName, item.row.text])
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item.row)
  }
  return out
}

test('upstream pure-TS compatibility bundle: chunkText, knowledgeTerms, fuseRecall, knowledgeLaneOf, documentRole parity', () => {
  const samples = [
    '海岬上有一座灯塔。\n\n渡口开着一家茶馆，客人很多。',
    ('第一句话很长，需要拆开。'.repeat(20)) + '\n\n短段落。',
    'The Lantern of 2049 burns.\n\nThe Lancet of 2048 cuts.',
    '一'.repeat(1300),
    '  \n\n  ',
  ]
  for (const text of samples) {
    for (const [size, overlap] of [[500, 50], [100, 0], [120, 20], [60, 60], [1000, 5]]) {
      assert.deepEqual(kb.chunkText(text, size, overlap), upstream.chunkText(text, size, overlap), `chunkText ${size}/${overlap}`)
    }
  }
  for (const query of Object.values(QUERIES).concat(['渡口的账本', 'Lantern lantern', '   ', '守夜人 渡口 灯塔 账本 旧船 盐引 雾钟'])) {
    assert.deepEqual(queryTerms(query), upstream.knowledgeTerms(upstream.textKnowledgeQuery(query)), `terms for ${query}`)
    assert.deepEqual(knowledgeTerms(textKnowledgeQuery(query)), upstream.knowledgeTerms(upstream.textKnowledgeQuery(query)))
  }
  const meaning = [{ k: 'a', score: 0.9 }, { k: 'b', score: 0.8 }]
  const words = [{ k: 'b', score: 0.5 }, { k: 'c', score: 0.5 }]
  assert.deepEqual(kb.fuseRecall(meaning, words, item => item.k), upstream.fuseRecall(meaning, words, item => item.k))

  const linked = new Map([['linked-legacy', 2], ['ch1', 1]])
  for (const evidence of [
    { id: 'plan', corpusKind: 'project-knowledge', materialRole: 'author-material' },
    { id: 'fin', corpusKind: 'project-knowledge', materialRole: 'finalized-chapter' },
    { id: 'ref', corpusKind: 'reference', materialRole: null },
    { id: 'linked-legacy', corpusKind: 'unknown', materialRole: null },
    { id: 'ch1', corpusKind: 'project-knowledge', materialRole: null },
    { id: 'plain', corpusKind: 'unknown', materialRole: null },
  ]) {
    assert.equal(kb.knowledgeDocumentRole(evidence, linked), upstream.knowledgeDocumentRole(evidence, linked))
    for (const chapter of [1, 2, 3, 5]) {
      assert.equal(kb.knowledgeLaneOf(evidence, linked, chapter), upstream.knowledgeLaneOf(evidence, linked, chapter))
    }
  }
  // build metadata proves upstream modules were pulled in through esbuild aliases
  const meta = JSON.parse(fs.readFileSync(path.join(knowledgeRoot, 'artifacts', 'build-meta.json'), 'utf8'))
  const names = meta.upstreamInputs.map(p => path.basename(p))
  for (const expected of ['knowledge-query.ts', 'knowledge-recall.ts', 'full-text-search.ts', 'knowledge-document-role.ts', 'generation-knowledge.ts', 'embedding.ts', 'embedding-options.ts', 'provider-presets.ts', 'knowledge-base-failure.ts']) {
    assert.ok(names.includes(expected), `bundle must include upstream ${expected}`)
  }
  assert.equal(meta.leftoverUpstreamSpecifiers.length, 0)
  assert.equal(meta.requireCalls.length, 0)
})

test('FTS fallback: Chinese word sharing, whole English/number words, case handling, single rare chars', async (t) => {
  const ctx = useTempDb(t, 'fts-zh')
  const { store } = open(ctx)
  const addDoc = async (docId, fileName, texts, extra = {}) => {
    const result = await store.addChunks(docId, fileName, texts, { corpusKind: 'project-knowledge', ...extra })
    assert.equal(result.success, true)
  }
  await addDoc('ferry', '第1章 正文.md', ['渡口边停着一条旧船。'])
  await addDoc('ledger', '第2章 正文.md', ['账本上少了三页。'])
  await addDoc('rain', '第3章 正文.md', ['山里下着雨。'])
  await addDoc('lantern', '第4章 正文.md', ['The Lantern of 2049 burns.'])
  await addDoc('lancet', '第5章 正文.md', ['The Lancet of 2048 cuts.'])
  await addDoc('rare', '第6章 正文.md', ['𠮷野家的旧事，雾很浓。'])
  await addDoc('repeat', '重复.md', ['渡口有雾。', '渡口有雾。', '灯塔的雾。'])

  const texts = async (query, topK = 10) => (await store.searchKnowledgeFTS(query, { topK })).map(hit => hit.text)
  // query shares only words with each target passage (重复.md contains 渡口 too)
  assert.deepEqual((await texts('渡口的账本')).sort(), ['渡口有雾。', '账本上少了三页。', '渡口边停着一条旧船。'].sort())
  // English & numbers match as whole words
  assert.deepEqual(await texts('Lantern'), ['The Lantern of 2049 burns.'])
  assert.deepEqual(await texts('2049'), ['The Lantern of 2049 burns.'])
  // capitalized term found when query repeats it in lower case (TTL: SQLite LIKE is ASCII case-insensitive)
  assert.deepEqual(await texts('Lantern lantern'), ['The Lantern of 2049 burns.'])
  // single char & astral-plane char
  assert.ok((await texts('雾')).includes('𠮷野家的旧事，雾很浓。'))
  assert.deepEqual(await texts('𠮷'), ['𠮷野家的旧事，雾很浓。'])
  assert.equal(codePointLength('𠮷野'), 2)
  // repeated passage in one file is returned once, score always 0.5 for pure FTS
  const repeated = await store.searchKnowledgeFTS('渡口', { topK: 10 })
  assert.equal(repeated.filter(hit => hit.fileName === '重复.md').length, 1)
  assert.ok(repeated.every(hit => hit.score === 0.5))
  assert.ok(repeated.every(hit => hit.similarity === undefined && hit.matchedBy === 'words' && hit.ranking === 'fts'))
  // no match -> []
  assert.deepEqual(await texts('骆驼 沙漠'), [])
  // punctuation-only query has no terms -> every scoped row, ordered by text then fileName (upstream quirk)
  const punctuation = await store.searchKnowledgeFTS('，。', { topK: 100 })
  const allTexts = punctuation.map(hit => [hit.text, hit.fileName])
  const sortedAll = [...allTexts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  assert.deepEqual(allTexts, sortedAll)
  assert.ok(punctuation.length >= 8)
  assert.ok(punctuation.every(hit => hit.score === 0.5))

  // FTS works without any embedder configured even when an embedder is injected: mode 'fts' skips embedding
  let embedCalls = 0
  store.setEmbedder({ modelFingerprint: 'test|fts|unused', embed: async (input) => { embedCalls += 1; return input.map(() => [1, 0]) } })
  await store.searchKnowledgeFTS('渡口', { topK: 5 })
  assert.equal(embedCalls, 0)
})

test('FTS chunking & duplication: same text in two files picks deterministic source; repeated chunk does not take two slots', async (t) => {
  const ctx = useTempDb(t, 'fts-dupe')
  const { store } = open(ctx)
  // import order A then B
  const run = async (order) => {
    await store.clearKnowledgeBase()
    for (const name of order) {
      assert.equal((await store.importText({ text: '灯塔在雾里亮着。', fileName: name, materialRole: 'author-material' })).success, true)
    }
    return (await store.searchKnowledgeFTS('灯塔', { topK: 1 })).map(hit => hit.fileName)
  }
  assert.deepEqual(await run(['第1章 北岸.md', '第2章 南岸.md']), ['第1章 北岸.md'])
  assert.deepEqual(await run(['第2章 南岸.md', '第1章 北岸.md']), ['第1章 北岸.md'])

  // tied results keep the same order however documents were imported
  const tied = ['灯塔甲号在北。', '灯塔乙号在南。', '灯塔丙号在东。', '灯塔丁号在西。', '灯塔戊号在中。', '灯塔己号在外。']
  const tiedRun = async (order) => {
    await store.clearKnowledgeBase()
    for (const text of order) {
      const docId = sha256Hex(text).slice(0, 16)
      await store.addChunks(docId, `第${docId}.md`, [text], { corpusKind: 'project-knowledge' })
    }
    return (await store.searchKnowledgeFTS('灯塔', { topK: 10 })).map(hit => hit.text)
  }
  const forward = await tiedRun(tied)
  const backward = await tiedRun([...tied].reverse())
  assert.equal(forward.length, tied.length)
  assert.deepEqual(backward, forward)

  // repeated passage inside one file: chunkSize 100 / overlap 0 splits refrain+refrain into two identical chunks
  await store.clearKnowledgeBase()
  const refrain = '灯塔亮着'.repeat(25)
  await store.importText({ text: refrain + refrain, fileName: '第1章 北岸.md', materialRole: 'author-material', chunkSize: 100, chunkOverlap: 0, embed: false })
  await store.importText({ text: '灯塔。', fileName: '第2章 南岸.md', materialRole: 'author-material', chunkSize: 100, chunkOverlap: 0, embed: false })
  const got = (await store.searchKnowledgeFTS('灯塔', { topK: 2 })).map(hit => [hit.fileName, hit.text])
  assert.deepEqual(got, [['第1章 北岸.md', refrain], ['第2章 南岸.md', '灯塔。']])
})

test('FTS ranking matches upstream row-by-row reference (rankFullText) across random corpus, queries and topK', async (t) => {
  const ctx = useTempDb(t, 'fts-ref')
  const { store } = open(ctx)
  const next = wordsFrom(7)
  const passage = () => Array.from({ length: 3 + Math.floor(next() * 40) }, () => WORDS[Math.floor(next() * WORDS.length)]).join('')
  const rows = []
  for (let index = 0; index < 12; index += 1) {
    const docId = `资料${index}`
    const texts = Array.from({ length: 30 }, passage)
    await store.addChunks(docId, `${docId}.txt`, texts, { corpusKind: 'project-knowledge' })
    texts.forEach((text, ordinal) => rows.push({ id: `${docId}:${ordinal}`, docId, fileName: `${docId}.txt`, text, corpusKind: 'project-knowledge' }))
  }
  const dupTexts = ['渡口有雾。', '渡口有雾。', '灯塔的雾。']
  await store.addChunks('重复', '重复.txt', dupTexts, { corpusKind: 'project-knowledge' })
  dupTexts.forEach((text, ordinal) => rows.push({ id: `重复:${ordinal}`, docId: '重复', fileName: '重复.txt', text, corpusKind: 'project-knowledge' }))
  const refTexts = Array.from({ length: 20 }, passage)
  await store.addChunks('参考', '参考.txt', refTexts, { corpusKind: 'reference' })
  refTexts.forEach((text, ordinal) => rows.push({ id: `参考:${ordinal}`, docId: '参考', fileName: '参考.txt', text, corpusKind: 'reference' }))
  assert.equal(await store.removeDocument('资料3'), true)

  const scopeRows = rows.filter(row => row.docId !== '资料3' && row.corpusKind !== 'reference')
  const totalRows = scopeRows.length
  for (const [name, query] of Object.entries(QUERIES)) {
    const terms = upstream.knowledgeTerms(upstream.textKnowledgeQuery(query))
    for (const topK of [1, 5, 40, 200]) {
      const expectedRows = referenceRanking(scopeRows, terms, totalRows).slice(0, topK)
      const actual = await store.searchKnowledgeFTS(query, { topK, excludedCorpusKinds: ['reference'] })
      assert.deepEqual(
        actual.map(hit => ({ text: hit.text, fileName: hit.fileName, docId: hit.docId, score: hit.score })),
        expectedRows.map(row => ({ text: row.text, fileName: row.fileName, docId: row.docId, score: 0.5 })),
        `${name} topK=${topK}`,
      )
    }
  }
})

test('rankWordRows pure function matches upstream rankFullText directly', () => {
  const rows = [
    { id: '1', docId: 'a', fileName: 'a.md', text: '盐引藏在渡口的木箱里，渡口的船夫不知情。' },
    { id: '2', docId: 'b', fileName: 'b.md', text: '账本记着盐引的去向。' },
    { id: '3', docId: 'c', fileName: 'c.md', text: '渡口很冷。' },
    { id: '4', docId: 'd', fileName: 'd.md', text: '账本、盐引、渡口，三样东西都指向知县。' },
    { id: '5', docId: 'e', fileName: 'e.md', text: '山里下着雨，没人说话。' },
  ]
  const query = '渡口 账本 盐引'
  const terms = upstream.knowledgeTerms(upstream.textKnowledgeQuery(query))
  const expected = upstream.rankFullText(rows, terms, rows.length).filter(item => item.score > 0)
  const actual = rankWordRows(rows.map(row => ({ ...row })), terms, rows.length)
  assert.equal(actual.length, 4)
  assert.deepEqual(actual.map(item => [item.row.id, item.score]), expected.map(item => [item.row.id, item.score]))
  assert.deepEqual(actual.map(item => item.row.text), expected.map(item => item.row.text))
  // terms: 渡口/账本/盐引 — all four matching rows are returned, rain (row 5) is not
  assert.ok(!actual.some(item => item.row.id === '5'))
})

test('createModelEmbedder wraps upstream generateEmbeddings (HTTP contract) and honours configured()', async () => {
  const model = { provider: 'openai', baseUrl: 'https://embedding.example/v1/', apiKey: 'sk-test', modelName: 'embed-a', embeddingOptions: { chunkSize: 300, chunkOverlap: 30, batchSize: 2 } }
  assert.deepEqual(embeddingSpaceFor('openai', model), { modelFingerprint: 'openai|https://embedding.example/v1|embed-a', distanceMetric: 'l2' })
  assert.deepEqual(embeddingSpaceFor('gemini', { baseUrl: ' https://g.example/v1beta/ ', modelName: '' }), { modelFingerprint: 'gemini|https://g.example/v1beta|default', distanceMetric: 'l2' })

  const requests = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init, body: JSON.parse(String(init.body)) })
    const { input } = JSON.parse(String(init.body))
    return new Response(JSON.stringify({ data: input.map((_text, index) => ({ index, embedding: [0.1, 0.2, index] })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const embedder = createModelEmbedder({ protocol: 'openai', model })
    assert.equal(embedder.modelFingerprint, 'openai|https://embedding.example/v1|embed-a')
    assert.equal(embedder.chunkSize, 300)
    assert.equal(embedder.chunkOverlap, 30)
    assert.equal(embedder.batchSize, 2)
    assert.equal(embedder.configured(), true)
    const vectors = await embedder.embed(['a', 'b', 'c'])
    assert.deepEqual(vectors, [[0.1, 0.2, 0], [0.1, 0.2, 1], [0.1, 0.2, 0]])
    assert.equal(requests.length, 2, 'batchSize 2 splits 3 inputs into 2 requests')
    assert.equal(requests[0].url, 'https://embedding.example/v1/embeddings')
    assert.equal(requests[0].init.headers.Authorization, 'Bearer sk-test')
    assert.deepEqual(requests[0].body, { model: 'embed-a', input: ['a', 'b'] })
    assert.deepEqual(requests[1].body, { model: 'embed-a', input: ['c'] })

    // injected generate override bypasses HTTP
    const custom = createModelEmbedder({ protocol: 'openai', model, generate: async (texts) => texts.map((_t, index) => [1, index]) })
    assert.deepEqual(await custom.embed(['x', 'y']), [[1, 0], [1, 1]])

    // invalid upstream response becomes EMBEDDING_RESPONSE_INVALID, not silent text-only
    globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ index: 0, embedding: [null] }] }), { status: 200 })
    const invalid = createModelEmbedder({ protocol: 'openai', model })
    await assert.rejects(() => invalid.embed(['x']), (error) => error?.code === 'EMBEDDING_RESPONSE_INVALID' || /EMBEDDING_RESPONSE_INVALID/.test(String(error?.message)))

    // missing key on remote endpoint is reported as not configured
    const noKey = createModelEmbedder({ protocol: 'openai', model: { ...model, apiKey: '' } })
    assert.equal(noKey.configured(), false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('search with no embedder uses FTS only; model embedder failure during import keeps text', async (t) => {
  const ctx = useTempDb(t, 'fts-import')
  const failing = { ...axisEmbedder({ fingerprint: 'test|fake|failing' }), embed: async () => { throw new Error('fetch failed') } }
  const { store } = open(ctx, { embedder: failing })
  const imported = await store.importText({ text: '林岚核对潮位表。', fileName: '第1章 旧港.txt', materialRole: 'finalized-chapter', chapterNumber: 1 })
  assert.equal(imported.success, true)
  assert.equal(imported.chunkCount, 1)
  assert.equal(store.getEmbeddingSpaces().spaces.length, 0, 'failed embedding on empty KB leaves no space behind')
  assert.equal((await store.searchKnowledgeFTS('潮位表', { topK: 5 }))[0].text, '林岚核对潮位表。')
  const hybrid = await store.search('潮位表', { topK: 5 })
  assert.equal(hybrid[0].score, 0.5)
  assert.equal(hybrid[0].matchedBy, 'words')
  // getVectorlessCount reports the chunk as missing for this embedder
  assert.equal(store.getVectorlessCount(failing).count, 1)
  // text is stored and copy readable even though embedding failed
  const copy = await store.readDocumentCopy(imported.docId)
  assert.equal(copy.content, '林岚核对潮位表。')
  assert.equal(copy.indexStatus, 'current')
})
