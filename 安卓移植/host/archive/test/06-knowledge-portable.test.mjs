// P2-8b: portable knowledge snapshot (`host/archive` <-> `host/knowledge`) — SQLite knowledge.db export/inspect/
// restore, vector sidecar reuse rules, desktop text-only snapshot compatibility, corruption/atomicity, regression.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  loadApi,
  loadFixtureBuilder,
  loadHostSqlite,
  loadKnowledge,
  workspace,
  fixturesDir,
  sha256,
  sha256File,
  listTree,
  readZipEntries,
  writeZip,
  openReadonlyDb,
  assertDbHealthy,
} from './helpers.mjs'

const api = await loadApi()
const fixtures = await loadFixtureBuilder()
const Database = await loadHostSqlite()
const knowledge = await loadKnowledge()

const NOW_EXPORT = '2026-12-18T10:00:00.000Z'
const NOW_RESTORE = '2026-12-19T01:02:03.000Z'
const FP = 'test|mock-embed|v1'
const OTHER_FP = 'test|other-embed|v9'

function fakeEmbedder(fingerprint = FP, dim = 4, modelName = 'mock-embed') {
  return {
    modelFingerprint: fingerprint,
    modelName,
    distanceMetric: 'l2',
    dimension: dim,
    configured: () => true,
    embed(texts) {
      return texts.map(text => {
        const vector = new Array(dim).fill(0.05)
        if (/铜钥匙|渡口/.test(text)) vector[0] = 1
        if (/账本|银两/.test(text)) vector[1] = 1
        if (/灯塔|雨夜/.test(text)) vector[2] = 1
        if (/茶馆/.test(text)) vector[3 % dim] = 1
        return vector
      })
    },
  }
}

const LONG_FINALIZED = '第1章 雨夜：林澈在渡口捡到铜钥匙，账本里记着银两。灯塔在雨夜为渡船照明，渡口的老人说铜钥匙只能开启北门。'
  + '雨城的渡口终年潮湿，账本上的银两数目从未出错。林澈把铜钥匙放进怀里，沿着渡口的石阶走向灯塔，雨声敲打着旧木船，账本最后一页写着北门的钥匙只有一把。'

async function createKbProject(base, name = '铜钥匙', options = {}) {
  const info = fixtures.createFixtureProject({
    parentDir: path.join(base, 'projects'),
    name,
    seed: options.seed ?? false,
    rawAssets: options.rawAssets ?? false,
  })
  const kbPath = path.join(info.storageRoot, 'knowledge.db')
  const db = new Database(kbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  const embedder = fakeEmbedder()
  const store = knowledge.createSqliteKnowledgeStore({ db, embedder })
  const impPlanning = await store.importText({
    text: '铜钥匙只能开启北门，雨城的渡口终年潮湿。',
    fileName: '世界观.txt',
    title: '世界观设定',
    sourceType: 'planning',
    materialRole: 'author-material',
    corpusKind: 'project-knowledge',
  })
  const impFinalized = await store.importText({
    text: LONG_FINALIZED,
    fileName: '第1章 雨夜.txt',
    title: '第1章 雨夜',
    sourceType: 'finalized',
    materialRole: 'finalized-chapter',
    corpusKind: 'project-knowledge',
    chunkSize: 100,
    chunkOverlap: 0,
  })
  const impReference = await store.importText({
    text: '灯塔在雨夜为渡船照明，账本记录银两往来。',
    fileName: '参考资料-渡口.txt',
    title: '渡口参考资料',
    sourceType: 'reference',
    corpusKind: 'reference',
  })
  for (const imported of [impPlanning, impFinalized, impReference]) {
    assert.equal(imported.success, true, JSON.stringify(imported))
  }
  assert.ok(impFinalized.chunkCount >= 2, 'long finalized chapter must split into multiple chunks')
  const documents = await store.listDocuments()
  const chunksByDoc = {}
  const copiesByDoc = {}
  for (const document of documents) {
    chunksByDoc[document.id] = (await store.getChunks(document.id)).map(chunk => chunk.text)
    copiesByDoc[document.id] = await store.readDocumentCopy(document.id)
  }
  const stats = await store.getKnowledgeStats()
  store.close()
  db.close()
  return { info, kbPath, embedder, documents, chunksByDoc, copiesByDoc, stats, imported: [impPlanning, impFinalized, impReference] }
}

function openKb(projectPath, embedder) {
  const file = path.join(projectPath, '.ai-novel', 'knowledge.db')
  const db = new Database(file)
  db.pragma('foreign_keys = ON')
  const store = knowledge.createSqliteKnowledgeStore({
    db,
    autoSchema: false,
    ...(embedder ? { embedder } : {}),
  })
  return { db, store, close() { store.close(); db.close() } }
}

const projectSidecar = entry => /^project\.db-(?:wal|shm|journal)$/u.test(path.posix.basename(entry))
const sourceTree = storageRoot => listTree(storageRoot).filter(entry => !projectSidecar(entry))

async function archiveEntries(archivePath) {
  return (await readZipEntries(archivePath)).map(item => ({ name: item.name, data: item.data }))
}

function rebuildArchive(base, name, entries, mutateManifest) {
  const manifest = JSON.parse(entries[0].data.toString('utf8'))
  const payloads = entries.slice(1)
  const oldByPath = new Map(manifest.entries.map(entry => [entry.path, entry]))
  manifest.entries = payloads.map(item => {
    const old = oldByPath.get(item.name)
    const derived = item.name === 'portable-knowledge-source.json' || item.name === 'temp/portable-knowledge-vectors.json'
      ? 'knowledge-source' : 'author-content'
    return {
      path: item.name,
      byteSize: item.data.length,
      sha256: sha256(item.data),
      disposition: old?.disposition ?? derived,
    }
  })
  const total = manifest.entries.reduce((sum, entry) => sum + entry.byteSize, 0)
  manifest.declaredUncompressedBytes = total
  manifest.declaredCompressedBytes = total
  if (mutateManifest) mutateManifest(manifest)
  const file = path.join(base, 'crafted', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, writeZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    ...payloads,
  ]))
  return file
}

async function assertRestoreRejectedClean(archivePath, base, label, expectedCode = 'PORTABLE_RESTORE_INVALID') {
  const parent = path.join(base, 'rejected', label)
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath, targetParentDir: parent, now: NOW_RESTORE }),
    error => {
      const code = error.code ?? error.message
      return code === expectedCode
    },
  )
  assert.equal(fs.existsSync(parent) ? fs.readdirSync(parent).length : 0, 0, `${label}: failed restore must leave no staging/target/journal`)
}

test('no-knowledge / empty-knowledge projects keep upstream archive bytes and restore layout; legacy lancedb dir is ignored', async () => {
  const base = workspace()
  const info = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '空书', seed: false, rawAssets: false })
  const treeBeforeAny = sourceTree(info.storageRoot)
  const archiveA = await api.exportProjectArchive({
    projectPath: info.root,
    outFile: path.join(base, 'out', 'a.ainovel'),
    snapshotGeneration: 'gen-empty',
    now: NOW_EXPORT,
  })
  const bytesA = fs.readFileSync(archiveA.archivePath)
  assert.deepEqual(sourceTree(info.storageRoot), treeBeforeAny)
  const inspA = await api.inspectArchive(archiveA.archivePath)
  assert.deepEqual(inspA.knowledge, {
    present: true, valid: true, error: null, documentCount: 0, chunkCount: 0,
    hasVectors: false, vectorChunkCount: 0, embeddingSpace: null, vectorState: 'none',
  })
  // Public API surface for the knowledge snapshot helpers.
  assert.equal(api.PORTABLE_KNOWLEDGE_VECTORS_PATH, 'temp/portable-knowledge-vectors.json')
  assert.equal(typeof api.parsePortableKnowledgeSnapshot, 'function')
  assert.equal(api.parsePortableKnowledgeSnapshot({ version: 1, documents: [] }).documents.length, 0)
  assert.throws(() => api.parsePortableKnowledgeSnapshot({ version: 2, documents: [] }), /PORTABLE_KNOWLEDGE_INVALID/u)

  // An empty host knowledge.db (kb schema, zero documents) + desktop legacy LanceDB leftovers must not change
  // the archive or trigger the old vector-store stub.
  const db = new Database(path.join(info.storageRoot, 'knowledge.db'))
  const store = knowledge.createSqliteKnowledgeStore({ db })
  store.close()
  db.close()
  fs.mkdirSync(path.join(info.storageRoot, 'lancedb'), { recursive: true })
  fs.writeFileSync(path.join(info.storageRoot, 'lancedb', 'legacy.lance'), 'desktop-only')
  fs.writeFileSync(path.join(info.storageRoot, 'embedding-spaces.json'), '{"version":1,"activeGeneration":null,"spaces":[]}\n')
  fs.writeFileSync(path.join(info.storageRoot, 'vectors.json'), '[]\n')
  const treeWithEmptyKb = sourceTree(info.storageRoot)

  const archiveB = await api.exportProjectArchive({
    projectPath: info.root,
    outFile: path.join(base, 'out', 'b.ainovel'),
    snapshotGeneration: 'gen-empty',
    now: NOW_EXPORT,
  })
  const bytesB = fs.readFileSync(archiveB.archivePath)
  assert.equal(bytesA.equals(bytesB), true, 'empty knowledge.db + legacy lancedb dir must produce byte-identical archives')
  assert.deepEqual(sourceTree(info.storageRoot), treeWithEmptyKb, 'export must not mutate the source knowledge.db')
  assert.equal(archiveB.receipt.entryCount, 4)

  const restored = await api.restoreProjectArchive({
    archivePath: archiveB.archivePath,
    targetParentDir: path.join(base, 'restore'),
    now: NOW_RESTORE,
  })
  assert.deepEqual(restored.knowledge, { documents: 0, chunks: 0, vectorChunks: 0, vectorState: 'none', embeddingSpace: null })
  const restoredStorage = path.join(restored.projectPath, '.ai-novel')
  assert.equal(fs.existsSync(path.join(restoredStorage, 'knowledge.db')), false)
  assert.equal(fs.existsSync(path.join(restoredStorage, 'temp')), false)
  assert.deepEqual(listTree(restoredStorage), [
    'portable-knowledge-source.json',
    'portable-runtime-freeze.json',
    'portable-transfer-authority.json',
    'project.db',
    'project.db-shm',
    'project.db-wal',
    'project.json',
  ])
})

test('SQLite knowledge base export -> inspect stats -> restore rebuilds knowledge.db with reusable vectors', async () => {
  const base = workspace()
  const seeded = await createKbProject(base)
  const { info, kbPath, stats, documents, chunksByDoc, copiesByDoc } = seeded
  const treeBefore = sourceTree(info.storageRoot)
  const kbShaBefore = sha256File(kbPath)

  const exported = await api.exportProjectArchive({
    projectPath: info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-kb',
    now: NOW_EXPORT,
  })
  assert.equal(exported.receipt.entryCount, 5) // project.db + authority + knowledge source + vector sidecar + freeze
  assert.equal(sha256File(kbPath), kbShaBefore, 'export must not modify source knowledge.db')
  assert.deepEqual(sourceTree(info.storageRoot), treeBefore, 'export must not leave sidecars or temp files in the source')

  const inspection = await api.verifyArchive(exported.archivePath)
  assert.equal(inspection.payloadVerified, true)
  assert.deepEqual(inspection.entries.map(entry => entry.path).filter(name => name.includes('knowledge')).sort(), [
    'portable-knowledge-source.json',
    'temp/portable-knowledge-vectors.json',
  ])
  assert.deepEqual(inspection.knowledge, {
    present: true,
    valid: true,
    error: null,
    documentCount: stats.documentCount,
    chunkCount: stats.totalChunks,
    hasVectors: true,
    vectorChunkCount: stats.totalChunks,
    embeddingSpace: { modelFingerprint: FP, distanceMetric: 'l2', vectorDimension: 4, modelName: 'mock-embed' },
    vectorState: 'ready',
  })

  // Upstream-compatible snapshot schema (strict keys, sorted docIds, no vector/path fields) + sidecar shape.
  const entries = await archiveEntries(exported.archivePath)
  const snapshot = JSON.parse(entries.find(entry => entry.name === 'portable-knowledge-source.json').data.toString('utf8'))
  assert.deepEqual(Object.keys(snapshot), ['version', 'documents'])
  assert.equal(snapshot.version, 1)
  assert.deepEqual(snapshot.documents.map(doc => doc.docId), [...snapshot.documents.map(doc => doc.docId)].sort((a, b) => a.localeCompare(b)))
  for (const document of snapshot.documents) {
    assert.deepEqual(
      Object.keys(document).sort(),
      ['chunks', 'corpusKind', 'docId', 'fileName', ...(document.materialRole ? ['materialRole'] : []), ...(document.copy ? ['copy'] : [])].sort(),
    )
    assert.deepEqual(document.chunks.map(chunk => chunk.chunkIndex), document.chunks.map((_, index) => index))
    assert.equal(document.chunks.some(chunk => /f32|vector|embedding/i.test(Object.keys(chunk).join(','))), false)
  }
  const sidecar = JSON.parse(entries.find(entry => entry.name === 'temp/portable-knowledge-vectors.json').data.toString('utf8'))
  assert.deepEqual(Object.keys(sidecar), ['version', 'embeddingSpace', 'documents'])
  assert.equal(sidecar.documents.length, stats.documentCount)
  assert.equal(sidecar.documents.reduce((sum, doc) => sum + doc.vectors.length, 0), stats.totalChunks)
  assert.equal(api.parsePortableKnowledgeSnapshot(snapshot).documents.length, stats.documentCount)
  assert.equal(api.parseHostPortableKnowledgeVectors(sidecar, snapshot).embeddingSpace.vectorDimension, 4)

  const restored = await api.restoreProjectArchive({
    archivePath: exported.archivePath,
    targetParentDir: path.join(base, 'restore'),
    now: NOW_RESTORE,
  })
  assert.deepEqual(restored.knowledge, {
    documents: stats.documentCount,
    chunks: stats.totalChunks,
    vectorChunks: stats.totalChunks,
    vectorState: 'reused',
    embeddingSpace: { modelFingerprint: FP, distanceMetric: 'l2', vectorDimension: 4, modelName: 'mock-embed' },
  })
  const restoredStorage = path.join(restored.projectPath, '.ai-novel')
  assert.equal(fs.existsSync(path.join(restoredStorage, 'knowledge.db')), true)
  assert.equal(fs.readFileSync(path.join(restoredStorage, 'temp', 'portable-knowledge-vectors.json')).equals(
    entries.find(entry => entry.name === 'temp/portable-knowledge-vectors.json').data,
  ), true)

  const { db, store, close } = openKb(restored.projectPath, fakeEmbedder())
  try {
    assert.deepEqual(await store.getKnowledgeStats(), stats)
    const restoredDocs = await store.listDocuments()
    assert.equal(restoredDocs.length, documents.length)
    const byId = new Map(restoredDocs.map(doc => [doc.id, doc]))
    for (const sourceDoc of documents) {
      const restoredDoc = byId.get(sourceDoc.id)
      assert.ok(restoredDoc, `document ${sourceDoc.id} restored`)
      for (const field of ['fileName', 'title', 'sourceType', 'corpusKind', 'materialRole', 'chapterNumber', 'chapterTitle', 'revision', 'hasCopy', 'copyEdited', 'copyIndexStatus', 'stale']) {
        assert.deepEqual(restoredDoc[field], sourceDoc[field], `${sourceDoc.fileName}.${field}`)
      }
      assert.deepEqual((await store.getChunks(sourceDoc.id)).map(chunk => chunk.text), chunksByDoc[sourceDoc.id])
      assert.deepEqual((await store.getChunks(sourceDoc.id)).map(chunk => chunk.ordinal), chunksByDoc[sourceDoc.id].map((_, index) => index))
      assert.equal((await store.getChunks(sourceDoc.id)).every(chunk => chunk.vectorState === 'embedded' && chunk.dim === 4), true)
      assert.deepEqual(await store.readDocumentCopy(sourceDoc.id), copiesByDoc[sourceDoc.id])
    }
    // Full-text search works immediately; semantic (vector) search reuses the restored vectors with the same model.
    const fts = await store.search('渡口', { mode: 'fts' })
    assert.ok(fts.length >= 1)
    assert.ok(fts.every(hit => hit.matchedBy === 'words' && hit.score === 0.5))
    assert.ok(fts.some(hit => hit.text.includes('渡口')))
    const semantic = await store.search('账本', { mode: 'vector', embedder: fakeEmbedder() })
    assert.ok(semantic.length >= 1)
    assert.ok(semantic[0].score > 0.5 && semantic[0].similarity > 0)
    assert.equal(semantic[0].matchedBy, 'meaning')
    assert.match(semantic[0].text, /账本|银两/u)
    const hybrid = await store.search('账本', { embedder: fakeEmbedder() })
    assert.ok(hybrid.length >= 1)
    assert.ok(hybrid.some(hit => hit.matchedBy === 'both' || hit.matchedBy === 'meaning'))
    assert.equal(store.getVectorlessCount(fakeEmbedder()).count, 0)
    // Index/schema sanity on the restored SQLite database itself.
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'kb_%'").get().n, 5)
  } finally {
    close()
  }
})

test('expectedEmbeddingSpace mismatch restores documents text-only (vectorless/pending) and backfill restores semantic search', async () => {
  const base = workspace()
  const seeded = await createKbProject(base)
  const { info, stats } = seeded
  const exported = await api.exportProjectArchive({
    projectPath: info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-kb-gate',
    now: NOW_EXPORT,
  })

  // Matching gate reuses vectors.
  const matching = await api.restoreProjectArchive({
    archivePath: exported.archivePath,
    targetParentDir: path.join(base, 'restore-match'),
    expectedEmbeddingSpace: { modelFingerprint: FP, distanceMetric: 'l2', vectorDimension: 4 },
    now: NOW_RESTORE,
  })
  assert.equal(matching.knowledge.vectorState, 'reused')
  assert.equal(matching.knowledge.vectorChunks, stats.totalChunks)

  // Mismatched model -> documents/chunks imported, vectors dropped, marked pending (vectorless) for rebuild.
  const mismatched = await api.restoreProjectArchive({
    archivePath: exported.archivePath,
    targetParentDir: path.join(base, 'restore-mismatch'),
    expectedEmbeddingSpace: { modelFingerprint: OTHER_FP, distanceMetric: 'l2', vectorDimension: 4 },
    now: NOW_RESTORE,
  })
  assert.deepEqual(mismatched.knowledge, {
    documents: stats.documentCount,
    chunks: stats.totalChunks,
    vectorChunks: 0,
    vectorState: 'pending',
    embeddingSpace: null,
  })
  const otherEmbedder = fakeEmbedder(OTHER_FP)
  const { store, close } = openKb(mismatched.projectPath, otherEmbedder)
  try {
    const restoredStats = await store.getKnowledgeStats()
    assert.equal(restoredStats.documentCount, stats.documentCount)
    assert.equal(restoredStats.totalChunks, stats.totalChunks)
    assert.equal(restoredStats.embeddedChunks, 0)
    assert.equal(restoredStats.vectorlessCount, stats.totalChunks)
    assert.equal(restoredStats.vectorDimension, 0)
    assert.equal(restoredStats.activeModelFingerprint, null)
    assert.equal(store.getVectorlessCount(otherEmbedder).count, stats.totalChunks)
    assert.equal(store.getVectorlessCount(fakeEmbedder()).count, stats.totalChunks)
    // Full-text works; vector path is empty until rebuilt.
    const fts = await store.search('渡口', { mode: 'fts' })
    assert.ok(fts.length >= 1)
    const hybridFallback = await store.search('渡口', { embedder: otherEmbedder })
    assert.ok(hybridFallback.length >= 1)
    assert.ok(hybridFallback.every(hit => hit.matchedBy === 'words' || hit.matchedBy === undefined))
    assert.deepEqual(await store.search('账本', { mode: 'vector', embedder: otherEmbedder }), [])
    // Rebuild vectors for the configured model.
    const rebuilt = await store.backfillVectors(otherEmbedder)
    assert.equal(rebuilt.success, true)
    assert.equal(rebuilt.processed, stats.totalChunks)
    assert.equal(rebuilt.failed, 0)
    const afterStats = await store.getKnowledgeStats()
    assert.equal(afterStats.embeddedChunks, stats.totalChunks)
    assert.equal(afterStats.vectorlessCount, 0)
    assert.equal(afterStats.vectorDimension, 4)
    assert.equal(afterStats.activeModelFingerprint, OTHER_FP)
    assert.equal(store.getVectorlessCount(otherEmbedder).count, 0)
    // Old model is now treated as vectorless (needs rebuild under its own space).
    assert.equal(store.getVectorlessCount(fakeEmbedder()).count, stats.totalChunks)
    const semantic = await store.search('账本', { mode: 'vector', embedder: otherEmbedder })
    assert.ok(semantic.length >= 1)
    assert.ok(semantic[0].score > 0.5)
    assert.match(semantic[0].text, /账本|银两/u)
  } finally {
    close()
  }
})

test('KB archive restore keeps idempotent replay, sibling copies, chain re-export and target protection', async () => {
  const base = workspace()
  const seeded = await createKbProject(base)
  const { info, stats, documents, chunksByDoc } = seeded
  const exported = await api.exportProjectArchive({
    projectPath: info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-kb-idem',
    now: NOW_EXPORT,
  })
  const parent = path.join(base, 'restore')
  const first = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: parent, now: NOW_RESTORE })
  assert.equal(path.basename(first.projectPath), '铜钥匙')
  assert.equal(first.knowledge.vectorState, 'reused')
  const firstKb = path.join(first.projectPath, '.ai-novel', 'knowledge.db')
  const firstSidecar = path.join(first.projectPath, '.ai-novel', 'temp', 'portable-knowledge-vectors.json')
  const kbShaBefore = sha256File(firstKb)
  const sidecarShaBefore = sha256File(firstSidecar)
  const manifestBefore = fs.readFileSync(path.join(first.projectPath, '.ai-novel', 'project.json'))

  const second = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetParentDir: parent, now: NOW_RESTORE })
  assert.equal(path.basename(second.projectPath), '铜钥匙-2')
  assert.notEqual(second.receipt.targetProjectId, first.receipt.targetProjectId)
  assert.equal(second.knowledge.vectorState, 'reused')
  assert.deepEqual(fs.readdirSync(parent).sort(), ['铜钥匙', '铜钥匙-2'])

  // Same archive + exact same targetRoot: idempotent receipt, knowledge.db/sidecar/project.json untouched.
  const replay = await api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: first.projectPath, now: '2020-01-01T00:00:00.000Z' })
  assert.deepEqual(replay.receipt, first.receipt)
  assert.deepEqual(replay.knowledge, first.knowledge)
  assert.equal(sha256File(firstKb), kbShaBefore)
  assert.equal(sha256File(firstSidecar), sidecarShaBefore)
  assert.equal(fs.readFileSync(path.join(first.projectPath, '.ai-novel', 'project.json')).equals(manifestBefore), true)

  // Different archive targeting the occupied KB copy: refused, existing copy's knowledge untouched.
  const otherInfo = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects2'), name: '另一本书', seed: false, rawAssets: false })
  const otherExport = await api.exportProjectArchive({ projectPath: otherInfo.root, outDir: path.join(base, 'out2'), now: NOW_EXPORT })
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: otherExport.archivePath, targetRoot: first.projectPath }),
    error => error.code === 'PORTABLE_RESTORE_TARGET_EXISTS',
  )
  assert.equal(sha256File(firstKb), kbShaBefore)
  assert.equal(sha256File(firstSidecar), sidecarShaBefore)

  // Occupied foreign folder: refused before mutation.
  const occupied = path.join(base, 'occupied')
  fs.mkdirSync(occupied)
  fs.writeFileSync(path.join(occupied, 'keep.txt'), 'do not touch', 'utf8')
  await assert.rejects(
    () => api.restoreProjectArchive({ archivePath: exported.archivePath, targetRoot: occupied }),
    error => error.code === 'PORTABLE_RESTORE_TARGET_EXISTS',
  )
  assert.deepEqual(listTree(occupied), ['keep.txt'])

  // Chain: restored copy -> re-export -> restore again keeps documents/chunks/vectors/copies.
  const reexported = await api.exportProjectArchive({
    projectPath: first.projectPath,
    outDir: path.join(base, 'out-chain'),
    snapshotGeneration: 'gen-kb-chain',
    now: '2026-12-20T00:00:00.000Z',
  })
  const chainInspection = await api.verifyArchive(reexported.archivePath)
  assert.equal(chainInspection.knowledge.valid, true)
  assert.equal(chainInspection.knowledge.documentCount, stats.documentCount)
  assert.equal(chainInspection.knowledge.chunkCount, stats.totalChunks)
  assert.equal(chainInspection.knowledge.vectorChunkCount, stats.totalChunks)
  assert.equal(chainInspection.knowledge.hasVectors, true)
  // Re-export from the restored copy must work even though `.ai-novel/knowledge.db` and `temp/` now exist.
  const chainCopy = await api.restoreProjectArchive({
    archivePath: reexported.archivePath,
    targetParentDir: path.join(base, 'restore-chain'),
    now: '2026-12-21T00:00:00.000Z',
  })
  assert.equal(chainCopy.knowledge.vectorState, 'reused')
  const chain = openKb(chainCopy.projectPath, fakeEmbedder())
  try {
    const restoredDocs = await chain.store.listDocuments()
    assert.equal(restoredDocs.length, documents.length)
    for (const sourceDoc of documents) {
      const match = restoredDocs.find(doc => doc.id === sourceDoc.id)
      assert.ok(match)
      assert.equal(match.fileName, sourceDoc.fileName)
      assert.deepEqual((await chain.store.getChunks(sourceDoc.id)).map(chunk => chunk.text), chunksByDoc[sourceDoc.id])
    }
    assert.ok((await chain.store.search('账本', { mode: 'vector', embedder: fakeEmbedder() }))[0].score > 0.5)
  } finally {
    chain.close()
  }
})

test('corrupt, missing-field and illegal-path knowledge snapshots/sidecars are rejected cleanly with no leftovers', async () => {
  const base = workspace()
  const seeded = await createKbProject(base)
  const exported = await api.exportProjectArchive({
    projectPath: seeded.info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-kb-bad',
    now: NOW_EXPORT,
  })
  const original = await archiveEntries(exported.archivePath)
  const snapshotEntry = original.find(entry => entry.name === 'portable-knowledge-source.json')
  const sidecarEntry = original.find(entry => entry.name === 'temp/portable-knowledge-vectors.json')
  const originalSnapshot = JSON.parse(snapshotEntry.data.toString('utf8'))
  const originalSidecar = JSON.parse(sidecarEntry.data.toString('utf8'))
  const replaceEntry = (entries, name, data) => entries.map(entry => entry.name === name ? { name, data } : entry)
  const json = value => Buffer.from(`${JSON.stringify(value)}\n`, 'utf8')
  const clone = value => JSON.parse(JSON.stringify(value))

  const invalidSnapshots = [
    ['snapshot-not-json', Buffer.from('{broken', 'utf8')],
    ['snapshot-extra-field', json((() => {
      const value = clone(originalSnapshot)
      value.documents[0].filePath = 'C:\\secret.txt'
      return value
    })())],
    ['snapshot-missing-chunks', json((() => {
      const value = clone(originalSnapshot)
      delete value.documents[0].chunks
      return value
    })())],
    ['snapshot-bad-chunk-index', json((() => {
      const value = clone(originalSnapshot)
      const multiChunk = value.documents.find(document => document.chunks.length >= 2)
      assert.ok(multiChunk)
      multiChunk.chunks[1].chunkIndex = 5
      return value
    })())],
    ['snapshot-illegal-windows-path', json((() => {
      const value = clone(originalSnapshot)
      value.documents[0].fileName = 'C:\\Users\\作者\\秘密.txt'
      return value
    })())],
    ['snapshot-illegal-posix-path', json((() => {
      const value = clone(originalSnapshot)
      value.documents[0].fileName = '/tmp/秘密.txt'
      return value
    })())],
    ['snapshot-duplicate-doc', json((() => {
      const value = clone(originalSnapshot)
      value.documents.push(clone(value.documents[0]))
      return value
    })())],
  ]
  let counter = 0
  for (const [label, data] of invalidSnapshots) {
    const file = rebuildArchive(base, `${label}.ainovel`, replaceEntry(original, 'portable-knowledge-source.json', data))
    const inspection = await api.inspectArchive(file)
    assert.equal(inspection.knowledge.present, true, label)
    assert.equal(inspection.knowledge.valid, false, label)
    assert.equal(inspection.knowledge.error, 'PORTABLE_KNOWLEDGE_INVALID', label)
    assert.equal(inspection.knowledge.documentCount, 0, label)
    await assertRestoreRejectedClean(file, base, `${String(++counter).padStart(2, '0')}-${label}`)
  }

  const invalidSidecars = [
    ['sidecar-truncated-json', Buffer.from('{"version":1,"embeddingSpace":', 'utf8')],
    ['sidecar-missing-field', json((() => {
      const value = clone(originalSidecar)
      delete value.embeddingSpace
      return value
    })())],
    ['sidecar-unknown-doc', json((() => {
      const value = clone(originalSidecar)
      value.documents[0].docId = 'doc-not-in-snapshot'
      return value
    })())],
    ['sidecar-chunk-out-of-range', json((() => {
      const value = clone(originalSidecar)
      value.documents[0].vectors[0].chunkIndex = 999
      return value
    })())],
    ['sidecar-vector-too-short', json((() => {
      const value = clone(originalSidecar)
      value.documents[0].vectors[0].f32 = 'AAAA'
      return value
    })())],
    ['sidecar-vector-non-finite', json((() => {
      const value = clone(originalSidecar)
      const bytes = Buffer.alloc(16)
      bytes.writeFloatLE(Number.NaN, 0)
      value.documents[0].vectors[0].f32 = bytes.toString('base64')
      return value
    })())],
    ['sidecar-dimension-mismatch', json((() => {
      const value = clone(originalSidecar)
      value.embeddingSpace.vectorDimension = 8
      return value
    })())],
  ]
  for (const [label, data] of invalidSidecars) {
    const file = rebuildArchive(base, `${label}.ainovel`, replaceEntry(original, 'temp/portable-knowledge-vectors.json', data))
    const inspection = await api.inspectArchive(file)
    assert.equal(inspection.knowledge.present, true, label)
    assert.equal(inspection.knowledge.valid, false, label)
    assert.equal(inspection.knowledge.error, 'PORTABLE_KNOWLEDGE_VECTORS_INVALID', label)
    assert.equal(inspection.knowledge.hasVectors, false, label)
    await assertRestoreRejectedClean(file, base, `${String(++counter).padStart(2, '0')}-${label}`)
  }

  // Forbidden knowledge storage entries in an archive: desktop lancedb tree or a host knowledge.db file.
  const withLance = [...original, { name: 'lancedb/chunks.lance', data: Buffer.from('fake') }]
  const lancedbArchive = rebuildArchive(base, 'lancedb-entry.ainovel', withLance)
  await assertRestoreRejectedClean(lancedbArchive, base, `${String(++counter).padStart(2, '0')}-lancedb-entry`)
  const withKnowledgeDb = [...original, { name: 'knowledge.db', data: Buffer.from('fake sqlite') }]
  const knowledgeDbArchive = rebuildArchive(base, 'knowledge-db-entry.ainovel', withKnowledgeDb)
  await assertRestoreRejectedClean(knowledgeDbArchive, base, `${String(++counter).padStart(2, '0')}-knowledge-db-entry`)
})

test('export fails closed on corrupt knowledge.db or non-portable file names without leaving a partial archive', async () => {
  const base = workspace()
  // Case A: knowledge.db exists but is not a SQLite database.
  const corrupt = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '坏库书', seed: false, rawAssets: false })
  fs.writeFileSync(path.join(corrupt.storageRoot, 'knowledge.db'), 'this is not sqlite', 'utf8')
  const outA = path.join(base, 'out-a')
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: corrupt.root, outDir: outA, now: NOW_EXPORT }),
    error => (error.code ?? error.message) === 'PORTABLE_KNOWLEDGE_INVALID',
  )
  assert.deepEqual(fs.existsSync(outA) ? fs.readdirSync(outA) : [], [])

  // Case B: valid SQLite KB, but a document fileName is a renderer/imported absolute path (upstream fail-closed rule).
  const badName = fixtures.createFixtureProject({ parentDir: path.join(base, 'projects'), name: '坏名书', seed: false, rawAssets: false })
  const db = new Database(path.join(badName.storageRoot, 'knowledge.db'))
  const store = knowledge.createSqliteKnowledgeStore({ db })
  const added = await store.addChunks('doc-bad-name', 'C:\\Users\\作者\\秘密资料.txt', ['可保留的正文。'], {
    corpusKind: 'project-knowledge',
    materialRole: 'author-material',
    title: '秘密资料',
  })
  assert.equal(added.success, true, JSON.stringify(added))
  store.close()
  db.close()
  const outB = path.join(base, 'out-b')
  const sourceDbSha = sha256File(path.join(badName.storageRoot, 'project.db'))
  await assert.rejects(
    () => api.exportProjectArchive({ projectPath: badName.root, outDir: outB, now: NOW_EXPORT }),
    error => (error.code ?? error.message) === 'PORTABLE_KNOWLEDGE_INVALID',
  )
  assert.deepEqual(fs.existsSync(outB) ? fs.readdirSync(outB) : [], [], 'no partial archive or staging dir')
  assert.equal(sha256File(path.join(badName.storageRoot, 'project.db')), sourceDbSha, 'source project.db untouched')
  assert.equal(fs.existsSync(path.join(badName.storageRoot, 'knowledge.db')), true)
})

test('desktop-style archive with only portable-knowledge-source.json restores text-only/vectorless, searchable via FTS and rebuildable', async () => {
  const base = workspace()
  const seeded = await createKbProject(base)
  const exported = await api.exportProjectArchive({
    projectPath: seeded.info.root,
    outDir: path.join(base, 'out'),
    snapshotGeneration: 'gen-kb-desktop',
    now: NOW_EXPORT,
  })
  const entries = await archiveEntries(exported.archivePath)
  const content = '雨城终年潮湿。铜钥匙只能开启北门。'
  const desktopSnapshot = {
    version: 1,
    documents: [
      {
        docId: 'desktop-doc-a',
        fileName: '世界观-桌面.txt',
        corpusKind: 'project-knowledge',
        materialRole: 'author-material',
        chunks: [
          { chunkIndex: 0, text: '雨城终年潮湿。' },
          { chunkIndex: 1, text: '铜钥匙只能开启北门。' },
        ],
        copy: {
          content,
          indexedHash: sha256(Buffer.from(content, 'utf8')),
          edited: true,
          indexDirty: false,
        },
      },
      {
        docId: 'desktop-doc-b',
        fileName: '第2章 渡口.txt',
        corpusKind: 'project-knowledge',
        materialRole: 'finalized-chapter',
        chunks: [{ chunkIndex: 0, text: '渡口的账本记着银两。' }],
      },
    ],
  }
  const stripped = entries
    .filter(entry => entry.name !== 'temp/portable-knowledge-vectors.json')
    .map(entry => entry.name === 'portable-knowledge-source.json'
      ? { name: entry.name, data: Buffer.from(`${JSON.stringify(desktopSnapshot)}\n`, 'utf8') }
      : entry)
  const desktopArchive = rebuildArchive(base, 'desktop-knowledge-only.ainovel', [{ name: 'manifest.json', data: entries[0].data }, ...stripped.slice(1)])
  const verified = await api.verifyArchive(desktopArchive)
  assert.equal(verified.payloadVerified, true)
  assert.deepEqual(verified.knowledge, {
    present: true,
    valid: true,
    error: null,
    documentCount: 2,
    chunkCount: 3,
    hasVectors: false,
    vectorChunkCount: 0,
    embeddingSpace: null,
    vectorState: 'vectorless',
  })
  assert.equal(verified.entries.some(entry => entry.path === 'temp/portable-knowledge-vectors.json'), false)

  const restored = await api.restoreProjectArchive({
    archivePath: desktopArchive,
    targetParentDir: path.join(base, 'restore'),
    now: NOW_RESTORE,
  })
  assert.deepEqual(restored.knowledge, { documents: 2, chunks: 3, vectorChunks: 0, vectorState: 'pending', embeddingSpace: null })
  const storage = path.join(restored.projectPath, '.ai-novel')
  assert.equal(fs.existsSync(path.join(storage, 'knowledge.db')), true)
  assert.equal(fs.existsSync(path.join(storage, 'temp')), false)

  const embedder = fakeEmbedder()
  const { store, close } = openKb(restored.projectPath, embedder)
  try {
    const stats = await store.getKnowledgeStats()
    assert.equal(stats.documentCount, 2)
    assert.equal(stats.totalChunks, 3)
    assert.equal(stats.embeddedChunks, 0)
    assert.equal(stats.vectorlessCount, 3)
    assert.equal(stats.activeModelFingerprint, null)
    const docs = await store.listDocuments()
    const docA = docs.find(doc => doc.id === 'desktop-doc-a')
    const docB = docs.find(doc => doc.id === 'desktop-doc-b')
    assert.ok(docA && docB)
    assert.equal(docA.fileName, '世界观-桌面.txt')
    assert.equal(docA.title, '世界观-桌面.txt')
    assert.equal(docA.sourceType, 'planning')
    assert.equal(docA.materialRole, 'author-material')
    assert.equal(docA.hasCopy, true)
    const copy = await store.readDocumentCopy('desktop-doc-a')
    assert.equal(copy.available, true)
    assert.equal(copy.content, content)
    assert.equal(copy.edited, true)
    assert.equal(copy.indexStatus, 'current')
    assert.equal(docB.sourceType, 'finalized')
    assert.equal(docB.materialRole, 'finalized-chapter')
    assert.equal(docB.chapterNumber, 2)
    assert.equal(docB.hasCopy, false)
    assert.deepEqual((await store.getChunks('desktop-doc-a')).map(chunk => chunk.text), ['雨城终年潮湿。', '铜钥匙只能开启北门。'])
    assert.equal((await store.readDocumentCopy('desktop-doc-b')).available, false)

    const ftsA = await store.search('铜钥匙', { mode: 'fts' })
    assert.ok(ftsA.some(hit => hit.docId === 'desktop-doc-a'))
    const ftsB = await store.search('账本', { mode: 'fts' })
    assert.ok(ftsB.some(hit => hit.docId === 'desktop-doc-b'))
    assert.equal(store.getVectorlessCount(embedder).count, 3)
    assert.deepEqual(await store.search('账本', { mode: 'vector', embedder }), [])

    const backfilled = await store.backfillVectors(embedder)
    assert.equal(backfilled.success, true)
    assert.equal(backfilled.processed, 3)
    assert.equal(backfilled.failed, 0)
    const after = await store.getKnowledgeStats()
    assert.equal(after.vectorDimension, 4)
    assert.equal(after.embeddedChunks, 3)
    assert.equal(after.vectorlessCount, 0)
    const semantic = await store.search('账本', { mode: 'vector', embedder })
    assert.ok(semantic.length >= 1)
    assert.ok(semantic[0].score > 0.5)
    assert.match(semantic[0].text, /账本|银两/u)
  } finally {
    close()
  }
})

test('P2-8 desktop fixtures (no knowledge entry) inspect with empty knowledge stats and restore without knowledge.db', async () => {
  for (const file of ['schema7-hard-deleted-middle.ainovel', 'schema8-continuity-baseline.ainovel', 'schema11-review-cycle.ainovel']) {
    const archivePath = path.join(fixturesDir, file)
    const inspection = await api.verifyArchive(archivePath)
    assert.deepEqual(inspection.knowledge, {
      present: false, valid: true, error: null, documentCount: 0, chunkCount: 0,
      hasVectors: false, vectorChunkCount: 0, embeddingSpace: null, vectorState: 'none',
    }, file)
  }
  const base = workspace()
  const restored = await api.restoreProjectArchive({
    archivePath: path.join(fixturesDir, 'schema7-hard-deleted-middle.ainovel'),
    targetParentDir: path.join(base, 'restore'),
    now: NOW_RESTORE,
  })
  assert.equal(restored.knowledge, null)
  const storage = path.join(restored.projectPath, '.ai-novel')
  assert.equal(fs.existsSync(path.join(storage, 'knowledge.db')), false)
  assert.equal(fs.existsSync(path.join(storage, 'temp')), false)
  assert.deepEqual(listTree(storage), [
    'portable-runtime-freeze.json',
    'portable-transfer-authority.json',
    'project.db',
    'project.db-shm',
    'project.db-wal',
    'project.json',
  ])
  const db = openReadonlyDb(Database, path.join(storage, 'project.db'))
  try {
    assertDbHealthy(assert, db)
  } finally {
    db.close()
  }
})
