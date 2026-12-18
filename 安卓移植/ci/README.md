# 安卓移植 CI 与发布流水线（P4-7；P4-12 收尾更新；P4-13 发布准备脚本）

本目录是书童 Pagekin 安卓移植的 CI 交付物。P4-7 新增 `安卓移植/ci/` 全部脚本与模板；P4-12 将 workflow 安装到仓库根 `.github/workflows/android-ci.yml`、补充 release-docs（`安卓移植/release-docs/`）、收紧 `android-build.mjs` 的 publishable/隔离/占位版本门禁、修正 `release-notes.mjs` 更新说明、并把旧 `ci/out` 原型包移入 `ci/out/unpublished/`。P4-13 新增 `prepare-release.mjs`（版本号/合规文档一键准备），改造 `安卓移植/app/tools/deploy-upstream-www.mjs`（部署时保留并自动复制 `release-docs` 合规文档），并统一上游根 / `安卓移植/app` / `host/*` 共 10 个 `package.json` 的 `license` 字段为 `GPL-3.0-only`；P4-13 **未修改** `app/www` 实际内容、未改 `build.gradle`（由 `prepare-release.mjs` 运行时改）、未改 `app/src/main/assets/public` 实际内容、未改上游 `src/`/`electron/`，未构建/部署/占用设备。
所有主脚本均为 Node 24 内置模块实现的 `.mjs`（Linux / Windows 通用），Windows 本地附 `.ps1` 包装。

## 1. 文件清单

| 文件 | 作用 |
| --- | --- |
| `host-tests.mjs` | 顺序运行宿主持久层 5 个包测试（sqlite / electron-shim / entry / llm / knowledge），汇总 `out/host-tests-summary.json` |
| `upstream-tests.mjs` | 上游静态检查 + 选定 vitest node/browser 批次（`--mode fast` 默认 / `--mode full` 全量；fast 动态纳入所有 `src/**/mobile*.browser.tsx`），汇总 `out/upstream-tests-summary.json` |
| `android-build.mjs` | Android 构建：可选 `cap sync` → Gradle（渠道/ABI/legacy/签名）→ 复制 APK + `.sha256` 到 `out/` → zipalign / apksigner / aapt2 检查 → 汇总 manifest；**release 不可发布（`publishable=false`）自动隔离到 `out/unpublished/<asset>.UNPUBLISHED.apk`** |
| `release-notes.mjs` | 从 `android-build-manifest.json` 生成 GitHub Release 说明（版本/签名/校验/安装/**手动更新步骤**/GPL 源码/包内许可与隐私文档/已知限制） |
| `prepare-release.mjs`（P4-13 新增） | 发布准备：校验 `--version`/`--code`（semver-ish、非占位、`versionCode` 严格递增）→ 精确替换 `app/android/app/build.gradle` 的 `versionName`/`versionCode` → 复制 `release-docs` 合规文档（`LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/**`）到 `app/www`（及存在时的 `assets/public`）；`--dry-run` 只打印 diff/清单；幂等 |
| `workflows/android-ci.yml` | GitHub Actions 模板（4 个 job：`host-tests` / `upstream-checks` / `android-build` matrix ×4 / `release`；actions 全部 pin commit SHA） |
| `../.github/workflows/android-ci.yml`（仓库根，P4-12 安装） | 已启用的 workflow 副本，与 `workflows/android-ci.yml` 字节一致；修改模板后需同步复制 |
| `RELEASE_CHECKLIST.md` | 发布检查清单：版本号、签名 secrets、包体策略、非 publishable 隔离、Play 渠道/AAB/Data safety/FGS 草稿、GPL/隐私/notices、回滚/灰度、资产命名、CI 供应链 pin、验收命令 |
| `lib/common.mjs` | 公共函数（命令执行/日志、Node test 与 Vitest 汇总解析、SHA-256、参数解析） |
| `android-build.ps1` / `host-tests.ps1` / `upstream-tests.ps1` | Windows 本地包装（转发参数给对应 `.mjs`） |
| `out/` | 本地运行产物（summary JSON、日志、本次构建 APK/`.sha256`/manifest）；CI 上作为 artifacts 上传 |
| `out/unpublished/` | P4-12 从 `out/` 根目录移入的 P4-7 历史验证包（debug 签名/原型 www，`publishable=false`）及 `README.md`；仅留档，**禁止上传**，未删除任何文件 |
| `../release-docs/`（P4-12 新增） | `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/`、发布说明模板与入包说明；由 `prepare-release.mjs` 与改造后的 `app/tools/deploy-upstream-www.mjs` 复制进 `app/www`（当前仓库内尚未实际复制，见 §3.4 与 `验收/P4-13_发布准备脚本_记录.md`） |

## 2. 前置条件

- **Node 24.5+**（宿主 `node:sqlite` 与 `engines` 要求；本机实测 v26.13.0，CI 固定 `24.5.0`）。
- **JDK 21**（Gradle 9.8.2 + AGP 9.4.1；本机 `D:\Tools\jdk21`，脚本在 `JAVA_HOME` 未设置时会自动探测）。
- **Android SDK**：`platforms;android-37.0`、`build-tools;37.0.0`（zipalign/apksigner/aapt2）、`platform-tools`、`ndk;28.2.13676358`、`cmake;3.22.1`（`@capawesome/capacitor-nodejs` 原生构建用；本机 `ANDROID_HOME=D:\android-sdk`）。
  - `@capawesome/capacitor-nodejs` 的 Gradle 任务 `downloadLibnode` 首次构建会从 GitHub 下载 `nodejs-mobile-v24.5.0-capawesome.1-android.zip` 到 `~/.gradle/caches/capawesome-capacitor-nodejs/`（校验 SHA-256），CI 的 Gradle 缓存会保留它。
- **pnpm 11.11.0**（仅上游脚本需要；本机全局 pnpm 是 9.15.9 无法读取 pnpm 11 的 `pnpm-workspace.yaml`，脚本会自动回退 `npx --yes pnpm@11.11.0`；CI 用 `pnpm/action-setup@v4` 安装 11.11.0）。
- **Playwright Chromium**（仅上游 browser 批次；本机无 Playwright 浏览器时脚本自动探测本机 Edge/Chrome 作为 `AI_NOVEL_VITEST_CHROMIUM`；CI 执行 `pnpm exec playwright install --with-deps chromium`）。

## 3. 脚本用法

> 所有命令默认在仓库根 `Pagekin/` 执行；脚本按自身位置解析仓库根，cwd 不影响结果。Windows PowerShell 若禁止运行 `npm.ps1` 无需改策略——脚本内部用 `node <npm-cli.js>` 调用 npm/npx。

### 3.1 宿主测试 `host-tests.mjs`

```bash
node 安卓移植/ci/host-tests.mjs                 # 全量顺序执行
node 安卓移植/ci/host-tests.mjs --only sqlite,entry
node 安卓移植/ci/host-tests.mjs --no-install --out 安卓移植/ci/out/host-tests-summary.json
```

| 包 | 目录 | 步骤（与 package.json 等价） | 备注 |
| --- | --- | --- | --- |
| `sqlite` | `host/sqlite` | `node scripts/build.mjs` → `node --test` | 需 esbuild（根 `node_modules` 或 `ESBUILD_PATH` 回退 `host/llm/node_modules/esbuild`） |
| `electron-shim` | `host/electron-shim` | `npm test`（内部：build + smoke + tsc --noEmit + node --test） | `npm ci` 只装 `@types/node`；esbuild/tsc 由 `ESBUILD_PATH`/`TSC_PATH` 回退 `host/llm/node_modules/*` |
| `entry` | `host/entry` | `node scripts/build.mjs` → `node --test test/` → `node dist/pagekin-host.mjs --smoke` | build 会写 `node_modules/{better-sqlite3,electron}` 转发 shim |
| `llm` | `host/llm` | `npm test`（build + `node --test test/` + `node scripts/smoke.mjs`） | 汇总同时解析 `smoke N/N` |
| `knowledge` | `host/knowledge` | `npm test`（build + build-compat + `node --expose-gc --test "test/*.test.mjs"`） | 含 20k chunks 基准断言，耗时约 10s |

- 参数：`--out <file>`、`--no-install`（禁止自动 `npm ci --ignore-scripts --no-audit --no-fund`）、`--only a,b`、`--verbose`、`--help`。
- 输出：`out/host-tests-summary.json`（每包/每步 exitCode、耗时、tests/pass/fail、smoke、日志相对路径、工具路径、totals）；每步日志 `out/logs/<pkg>-<step>.log`。任一步失败 → 该包后续步骤跳过、其余包继续，最终 exit 1。

### 3.2 上游检查 `upstream-tests.mjs`

```bash
node 安卓移植/ci/upstream-tests.mjs --mode fast
node 安卓移植/ci/upstream-tests.mjs --mode full --no-install
node 安卓移植/ci/upstream-tests.mjs --only typecheck,node
```

| 步骤 | fast（默认） | full |
| --- | --- | --- |
| `typecheck` | `pnpm exec tsc --noEmit` | 同左 |
| `node` | 13 个选定文件（editor/mobile ×3、MobileStageNav、settings contract/policy/branding ×3、editor stores ×4、editor services ×2）→ `vitest run <files>` | `vitest run`（全部 node 单测） |
| `browser` | 11 个 `.browser.tsx`（mobile-shell/stage-shell-mobile/settings-mobile/mobile-library/library/mobile-editor×2/mobile-chapter-editor/mobile-review/mobile-annotation）→ `vitest run --config vitest.browser.config.ts <files>` | `vitest run --config vitest.browser.config.ts`（全部 browser 单测，串行，预计数十分钟） |

- 参数：`--mode fast|full`、`--out <file>`、`--no-install`、`--only typecheck,node,browser`、`--verbose`、`--help`；可用 `PAGEKIN_PNPM` 指定 pnpm 可执行文件。
- 输出：`out/upstream-tests-summary.json`（mode、pnpm 来源/版本、tools 版本、每步 exitCode/耗时/vitest Test Files 与 Tests 汇总、browser executable 来源、日志路径）；日志 `out/logs/upstream-<step>.log`。
- 未包含 `vitest.guards.config.ts`（本机运行 3 个 guard 用例失败且耗时 ~58s，疑似依赖 git/路径环境，未纳入 fast/full；需要时单独跑 `pnpm exec vitest run --config vitest.guards.config.ts`）。

### 3.3 Android 构建 `android-build.mjs`

```bash
# 本地调试：debug + x86_64（不执行 cap sync）
node 安卓移植/ci/android-build.mjs --debug --abi x86_64 --channel github

# GitHub 渠道 arm64 release legacy（推荐发布包命名）
node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset --sign

# Play 渠道（移除 REQUEST_INSTALL_PACKAGES）
node 安卓移植/ci/android-build.mjs --release --channel play --abi arm64-v8a --legacy-packaging --sync

# 先看计划不构建
node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset --dry-run
```

| 参数 | 含义 |
| --- | --- |
| `--channel github\|play` | 传给 `-PpagekinChannel`（默认 github）；play 渠道构建后脚本会校验 APK 权限中**不含** `REQUEST_INSTALL_PACKAGES`，否则失败 |
| `--abi arm64-v8a\|x86_64\|all\|a,b` | `arm64-v8a`（默认）/`x86_64` 传 `-PpagekinAbi`；`all` 不传该属性（Capacitor 默认 `arm64-v8a,armeabi-v7a,x86_64`）；支持逗号多 ABI。构建后用 aapt2 badging 校验 native-code 与期望一致 |
| `--legacy-packaging` | 传 `-PpagekinLegacyNativePackaging=true`：`.so` deflate 压缩、`extractNativeLibs=true`，arm64 release ~50.4 MB（现代打包 ~134.5 MB） |
| `--release` / `--debug` | 默认 `--release`（`assembleRelease`，R8 + shrinkResources）；`--debug` → `assembleDebug` |
| `--sign` | 要求四个环境变量 `PAGEKIN_KEYSTORE_FILE / PAGEKIN_KEYSTORE_PASSWORD / PAGEKIN_KEY_ALIAS / PAGEKIN_KEY_PASSWORD` 全齐且文件存在（仅 `--release`），构建后用 apksigner 断言证书**不是** Android Debug；任一缺失/不完整 exit 2 并明确报错 |
| （不传 `--sign`） | 四个变量全无 → release 按 Gradle 规则回退 debug 签名，manifest `signing.mode="debug-fallback"`、`publishable=false` 并打印警告；只给了部分变量 → 脚本与 Gradle 都会报错（避免误发） |
| `--sync` | 构建前在 `安卓移植/app` 执行 `npx cap sync android`（默认跳过，避免本地误改 `app/android` 生成物；CI 显式传 `--sync`） |
| `--release-asset` | 输出名固定 `pagekin-android-arm64-<versionName>.apk` + `.sha256`（仅 `--release --channel github --abi arm64-v8a`；与 `--asset-name` 互斥） |
| `--asset-name <file.apk>` | 自定义输出 basename；非 `--release --channel github --abi arm64-v8a` 构建禁止使用 `*android*arm64*.apk` 这类 Release 资产模式名（P4-12） |
| `--out <dir>` | 输出目录（默认 `安卓移植/ci/out`） |
| `--no-zipalign` | 跳过 `zipalign -c -P 16 -v 4`（release 构建将因缺少 zipalign 通过而不 publishable 并被隔离） |
| `--dry-run` | 仅打印解析后的参数、版本、工具链检测结果与 `willIsolateUnpublishedRelease`，不构建不写文件 |

步骤与产物：
1. 读取 `安卓移植/app/android/app/build.gradle` 的 `applicationId/versionName/versionCode`（当前仍为占位 `com.pagekin.shutong / 1.0 / 1`；**未修改 app 源文件**，发版前按 `RELEASE_CHECKLIST.md` §1 更新，建议首个版本 `versionName "1.5.6-android.1"` / `versionCode 1050601`）。P4-12 增加校验：`versionName` 仅允许 `[0-9A-Za-z._+-]` 且不含 `..`，`versionCode` 必须为正整数（否则 exit 2）；`1.0`/`1` 标记 `version.isPlaceholder=true`，release 构建 `publishable=false` 并被隔离。
2. 工具链：自动探测 JDK 21（`JAVA_HOME` → `D:\Tools\jdk21` → 常见目录）与 Android SDK（`ANDROID_HOME` → `D:\android-sdk`）；在 `ANDROID_HOME/build-tools/<最高版本>` 查 `zipalign`、`apksigner`、`aapt2`（找不到给出 warning 并跳过对应检查；因 zipalign/badging/apksigner 未通过或缺失，release 产物不会被标记为 publishable）。
3. 可选 `cap sync` → `gradlew assembleRelease|assembleDebug -PpagekinChannel=<ch> -PpagekinAbi=<abi> [-PpagekinLegacyNativePackaging=true] --console=plain`（Windows 用 `gradlew.bat`，Linux 用 `sh gradlew`；输出流式回显并写 `out/logs/<asset>.gradle.log`；提取 `[pagekin] ...` 标记行）。
4. 复制 `app/android/app/build/outputs/apk/<type>/app-<type>.apk` → `out/<asset>.apk`，写 `out/<asset>.apk.sha256`（`<sha256>  <filename>` 标准 `sha256sum -c` 格式；不触碰 `app/build-output/`）。
5. 检查：`zipalign -c -P 16 -v 4`（失败→构建失败；缺失→warning+skipped）、`apksigner verify --verbose --print-certs`（解析 v1/v2/v3、证书 DN/SHA-256、是否 Android Debug 证书）、`aapt2 dump badging`（包名/版本/ABI/权限/debuggable；play 含 `REQUEST_INSTALL_PACKAGES` → 失败；release 若 `application-debuggable` → 失败）。
6. **publishable 判定（P4-12 收紧）**：`publishable=true` 需同时满足：`release` + `signing.mode="release-keystore"` + apksigner `verified=true` 且 `isDebugCertificate=false` + zipalign `passed` + badging `passed` + 版本号非占位 `1.0/1` + 无任何 errors。不满足的原因写入 `signing.publishableReasons`，并追加 warning。
7. **不可发布 release 产物隔离**：`opts.release && !publishable` 时，把 APK 改名移动到 `out/unpublished/<assetBase>.UNPUBLISHED.apk` 并生成同名 `.UNPUBLISHED.apk.sha256`（删除根目录旧 `.sha256` 位置并重写哈希文件名），manifest `artifact` 更新为 `fileName/path/absolutePath/sha256File` 指向隔离文件，另记 `originalFileName/originalPath/isolated:true/unpublished:true/isolationReason`。debug 构建不移动（文件名含 `-debug`，`publishable=false`）。
8. 写 `out/android-build-manifest.json`（最近一次）与 `out/manifests/<assetBase>.json`；字段含 inputs、version（含 `isPlaceholder`）、toolchain、signing（mode/certificate/publishable/publishableReasons）、artifact（path/sha256/sizeBytes/sizeMiB/隔离字段）、checks（zipalign/apksigner/badging）、warnings/errors/logs/steps/gradleMarkers。失败时同样写 manifest 并 exit 1。
9. `--release-asset` 与 `--asset-name` 同时使用、自定义名冒充 Release 资产名、非法 `--asset-name`/ABI/渠道、`--sign` 缺变量/不完整等参数错误均 exit 2 并给出明确报错。

### 3.4 发布准备 `prepare-release.mjs`（P4-13 新增）

```bash
# 先看 diff 与将复制的合规文档（不写任何文件）
node 安卓移植/ci/prepare-release.mjs --dry-run --version 1.5.6-android.1 --code 1050601
# 实际写入：更新 build.gradle 版本号 + 复制 release-docs 合规文档到 app/www（及存在时的 assets/public）
node 安卓移植/ci/prepare-release.mjs --version 1.5.6-android.1 --code 1050601
```

| 参数 | 含义 |
| --- | --- |
| `--version <X.Y.Z[-suffix]>` | 新 `versionName`（semver-ish：`X.Y.Z` 或 `X.Y.Z-suffix`，suffix 仅字母数字与 `.`/`-` 分段；**拒绝占位 `1.0` / `1`**；`1.5.6-android.1` 符合推荐约定） |
| `--code <int>` | 新 `versionCode`（正整数，1–2100000000；除幂等重跑外**必须严格大于** `build.gradle` 当前值） |
| `--dry-run` | 只打印 `build.gradle` 变更 diff（行号、旧行→新行）与将复制的合规文档（文件/字节数），不写任何文件 |
| `--help, -h` | 显示帮助（exit 0） |

行为与注意：

1. **先改版本号再构建**：建议顺序为 `prepare-release.mjs --dry-run` → `prepare-release.mjs` →（如重新部署 dist）`deploy-upstream-www.mjs` → `android-build.mjs --release ... --sign`。`build.gradle` 仍为占位 `1.0/1` 时 `android-build.mjs` 会判 `isPlaceholder=true`、`publishable=false` 并隔离产物。
2. **build.gradle 精确替换**：只匹配/替换 `versionCode N` 与 `versionName "..."` 两行（要求全文件恰好各 1 处，行内其余空白/引号/注释保持原样；路径 `安卓移植/app/android/app/build.gradle`）。
3. **合规文档复制**：从 `安卓移植/release-docs/` 复制 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/**`（当前共 12 个文件 / 215,655 B；不含 `README.md` 与 `RELEASE_NOTES_TEMPLATE.md`）到 `安卓移植/app/www/`（保留源文件、不删除/不覆盖其它资产）；若 `安卓移植/app/android/app/src/main/assets/public` 目录已存在，也把上述 12 个文档同步到该目录（仅新增/更新这些文档，不动其它资产）。
4. **幂等**：重复执行相同 `--version/--code` 且文档已一致时提示「无变化」，`build.gradle` 与文档不重写（mtime 不变），exit 0；仅补缺失/变更文档时会保留已一致文件。若版本号相同但 `versionCode` 变化仍可执行，但 `versionCode` 必须递增。
5. **校验与退出码**：缺 `--version` 或 `--code`、版本非法/占位、`versionCode` 非正整数/非递增（例如 `1.5.7-android.1 --code 1050601` 或 `--code 1050600`）、未知选项均 **exit 2** 并打印明确报错且不写文件；未预期错误 exit 1；成功（含 `--dry-run`/无变化）exit 0。若 `versionCode` 不符合清单公式（如 `1.5.6-android.1` ↔ `1050601`）会给出非致命 `WARN`。
6. **不做的事**：不运行 Gradle / `cap sync` / `deploy-upstream-www.mjs`，不构建、不部署、不删除文件。`cap sync android` 仍由 `android-build.mjs --sync`（或手工 `npx cap sync android`）完成。
7. 仓库根按脚本位置自动解析（`lib/common.mjs` 的 `repoRoot`），cwd 不影响结果；临时副本自测可镜像目录结构（`验收/P4-13_发布准备脚本_记录.md` §3）。

### 3.5 本地 Windows 包装

```powershell
powershell -ExecutionPolicy Bypass -File 安卓移植\ci\host-tests.ps1
powershell -ExecutionPolicy Bypass -File 安卓移植\ci\upstream-tests.ps1 --mode fast
powershell -ExecutionPolicy Bypass -File 安卓移植\ci\android-build.ps1 --debug --abi x86_64
```

### 3.6 合规文档部署 `app/tools/deploy-upstream-www.mjs`（P4-13 改造）

- `PRESERVE` 增加 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses`：部署清理 `app/www` 时不再删除这些合规文档，其它上游 web 产物照旧清理重建。
- 部署完成（注入 bridge/update shim、CSP 后）自动从 `../../release-docs`（相对脚本，即 `安卓移植/release-docs`）复制/更新上述 4 个文件与 `licenses/**` 到 `app/www`；源文件保留。清理前先校验 `release-docs` 源齐全（含 `licenses/nodejs-mobile-LICENSE.txt`），缺失则直接失败，不会先清空 `app/www`。
- post-deploy `must` 断言追加 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/nodejs-mobile-LICENSE.txt`；输出报告（`app/build-output/upstream-www-deploy.json` 与控制台 JSON）新增 `complianceFiles`、`complianceBytes`、`complianceDocs`（源目录、文件清单/字节/SHA-256）。
- P4-13 仅做 `node --check` 与静态复核，**未实际运行**（会清空重建 `app/www`，由主 Agent 部署时执行）。

## 4. GitHub Actions 启用方式（P4-12 已安装并 pin SHA）

1. **安装状态**：workflow 已于 2026-12-18 安装到仓库根 **`.github/workflows/android-ci.yml`**（与模板 `安卓移植/ci/workflows/android-ci.yml` 字节一致，未覆盖其它既有桌面 workflow）。后续修改模板后同步复制：
   ```bash
   cp 安卓移植/ci/workflows/android-ci.yml .github/workflows/android-ci.yml
   ```
2. 仓库根是 `Pagekin/`（不是 `01_项目/Pagekin/`）；workflow 内所有路径（`安卓移植/ci/...`、`安卓移植/app/...`、`安卓移植/host/...`）都相对仓库根。中文路径在 `ubuntu-latest` 可直接使用（文件需 UTF-8 无 BOM）。
3. 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 配置签名 secrets（全部 4 个，不配置则 release 回退 debug 签名且 `release` job 拒绝发布；回退产物会被 `android-build.mjs` 隔离到 `ci/out/unpublished/*.UNPUBLISHED.apk`）：

   | Secret | 说明 |
   | --- | --- |
   | `PAGEKIN_KEYSTORE_BASE64` | release keystore 文件（JKS 或 PKCS12）的 base64（Linux：`base64 -w0 release.jks`；PowerShell：`[Convert]::ToBase64String([IO.File]::ReadAllBytes('release.jks'))`） |
   | `PAGEKIN_KEYSTORE_PASSWORD` | keystore 密码 |
   | `PAGEKIN_KEY_ALIAS` | key alias |
   | `PAGEKIN_KEY_PASSWORD` | key 密码（PKCS12 必须与 store 密码相同；不同密码请用 JKS） |

   workflow 在 `Prepare release signing keystore (optional)` 步骤把 base64 解码到 `$RUNNER_TEMP/pagekin-release.jks` 并写入 `GITHUB_ENV` 的 `PAGEKIN_KEYSTORE_FILE/PAGEKIN_KEYSTORE_PASSWORD/PAGEKIN_KEY_ALIAS/PAGEKIN_KEY_PASSWORD`；密钥内容不打印、不进仓库、不传 artifact。签名 secrets 只给 1–3 个会直接失败（`::error::签名 secrets 不完整`）；一个都没有则 `::warning` 并回退 debug 签名（仅 CI 验证用途）。

4. Workflow 触发：`push` 到 `master/main/android/**`、`pull_request` 到 `master/main`、`workflow_dispatch`（可选 `upstream_mode=fast|full`、`skip_android`）。**只有 push tag `v*` 时 `release` job 才运行**；其余情况只构建并上传 artifacts，不创建 Release。`concurrency.cancel-in-progress` 对 tag 运行关闭（避免 Release 创建被取消），其余运行取消旧运行。顶层 `permissions: contents: read`，仅 `release` job 提权 `contents: write`。
5. **供应链 pin（2026-12-18 经 GitHub API 核对 tag→commit；全部 `uses:` 均为 40 位 SHA，详见 `RELEASE_CHECKLIST.md` §9）**：
   `actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683`（v4.2.2，上游同款）、`actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020`（v4，上游同款）、`actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02`（v4，上游同款）、`actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093`（v4.3.0）、`pnpm/action-setup@a7487c7e89a18df4991f7f222e4898a00d66ddda`（v4，上游同款）、`actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830`（v4.3.0）、`actions/setup-java@cf277c60eb25467037889841efdb72551f06f6c3`（v4）、`android-actions/setup-android@9fc6c4e9069bf8d3d10b2204b1fb8f6ef7065407`（v3）。
6. Jobs：

   | Job | Runner / 工具 | 内容 |
   | --- | --- | --- |
   | `host-tests` | ubuntu-latest, Node 24.5.0（npm cache） | `node 安卓移植/ci/host-tests.mjs`（脚本自动 `npm ci` 缺依赖的 4 个子包并用子包 esbuild/tsc 回退），上传 summary + logs artifact |
   | `upstream-checks` | ubuntu-latest, Node 24.5.0, pnpm 11.11.0（pnpm cache）、Playwright Chromium cache | `pnpm install --ignore-scripts --frozen-lockfile` → `pnpm exec playwright install --with-deps chromium` → **解析 `chromium.executablePath()` 写入 `AI_NOVEL_VITEST_CHROMIUM`**（失败则 warning 并回退脚本自动探测）→ `node 安卓移植/ci/upstream-tests.mjs --mode <fast|full> --no-install`，上传 summary + logs |
   | `android-build`（matrix ×4） | ubuntu-latest, Node 24.5.0, Temurin JDK 21, `android-actions/setup-android`（pin SHA）+ `sdkmanager` 安装 `platforms;android-37.0` / `build-tools;37.0.0` / `platform-tools` / `ndk;28.2.13676358` / `cmake;3.22.1`，Gradle cache | 构建前 `rm -rf 安卓移植/ci/out`。matrix：① `x86_64-debug-github`（`--debug --abi x86_64`，不传 `--sign`，仅模拟器验证）② `github-arm64-release-modern` ③ `github-arm64-release-legacy`（legacy + `--release-asset`，即 `pagekin-android-arm64-<ver>.apk`）④ `play-arm64-release-legacy`（play 渠道）。每项 `npm ci --ignore-scripts` → 签名准备（secrets 仅该步）→ `android-build.mjs --sync --release\|--debug ...` → 上传 `安卓移植/ci/out/` artifacts（含 `unpublished/` 隔离产物，`if: always()`） |
   | `release` | ubuntu-latest, `permissions: contents: write`，需 `host-tests`+`upstream-checks`+`android-build` 全绿，timeout 20 分钟 | 仅 `refs/tags/v*`。下载 artifacts → 校验 manifest：`status=passed`、`buildType=release`、github/arm64/legacy、`--release-asset`、`signing.mode=release-keystore`、`signing.publishable=true`、`publishableReasons` 为空、`isDebugCertificate=false`、zipalign/badging passed、含 `REQUEST_INSTALL_PACKAGES`、非占位 `1.0/1`、产物未隔离、资产名 `pagekin-android-arm64-<versionName>.apk`、tag == `v<versionName>` → `sha256sum -c` → 安装 JDK 21 + setup-android + `build-tools;37.0.0` 后**独立复核 APK**（aapt2 badging：包名/版本/minSdk 26/targetSdk 37/仅 arm64-v8a/非 debuggable/恰好 7 项权限；apksigner：v2 + 非 Android Debug DN + 证书 SHA-256 与 manifest 一致；unzip：`assets/public/{LICENSE,NOTICES.md,PRIVACY.md,SOURCE_OFFER.md,licenses/*,assets/index-*.js,nodejs/pagekin-host.mjs,bridge-shim.js}` 存在、无旧原型 `app.js/core.js/screens.js/styles.css`、`LICENSE` 为 GPL-3.0 文本、`NOTICES.md` 含 GPL-3.0）→ `release-notes.mjs` 生成说明 → `gh release create <tag> <apk> <apk>.sha256 --notes-file ... --verify-tag [--prerelease]`（tag 含 `-rc/-beta/-alpha/-pre` 自动标 prerelease；已有同名 Release 则报错不覆盖） |

7. 说明与限制：
   - **发布前必须**：① 先改版本号：`node 安卓移植/ci/prepare-release.mjs --dry-run --version <ver> --code <code>` 预览 → 去掉 `--dry-run` 执行（校验非占位且 `versionCode` 严格递增，否则 `publishable=false` 且 release job 拒绝）；② 合规文档入包：`prepare-release.mjs` 会复制 `LICENSE/NOTICES.md/PRIVACY.md/SOURCE_OFFER.md/licenses/**` 到 `app/www` 并在 `assets/public` 存在时同步；若重新部署上游 dist，`deploy-upstream-www.mjs`（已改造）会保留并自动重新复制这些文档；最终由 `--sync`/`cap sync android` 进入 APK（缺文档时 release job 包内容断言失败）；③ 关闭 P4-11 阻断项（H-01~H-03、M-01~M-07 等，见 `RELEASE_CHECKLIST.md` §8.3/§11）。
   - **构建后 `publishable=true` 条件（P4-12 收紧，缺一不可）**：`--release` + `--sign` 且四个 `PAGEKIN_KEYSTORE_*` 齐全（`signing.mode=release-keystore`，apksigner 校验通过且证书非 Android Debug）+ zipalign/badging 通过且非 debuggable + **非占位版本 `1.0/1`**（即已运行 `prepare-release.mjs`）+ 包内含合规文档（`LICENSE`/`NOTICES.md`/`PRIVACY.md`/`SOURCE_OFFER.md`/`licenses/**`，由 `prepare-release.mjs` 或 `deploy-upstream-www.mjs` 提供）+ 无校验错误。不满足时 release 产物隔离到 `ci/out/unpublished/*.UNPUBLISHED.apk`。
   - **许可字段（P4-13 已统一）**：上游根 `package.json`、`安卓移植/app/package.json`、`host/{sqlite,electron-shim,knowledge,llm,entry,archive,webdav,import}/package.json` 共 10 个文件的 `license` 已为 `"GPL-3.0-only"`（原为缺失或 `UNLICENSED`）；`app/www/nodejs/package.json` 不在本次范围（未改）。`release-docs/NOTICES.md` §1「许可字段一致性」与 §4 第 2 项仍为旧表述（未改 P4-12 交付正文，待主 Agent 同步）。
   - Play 正式上架需要 AAB（`bundleRelease`）与 Play Console 上传；当前流水线只构建并校验 Play 渠道 APK（无 `REQUEST_INSTALL_PACKAGES`、`UPDATE_CHANNEL=play`），AAB/上传 SOP 与 Data safety/FGS 草稿见 `RELEASE_CHECKLIST.md` §4.2（`android-build.mjs` 尚无 `--aab`）。
   - `release` job 依赖全部前置 job（含 4 个 android matrix 与 upstream browser 批次），tag 发布耗时较长；只测试构建可用 `workflow_dispatch`（非 tag，不会触发 release）。
   - `android-actions/setup-android` 每次安装 NDK/CMake 体积较大（首次约数分钟），Gradle 缓存（`~/.gradle/caches` 含 nodejs-mobile 压缩包）可显著缩短后续构建；未缓存 Android SDK 目录。
   - 不要在未更新 `versionName/versionCode` 时打 `v*` tag：`release` job 会以占位版本/与 `build.gradle` 的 `versionName` 不一致为由失败。
   - **未在真实 GitHub runner 实跑**：本地仅做 PyYAML 解析、`bash -n`、内嵌 Node 校验脚本语法与 mock manifest 校验（见 §5）。

## 5. 本地验证摘要（2026-12-18，Windows 11 + Node v26.13.0 + JDK 21 + SDK build-tools 37.0.0）

- `host-tests.mjs`：**5/5 包通过，282/282 测试 + 56/56 smoke 检查**，总耗时约 25.8s（sqlite 65/739ms、electron-shim 91/1.73s、entry 53 + smoke 48/4.13s、llm 35 + smoke 8/9.83s、knowledge 38/9.39s）。详见 `安卓移植/验收/P4-7_CI与发布流水线_记录.md`。
- `upstream-tests.mjs --mode fast`：**通过**，总 51.7s——tsc 25.2s clean；node 13/13 文件 106/106 通过（5.0s）；browser 11/11 文件 96/96 通过（21.3s，本机自动使用系统 Edge：`AI_NOVEL_VITEST_CHROMIUM=C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`）。`--mode full` 未在本地运行。
- `android-build.mjs --debug --abi x86_64 --channel github`：**通过**，20.6s。产物 `out/pagekin-android-x86_64-github-1.0-debug.apk` = 145,046,802 B（138.33 MiB），SHA-256 `d699fc94…b4509d`，zipalign PASS，apksigner `CN=Android Debug`（debug 证书），badging 权限 7 项含 `REQUEST_INSTALL_PACKAGES`、native-code `x86_64`、minSdk 26 / targetSdk 37。
- `android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset`（未给签名变量，回退 debug 签名）：**通过**，33.5s。产物 `out/pagekin-android-arm64-1.0.apk` = 51,144,758 B（48.78 MiB），SHA-256 `2c88204d…efd70d`，zipalign PASS，`signing.mode="debug-fallback"`、`publishable=false`，权限 7 项、native-code `arm64-v8a`。该文件仅作本地验证，**不可发布**；manifest 见 `out/android-build-manifest.json` 与 `out/manifests/`。
- 临时目录签名自测（`--out D:\Temp\opencode\ci-selftest-out`，临时自签 JKS，不入库）：`--sign` github arm64 legacy release → 14.2s，`signing.mode="release-keystore"`、`publishable=true`、apksigner `CN=Pagekin CI Selftest, O=Pagekin Test, C=CN`（v2=true，非 debug 证书）；同一 keystore 构建 `--channel play --release --legacy-packaging --sign` → 23.4s，权限 **6 项且无 `REQUEST_INSTALL_PACKAGES`**，Gradle 标记 `update channel = play ... REQUEST_INSTALL_PACKAGES removed`。`release-notes.mjs` 用该 manifest 生成说明成功。
- 错误路径：`--sign` 缺变量/不完整、`--sign --debug`、`--release-asset` 配 play 或 x86_64、非法 channel/abi/asset-name、`host-tests --only nope`、`upstream-tests --mode slow` 均按预期非零（exit 2）并给出明确报错。
- workflow（P4-7 模板快照；P4-12 修订后的 4 matrix / 15 个 `run` 块验证见 §5.1）：PyYAML 6.0.4 解析通过（4 jobs、3 matrix、release 权限 `contents: write`、无 tab）；11 个 `run` 块全部通过 `bash -n`；本地模拟签名准备步骤（all/none/partial）与 release 校验脚本（signed 通过 / debug-fallback 拒绝 / tag 不匹配拒绝）均符合预期。**未在 GitHub runner 实际运行**。

### 5.1 P4-12 收尾更新与验证（2026-12-18，未重跑完整 Gradle 构建）

- `release-notes.mjs`：P4-12 初版修正 M-12/T2 文案为手动下载流程；随后 **P2-12/T2 并行接入** `update-adapter.ts`（注册 6 个 `update:*` 通道）、`bridge-shim.js` `host:update-request` 桥与 `PagekinPlatformPlugin` fail-closed 后，将更新段落改写为「应用内 设置 → 关于 → 检查更新（强制 SHA-256、缺失 fail-closed、安装前包名/签名校验）+ 手动从 Release 页下载 APK + `.sha256` 校验安装」双路径，并在已知限制注明 Play 渠道由商店托管。P4-12 保留/合并该文案（并发写入以最终文件为准），并补充：`GPL-3.0-only` 与包内 `LICENSE/NOTICES.md/licenses/PRIVACY.md/SOURCE_OFFER.md` 说明、源码链接、对 `publishable!=true` manifest 的顶部警告。用 P4-7 manifest 与 mock 正式签名 manifest 各生成一次说明核对通过，`--help` exit 0 / 无参数 exit 2。
- `android-build.mjs`：新增 `isPlaceholder`（`1.0`/`1` 禁止 publishable）、`publishable` 收紧（apksigner verified + 非 debug 证书 + zipalign passed + badging passed + 非 debuggable + 非占位版本 + 无 errors）、`publishableReasons`、release 不可发布产物隔离到 `out/unpublished/<assetBase>.UNPUBLISHED.apk`、`--release-asset` 与 `--asset-name` 互斥、自定义名禁止冒充 `*android*arm64*.apk`、versionName/versionCode 安全校验。因 P2-12 正占用构建目录与 MEmu，**未重跑完整 Gradle 构建**；仅做 `node --check`、`--help`、多个 `--dry-run` 与参数错误路径（exit 2）验证，全部符合预期（`--release --dry-run` 显示 `isPlaceholder:true`、`willIsolateUnpublishedRelease:true`）。
- 旧 `ci/out` 产物：P4-7 的 2 个 APK + `.sha256`、`android-build-manifest.json`、`manifests/*.json` 已原样移动到 `ci/out/unpublished/`（未删除，详见该目录 `README.md`）；`ci/out/` 根目录只剩测试 summary 与 logs。
- workflow：更新模板并复制到 `.github/workflows/android-ci.yml`（字节一致）；PyYAML 6.0.4 解析通过（4 jobs、matrix ×4、全部 `uses:` 为 40 位 SHA、顶层 `contents: read`、仅 release `contents: write`、无 tab）；15 个 `run` 块全部通过 Git Bash `bash -n`；内嵌 release manifest 校验 Node 脚本 `node --check` 通过，并用 mock manifest 验证 8 种场景（正式签名通过；tag 不匹配/debug 回退/占位版本/已隔离产物/资产名不符/非 `--release-asset` 均拒绝）。
- release-docs：新增 `安卓移植/release-docs/`（`LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`RELEASE_NOTES_TEMPLATE.md`、`README.md`、`licenses/` 8 份许可原文）；**尚未复制进 `app/www`/APK**（P4-12 不修改 `app/`、`app/www`，由主 Agent 按 `release-docs/README.md` §3 处理，并需改造 `deploy-upstream-www.mjs` 防止重新部署清掉文档）。
- 未在 GitHub Actions runner 实跑；未更新 `build.gradle` 版本号（仍 `1.0`/`1`）；未改 `app/`、`host/`、上游 `src/`/`electron/`、`app/www`；未使用模拟器/真机/adb。

### 5.2 P4-13 发布准备脚本与许可字段（2026-12-18，未运行 Gradle / deploy / 写入模式）

- `ci/prepare-release.mjs` 新增：`node --check` 通过；仓库 `--dry-run --version 1.5.6-android.1 --code 1050601` exit 0，输出 build.gradle 第 93/94 行 diff（`versionCode 1 -> 1050601`、`versionName "1.0" -> "1.5.6-android.1"`）与 `app/www`、`assets/public` 各 12 个合规文档（215,655 B）待复制清单，且 `build.gradle`/`app/www`/`assets/public`/`release-docs` 哈希前后不变。
- 临时镜像副本 `D:\Temp\opencode\p4-13-selftest` 实跑写入：仅 `build.gradle` 第 93/94 行变化（165 行不变），两目标各 12 个文档（共 24 个）字节哈希与 `release-docs` 一致，哨兵文件 `www/index.html`、`assets/public/keep-me.txt` 未动；二次运行 exit 0「无变化」且 `build.gradle`/文档哈希与 mtime 均不变；缺参数/占位 `1.0`/`1`/非法格式/`versionCode` 0、-1、非数字、前导零、非递增等 17 组用例全部 exit 2 且有明确报错、不写文件；`assets/public` 不存在的临时副本仅复制到 `app/www` 并提示跳过。
- `app/tools/deploy-upstream-www.mjs`：`node --check` 通过；`PRESERVE` 与 `must` 已含合规文档，清理前校验 `release-docs` 源（含 `licenses/nodejs-mobile-LICENSE.txt`），部署后复制并输出 `complianceFiles/complianceBytes/complianceDocs`；**未实际运行**（避免清空 `app/www`）。
- `license` 字段：`GPL-3.0-only` 已写入上游根 `package.json`、`安卓移植/app/package.json`、`host/{sqlite,electron-shim,knowledge,llm,entry,archive,webdav,import}/package.json`（10 个；`app/` 与 `host/import` 的 UTF-8 BOM 保留），`JSON.parse`（去 BOM 后）全部通过；`app/www/nodejs/package.json` 不在允许范围未改；详见 `验收/P4-13_发布准备脚本_记录.md`。
