# @pagekin/host-archive（P2-8 项目便携归档/恢复独立包 · P2-8b 归档知识库快照）

书童 Pagekin 安卓移植宿主侧**独立可测试**归档包：用 esbuild 把上游真实归档/恢复代码
（`electron/services/portable-project-archive.ts`、`portable-project-format.ts`、`project-archive-service.ts`、
`project-restore-service.ts`、`portable-project-assets.ts`、`sqlite-project-migration.ts` + 迁移链 M00–M12 等）
只读打包成单文件 ESM（`dist/pagekin-archive.mjs`），配 `@pagekin/host-sqlite`（`better-sqlite3` → `node:sqlite`）、
`@pagekin/host-knowledge`（SQLite `kb_*` 知识库，`<project>/.ai-novel/knowledge.db`）与 `@pagekin/electron-shim`。
与桌面版导出/恢复 **同一 `.ainovel` 归档格式**；**非空 SQLite 知识库可导出/恢复**（上游
`portable-knowledge-source.json` + 可选 Android 向量侧车 `temp/portable-knowledge-vectors.json`）。

- 目标运行时：Node **24.5.0**（Android nodejs-mobile）；本机验证 Node **v26.13.0** / SQLite 3.54.0 / esbuild 0.28.2
- 入口：`dist/pagekin-archive.mjs`（单文件 ESM，**1,209,127 B**，SHA-256 `0658b669ce758bb5…`）；测试：`test/`（`node --test`，**33 通过 / 0 失败** = P2-8 25 + P2-8b 8）
- 知识库快照格式与 API 细节：见 [`KNOWLEDGE-PORTABLE.md`](./KNOWLEDGE-PORTABLE.md)
- 上游未改动；仅改动 `安卓移植/host/archive/` 与 `安卓移植/host/knowledge/`（新增 portable 导出/导入）

## 快速命令

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\archive'
# 先确保 host/knowledge/dist 已构建（P2-8b 起 build.mjs 会校验并 alias 它）
node scripts/build.mjs                # dist/pagekin-archive.mjs + artifacts/test-fixture-builder.mjs + artifacts/build-meta.json
node scripts/scan-bundle.mjs          # 残留 specifier / shim 解析扫描（23/23 PASS）
node --test test/                     # 33 通过 / 0 失败（旧 25 + P2-8b 8）
node scripts/bench.mjs                # 无 KB 管线性能/大小 → artifacts/bench-report.json
node scripts/bench-knowledge.mjs      # 30 文档/90 分块/64 维 KB 归档基准 → artifacts/bench-knowledge.json
node scripts/verify-upstream-fixtures.mjs   # 直接恢复 3 个桌面真实 .ainovel fixture → schema 13
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json   # 0 错误
```

## 公开 API（`import ... from './dist/pagekin-archive.mjs'`）

### 高层封装（本包）

```ts
// 导出（同线程调用上游 exportPortableProject + createPortableProjectAssetProvider）
const result = await exportProjectArchive({
  projectPath,            // 规范项目根（含 .ai-novel/project.json + project.db）
  outFile,                // 或 outDir（二选一）：outDir 自动命名 <project_core.project_name>-<UTC时间戳>.ainovel，重名 -2/-3
  snapshotGeneration, now, signal, onProgress(phase, round), __testHooks,
  admitSourceLedger,      // 可选：宿主已打开项目库时注入 ledger admission
})
// → { archivePath, archiveByteSize, receipt, elapsedMs }

// 恢复到新副本（上游 restorePortableProject；新 projectId、新 project.json，不覆盖已有作品）
const restored = await restoreProjectArchive({
  archivePath,
  targetRoot,             // 或 targetParentDir（二选一）：在父目录内挑可用 <suggestedName>[-N]
  suggestedName, newProjectId, signal, now, onProgress({phase, archivePath, targetRoot}), __testHooks,
  expectedEmbeddingSpace, // 可选：{ modelFingerprint, distanceMetric?, vectorDimension? }；不匹配则向量不复用（文本入库 pending）
})
// → { archivePath, projectPath, receipt, elapsedMs, knowledge }
// receipt   = { originProjectId, targetProjectId, targetProjectRoot, snapshotGeneration, portableDatabaseSha256, requiresRuntimeFreezeGuard: true }
// knowledge = { documents, chunks, vectorChunks, vectorState: 'reused'|'pending'|'none', embeddingSpace } | null（无知识快照条目时为 null）

// 只读校验/预览（不落盘）
const inspection = await inspectArchive(archivePath, { verifyPayload?: boolean, includeProjectName?: boolean })
const verified = await verifyArchive(archivePath)   // = inspectArchive(..., { verifyPayload: true })：逐条 payload SHA-256 + ZIP CRC-32 + size

// 交互式包装：通过插件式 dialog hooks（或 electron-shim host dialog 钩子）选择路径
const picked = await exportProjectArchiveInteractive({ projectPath, suggestedName, defaultDir })
const restoredPicked = await restoreProjectArchiveInteractive({ openTitle?, directoryTitle?, onProgress? })
// 取消 → { canceled: true }；成功 → { canceled: false, ...result }

// 宿主配置（dataDir / 平台信息 / dialog hooks / 通知 hook）
configureArchiveHost({ dataDir, platform, version, locale, isPackaged, dialogs, notify })
setArchiveDialogHooks({ pickSavePath, pickOpenPath, pickDirectory })   // 同步或异步；返回 null/'' 视为取消；传 null 清除
notifyArchiveHost({ id, title, body, silent })                        // 默认静默 no-op；有自定义/垫片 notify 才触发
```

`inspectArchive` 返回 `{ archivePath, archiveByteSize, archiveSha256, manifestSha256, formatVersion, sourceSchemaVersion,
currentSourceSchema, originProjectId, snapshotGeneration, createdAt, declaredUncompressedBytes, declaredCompressedBytes,
entries[{path,byteSize,compressedSize,sha256,disposition,payloadVerified}], semanticCounts, omittedItems,
transferReceiptIds, historyProjectionIds, projectName, knowledge, payloadVerified, elapsedMs }`。

`knowledge`（P2-8b，始终存在）= `{ present, valid, error, documentCount, chunkCount, hasVectors, vectorChunkCount,
embeddingSpace: { modelFingerprint, distanceMetric, vectorDimension, modelName } | null, vectorState: 'ready'|'partial'|'vectorless'|'none' }`：
- `present`：归档含 `portable-knowledge-source.json`（旧桌面 fixture 为 `false`）；`valid=false` 时 `error` 为
  `PORTABLE_KNOWLEDGE_INVALID` / `PORTABLE_KNOWLEDGE_VECTORS_INVALID` / `PORTABLE_RESTORE_INVALID`（inspect 不抛错，
  恢复端对同类归档抛 `PORTABLE_RESTORE_INVALID` 且不留半成品）。
- `hasVectors / vectorChunkCount / vectorState`：`ready` = 侧车覆盖全部 chunk（模型/维度匹配时可复用）；`partial` = 仅部分
  chunk 有向量（恢复时按统一规则降级为 pending 文本入库）；`vectorless` = 有文档无向量（桌面归档/待重建）；
  `none` = 无文档或无快照。

### 低层/上游复用导出

`exportPortableProject`、`restorePortableProject`、`writePortableProjectArchive`、`extractPortableProjectArchive`、
`createPortableProjectAssetProvider`、`sanitizePortableDatabase`、`assertPortableExportPaths`、
`parsePortableProjectManifest`、`portablePathKey`、`parsePortableTransferAuthority`、`parsePortableRuntimeFreeze`、
`parseCanonicalProjectManifest`、错误类（`PortableProjectArchiveError` / `ProjectArchiveServiceError` /
`ProjectRestoreServiceError` / `ArchiveUsageError` / `ArchiveOperationAbortedError`）与常量
（`PORTABLE_SOURCE_SCHEMA_VERSION=13`、`PORTABLE_READABLE_SOURCE_SCHEMA_VERSIONS=[7..13]`、`ARCHIVE_EXTENSION='ainovel'` 等）。

P2-8b 新增再导出（来自 `@pagekin/host-knowledge` / `src/knowledge-adapter.ts`）：
`PORTABLE_KNOWLEDGE_VECTORS_PATH='temp/portable-knowledge-vectors.json'`、`KNOWLEDGE_DATABASE_FILE='knowledge.db'`、
`parsePortableKnowledgeSnapshot`、`serializePortableKnowledgeSnapshot`、`parseHostPortableKnowledgeVectors`、
`serializeHostPortableKnowledgeVectors`；类型 `PortableKnowledgeSnapshot`、`HostPortableKnowledgeVectors`、
`ExpectedEmbeddingSpace`、`RestoredKnowledgeOutcome`、`ArchiveKnowledgeInspection`。完整清单见 `src/index.ts`。

### 错误与取消

| 场景 | 抛出 |
| --- | --- |
| 用法/参数错误 | `ArchiveUsageError`：`ARCHIVE_PROJECT_REQUIRED` / `ARCHIVE_EXPORT_TARGET_REQUIRED` / `ARCHIVE_RESTORE_TARGET_REQUIRED` / `ARCHIVE_PATH_REQUIRED` / `ARCHIVE_TARGET_AMBIGUOUS` |
| 导出目标已存在（任一方式都不覆盖） | `PORTABLE_ARCHIVE_TARGET_EXISTS` |
| 导出目标/临时目录在源项目内 | `ProjectArchiveServiceError('PORTABLE_TARGET_INSIDE_SOURCE')` |
| 导出被 `AbortSignal` 取消 | `ArchiveOperationAbortedError`（code `ARCHIVE_OPERATION_ABORTED`；不发布半成品，清理 staging） |
| 恢复被取消（预取消或阶段间取消） | `ProjectRestoreServiceError('PORTABLE_RESTORE_CANCELLED')` |
| 恢复目标已存在（非同一归档已装好） | `PORTABLE_RESTORE_TARGET_EXISTS`（或目标为不安全路径 `PORTABLE_RESTORE_UNSAFE_TARGET`） |
| 存档损坏 / 校验和不符 / 篡改 / 非法路径（zip-slip）/ 非 store 压缩 | `PortableProjectArchiveError('PORTABLE_ARCHIVE_INVALID')`；超限 `PORTABLE_ARCHIVE_LIMIT_EXCEEDED` |
| 更新版本书童导出的存档（schema > 13 或 formatVersion != 1） | `PORTABLE_SCHEMA_UNSUPPORTED`（不是"坏包"） |
| 缺必需条目（如 transfer-authority / freeze / project.db） | `PORTABLE_RESTORE_INVALID` |
| 恢复的旧 schema（7–12）| 自动升级到 13；损坏的旧库/审修证明 → `PORTABLE_RESTORE_INVALID` |
| 缺归档文件 | `restoreProjectArchive` 透传 `ENOENT`（`path`=归档）；`inspectArchive` 抛 `PORTABLE_RESTORE_ARCHIVE_MISSING` |
| 知识库快照/侧车损坏、缺字段、非法路径文件名、未知文档、chunkIndex 越界、维度/NaN 非法 | 导出 `PORTABLE_KNOWLEDGE_INVALID`（不产归档）；恢复统一 `PORTABLE_RESTORE_INVALID`（无 staging/target/journal 残留）；inspect 以 `knowledge.valid=false, knowledge.error` 报告 |
| 归档含保留知识库存储条目（`knowledge.db*`、`lancedb/`、`embedding-spaces.json`、`vectors.json*`） | 恢复 `PORTABLE_RESTORE_INVALID`（条目在校验阶段即拒绝） |
| 旧桌面 `.ai-novel/lancedb` 遗留目录 / 模型不匹配 / 桌面纯文本归档 | **不报错**：导出忽略遗留 LanceDB（空快照，`vectors: rebuild-stale`）；恢复文本入库并标记 vectorless/pending（全文检索可用，可 backfill） |

`describeArchiveError(error)` / `archiveErrorCode(error)` 统一归一 `{name, code, message, path}`（兼容仅把 code 写在 message 的上游错误）。

## 归档格式（上游 `.ainovel`，store-only ZIP + manifest）

```text
manifest.json                                  # 第一个条目；JSON（见下）
project.db                                     # portable-database：消毒后的 SQLite 快照（VACUUM，schema v13）
.ai-novel/portable-transfer-authority.json     # transfer-receipt：{version,receiptId,originProjectId,targetProjectId:null,snapshotGeneration,sourceSchemaVersion,portableDatabaseSha256,finalizations[],summarySources[],requiresRuntimeFreezeGuard:true}
portable-runtime-freeze.json                   # history-projection：冻结历史/投影记录（不可重放，仅冻结校验）
portable-knowledge-source.json                 # knowledge-source：{version:1,documents:[...]}（空知识库为 {"version":1,"documents":[]}；桌面严格 schema）
temp/portable-knowledge-vectors.json           # knowledge-source（P2-8b 可选）：仅当有文档；活跃嵌入空间 + 每分块 Float32(base64) 向量 + host 元数据
avatars/...png                                 # avatar-asset：F03 头像文件（来自 character_avatar_assets）
prompts/... skills/... writing-skills.json ... # prompt / skill / author-content：.ai-novel 下白名单原始资产
```

知识库章节详见 [`KNOWLEDGE-PORTABLE.md`](./KNOWLEDGE-PORTABLE.md)：
- **导出**：`<project>/.ai-novel/knowledge.db`（通过临时副本只读读取，含 WAL）→ `portable-knowledge-source.json`（文档/分块/副本）
  + `temp/portable-knowledge-vectors.json`（活跃 `kb_embedding_spaces` 向量按 chunk base64 + `title/sourceType/chapter*/revision/contentHash`）。
  无 `knowledge.db` 或空库：不写侧车，归档与 P2-8 **逐字节一致**；旧 `.ai-novel/lancedb/`、`embedding-spaces.json`、`vectors.json` 被忽略。
- **恢复**：非空快照在 staging 新建 `knowledge.db`（`addChunks` 导入，重建快照与归档逐字节比对），由上游安装进新副本；
  侧车向量仅当覆盖全部分块且 `expectedEmbeddingSpace`（若给出）的 `modelFingerprint`/`distanceMetric`/`vectorDimension` 匹配时复用
  （`vectorState='reused'`，`embeddedChunks=chunks`）；否则全部文本入库并标 `pending/vectorless`（`vectorlessCount=chunks`，
  全文检索可用，`backfillVectors` 重建后可语义检索）。空快照不创建 `knowledge.db`（恢复目录布局与 P2-8 完全一致）。
- 侧车恢复后落在 `.ai-novel/temp/portable-knowledge-vectors.json`（桌面把顶层 `temp/` 当作省略临时目录，重导出兼容）；
  上游 `installedReceipt` 幂等重放通过 `verifyPortableKnowledgeSnapshot` 重新导出目标 `knowledge.db` 比对快照。
- 归档内 `knowledge.db*` 条目与 `lancedb/`/`embedding-spaces.json`/`vectors.json*` 一样在恢复端被拒绝（`PORTABLE_RESTORE_INVALID`）。

`manifest.json` 字段：`formatVersion:1`、`sourceSchemaVersion`（可读 7–13；导出恒为 13）、`originProjectId`、
`snapshotGeneration`、`createdAt`（ISO）、`declaredUncompressedBytes`/`declaredCompressedBytes`、`entries[{path, byteSize, sha256, disposition}]`
（disposition ∈ `portable-database | author-content | knowledge-source | prompt | skill | avatar-asset | transfer-receipt | history-projection`）、
`semanticCounts`、`omittedItems[{id, reason}]`（`vectors/cache` = rebuild-stale；`logs/temp/migration-backups/machine-authority-fields` = exclude-machine-authority）、
`transferReceiptIds`、`historyProjectionIds`。

ZIP 约束（上游 `portable-project-archive.ts`）：仅 store（method 0）、UTF-8 标志、文件名 UTF-8 无 BOM、manifest 必须是第一个条目且唯一；
拒绝加密/数据描述符以外的 flag/注释/目录条目/内部属性/非普通文件 Unix 模式/ZIP64 extra 不符；路径经 `portablePathKey` 校验（拒绝绝对路径、`..`、
Windows 非法字符/保留名/尾随点空格、大小写冲突与文件-目录冲突）；条目数/单条/总量/压缩比限制；
发布用同目录 staging + `linkSync` 原子落盘，不覆盖已有文件。`restore` 先解到目标父目录随机 staging 并逐条核对 SHA-256/CRC/大小，
校验 manifest/authority/freeze/当前 DB 历史，再安装到预留目标目录（`.portable-restore-reservation.json` 标记 + 安装日志，
支持同归档重放幂等与续做），生成新 `projectId` 与新 `.ai-novel/project.json`（永不覆盖已有项目）。

导出前对 SQLite 做消毒（`sanitizePortableDatabase`）：清空 `import_legacy_identity_bridge`、`text_metric_versions`、`llm_calls`；
redacted-projection/historical-nonreplayable 字段做白名单投影或中性化；机器权威字段置空/清空（`secretRef`、`last_error`、
`source_fingerprint`、`execution_owner`、`usage_receipt_json` 等），作者正文与路径样文本字节保留。

## 打包与替换清单

- `src/index.ts` → esbuild → `dist/pagekin-archive.mjs`（ESM，`platform:node`，`target:node22`，`external:['node:*']`，banner 提供
  `createRequire(import.meta.url)` 供打包进来的 CJS `yauzl` 使用）。
- alias：`electron → ../electron-shim/dist/index.mjs`；`better-sqlite3 → ../sqlite/dist/index.mjs`；
  `@pagekin/host-knowledge → ../knowledge/dist/index.mjs`（P2-8b）；`yauzl → node_modules/yauzl/index.js`（本地 npm 纯 JS `yauzl@2.10.0`，去重）；
  `@lancedb/lancedb` / `apache-arrow` 仍保留指向 `src/shims/*-stub.ts` 的 alias 配置，但 P2-8b 重定向后上游
  `vector-store.ts`/`lance-database.ts`/`knowledge-tidy.ts`/`knowledge-word-search.ts` 与两个 stub 均已**不在 bundle 中**（产物无 stub 标记）。
- 构建期**只读上游适配**（`scripts/build.mjs` 的 `archiveKnowledgePlugin`，不修改磁盘上游文件，带锚点断言）：
  1. `portable-project-assets.ts` 与 `project-restore-service.ts` 的 `../vector-store` import → `src/knowledge-adapter.ts`；
  2. `portable-project-assets.ts` 的 `KNOWN_OMITTED_TOP_LEVEL` 追加 `knowledge.db` / `knowledge.db-wal` / `knowledge.db-shm` / `knowledge.db-journal`；
  3. `project-restore-service.ts` 的 staging 生成文件捕获列表追加 `knowledge.db*`（仅捕获未被 attempt 拥有的新文件）；
     归档条目禁止集合追加 `knowledge.db*`（防注入）。
- `node_modules/better-sqlite3` + `node_modules/electron` 转发 shim（`scripts/build.mjs` 生成）：
  `better-sqlite3/index.cjs → ../../../sqlite/dist/index.cjs`；上游 6 处 `createRequire(import.meta.url)('better-sqlite3')`
  在 bundle 中保留为 `requireN("better-sqlite3")`，由该 shim 解析到 `host/sqlite/dist`；`electron` 同理。
- 打包输入 94：上游 `electron/` **41**（`database` 1 + `migrations` 18 + `repositories` 3 + `services` 19，含 `portable-*`/`project-archive-service`/`project-restore-service`/`portable-project-field-policy.json`）
  + 上游 `src/` **38** + 本工程 **8**（含 `src/knowledge-adapter.ts`）+ `node_modules` 4（yauzl/buffer-crc32/fd-slicer/pend）
  + other **3**（`../electron-shim/dist/index.mjs`、`../knowledge/dist/index.mjs`、`../sqlite/dist/index.mjs`）。
- 未打包：`portable-export-host.ts` / `portable-export-worker.ts` / `portable-export-job.ts`（worker_threads 传输改为同线程调用
  `exportPortableProject`，核心逻辑一致）；`project-archive-controller.ts`（dialog/grants/recent/worker 壳，由宿主接入时复用通道或
  用本包 interactive API）；`remembered-dialog` / `external-file-grant-service`（宿主层）；上游 `vector-store.ts`/`lance-database.ts`/`knowledge-tidy.ts`/`knowledge-word-search.ts`（由 SQLite 知识库适配替代）。
- 扫描（`artifacts/scan-report.txt`，**23/23 PASS**）：静态 `electron` import 0、静态 `better-sqlite3` import 0、`require("electron")` 0、
  `import("electron")` 0、`import("better-sqlite3")` 0、静态 `yauzl`/`@lancedb`/`apache-arrow`/`@pagekin/host-knowledge` 0、
  `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE`/`ANDROID_HOST_APACHE_ARROW_UNAVAILABLE` 标记 0；`createRequire` 的
  `require("better-sqlite3")` 6 处全由 `host/archive/node_modules/better-sqlite3` 承接；无桌面 `better-sqlite3` 原生包进入 `require.cache`。

## 接入 host-entry（P2-8 后续集成）

1. 部署 `dist/pagekin-archive.mjs` 到 `app/www/nodejs/pagekin-archive.mjs`，与 `pagekin-host.mjs` 同目录；复用同一份
   `app/www/nodejs/node_modules/better-sqlite3`（转发到部署的 host-sqlite dist）即可；或在 `host/entry/scripts/build.mjs` 中直接
   import 本包源码/产物（electron-shim 通过 `globalThis[Symbol.for('pagekin.electron-shim.runtime.v1')]` 与宿主共享 runtime）。
2. 注册通道（与上游 `project-archive-controller.ts` 契约一致）：
   - `dialog:select-project-archive-export` / `dialog:select-project-archive` / `dialog:select-project-restore-target`：
     可保留上游 grant + 对话框实现，或改为 SAF 选择后调用 `configureArchiveHost({ dataDir, dialogs })` / `setArchiveDialogHooks` 或 electron-shim
     `configureHost({ saveFile, pickFiles, pickDirectory })`（本包 interactive API 直接消费）。
   - `project:archive-export`：校验 `projectAccess.assertCurrentProjectContext(request.projectSession, getCurrentProjectPath())` →
     解析 grant 得到 `targetArchivePath` → 调 `exportProjectArchive({ projectPath, outFile, snapshotGeneration?,
     admitSourceLedger: () => admitWholeLedgerOfOpenProject(projectPath), signal,
     onProgress: (phase, round) => event.sender.send('portable-export:progress', { exportId: request.exportId, phase, round }) })`；
     需要 `PORTABLE_TARGET_INSIDE_SOURCE`/`PORTABLE_ARCHIVE_TARGET_EXISTS` 等原样映射到 `{success:false,error,failure:{code}}`（上游 controller 的 `failure()` 可复用）。
     导出前若宿主知识库（`<project>/.ai-novel/knowledge.db`）存在未 checkpoint 的 WAL，本包会连同 `-wal/-shm` 一起复制到临时副本读取；
     建议仍先确保没有进行中的 kb 重建（上游 `withKnowledgeSourceGate` 已包裹资产阶段；宿主 kb 操作也应经同一 gate/暂停）。
   - `project:archive-restore`：解析 archive/target grant → `restoreProjectArchive({ archivePath, targetRoot, signal,
     expectedEmbeddingSpace: currentEmbedding ? embeddingSpaceFor(protocol, currentEmbedding.model) : undefined, ... })` →
     成功后 `registerRecentProject({ name: readRestoredProjectName(projectPath), path, projectId: receipt.targetProjectId, updatedAt })`；
     返回体可附带 `knowledge: result.knowledge`（`reused`/`pending`/`none`），前端提示「知识库向量已复用 / 需重建」；
     失败时按上游 controller 规则映射（含 `PORTABLE_RESTORE_ARCHIVE_MISSING`、`damagedReviewCycle` 透传）。
   - **知识库生命周期集成（后续步骤）**：`project:archive-restore` 成功安装新副本后，若 `result.knowledge?.documents > 0`，
     宿主若缓存了 `knowledge.db` 连接/`getKnowledgeStore` 条目需在首次打开新项目时按正常 `openEntry` 路径打开（当前 P2-7b 缓存按需打开，无需额外失效）；
     若宿主希望恢复后向量立即复用，需把当前默认 embedding 模型（`kb-controller.getEmbeddingConfig()` → `embeddingSpaceFor(protocol, model)`）
     作为 `expectedEmbeddingSpace` 传入；不配置嵌入模型时可不传，恢复的归档侧车仍保留原嵌入空间（宿主查询时自动按指纹判断是否可用，否则走全文/待重建）。
     恢复后若 `result.knowledge?.vectorState === 'pending'`，UI 可直接调 `kb:get-vector-rebuild-status` / `kb:backfill-vectors` 重建。
   - **桌面兼容注意事项**：Android 导出的 `.ainovel` 含 `temp/portable-knowledge-vectors.json`；桌面恢复会把它放进 `.ai-novel/temp/`，
     上游 `createPortableProjectAssetProvider` 把顶层 `temp/` 当作已知省略目录，因此桌面打开/重导出不会报 `PORTABLE_ASSET_UNSAFE`；
     桌面只读取 `portable-knowledge-source.json` 重建 LanceDB 文本（无向量，需桌面重新嵌入）。桌面导出的归档只含
     `portable-knowledge-source.json`，Android 恢复为文档/分块文本入库 + `vectorState='pending'`，全文检索立即可用，backfill 后语义检索可用。
3. 取消：`onProjectDatabaseBeforeClose` / `app:quit` 时对进行中的导出/恢复调 `AbortController.abort()`；导出抛
   `ARCHIVE_OPERATION_ABORTED`，恢复抛 `PORTABLE_RESTORE_CANCELLED`。注意导出只在阶段间与发布前检查取消，单个大文件/SQLite 备份过程不可中断。
4. 进度/通知：导出 `onProgress(phase, round)` 直接映射 `portable-export:progress`；恢复提供粗粒度 `start→extracted→installing→reserved→committed→done`；
   完成/失败通知用 `configureArchiveHost({ notify })` 或 electron-shim `configureHost({ notify })`。
5. 错误映射：用 `describeArchiveError` / `archiveErrorCode`；恢复缺归档为 `ENOENT`（带 path），映射到 `PORTABLE_RESTORE_ARCHIVE_MISSING`；
   知识库快照/侧车损坏在恢复统一为 `PORTABLE_RESTORE_INVALID`，导出为 `PORTABLE_KNOWLEDGE_INVALID`（已登记/可归为 `PORTABLE_EXPORT_FAILED`）；
   `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE` 已不再产生（vector-store 链路不再进 bundle）。

## 已知限制（摘要）

- **旧桌面 LanceDB 目录不迁移**：项目若遗留 `.ai-novel/lancedb/`、`embedding-spaces.json`、`vectors.json`（P2-7b 未迁移的桌面数据），
  导出会**忽略**它们并产出空知识库快照（manifest `omittedItems` 仍有 `vectors: rebuild-stale`），不会报错也不会尝试读取原生 LanceDB；
  此类旧项目需在 Android 端重新导入资料/重建 `knowledge.db`。带 `knowledge.db` 的项目即使同时存在遗留 `lancedb` 目录也只导出 SQLite 知识库。
- **向量侧车复用是全局二选一**：侧车必须覆盖所有文档的每个分块且模型指纹/距离/维度（及可选 `expectedEmbeddingSpace`）一致才复用；
  部分分块有向量（`vectorState: 'partial'`）或侧车缺失/不匹配时整库按 `pending` 文本入库，随后由 `backfillVectors` 重建。
  向量按 little-endian Float32 base64 存储；`inspectArchive` 读取知识条目上限 256 MiB（超出 `PORTABLE_ARCHIVE_LIMIT_EXCEEDED`）。
- **侧车恢复落点**：`.ai-novel/temp/portable-knowledge-vectors.json` 会留在恢复副本中（上游 `installedReceipt` 幂等重放要校验该条目哈希）；
  它位于上游省略的 `temp/` 目录，不影响后续导出/桌面互通；恢复副本的 `knowledge.db` 是全新文件（`importedAt/updatedAt` 为恢复时刻，
  上游桌面恢复同样重置为固定时间），`filePath` 不进入归档（副本内容在 `portable-knowledge-source.json` 的 `copy` 中）。
- **`knowledge.db` 位于 `.ai-novel`**：上游 `portable-project-assets.ts` 原本会把未知顶层文件判为 `PORTABLE_ASSET_UNSAFE`，本包在构建期只读补丁中把
  `knowledge.db*` 加入已知省略列表；上游文件未改动（见 `scripts/build.mjs` 锚点断言）。
- **worker_threads 导出**：桌面 `portable-export-host/job/worker` 未打包，同线程直接调用 `exportPortableProject`；没有独立线程隔离，
  没有 SharedArrayBuffer 发布闸门（以 `beforePublish` + AbortSignal 取代）。
- **旧 schema 升级**：仅真实 fixture 覆盖 7 / 8 / 11；9/10/12 走同一上游 `upgradeProjectSqlite` 迁移链但未单独 fixture 实测。
- **SQLite 旁文件**：`host/sqlite`（`node:sqlite`）只读打开 WAL 库会在源项目/恢复副本 `.ai-novel/` 留下标准 `project.db-shm`（32 KiB）与
  0 字节 `project.db-wal`；主库字节与内容不变（恢复副本的 `project.db-shm/-wal` 也由上游 `installedReceipt` 校验时产生）。
- **`.ai-novel` 白名单**：上游 `createPortableProjectAssetProvider` 只接受 `CANONICAL_RAW_PROJECT_ASSETS`
  （`prompts/`、`skills/`、`writing-skills.json`、`partial_arch`、`partial_arch.json`、`chapter_creation_log.json`）、`avatars/` 与
  已知忽略项；出现其它顶层文件/目录会以 `PORTABLE_ASSET_UNSAFE` 拒绝导出（上游既有策略）。
- **`inspectArchive`/`verifyArchive` 是独立只读实现**：复用上游 manifest 解析/路径策略并按上游结构校验规则逐条流式核对，不写盘；
  不含对将来 ZIP64 超大分卷的写入验证（与上游一致的 ZIP64 extra 校验已内置）。
- **恢复取消粒度**：已安装阶段（`installStagedProject` 拷贝文件）不可中断（上游语义，目标目录/安装日志为可续做预留）。
- 本机仅验证 Windows Node **v26.13.0**；目标 Android Node 24.5.0 未连设备复测（`node:sqlite` 行为/性能需设备确认）。
