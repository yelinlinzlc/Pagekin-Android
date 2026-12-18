# @pagekin/host-webdav（P2-9 WebDAV 云备份/恢复独立包）

把上游 Pagekin 的 WebDAV 云备份服务原样跑在 Android Node 宿主（目标 Node 24.5）里的独立 TS/ESM 包：
只读打包上游真实模块（`electron/services/webdav-backup-service.ts`、`cloud-credential-store.ts`、
`cloud-project-binding-store.ts` 及其纯 Node 依赖）+ P2-8 `host/archive/src/index.ts`（真实归档导出/恢复）+
`host/electron-shim`（alias `electron`）+ `host/sqlite`（alias `better-sqlite3` + `node_modules` 转发 shim），
输出单文件 ESM `dist/pagekin-webdav.mjs`。全部测试只访问 `127.0.0.1` 本地 mock WebDAV（`test/mock-webdav.mjs`）。

## 命令

```powershell
Set-Location 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\webdav'
node scripts/build.mjs        # 重建 dist/pagekin-webdav.mjs + node_modules 转发 shim + artifacts/build-meta.json
node scripts/scan-bundle.mjs  # 扫描裸 specifier / 验证 shim 解析 -> artifacts/scan-report.txt（23/23 PASS）
node --test test/             # 43 个用例（8 个测试文件）
node scripts/bench.mjs        # 3 轮归档大小/耗时基准 -> artifacts/bench-report.json
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
```

## 目录

```text
src/
  index.ts            公共入口（API、通道 facade、上游服务再导出、常量）
  types.ts            公共类型（HostKeystoreHooks / ArchiveAdapter / 进度事件 / 选项与结果）
  host.ts             configureWebdavHost / 状态 / staging（cloud-backup-staging/<operationId>-XXXX）/ 操作注册与取消
  keystore.ts         createAesGcmKeystore（pkks1: AES-256-GCM）+ safeStorageFromKeystore + safeStorageFromShim
  credentials.ts      testConnection / connect / 凭据存取与清除（真实 CloudCredentialStore）
  bindings.ts         confirmBinding / getBackupView / 绑定存取（真实 CloudProjectBindingStore）
  backup.ts           backupProject / listBackups / restoreBackupAsCopy / cancelBackup（上游 controller 等价流程）
  channels.ts         createCloudBackupChannelHandlers / registerCloudBackupHostChannels（cloud-backup:* 8 通道）
  errors.ts           CloudBackupHostError / CloudBackupErrorCode 映射 / cloudBackupFailure()
  archive-binding.ts  默认归档适配器（读取 P2-8 host/archive/src/index.ts，可经 configureWebdavHost({ archive }) 替换）
  shims/              @lancedb/lancedb、apache-arrow 显式抛错桩（非空知识库 fail-closed）
scripts/              build.mjs / scan-bundle.mjs / bench.mjs
test/                 mock-webdav.mjs + helpers.mjs + 01..08 测试
dist/pagekin-webdav.mjs   单文件 ESM 产物
artifacts/            build-meta.json / build-log.txt / scan-report.txt / test-run.txt / bench-report.json / typecheck.txt
node_modules/         devDeps（esbuild/typescript/@types/node）+ 构建生成的 better-sqlite3、electron 转发 shim
```

## 公开 API（`import ... from 'dist/pagekin-webdav.mjs'`）

- 宿主配置：`configureWebdavHost({ dataDir, keystore?, archive?, onProgress?, fetchImpl?, timeoutMs?, transferTimeoutMs?, platform?, idFactory?, now? })`
  → `getWebdavHostState()`。`dataDir` 是凭据/绑定/暂存文件的根目录（等价于上游 `getGlobalDataRoot()`）。
- 连接：`testConnection(config)`（抛上游 `WebDavBackupError`：`WEBDAV_AUTH`/`WEBDAV_NOT_FOUND`/`WEBDAV_NETWORK`/`WEBDAV_INPUT_INVALID`，无需先配置宿主）；
  `connect({ accountId?, endpoint, username, secret })`（controller 等价：先校验地址 → PROPFIND 检查 → 才保存凭据；抛 `CloudBackupHostError`）。
- 凭据：`saveCredential` / `listCredentials` / `resolveCredential` / `clearCredential`。落盘 `<dataDir>/cloud-backup-credentials.json`
  （上游 v1：`{version:1,accounts:[{accountId,endpoint,username,encryptedSecretBase64}]}`，仅 secret 密文）。
  注入同步 `HostKeystoreHooks`（`encrypt(plain)→Buffer|Uint8Array|base64`、`decrypt(buf)→string`、`backend?`、`available?`）；
  未注入时消费 electron-shim `safeStorage` 的 host 钩子（`configureHost({keystoreEncrypt,keystoreDecrypt})`），并**拒绝** shim 的
  `insecure_fallback` 明文 base64 回退；keystore 不可用/抛错时上游自动降级 session-only（`persistence:'session-only'` +
  `CLOUD_CREDENTIAL_SESSION_ONLY`，不写盘）。
- 绑定：`confirmBinding({ localProjectId, localEndpointAccountId, cloudBookId?, lastSelectedParentGenerationIds, expectedRevision })`
  （revision CAS、`cloudBookId` 省略生成 UUID、账号轮换后仅在旧凭据无引用时清理）、`getBinding` / `listBindings` / `getBackupView` /
  `removeDeletedProjectBinding` / `markAccountUnconfigured`。落盘 `<dataDir>/cloud-backup-bindings.json`（上游 v1）。
- 备份：`backupProject({ projectPath, localProjectId?, config?, cloudBookId?, parentGenerationIds?, disclosureConfirmed, operationId?, signal?, onProgress?, generationIdFactory?, now?, assertProject? })`
  - `disclosureConfirmed` 必须显式 `true`；
  - binding 模式（`localProjectId`）：导出前捕获 revision/父代 → 导出 → 复核项目与绑定 → 上传 → 以 CAS 把绑定推进为
    `lastSelectedParentGenerationIds:[newGenerationId]`；CAS 失败返回 `state:'binding-not-saved'`（远端世代保留）；
  - direct 模式（`config:{accountId}|{endpoint,username,secret}` + `cloudBookId`）：不读写绑定；
  - 暂存 `<dataDir>/cloud-backup-staging/<operationId>-XXXXXX/backup.ainovel`，结束/失败/取消均清理；上传布局
    `books/<cloudBookId>/generations/<uuid>/{archive.ainovel,manifest.json,completion.json}`（MKCOL 链 + `If-None-Match:*` PUT +
    GET 校验 + completion 最后提交；无 `latest`、无 DELETE/清理）。
- 列表：`listBackups({ config?, accountId?, cloudBookId, signal? })` → 上游 `WebDavGeneration[]`（PROPFIND Depth:1 解析、
  逐世代校验 completion/manifest/archive 内容哈希、跳过损坏/未完成世代、按父集合分成 `hasSibling/siblingGenerationIds`）。
- 恢复副本：`restoreBackupAsCopy({ config?|accountId?, cloudBookId, generationId, targetParentDir?|targetRoot?, suggestedName?, newProjectId?, operationId?, signal?, onProgress?, now?, saveBinding? })`
  → 下载到 `<staging>/restore.ainovel`（上游流式下载 + SHA-256 校验）→ P2-8 `restoreProjectArchive` 安装为新项目（新 projectId；
  `targetParentDir` 自动选 `<书名>[-N]` 不覆盖；不修改原项目）→ 账号可解析时写 `origin-readonly` 绑定。返回 `{state, operationId, receipt,
  bindingSaved, binding, generationId, cloudBookId, download:{archiveSha256,archiveByteSize,elapsedMs}, elapsedMs}`。
- 取消：`cancelBackup(operationId?)`（传 UUID 取消单个，省略取消全部 active）→ `{success:true,cancelled:boolean}`；`getActiveOperations()`。
- 通道 facade：`createCloudBackupChannelHandlers({ assertProjectSession?, resolveRestoreTarget?, onRestoredProject?, onProgress? })`
  → 8 个 `cloud-backup:*` 处理函数（请求校验、响应封套、`CloudBackupFailure`、操作租约、grant 解析、recent 登记失败降级均对齐上游
  `cloud-backup-controller.ts`）；`registerCloudBackupHostChannels(ipc, options)` 批量注册到 `{ handle(channel, handler) }`。
- 再导出：上游服务与错误类（`WebDavBackupService`、`WebDavBackupError`、`CloudCredentialStore`、`CloudProjectBindingStore`、
  `normalizeWebDavEndpoint`、`CLOUD_CREDENTIAL_SESSION_ONLY_WARNING`、`CLOUD_BACKUP_BINDINGS_FILE`）、P2-8 归档函数
  （`exportProjectArchive`、`restoreProjectArchive`、`inspectArchive`、`verifyArchive` 及其错误类）、`SchemaMigrationError`。

## 上游协议摘要（真实 `WebDavBackupService`）

- 认证：`Authorization: Basic base64(username:secret)`；`redirect: 'error'`（不跟随重定向，防凭据外带）。
- 连接：`PROPFIND` 根地址，`Depth: 0`，`Accept: application/xml`；207/2xx 成功。
- 目录：`MKCOL books/`、`books/<book>/`、`books/<book>/generations/`、`.../generations/<uuid>/`，带 `If-None-Match: *`，接受 201/405。
- 世代目录三件套（严格键校验）：
  - `archive.ainovel`：`.ainovel` 便携归档（store-only ZIP，P2-8 导出），PUT 流式、`Content-Length` + `If-None-Match:*`；
  - `manifest.json`：`{version:1,cloudBookId,generationId,parentGenerationIds,createdAt,originProjectId,portableSnapshotGeneration,archive:{file:'archive.ainovel',sha256,byteSize}}`；
  - `completion.json`（最后写，唯一提交标记）：`{version:1,cloudBookId,generationId,manifest:{file:'manifest.json',sha256,byteSize},archive:{…},completedAt}`。
- 不确定结果（PUT 408/409/412/5xx/断流）→ GET 回读比对 SHA-256/长度，再决定成功/`WEBDAV_REMOTE_CONFLICT`。
- 列表：`PROPFIND books/<book>/generations/ Depth:1`，正则解析 multistatus（拒绝 DOCTYPE/ENTITY/CDATA/越界或跨源 href/非 UUID 子项），
  对每个 UUID 子目录 GET completion → 校验 manifest 哈希 → GET archive 全量哈希；404 视为空书；损坏/未完成世代跳过。
- 下载：GET archive 流式写 `.restore.ainovel.webdav-download-*.tmp`（0600, `wx`）→ 校验长度/SHA-256 → `fsync` + `linkSync` 原子发布（不覆盖已存在目标）→ 失败/取消清理临时文件。
- 代数/保留：**上游没有删除/清理逻辑**（无 DELETE、无 `latest` 指针、无保留上限），每次备份创建新 UUID 世代，父代由
  `parentGenerationIds` 串联（binding 备份把父代推进为上一世代），同父集合的世代互为 sibling；旧世代全部保留。
- 错误：401/403→`WEBDAV_AUTH`；404→`WEBDAV_NOT_FOUND`；其它非 2xx/网络/超时/重定向→`WEBDAV_NETWORK`；XML 非法→`WEBDAV_DAV_RESPONSE_INVALID`；
  超限→`WEBDAV_RESPONSE_TOO_LARGE`；哈希/描述符不符→`WEBDAV_REMOTE_INVALID`；不确定 PUT 不符→`WEBDAV_REMOTE_CONFLICT`；
  取消→`WEBDAV_CANCELLED`；代理失败→`WEBDAV_PROXY_*`。controller 映射见 `src/errors.ts`。

## 进度事件

`onProgress(event)`（`configureWebdavHost` 与单次调用均可传，异常被吞不影响操作）：
`{scope:'backup'|'restore', operationId, phase, at, exportPhase?, round?, restorePhase?, generationId?, state?, bindingSaved?, elapsedMs?}`

- backup：`staging` → `export`(exportPhase=`snapshot|check|tidy|package`, round) → `upload:start` → `upload:done` → `binding` → `cleanup` → `done`(state=`backup-complete|binding-not-saved`)
- restore：`staging` → `download:start` → `download:done` → `restore`(restorePhase=`start|extracted|installing|reserved|committed|done`) → `binding` → `cleanup` → `done`(state=`restore-complete|binding-not-saved`)

## 已知限制

见验收记录 `安卓移植/验收/P2-9_WebDAV云备份独立包_记录.md` §11（真实 WebDAV 服务/真实 TLS/重定向未测；非空 LanceDB 知识库受 P2-8 桩限制；
桌面 worker_threads 导出未用，同线程导出；恢复绑定/最近项目登记由宿主回调负责；未在 Android 设备 Node 24.5 复测）。
