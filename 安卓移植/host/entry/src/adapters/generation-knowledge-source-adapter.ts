// SQLite-backed replacement for upstream `electron/services/generation-knowledge-source.ts` (P2-7b).
//
// Upstream reads LanceDB `chunks`/`documents` tables + `embedding-spaces.json` directly and pins table versions
// for snapshot consistency. On Android the data lives in the project DB (`kb_*` tables via host/knowledge), so
// this adapter re-implements the same lane semantics on top of `SqliteKnowledgeStore`:
//   - lanes: `author` / `history` via upstream `knowledgeLaneOf` + `KNOWLEDGE_LANE_LIMITS`
//     (author: recall 16 / perDocument 4 / candidates 28; history: recall 5 / perDocument 2 / candidates 12);
//   - whole-library author lane when total author chunks <= recall (unmatched chunks added as `whole-library`);
//   - per-lane word (FTS) + vector recall fused with upstream `fuseRecall` (RRF k=60), per-document caps;
//   - passages frozen with `contentHash` / `documentChunkSetHash` (sha256 of JSON.stringify(chunk texts));
//   - `verifyGenerationKnowledge` re-reads the project DB and rejects stale/mutated snapshots with
//     `GENERATION_KNOWLEDGE_SOURCE_STALE` (mapped by upstream `generation-knowledge-capture.ts`).
//
// Simplified vs. upstream (documented in the P2-7b report):
//   - No LanceDB table version pinning / `readStable` re-check; consistency relies on the single-threaded host
//     plus the knowledge-source gate (`withKnowledgeSourceGate`) and re-reading documents/chunks at freeze/verify.
//   - `staleDocuments` is the count of copy-stale documents inside the lane (upstream counts stale docs that
//     surfaced among hits); passage results are identical because stale copies are excluded from both paths.
//   - Word recall passes the flattened query text through `store.search(..., mode:'fts')`; terms match upstream
//     `knowledgeTerms(query)` for single-field queries and differ only in priority ordering for multi-field
//     knowledge queries with `author-hint` fields.
import { createHash } from 'node:crypto'
import {
  fuseRecall,
  knowledgeLaneOf,
  knowledgeTerms,
  type DocumentInfo,
  type KnowledgeSearchHit,
  type SqliteKnowledgeStore,
} from '@pagekin/host-knowledge'
import {
  KNOWLEDGE_LANE_LIMITS,
  type GenerationKnowledgeItem,
  type GenerationKnowledgeSnapshot,
  type GenerationKnowledgeSnapshotV1,
  type GenerationKnowledgeSnapshotV2,
  type KnowledgeLane,
  type KnowledgeLaneLimits,
  type KnowledgeLaneResult,
  type KnowledgePassage,
} from '../../../../../src/shared/generation-knowledge'
import { knowledgeQueryText } from '../../../../../src/shared/knowledge-query'
import type { KnowledgeRoleEvidence } from '../../../../../src/shared/knowledge-document-role'
import type { KnowledgeCandidate, KnowledgeSearch, RecalledLane } from '../../../../../electron/services/generation-knowledge-source'
import { getKnowledgeStoreForRoot } from './knowledge-store'

const WORDS_SCORE = 0.5
const fail = (code: string): never => { throw new Error(`GENERATION_KNOWLEDGE_${code}`) }
const hash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

interface LanePlan {
  lane: KnowledgeLane
  docs: DocumentInfo[]
  chunks: Map<string, number>
  staleIds: Set<string>
  total: number
  whole: boolean
  recall: number
  perDocument: number
  pool: { count: number; perDocument: number }
}

function firstPerDocument<T extends { documentId: string }>(candidates: readonly T[], perDocument: number): T[] {
  const taken = new Map<string, number>()
  return candidates.filter(({ documentId }) => {
    const count = taken.get(documentId) ?? 0
    taken.set(documentId, count + 1)
    return count < perDocument
  })
}

function evidenceOf(doc: DocumentInfo): KnowledgeRoleEvidence {
  return { id: doc.id, corpusKind: doc.corpusKind, materialRole: doc.materialRole ?? null }
}

function buildLanePlans(documents: readonly DocumentInfo[], input: KnowledgeSearch, reranked: boolean): LanePlan[] {
  const limits: Readonly<Record<KnowledgeLane, KnowledgeLaneLimits>> = input.limits ?? KNOWLEDGE_LANE_LIMITS
  return input.lanes.map(lane => {
    const { recall, perDocument, candidates } = limits[lane]
    const docs = documents.filter(doc => knowledgeLaneOf(evidenceOf(doc), input.linkedChapters, input.chapterNumber) === lane)
    const chunks = new Map(docs.map(doc => [doc.id, doc.chunkCount]))
    const staleIds = new Set(docs.filter(doc => doc.copyIndexStatus === 'stale' || doc.stale).map(doc => doc.id))
    const total = [...chunks.values()].reduce((sum, count) => sum + count, 0)
    const whole = lane === 'author' && total <= recall
    const effectivePerDocument = whole ? Number.POSITIVE_INFINITY : perDocument
    const pool = whole
      ? { count: total, perDocument: Number.POSITIVE_INFINITY }
      : reranked
        ? { count: candidates, perDocument: perDocument * 2 }
        : { count: recall, perDocument }
    return { lane, docs, chunks, staleIds, total, whole, recall, perDocument: effectivePerDocument, pool }
  })
}

function candidateFromHit(hit: KnowledgeSearchHit, lane: KnowledgeLane, score: number, matchedBy: KnowledgeCandidate['matchedBy']): KnowledgeCandidate {
  return { lane, documentId: hit.docId, chunkId: hit.chunkId, text: hit.text, score, matchedBy }
}

async function recallLane(store: SqliteKnowledgeStore, input: KnowledgeSearch, plan: LanePlan): Promise<RecalledLane> {
  const laneResult = (candidates: KnowledgeCandidate[]): RecalledLane => ({
    lane: plan.lane,
    documents: plan.chunks.size,
    staleDocuments: plan.staleIds.size,
    recall: plan.recall,
    perDocument: plan.perDocument,
    candidates,
  })
  if (plan.total <= 0) return laneResult([])

  const queryText = knowledgeQueryText(input.query)
  const filters = { lanes: [plan.lane], chapterNumber: input.chapterNumber, linkedChapters: input.linkedChapters }
  const searchLimit = Math.max(1, plan.total)
  const terms = knowledgeTerms(input.query)

  let words: KnowledgeSearchHit[] = []
  if (terms.length > 0) {
    words = await store.search(queryText, { topK: searchLimit, filters, mode: 'fts', rerank: false })
    words = words.filter(hit => plan.chunks.has(hit.docId) && !plan.staleIds.has(hit.docId))
  }
  let meaning: KnowledgeSearchHit[] = []
  if (input.vector) {
    meaning = await store.search(queryText, {
      topK: searchLimit,
      filters,
      mode: 'vector',
      queryVector: input.vector.queryVector,
      embeddingSpace: input.vector.embeddingSpace,
      rerank: false,
    })
    meaning = meaning.filter(hit => plan.chunks.has(hit.docId) && !plan.staleIds.has(hit.docId))
  }

  const wordIds = new Set(words.map(hit => hit.chunkId))
  const meaningScore = new Map(meaning.map(hit => [hit.chunkId, hit.score]))
  const meaningIds = new Set(meaning.map(hit => hit.chunkId))
  const fused = fuseRecall(meaning, words, hit => hit.chunkId)
  const seen = new Set<string>()
  const candidates: KnowledgeCandidate[] = []
  for (const hit of fused) {
    if (seen.has(hit.chunkId)) continue
    seen.add(hit.chunkId)
    const candidate = candidateFromHit(
      hit,
      plan.lane,
      meaningScore.get(hit.chunkId) ?? WORDS_SCORE,
      !meaningIds.has(hit.chunkId) ? 'words' : wordIds.has(hit.chunkId) ? 'both' : 'meaning',
    )
    candidates.push(candidate)
  }

  if (plan.whole) {
    const matched = new Set(candidates.map(candidate => candidate.chunkId))
    for (const doc of plan.docs) {
      if (plan.staleIds.has(doc.id)) continue
      const chunks = await store.getChunks(doc.id)
      for (const chunk of chunks) {
        if (matched.has(chunk.id)) continue
        matched.add(chunk.id)
        candidates.push({ lane: 'author', documentId: doc.id, chunkId: chunk.id, text: chunk.text, score: WORDS_SCORE, matchedBy: 'whole-library' })
      }
    }
  }

  return laneResult(firstPerDocument(candidates, plan.pool.perDocument).slice(0, plan.pool.count))
}

async function recallLanes(input: KnowledgeSearch, reranked: boolean): Promise<{ store: SqliteKnowledgeStore; lanes: RecalledLane[] }> {
  let store: SqliteKnowledgeStore
  try {
    store = getKnowledgeStoreForRoot(input.projectStorageRoot)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('GENERATION_KNOWLEDGE_')) throw error
    return fail('READ_FAILED')
  }
  const documents = await store.listDocuments()
  const plans = buildLanePlans(documents, input, reranked)
  const lanes: RecalledLane[] = []
  for (const plan of plans) lanes.push(await recallLane(store, input, plan))
  return { store, lanes }
}

type SourceState = 'stale' | 'incomplete' | 'ineligible'
interface FrozenSource {
  doc: DocumentInfo
  chunks: Array<{ id: string; ordinal: number; text: string }>
  chunkSetHash: string
}

async function readSource(store: SqliteKnowledgeStore, documentId: string): Promise<FrozenSource | SourceState> {
  const doc = await store.getDocument(documentId)
  if (!doc) return 'stale'
  if (doc.copyIndexStatus === 'stale' || doc.stale) return 'stale'
  if (doc.corpusKind === 'reference') return 'ineligible'
  const chunks = (await store.getChunks(documentId)).map(chunk => ({ id: chunk.id, ordinal: chunk.ordinal, text: chunk.text }))
  if (chunks.length === 0 || chunks.length !== doc.chunkCount) return 'incomplete'
  if (chunks.some((chunk, index) => chunk.ordinal !== index || typeof chunk.text !== 'string')) return 'incomplete'
  return { doc, chunks, chunkSetHash: hash(JSON.stringify(chunks.map(chunk => chunk.text))) }
}

async function freezePassages(store: SqliteKnowledgeStore, lanes: readonly RecalledLane[]): Promise<KnowledgePassage[]> {
  const picked = lanes.flatMap(({ candidates, perDocument, recall }) =>
    firstPerDocument(candidates, perDocument).slice(0, recall).map((candidate, index) => ({ ...candidate, rank: index + 1 })))
  if (picked.length === 0) return []

  const sources = new Map<string, FrozenSource | SourceState>()
  const passages: KnowledgePassage[] = []
  for (const { lane, documentId, chunkId, text, rank, score, matchedBy } of picked) {
    let source = sources.get(documentId)
    if (source === undefined) {
      source = await readSource(store, documentId)
      sources.set(documentId, source)
    }
    if (source === 'stale') return fail('SOURCE_STALE')
    if (source === 'incomplete') return fail('DOCUMENT_INCOMPLETE')
    if (source === 'ineligible') return fail('INELIGIBLE_SOURCE')
    const chunk = source.chunks.find(item => item.id === chunkId)
    if (!chunk || chunk.text !== text) return fail('SOURCE_STALE')
    passages.push({
      lane,
      documentId,
      chunkId,
      chunkIndex: chunk.ordinal,
      fileName: source.doc.fileName,
      text: chunk.text,
      contentHash: hash(chunk.text),
      documentChunkCount: source.chunks.length,
      documentChunkSetHash: source.chunkSetHash,
      rank,
      score,
      matchedBy,
    })
  }
  return passages
}

const laneResults = (lanes: readonly RecalledLane[]): KnowledgeLaneResult[] =>
  lanes.map(({ lane, documents, staleDocuments }) => ({ lane, documents, staleDocuments }))

export type { KnowledgeCandidate, KnowledgeSearch, RecalledLane }

export async function captureKnowledgePassages(input: KnowledgeSearch): Promise<Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'>> {
  const { store, lanes } = await recallLanes(input, false)
  const passages = await freezePassages(store, lanes)
  return { lanes: laneResults(lanes), passages }
}

export async function recallKnowledgeCandidates(input: KnowledgeSearch): Promise<RecalledLane[]> {
  return (await recallLanes(input, true)).lanes
}

export async function freezeKnowledgeCandidates(
  projectStorageRoot: string,
  recalled: readonly RecalledLane[],
  ranked: readonly KnowledgeCandidate[],
): Promise<Pick<GenerationKnowledgeSnapshotV2, 'lanes' | 'passages'> | null> {
  const lanes = recalled.map(lane => ({ ...lane, candidates: ranked.filter(candidate => candidate.lane === lane.lane) }))
  try {
    const store = getKnowledgeStoreForRoot(projectStorageRoot)
    const passages = await freezePassages(store, lanes)
    return { lanes: laneResults(recalled), passages }
  } catch (error) {
    if (error instanceof Error && error.message === 'GENERATION_KNOWLEDGE_SOURCE_STALE') return null
    throw error
  }
}

function validateV2Passages(passages: unknown): passages is KnowledgePassage[] {
  if (!Array.isArray(passages)) return false
  const ids = new Set<string>()
  for (const passage of passages as Array<Partial<KnowledgePassage> | null>) {
    if (!passage || typeof passage !== 'object') return false
    if (typeof passage.documentId !== 'string' || typeof passage.chunkId !== 'string') return false
    if (typeof passage.score !== 'number' || !(passage.score >= 0 && passage.score <= 1)) return false
    if (ids.has(passage.chunkId)) return false
    ids.add(passage.chunkId)
  }
  return true
}

async function verifyPassages(store: SqliteKnowledgeStore, passages: readonly KnowledgePassage[]): Promise<KnowledgeRoleEvidence[]> {
  if (!validateV2Passages(passages)) return fail('INVALID_SNAPSHOT')
  if (passages.length === 0) return []
  const byDocument = new Map<string, KnowledgePassage[]>()
  for (const passage of passages) {
    const list = byDocument.get(passage.documentId) ?? []
    list.push(passage)
    byDocument.set(passage.documentId, list)
  }
  const documents: KnowledgeRoleEvidence[] = []
  for (const [documentId, expected] of byDocument) {
    const source = await readSource(store, documentId)
    if (source === 'stale' || source === 'incomplete' || source === 'ineligible') return fail('SOURCE_STALE')
    for (const passage of expected) {
      const chunk = source.chunks.find(item => item.id === passage.chunkId)
      if (!chunk || chunk.text !== passage.text || chunk.ordinal !== passage.chunkIndex) return fail('SOURCE_STALE')
      if (source.doc.fileName !== passage.fileName) return fail('SOURCE_STALE')
      if (hash(chunk.text) !== passage.contentHash) return fail('SOURCE_STALE')
      if (source.chunks.length !== passage.documentChunkCount) return fail('SOURCE_STALE')
      if (source.chunkSetHash !== passage.documentChunkSetHash) return fail('SOURCE_STALE')
    }
    documents.push({ id: documentId, corpusKind: source.doc.corpusKind, materialRole: source.doc.materialRole ?? null })
  }
  return documents
}

function validateV1(snapshot: GenerationKnowledgeSnapshotV1): GenerationKnowledgeItem[] {
  if (!Array.isArray(snapshot.items) || typeof snapshot.query !== 'string'
    || !Number.isSafeInteger(snapshot.topK) || snapshot.topK < 1 || snapshot.topK > 100
    || snapshot.items.length > snapshot.topK || snapshot.state !== (snapshot.items.length ? 'stored' : 'empty')
    || snapshot.items.some((item, index) => item.rank !== undefined && item.rank !== index + 1)) {
    return fail('INVALID_SNAPSHOT')
  }
  if (new Set(snapshot.items.map(item => item.chunkId)).size !== snapshot.items.length) return fail('INVALID_SNAPSHOT')
  return snapshot.items
}

// Legacy v1 whole-library snapshots are only verified structurally + by chunk text/hash (no LanceDB revisions).
async function verifyWholeLibrary(projectStorageRoot: string, snapshot: GenerationKnowledgeSnapshotV1): Promise<void> {
  const items = validateV1(snapshot)
  if (items.length === 0) {
    if (snapshot.storageState !== 'absent' && snapshot.storageState !== 'empty') return fail('SOURCE_STALE')
    return
  }
  const store = getKnowledgeStoreForRoot(projectStorageRoot)
  for (const item of items) {
    const source = await readSource(store, item.documentId)
    if (typeof source === 'string') return fail('SOURCE_STALE')
    const chunk = source.chunks.find(entry => entry.id === item.chunkId)
    if (!chunk || chunk.text !== item.text || chunk.ordinal !== item.chunkIndex) return fail('SOURCE_STALE')
    if (source.doc.fileName !== item.fileName) return fail('SOURCE_STALE')
    if (hash(chunk.text) !== item.contentHash) return fail('SOURCE_STALE')
    if (source.chunks.length !== item.documentChunkCount) return fail('SOURCE_STALE')
    if (source.chunkSetHash !== item.documentChunkSetHash) return fail('SOURCE_STALE')
  }
}

export async function verifyGenerationKnowledge(input: {
  projectStorageRoot: string
  snapshot: GenerationKnowledgeSnapshot
}): Promise<KnowledgeRoleEvidence[] | undefined> {
  const { projectStorageRoot, snapshot } = input
  switch (snapshot.version) {
    case 1:
      await verifyWholeLibrary(projectStorageRoot, snapshot)
      return undefined
    case 2: {
      if (!validateV2Passages(snapshot.passages)) return fail('INVALID_SNAPSHOT')
      if (snapshot.passages.length === 0) return []
      let store: SqliteKnowledgeStore
      try {
        store = getKnowledgeStoreForRoot(projectStorageRoot)
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('GENERATION_KNOWLEDGE_')) throw error
        return fail('READ_FAILED')
      }
      return await verifyPassages(store, snapshot.passages)
    }
    default:
      return fail('INVALID_SNAPSHOT')
  }
}
