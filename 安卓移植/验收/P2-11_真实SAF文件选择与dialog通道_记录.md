# P2-11 真实 SAF 文件选择与 `dialog:*` / `fs:grant-*` 通道接入 — 记录

> 日期：2026-12-18 · 状态：✅ 完成（验证全部通过；本记录在子代理因配额中断后由主 Agent 依据其已落地产物与实测日志整理）
> 设备：MEmu Android 9 / x86_64 / WebView 104（`-s 127.0.0.1:21503`）；未触碰真机。

## 一、结论

- `host\entry` 已把上游的 dialog / 文件授权 / 导入 / 角色头像控制器接到**真实 Android SAF**（DocumentsUI），不再依赖预设桩或手动队列；真机/模拟器上真实系统文件选择器、多选、目录树、保存对话框、取消/超时恢复、写回与真实 React UI 导入路径全部跑通。
- 设备端 `app\tools\saf-e2e.js`：**13 / 13 PASS**（约 100 s）。
- 本地：`host\entry` `node --test` **68 / 68 PASS**（新增 `09-saf-bridge.test.mjs` 7 条）；`--smoke` **ok=true / 63 checks**，通道目录 **304 = 282 上游 + 22 host/test**。
- 设备回归：`upstream-e2e` 12/12、`host-e2e` 16/16、`project-e2e` 16/16、`generation-e2e` 11/11、`kb-e2e` 10/10、`platform-prod-e2e` 11/11 全过。
- 新 APK：`app\build-output\pagekin-dev-shell-debug.apk` = `saf-debug.apk` 快照，**389,564,987 B**，SHA-256 `0A51FEBD2B8329F0424055CF9671BA3568F70DF7480D1751ABD99C1B377D11BE`；host bundle **3,444,263 B**，SHA-256 `1aa66f8ba380fee3043d5066a8ed183e2bf9a5607c7e03086d9a0cefd5eef6b5`（328 输入：上游 electron 192 + src 116 + host 13 + 其他）。

## 二、上游契约盘点与接入结果

| 通道 | 上游 handler | 参数 → 返回（上游契约） | Android 实现 | 实测 |
| --- | --- | --- | --- | --- |
| `dialog:select-knowledge-files` | `kb-controller.ts`（P2-7b 已接；P2-11 改真实 SAF） | 选择知识库文件 → 路径数组 / null | `dialog.showOpenDialog` 钩子 → SAF `pickFiles`（multiple，txt/md/epub 等）→ `saf-inbox/<session>/` 暂存路径；每个文件登记 `fs:grant-read-file` 一次性授权 | `saf-e2e` 单选/多选 PASS；真实 UI 知识库导入 PASS |
| `dialog:select-novel-files` | `import-controller.ts:280` | 结构化请求（用途、多选、MIME）→ `{success, files, inspection…}` | `registerImportController` 真实注册 → SAF `pickFiles` 多选 → 暂存文件送上游导入控制器解析（TXT/MD/EPUB） | 单 TXT（2 章：雪夜/归人）、多选 EPUB+TXT（3 章：铜镜/雪夜/归人）PASS |
| `dialog:select-export-directory` | `external-file-grant-controller.ts:97` | → `{grantId, displayName}` | SAF `pickDirectory`（`ACTION_OPEN_DOCUMENT_TREE`，持久化读写权限）→ 将目录镜像到 `files/saf-trees/<hash>/<displayName>` 并登记 grant | PASS（诊断记录 `export-directory` grant + treeUri + persisted） |
| `fs:grant-read-file` | `external-file-grant-controller.ts:120` | grantId → 暂存文件路径/内容 | 映射到 `saf-inbox` 暂存文件；一次性消费 | 单/多选内容字节一致 PASS |
| `fs:grant-write-file` | `external-file-grant-controller.ts:137` | grantId + 相对路径 + 内容 → 写回选中目录 | 上游先写入镜像树文件，再由宿主 `writeTreeFile` 写回真实 tree URI（合并/嵌套/覆盖截断）；路径逃逸拒绝；未知/过期 grant 失败；写回失败返回明确错误码 | 合并/嵌套/覆盖/越权拒绝/未知 grant 全 PASS |
| `fs:grant-mkdir` | `external-file-grant-controller.ts:158` | grantId + 目录名 → 建子目录 | 镜像树建目录 + `createTreeDirectory` 写回 SAF 树 | PASS |
| `dialog:select-folder` | `project-controller.ts` / `dialog` 钩子 | 选择项目目录 → 路径 / grant | SAF `pickDirectory` → 镜像目录 `files/saf-trees/<hash>/<displayName>` → `project:create` / `project:open` 在该目录建项/打开 | PASS（真实 `project:create + project:open`） |
| `character-avatar:choose` / `commit` / `read-batch` / `remove` | `character-avatar-controller.ts` | 选图 / 提交压缩头像 / 批量读 / 移除 | 注册上游 `registerCharacterAvatarController`（SAF 选图 + 项目数据根 + host:saf 钩子） | 注册与 smoke 校验 PASS；e2e 未单独走头像全流程（遗留） |
| `dialog:select-directory` | —（上游无此通道名，原任务描述中的泛称） | — | 对应上游实际通道 `dialog:select-folder`、`dialog:select-export-directory`、`dialog:select-legacy-project` | 见上 |
| `host:saf-probe`（host 测试/诊断） | — | `{action, params, timeoutMs}` → 原生 SAF 结果/错误 | 原始桥探测通道，供诊断/负向测试（超时、无效 treeUri、迟到响应） | e2e 用例使用 PASS |

通道数量变化：294（273 上游 + 21 host）→ **304（282 上游 + 22 host）**；新增 9 条上游通道（上表 `dialog:select-export-directory`、`dialog:select-novel-files`、`fs:grant-*` 3 条、`character-avatar:*` 4 条）+ 1 条 `host:saf-probe`。

## 三、实现

### 1. 原生 SAF 插件（`app\android\app\src\main\java\com\pagekin\shutong\PagekinPlatformPlugin.java`）
- `pickFiles({mimeTypes, multiple, title?, maxBytes?})`：`ACTION_OPEN_DOCUMENT`（`EXTRA_MIME_TYPES`、可选 `EXTRA_ALLOW_MULTIPLE`），对每个 URI `takePersistableUriPermission`（读）并流式复制到 app 私有暂存目录 `files/saf-inbox/<session>/<原文件名>`（同一批共享一个会话目录），返回 `{canceled, files:[{path,name,size,mime,uri}], session}`；受 `maxBytes`（默认上限）与文件名清洗保护。
- `pickDirectory({title?})`：`ACTION_OPEN_DOCUMENT_TREE`，持久化读写权限，递归镜像选中目录到 `files/saf-trees/<hash>/<displayName>`，返回 `{canceled, directoryPath, treeUri, displayName}`（供上游 grant 与真实项目路径使用）。
- `saveFile({suggestedName, mimeType, defer?, content?|base64?|sourcePath?})`：`ACTION_CREATE_DOCUMENT`。`defer:true` 时返回 `{canceled, uri, name, deferred:true}`，之后由 `writeUriFile` 写入（流式从 `sourcePath` 复制，或写 content/base64）；非 defer 直接写入；`takePersistableUriPermission` 读写；文件已存在时处理覆盖。
- `writeUriFile({uri, sourcePath|content|base64})`、`writeTreeFile({treeUri, relativePath, sourcePath|content})`、`createTreeDirectory({treeUri, relativePath})`：写回/建目录；`treeUri` 无效或 provider 不可用返回明确错误对象（错误码 + 消息），不崩溃。
- `getSafState()`：返回 persisted URI、inbox/trees 根目录、最近一次动作等诊断（供 `saf-e2e` 与宿主 `saf` 诊断消费）。
- 同一时间只允许一个进行中的交互请求（后续请求排队/拒绝），`onActivityResult` 释放；Android 生命周期内不静态持有 Activity；`ContentResolver` 流式复制不做整文件大缓冲。

### 2. 宿主 ↔ WebView 桥
- 宿主侧（`host\entry\src\host-runtime.ts`）新增 `requestSaf(action, params, {timeoutMs})`：生成 `requestId`，通过 `deliverEvent('host:saf-request', {requestId, action, params})` 下发（走既有 `ipc:event` 通道），在 `safPending` 中等 Promise；超时（默认 picker 180 s / 回写 30 s，e2e 可配短超时）返回 `SAF_BRIDGE_TIMEOUT` 并记录 `timeouts`；runtime 关闭时挂起请求统一以 `SAF_RUNTIME_CLOSED` 结束；迟到响应被丢弃并计入 `lateResponses`。
- `bridge-shim.js`：监听 `api.on('host:saf-request', handleSafRequest)`，对 action 做白名单校验（`SAF_ACTIONS = pickFiles | pickDirectory | saveFile | writeTreeFile | createTreeDirectory | writeUriFile | getSafState`），调用 `Capacitor.Plugins.PagekinPlatform[action](params)`，结果规范化后经原始 `nodejs.send({eventName:'saf:response', args:[payload]})` 送回（不占 `aiNovelAPI.invoke` 的 pending id，可与其他 invoke 并发）；维护 `safBridge` 统计（requests/ok/canceled/errors/responsesSent/invalidRequests/lastAction/lastError）。
- `app\www\nodejs\index.js`：新增 `channel.on('saf:response', payload => runtime.handleMessage({eventName:'saf:response', args:[payload]}))`，未匹配（超时/迟到）只记日志；`runtime.getDiagnostics()` 暴露 `saf`（enabled/requests/responses/ok/canceled/errors/timeouts/lateResponses/pending/lastAction/lastPick/grants/saves/hostErrors）与 `safBridge`。
- 宿主 `dialog` 钩子解析顺序：FIFO 预设队列（`host:dialog-queue`）→ 调用方 hook → SAF hook（`options.saf.enabled`）→ 安全回退 `canceled`。所以原有 e2e/单测预设路径不受影响，只有启用 `saf.enabled`（`app\www\nodejs\index.js` 启动时注入原生桥）才走真实 SAF。
- SAF 写回包装：`fs:grant-write-file` / `fs:grant-mkdir` 成功后，若 grant 来自 SAF 目录选择，宿主用 `writeTreeFile` / `createTreeDirectory` 同步到真实 tree URI；相对路径经 `path.resolve` 校验必须位于 grant 根内（逃逸直接 `safRecordError` + `EXTERNAL_FILE_GRANT_EXPIRED`/失败封套）。
- `host\entry\src\host-main.ts`：新增 `host:saf-probe` 与 smoke 检查（304 通道、P2-11 9 条上游通道 + `host:saf-probe` 注册、`diagnostics.saf`）。

### 3. `app\www` 部署
- `app\www\nodejs\pagekin-host.mjs`（3,444,263 B）+ `app\www\nodejs\index.js`（13,656 B）+ `app\www\bridge-shim.js`（48,039 B）已同步进 `app\android\app\src\main\assets\public\`（`cap sync`），APK 内 `assets/public/nodejs/pagekin-host.mjs`、`bridge-shim.js`、`nodejs/index.js`、`index.html` 与仓库文件 SHA-256 一致；上游真实 React dist 资产未变（`assets/index-BR9NgcwP.js` + 193 assets + fonts-mobile）。

## 四、测试结果

### 1. 本地 `host\entry`
- `node --test`：**68 tests / 68 pass / 0 fail**（约 2.76 s）；新增 `test\09-saf-bridge.test.mjs` 7 条：
  1. boot: 304 channels; P2-11 SAF channels + `diagnostics.saf` exposed; saf disabled by default
  2. SAF pickFiles hook drives `dialog:select-knowledge-files` + `fs:grant-read-file` with real staged path; single-use grant
  3. SAF cancel returns `canceled:true` for dialogs (upstream null) and does not poison later calls; native error is explicit
  4. SAF pickDirectory → `dialog:select-export-directory` grant; `fs:grant-write-file/mkdir` mirrored to tree; mirror failure explicit
  5. SAF pickDirectory + `dialog:select-folder` drives `project:create` in staged tree; saveFile hook returns deferred staging path
  6. SAF pickFiles drives `dialog:select-novel-files` (author-manuscript) through real import-controller
  7. saf hook timeout/close settle pending requests and diagnostics keep precise codes
- `node dist/pagekin-host.mjs --smoke`：`ok=true`，**63 checks**，通道 304（282 上游 + 22 host/test），bundle 元数据匹配。

### 2. 设备 `app\tools\saf-e2e.js` — **13 / 13 PASS**（`app\build-output\saf-e2e-results.json`、`saf-e2e.log`）
| # | 步骤 | 耗时 | 覆盖 |
| --- | --- | ---: | --- |
| 1 | `boot.saf_ready` | 1,026 ms | 冷启动 304 通道（282 上游 + 22 host）、`saf.enabled`、PagekinPlatform SAF 方法（pickFiles/pickDirectory/saveFile/writeTreeFile/createTreeDirectory/writeUriFile/getSafState）可用、无异常 |
| 2 | `fixtures.push_verify` | 224 ms | 推送中文名 `.txt/.md/.epub` 到 `/sdcard/Download` 并校验设备端 SHA |
| 3 | `dialog.select_knowledge_files.single` | 6,502 ms | 真实 React 调用链 → DocumentsUI 单选 知识资料-守塔人.txt → grant → `fs:grant-read-file` 字节一致 |
| 4 | `dialog.select_knowledge_files.multi` | 18,242 ms | DocumentsUI 长按多选 资料甲-人物.txt + 资料乙-地理.md → 1 次选择 2 个 grant（同一 saf-inbox 会话）→ 各自内容一致 |
| 5 | `dialog.select_folder.real_saf_project` | 3,000 ms | `dialog:select-folder(project-create)` → 目录树选「下载」→ `{grantId, displayName}` → `project:create + project:open` 成功 |
| 6 | `dialog.select_novel_files.single_txt` | 4,882 ms | 拆书样本-雪夜.txt → `import-controller` 返回 `success + inspection`（2 章：雪夜/归人） |
| 7 | `dialog.select_novel_files.multi_txt_epub` | 13,571 ms | 参考小说-铜镜.epub + 拆书样本-雪夜.txt → 二进制 EPUB 暂存可读 + 共 3 章（铜镜/雪夜/归人） |
| 8 | `dialog.cancel_timeout_recover` | 5,454 ms | 返回键取消返回 null、宿主不挂起；`host:saf-probe timeoutMs=2500` → `SAF_BRIDGE_TIMEOUT`、迟到响应丢弃、pending 归零、后续通道正常 |
| 9 | `dialog.select_export_directory.real_saf` | 2,702 ms | `dialog:select-export-directory` → 目录树选「下载」→ `{grantId, displayName}`，诊断记 export-directory grant + persisted |
| 10 | `fs.grant_write_mirror_download` | 610 ms | `fs:grant-write-file`/`fs:grant-mkdir` 写回真实 `/sdcard/Download`：合并、分章嵌套、覆盖截断、越权 `../` 拒绝、未知 grant `EXTERNAL_FILE_GRANT_EXPIRED`、无效 treeUri 负向探测明确报错 |
| 11 | `save_file.defer_and_direct` | 12,371 ms | `saveFile(defer:true)` → CREATE_DOCUMENT 保存 saf-e2e-保存.txt → `writeUriFile` 写入→内容一致；`saveFile(content)` 直写 saf-e2e-直写.txt 一致 |
| 12 | `real_ui.knowledge_import` | 24,628 ms | 真实 React UI：reload 重连 → 继续写作（SAF 实测作品）→ 作品资料 → 知识库 → 导入创作资料 → DocumentsUI 选 知识资料-守塔人.txt → 「创作资料 1」+ 工作流「导入创作资料 已完成」，0 异常 / 0 console.error / 0 未知通道 |
| 13 | `logcat.health_diagnostics` | 514 ms | 无 FATAL EXCEPTION / hostBootFailed / uncaughtException / unhandledRejection / bridge:node-error |

- 最终 SAF 诊断（`saf-e2e-results.json`）：`saf.requests=18 / ok=16 / canceled=1 / errors=1 / timeouts=1 / lateResponses=1 / pending=0`；`safBridge.requests=1 / ok=1`；persisted URI 列表含单选/多选文件与两个目录树；`grants` 含 `project-folder` + `export-directory`（均指向「下载」镜像目录 `files/saf-trees/690fe14c8e/下载`）。`lastError` 为故意用无效 `treeUri` 做的负向探测留下的 `writeTreeFile` 报错，非真实流程失败。
- 截图：`app\build-output\saf-e2e-documentsui.png`（DocumentsUI 选择现场）、`app\build-output\saf-e2e-knowledge-imported.png`（真实 UI 导入完成）。

### 3. 设备回归（全部 PASS）
| 套件 | 结果 |
| --- | --- |
| `upstream-e2e.js` | 12 / 12 |
| `host-e2e.js` | 16 / 16 |
| `project-e2e.js` | 16 / 16 |
| `generation-e2e.js` | 11 / 11 |
| `kb-e2e.js` | 10 / 10 |
| `platform-prod-e2e.js` | 11 / 11 |

## 五、产物与复现
- 代码：`app\android\app\src\main\java\com\pagekin\shutong\PagekinPlatformPlugin.java`、`app\www\bridge-shim.js`、`app\www\nodejs\index.js`、`host\entry\src\host-runtime.ts`、`host\entry\src\host-main.ts`、`host\entry\src\types.ts`、`host\entry\test\09-saf-bridge.test.mjs`、`host\entry\test\05-blocked-startup.test.mjs`、`host\entry\test\04/06/07/08-*.test.mjs`（通道数断言同步）、`app\tools\saf-e2e.js`。
- 制作 `app\tools\saf-e2e.js` 时的修复摘要（7/13 → 13/13）：暂存文件字节不一致（`pickFiles` 流式复制/文件名清洗/会话目录）；`writeUriFile` 内容写入改用流式 sourcePath 复制；`fs:grant-write-file` 写回镜像与 `writeTreeFile` 接线；`dialog:select-novel-files` 返回契约（`success + inspection`）与上游 `import-controller` 对齐；多选 EPUB+TXT 暂存二进制保真；取消/超时迟到响应清理。
- 复现：`node app\tools\saf-e2e.js`（MEmu `-s 127.0.0.1:21503`）；`node host\entry\dist\pagekin-host.mjs --smoke`；`node --test host\entry\test\*.test.mjs`。

## 六、遗留与风险（含 P4-11 审计提示）
- **安全待修（P4-11 T4 / M-03），已核对代码属实**：`PagekinPlatformPlugin.java:3127-3132` 的 `writeUriFile`/`writeTreeFile` 对 `sourcePath` 直接 `new File(sourcePath)` + `FileInputStream`，**没有 canonicalPath 根白名单**（任意 app 可读文件都能经 WebView JS 写到用户选定的 URI）；`saf-inbox`/`saf-trees` 暂存目录不清理、`safSaves` 诊断未消费。需在安全修复批次补根白名单（如仅允许 `files/saf-inbox`、`files/saf-trees`、`cache`）与清理策略。
- 头像全流程（`character-avatar:choose/commit/read-batch/remove`）已注册但未做真实 UI 端到端（选图/压缩/落库/批量显示）。
- 导出真实 UI 全流程（`ExportDialog` → `dialog:select-export-directory` → `fs:grant-write-file` 多章文件）未作为真实 UI 路径演练；仅通道级 e2e（第 9/10 步）覆盖；真实 UI 路径验证的是知识库导入。
- 真实项目归档导出/恢复（`project:archive-*`）、WebDAV 云备份（`cloud-backup:*`）、桌面更新（`update:*`）仍未注册（待下一步接线）。
- `dialog:select-legacy-project` 等其它 dialog 通道未逐一走真实 UI。
- DocumentsUI 自动化依赖 MEmu Android 9 的 `com.android.documentsui`；真机（Android 15）DocumentsUI 布局/包名不同，未复测。
- 单次只允许一个 SAF 交互请求；并发触发两个选择器时后者会等待/被拒（上游交互本身为模态，风险低）。
- 真机 Keystore/Node 24.5 下 SAF 未测（V2238A 当时锁屏失联）；Android 15 scoped storage 下的 tree 写回逻辑待真机复验。
