# P2-14 模型 API Key 静态加密 + 模型端点 HTTPS/私网策略 + A-01 版本门宿主注入 记录

> 日期：2026-12-18 · 范围：`安卓移植\host\entry`（只读上游 `src`/`electron` 未改；未改 `app\android`；未跑 Gradle / cap sync / 模拟器 / 真机 / 联网）
> 对应：P4-11 T4 M-06 / M-05、P4-14 SYS-03、D3-4l A-01 宿主缺口

## 0. 结论

- **M-06 已落地**：`models.json` 中非空 `apiKey` 落盘统一为 `enc:v1:` + Base64（内部为与 WebDAV 凭据同源的 `pkks1:` AES-256-GCM 密文，Android 真机走 Keystore 缓存主密钥）；上游所有经由 `config-utils` 的读写透明加解密，`llm:list-models` / 连接测试 / 模型发现 / 生成拿到的仍是明文 key。旧明文 `models.json` 启动时惰性迁移；密文篡改/主密钥不匹配 fail-soft（`apiKey` 置空 + 诊断，不崩不泄密文）；Keystore 不可用时 `llm:save-model` 返回 `KEYSTORE_UNAVAILABLE`，不回退明文落盘。
- **M-05 / SYS-03 已落地**：宿主启动时包装 `globalThis.fetch`，`https:` 一律放行，`http:` 仅放行回环 / 私网 / `.local`（含局域网 Ollama `http://192.168.x.x:11434`），公网明文拒绝并返回 `MODEL_ENDPOINT_INSECURE`；`llm:test-connection` / `llm:discover-models` 通道层同步预检并返回明确错误码；runtime 关闭时还原 `fetch`。
- **A-01 已落地**：`startup:get-state` 在 ready 状态下按只读探测注入 `versionGate`（`project.db` `user_version > 13` 或 `project.json` `schemaVersion/storageVersion > 1`，按 `recent-projects.json` 顺序取「上次作品」名，缺省回退扫描 `projectsDir`）；正常数据不附加、不改任何文件、损坏数据容错。
- **验证**：`node --test test/` **90 / 90 pass**（原 83 + 新增 `12-p2-14.test.mjs` 7 条）；`--smoke` **ok / 73 checks / 328 通道（305 upstream + 23 test）**；bundle 3,563,601 B，SHA-256 `e3c071c6…b20e`，已部署到 `app\www\nodejs\pagekin-host.mjs` 且 SHA 一致。
- **遗留**：真机/设备 e2e 未跑（本轮无模拟器/真机）；`app\android` 的 `network_security_config.xml` 未改（见 §6，模型请求走 libnode，不受 WebView/Java NSC 约束，宿主策略已按 SYS-03 放行私网明文）；新错误码 `MODEL_ENDPOINT_INSECURE` / `KEYSTORE_UNAVAILABLE` 未登记进上游 i18n 错误目录（见 §6）。

---

## 1. 改动文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `host\entry\src\model-credential-crypto.ts` | 新增 | `enc:v1:` 加密/解密、数组级读写变换、Keystore 不可用错误码、诊断事件（`encrypted` / `migrated` / `legacy_deferred` / `decrypt_failed` / `write_blocked`），全部不含 key/密文日志 |
| `host\entry\src\adapters\config-utils-adapter.ts` | 新增 | 重定向上游 `electron/utils/config-utils` 的适配层：仅 `models.json` 走加解密（读解密 + 写加密），其它 JSON 文件原样委托上游；导出 `modelsFileHasLegacyPlaintext` 供启动迁移判断 |
| `host\entry\src\model-endpoint-policy.ts` | 新增 | 纯函数 `evaluateModelEndpoint` / `isAllowedModelEndpoint` / `isLocalOrPrivateModelHost`；`installModelEndpointFetchPolicy` 包装/还原 `globalThis.fetch`；错误码 `MODEL_ENDPOINT_INSECURE` / `MODEL_ENDPOINT_INVALID` |
| `host\entry\src\startup-version-gate.ts` | 新增 | `inspectProjectVersion` / `detectStartupVersionGate`（只读探测 manifest + SQLite `user_version`，支持 header 兜底） |
| `host\entry\src\host-runtime.ts` | 修改 | 配置模型凭据加解密与诊断；启动时惰性迁移旧明文；安装/还原 fetch 策略；`invokeChannel` 增加 `llm:save-model` Keystore 预检、`llm:test-connection`/`llm:discover-models`/`llm:discover-local-context-window` 端点预检、`startup:get-state` ready 注入 `versionGate`；`getDiagnostics()` 增加 `modelCredentials`；`close()` 还原策略并清空密钥引用 |
| `host\entry\src\types.ts` | 修改 | `HostDiagnostics.modelCredentials` 诊断字段 |
| `host\entry\src\host-main.ts` | 修改 | 导出新策略/版本门/凭据辅助函数；smoke 新增加密落盘、解密返回、公网明文拒绝、正常启动无版本门断言 |
| `host\entry\scripts\build.mjs` | 修改 | esbuild 插件把上游 `electron` 内对 `./config-utils` / `../utils/config-utils` 的导入解析到 `src/adapters/config-utils-adapter.ts`；`build-meta` 记录 `alias.configUtilsAdapter` |
| `host\entry\test\12-p2-14.test.mjs` | 新增 | 7 条 P2-14 单测（详见 §5） |
| `host\entry\test\04-bundle-artifact.test.mjs` | 修改 | 断言随实际更新：`createRequire("better-sqlite3")` 9 → 10（`startup-version-gate.ts` 只读探测）；`inputCount` 336 → 340（+4 host entry 模块，upstream electron/ 仍 194）；新增 `configUtilsAdapter` alias 断言 |
| `host\entry\artifacts\*` | 更新 | `smoke-report-p2-14.json`（73 checks）、`smoke-stderr-p2-14.txt`、`test-run-p2-14.txt`、`build-meta.json`、`build-log.txt`、`scan-report.txt`、`deploy-app.json` |
| `app\www\nodejs\*`（经 `scripts/deploy-app.mjs`） | 更新 | 9 个文件：`pagekin-host.mjs`（新 SHA）、`pagekin-archive.mjs`、`pagekin-webdav.mjs`（内容未变，SHA 同 dist）、`index.js`、`package.json`、`node_modules/better-sqlite3/*` |

未修改：上游 `Pagekin\src\*`、`Pagekin\electron\*`、`app\android\*`、其它 host 子包核心（`host/archive`、`host/webdav`、`host/knowledge`、`host/sqlite`、`host/electron-shim` 仅只读参考）。

---

## 2. API Key 静态加密（M-06）

### 2.1 落盘格式

```json
{ "apiKey": "enc:v1:<base64( pkks1: || 12B 随机 IV || 16B GCM Tag || AES-256-GCM 密文 )>" }
```

- 仅加密 `apiKey` 字段；`id/name/provider/protocol/modelName/baseUrl/...` 保持原样（`models.json` 仍是数组 JSON，`global-data-migration.validate()` 的 `apiKey: string` 校验天然通过）。
- 底层密文直接复用 `HostKeystoreHooks.encrypt()`（`src/keystore.ts`：`pkks1:` 前缀 + AES-256-GCM；Android 入口以 Keystore 主密钥构造 `createAesGcmKeystore`，本地测试/smoke 显式 `PAGEKIN_ALLOW_TEST_KEYSTORE=1` 或 `allowTestKeystore:true` 时用确定性测试 keystore）。与 `cloud-backup-credentials.json` 同一机制。
- 每次加密随机 IV；空字符串 / `undefined` 不加密、不改变；已是 `enc:v1:` 的值写入时不再二次加密（供迁移保留已有密文）。
- 诊断中只记录模型 `id` + 错误码，不记录明文 key、密文或 Base64。

### 2.2 读写与迁移策略

| 场景 | 行为 |
|---|---|
| 上游读 `models.json`（`llm-controller` 的 `llm:list-models`/`save-model`/`delete-model`/`getModelConfig`，`kb-controller` 的 embedding/rerank 模型，`usage-stats` 抽样等） | 经 `config-utils-adapter` 读取后逐条解密 `enc:v1:`，上游收到明文数组；`llm:list-models` 仍返回明文供 UI 编辑，连接测试/发现/生成请求带原明文 key |
| 旧明文 `models.json` | 读取原样返回（兼容）；启动完成全局数据就绪后 `migrateLegacyModelsCredentials()` 检测到明文 key 且有 Keystore → 调 adapter 写回，全部转为 `enc:v1:`（已是密文的条目保持原样，不重复解密/重写）；诊断 `modelCredentials.migrated=true` |
| 上游写 `models.json`（`llm:save-model`、`llm:delete-model`、学习窗口更新等） | adapter 将所有非空明文 `apiKey` 加密后再交上游 `writeJsonFile` 原子写（临时文件 + fsync + rename） |
| 密文被篡改 / Base64 非法 / 主密钥不匹配（解密抛错） | fail-soft：该模型读取结果 `apiKey: ''`（绝不把 `enc:v1:` 密文当明文 key 用），不崩溃；`hostErrors` 追加 `{where:'models.credentials.decrypt', message:'<modelId>: MODEL_CREDENTIAL_DECRYPT_FAILED'}`，`modelCredentials.decryptFailures++`；其它有效模型正常解密；读操作不重写文件，密文保留 |
| Keystore 不可用（P2-12 T1 fail-closed，`PAGEKIN_ALLOW_TEST_KEYSTORE` 未开/`allowTestKeystore:false`） | ① `llm:save-model` 带非空 `apiKey`：`invokeChannel` 预检直接返回 `{success:false, failure:{code:'KEYSTORE_UNAVAILABLE'}}`，上游不执行、磁盘不写；② 写适配层同样兜底抛 `KEYSTORE_UNAVAILABLE`（任何路径都不写明文）；③ 旧明文 `models.json` 启动时保持原样不重写（不删除用户 key），记录 `hostErrors` `models.credentials.migrate` + `modelCredentials.legacyPlaintextKeys`；读取仍兼容明文；④ 无 key 的本地模型（`apiKey: ''`）在文件内无其它明文 key 时可正常保存 |
| 迁移写入异常 | fail-soft 记 `hostErrors` `models.credentials.migrate`，不阻断启动 |

### 2.3 诊断字段（`host:diagnostics` → `modelCredentials`）

`{ keystoreAvailable, encryptedKeys, legacyPlaintextKeys, migrated, decryptFailures, writeBlocked, lastError }`（`lastError` 仅为错误码，不含密钥/密文）。

---

## 3. 模型端点 HTTPS / 私网策略（M-05 / SYS-03）

### 3.1 策略表（`evaluateModelEndpoint` / `isAllowedModelEndpoint`）

| 端点 | 结果 | 说明 |
|---|---|---|
| `https://...`（任意公网/私网/回环） | ✅ 允许 | 始终允许 |
| `http://127.0.0.1:11434`、`http://127.0.0.0/8` 任意地址 | ✅ 允许 | 回环（含 `http://2130706433/`、`0x7f000001` 等 WHATWG URL 归一化写法） |
| `http://localhost:8080`、`http://app.localhost` | ✅ 允许 | `localhost` / `*.localhost` |
| `http://192.168.1.50:11434` | ✅ 允许 | 192.168.0.0/16（局域网 Ollama） |
| `http://10.0.0.5` | ✅ 允许 | 10.0.0.0/8 |
| `http://172.16.3.2` ~ `172.31.x.x` | ✅ 允许 | 172.16.0.0/12（`172.15/172.32` 拒绝） |
| `http://169.254.x.x` | ✅ 允许 | 169.254.0.0/16 link-local |
| `http://printer.local` | ✅ 允许 | mDNS `*.local` |
| `http://[::1]`、`[fc00::/7]`、`[fe80::/10]`、`[::ffff:192.168.x.x]` | ✅ 允许 | IPv6 回环/ULA/link-local 与 IPv4-mapped 私网 |
| `http://example.com/v1`、`http://8.8.8.8`、`http://172.32.0.1`、`http://[2001:4860:4860::8888]`、`http://0.0.0.0`、`http://localhost.evil.com`、`http://127.0.0.1.evil.com` 等 | ❌ 拒绝 | 错误码 `MODEL_ENDPOINT_INSECURE` |
| 非法 URL / 空串 | ❌ 拒绝 | `MODEL_ENDPOINT_INVALID`（通道预检不拦截，交上游原有 `MODEL_ENDPOINT_INVALID` 映射） |
| 非 `http(s)` scheme | 不拦截 | 由上游/fetch 处理 |

### 3.2 执行层

1. **宿主启动时安装全局传输策略**：`installModelEndpointFetchPolicy()` 包装 `globalThis.fetch`（`modelFetch`、embedding、rerank、模型发现、生成等所有上游 LLM 出站最终都走它）；命中公网 `http:` 时在发起网络前返回 rejected Promise（`error.code = 'MODEL_ENDPOINT_INSECURE'`），`https:` / 回环 / 私网 / `.local` 原样透传。`runtime.close()` 还原原 `fetch`。
2. **通道层明确错误码**（避免上游 `handle()` 把未知码重写成 `IPC_HANDLER_FAILED`）：
   - `llm:test-connection`：公网 `http:` → `{success:false, failure:{code:'MODEL_ENDPOINT_INSECURE'}}`，不发请求；
   - `llm:discover-models`：公网 `http:` → `{success:false, reason:'network', failure:{code:'MODEL_ENDPOINT_INSECURE'}}`，不发请求；
   - `llm:discover-local-context-window`：不拦截（上游本身 catch 返回 `null`），fetch 层仍会阻止网络请求。
3. **不影响其它网络**：更新/WebDAV/官方页面等 `https:` 原样通过；本地 `127.0.0.1` mock（LLM/WebDAV 测试、更新 mock feed）放行；debug 与 release 运行时走同一套宿主策略（不依赖 Android NSC / `usesCleartextTraffic`）。
4. **未改 `app\android` 的 NSC**：模型请求由 libnode 的 `fetch` 发出，不受 WebView/Java `network_security_config` 约束；宿主策略已放行私网/回环/`.local` 明文并拒绝公网明文。`network_security_config.xml` 若还要为其它 Java/WebView 流量放行私网，需主 Agent 在 Android 源码侧处理（本轮按限制未改）。

---

## 4. A-01 版本门宿主注入

- 上游契约：`src\shared\startup-contract.ts` `StartupVersionGate { projectName?: string }`、`StartupState.versionGate?`；`RendererStartup.tsx` 仅在 `state.state === 'ready'` 时读取 `state.versionGate` 并显示移动版本门面板。
- 注入点：`host-runtime.ts` `invokeChannel()` 在调用上游 `startup:get-state` 之后，仅当返回 `state === 'ready'` 且检测到更高版本数据时附加 `versionGate: { projectName }`；blocked / pending 不附加；正常数据不附加（字段不出现）。
- 只读判定依据（上游无全局/项目顶层版本号字段，采用现有持久化格式）：
  1. **最近作品优先**：读取 `recent-projects.json`（`recent-projects[0]` 即启动页「上次作品」；按数组顺序逐个检查，命中第一个返回其 `name`，缺失用目录名）：
     - `.ai-novel/project.json`：`schemaVersion` 或 `storageVersion` 为有限数字且 `> 1`（`SUPPORTED_PROJECT_MANIFEST_SCHEMA_VERSION = 1`）→ `project_manifest_newer`；
     - `.ai-novel/project.db`：只读打开（`better-sqlite3` `{readonly:true, fileMustExist:true}`）读 `PRAGMA user_version`，若 `> CURRENT_DESKTOP_SCHEMA_VERSION (13)` → `project_db_newer`；只读打开失败时回退读取 SQLite 文件头偏移 60..63 的大端 uint32（并校验 `SQLite format 3\0` 魔数）；打不开/非 SQLite 文件忽略。
  2. **projectsDir 兜底**：最近列表无命中时扫描 `<dataDir>/projects` 直接子目录（最多 200 个，需存在 `.ai-novel/`），命中返回目录名。
  3. **容错**：`project.json` 非法 JSON、`project.db` 非 SQLite、`recent-projects.json` 损坏、路径缺失、权限错误全部吞掉按「非版本门」处理，`startup:get-state` 仍 ready 不崩溃。
  4. **不丢数据**：仅 `existsSync/lstatSync/readFileSync` 与只读 SQLite 查询，不写任何项目/全局文件；单测断言探测前后 `project.db`、`project.json`、`recent-projects.json` 字节完全一致且 `project:recent-list` 正常返回。
  5. **未用作判定**：`config.json` 无上游定义的 schema 版本字段；全局迁移 receipt/journal 版本不匹配（`GLOBAL_RECEIPT_INVALID` 等）已被上游全局迁移阻断为 `blocked`（非 `ready` 版本门），故不重复处理。

---

## 5. 测试与构建

### 5.1 新增单测 `host\entry\test\12-p2-14.test.mjs`（7 条）

1. `M-05/SYS-03 policy`：允许/拒绝端点全表（回环、localhost、192.168/10/172.16/`.local`/::1/fc00/fe80/169.254/IPv4-mapped/https）与公网 `http:` 全部 `MODEL_ENDPOINT_INSECURE`、非法 URL `MODEL_ENDPOINT_INVALID`。
2. `M-06` 保存/重启回环：`llm:save-model` 后 `models.json` 无 `sk-` 明文、`apiKey` 为 `enc:v1:` 且 Base64 解码后以 `pkks1:` 开头；`llm:list-models` 返回原明文；`llm:test-connection` 命中本地 mock 且 `Authorization: Bearer <原 key>`；diagnostics 不含明文；重启新 runtime 后 `list-models` / 连接测试仍返回原 key 且可用、`hostErrors=[]`。
3. `M-06` 旧明文迁移：写入明文 `models.json` → 启动后磁盘无明文、`enc:v1:` 落盘、`list-models` 返回原 key、`modelCredentials.migrated=true`。
4. `M-06` 篡改/错主密钥 fail-soft：翻转密文/截短/乱码 → `list-models` 正常返回、有效模型照常解密、被篡改项 `apiKey:''`、不返回密文、`decryptFailures >= 3` 且有 `models.credentials.decrypt` 诊断；换随机 32B Keystore → 全部 `apiKey:''`、文件字节未被改写、不崩；换回测试 Keystore 后有效密文仍可解。
5. `M-06/T1` Keystore 不可用：`allowTestKeystore:false` 启动（旧明文文件不被改写、仅记录诊断）；旧明文仍可读；`llm:save-model` 新增/更新带 key 模型均返回 `{success:false, failure:{code:'KEYSTORE_UNAVAILABLE'}}`，`models.json` 字节与之前完全一致且不含新 key。
6. `M-05/SYS-03` fetch 包装与通道级拒绝：运行中 `globalThis.fetch` 被替换，`fetch('http://example.com/v1/models')` / `fetch(http://8.8.8.8/...)` 以 `error.code=MODEL_ENDPOINT_INSECURE` 拒绝；`http://127.0.0.1` mock 正常 200 且可被 `llm:test-connection` 使用；`llm:test-connection`/`llm:discover-models` 对 `http://example.com/v1` 返回 `MODEL_ENDPOINT_INSECURE` 且 mock 请求数 0；`close()` 后 `globalThis.fetch` 恢复原函数。
7. `A-01` 版本门：正常启动无 `versionGate`；正常项目不误伤；`project.db` `user_version=99` → `versionGate:{projectName:'正常作品'}` 且 DB/manifest/recent 字节未变、`project:recent-list` 正常；恢复 13 → 无 gate；`project.json` `schemaVersion=2`（及 `storageVersion=2`）→ `versionGate:{projectName:'未来之书'}` 且 manifest 未改；损坏 manifest + 非 SQLite DB、损坏 `recent-projects.json` → 仍 ready 无 gate；空 recent 时 `projectsDir` 发现更高版本项目并注入；纯函数 `detectStartupVersionGate` 容错。

### 5.2 全量测试（`host/entry`）

- 命令：`node --test test/`
- 结果：**tests 90 / pass 90 / fail 0 / skipped 0**（原 83 + 新增 7），日志：`host\entry\artifacts\test-run-p2-14.txt`。
- 既有测试回归：`07`（模型配置 + generation 全流程）、`08`（KB embedding/rerank 模型 key）、`10`（T1 Keystore fail-closed / WebDAV）、`11`（P2-13）全部通过；`04` 断言按实际更新（见 §1）。

### 5.3 Smoke（`node dist/pagekin-host.mjs --smoke`）

- 结果：`ok: true`，**73 checks 全 true**（原 70 + 新增 3 条检查，另 `startup:get-state ready` 扩展断言 `versionGate === undefined`）；通道 **328 = 305 production/upstream + 23 host test** 不变；`shimWarnings: 0`；报告：`host\entry\artifacts\smoke-report-p2-14.json`（stderr 为既有取消流忽略日志 555 B）。
- 新增 smoke 检查：
  - `models.json apiKey encrypted at rest (enc:v1:)`
  - `llm:list-models returns decrypted apiKey`
  - `model endpoint policy rejects public http`（`failure.code === MODEL_ENDPOINT_INSECURE`）
- 既有 `llm:save-model` → `list-models` → `test-connection` → `discover-models` → generation 全流程继续通过。

### 5.4 类型检查与 bundle 扫描

- `tsc --noEmit -p tsconfig.json`：仅剩 2 条既有上游错误（`electron/controllers/model-provider-resource-controller.ts(14,25)`、`official-homepage-controller.ts(13,25)`，与基线 `artifacts/typecheck.txt` 一致），新增/修改文件无类型错误。
- `node scripts/scan-bundle.mjs`：`noStaticElectronImport/noStaticBetterSqlite3Import/betterSqlite3ResolvesToShim/electronResolvesToShim` 全 true；`createRequire("better-sqlite3")=10`（已记录于 `artifacts/scan-report.txt`）。

### 5.5 Bundle 与部署

| 项 | 值 |
|---|---|
| `host\entry\dist\pagekin-host.mjs` | **3,563,601 B**（原 3,536,210 B，+27,391 B） |
| SHA-256 | **`e3c071c6f19326f96a19021d40c407340e5eee8974c80a4b6c4b697a1bd7b20e`** |
| 构建输入 | 340（upstream electron/=194，upstream src/=117，host entry=22）；esbuild 0.28.2 / node v26.13.0（目标 Node 22+ / Android 基线 Node 24.5） |
| 部署目标 | `app\www\nodejs\pagekin-host.mjs`：3,563,601 B，SHA-256 与 dist **完全一致**（`e3c071c6…b20e`） |
| deploy 其它改动 | `app\www\nodejs\pagekin-archive.mjs` `0658b669…b02f`（未变）、`pagekin-webdav.mjs` `856fcf90…4639`（未变）、`index.js` `80785029…a7d6`（未改内容）、`package.json` `a166ef57…a448`、`node_modules/better-sqlite3/{package.json,index.cjs,core.cjs,index.mjs}`；元数据 `host\entry\artifacts\deploy-app.json`。未运行 Gradle / `cap sync` / `deploy-upstream-www.mjs`。 |

---

## 6. 遗留与注意点

1. **真机/设备 e2e 未跑**：本轮未使用模拟器/真机/adb，未构建 APK；以下需主 Agent 在下一版 APK 验证：真机 Keystore 主密钥下 `models.json` 落盘 `enc:v1:` 且无明文、重启后 `llm:list-models`/连接局域网 Ollama（`http://192.168.x.x:11434`）成功、`http://` 公网模型被拒、高版本作品启动出现版本门面板且数据不变、无 Keystore 时保存带 key 模型失败且无明文落盘。
2. **SYS-03 的 Android NSC**：`app\android` 的 `network_security_config.xml` 未改（本轮禁改 Android 源码）。模型出站由 libnode `fetch` 发出，不受 NSC 约束，宿主层已按 SYS-03 放行回环/私网/`.local` 明文、拒绝公网明文且 debug/release 一致；若 WebView/Java 侧还有其它明文私网流量需要放行，需 Android 源码侧另行调整。
3. **i18n 错误码**：`MODEL_ENDPOINT_INSECURE`、`KEYSTORE_UNAVAILABLE` 是宿主新增码，未登记进上游 `src/i18n/app-errors.ts`（`src/` 禁改）。宿主 `ipc:result` 原样返回这些码；渲染端 `wireFailure`/`receivedIpcResult` 遇到未登记码可能弱化为 `IPC_HANDLER_FAILED` 展示（不影响拒绝/失败行为本身）。后续上游如补登记可显示精确文案。
4. **旧明文 + 无 Keystore**：无法加密也不删除用户 key——文件保持原明文不动并记录 `models.credentials.migrate` 诊断；一旦 Keystore 可用，下次启动自动迁移为密文。带 key 的保存从预检层直接 `KEYSTORE_UNAVAILABLE`。
5. **全局迁移冲突比较**：上游 `global-data-migration.ts` 在新旧两份 `models.json` 同时存在时按原始 `apiKey` 字符串比较凭据差异；若一份明文一份密文且同模型 id，可能判为 `GLOBAL_MODEL_CREDENTIALS_DIFFER`（首启迁移场景下两边均为旧明文，不受影响；已加密后的规范文件有 receipt 不再走该分支）。
6. **无密钥模型与删除**：Keystore 不可用且 `models.json` 中仍存在旧明文 key 时，`llm:delete-model` 重写文件会被适配层以 `KEYSTORE_UNAVAILABLE` 拒绝（上游映射为 `IPC_HANDLER_FAILED`），属 fail-closed 预期；Keystore 正常时无影响。
7. **版本门判定范围**：基于「最近作品列表 + projectsDir 兜底」探测；未在最近列表且不在 `dataDir/projects` 下的高版本项目（例如仅存在于已授权 SAF 树、从未在本设备打开过）不会触发启动门，等用户选择该作品时由上游 `project:open` 返回 `NEWER_SCHEMA_READ_ONLY` 拒绝（现有行为）。
8. **宿主 `fetch` 包装**：`globalThis.fetch` 在 runtime 活跃期间生效、`close()` 还原；非 `http(s)` scheme 不拦截；更新/WebDAV 等在测试中回归通过。若未来上游引入 `node:http` 直连模型请求需另行纳入同一策略。
