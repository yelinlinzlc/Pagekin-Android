# 书童 Pagekin 安卓发布检查清单（P4-7；P4-12 更新；P4-13 发布准备脚本/合规文档部署）

> 适用范围：GitHub Releases 直装（`github` 渠道）与 Google Play（`play` 渠道）。
> 配套脚本：`安卓移植/ci/prepare-release.mjs`（P4-13 新增：版本号 + 合规文档准备）、`安卓移植/ci/android-build.mjs`、`workflows/android-ci.yml`（已安装到 `.github/workflows/android-ci.yml`）、`release-notes.mjs`、`安卓移植/app/tools/deploy-upstream-www.mjs`（P4-13 改造：保留并自动部署合规文档）；发布文档：`安卓移植/release-docs/`。
> 依据：`03_安卓全量移植主计划.md` §11、`05_安卓技术适配设计.md` §10–§12、`验收/P1-7_更新机制_记录.md`、`P1-9_发布构建与包体优化_记录.md`、`P4-7_CI与发布流水线_记录.md`、`P4-11_发布安全与合规审计_记录.md`、`P4-12_发布收尾_记录.md`、`P4-13_发布准备脚本_记录.md`。

---

## 1. 版本号与 tag 规则

| 项 | 规则 | 示例 |
| --- | --- | --- |
| `versionName` | `<上游版本>-android.<构建号>`，构建号单调递增 | `1.5.6-android.1` |
| `versionCode` | `上游主*1_000_000 + 上游次*10_000 + 上游修订*100 + 构建号`，必须严格递增（Android 安装升级与 Play 都要求） | `1.5.6-android.1` → `1*1_000_000 + 5*10_000 + 6*100 + 1 = 1_050_601` |
| Git tag | `v<versionName>`（`release` workflow 强校验 `tag == v<versionName>`） | `v1.5.6-android.1` |
| 应用内更新比较 | 更新器只比较 tag/version 的数字部分（忽略 `-android.N` 后缀），因此**前三位上游版本或构建号增长都必须保证 `versionCode` 递增** | `1.5.7` > `1.5.6-android.12` |
| 当前状态 | `安卓移植/app/android/app/build.gradle` `defaultConfig` 仍为占位 `versionName "1.0"` / `versionCode 1`（约第 93–94 行；P4-13 未改，由脚本运行时改）。**首次发版前必须更新并提交**，否则：① `release` workflow 显式拒绝占位版本；② `android-build.mjs` 将 `version.isPlaceholder=true`、`publishable=false` 并隔离产物。 | — |

- **首次发版建议值（推荐，延续上表规则并对应上游 `package.json` 版本 `1.5.6`）**：`versionName "1.5.6-android.1"`、`versionCode 1050601`、tag `v1.5.6-android.1`。
  - 若产品决定用简化首版 `1.0.0` / `10000`（tag `v1.0.0`），需同步把上表两行公式改为简化方案（并保证后续每次发布 `versionCode` 严格递增）；**不得**沿用占位 `1.0` / `1`。
  - 要改的位置：`安卓移植/app/android/app/build.gradle` 的 `defaultConfig { versionCode 1; versionName "1.0" }`（仅此一处，Gradle 与脚本均从此读取）。改完用 `node 安卓移植/ci/android-build.mjs --release --dry-run` 确认 `version.isPlaceholder=false`。
- **P4-13 用脚本更新（推荐，勿手改漏项）**：

  ```bash
  # 1) 先看 diff（只打印，不写文件）：build.gradle 第 93/94 行旧→新 + 将复制的合规文档
  node 安卓移植/ci/prepare-release.mjs --dry-run --version 1.5.6-android.1 --code 1050601
  # 2) 确认后写入：精确替换 versionName/versionCode，并复制 release-docs 合规文档到 app/www（及存在时的 assets/public）
  node 安卓移植/ci/prepare-release.mjs --version 1.5.6-android.1 --code 1050601
  # 3) 确认 build.gradle 非占位后再构建（见 §6 完整流程）
  node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset --sign
  ```

  - 校验规则：`--version` 必须为 `X.Y.Z[-suffix]`（semver-ish，如 `1.5.6-android.1`），**拒绝占位 `1.0` / `1`**；`--code` 必须为正整数且（除幂等重跑外）**严格大于当前值**，否则 exit 2 并打印明确报错、不写文件；缺任一参数 exit 2。
  - 脚本只替换 `versionCode N` / `versionName "..."` 两行（保留其余格式），幂等（已一致时提示无变化、不重写文件）；不运行 Gradle / `cap sync` / deploy。`versionCode` 与清单公式不一致时打印非致命 `WARN`（如 `1.5.6-android.1` 应配 `1050601`）。
- **发布前检查** `applicationId` 为 `com.pagekin.shutong`，`minSdk 26` / `targetSdk 37` / `compileSdk 37`（`安卓移植/app/android/variables.gradle`）。
- **`versionCode` 单调校验（人工 + 证据）**：发布前把上一版 Release 的 `android-build-manifest.json`（或本清单归档的上一版 `version.versionCode`）与本版比较，必须严格大于；不得复用或覆盖已发布的 tag / Release 资产（`gh release create` 已禁止覆盖同名 Release）。上一版 manifest 建议随发布归档到仓库 `安卓移植/releases/<tag>/`（或 Release 说明附件）供下次核对。
- `versionName` 仅允许 `[0-9A-Za-z._+-]` 且不含 `..`（脚本校验失败 exit 2，避免路径/资产名注入）。

## 2. 签名与 GitHub Secrets

| Secret | 对应环境变量 | 说明 |
| --- | --- | --- |
| `PAGEKIN_KEYSTORE_BASE64` | （workflow 解码为 `$RUNNER_TEMP/pagekin-release.jks` → `PAGEKIN_KEYSTORE_FILE`） | release keystore 二进制 base64 |
| `PAGEKIN_KEYSTORE_PASSWORD` | `PAGEKIN_KEYSTORE_PASSWORD` | keystore 密码 |
| `PAGEKIN_KEY_ALIAS` | `PAGEKIN_KEY_ALIAS` | key 别名 |
| `PAGEKIN_KEY_PASSWORD` | `PAGEKIN_KEY_PASSWORD` | key 密码 |

- 生成 base64：Linux `base64 -w0 pagekin-release.jks`；Windows PowerShell `[Convert]::ToBase64String([IO.File]::ReadAllBytes("pagekin-release.jks"))`。
- **PKCS12 的 key 密码必须等于 store 密码**（keytool 固有限制）；需要不同密码请用 JKS（`keytool -genkeypair -storetype JKS ...`）。
- **四个变量/secret 必须同时提供**。提供任意部分 → `android-build.mjs` 与 Gradle 立即失败；四个全无 → release 回退 debug 签名（`signing.mode="debug-fallback"`、`publishable=false`，仅限本地/模拟器验证；`android-build.mjs` 会把产物隔离到 `ci/out/unpublished/<asset>.UNPUBLISHED.apk`；`release` job 会拒绝发布）。
- workflow：`Prepare release signing keystore (optional)` 解码到 `$RUNNER_TEMP`（`chmod 600`），通过 `GITHUB_ENV` 传给构建脚本，不打印、不入库、不上传 artifact；仅该步骤拿到 secrets env。
- 发布前人工核对：
  - `apksigner verify --verbose --print-certs <apk>`：`Verifies`、v2 `true`、证书 DN 为正式证书、SHA-256 指纹与 manifest 及上一版发布一致（同一签名密钥）。
  - **keystore 与密码离线备份 ≥2 份**（不同物理位置/加密介质）；丢失签名密钥将无法发布升级包 / 无法更新 Play 应用。
  - 本机/CI 日志、报告、Release 说明中不得出现密码或 keystore 内容；只允许出现证书 DN/指纹。
- **签名密钥泄露/丢失应急**：
  1. 发现泄露：立即吊销/删除 GitHub Secrets 中四项并停止 tag 发布；检查 Actions 日志/artifacts/Release 是否含密钥或原件；保留日志取证。
  2. Android 应用签名密钥不可直接更换：GitHub 直装渠道需发布安全公告，评估换包名/新密钥与新分发渠道（或按社区流程迁移）；Play 渠道若启用 Play App Signing，使用 Play Console「请求上传密钥重置」由 Google 轮换上传密钥，应用签名密钥由 Google 托管。
  3. 泄露的 keystore 不应再用于任何新版本；若仅丢失（未泄露）且存在离线备份，从备份恢复并核对证书 SHA-256 与历史发布一致。
  4. 事件记录到发布记录，并复查 CI 中 secrets 注入最小化（当前仅签名准备步骤持有 env）。

## 3. 构建矩阵与包体策略

| 构建 | 命令（脚本参数） | 约大小 | 用途 / 结论 |
| --- | --- | --- | --- |
| **x86_64 debug**（CI matrix `x86_64-debug-github`） | `--sync --debug --channel github --abi x86_64` | ~145 MB（138.3 MiB） | 仅 MEmu 模拟器（x86_64）自动化验证，**不得发布**；产物名含 `-debug`，`publishable=false`，不参与 release |
| GitHub arm64 release **legacy**（CI matrix `github-arm64-release-legacy`） | `--sync --release --channel github --abi arm64-v8a --legacy-packaging --release-asset [--sign]` | **~51.1 MB（48.78 MiB）** | **推荐默认发布资产**：≤120 MB 达标；`.so` deflate 压缩，`extractNativeLibs=true`，安装时解压约 124.5 MB 到应用 lib 目录（首次启动略增、安装占用增加；本机无 arm64 真机，安装耗时待真机确认） |
| GitHub arm64 release **modern**（CI matrix `github-arm64-release-modern`） | `--sync --release --channel github --abi arm64-v8a [--sign]` | ~134.5 MB（128.28 MiB） | **超 120 MB 预算**（`libnode.so` 未压缩 123.2 MB 占 91.6%），仅作对照/内部测试 artifact，**不得作为 Release 资产**；要达标需自编译精简 `libnode.so`（关/缩 ICU、隐藏导出符号）或改用 AAB/Play 分发 |
| Play arm64 release **legacy**（CI matrix `play-arm64-release-legacy`） | `--sync --release --channel play --abi arm64-v8a --legacy-packaging [--sign]` | ~51.1 MB（APK） | Play 渠道配置验证（`UPDATE_CHANNEL="play"`、无 `REQUEST_INSTALL_PACKAGES`）；正式上架需 AAB，见 §4.2 |
| 全 ABI | `--abi all` | — | 仅本地调试；不用于发布 |

- **为什么 legacy 是默认发布包**：现代打包仅 `libnode.so` 未压缩就 124.5 MB，即使字体子集化省 7.5 MB 仍 ≈121.1 MiB > 120 MB；legacy 把 native 库压缩到约 40.5 MB，整体 48.1 MiB。详见 `验收/P1-9_发布构建与包体优化_记录.md` §7。
- 16 KB 页设备要求：三个 native 库 ELF `PT_LOAD p_align=0x4000`；现代打包未压缩 `.so` 需 16 KB 对齐（`zipalign -c -P 16` 已由脚本强制）；legacy 的 `.so` deflate 后仍须 `zipalign -c -P 16` 通过。
- 构建前/后检查（`android-build.mjs` 自动执行，失败即非零退出）：APK 体积记录到 manifest；`aapt2 dump badging` 核对 `package/versionName/versionCode/native-code/permissions/debuggable`；`zipalign -c -P 16 -v 4`；`apksigner verify --print-certs`。
- **可发布判定（P4-12 收紧）**：仅当 `release` 且 `signing.mode="release-keystore"` 且 apksigner 校验通过且证书非 Android Debug 且 zipalign 通过 且 aapt2 badging 通过且非 debuggable 且版本号非占位 `1.0/1` 且无任何校验错误时，`manifest.signing.publishable=true`；否则 `manifest.signing.publishableReasons` 列出原因。
- **非 publishable 包隔离（H-04 / L-11）**：任何 `publishable=false` 的 **release** 构建产物自动改名并移动到 `ci/out/unpublished/<assetBase>.UNPUBLISHED.apk`（连同 `.UNPUBLISHED.apk.sha256`，manifest 记录 `artifact.isolated=true` / `originalFileName` / `isolationReason`）；`ci/out/` 根目录不再保留可被误传的 `pagekin-android-arm64-*.apk`。debug 构建（`...-debug.apk`）不移动但明确不可发布。CI `release` job 再次拒绝 `isolated`/`.UNPUBLISHED.apk`/`publishable!=true`。
- **旧 `ci/out` 原型包处理**：P4-7 本地验证遗留的 debug 签名/原型包已由 P4-12 原样移动到 `安卓移植/ci/out/unpublished/`（保留原文件名与 `.sha256`，未删除；详见 `ci/out/unpublished/README.md`），**禁止上传**；`ci/out/` 根目录现仅剩测试 summary 与日志。CI `android-build` job 在构建前执行 `rm -rf 安卓移植/ci/out`（仅临时 runner）避免历史产物混入 artifact。
- 体积预算门（发布前人工确认）：发布资产 ≤ 120 MB（当前 legacy ~51.1 MB 通过）；modern 仅记录不发布。

## 4. 渠道差异与 Play 注意事项

### 4.1 `github` 渠道（GitHub 直装 + 应用内更新 / 手动下载）

- Gradle：`-PpagekinChannel=github`（默认）→ `BuildConfig.UPDATE_CHANNEL="github"`；Manifest 声明 `REQUEST_INSTALL_PACKAGES`（共 7 项权限：INTERNET、FOREGROUND_SERVICE、FOREGROUND_SERVICE_DATA_SYNC、POST_NOTIFICATIONS、WAKE_LOCK、REQUEST_INSTALL_PACKAGES、`com.pagekin.shutong.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`）。
- 更新方式（M-12，P2-12/T2 并行接入）：上游关于页在 Android 上 `ipc.isElectron` 为真（`window.aiNovelAPI` 存在），已由 P2-12 新增 `安卓移植/host/entry/src/update-adapter.ts` 注册 6 个 `update:*` 通道，经 `bridge-shim.js` `host:update-request` 桥接到原生 `checkForUpdate` / `downloadAndInstallUpdate` / `installDownloadedUpdate`；`PagekinPlatformPlugin` 按 H-02 收紧（`BuildConfig.UPDATE_CHANNEL` 为唯一权威、忽略调用方 `channel` 参数、github 渠道强制 `sha256`/`sha256Url` fail-closed、伴生 `.sha256` 两遍扫描、安装前包名校验等——以 P2-12 验收记录为准）。Release 说明（`release-notes.mjs`，P2-12 更新）同时给出「设置 → 关于 → 检查更新」应用内流程与**手动下载流程**（从 Release 页面下载 `pagekin-android-arm64-<ver>.apk` 与 `.sha256` → `sha256sum -c` → 手动安装）。
- **发布前必须验证两条更新路径**：应用内：关于页检查更新 → 发现新版本 → 下载（进度）→ SHA-256 校验（缺失/错误 fail-closed）→ 调起系统安装器（首次允许「安装未知应用」）；手动：`sha256sum -c` 校验后安装。若某版本决定关闭应用内更新入口，必须同步修改 `release-notes.mjs` 文案为纯手动流程，并不得在 Release 说明中宣称已接入。
- Release 资产命名：**`pagekin-android-arm64-<ver>.apk`** + **`pagekin-android-arm64-<ver>.apk.sha256`**（`<ver>` = `versionName`，如 `1.5.6-android.1`；tag `v<ver>`）。`.sha256` 内容为标准 `sha256sum` 格式：`<64位hex>  <apk文件名>\n`。
- 不要把 modern / play / x86_64 / debug APK、`*.UNPUBLISHED.apk` 或 `ci/out/unpublished/` 下文件命名为该模式或上传到同一个 Release（更新器取第一个匹配 `*android*arm64*.apk` 的资产）。

### 4.2 `play` 渠道（Google Play）

- 必须使用 `-PpagekinChannel=play`（CI matrix `play-arm64-release-legacy`）：`BuildConfig.UPDATE_CHANNEL="play"`，`downloadAndInstallUpdate`/`installDownloadedUpdate` 直接返回 `{channel:"play", storeManaged:true}`（不下载、不落盘、不调安装器）。
- **必须去掉 `REQUEST_INSTALL_PACKAGES`**：`src/play/AndroidManifest.xml` overlay `tools:node="remove"` 在合并阶段移除；`android-build.mjs` 用 `aapt2 dump badging` 断言权限为 6 项（无 `REQUEST_INSTALL_PACKAGES`），若出现直接构建失败。上架前再人工执行一次 `aapt2 dump badging` 复核。
- 明文流量：release/main `network_security_config.xml` 全局 `cleartextTrafficPermitted=false`（仅 debug overlay 允许 `127.0.0.1/localhost/::1` 供本地 mock 测试，release 不含）；不要为测试放开正式包明文。
- `allowBackup=false`、`usesCleartextTraffic=false`、无多余敏感权限（无存储/位置/通讯录/相机）；Play 版保留 FileProvider 但不会调用安装流程（注：FileProvider paths 最小化 M-01 仍待改，仅保留 `updates/`）。

**Play 上架 SOP（M-09，当前未完成，发布 Play 前逐项补齐）**：

1. **AAB 构建（待实现 `--aab`）**：现有 `android-build.mjs` 仅支持 APK（`assembleRelease`/`assembleDebug`），尚未实现 `bundleRelease` 与 AAB 权限断言。在实现前可临时手工执行（在 `安卓移植/app/android`）：
   ```bash
   ./gradlew bundleRelease -PpagekinChannel=play -PpagekinAbi=arm64-v8a -PpagekinLegacyNativePackaging=true --console=plain
   # 产物：app/build/outputs/bundle/release/app-release.aab
   # 权限断言：bundletool build-apks --mode=universal 后对 universal.apk 执行 aapt2 dump badging，确认 6 项权限且无 REQUEST_INSTALL_PACKAGES
   ```
   建议后续给 `android-build.mjs` 增加 `--aab`（含签名、`bundletool`/aapt2 6 权限断言、`publishable` 判定）并纳入 CI。
2. **上传方式**：优先 Play Console 网页手工上传到 **内部测试轨**；自动化可用 Google Play Developer API 服务账号（在 Play Console 授权仅限目标应用/轨道的发布权限，密钥不入库、仅放 GitHub Secrets 并加环境保护/手动审批）。先在内部测试轨验证安装/升级/崩溃，再走封闭测试 → 正式分阶段发布（10% → 50% → 100%）。
3. **隐私政策公开 URL**：`安卓移植/release-docs/PRIVACY.md` 填写维护者联系方式、生效日期与公开 URL（GitHub 仓库页面或 Pages），并在 Play Console 填写该 URL（必填）。
4. **Data safety 表单草稿（逐字段以 Play Console 为准，待核）**：

   | 字段 | 建议回答 | 备注 |
   | --- | --- | --- |
   | 应用是否收集或共享必须披露的用户数据类型 | **否**（开发者不收集/不共享；无广告/分析/崩溃 SDK） | 用户配置的模型 API/WebDAV 服务为数据直达第三方，需在表单说明中如实描述；最终按 Play Console 问卷判定 |
   | 数据在传输中是否加密 | **是** | 前提：先修复 M-05（宿主仅允许 `https://`，回环/私网/`.local` 可 `http://`）；否则声明与实现不符 |
   | 用户是否可以请求删除数据 | **是**（应用内删除项目/设置，系统设置清除数据或卸载即删除本地数据） | 见 `PRIVACY.md` §5；外部副本/第三方服务由用户自行删除 |
   | 数据是否独立处理（ephemeral） | 不适用/否（作品与配置持久化在设备本地） | 本机数据不属于收集 |
   | 是否面向儿童 | 否 | 与 `PRIVACY.md` §6 一致 |
   | 广告/跟踪 ID | 无 | — |

5. **FGS（前台服务）声明草稿（M-07，待处理）**：
   - 当前 Manifest 声明 `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_DATA_SYNC`，`TaskForegroundService` 类型 `dataSync`，但实现仍是 1s 计时进度演示（生产 UI 无调用者），与 Play `dataSync` 语义（数据上传/下载/备份/恢复）不符，**上架前必须二选一**：① 把该服务接到真实的数据同步型长任务（导出/归档/备份/WebDAV/向量重建）；② 调整服务类型/说明或移除该 demo 服务；同时把进度/完成通知改为 `VISIBILITY_PRIVATE` 或固定脱敏文案（不展示作品/章节标题）。
   - Play Console「前台服务权限」声明草稿：类型 `Data sync`；用途「用户发起的长任务在后台继续执行并展示进度通知（如项目导出/备份/向量索引构建）」；说明任务由用户主动触发、可取消、完成后停止服务；附上 Android 15 `onTimeout(startId, fgsType)` 超时路径真机验证记录。
6. **其他 Play 项**：`targetSdk 37`（≥35 达标）；16 KB 页对齐（3 个 `.so` `p_align=0x4000`、`zipalign -P 16`）；GPL-3.0 开源声明与源码链接（`SOURCE_OFFER.md`）；Play App Signing 启用并备份上传密钥；应用内容分级/目标受众问卷；敏感权限仅 `POST_NOTIFICATIONS`（可关闭）。

## 5. GPL-3.0、源码与第三方许可（M-08）

- 书童 Pagekin 上游为 **GPL-3.0**（根 `LICENSE` 为 GPL v3 标准文本 2007-06-29；源码中未见 "or later" 声明），安卓衍生版统一按 **GPL-3.0-only** 发布。APK 内 `assets/public/LICENSE` 为上游原文副本。
- **发布文档（P4-12 新增，位于 `安卓移植/release-docs/`；P4-13 已提供自动入包脚本，仓库内尚未实际复制/部署）**：
  - `LICENSE`（GPL-3.0 原文）、`NOTICES.md`（第三方组件与许可声明 + 待核清单）、`PRIVACY.md`（隐私政策草案）、`SOURCE_OFFER.md`（GPL 源码提供与修改声明）、`licenses/`（Node.js/libnode 42 组件、Capacitor、@capawesome/capacitor-nodejs、yauzl/fd-slicer/pend/buffer-crc32 许可原文）、`RELEASE_NOTES_TEMPLATE.md`、`README.md`。
  - **入包方式（P4-13 已就绪，待主 Agent 实际执行）**：两条自动路径均复制 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/**`（当前共 12 个文件 / 215,655 B；不含 `README.md`/`RELEASE_NOTES_TEMPLATE.md`）：
    1. `node 安卓移植/ci/prepare-release.mjs --version … --code …`：复制到 `安卓移植/app/www/`；若 `app/android/app/src/main/assets/public` 已存在也同步这 12 个文档（只增/改文档，不删除/不覆盖其它资产）。
    2. `node 安卓移植/app/tools/deploy-upstream-www.mjs`（P4-13 改造）：`PRESERVE` 新增 `LICENSE`/`NOTICES.md`/`PRIVACY.md`/`SOURCE_OFFER.md`/`licenses`，清理 `app/www` 时保留；部署完成后自动从 `../../release-docs` 复制/更新上述文件与 `licenses/**`；清理前先校验 `release-docs` 源齐全（含 `licenses/nodejs-mobile-LICENSE.txt`），缺失直接失败不清空 `app/www`；post-deploy `must` 断言追加这些文档；输出报告新增 `complianceFiles`/`complianceBytes`/`complianceDocs`（每文件 sha256）。
    3. 最后经 `android-build.mjs --sync`（或手工 `npx cap sync android`）进入 APK。APK 内目标路径：`assets/public/{LICENSE,NOTICES.md,PRIVACY.md,SOURCE_OFFER.md,licenses/}`；字体许可已在 `assets/public/fonts-mobile/licenses/`（5 个 OFL）。
  - **部署后校验点**：`app/www/` 下存在 4 个文档 + `licenses/`（8 份 txt，其中 `nodejs-mobile-LICENSE.txt` 142,067 B）；`deploy-upstream-www.mjs` 输出 `complianceFiles=12`、`complianceBytes=215655`（若 release-docs 更新以新值为准），`app/build-output/upstream-www-deploy.json` 记录每文件 SHA-256 与 `release-docs` 一致；随后 `node 安卓移植/ci/prepare-release.mjs --dry-run --version <当前ver> --code <当前code>` 应提示无变化/文档已一致；`android-build.mjs --sync` 后 `assets/public/` 含同 12 个文档。
  - `release` workflow 已断言 APK 含上述文件与 `assets/public/licenses/*`，缺失即拒绝发布。
- **许可字段统一（P4-13 已落地 10 个文件；仅改 `license` 字段，其余内容未动）**：
  - 上游根 `package.json`：无 → `"GPL-3.0-only"`（加在 `version` 之后）；
  - `安卓移植/app/package.json`：无 → `"GPL-3.0-only"`（加在 `version` 之后；保留 UTF-8 BOM）；
  - `安卓移植/host/{archive,electron-shim,entry,import,knowledge,llm,sqlite,webdav}/package.json`：8 个 `"UNLICENSED"` → `"GPL-3.0-only"`（`import` 保留 BOM；`private: true` 保留）；
  - **未改**：`安卓移植/app/www/nodejs/package.json`（当前无 `license`，属 `app/www` 实际内容/部署产物，不在 P4-13 允许写范围；如需要由主 Agent 在 host 部署后处理，注意 `deploy-upstream-www.mjs` 不管理 `nodejs/` 内文件）；
  - **待同步（只读记录，P4-13 未改 `release-docs` 正文）**：`release-docs/NOTICES.md` §1「许可字段一致性」行与 §4 第 2 项仍写「无 license / UNLICENSED」，已过时，由主 Agent 改为「已统一为 GPL-3.0-only」；`release-docs/README.md` §3 描述的「主 Agent 改造 deploy/手工复制」也已被 P4-13 脚本取代，可按需同步。
  - 上游 `plugins/dsh-ai-novel-writer` 为独立 MIT 插件（不随 Android APK 分发），无需改。
- **源码提供**：每个发布 tag 必须对应可构建的完整对应源码（含 `安卓移植/` 的 host、app、ci、release-docs、workflow 与上游同 tag 源码）；`release-notes.mjs` 自动生成 `<repo>/tree/<tag>` 链接；若仓库不公开，必须随 Release 提供源码包或按 GPLv3 §6(b) 书面要约（填写 `SOURCE_OFFER.md` 占位项）。
- **第三方组件摘要**（详见 `release-docs/NOTICES.md`）：内嵌 Node.js 24.5 / libnode（nodejs-mobile `v24.5.0-capawesome.1`，MIT + V8/OpenSSL/ICU/libuv 等 42 组件）、Capacitor 9（core/android 9.2.0、app 9.0.2，MIT）、`@capawesome/capacitor-nodejs` 0.4.0（MIT）、宿主 bundle 内 yauzl 2.10.0 + fd-slicer 1.1.0 + pend 1.2.0 + buffer-crc32 0.2.13（MIT）、WebView 前端直接依赖（React 19、zustand、CodeMirror 系、Radix dialog/tooltip、lucide-react ISC、diff-match-patch/class-variance-authority Apache-2.0 等，传递依赖清单待核）、SIL OFL 1.1 字体 5 家族（WOFF2 子集，许可随包）、AndroidX（appcompat 1.8.0 / core 1.19.1 / activity 1.13.0 / fragment 1.9.1 / coordinatorlayout 1.3.0 / webkit 1.17.1 / window 1.5.1 / core-splashscreen 1.2.0，Apache-2.0）。`better-sqlite3` 为自研 `node:sqlite` 垫片（非上游原生模块）；LanceDB/Apache Arrow 为自写 stub；PDF.js 未打包；上游 `electron`/`electron-updater`/`electron-builder` 等桌面/构建依赖不随 APK 分发。
- **APK 内容清洁检查（取代过时的"26 条"口径，L-12）**：当前 `app/www` 共 **224 个文件 / 17,297,693 B**（`app/www/assets` 193 个 JS/CSS 文件 + `fonts-mobile` 8 个 WOFF2 + `fonts-mobile/licenses` 5 个 OFL + `compat/` + `nodejs/` + shim/html）；`app/android/.../assets/public` 为 226 个文件（cap sync 多出 2 个 0 字节 `cordova.js`/`cordova_plugins.js`）。每次发布按当前 `app/www` 清单逐项核对，并清理/记录 **L-01** 遗留：`app/www/cordova.js`（仅 assets）、`cordova_plugins.js`（仅 assets）、`electron-vite.svg`、`electron-vite.animate.svg`、`vite.svg`、`release-homepage-smoke.html`、`res/xml/config.xml`（`<access origin="*" />`）。禁止进入 APK：`验收*`、`screenshots`、`tools/`、`poc/`、`.git`、测试报告、keystore/密码、`*.log`、旧原型 `app.js/core.js/data.js/screens.js/styles.css`、`android-app/` 原型包、`ci/out/` 产物。
- `captureScreen` 在 release 因 `BuildConfig.DEBUG=false` 返回 `DEBUG_ONLY` 拒绝（已实测）；release 不打包 `releaseR8Test` 的 WebView 调试 overlay（正式构建不要传 `-PpagekinTestWebViewDebug=true`，脚本也不提供该参数）。
- **第三方许可扫描与冻结（缺口 #10）**：正式发布前运行并归档：`pnpm licenses list --prod`（或 `pnpm dlx license-checker --production --summary`）、`pnpm audit --prod --audit-level high`（上游根）；`npm audit --omit=dev`（`安卓移植/app` 与各 host 子包）；Gradle `./gradlew :app:dependencies --configuration releaseRuntimeClasspath`（AndroidX/Kotlin 传递依赖）；`./gradlew :app:lintRelease`/`assembleRelease` 产出的依赖报告。扫描结果与 SBOM/许可清单冻结到 `安卓移植/release-docs/` 或发布记录（当前为**待核/未执行**，需要网络）。

## 6. 发布流程、灰度与回滚

1. **步骤 0（H-04 直接防线）**：确认构建来源与 tag 一致：`git rev-parse HEAD` == 待打 tag 的提交；本地/CI 从干净状态重建，**不要**复用 `ci/out/`、`app/build-output/`、`android-app/` 中的历史 APK（`saf-debug.apk`、`pagekin-arm64-release-*.apk`、`app-release.apk` 等均不得发布）；CI 构建前会 `rm -rf 安卓移植/ci/out`；本地先把旧 `ci/out` 移出或使用 `--out <空目录>`。
2. **发布准备（P4-13 脚本，顺序：先版本号与合规文档，再构建）**：
   ```bash
   # 2a) 预览：build.gradle 第 93/94 行 diff + 合规文档清单（不写文件）
   node 安卓移植/ci/prepare-release.mjs --dry-run --version 1.5.6-android.1 --code 1050601
   # 2b) 写入版本号并复制合规文档到 app/www（及存在时的 assets/public）
   node 安卓移植/ci/prepare-release.mjs --version 1.5.6-android.1 --code 1050601
   # 2c) 如本次需要重新部署上游 dist（会清空重建 app/www 除 PRESERVE 外内容；保留并重新复制合规文档）
   node 安卓移植/app/tools/deploy-upstream-www.mjs
   #    确认输出 complianceFiles=12 / complianceBytes=215655（以当前 release-docs 为准）
   # 2d) 如本地不打 --sync，先同步 Android 资产：Push-Location 安卓移植/app; npx cap sync android; Pop-Location
   # 2e) 正式签名 release 构建（示例；需四个 PAGEKIN_KEYSTORE_* 环境变量）
   node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset --sign
   ```
   同时配置/确认 4 个签名 secrets 与 CI（§9）、提交变更；核对 §8 安全/合规门槛项（P4-11 各阻断项 H-01~H-03、M-01~M-07 等由主计划落地，未关闭前不得正式对外发布）。
3. 本地/CI 全绿：`host-tests`、`upstream-checks`、`android-build` 4 个 matrix（x86_64 debug / github modern / github legacy / play legacy）；manifest `publishable=true`（需同时满足：release-keystore 签名 + apksigner 非 debug 证书 + zipalign/badging 通过且非 debuggable + **非占位版本** + 无校验错误）、产物在 `ci/out/` 根目录而非 `unpublished/`，且包内含许可/隐私/源码提供文档（`LICENSE`/`NOTICES.md`/`PRIVACY.md`/`SOURCE_OFFER.md`/`licenses/**`）。
4. 打 tag `v<versionName>` 并推送 → workflow 的 `release` job 校验 manifest（`publishable`/签名/资产名/tag/占位版本/隔离状态）→ `sha256sum -c` → 安装 build-tools 后独立复核 APK（aapt2 badging 权限/ABI/版本/非 debuggable、apksigner 证书指纹、包内 LICENSE/NOTICES/PRIVACY/SOURCE_OFFER/licenses、无原型文件）→ 生成 release notes → 创建 GitHub Release（tag 含 `-rc/-beta/-alpha/-pre` 自动为 prerelease；同名 Release 已存在则拒绝覆盖）。
5. **灰度**：先以 prerelease 给内部/封闭公测（2 周）→ 检查崩溃/反馈/S0/S1 → 评估通过后再改为正式 latest（或去掉 prerelease 重新发布）；Play 用分阶段发布 **10% → 50% → 100%**（结合 Android vitals 崩溃率/ANR 暂停推进）。
6. **回滚**：
   - APK 不提供降级安装（`versionCode` 单调 + 数据库版本门保护数据，旧版不会打开更新的库）；发现严重问题时**停止推进新版本**并尽快发修复版（hotfix，递增构建号与 `versionCode`）。
   - Play：在 Console 暂停分阶段发布 / 停止推进（已安装用户不会自动降级）；必要时用更高 `versionCode` 推送修复版。
   - GitHub：可将问题 Release 标为 prerelease 或编辑说明提示用户暂缓更新，但**不要删除/覆盖已发布 tag 与资产**，保留已发布 APK、`.sha256`、manifest、mapping 与签名备份以便取证/复现。
   - 发布前备份：APK、`.sha256`、`android-build-manifest.json`（含 `version`/`signing`/`checks`/`artifact`）、`mapping.txt`（`app/android/app/build/outputs/mapping/release/`）、keystore 离线备份。
7. 发布后 2 周值守：崩溃与反馈（脱敏，不含提示词/正文/Key/文件路径）；每月上游同步与依赖安全更新。
8. **历史产物**：`ci/out/unpublished/` 中 P4-7 本地验证包仅留档，**不删除、不上传**；P4-7 记录 §4 原路径已迁移到该目录（见其 `README.md`）。

## 7. 更新资产命名与 Release 附件

- Tag：`v<versionName>`（如 `v1.5.6-android.1`）
- 必传附件：
  - `pagekin-android-arm64-<versionName>.apk`（github 渠道 arm64 release legacy 正式签名包，manifest `publishable=true`、`isolated` 不为 true）
  - `pagekin-android-arm64-<versionName>.apk.sha256`（内容 `<sha256>  pagekin-android-arm64-<versionName>.apk`）
- 可选附件：`android-build-manifest.json`（构建/签名/校验记录）；不要上传 modern APK、x86_64 debug APK、play APK、`*.UNPUBLISHED.apk` 或 `ci/out/unpublished/` 文件到同一 Release。
- Release 说明由 `node 安卓移植/ci/release-notes.mjs <manifest> <artifactDir> <out.md>` 生成（版本、渠道、ABI/打包、签名 DN/指纹、大小、SHA-256、校验结果、安装命令、**手动更新步骤**、GPL 源码链接、包内许可/隐私/源码提供文档、已知限制）；人工补充模板见 `release-docs/RELEASE_NOTES_TEMPLATE.md`。

## 8. 发布前验证步骤（逐项打勾）

### 8.1 源码与产物来源（步骤 0 / 缺口 #1）

```bash
# 0) 仓库与构建来源
git rev-parse HEAD && git describe --tags --exact-match   # 必须与待发布 tag 一致
git status --short                                          # 应为干净工作区
ls -la 安卓移植/ci/out                                      # 仅本次构建产物；unpublished/ 不参与上传
# 0b) 发布准备（P4-13；首次/此后每次发版都先执行；已一致时幂等无变化）
node 安卓移植/ci/prepare-release.mjs --dry-run --version <ver> --code <code>   # 先看 diff/文档清单
node 安卓移植/ci/prepare-release.mjs --version <ver> --code <code>            # 写 build.gradle + 复制合规文档
# 0c) 可选：重新部署上游 dist（保留 nodejs/shim/合规文档，并自动重拷 release-docs 合规文档）
# node 安卓移植/app/tools/deploy-upstream-www.mjs      # 检查输出 complianceFiles / complianceBytes / complianceDocs
# 重新构建（干净输出目录）：
node 安卓移植/ci/android-build.mjs --sync --release --channel github --abi arm64-v8a \
  --legacy-packaging --release-asset --sign --out D:/Temp/opencode/pagekin-release-out
```

### 8.2 APK 校验 / 签名 / 内容断言（缺口 #2、#6、#7）

```bash
cd <artifact-dir>
# 1) 校验和
sha256sum -c pagekin-android-arm64-<ver>.apk.sha256
# 2) 16 KB 页对齐 + 4 字节对齐（Android SDK build-tools 37.0.0）
zipalign -c -P 16 -v 4 pagekin-android-arm64-<ver>.apk
# 3) 签名校验（必须非 Android Debug 证书，v2=true；DN/SHA-256 与上一版一致）
apksigner verify --verbose --print-certs pagekin-android-arm64-<ver>.apk
# 4) Manifest / 权限 / ABI / 版本 / 非 debuggable
aapt2 dump badging pagekin-android-arm64-<ver>.apk | grep -E "package:|native-code:|uses-permission:|minSdkVersion|sdkVersion|targetSdkVersion|application-debuggable"
# 期望：package com.pagekin.shutong versionCode=<按规则> versionName=<ver>；native-code 仅 arm64-v8a；
#       github 权限 7 项含 android.permission.REQUEST_INSTALL_PACKAGES；无 application-debuggable 行；
#       sdk/minSdk 26；targetSdk 37
# 5) 包内为当前源码构建（非原型 www）且与原文件哈希一致
unzip -Z1 <apk> | grep -E '^assets/public/assets/index-[^/]+\.js$'           # 存在当前 React 入口
unzip -Z1 <apk> | grep -E '^assets/public/(app|core|data|screens|styles)\.(js|css)$' && echo 'FAIL: 旧原型文件'
unzip -p <apk> assets/public/nodejs/pagekin-host.mjs | sha256sum            # 对照 sha256sum 安卓移植/host/entry/dist/pagekin-host.mjs
unzip -p <apk> assets/public/bridge-shim.js | sha256sum                     # 对照 sha256sum 安卓移植/app/www/bridge-shim.js
unzip -p <apk> assets/public/index.html | grep -o '<meta[^>]*Content-Security-Policy[^>]*>'   # CSP 存在（M-02）
# 6) 许可 / notices / 隐私 / 源码提供入包（M-08）
unzip -Z1 <apk> | grep -E '^assets/public/(LICENSE|NOTICES\.md|PRIVACY\.md|SOURCE_OFFER\.md|licenses/|fonts-mobile/licenses/)'
unzip -p <apk> assets/public/LICENSE | head -3
# 7) FileProvider paths 最小化（M-01：仅保留 cache-path updates/）
#    release 资源名可能被 shrinkResources 混淆，可先看源文件，再用 aapt2 dump resources/xmltree 或运行时内容确认
cat 安卓移植/app/android/app/src/main/res/xml/file_paths.xml
# 8) release Manifest 安全项（allowBackup=false / usesCleartextTraffic=false / networkSecurityConfig 仅 base-config false）
aapt2 dump xmltree <apk> --file AndroidManifest.xml | grep -E 'allowBackup|usesCleartextTraffic|debuggable|foregroundServiceType'
```

### 8.3 安全与凭据验收（P4-11 阻断项 / 缺口 #3、#4、#5）

- [ ] **Keystore / 凭据（H-01、M-06）**：设备端 release 包 `host:diagnostics().safeStorage.backend` 为 `android_keystore_cached_aes256gcm`（非 `test_keystore_*`）；移除/破坏 `PK_MASTER_KEY` 时 fail-closed（不注入确定性测试 keystore、密文不落盘或降级 session-only）；`files/ai-novel-writer/models.json` 不含明文 `apiKey`（M-06 修复后验证 `enc:v1:` 封装 + 旧数据迁移）。**若对应修复尚未合并，不得对外发布。**
- [ ] **主密钥不经 WebView（H-03）**：release 包内 `getOrCreateMasterKey` 不再向 JS 返回主密钥（或仅 debug 可用）；旧密文可正常解密/重启保留。
- [ ] **WebView 加固（M-02、L-02）**：`index.html` 含 CSP meta 且主流程/字体/图片/桥接无 CSP 违例；`assets/capacitor.config.json`（及源配置）无 `webContentsDebuggingEnabled`；release 不暴露 `__pkBridge`/`__pkPlatform` 调试路径数据（或按白名单裁剪）。
- [ ] **生产包无测试通道（M-04）**：`host:runtime-info` 返回 `channels.test === 0`（或仅非敏感白名单）；`host:saf-probe`、`host:dialog-queue`、`host:keystore-roundtrip` 返回 `UNKNOWN_CHANNEL`。
- [ ] **更新链路 fail-closed（H-02）**：github 渠道缺失 `sha256`/`sha256Url` 被拒（`UPDATE_SHA256_REQUIRED`）；`.sha256` 排在 APK 前仍识别；play 构建忽略调用方 `channel` 覆盖；安装前包名/签名预检；下载大小上限与缓存清理。
- [ ] **宿主网络策略（M-05）**：公网 `http://` 模型/向量/重排端点被拒（`MODEL_ENDPOINT_INSECURE`），仅 localhost/回环/私网/`.local` 可 HTTP。
- [ ] **SAF 源路径白名单（M-03）**：`writeUriFile(sourcePath=<private shared_prefs>)` 返回 `SAF_SOURCE_DENIED`；大小上限生效。
- [ ] **FileProvider（M-01）**：`file_paths.xml` 仅保留 `<cache-path name="updates" path="updates/" />`。
- [ ] **通知 / FGS（M-07，Play 必须）**：进度/完成通知为 `VISIBILITY_PRIVATE` 或脱敏固定文案；FGS 类型与实际长任务匹配（见 §4.2 FGS 草稿）。
- [ ] **防误打包**：APK 内无 `验收截图`/`screenshots`/`tools/`/`poc/`/`.git`/测试报告/keystore/密码/日志/旧原型文件/0 字节 cordova 文件（L-01 清理后）。

### 8.4 合规与文档验收（缺口 #7）

- [ ] **入包前（`app/www`，P4-13）**：`LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/`（8 份 txt）共 12 个文件存在且与 `安卓移植/release-docs/` 字节一致（`sha256sum` 抽查 `LICENSE` = `3972dc97…f36986`、`licenses/nodejs-mobile-LICENSE.txt` = `1f15e76a…49a705`）；运行过 `prepare-release.mjs` 或改造后的 `deploy-upstream-www.mjs`（输出 `complianceFiles=12`、`complianceBytes=215655`，`upstream-www-deploy.json` 含 `complianceDocs`）；其后 `prepare-release.mjs --dry-run` 对当前版本/文档应显示无变化。`deploy-upstream-www.mjs` 重新部署不得把这些文档清掉。
- [ ] **包内（`assets/public` / APK）**：APK 含 `assets/public/LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/*`、`fonts-mobile/licenses/*-OFL-1.1.txt`（`android-build.mjs --sync` / `cap sync android` 后校验）。
- [ ] About/设置页可打开「许可与开源声明」「隐私政策」（若本版未实现 UI 入口，在 Release 说明与仓库提供链接并记录为待办；Play 要求隐私政策公开 URL 可访问）。
- [ ] Release 说明中的源码链接 `<repo>/tree/v<ver>` 可访问（或已提供源码包/书面要约）；`SOURCE_OFFER.md` 联系方式/URL 已填写；`PRIVACY.md` 联系方式/生效日期/公开 URL 已填写。
- [ ] 许可字段统一（§5）已提交（`GPL-3.0-only`；P4-13 已改 10 个 `package.json`：上游根、`安卓移植/app`、`host/*` 8 包；`app/www/nodejs/package.json` 待定/未改；`release-docs/NOTICES.md` 过时表述待主 Agent 同步）。
- [ ] 构建后确认 `android-build-manifest.json` 的 `signing.publishable=true` 且 `publishableReasons` 为空（= release-keystore + 非 debug 证书 + zipalign/badging 通过且非 debuggable + 非占位版本 + 包内合规文档/无校验错误；缺一项即被隔离到 `out/unpublished/`）。

### 8.5 安装与真机验收（arm64 真机验签 + 功能）

```bash
# 5) 安装验收（arm64 真机；ADB 流式安装失败时用 push + pm install）
adb install -r pagekin-android-arm64-<ver>.apk
# 或：adb push <apk> /data/local/tmp/pk.apk && adb shell pm install -r /data/local/tmp/pk.apk
# 真机验签/版本确认（安装后核对系统记录的签名与版本）
adb shell dumpsys package com.pagekin.shutong | grep -E "versionName|versionCode|signatures|signingDetails"
apksigner verify --print-certs pagekin-android-arm64-<ver>.apk   # 与本机 dumpsys 证书摘要比对
```

- [ ] **arm64 真机**（Android 9 / 13 / 15+ 各至少 1 台）：安装成功、启动、书房首页/字体加载、桥接 ping（Node v24.5.0）、打开夹具项目、生成/取消、杀进程重开数据保留、导出/导入（SAF DocumentsUI）、通知权限流程（Android 13+）、Android 15 FGS 超时路径、桌面图标/返回键/安全区。
- [ ] **升级保留数据**：先装旧版写数据 → 安装新版（同签名、versionCode 更大）→ 数据/项目/设置保留，无需清除数据；`dumpsys package` 证书摘要不变。
- [ ] **卸载重装**：确认卸载即清除私有数据（提示用户先导出备份），重装可正常启动。
- [ ] **更新验收（M-12，双路径）**：① 应用内（P2-12/T2）：设置 → 关于 → 检查更新 → 发现新版本 → 下载（进度通知/前台服务）→ SHA-256 校验 → 调起系统安装器（首次允许「安装未知应用」）；mock/预发布 feed 覆盖：缺失 `sha256`/`sha256Url` 被拒（`UPDATE_SHA256_REQUIRED`）、`.sha256` 排在 APK 资产前仍识别、哈希不符报 `UPDATE_SHA256_MISMATCH` 并删文件、包名/签名不符的 APK 被拒、Play 构建传 `{channel:'github'}` 仍返回 `storeManaged`；② 手动：从 Release 页下载 APK + `.sha256` → `sha256sum -c` 通过 → 手动安装成功；错误 `.sha256` 被人工拒绝。若应用内更新 UI 未启用，则只验证手动路径并同步文案。
- [ ] **Play 渠道 APK/AAB**：权限 6 项（无 `REQUEST_INSTALL_PACKAGES`）；`UPDATE_CHANNEL=play` 下更新接口返回 `storeManaged`；安装后确认无未知应用安装权限。
- [ ] 真机矩阵记录（型号/Android 版本/构建指纹/结果）写入验收记录。

## 9. CI 启用与供应链（M-11 / L-10）

- **安装状态（P4-12）**：workflow 已安装到仓库根 **`.github/workflows/android-ci.yml`**（与模板 `安卓移植/ci/workflows/android-ci.yml` 字节一致，SHA-256 前 16 位 `6514772D6C2938DD`）；未覆盖其它既有 workflow。修改模板后需同步复制到 `.github/workflows/android-ci.yml`。
- **Actions pin（2026-12-18 经 GitHub API 核对 tag→commit；全部 `uses:` 已无浮动 tag）**：

  | Action | Pin commit SHA | 版本 / 备注 |
  | --- | --- | --- |
  | `actions/checkout` | `11bd71901bbe5b1630ceea73d27597364c9af683` | v4.2.2（与上游既有 workflow 同款；`v4` 当前 tip 为 `11d5960a326750d5838078e36cf38b85af677262`，可按需升级并更新注释） |
  | `actions/setup-node` | `49933ea5288caeca8642d1e84afbd3f7d6820020` | v4（上游同款） |
  | `actions/upload-artifact` | `ea165f8d65b6e75b540449e92b4886f43607fa02` | v4（上游同款） |
  | `actions/download-artifact` | `d3f86a106a0bac45b974a628896c90dbdf5c8093` | v4.3.0（上游同款） |
  | `pnpm/action-setup` | `a7487c7e89a18df4991f7f222e4898a00d66ddda` | v4（上游同款） |
  | `actions/cache` | `0057852bfaa89a56745cba8c7296529d2fc39830` | v4.3.0（tag `v4` 对应 commit） |
  | `actions/setup-java` | `cf277c60eb25467037889841efdb72551f06f6c3` | v4（tag `v4` 对应 commit） |
  | `android-actions/setup-android` | `9fc6c4e9069bf8d3d10b2204b1fb8f6ef7065407` | v3（tag `v3` 对应 commit） |

  维护规则：升级 action 时同时改 SHA 与注释；不得改回浮动 `@vN`；新增 action 必须先核对 commit SHA。
- **Workflow 要点（P4-12 修订）**：
  - 顶层 `permissions: contents: read`；仅 `release` job `permissions: contents: write`；`concurrency` 对 tag 运行不取消（`cancel-in-progress` 仅非 `refs/tags/v*`）。
  - `host-tests`：Node 24.5.0，脚本自动 `npm ci` 缺依赖子包。
  - `upstream-checks`：pnpm 11.11.0 + Node 24.5.0 + `pnpm install --ignore-scripts --frozen-lockfile` + Playwright Chromium 缓存与 `pnpm exec playwright install --with-deps chromium`；新增步骤解析 `chromium.executablePath()` 写入 `AI_NOVEL_VITEST_CHROMIUM`（失败时脚本自动探测回退），再运行 `upstream-tests.mjs`（fast/full，动态包含 `mobile*.browser.tsx`）。
  - `android-build` matrix 4 项：`x86_64-debug-github`（debug、无 `--sign`）、`github-arm64-release-modern`、`github-arm64-release-legacy`（`--release-asset`）、`play-arm64-release-legacy`；构建前 `rm -rf 安卓移植/ci/out`；secrets 只注入签名准备步骤；上传整个 `安卓移植/ci/out/`（含 `unpublished/` 隔离产物，`if: always()`）。
  - `release`（仅 tag `refs/tags/v*`）：下载 artifacts → 校验 manifest（`status=passed`、`buildType=release`、github/arm64/legacy、`releaseAsset=true`、`signing.mode=release-keystore`、`publishable=true`、`publishableReasons` 为空、`isDebugCertificate=false`、zipalign/badging passed、含 `REQUEST_INSTALL_PACKAGES`、非占位版本 1.0/1、产物未隔离且资产名 `pagekin-android-arm64-<versionName>.apk`、tag == `v<versionName>`）→ `sha256sum -c` → **安装 build-tools 37.0.0 后独立复核 APK**（aapt2 badging 包名/版本/minSdk 26/targetSdk 37/仅 arm64/非 debuggable/恰好 7 项权限；apksigner v2 + 非 debug DN + 证书 SHA-256 与 manifest 一致；包内 `assets/public/{LICENSE,NOTICES.md,PRIVACY.md,SOURCE_OFFER.md,licenses/*,assets/index-*.js,nodejs/pagekin-host.mjs,bridge-shim.js}` 存在、无旧原型文件、LICENSE 为 GPL-3.0 文本）→ 生成 release notes → `gh release create`（防覆盖、prerelease 判定）。
- **首次启用步骤（未在真实 runner 验证，需主 Agent 执行）**：
  1. 确认 `.github/workflows/android-ci.yml` 与模板一致；在 GitHub 仓库 Settings → Secrets 配置 4 个 `PAGEKIN_KEYSTORE_*`。
  2. 先开 PR 或 `workflow_dispatch`（`skip_android=false`）验证 4 个 job，**不推 tag**；无 secrets 时 release matrix 预期回退 debug 签名、产物隔离到 `unpublished/`、`publishable=false`，job 仍可为 passed，`release` job 不运行。观察中文路径、SDK/NDK/CMake 安装耗时、Gradle/Playwright/pnpm 缓存、Linux 上 `--sync` 行为。
  3. 合并主计划安全修复；运行 `node 安卓移植/ci/prepare-release.mjs --version <ver> --code <code>` 更新 `build.gradle` 版本号并复制 `release-docs` 合规文档到 `app/www`（如重新部署 dist 则跑改造后的 `deploy-upstream-www.mjs`），`--sync` 由 workflow 构建步骤执行；提交。
  4. 打 tag `v<versionName>` 推送，确认 4 job + `release` job 全绿、Release 仅附 `pagekin-android-arm64-<ver>.apk` + `.sha256`、正文为应用内更新 + 手动下载说明与许可/隐私/源码链接。
  5. 用独立机器按 §8 复验 Release 资产。
- **未实跑风险**：见 §11；GitHub Actions 真实 runner 上的行为（路径/缓存/耗时/`sdkmanager`/`gh release create`）仍待首次运行确认。

## 10. 依赖与许可扫描、版本单调与应急（缺口 #10）

- **依赖/许可扫描（发布前执行并归档）**：
  - 上游：`pnpm licenses list --prod`（导出清单到 `release-docs/licenses-inventory-upstream.txt` 或发布记录）、`pnpm audit --prod --audit-level high`；
  - `安卓移植/app`：`npm audit --omit=dev --audit-level high`；`安卓移植/host/*`：各包 `npm audit --omit=dev --audit-level high`；
  - Android：`cd 安卓移植/app/android && ./gradlew :app:dependencies --configuration releaseRuntimeClasspath`（核对 AndroidX/Kotlin 传递依赖许可），`./gradlew :app:lintRelease`；
  - 更新 `release-docs/NOTICES.md` §4「待核清单」并把完整清单冻结为发布附件/记录。当前状态：**未执行（需要网络/依赖解析），标待核**。
- **versionCode 单调**：见 §1（与上一版 manifest 比较 + 归档上一版 manifest）。
- **签名密钥备份/泄露应急**：见 §2。
- **CI 供应链**：见 §9（全部 actions 钉 SHA；升级需评审）。
- **旧原型包/历史产物**：见 §3（`ci/out/unpublished/` 保留留档，禁止上传；不删除）。

## 11. 当前未完成 / 未验证项（与本清单相关）

- **GitHub Actions runner 未实际运行**：workflow 已安装并通过本地 PyYAML 解析、15/15 个 `run` 块 `bash -n`、内嵌 Node 校验脚本语法与 mock manifest 校验；但 4 个 job（含新增 x86_64 debug matrix、Playwright Chromium 路径解析、release job 的 setup-android/build-tools + 独立 APK 断言 + `gh release create`）均未在真实 Ubuntu runner 跑过。
- **正式签名 secrets 未配置/未验证**：P4-7 仅用临时自签 JKS 本地验证 `--sign`；真实 keystore 及其 base64/密码注入、证书指纹与上一版一致性待首次真实发布确认。
- **版本号未更新**：`安卓移植/app/android/app/build.gradle` 仍为占位 `1.0`/`1`（P4-13 未改，只提供 `prepare-release.mjs`）；在更新前 `publishable` 恒为 false、release job 拒绝发布。主 Agent 需运行 `node 安卓移植/ci/prepare-release.mjs --version <ver> --code <code>`（拒绝占位/非递增，较当前值 `versionCode` 必须更大）并提交。
- **release-docs 尚未进入 `app/www`/APK（脚本已就绪，待主 Agent 执行）**：P4-13 新增 `ci/prepare-release.mjs` 并改造 `deploy-upstream-www.mjs`（PRESERVE + 自动复制 + must 断言），但按边界**未在仓库实跑写入模式/部署**；`app/www` 与 `assets/public` 当前仍无 `LICENSE/NOTICES.md/PRIVACY.md/SOURCE_OFFER.md/licenses/`。主 Agent 执行 `node 安卓移植/ci/prepare-release.mjs --version <ver> --code <code>`（或先部署 `deploy-upstream-www.mjs`）→ `android-build.mjs --sync ...` 即入包；未部署前 release job 的包内容断言会拒绝发布。P4-13 未实际运行 `deploy-upstream-www.mjs`（仅 `node --check` 与静态复核），也未运行 Gradle/写入模式。
- **许可字段（P4-13 部分完成）**：上游根 `package.json`、`安卓移植/app/package.json`、`host/{sqlite,electron-shim,knowledge,llm,entry,archive,webdav,import}/package.json` 共 10 个已改为 `"GPL-3.0-only"`（`app/` 与 `host/import` BOM 保留，JSON 解析通过）；**未改** `安卓移植/app/www/nodejs/package.json`（无 license，属 `app/www` 实际内容/范围外，待主 Agent 决定）；`release-docs/NOTICES.md` §1「许可字段一致性」与 §4 第 2 项、`release-docs/README.md` §3 仍为旧表述（P4-13 按边界未改 release-docs 正文，待主 Agent 同步）；`PRIVACY.md` 联系信息/公开 URL/生效日期、`SOURCE_OFFER.md` 联系方式等占位项仍待填写。
- **P4-11 安全/合规项中非 CI 范围者未在 P4-12 关闭**：H-01（Keystore fail-open）、H-03（主密钥经 WebView）、M-01（FileProvider paths）、M-02（CSP）、M-03（SAF sourcePath）、M-04（生产测试通道）、M-05（宿主 HTTPS 策略）、M-06（API Key 明文）、M-07（FGS/通知）、M-08 部分（文档已生成未入包；license 字段 P4-13 已改 10 文件，NOTICES 待同步）、M-09（AAB/Play 上传/Data safety/FGS 仍为 SOP 与草稿，`android-build.mjs` 无 `--aab`）、M-10（版本号未改；占位门禁已加；`prepare-release.mjs` 已提供）、L-01（www 多余文件待清）、L-02~L-09、L-13 等。P4-12 关闭的 CI/文档侧：M-11（workflow 已安装）、L-10（actions pin + release 独立 APK 复核）、L-11（旧 `ci/out` 原型包已移至 `unpublished/` + 脚本自动隔离）、M-08 文档侧、L-12（本清单更新）。**H-02 / M-12 由 P2-12（T2）并行实施中/已提交**（`host/entry/src/update-adapter.ts`、`bridge-shim.js` update 桥、`PagekinPlatformPlugin` fail-closed、`release-notes.mjs` 双路径文案；以 P2-12 验收记录为准，发布前按 §8.3/§8.5 复验）。
- **Play 渠道**：AAB（`bundleRelease`）、Play Console 上传/服务账号、Data safety/FGS 声明提交、隐私政策公开 URL、Play App Signing 均未完成（见 §4.2 SOP）。
- **arm64 真机验收**：安装/首次解压耗时/升级保留数据/更新安装器/验签/dumpsys 证书核对/SAF/通知/FGS 超时均未在 arm64 真机执行（P4-12 不使用模拟器/真机/adb；P2-12 使用 MEmu x86_64 与构建目录，P4-12 未重跑完整 Gradle 构建）。
- **依赖/许可扫描与 SBOM**：未执行（§10 待核）。
- **上游 `--mode full` 与 Playwright 在 ubuntu runner 上的全量 browser 批次**未本地/CI 运行；`vitest.guards.config.ts` 未纳入 CI。
