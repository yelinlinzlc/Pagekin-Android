# P2-8b 归档知识库快照格式与 API（`host/archive` ↔ `host/knowledge`）

## 1. 上游桌面格式（基线）

桌面 `.ainovel`（store-only ZIP + `manifest.json`）通过 `electron/services/portable-project-assets.ts` 写入
`portable-knowledge-source.json`（disposition `knowledge-source`），并由 `electron/vector-store.ts` 的
`parsePortableKnowledgeSnapshot` / `serializePortableKnowledgeSnapshot` 严格校验：

```json
{
  "version": 1,
  "documents": [
    {
      "docId": "…",
      "fileName": "世界观.txt",
      "corpusKind": "reference | project-knowledge | unknown",
      "materialRole": "author-material | finalized-chapter（可省略）",
      "chunks": [{ "chunkIndex": 0, "text": "…" }],
      "copy": { "content": "…", "indexedHash": "<sha256>", "edited": false, "indexDirty": false }
    }
  ]
}
```

- 键集合精确（多/少字段都拒绝）；`documents` 按 `docId.localeCompare` 排序；`chunkIndex` 必须为 `0..n-1` 且 `chunks` 非空。
- `docId`/`fileName`/chunk `text` 非空、不含 NUL；`fileName` ≤512 且不能是 POSIX/Windows 绝对路径（`../` 等仅作标签允许）。
- `copy` 可选；`indexedHash` 为 64 位小写 hex；`!indexDirty` 时必须等于 `sha256(content)`。
- **上游快照不包含向量、模型指纹、嵌入空间或 `title/sourceType/chapter*` 等 host 元数据**；桌面恢复时用分块文本重建 LanceDB（无向量，需后续重新嵌入）。恢复端（`project-restore-service.ts`）禁止归档含 `lancedb/`、`embedding-spaces.json`、`vectors.json*`；`.ai-novel/` 下除 transfer authority 外均为保留路径；非空快照原样走 `restorePortableKnowledgeSnapshot`，损坏/缺字段一律映射 `PORTABLE_RESTORE_INVALID`。
- 归档历史固定记录 `omittedItems: [{ id: 'vectors', reason: 'rebuild-stale' }, …]`（向量从不进上游快照）。

## 2. Android 归档格式（P2-8b）

Android 宿主知识库位于 `<project>/.ai-novel/knowledge.db`（`@pagekin/host-knowledge` 的 `kb_*` 表，P2-7b）。
`host/archive` 导出/恢复时保持上游条目不变，并附加一个**可选兼容侧车**：

| 归档条目 | disposition | 何时写入 | 恢复落点 / 语义 |
| --- | --- | --- | --- |
| `portable-knowledge-source.json` | `knowledge-source` | **始终**（无/空知识库为 `{"version":1,"documents":[]}\n`，与 P2-8 字节一致） | 移到 `.ai-novel/portable-knowledge-source.json`；非空时由 Android 适配层导入 `knowledge.db` |
| `temp/portable-knowledge-vectors.json` | `knowledge-source` | 仅当 `knowledge.db` 有文档（`documents > 0`） | 移到 `.ai-novel/temp/portable-knowledge-vectors.json`；恢复读取后保留（幂等重放校验条目哈希）；桌面把顶层 `temp/` 视为省略目录，重导出不会 `PORTABLE_ASSET_UNSAFE` |

侧车 `temp/portable-knowledge-vectors.json`（严格键集合，按 `docId` 排序；UTF-8，序列化为 `JSON.stringify(parsed) + "\n"`）：

```json
{
  "version": 1,
  "embeddingSpace": {
    "modelFingerprint": "openai|https://api.example/v1|bge-m3",
    "distanceMetric": "l2",
    "vectorDimension": 1024,
    "modelName": "bge-m3"
  },
  "documents": [
    {
      "docId": "…",
      "metadata": {
        "title": "…",
        "sourceType": "finalized | planning | reference | split | legacy",
        "sourceRef": "（可选，非空字符串）",
        "chapterNumber": 1,
        "chapterTitle": "（可选，非空字符串）",
        "revision": 1,
        "contentHash": "（可选，64 hex）"
      },
      "vectors": [{ "chunkIndex": 0, "f32": "<base64>" }]
    }
  ]
}
```

- 无活跃嵌入空间时 `embeddingSpace: null`，所有 `vectors` 为空数组。
- `vectors[].f32` 是该分块活跃向量的 little-endian Float32 字节（`vectorDimension * 4` 字节）的**规范 base64**；解析时校验 base64 规范性、字节长度、全部值为有限数（拒绝 NaN/Inf）。
- `vectors` 严格按 `chunkIndex` 递增；`docId` 集合必须与 `portable-knowledge-source.json` 完全一致，`chunkIndex` 必须在对应文档分块范围内。非法侧车抛 `PORTABLE_KNOWLEDGE_VECTORS_INVALID`（恢复对外映射 `PORTABLE_RESTORE_INVALID`）。
- 侧车不改变上游快照 schema：桌面可忽略侧车并按纯文本恢复 Android 导出的归档（知识仍在，向量重建）；Android 也可恢复桌面仅含 `portable-knowledge-source.json` 的归档（文本入库、vectorless）。
- 归档条目 `knowledge.db` / `knowledge.db-wal` / `knowledge.db-shm` / `knowledge.db-journal` 在恢复端视为保留存储名（与 `lancedb/`、`embedding-spaces.json`、`vectors.json*` 同级拒绝 `PORTABLE_RESTORE_INVALID`），防止归档注入宿主知识库文件。

## 3. 导出（`exportProjectArchive`）

1. 默认 `assets` 包装上游 `createPortableProjectAssetProvider()`；上游 `portable-project-assets.ts` 在构建期只读适配：
   - `../vector-store` 的 portable 知识函数重定向到 `src/knowledge-adapter.ts`（SQLite `knowledge.db`）；
   - `.ai-novel` 顶层已知省略列表追加 `knowledge.db`、`knowledge.db-wal`、`knowledge.db-shm`、`knowledge.db-journal`。
2. 适配层把 `knowledge.db`（连同已存在的 `-wal`/`-shm`）复制到系统临时目录的独立副本后读取（**源项目零修改**，包含未 checkpoint 的 WAL 数据），用 `@pagekin/host-knowledge` 的 `exportPortableKnowledge` 生成：
   - 上游快照 `{version:1, documents}`（校验失败如绝对路径 `fileName` 抛 `PORTABLE_KNOWLEDGE_INVALID`）；
   - 侧车向量/元数据（仅当有文档）。
3. `knowledge.db` 不存在（包括仅有桌面遗留 `.ai-novel/lancedb/`、`embedding-spaces.json`、`vectors.json` 的旧项目）→ 返回上游空快照、不写侧车；遗留 LanceDB **被忽略**（不读取、不迁移，保持 `omittedItems` 的 `vectors: rebuild-stale`），不再触发 `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE`。
4. 空知识库（`knowledge.db` 存在但 0 文档）与无知识库项目产出**逐字节相同**的归档。
5. 文件顺序：`avatars → raw assets → portable-knowledge-source.json → temp/portable-knowledge-vectors.json → portable-runtime-freeze.json`。

## 4. 恢复（`restoreProjectArchive`）

1. 上游 `restoreProjectService` 解包/校验/升级/安装流程不变；构建期适配：
   - `../vector-store` 知识函数重定向到 `src/knowledge-adapter.ts`；
   - `restorePortableKnowledgeSnapshot` 后生成的 `knowledge.db`（及 `-wal`/`-shm`/`-journal`）纳入 `attempt` 捕获，随上游安装逻辑落入新副本；任何失败由上游 `cleanupAttempt` 清理（无半成品/无 journal/无 staging）；
   - 归档内 `knowledge.db*` 条目加入禁止集合（`PORTABLE_RESTORE_INVALID`）。
2. 适配层行为（`restorePortableKnowledgeSnapshot(storage, snapshot)`，`storage = staging/.ai-novel`）：
   - 解析上游快照（非法 → `PORTABLE_KNOWLEDGE_INVALID` → 上游映射 `PORTABLE_RESTORE_INVALID`）；若 `.ai-novel/temp/portable-knowledge-vectors.json` 存在则严格解析并与快照一致性校验（非法 → `PORTABLE_KNOWLEDGE_VECTORS_INVALID` → `PORTABLE_RESTORE_INVALID`）。
   - `documents.length === 0`：不创建 `knowledge.db`（与 P2-8 恢复布局逐字节一致；空归档恢复不产生知识库文件）。
   - 非空：在 staging 新建 `knowledge.db`，用 `@pagekin/host-knowledge` 的 `importPortableKnowledge`（内部 `addChunks`）逐文档导入文档/分块/副本/元数据；最后重新导出快照与归档快照逐字节比对，不一致抛 `PORTABLE_KNOWLEDGE_REBUILD_FAILED`。
3. **向量复用规则（二选一，全局一致）**：

   | 条件 | 结果 |
   | --- | --- |
   | 侧车存在且 `embeddingSpace` 有效；侧车覆盖所有文档的**每一个**分块且维度一致；且（如调用方指定）`expectedEmbeddingSpace` 的 `modelFingerprint` + `distanceMetric`（默认 `l2`）+ `vectorDimension` 全部匹配 | `vectorState: 'reused'`：向量写入该嵌入空间并激活（`embeddedChunks = chunks`）。之后宿主用同一指纹/维度的 embedder 查询时直接走语义检索（`score > 0.5`），无需重建 |
   | 侧车缺失（桌面归档）、无向量、覆盖不完整（`partial`）、或 `expectedEmbeddingSpace` 不匹配 | `vectorState: 'pending'`：全部文档文本入库，`vector_state='pending'`、无活跃空间（`vectorlessCount = chunks`）；全文检索立即可用；`getVectorlessCount(embedder)` 报告全部待建；`backfillVectors(embedder)` 后可语义检索 |
   | 空快照 / 无快照 | `vectorState: 'none'` |

   宿主接入时可在恢复前把当前已配置 embedding 的 `embeddingSpace` 传给 `expectedEmbeddingSpace` 做门控；不传时仅校验归档侧车自洽即复用（后续查询若模型不同，host-knowledge 自然按空间指纹不匹配视为 vectorless，可再次 backfill）。
4. 幂等重放：上游 `installedReceipt` 调用适配层 `verifyPortableKnowledgeSnapshot(storage, snapshot)`，重新读取目标 `.ai-novel/knowledge.db` 导出快照并与归档快照逐字节比较；一致返回原 receipt，不一致/缺失按上游 `PORTABLE_RESTORE_TARGET_EXISTS` 语义处理。
5. `restoreProjectArchive` 返回值新增 `knowledge: RestoredKnowledgeOutcome | null`（从恢复后的 `knowledge.db`/快照推导）：`{ documents, chunks, vectorChunks, vectorState, embeddingSpace }`；归档无知识快照条目（旧桌面 fixture）为 `null`。

## 5. `inspectArchive` 知识库统计

`ArchiveInspection.knowledge`（始终存在）：

```ts
interface ArchiveKnowledgeInspection {
  present: boolean                 // 归档含 portable-knowledge-source.json
  valid: boolean                   // 快照与侧车（若存在）均可严格解析
  error: string | null             // PORTABLE_KNOWLEDGE_INVALID / PORTABLE_KNOWLEDGE_VECTORS_INVALID / PORTABLE_RESTORE_INVALID
  documentCount: number
  chunkCount: number
  hasVectors: boolean              // 侧车含有效 embeddingSpace 且至少 1 条向量
  vectorChunkCount: number
  embeddingSpace: { modelFingerprint; distanceMetric; vectorDimension; modelName } | null
  vectorState: 'ready' | 'partial' | 'vectorless' | 'none'
}
```

- `inspectArchive` 对损坏快照**不抛错**，以 `valid: false, error` 报告（仍校验 ZIP 结构/manifest/payload 哈希）；`verifyArchive` = `inspectArchive({ verifyPayload: true })` 同上。
- 恢复端对同一损坏快照抛 `PORTABLE_RESTORE_INVALID` 且不留任何半成品。

## 6. 错误码速查（P2-8b）

| 场景 | 内部错误 | 对外（导出/恢复/检查） |
| --- | --- | --- |
| 快照 JSON/字段/绝对路径文件名/重复文档/chunkIndex 非法 | `PORTABLE_KNOWLEDGE_INVALID` | 导出透传；恢复 `PORTABLE_RESTORE_INVALID`；inspect `knowledge.valid=false` |
| 侧车 JSON/缺字段/未知文档/chunkIndex 越界/base64 长度/维度/NaN | `PORTABLE_KNOWLEDGE_VECTORS_INVALID` | 恢复 `PORTABLE_RESTORE_INVALID`；inspect `knowledge.valid=false, error='PORTABLE_KNOWLEDGE_VECTORS_INVALID'` |
| 重建后快照与归档快照不一致 | `PORTABLE_KNOWLEDGE_REBUILD_FAILED` | 恢复 `PORTABLE_RESTORE_INVALID` |
| staging 中已存在 `knowledge.db*`/`lancedb`/旧向量文件 | `PORTABLE_KNOWLEDGE_TARGET_EXISTS` | 恢复 `PORTABLE_RESTORE_INVALID` |
| 归档含 `knowledge.db*` / `lancedb/` / 旧向量文件条目 | 上游保留名检查 | 恢复 `PORTABLE_RESTORE_INVALID`（无残留） |
| `knowledge.db` 损坏/不可读/非普通文件 | `PORTABLE_KNOWLEDGE_INVALID` | 导出失败、无归档/无 staging |
