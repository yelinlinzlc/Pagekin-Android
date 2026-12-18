# @pagekin/host-knowledge（P2-7 知识库向量检索替代层）

书童 Pagekin 安卓移植宿主侧知识库包：**LanceDB → SQLite（`kb_*` 表）+ 进程内 Float32 余弦精确检索 + 本地全文降级 + 可中断续跑的向量重建**。
零运行时依赖（只用 Node 内置模块与项目 DB）；上游纯 TS 模块在构建期通过 esbuild alias 只读打入，保持分块 / 查询拆词 / BM25 / RRF 融合 / 时间线 lane 语义一致。

- 入口：`dist/index.mjs`（ESM bundle **201,439 B**，含类型 `dist/index.d.ts` / `dist/types.d.ts`）
- 上游参考：`electron/knowledge-base.ts`、`electron/vector-store.ts`、`electron/services/knowledge-word-search.ts` 等（只读，未改动）
- P2-8b 增量：`src/portable.ts` 新增便携知识库快照导出/导入（归档 `portable-knowledge-source.json` + 可选向量侧车 `temp/portable-knowledge-vectors.json`），供 `host/archive` 使用（见下「便携知识库快照」）

## 用法

```js
import Database from '../sqlite/dist/index.mjs' // 或任意 better-sqlite3 兼容连接（项目 DB）
import { createSqliteKnowledgeStore, createModelEmbedder, createHttpReranker } from '@pagekin/host-knowledge'

const db = new Database(projectDbPath) // WAL 项目库
const embedder = createModelEmbedder({          // 默认用上游 electron/embedding.ts 的 generateEmbeddings（OpenAI/Gemini HTTP）
  protocol: 'openai',
  model: { provider: 'openai', baseUrl: 'https://api.example/v1', apiKey: '...', modelName: 'bge-m3', embeddingOptions: { chunkSize: 500, chunkOverlap: 50, batchSize: 50 } },
})
const store = createSqliteKnowledgeStore({
  db,
  embedder,                                      // 可注入任意 { modelFingerprint, embed(texts, {signal}) } 假 embedder
  reranker: createHttpReranker({ baseUrl: 'https://rerank.example/v1', apiKey: '', modelName: 'reranker' }), // 可选
})

const imported = await store.importText({ text, fileName: '第3章 夜探.txt', title: '夜探', sourceType: 'finalized', chapterNumber: 3 })
const hits = await store.search('夜航照明', {
  topK: 5,
  filters: { beforeChapter: 3, lanes: ['author', 'history'], sourceTypes: ['finalized', 'planning'] }, // 时间线隔离
})
const fts = await store.searchKnowledgeFTS('渡口的账本', { topK: 5, excludedCorpusKinds: ['reference'] })

// 换模型 / 维度后旧向量视为过期；可中断续跑并持久化进度
const status = store.getVectorlessCount(embedder)
const p1 = await store.processPending({ embedder, limit: 2 })          // 处理一部分，进度写入 kb_meta.rebuild_*
store.requestStopRebuild()                                             // 停标记（kb_meta.rebuild_stop_requested）
const done = await store.backfillVectors(embedder)                     // 补齐剩余并激活新代际
```

## 公开 API（`SqliteKnowledgeStore`）

| 分组 | 方法 |
| --- | --- |
| 生命周期 / 钩子 | `ensureSchema`、`close`（只清缓存）、`setEmbedder/getEmbedder`、`setReranker/getReranker`、`onProgress` |
| 导入 | `importText`、`importReferenceText`（拆书参考，stableKey 派生 docId、幂等/冲突）、`importPlanningMaterial`、`planningImportConflicts`、`addChunks`；便携快照 `exportPortableKnowledge` / `importPortableKnowledge`（见下） |
| 文档 / 副本 | `listDocuments(filters?)`、`getDocument`、`getChunks`、`readDocumentCopy`、`saveDocumentCopy`、`replaceDocumentChunks`、`removeDocument`、`clearKnowledgeBase`、`getDocumentIntegrity`、`getDocumentStatus`、`listStaleDocuments({ includeVectorStale, embedder })` |
| 检索 | `search(query, { topK, queryVector?, embeddingSpace?, filters?, excludedCorpusKinds?, mode?, reranker?, rerank? })`、`searchKnowledgeFTS` |
| 统计 / 空间 | `getKnowledgeStats`、`getVectorlessCount`、`getEmbeddingSpaces`、`planIncrementalEmbedding`、`getEmbeddingProbe`、`getRebuildProgress` |
| 向量补齐 / 重建 | `fillDocumentVectors`、`processPending({ limit, batchSize, onProgress, signal })`、`backfillVectors(embedder, { batchSize, signal, configured, onProgress })`、`requestStopRebuild`、`stopRebuild`、`clearVectorCache`、`getVectorCacheStats` |

纯函数 / 适配器：`embeddingSpaceFor`、`createModelEmbedder`、`usableVectors`、`encodeVector/decodeVector/readVectorInto`、`cosineSimilarity`、`scoreFromCosine`、`scanTopK`、`TopK`、`rankWordRows`、`applyReranker`、`createHttpReranker`、`RerankError`、`RERANK_CANDIDATE_COUNT`；并再导出上游 `chunkText`、`knowledgeTerms`、`fuseRecall`、`knowledgeDocumentRole`、`knowledgeLaneOf`、`hasRequiredApiKey`、`knowledgeFailureCode` 等。

### 时间线隔离（补写第 N 章不返回第 N 章及之后定稿）

- `filters.beforeChapter: N`：对 `materialRole = 'finalized-chapter'` 的文档，要求章节号 `< N`（无章节号的定稿文档被排除）；`author-material` / 参考文档不受此限（可再用 `lanes` / `sourceTypes` / `excludedCorpusKinds` 过滤）。
- `filters.lanes: ['author' | 'history']` + `beforeChapter`（或 `chapterNumber`）：完全复用上游 `knowledgeLaneOf`：作者资料 → `author`；定稿章节 `< N` → `history`；参考文档 / 第 N 章及之后定稿 → 排除。
- `filters.linkedChapters`（Map 或普通对象）：与上游 `FinalizationRepository.knowledgeDocumentChapters()` 对齐，**覆盖**文档自带的 `chapterNumber`；不在 map 中的定稿文档视为章节未知。未传时退回使用文档 `chapter_number`（由导入参数或文件名 `第N章 …` 解析填充）。
- 同一套过滤同时作用于向量路径、全文路径与 `listDocuments`。

### 分数语义

- 向量命中：按 **cosine 相似度**排序（Float32 精确扫描）；`score = 1 / (2 - cosine)`（单调映射，与上游 `1/(1+distance)` 同处 (0.5, 1] 区间，相似段 > 0.5），hit 同时带 `similarity = cosine`。
- 纯全文命中：`score = 0.5`（无 `similarity`），与上游一致。
- 混合检索：上游 `fuseRecall`（RRF k=60，词路先入、向量路覆盖 item 与分数），再按上游规则截断 `topK`；query 拆不出词且有向量结果时只返回向量结果。
- Rerank 钩子：`rerank(query, hits, topK)` 失败（`RerankError` / 任意异常）回退原顺序并给 hit 标记 `rerankFallback`；`topK > 40` 跳过重排（对齐上游 `RERANK_CANDIDATE_COUNT`）。

## 表结构（`kb_` 前缀，只建于传入的项目 DB）

- `kb_documents`：`id, file_name, title, source_type(finalized/planning/reference/split/legacy), source_ref, corpus_kind, material_role, chapter_number, chapter_title, revision, content_hash, file_path, imported_at, updated_at, copy_present, copy_content, copy_indexed_hash, copy_edited, copy_index_dirty, copy_indexed_revision, copy_stale`
- `kb_chunks`：`id, document_id, file_name, corpus_kind, ordinal, text, char_count, token_estimate, embedding BLOB, embedding_model, dim, vector_state(embedded/pending), created_at`
- `kb_embedding_spaces`：代际注册表（`generation, model_fingerprint, distance_metric, vector_dimension, status(active/building/inactive), created_at, model_name`）
- `kb_space_vectors`：非活跃代际的向量（`generation, chunk_id, embedding, dim`）；**活跃代际向量存于 `kb_chunks.embedding`**，切换代际时在同一事务内搬移，不重复存储
- `kb_meta`：`schema_version, index_version`（向量缓存失效键）、`embedding_model, embedding_fingerprint, embedding_dim, embedding_distance_metric, active_generation`、`rebuild_status/generation/model_fingerprint/total/done/processed/failed/started_at/updated_at/stop_requested/error`

完整 DDL 见 `src/schema.ts` 的 `KB_SCHEMA_SQL`。

## 上游模块 alias（构建期只读）

`scripts/build.mjs` 通过 esbuild alias 把 `@upstream/*` 映射到仓库上游纯 TS 模块（`src/shared/knowledge-query.ts`、`knowledge-recall.ts`、`full-text-search.ts`、`knowledge-document-role.ts`、`generation-knowledge.ts`、`embedding-options.ts`、`provider-presets.ts`、`electron/embedding.ts`、`electron/services/knowledge-base-failure.ts` 及其纯依赖）。构建产物无残留 `@upstream/*` 导入、无 `require()`。

## 命令

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\knowledge'
node scripts/build.mjs                 # dist/index.mjs + d.ts + artifacts/build-meta.json
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node scripts/build-compat.mjs          # artifacts/upstream-compat.mjs（上游参照实现，供对照测试）
node --expose-gc --test "test/*.test.mjs"   # 38 用例（6 个测试文件）
node --expose-gc scripts/bench.mjs     # artifacts/bench.json（10k×384 / 10k×1536 / 20k×384）
```

## 便携知识库快照（P2-8b）

```js
import {
  exportPortableKnowledge, importPortableKnowledge,
  parsePortableKnowledgeSnapshot, serializePortableKnowledgeSnapshot,
  parseHostPortableKnowledgeVectors, serializeHostPortableKnowledgeVectors,
} from '@pagekin/host-knowledge'

// 导出：读取 kb_documents/kb_chunks + 活跃向量空间
const exported = exportPortableKnowledge(store)
// exported.snapshot -> 上游严格格式 { version:1, documents:[{docId,fileName,corpusKind,materialRole?,chunks:[{chunkIndex,text}],copy?}] }（按 docId 排序）
// exported.vectors  -> 可选侧车 { version:1, embeddingSpace:{modelFingerprint,distanceMetric,vectorDimension,modelName}|null,
//                       documents:[{docId, metadata:{title,sourceType,sourceRef?,chapterNumber?,chapterTitle?,revision,contentHash?},
//                                   vectors:[{chunkIndex, f32(base64 of little-endian Float32)}]}] }
// exported.stats    -> { documents, chunks, vectorChunks, hasVectors }

// 导入到空 store（使用 addChunks API，不建 lancedb）：向量仅在侧车完整覆盖所有分块且 expectedEmbeddingSpace
// （可选：modelFingerprint/distanceMetric/vectorDimension）匹配时复用，否则全部按 pending/vectorless 文本入库。
const outcome = await importPortableKnowledge(store, snapshot, vectors /* 可省略 */, { expectedEmbeddingSpace })
// outcome = { documents, chunks, vectorChunks, vectorState: 'reused'|'pending'|'none', embeddingSpace }
```

- `parsePortableKnowledgeSnapshot` 与上游 `electron/vector-store.ts` 校验逐条一致（精确键集合、`chunkIndex` 连续、文件名非空/≤512/非绝对路径、`copy.indexedHash` 规则、按 docId 排序；非法抛 `PORTABLE_KNOWLEDGE_INVALID`）。
- 侧车 `f32` 为 little-endian Float32 的规范 base64（长度 `vectorDimension*4`，全有限值）；解析严格校验未知键/缺失字段/docId 集合与快照一致/`chunkIndex` 在文档分块范围内/维度一致，非法抛 `PORTABLE_KNOWLEDGE_VECTORS_INVALID`。
- 导出只读：`host/archive` 侧从 `knowledge.db` 临时副本读取；`exportPortableKnowledge` 本身只执行 SELECT。

## 已知差异 / 未完成项

- 精确暴力检索（无 ANN 索引）；无持久化向量索引，向量以 Float32 BLOB 持久化，首次检索按 `index_version` 惰性构建进程内矩阵缓存（每次写入递增失效）。
- 桌面 LanceDB 索引与 `embedding-spaces.json` **不迁移**，旧项目需重新导入 / 重建向量；`kb_documents` 与桌面 `knowledge-copies/` 目录不互通（归档时桌面只认 `portable-knowledge-source.json` 的文档/分块文本，向量需重建）。
- 入口 `dist/index.mjs` 的 `store.ts` 不包含 `captureKnowledge` 快照冻结/校验、`import_reference_documents` 回执表与后台 tidy 调度——需在 host-entry 适配层补齐（详见验收记录 §7）；便携快照已由 `portable.ts` 补齐并通过 `host/archive` 验收。
