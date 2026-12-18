# 书童 Pagekin · P2-9 WebDAV 云备份/恢复独立包验收记录（`@pagekin/host-webdav`）

> **结论：完成（本机 Node v26.13.0 全绿）。** 在 `01_项目\Pagekin\安卓移植\host\webdav\` 新建独立 TS/ESM 工程，用 esbuild 把**上游真实 WebDAV 备份服务与凭据/绑定存储**（`electron/services/webdav-backup-service.ts`、`cloud-credential-store.ts`、`cloud-project-binding-store.ts` 及纯 Node 依赖）、**P2-8 归档包源码**（`host/archive/src/index.ts` 及其真实导出/恢复/迁移链 + `host/knowledge/dist` 别名）与 `host/electron-shim`、`host/sqlite` 只读打包成单文件 ESM `dist\pagekin-webdav.mjs`（**1,323,206 B / 1,292.2 KiB**，SHA-256 `856fcf90816d9b285aab1bcf8a0fad42ef92b7ca7f540e5860cb4417d77c4639`）。对外提供 `configureWebdavHost` / `testConnection` / `connect` / 凭据存取（同步 keystore 钩子加密落盘，无明文）/ `confirmBinding` / `backupProject` / `listBackups` / `restoreBackupAsCopy` / `cancelBackup`，以及 **8 个 `cloud-backup:*` 通道的 controller 等价 facade**（`createCloudBackupChannelHandlers` / `registerCloudBackupHostChannels`），供后续直接接入 `host\entry`。`node --test test/` **43 通过 / 0 失败**（8 个测试文件，3.40 s）；`tsc --noEmit` **0 错误**；bundle 扫描 **23/23 PASS**（无静态 `electron`/`better-sqlite3`/`yauzl`/`@lancedb`/`apache-arrow` 残留；6 处 `createRequire("better-sqlite3")` 全部由 `node_modules\better-sqlite3` 转发 shim 承接，`require.cache` 实证加载 `host\sqlite\dist\core.cjs`）。真实项目「导出→上传 mock WebDAV→列出→下载→经 P2-8 恢复为新副本→核对 SQLite/原项目字节不变」全链路已实测；桌面真实 fixture（schema 8）经本包内置归档代码 `verifyArchive` 通过。未测项：真实 WebDAV 服务 / 真实 TLS 证书与重定向、真机 Node 24.5 与 Android Keystore、大归档（GB 级）流式、UI 对接（见 §11）。
>
> - 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\webdav\`
> - 本记录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\验收\P2-9_WebDAV云备份独立包_记录.md`
> - 记录日期：2026-12-18
> - 运行时基线：目标 Node **24.5.0**（Android 宿主）；本机实测 Node **v26.13.0**；esbuild **0.28.2**、TypeScript **6.0.2**、`@types/node@^24.19.5`
> - 只读复用：上游 `electron\`、`src\`、`host\electron-shim\dist`、`host\sqlite\dist`、`host\archive\src` + `host\archive\node_modules\yauzl` + `host\archive\artifacts\test-fixture-builder.mjs`（测试造项目）、`host\knowledge\dist`、`test\fixtures\portable\schema8-continuity-baseline.ainovel`；**未改动** `host\entry\`、`app\`、`host\archive\`、`host\knowledge\`、`host\sqlite\`、`host\electron-shim\`、`poc\`、上游 `src\`/`electron\` 或其他已有文件

---

## 1. 关键数字

| 维度 | 结果 |
| --- | --- |
| 自动化测试 | **43 通过 / 0 失败**（`node --test test/`，8 个文件：6 / 5 / 6 / 4 / 8 / 6 / 3 / 5；`artifacts\test-run.txt`，总耗时 3,381 ms） |
| 类型检查 | `tsc --noEmit -p tsconfig.json` **exit 0**（0 错误；`artifacts\typecheck.txt` 0 B） |
| 打包产物 | `dist\pagekin-webdav.mjs`，**1,323,206 B（1,292.2 KiB）**，SHA-256 `856fcf90816d9b285aab1bcf8a0fad42ef92b7ca7f540e5860cb4417d77c4639` |
| 打包输入（metafile） | **126** = 上游 `electron/` **55** + 上游 `src/` **45** + P2-8 `host/archive/src` **8** + 本工程 `src/` **11** + 第三方/兄弟 dist **5**（`yauzl`、`buffer-crc32`、`fd-slicer`、`pend`、`host/knowledge/dist/index.mjs`）+ alias 目标 **2**（`electron-shim/dist/index.mjs`、`sqlite/dist/index.mjs`）+ 其他 **0** |
| 残留 specifier 扫描 | 静态 `electron` **0**、静态 `better-sqlite3` **0**、`require("electron")` **0**、`import("electron")` **0**、`import("better-sqlite3")` **0**、静态 `yauzl`/`@lancedb`/`apache-arrow` **0**、`createRequire("better-sqlite3")` **6**（上游归档/恢复模块，全由 `host\webdav\node_modules\better-sqlite3\index.cjs` 转发到 `host\sqlite\dist\index.cjs`）；`scripts\scan-bundle.mjs` **23/23 PASS** |
| 全链路实测（真实 fixture 项目，mock WebDAV） | 导出→上传 `archive.ainovel`/`manifest.json`/`completion.json`→`listBackups` 校验→`restoreBackupAsCopy` 下载并恢复为**新 projectId 副本**（schema 13、`integrity_check=ok`、`foreign_key_check=[]`、55 表/4 视图、草稿正文/角色/生成账本一致）；**原项目树逐文件 SHA-256 指纹完全不变**；`origin-readonly` 绑定写入；暂存目录清零；全程磁盘/日志/进度事件无明文密码 |
| 基准（`artifacts\bench-report.json`，3 轮中位数） | 种子 fixture 归档 **687,112 B**；`backupProject`（导出+上传+绑定）**74.3 ms**（73.7 / 74.3 / 141.8）；`listBackups`（PROPFIND+逐代全量校验）**3.9 ms**；`restoreBackupAsCopy`（下载+恢复+绑定）**184.9 ms**（183.3 / 184.9 / 200.5），其中下载 **7.3 ms**；每轮 `stagingLeft=0`、`restored=true` |
| 上游复用度 | `webdav-backup-service.ts`（693 行）、`cloud-credential-store.ts`（268 行）、`cloud-project-binding-store.ts`（219 行）**原样打包零改动**；controller（612 行）因依赖 `safeStorage`/`database`/worker_threads/grants/recent 不整包打包，由 `src\backup.ts` + `src\channels.ts` 逐步镜像并在测试中对照其契约/报错/顺序 |

---

## 2. 交付物（`安卓移植\host\webdav\`）

| 路径 | 说明 |
| --- | --- |
| `package.json` / `package-lock.json` | `@pagekin/host-webdav` v0.1.0，`type: module`；脚本 `build` / `scan` / `typecheck` / `test` / `bench`；无 runtime dependencies（仅 devDeps：`esbuild@^0.28.2`、`typescript@^6.0.2`、`@types/node@^24.19.5`） |
| `tsconfig.json` | `strict`、`noEmit`、`jsx: react-jsx`；`paths` 映射 `electron → ../electron-shim/dist/index.d.ts`、`better-sqlite3 → ../../../node_modules/@types/better-sqlite3/index.d.ts`、`@pagekin/host-knowledge → ../knowledge/dist/index.d.ts` |
| `src\index.ts` | 公共入口：高层 API、通道 facade、上游服务/错误类/归档函数再导出、`CLOUD_BACKUP_FILES` 常量（产物共 53 个导出名 = 46 函数/类 + 7 常量/对象） |
| `src\host.ts` | `configureWebdavHost` / `getWebdavHostState` / `isWebdavHostConfigured`、`HostRuntimeState`、操作注册 `withOperation` / `cancelActiveOperation`、进度派发 `emitProgress`、暂存 `createStagingRoot`/`removeStagingRoot`（复用上游 `remove-directory.ts`） |
| `src\keystore.ts` | `HostKeystoreHooks`；`createAesGcmKeystore(key, backend?)`（AES-256-GCM，`pkks1:` \|\| 12B IV \|\| 16B tag \|\| 密文，与 `host\entry\src\keystore.ts` 格式一致）；`safeStorageFromKeystore`（兼容 Buffer/Uint8Array/base64 返回）；`safeStorageFromShim`（显式拒绝 shim 的 `insecure_fallback`/`unknown`） |
| `src\credentials.ts` | `testConnection`（透传上游 `WebDavBackupError`）；`connect`（controller 等价：地址校验→PROPFIND→保存）；`saveCredential` / `listCredentials` / `resolveCredential` / `clearCredential`（先 `markAccountUnconfigured` 后清凭据）；`resolveRemoteAccount`（`{accountId}` 或直连 `{endpoint,username,secret}`） |
| `src\bindings.ts` | `confirmBinding`（凭据存在→父代/修订/书标识校验→CAS 保存→旧账号轮换清理）、`getBackupView`、`getBinding`、`listBindings`、`removeDeletedProjectBinding`、`markAccountUnconfigured` |
| `src\backup.ts` | 核心协调层：`testConnection`、`backupProject`（binding/direct 双模式）、`listBackups`、`restoreBackupAsCopy`、`cancelBackup(operationId?)`、`getActiveOperations`；内部 `runBackupOperation`/`runRestoreOperation` 供通道 facade 复用同一 operation 上下文 |
| `src\channels.ts` | `createCloudBackupChannelHandlers({ assertProjectSession?, resolveRestoreTarget?, onRestoredProject?, onProgress? })`、`registerCloudBackupHostChannels(ipc, options)`、`CLOUD_BACKUP_CHANNEL_NAMES`（8 个） |
| `src\errors.ts` | `CloudBackupHostError`、`webDavFailure`、`mapCloudBackupError`、`cloudBackupFailure`（上游 `CloudBackupFailure` 封套）、`describeCloudBackupError`/`cloudBackupErrorCode`、`unwritableErrno`/`failedInside`/`stagingWriteErrno`/`restoreTargetErrno`（与 controller 同名同义） |
| `src\archive-binding.ts` | 默认归档适配器：只读 import P2-8 `host/archive/src/index.ts` 的 `exportProjectArchive`/`restoreProjectArchive` + `ensureArchiveHost` |
| `src\types.ts` / `src\upstream-ambient.d.ts` | 公共类型（宿主选项、进度事件、函数签名）与仅类型 ambient（供 tsc 通过上游模块检查） |
| `src\shims\lancedb-stub.ts` / `apache-arrow-stub.ts` | 原生/重依赖桩（同 P2-8）：调用即抛 `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE` / `ANDROID_HOST_APACHE_ARROW_UNAVAILABLE`（仅非空 LanceDB 知识库路径触达） |
| `scripts\build.mjs` | esbuild 打包 + 生成 `node_modules\better-sqlite3`、`node_modules\electron` 转发 shim + 写 `artifacts\build-meta.json`、`build-log.txt` |
| `scripts\scan-bundle.mjs` | 读 build-meta，从 bundle 位置 `createRequire.resolve` 验证 shim 解析与目标存在，写 `artifacts\scan-report.txt`（23 项检查） |
| `scripts\bench.mjs` | 3 轮基准（真实 fixture 项目 → 备份 → 列表 → 恢复副本），写 `artifacts\bench-report.json`、`bench-run.txt` |
| `test\mock-webdav.mjs` | 自写最小 loopback WebDAV mock（Node `http`，零依赖，见 §7） |
| `test\helpers.mjs` | 工作区清理、bundle/fixture-builder/host-sqlite/electron-shim 加载、树指纹、明文扫描、随机 key/testKeystore、UUID/OP/BOOK 常量 |
| `test\01-connection-auth.test.mjs`（6） | 未配置 fail-closed、`testConnection` 成功/401/403/404/500/不可达/超时/非法输入、`connect` 校验顺序/认证失败不落盘/加密落盘/轮换/session-only |
| `test\02-backup-generations.test.mjs`（5） | direct 备份 PUT 路径/命名/长度/校验和/描述符/MKCOL 链、上传归档 `verifyArchive` 复核、父子/兄弟/旧代保留无 DELETE、binding 模式修订推进+disclosure+父代链、导出期改绑定冲突、上传后 CAS 失败 `binding-not-saved` |
| `test\03-list-parsing.test.mjs`（6） | PROPFIND Depth:1 XML 解析/同源绝对 href/跳过损坏与未完成世代/下载损坏拒绝、恶意 XML 9 类全拒且无后续请求、超限/HTTP 状态/非法书标识/账户不可用映射、同代重复上传冲突与幂等跳过 |
| `test\04-restore-copy.test.mjs`（4） | 真实导出→上传→下载→P2-8 恢复新副本（新 projectId、DB/正文/角色校验、原项目指纹不变、origin-readonly 绑定、进度阶段）；同名父目录 `-2/-3`、占用 `targetRoot` 拒绝且保留、同归档重放幂等；远端归档损坏 `GENERATION_DAMAGED` 无残留；选项校验与注入 adapter 的导出/恢复错误码映射（含 `SchemaMigrationError.damagedReviewCycle`） |
| `test\05-credentials-keystore.test.mjs`（8） | `createAesGcmKeystore` 格式/随机 IV/错 key/篡改/截断、`safeStorageFromKeystore` 三种返回形态、加密落盘+重启可读+轮换无旧明文、错主密钥/篡改密文 fail-soft 且文件不动、非法文档 fail-closed 原字节保留、session-only 不写盘+轮换清旧记录、electron-shim 路径拒绝不安全回退+接受 host 钩子、`clearCredential` 顺序+日志/全目录无明文扫描 |
| `test\06-errors-cancel.test.mjs`（6） | MKCOL/PUT 401/403/409/500/507 映射与不发布 completion、断流 PUT 的 GET 校验（完整成功/损坏冲突）、上传停滞超时/取消（指定 id 与省略 id 全取消）、导出中取消零网络请求、重复 operationId 冲突、下载断流/中途取消/401/500/缺失世代与临时文件清理、错误码映射表 14 项 |
| `test\07-bindings-channels.test.mjs`（3） | 绑定存储语义（CAS、校验、生成书标识、父代去重、账号轮换清理、重启、origin-readonly、删除）；8 通道端到端（封套、disclosure、两次项目校验、只读绑定拒绝、grant-only 目标、raw 路径忽略、recent 失败降级、cancel、clear-credential）；导出期改绑冲突、下载后清凭据 `binding-not-saved`、损坏世代封套 |
| `test\08-bundle-api.test.mjs`（5） | 公开导出面与常量、build-meta 与 126 输入分项/扫描零残留、bundle 位置 shim 解析、桌面 schema 8 fixture `verifyArchive` + 导出运行时 `require.cache` 证据、`configureWebdavHost` 输入校验/状态/重配置 |
| `dist\pagekin-webdav.mjs` | 单文件 ESM 产物（1,323,206 B） |
| `artifacts\` | `build-meta.json`、`build-log.txt`、`build-run.txt`、`scan-report.txt`、`scan-run.txt`、`test-run.txt`、`bench-report.json`、`bench-run.txt`、`typecheck.txt` |
| `README.md` | 包内速查（命令、目录、API、协议摘要、进度事件、限制） |
| `node_modules\better-sqlite3\`、`node_modules\electron\` | 构建脚本生成的转发 shim（`index.cjs`/`index.mjs`/`package.json`，转发到 `../../../sqlite/dist/*`、`../../../electron-shim/dist/*`） |

---

## 3. 上游协议与依赖盘点

### 3.1 WebDAV 备份协议（真实 `electron/services/webdav-backup-service.ts`，693 行，原样打包）

| 环节 | 上游行为 |
| --- | --- |
| 账号/地址 | `normalizeWebDavEndpoint`（`cloud-credential-store.ts`）：trim、禁 `?`/`#`/userinfo/控制字符、仅 `https:` 或 loopback `http:`（`localhost`/`127.0.0.1`/`[::1]`）、路径补尾 `/`；用户名/密码非空且无控制字符，否则 `WEBDAV_INPUT_INVALID` |
| 请求头 | `Authorization: Basic base64(username:secret)`；`redirect: 'error'`（拒绝重定向，防凭据跨源外带）；同一 origin + endpoint 路径前缀校验；`AbortSignal.timeout(timeoutMs=15s)`（元数据）/`transferTimeoutMs=30min`（归档流）与用户信号 `AbortSignal.any` |
| 连接测试 `checkConnection` | `PROPFIND <endpoint>`，`Depth: 0`，`Accept: application/xml`；`207` 或其它 2xx 成功；401/403→`WEBDAV_AUTH`；404→`WEBDAV_NOT_FOUND`；其它→`WEBDAV_NETWORK` |
| 目录结构 | `books/` → `books/<cloudBookId>/` → `books/<cloudBookId>/generations/` → `books/<cloudBookId>/generations/<generationUuid>/`；每级 `MKCOL` 带 `If-None-Match: *`，接受 `201`/`405`（已存在） |
| 上传 `appendGeneration` | 校验 bookId（`SAFE_ID`）、`originProjectId`(UUID)、`portableSnapshotGeneration`、父代（去重、≤256、safeId）、`generationId`(UUID)、归档文件非符号链接且 ≤`maxArchiveBytes`(16 GiB)；本地流式 SHA-256；先算 `locations`：`archive.ainovel`、`manifest.json`、`completion.json` |
| `archive.ainovel` PUT | 先 `GET`（`existingMatches`，404 视为缺失）比对期望哈希；`PUT` 流式（`duplex:'half'`、`If-None-Match: *`、`Content-Length`、`transferTimeoutMs`）；非 2xx 时 `409/412/408/5xx` 或断流标为“不确定”，其它走 `responseFailure`；随后再次 `GET` 回读比对 SHA-256/长度——一致成功，404/无响应→`WEBDAV_NOT_FOUND`，字节不符→`WEBDAV_REMOTE_CONFLICT` |
| `manifest.json` PUT | 字节 `{version:1, cloudBookId, generationId, parentGenerationIds, createdAt, originProjectId, portableSnapshotGeneration, archive:{file:'archive.ainovel',sha256,byteSize}}`；`putBytes` 同款 `If-None-Match:*` + PUT + GET 校验；`maxJsonBytes` 1 MiB |
| `completion.json` PUT（最后提交） | 字节 `{version:1, cloudBookId, generationId, manifest:{file:'manifest.json',sha256,byteSize}, archive:{…}, completedAt}`；只有它写入成功世代才可见/可列 |
| 列备份 `listGenerations` | `PROPFIND books/<book>/generations/`，`Depth: 1`，`Accept: application/xml`；404 → `[]`；非 207 → 失败；`maxXmlBytes` 1 MiB；手写严格解析（禁止 `<!DOCTYPE`/`<!ENTITY`/`<![CDATA[`/`<![^-`；每个 `<response>` 必须恰一个 `<href>`；同源、无 userinfo/query/hash、解码后无控制字符/反斜杠；必须在 generations 根内；相对路径必须是 UUID；非 UUID 子项（含杂散文件/目录）→ `WEBDAV_DAV_RESPONSE_INVALID`；同源绝对 href 允许） |
| 逐世代校验 | 对每个 UUID 目录：`GET completion.json`（≤`maxJsonBytes`，严格键/UUID/ISO 时间戳校验）→ `GET manifest.json` 校验长度+SHA-256 与 completion 一致、字段一致、cloudBookId/generationId 一致 → `GET archive.ainovel` 全量读入计算 SHA-256 与长度（`verifyArchiveContent=true`）；`NOT_FOUND`/`REMOTE_INVALID` 世代被跳过；最终按排序后的 `parentGenerationIds` 分组算 `hasSibling/siblingGenerationIds`（保留存储顺序） |
| 下载 `downloadGeneration` | 目标父目录必须是物理目录否则 `WEBDAV_TARGET_UNSAFE`；目标已存在 `WEBDAV_TARGET_EXISTS`；先 `inspectGeneration`（不重下归档全量）→ `GET archive` 流式写 `<parent>/.<name>.webdav-download-<uuid>.tmp`（`wx`、0600）→ 校验 `Content-Length`、声明字节数、SHA-256 → `fsync` + `linkSync` 原子发布（已存在再判 `TARGET_EXISTS`）→ 删除临时文件；失败/取消清理临时文件，不留目标 |
| 代数与旧代清理 | **上游没有任何 DELETE/清理/保留上限逻辑**：每次备份生成全新 UUID 世代，旧世代永久保留；“代数递增”体现为 `parentGenerationIds` 链（binding 备份把 `lastSelectedParentGenerationIds` 推进为 `[newGenerationId]`）与同父集合兄弟关系；**全程不使用 `latest` 指针、无 CAS**。P2-9 严格沿用：不新增删除逻辑（测试断言 `DELETE` 调用数 = 0 且全部世代保留） |
| 取消 | 用户 `AbortSignal`：已取消直接 `WEBDAV_CANCELLED`；请求/读流中断时 `signal.aborted` → `WEBDAV_CANCELLED`；下载清理临时文件；上传只写了一半 `archive.ainovel` 时不会写 `completion.json`（列表不可见） |
| 错误码 | `WEBDAV_INPUT_INVALID`、`WEBDAV_AUTH`、`WEBDAV_NETWORK`、`WEBDAV_PROXY_UNREACHABLE`、`WEBDAV_PROXY_LOGIN_REQUIRED`、`WEBDAV_NOT_FOUND`、`WEBDAV_REMOTE_CONFLICT`、`WEBDAV_REMOTE_INVALID`、`WEBDAV_DAV_RESPONSE_INVALID`、`WEBDAV_RESPONSE_TOO_LARGE`、`WEBDAV_CANCELLED`、`WEBDAV_TARGET_EXISTS`、`WEBDAV_TARGET_UNSAFE`、`WEBDAV_PUBLISH_FAILED`；`network-proxy.ts` 可返回 `WEBDAV_PROXY_*`（仅启用宿主代理时） |

### 3.2 controller 语义镜像（`electron/controllers/cloud-backup-controller.ts`，612 行 → `src\backup.ts` / `src\channels.ts` / `src\credentials.ts` / `src\bindings.ts` / `src\errors.ts`）

| 上游 controller 点 | 本包实现 |
| --- | --- |
| `webDavFailure()` / `errorCode()` / `failure()` | `src\errors.ts` 同表同序：`WEBDAV_AUTH→CLOUD_BACKUP_AUTH_FAILED`、`CANCELLED→CLOUD_BACKUP_CANCELLED`、`NETWORK→NETWORK_FAILED`、`PROXY_*` 对应、`NOT_FOUND/REMOTE_CONFLICT/REMOTE_INVALID/DAV_RESPONSE_INVALID/RESPONSE_TOO_LARGE→REMOTE_INVALID`、其余→`CLOUD_BACKUP_FAILED`；`ENOSPC→CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED`；`CLOUD_BINDING_REVISION_CONFLICT→CLOUD_BACKUP_BINDING_CONFLICT`；`PORTABLE_RESTORE_CANCELLED/ARCHIVE_OPERATION_ABORTED→CLOUD_BACKUP_CANCELLED`；未映射失败仅 `console.warn('[cloud-backup] unmapped failure', {name, code, syscall})`（不打印 message/路径/密钥） |
| `cloud-backup:connect` | 先 `normalizeWebDavEndpoint`（失败 `CLOUD_BACKUP_ENDPOINT_INVALID`）→ `checkConnection`（`WEBDAV_INPUT_INVALID`→`CLOUD_BACKUP_CREDENTIAL_INVALID`；认证失败等按表）→ 才 `credentialStore.save`（失败 `CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED`）；返回 `{account}`（永不含 secret），`session-only` 带 `warning` |
| `cloud-backup:view` | `binding ? resolveSecret(accountId) : null` → metadata 回退 `credentialStore.list()`；`configured = binding && mode!=='unconfigured' && resolved.secret`；否则 `unconfigured`（保留 binding 历史） |
| `cloud-backup:confirm-binding` | 项目上下文校验 → `account(store, accountId)` 存在性（`CREDENTIAL_UNAVAILABLE`）→ 解析 parents/expectedRevision/cloudBookId（省略生成 UUID）→ `saveWritable`（`CLOUD_BINDING_INPUT_INVALID`/revision 冲突→`CLOUD_BACKUP_BOOK_ID_INVALID`/`CLOUD_BACKUP_BINDING_CONFLICT`）→ 账号轮换且旧凭据无引用才 `clear`（失败 `staleCredentialRetained:true`） |
| `cloud-backup:backup` | 校验 operationId（UUID）→ 冲突检测（`OPERATION_CONFLICT`）→ `disclosureConfirmed===true` 否则 `DISCLOSURE_CONFIRMATION_REQUIRED` → 捕获 binding(revision/parents/book/account) → 暂存 `<dataDir>/cloud-backup-staging/<opId>-XXXX/backup.ainovel` → 导出（`PORTABLE_EXPORT_SOURCE_CHANGED→SOURCE_CHANGED`、`PORTABLE_EXPORT_AVATAR_DAMAGED→AVATAR_DAMAGED`、暂存内 ENOSPC/不可写→`LOCAL_STATE_NOT_SAVED`、`SchemaMigrationError` 带 `damagedReviewCycle`→`ARCHIVE_FAILED`、其余→`ARCHIVE_FAILED`）→ 取消/项目校验/binding 改绑冲突（`BINDING_CONFLICT`）→ **导出后才解析上传密钥** → `appendGeneration` → `saveWritable` 推进 `[newId]`（CAS 失败 `state:'binding-not-saved'`，远端世代保留）→ 清理暂存 |
| `cloud-backup:list` | 解析账号 → `listGenerations`；`WEBDAV_INPUT_INVALID`→`CLOUD_BACKUP_BOOK_ID_INVALID` |
| `cloud-backup:restore-copy` | 校验 operationId → 解析 `targetGrantId`（必须由宿主回调/grant 服务解析，拒绝 renderer 原始路径）→ 解析账号 → 暂存 `<opId>-XXXX/restore.ainovel` → `downloadGeneration`（`REMOTE_INVALID→CLOUD_BACKUP_GENERATION_DAMAGED`、本地不可写→`LOCAL_STATE_NOT_SAVED`）→ P2-8 `restoreProjectArchive`（中止→`CANCELLED`、`PORTABLE_SCHEMA_UNSUPPORTED`→`RESTORE_ARCHIVE_NEWER`、`PORTABLE_ARCHIVE_TARGET_UNWRITABLE`/非暂存区 errno→`RESTORE_TARGET_UNWRITABLE`、其余→`RESTORE_FAILED`）→ 凭据仍可解析时 `saveOriginReadonly({targetProjectId, cloudBookId, accountId, [generationId]})`（失败 `state:'binding-not-saved'`）→ `onRestoredProject` 回调失败仅 `recentProjectUpdated:false` |
| `cloud-backup:cancel` | UUID 校验（非法→`INPUT_INVALID` 无 operationId）；不存在→`{success:true,cancelled:false}`；存在→abort→`{success:true,cancelled:true}`；服务层 `cancelBackup()` 省略参数时取消全部 active |
| `cloud-backup:clear-credential` | 非空字符串校验 → 先 `markAccountUnconfigured`（失败→`LOCAL_STATE_NOT_SAVED` 且**不清凭据**）→ `credentialStore.clear`（失败→`LOCAL_STATE_NOT_SAVED`）→ `{state:'unconfigured', affectedBindings}` |

### 3.3 凭据存储与加密（真实 `cloud-credential-store.ts` + `src\keystore.ts`）

- 文件：`<dataDir>\cloud-backup-credentials.json`，上游 v1 文档：
  ```json
  { "version": 1, "accounts": [ { "accountId": "<uuid>", "endpoint": "https://host/path/", "username": "author", "encryptedSecretBase64": "<base64(keystore.encrypt(secret))>" } ] }
  ```
  严格键校验（每账号恰好 4 键、UUID、端点规范化后相等、base64 规范化）；损坏/明文 `secret` 字段/未知版本→`CLOUD_CREDENTIAL_STORE_INVALID` 且原文件字节保留（fail-closed）。
- 加密：`CloudCredentialStore` 接收 `SafeStorageLike`（`isEncryptionAvailable/encryptString/decryptString/getSelectedStorageBackend`）。本包 `configureWebdavHost({ keystore })`：
  - 注入 `HostKeystoreHooks`：`createAesGcmKeystore(32B key)` 产 `pkks1:` \|\| 12B 随机 IV \|\| 16B GCM tag \|\| 密文（与 P2-2 `host\entry\src\keystore.ts` 同格式）；`safeStorageFromKeystore` 把 `Buffer/Uint8Array/base64 字符串` 归一为 `Buffer`；
  - 未注入：`safeStorageFromShim()` 读取 electron-shim `safeStorage`（宿主用 `configureHost({ keystoreEncrypt, keystoreDecrypt, keystoreBackend, keystoreAvailable })` 配置）；**`insecure_fallback` / `unknown` 一律视为不可用**，即使 `NODE_ENV=test` 或 `allowInsecureSafeStorageFallback:true` 也不会把可逆 base64 写进凭据文件；
  - 注入 keystore 时同时镜像到共享 electron-shim runtime（`configureHost({keystoreEncrypt…})`），供嵌入宿主/其它 shim 副本一致使用；
  - keystore `available:false`、`encryptString` 抛错、`isEncryptionAvailable()===false` → 上游自动 **session-only**（仅内存 Map，`persistence:'session-only'` + `CLOUD_CREDENTIAL_SESSION_ONLY`，不写文件；若该账号原有持久记录会被移除）；`resolveSecret` 解密失败（错主密钥/密文被篡改/keychain 异常）→ `{metadata, secret:null, warning:'CLOUD_CREDENTIAL_SESSION_ONLY'}`，不抛错、不改文件；
  - 仅 secret 加密；`endpoint/username` 按上游明文存储；任何结果/列表/错误消息不含 secret 或密文。
- 清除/轮换：`clearCredential` 先标记绑定 `unconfigured` 再删凭据；`confirmBinding` 账号轮换后仅在**无任何绑定**再引用旧账号时清旧凭据。

### 3.4 项目绑定存储（真实 `cloud-project-binding-store.ts`）

- 文件：`<dataDir>\cloud-backup-bindings.json`，上游 v1：`{version:1, bindings:[{localProjectId, cloudBookId, localEndpointAccountId, lastSelectedParentGenerationIds, mode:'writable'|'origin-readonly'|'unconfigured', revision}]}`；最多 10,000 条；父代 ≤256、去重；`localProjectId` UUID；`revision` 单调递增 CAS；损坏文档 fail-closed `CLOUD_BINDING_DOCUMENT_INVALID`。
- `saveWritable`：新建 revision=1；更新必须 `expectedRevision===current.revision` 否则冲突；`saveOriginReadonly`：仅新建或完全相同的 origin-readonly 幂等返回，否则冲突；`markAccountUnconfigured` 把所有该账号非 unconfigured 绑定置 unconfigured 并 revision+1；`removeDeletedProject`。
- 恢复副本以 `origin-readonly` 保存（`lastSelectedParentGenerationIds:[generationId]`）；`view`/`backup` 永不升级为 writable；`backup` 遇只读绑定→`CLOUD_BACKUP_BINDING_READ_ONLY`；需显式 `confirmBinding`（带当前 revision）才可重新绑定可写。

### 3.5 依赖与打包可行性盘点

| 上游模块/能力 | 依赖 | 处理 |
| --- | --- | --- |
| `electron/services/webdav-backup-service.ts` | `node:crypto/fs/path`、全局 `fetch`/`Request`/`Response`/`AbortSignal.timeout/any`/`ReadableStream`（Node 24.5 内置 undici，无第三方库）、`../network-proxy`、`./cloud-credential-store` | **原样打包**；无 XML 库（自写严格 regex 解析） |
| `electron/services/cloud-credential-store.ts` | `node:path/crypto`、`../utils/config-utils`、`./app-data-locator` | **原样打包**（`rootPath` 显式传入，不依赖全局 locator 激活；`assertGlobalPathAccess` 对任意 dataDir 放行） |
| `electron/services/cloud-project-binding-store.ts` | `node:path`、`../utils/config-utils`、`./app-data-locator` | **原样打包** |
| `electron/utils/config-utils.ts` / `app-data-locator.ts` / `windows-file-busy-retry.ts` / `src/shared/ignore-failure.ts` | `node:fs/path/crypto`、`src/shared/project-storage`、`src/shared/ipc-channels`（仅类型） | 原样打包 |
| `electron/network-proxy.ts` / `global-dispatcher.ts` / `src/shared/local-host.ts` | `node:http/net`、`config-utils`、undici 全局 dispatcher symbol | 原样打包；未启用代理时 `proxyFailureCode` 返回 `undefined`；已启用代理时保留 `WEBDAV_PROXY_*` 映射 |
| `electron/utils/remove-directory.ts` | `node:fs/promises/timers/promises` | 原样打包（暂存清理 Windows 重试） |
| `host/archive/src/index.ts`（P2-8） | 8 个 archive 源文件 + 上游 46+ 归档/迁移模块 + `yauzl`（纯 JS）+ `@pagekin/host-knowledge` dist | **源码级只读打包**（内联进本包单文件，无运行时相对依赖）；alias `@pagekin/host-knowledge → host/knowledge/dist/index.mjs`、`yauzl → host/archive/node_modules/yauzl/index.js`、`@lancedb/lancedb`/`apache-arrow` 桩 |
| `@pagekin/electron-shim` | dist `index.mjs`（零依赖） | alias `electron`；多副本通过 `globalThis[Symbol.for('pagekin.electron-shim.runtime.v1')]` 共享 runtime |
| `@pagekin/host-sqlite` | dist `index.mjs`/`index.cjs`/`core.cjs`（`node:sqlite`） | alias `better-sqlite3` → `sqlite/dist/index.mjs` + `node_modules\better-sqlite3` 转发 shim（承接 6 处 `createRequire`）；`better-sqlite3` 转发的转发 shim 同时生成 `node_modules\electron` |
| `electron/controllers/cloud-backup-controller.ts` | `electron`(`safeStorage`)、`database`、`external-file-grant-service`、`portable-export-host`（worker_threads）、`project-controller`、`ipc/handle` | **不打包**；`src\backup.ts` + `src\channels.ts` 镜像其流程/错误/封套；宿主差异（项目会话校验、grant 解析、recent 登记）变为注入回调 |
| 对话框/进度/通知/最近项目 | 宿主能力 | 包内无 dialog；进度经 `onProgress` 回调；最近项目由 `onRestoredProject` 回调；归档通知沿用 P2-8 默认静默 |
| 代理/证书/重定向 | `fetch`（undici） | 不跟随重定向（上游行为）；代理沿用 `network-proxy` 全局 dispatcher；真实 TLS 校验由 Node/Android 系统信任库负责（未专门测试） |

**结论**：WebDAV 核心/凭据/绑定全部可直接复用上游实现；归档复用 P2-8；仅 controller 壳层自写且行为对齐。无需新增任何第三方运行依赖。

---

## 4. 打包实现（`scripts\build.mjs`）

- **入口/输出**：`src/index.ts` → `dist/pagekin-webdav.mjs`；`bundle:true`、`platform:'node'`、`format:'esm'`、`target:'node22'`、`external:['node:*']`、`keepNames:true`、`sourcemap:false`、`treeShaking:true`、`metafile:true`。
- **banner**：`import { createRequire as __pagekinWebdavCreateRequire } from 'node:module'; const require = __pagekinWebdavCreateRequire(import.meta.url);`（供内联 CJS `yauzl`/`fd-slicer`/`buffer-crc32`/`pend` 与上游局部 `createRequire`）。
- **alias**：
  - `electron` → `../electron-shim/dist/index.mjs`
  - `better-sqlite3` → `../sqlite/dist/index.mjs`
  - `@pagekin/host-knowledge` → `../knowledge/dist/index.mjs`（**注意**：开发期间 `host\archive\src` 被并行更新为 `knowledge-adapter.ts` 并新增该依赖；本包按 `host\entry` 同款 alias 接入，未改 `host\archive`）
  - `@lancedb/lancedb` → `src/shims/lancedb-stub.ts`
  - `apache-arrow` → `src/shims/apache-arrow-stub.ts`
  - `yauzl` → `../archive/node_modules/yauzl/index.js`（固定唯一副本，其依赖从 `archive/node_modules` 解析并内联）
- **`node_modules` 转发 shim（构建生成）**：`node_modules\better-sqlite3\{package.json,index.cjs,index.mjs}` → `../../../sqlite/dist/*`；`node_modules\electron\{…}` → `../../../electron-shim/dist/*`。原因同 P2-2/P2-8：esbuild alias 不重写上游 `createRequire(import.meta.url)('better-sqlite3')`，bundle 中保留 6 处 `requireN("better-sqlite3")`，运行时从 `dist\` 向上解析到本包 shim。部署时 `node_modules\better-sqlite3` 必须与 `pagekin-webdav.mjs` 位于同一 node 解析链（`app\www\nodejs\` 下可直接复用 `host\entry`/`host\archive` 生成的同款 shim，均转发 `../../../sqlite/dist/index.cjs`）。
- **打包输入 126**：
  - 上游 `electron/` 55：WebDAV 三项 + `network-proxy`、`global-dispatcher`、`utils/{config-utils,remove-directory,windows-file-busy-retry}`、`services/{app-data-locator,physical-path,portable-*,project-archive-service,project-restore-service,project-data-locator,project-sqlite-host,project-storage-preflight,sqlite-project-migration,vector-store,knowledge-*,…}`、`migrations/*` 18、`repositories/{character-asset-repository,character-roster-schema,generation-ledger-admission}`、根 `database.ts`/`lance-database.ts` 等；
  - 上游 `src/` 45：`i18n/{core,app-errors,messages/*}` + `shared/*`（`ignore-failure`、`local-host`、`project-format`、`project-storage`、`character-*` 等）；
  - `host/archive/src` 8：`index.ts`、`export.ts`、`restore.ts`、`inspect.ts`、`knowledge-adapter.ts`、`host.ts`、`names.ts`、`errors.ts`；
  - 本工程 11：9 个核心源文件（`src\index.ts`、`host.ts`、`keystore.ts`、`credentials.ts`、`bindings.ts`、`backup.ts`、`channels.ts`、`errors.ts`、`archive-binding.ts`）+ 2 个桩（`src\shims\lancedb-stub.ts`、`apache-arrow-stub.ts`）；`types.ts` / `upstream-ambient.d.ts` 仅类型，被 esbuild 擦除不计输入，见 meta `ownModules`；
  - 第三方/兄弟 dist 5：`../archive/node_modules/{yauzl,fd-slicer,buffer-crc32,pend}`、`../knowledge/dist/index.mjs`；
  - alias 目标 2：`../electron-shim/dist/index.mjs`、`../sqlite/dist/index.mjs`。
- **产物扫描（`artifacts\scan-report.txt`，23/23 PASS）**：见 §1；`require.cache` 实证（`test\08`）：`host\webdav\node_modules\better-sqlite3\index.cjs`、`host\sqlite\dist\index.cjs`、`host\sqlite\dist\core.cjs`，无 Pagekin 桌面 `better-sqlite3` 或 `.node` 构建。

---

## 5. 公开 API 与行为

### 5.1 宿主配置

```ts
configureWebdavHost({
  dataDir,              // 必填：凭据/绑定/暂存根目录（等价上游 getGlobalDataRoot() = VELA_HOME）
  keystore?,            // 同步 HostKeystoreHooks；省略/null 时消费 electron-shim safeStorage host 钩子
  platform?,            // 默认 process.platform；'android' 时默认 backend 'android_keystore'
  archive?,             // 默认内置 P2-8 适配器；可注入 { exportProjectArchive, restoreProjectArchive }
  onProgress?,          // WebdavProgressListener
  fetchImpl?, timeoutMs?, transferTimeoutMs?, maxXmlBytes?, maxJsonBytes?, maxArchiveBytes?, idFactory?, now?
}) → WebdavHostState { configured, dataDir, platform, keystoreSource, keystoreBackend, archiveSource, hasProgressHook, activeOperationIds }
```
- 每次调用**替换**上一份宿主状态（测试用来模拟重启；同进程重配会新建 store 实例，仅磁盘持久化保留）。`dataDir` 不存在会自动 `mkdir -p`。未配置时除 `testConnection` 与低层 `WebDavBackupService` 外的 API 抛 `CloudBackupHostError('WEBDAV_HOST_NOT_CONFIGURED')`（`cloudBackupFailure` 归为 `CLOUD_BACKUP_FAILED`）。

### 5.2 服务 API（直接抛 `CloudBackupHostError`/`WebDavBackupError`，由 `cloudBackupFailure()` 转封套）

| API | 返回 | 说明 |
| --- | --- | --- |
| `testConnection({endpoint,username,secret}, {signal?})` | `{connected:true}` | 抛上游 `WebDavBackupError`（`WEBDAV_AUTH/NOT_FOUND/NETWORK/INPUT_INVALID`）；无需配置宿主 |
| `connect(input)` | `{state:'connected', account, warning?}` | controller 等价 |
| `saveCredential / listCredentials / resolveCredential / clearCredential` | 上游存储类型 / `{state:'unconfigured', cleared, affectedBindings}` | 见 §3.3 |
| `confirmBinding(input)` | `{binding, staleCredentialRetained?}` | 见 §3.4 |
| `getBinding / listBindings / getBackupView / removeDeletedProjectBinding / markAccountUnconfigured` | 上游类型 / `{state,binding,account}` | 见 §3.4 |
| `backupProject(options)` | `{state:'backup-complete'\|'binding-not-saved', mode:'binding'\|'direct', operationId, generation, backupPoint, bindingSaved, binding, omittedReviewCycles?, archiveSha256, archiveByteSize, elapsedMs}` | `disclosureConfirmed:true` 必填；binding 模式 `{projectPath, localProjectId}`；direct 模式 `{projectPath, config:{accountId}\|{endpoint,username,secret}, cloudBookId?, parentGenerationIds?}`；`operationId` 省略自动生成 UUID |
| `listBackups({config?\|accountId?, cloudBookId, signal?})` | `WebDavGeneration[]` | 输入也接受顶层 `{endpoint,username,secret,cloudBookId}` 直连；`WEBDAV_INPUT_INVALID`→`CLOUD_BACKUP_BOOK_ID_INVALID` |
| `restoreBackupAsCopy(options)` | `{state:'restore-complete'\|'binding-not-saved', operationId, receipt, bindingSaved, binding, generationId, cloudBookId, download:{archiveSha256,archiveByteSize,elapsedMs}, elapsedMs}` | `{accountId}` 或 `config:{endpoint,username,secret,accountId?}`；`targetParentDir`/`targetRoot` 二选一；仅 stored accountId（且凭据仍可解析）时写 origin-readonly 绑定 |
| `cancelBackup(operationId?)` | `{success:true, cancelled:boolean}` | 传 UUID 取消单个；省略取消全部 active；非法 UUID 抛 `CLOUD_BACKUP_INPUT_INVALID`；未知 UUID → `cancelled:false` |
| `getActiveOperations()` | `string[]` | 进行中 operationId |
| `getWebdavHostState / isWebdavHostConfigured` | 状态 | — |

### 5.3 通道 facade（`createCloudBackupChannelHandlers` / `registerCloudBackupHostChannels`）

- 返回 8 个 handler：`cloud-backup:view / connect / confirm-binding / backup / list / restore-copy / cancel / clear-credential`，`(event, argument) => Promise<成功载荷 | CloudBackupFailure>`，**永不 throw**（与上游 controller 一致）；拒绝时封套 `{success:false, state:'cancelled'|'failed', errorCode, failure:{code}, operationId?（运行期错误带）, damagedReviewCycle?}`。
- 注入项：`assertProjectSession(session, event?) → {projectId, rootPath}`（上游 `projectAccess.assertCurrentProjectContext`；默认仅形状校验+UUID 校验并返回 `path.resolve(session.projectPath)`）、`resolveRestoreTarget(request, event) → targetProjectRoot`（上游 `externalFileGrants.resolveExactPath`；**缺省时 restore-copy 一律 `CLOUD_BACKUP_INPUT_INVALID`**，忽略 renderer 传来的任何 `targetProjectRoot`）、`onRestoredProject({receipt, request})`（读恢复书名+写 recent；抛错→`recentProjectUpdated:false` 不影响成功）、`onProgress`。

### 5.4 进度事件（`WebdavProgressEvent`）

`{ scope:'backup'|'restore', operationId, phase, at, exportPhase?, round?, restorePhase?, generationId?, state?, bindingSaved?, elapsedMs? }`
- backup：`staging` → `export`（`exportPhase: snapshot|check|tidy|package`、`round`）→ `upload`（`state:'start'`/`'done'`）→ `binding`（`bindingSaved`）→ `cleanup` → `done`（`state:'backup-complete'|'binding-not-saved'`）
- restore：`staging` → `download`（`start`/`done`）→ `restore`（`restorePhase: start|extracted|installing|reserved|committed|done`）→ `binding` → `cleanup` → `done`（`state:'restore-complete'|'binding-not-saved'`）
- 监听器异常被吞，不影响操作；同时调用宿主 `onProgress` 与单次调用 `onProgress`。

---

## 6. 接入 `host\entry` 的步骤

> 本包独立可测，**未改动** `host\entry`；以下为接入清单（`cloud-backup:*` 8 通道 / 凭据接真机 Keystore / 进度事件 / 归档接 host/archive）。

1. **打包与部署**
   - 将 `host\webdav\dist\pagekin-webdav.mjs` 复制为 `app\www\nodejs\pagekin-webdav.mjs`（与 `pagekin-host.mjs` 同目录）；运行时依赖与 P2-8 相同：`node_modules\better-sqlite3` 转发 shim + `host\sqlite\dist`（`host\entry` 部署脚本已生成同款 shim，可直接复用）；无需 `host\archive` 外部文件（归档已内联），但若部署脚本已带 `node_modules\electron` 也无冲突。
   - 或者把 `host\webdav\src\index.ts` 作为 `host\entry\scripts\build.mjs` 的依赖一起打进 `pagekin-host.mjs`（alias：`electron`、`better-sqlite3`、`@pagekin/host-knowledge`、`@lancedb/lancedb`、`apache-arrow`、`yauzl` 同本包 `scripts\build.mjs`）；两个 bundle 的 electron-shim 经 `globalThis[Symbol.for('pagekin.electron-shim.runtime.v1')]` 共享 runtime。
2. **初始化（在 `createHostRuntime` 完成 `configureHost` 与全局数据迁移之后）**
   ```ts
   import { configureWebdavHost, registerCloudBackupHostChannels } from './pagekin-webdav.mjs'
   configureWebdavHost({
     dataDir: getGlobalDataRoot(),      // = <dataDir>/ai-novel-writer-data (VELA_HOME)，与上游/已有绑定文件同目录
     keystore,                          // 见第 3 步；省略则用 electron-shim host keystoreEncrypt/Decrypt（createHostRuntime 已配置）
     onProgress: event => transport.emit('cloud-backup:progress', event), // 可选：转发为 ipc:event
   })
   ```
   落盘位置：`<VELA_HOME>\cloud-backup-credentials.json`、`<VELA_HOME>\cloud-backup-bindings.json`（与 `host\entry` 已导入的 `CloudProjectBindingStore(getGlobalDataRoot())` 完全同一文件/格式）、暂存 `<VELA_HOME>\cloud-backup-staging\<operationId>-XXXX\`。注意：`getGlobalDataRoot()` 需在全局数据迁移激活后调用（`app-data-locator` 未激活会抛 `GLOBAL_DATA_NOT_READY`）。
3. **凭据接真机 Keystore（同步钩子）**
   - 启动阶段（`createHostRuntime` 之前）异步通过 PagekinPlatform/Android Keystore 取或创建 32 字节主密钥（用不可导出的 Keystore 密钥包裹存储），缓存到内存；用 `createAesGcmKeystore(masterKey, 'android_keystore')` 生成同步 `{encrypt, decrypt, backend}`，传入 `createHostRuntime({ keystore })` 与 `configureWebdavHost({ keystore })`。Keystore 暂不可用时传 `available:false` 或省略：本包/上游自动 session-only（`CLOUD_CREDENTIAL_SESSION_ONLY`），**绝不写明文/可逆 base64**。
   - 若沿用 `host\entry` 现有做法（`createHostRuntime({ keystore })` 已把钩子配对到 electron-shim `configureHost({ keystoreEncrypt, keystoreDecrypt })`），`configureWebdavHost` 可省略 `keystore`，`safeStorageFromShim()` 会读取同一钩子，并把 `insecure_fallback` 显式视为不可用。
4. **注册 8 个通道**
   ```ts
   const cloudHandlers = registerCloudBackupHostChannels(
     { handle: (channel, handler) => handle(channel, handler) }, // 上游 electron/ipc/handle.ts 的 handle()，自动进 runtime 通道目录
     {
       assertProjectSession: session => {
         const active = projectAccess.assertCurrentProjectContext(session, getCurrentProjectPath())
         return { projectId: active.projectId, rootPath: active.rootPath }
       },
       resolveRestoreTarget: (request, event) => externalFileGrants.resolveExactPath({
         grantId: request.targetGrantId,
         webContentsId: (event as { sender: { id: number } }).sender.id,
         operation: 'create',
       }),
       onRestoredProject: async ({ receipt }) => {
         const name = readRestoredProjectName(receipt.targetProjectRoot) // 读 project_core.project_name（host\entry 可用 host\sqlite）
         registerRecentProject({ name, path: receipt.targetProjectRoot, projectId: receipt.targetProjectId, updatedAt: new Date().toISOString() })
       },
     },
   )
   ```
   - 通道名/参数/返回类型直接复用 `src\shared\cloud-backup.ts` 的 `CloudBackupChannels`（8 个全部注册）；`handle()` 会把 `{success:false,failure}` 作为正常返回值透传，不触发脱敏异常分支。
   - `cloud-backup:restore-copy` 的 `targetGrantId` 需要宿主侧 grant 来源：沿用上游 `cloud-backup-controller` 依赖的 `external-file-grant-service`（`resolveExactPath`，一次性 create grant）并暴露对应的目录选择 dialog 通道（参考上游 `dialog:select-project-restore-target` 的签发方式）；**不得**把 renderer 传来的原始路径作为恢复目标。
   - 若 `host\entry` 已有自己的 `CloudProjectBindingStore` 实例/通道使用同一 `cloud-backup-bindings.json`，文件 CAS 语义一致；建议统一经本包 facade 读写避免进程内缓存差异（上游 store 每次读盘，无缓存）。
5. **进度事件**
   - `onProgress` 收到 §5.4 事件；宿主可经 transport 发 `ipc:event`（例如 `transport.emit('cloud-backup:progress', event)` → Web 端 `ipc:event {channel:'cloud-backup:progress', payload}`），或按 operationId 节流转发；不占用 invoke 通道表。`cloud-backup:backup` 的 `state:'uploading'|'restoring'` 可与 `staging/export/upload/download/restore` 阶段对应展示。
6. **归档接 `host/archive`**
   - 默认已内联 P2-8 真实 `exportProjectArchive` / `restoreProjectArchive`（`archiveSource:'bundled'`），无需额外接线；备份导出 `outFile=<staging>/backup.ainovel`（`attemptParentPath=stagingRoot`），恢复把下载的 `<staging>/restore.ainovel` 交给 `restoreProjectArchive({ targetRoot | targetParentDir })`。
   - 若 `host\entry` 希望复用自己 bundle 内的归档入口/版本，可在 `configureWebdavHost({ archive: { exportProjectArchive, restoreProjectArchive } })` 注入（签名见 `src\types.ts` `ArchiveAdapter`）。
7. **退出/清理**
   - `runtime.close()` / `app will-quit` 前调用 `cancelBackup()`（无参取消全部 active backup/restore-copy）；本包不创建 timer/socket/worker 常驻资源（fetch 由 undici 管理，mock 测试进程自然退出）；暂存目录由各操作 `finally` 清理（Windows busy 时按上游仅告警 `[cloud-backup] staging cleanup deferred` + code）。
8. **部署后自检**
   - `cloud-backup:connect`（loopback 或真实 WebDAV）→ `cloud-backup:view`（unconfigured）→ `cloud-backup:confirm-binding`（生成/指定云书标识）→ `cloud-backup:backup`（`disclosureConfirmed:true`，progress 事件到达）→ `cloud-backup:list`（含新世代）→ `cloud-backup:restore-copy`（grant 指到 `<files>/projects` 下新目录）→ 打开恢复副本确认 55 表/4 视图与草稿一致、`cloud-backup:view` 显示 `origin-readonly`；重启后 `cloud-backup:view` 仍 configured（凭据经 Keystore 解密）；`cloud-backup:clear-credential` 后绑定 unconfigured 且凭据文件无该账号。

---

## 7. Mock WebDAV 覆盖面（`test\mock-webdav.mjs`）

- 仅监听 `127.0.0.1:0`；Basic Auth 校验（固定账号/密码可改，缺/错→401 + `WWW-Authenticate`；`forbidden=true`→403）；`authEnabled=false` 可关。
- 方法：`OPTIONS`（200 + `DAV: 1, 2` + `Allow`）、`PROPFIND`（`Depth: 0/1/infinity` → 207 multistatus XML：自节点 + 直接子集合/文件，href 按段 percent-encode 防标记注入；不存在→404；支持 `propfindBody` 任意/恶意 XML）、`MKCOL`（父缺失→409；已存在→405 可配；成功→201）、`PUT`（`If-None-Match:*` 已存在→412；父缺失→409；成功 201 + ETag；记录每次 PUT 的 path/headers/bytes/sha256）、`GET`/`HEAD`（`Content-Length`；缺失 404；记录 `gets` 含 `found`）、`DELETE`（文件 204、集合递归、缺失 404，用于证明服务不调用）。
- 故障注入：`statusOverride`（按方法，如 `{PUT:507}`）、`overrideSuffixStatus`（`"PUT manifest.json": 507`）、`delayByMethod` / `delayBySuffix`（超时）、`stallUpload` + `onUpload`（停滞上传，可触发取消）、`dropAfterPutSuffix` + `corruptDroppedPut`（落盘后断流，校验 GET 回读）、`stallDownload` + `onDownload`、`dropDownloadAfterBytes`（下载中途断流）、`downloadCorruptSuffix`、`redirectSuffix`/`redirectLocation`（302 拒绝）、`propfindBody`（DOCTYPE/CDATA/越界 href/遍历/跨源/双 href/未闭合/非 UUID 子项/超长）。
- `stop()` 销毁停滞响应与全部 socket，避免 keep-alive/停滞句柄拖住测试进程。

---

## 8. 测试结果（`node --test test/`：43 通过 / 0 失败）

```text
ℹ tests 43
ℹ suites 0
ℹ pass 43
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 3381.2904
```

（`artifacts\test-run.txt` 为完整输出；测试中控制台出现的 `[cloud-backup] unmapped failure {name, code, syscall}` 是故意覆盖未映射错误码路径时的上游同款脱敏日志，已在用例内断言字段并捕获。）

| 文件 | 用例数 | 结果 | 主要覆盖（对应任务 ①–⑦） |
| --- | ---: | --- | --- |
| `01-connection-auth.test.mjs` | 6 | 全过 | ① 未配置 fail-closed + `testConnection` 无需配置；成功（1 次 PROPFIND Depth:0 + Basic 头）；401/403→`WEBDAV_AUTH`、404→`NOT_FOUND`、500/拒绝连接/超时→`NETWORK`；非法地址/凭据 10 组 `WEBDAV_INPUT_INVALID` 零网络；`connect` 地址优先/失败不落盘/加密落盘/轮换/`pkks1:` 格式/session-only |
| `02-backup-generations.test.mjs` | 5 | 全过 | ② direct 备份：4 级 MKCOL 链、PUT 顺序 `archive.ainovel→manifest.json→completion.json`、`If-None-Match:*`、`Content-Length`、Basic 头、SHA-256、manifest/completion 全字段、上传字节经 `verifyArchive`（schema 13 / 项目名）；3 世代全部保留、父子/兄弟分组、无 `latest`、`DELETE=0`；binding 模式 disclosure 必填/修订 1→2→3/父代链/进度顺序；导出期改绑→`BINDING_CONFLICT` 零网络；上传后改绑→`binding-not-saved` 且远端三件套完整、绑定未被旧上传覆盖 |
| `03-list-parsing.test.mjs` | 6 | 全过 | ③ PROPFIND Depth:1 请求头与 XML 解析、3 个世代字段全等、父集合忽略顺序分组、存储顺序保留、未完成世代（无 completion）忽略且不下载其归档；同源绝对 href 允许；4 类损坏/篡改世代全部跳过、损坏归档低层下载 `WEBDAV_REMOTE_INVALID` 无半成品；9 类恶意/畸形 XML 全部 `CLOUD_BACKUP_REMOTE_INVALID` 且 0 个后续 GET/HEAD/PUT、非 UUID 子项拒绝；超限 XML/401/500/中文书标识/不存在账号/错误脱敏；同代重复上传不同字节冲突不改原文件、相同字节幂等零 PUT |
| `04-restore-copy.test.mjs` | 4 | 全过 | ④ 真实项目备份→下载→P2-8 恢复：新 `projectId`/新 `project.json`、schema 13/55 表/4 视图/完整性/FK、书名/草稿正文/角色/生成账本一致、`origin-readonly` 绑定（revision 1）、进度 12 阶段精确顺序、原项目树指纹逐字节不变、暂存清零；同名父目录自动 `-2`/`-3`、占用 `targetRoot` 报错且 `keep.txt` 保留、同归档同目标幂等；损坏归档 `CLOUD_BACKUP_GENERATION_DAMAGED` 无目标/无临时文件；选项校验（目标缺失/双给/空书/空世代/未知账号/非法地址）与注入 adapter 的导出 5 类/恢复 5 类错误映射（含真实 `SchemaMigrationError.damagedReviewCycle` 透传） |
| `05-credentials-keystore.test.mjs` | 8 | 全过 | ⑤ AES-256-GCM `pkks1:` 格式/随机 IV/错误 key/篡改 tag·密文/截断/错前缀；适配器 Buffer/Uint8Array/base64 与 `available:false`；凭据文件仅含密文 base64、明文扫描 0 命中、重启（同 key 新 host）可读、同 secret 重存 IV 不同、轮换后旧/新明文均不在文件；错主密钥/篡改密文/解密抛错→`secret:null` + warning 且文件不动；4 类非法文档 fail-closed 且原字节保留；session-only 不写任何文件 + 轮换清旧持久记录；electron-shim 路径拒绝 `insecure_fallback`、接受 host 钩子并落盘 `pkks1:`；`clearCredential` 先解绑后清凭据（绑定文件损坏时凭据保留）；console 捕获+全目录扫描无明文 |
| `06-errors-cancel.test.mjs` | 6 | 全过 | ⑥ MKCOL 403/500/409 → `AUTH_FAILED/NETWORK_FAILED/NETWORK_FAILED` 零 PUT；PUT 507 全量/仅 manifest（507/409）→ `REMOTE_INVALID` 不写 completion、半成品对 list 不可见；PUT 401/403 → `AUTH_FAILED`；断流 PUT 完整→成功（GET 校验）、被篡改→`REMOTE_INVALID` 无 completion/manifest；上传停滞 150 ms 超时→`REMOTE_INVALID`、停滞中取消（指定 id/无参全取消）→`CANCELLED` 无 completion/manifest；导出中取消→`CANCELLED` 零网络请求、暂存清零、重复 operationId→`OPERATION_CONFLICT`；下载中途断流→`NETWORK_FAILED`、停滞中取消→`CANCELLED`、401/500/缺失世代→`AUTH_FAILED/NETWORK_FAILED/REMOTE_INVALID`，均无目标目录、无 `.webdav-download-*`/暂存残留；14 个 `WebDavBackupError` 映射表逐项断言 + 未映射日志仅脱敏字段 |
| `07-bindings-channels.test.mjs` | 3 | 全过 | ⑦ 绑定：空库、缺凭据、非法项目/书标识、`cloudBookId` 自动生成 UUID、父代去重保序、CAS 1→2 与陈旧冲突文件不变、`expectedRevision` 类型/数值校验、两项目共享旧账号时轮换保留旧凭据/无引用后自动清理、重启后历史保留且不可解密时 view=unconfigured、origin-readonly 写入、删除项目；8 通道全流程：view/connect/confirm-binding/backup/list/restore-copy/cancel/clear-credential 封套逐项断言、disclosure、`assertProjectSession` 两次调用、只读绑定拒绝备份且零网络、raw `targetProjectRoot` 忽略+forged grant 拒绝+无 resolver 拒绝、grant 一次性消费、`onRestoredProject` 抛错仅 `recentProjectUpdated:false`、进度事件经通道透出、活动取消封套 `state:'cancelled'`、clear-credential 计数与 view 状态；导出期改绑冲突封套、下载后清凭据→`binding-not-saved` 且恢复成功、损坏世代封套 |
| `08-bundle-api.test.mjs` | 5 | 全过 | 导出面（产物 53 导出名：46 函数/类 + 7 常量/对象）+ 8 通道名；build-meta 与产物字节/SHA/126 输入分项（55+45+8+11+5+2）一致、零残留、`createRequire("better-sqlite3")=6`、无 sourcemap、P2-8 归档标记内联；bundle 位置 `createRequire.resolve` 命中本包 shim 且转发 `../../../sqlite`、`../../../electron-shim`；桌面 schema 8 fixture `verifyArchive`（`sourceSchemaVersion=8`、`projectName=雨城档案`）；真实备份触发运行时 `require.cache` 命中 `host\webdav\node_modules\better-sqlite3\index.cjs` + `host\sqlite\dist\index.cjs` + `core.cjs`，无桌面原生包；`configureWebdavHost` 非法输入/状态/重配置（注入 archive/progress/android platform 默认 backend）与错误归一 |

---

## 9. 大小、耗时与基准（本机 Node v26.13.0 x64 / esbuild 0.28.2）

| 场景 | 归档/产物大小 | 耗时（3 轮 min / median / avg / max，ms） |
| --- | ---: | --- |
| `dist\pagekin-webdav.mjs` | **1,323,206 B（1,292.2 KiB）** | 构建 < 1 s |
| 种子 fixture 项目（`createFixtureProject`：真实迁移 0→13 + 种子行/资产） | — | 96.5 / **100.5** / 116.1 / 151.2 |
| `backupProject`（真实导出 + MKCOL/PUT×3 + GET 校验 + binding 推进 + 清理） | **687,112 B** | 73.7 / **74.3** / 96.6 / 141.8 |
| `listBackups`（PROPFIND + 逐代 completion/manifest GET + archive 全量 GET 哈希） | — | 3.2 / **3.9** / 3.9 / 4.5 |
| `restoreBackupAsCopy`（下载 + 校验 + P2-8 恢复安装 + origin-readonly 绑定 + 清理） | 687,112 B | 183.3 / **184.9** / 189.6 / 200.5 |
| 其中 WebDAV 下载（loopback，含 inspect + 全量 SHA-256 + fsync/link 发布） | 687,112 B | 6.2 / **7.3** / 7.0 / 7.5 |

> 基准原始数据：`artifacts\bench-report.json`、`bench-run.txt`；测试内另记 `[bench] direct backup: archive 687112 B, backupProject ~139.7–168.9 ms`（并行跑 8 个测试文件时受 CPU 争用偏慢）。归档体积与 P2-8 基准（687,025 B）基本一致（fixture 名称/时间戳差异致 +87 B）。本机为 Windows；Android 设备数值待复测。

---

## 10. 问题与解决 / 设计决策

1. **上游 controller 过重**：`cloud-backup-controller.ts` 顶层 import `electron.safeStorage`、`database`（better-sqlite3 单例）、`portable-export-host`（worker_threads）、`external-file-grant-service`、`project-controller`、`ipc/handle`，整包打包会拉入大量桌面壳且无法在单文件 bundle 中保留 Worker。决策：**只打包三个真实 service**（WebDAV/凭据/绑定，零改动），自写 `src\backup.ts` + `src\channels.ts` 按 controller 行序镜像（校验顺序、错误码、封套、CAS、暂存命名、清理告警），用 07 的通道测试逐项对照 controller 测试断言；并在报告与 README 标注。
2. **`testConnection` 与 `connect` 的错误码分层**：`testConnection` 是 `WebDavBackupService.checkConnection` 的薄封装，抛上游 `WEBDAV_*`；`connect`/`backupProject`/`listBackups`/`restoreBackupAsCopy`/`confirmBinding`/`clearCredential` 抛 `CloudBackupHostError('CLOUD_BACKUP_*')`；`cloudBackupFailure()` 统一把两者/fs 错误转为上游封套。
3. **electron-shim `safeStorage` 不安全回退**：shim 在 `NODE_ENV=test` 或 `allowInsecureSafeStorageFallback:true` 时 `isEncryptionAvailable()` 返回 true 并用 `shim-insecure-v1:`+base64 存储（等于明文）。解决：`safeStorageFromShim()` 在 `getSelectedStorageBackend()` 为 `insecure_fallback`/`unknown` 时强制报告不可用，`encryptString` 也先检查；`test\05` 专门断言即便 shim 认为可用，凭据文件也不会被写出（降级 session-only）。
4. **`host\archive\src` 在开发期间新增 `@pagekin/host-knowledge` 依赖**：初次构建报 `Could not resolve "@pagekin/host-knowledge"`（P2-8 记录时 archive 尚无 `knowledge-adapter.ts`）。解决：`scripts\build.mjs` 按 `host\entry` 同款 alias 指向 `host\knowledge\dist\index.mjs`（并加入存在性断言与输入统计），tsconfig `paths` 补 `@pagekin/host-knowledge → ../knowledge/dist/index.d.ts`；bundle 因内联 knowledge dist 增大约 180 KB（总 1.29 MB）。未修改 `host\archive` 任何文件。
5. **`createRequire` 局部 `require('better-sqlite3')`（P2-2/P2-8 已知）**：esbuild alias 不重写；构建生成 `node_modules\better-sqlite3`（→ `../../../sqlite/dist/index.cjs`）与 `node_modules\electron` 转发 shim，`scan-bundle.mjs` 与 `test\08` 分别验证 `require.resolve` 与 `require.cache`（6 处 `requireN("better-sqlite3")`）。
6. **mock 与测试口径修正**（均只影响测试，不改产品逻辑）：
   - mock `forbidden` 最初只在凭据错误时返回 403，改为任何请求都 403（测试 403 映射）；`gets` 改为在 404 前记录（断言不存在文件的 GET 也被验证）；`connect` 测试用不同密码需同步改 mock 密码（mock 只接受单一密码）。
   - “同代不同字节上传”：上游先 `existingMatches` GET 比对（同长度不同字节直接 `REMOTE_CONFLICT` 且不发 PUT；若已有字节更长则 `WEBDAV_RESPONSE_TOO_LARGE`）；412+GET 校验路径由“断流 PUT”用例覆盖。
   - 多项目/恢复后 `assertProjectSession` 需识别恢复出的新 projectId（测试用 `knownProjects` 表模拟宿主 projectAccess）。
   - 同一测试文件内重配 host 若不换 key 必须复用同一 keystore 对象（`testKeystore(api)` 每次生成随机主密钥；换 key 即模拟“错主密钥”）。
   - 上游 `saveOriginReadonly` 对已有 writable 绑定的项目会抛 `CLOUD_BINDING_REVISION_CONFLICT`（恢复副本总是新 projectId），测试按此语义为全新 UUID 建 origin-readonly。
7. **`npm install` 的 `allowScripts` 警告**：本机 npm 对 `esbuild@0.28.2` postinstall 给出 `not yet covered by allowScripts` 警告并返回非 0 退出码，但平台二进制由 optionalDependencies（`@esbuild/win32-x64`）提供，`import('esbuild')` 与构建正常（0.28.2）。不影响产物；在严格 npm 配置环境可用 `npm install-scripts approve esbuild` 或忽略。
8. **上游“旧代清理”不存在**：原始需求提到“代数递增/旧代清理按上游规则”。核对 `webdav-backup-service.ts`/controller/测试后确认上游**没有任何删除或保留上限逻辑**（无 DELETE 方法、无 `latest` 指针、列表从不解引用父代）；“规则”即保留全部世代 + 父代链/兄弟分组。本包不擅自新增删除（避免偏离上游协议、导致旧代被误删），并在测试中断言 `DELETE=0` 与三代全保留；若后续产品需要清理策略，应作为上游级新特性另行设计（见 §11）。
9. **`SchemaMigrationError.damagedReviewCycle` 跨包传递**：`src\backup.ts` 用 `instanceof SchemaMigrationError`（bundle 内同一类），`src\index.ts` 再导出该类便于宿主/测试构造与判断；`cloudBackupFailure()` 原样放入封套。
10. **构建日志自写冲突**：`scripts\build.mjs` 自己写 `artifacts\build-log.txt`，PowerShell 重定向到同一文件导致 `EBUSY`；改将 stdout 重定向到 `build-run.txt`（`artifacts\build-log.txt` 仍由脚本写）。`bench.mjs` 同理自写 `bench-run.txt`。

---

## 11. 遗留项与已知限制

1. **真实 WebDAV 服务未测（按任务约束只连 127.0.0.1 mock）**：Nextcloud/OwnCloud/坚果云/Apache mod_dav 等的实际响应差异（如 `MKCOL` 已存在返回 405/301/412、PROPFIND 列出非 UUID 杂项文件、`Depth:1` 分页/大小写/URL 编码风格、`Content-Length` 缺失/chunked）未实测。注意上游 `generationHrefs()` 对 generations 目录下任何非 UUID 子项（含服务器生成的 `.DS_Store`/缩略图/隐藏文件）都会整表拒绝为 `WEBDAV_DAV_RESPONSE_INVALID`（P2-9 保持上游行为，没有放宽）。
2. **真实 TLS 证书/重定向未测**：`redirect:'error'` 已由 mock 302 用例覆盖（不跟随、不向目标 origin 发请求）；真实 HTTPS 自签/过期/中间人证书、系统信任库、代理（`config:set proxy` 启用时 `WEBDAV_PROXY_UNREACHABLE`/`WEBDAV_PROXY_LOGIN_REQUIRED` 映射代码已随 `network-proxy.ts` 打包并单测映射表，但未用真实 HTTP 代理/SOCKS5 实测）。
3. **大归档（GB 级）流式/内存**：上传走 `fs.createReadStream` + `duplex:'half'`、下载走流式写入并边写边哈希（上游实现，理论上常数内存）；但 `listBackups` 对每个世代**全量下载并哈希归档**（上游 `verifyArchiveContent=true`），大量/大归档时列表会慢且耗流量；测试仅用 ~0.67 MB 归档。未做 1 GB+ / 断点 / 弱网长期测试。
4. **非空 LanceDB 知识库**：沿用 P2-8 限制——空知识库正常导出/恢复；带 `.ai-novel/lancedb` 的桌面项目导出触达 `ANDROID_HOST_VECTOR_STORE_UNAVAILABLE`（映射 `CLOUD_BACKUP_ARCHIVE_FAILED`）；非空 `portable-knowledge-source.json` 的恢复在 P2-8 走 `host/knowledge` 适配（本次内联的 `host/archive/src` 已含 `knowledge-adapter.ts` + `host/knowledge/dist`，但 P2-9 未单独构造非空知识库归档测试，属于 P2-7b/P2-8 验收范围）。
5. **桌面 worker_threads 导出未复用**：与 P2-8 一致，同线程调用 `exportProjectArchive`（无 Worker 隔离/SharedArrayBuffer 闸门）；导出取消只在阶段间/发布前生效，SQLite 备份/单文件哈希期间不可中断（上游行为）。
6. **无旧代清理/配额**：上游协议无 `DELETE`、无保留上限；本包未新增清理；长期备份会累积远端世代（含孤儿半成品：上传了 `archive.ainovel`/`manifest.json` 但 `completion.json` 失败时，列表会忽略，但远端文件残留，无 DELETE API 可清）。`listBackups` 遇非 UUID 杂项会整表拒绝（见 1）。
7. **恢复副本的 `recent-projects` 登记与恢复副本的 `project_name` 读取**：由 `host\entry` 的 `onRestoredProject` 回调负责（本包不直接触碰 `recent-projects.json` 与 `database.ts` 单例）；`cloud-backup:restore-copy` 的 grant 解析/签发 dialog 通道也未在 `host\entry` 注册，需要接入时补上。
8. **Android Keystore 真机链路未验证**：`createAesGcmKeystore` 假设启动期异步取/建 32 字节主密钥并缓存在内存；真机上 PagekinPlatform/Keystore 的异步桥、主密钥包裹/轮换、应用升级/备份迁移时的密文兼容需在设备验证。当前测试用随机 32B key 的本地 AES-GCM 模拟（`test_keystore_aes256gcm_random_key`，仅测试）。
9. **目标设备 Node 24.5.0 未实测**：本机 Node v26.13.0；Node 24.5 上需复测 `AbortSignal.any/timeout`、`fetch` 流上传 `duplex:'half'`、`fs.linkSync` 暂存发布、`node:sqlite`（P2-8 限制）、`http.setGlobalProxyFromEnv` 缺失（P2-2 已有兜底，WebDAV 元数据/传输请求不受影响）。
10. **UI/桥接层未接**：`cloud-backup:*` 通道尚未注册进 `host\entry`（按任务未改）；Web 前端进度展示（`cloud-backup:progress` 事件）、恢复目标 dialog/grant 签发、`host\entry` 部署脚本纳入 `pagekin-webdav.mjs` 待后续接入。
11. **`host\archive` 并行演进风险**：本包以只读源码方式内联 `host\archive\src\index.ts`；若 `host\archive` 后续再新增依赖/改签名，需要重跑本包 `node scripts\build.mjs` 并同步 alias（构建脚本已对缺失 dist 做显式断言）。当前产物的归档行为与构建时 `host\archive\src`（含 `knowledge-adapter.ts`）一致。

---

## 12. 复现命令与产物清单

```powershell
Set-Location 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\webdav'
node scripts/build.mjs
node scripts/scan-bundle.mjs
node --test test/
node scripts/bench.mjs
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
# 或 npm 脚本（本机 npm 为 .cmd）：
& "C:\Program Files\nodejs\npm.cmd" run build
& "C:\Program Files\nodejs\npm.cmd" run scan
& "C:\Program Files\nodejs\npm.cmd" test        # = node scripts/build.mjs && node --test test/
& "C:\Program Files\nodejs\npm.cmd" run bench
& "C:\Program Files\nodejs\npm.cmd" run typecheck
```

| 产物（相对 `host\webdav\`） | 说明 |
| --- | --- |
| `dist\pagekin-webdav.mjs` | 生产单文件 ESM，1,323,206 B，SHA-256 `856fcf90816d9b285aab1bcf8a0fad42ef92b7ca7f540e5860cb4417d77c4639` |
| `artifacts\build-meta.json` | esbuild 输入/alias/shim/扫描/metafile 摘要（126 输入 = 55 + 45 + 8 + 11 + 5 + 2） |
| `artifacts\build-log.txt` / `build-run.txt` | 构建摘要（1,323,206 B；残留计数） |
| `artifacts\scan-report.txt` / `scan-run.txt` | 23/23 检查通过 |
| `artifacts\typecheck.txt` | `tsc --noEmit` 输出（0 B，exit 0） |
| `artifacts\test-run.txt` | `node --test test/` 原始输出：43 pass / 0 fail / 3,381 ms（另一轮 3,402 ms） |
| `artifacts\bench-report.json` / `bench-run.txt` | 3 轮基准原始数据：归档 687,112 B；backup 74.3 ms；list 3.9 ms；restore 184.9 ms（download 7.3 ms） |
| `node_modules\better-sqlite3\`、`node_modules\electron\` | 本包构建生成的转发 shim（部署时随包或复用同款） |
| `README.md` | 包内速查与 API/协议摘要 |
