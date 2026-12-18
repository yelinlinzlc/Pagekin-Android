# 书童 Pagekin · P4-7 前置：安卓 CI 构建/测试/签名/发布流水线记录

> 结论：**P4-7 交付完成**——新增 `安卓移植/ci/`（3 个 Node 主脚本 + 发布说明生成器 + 通用库 + 3 个 PowerShell 包装 + GitHub Actions 模板 + README + RELEASE_CHECKLIST），未改 `app/`、`host/`、`poc/`、上游 `src/`/`electron/`。本地实测：**宿主测试 5/5 包、282/282 测试 + 56/56 smoke 全绿（25.8s）**；**上游 fast 检查全绿（51.7s：tsc clean、node 13/13 文件 106/106、browser 11/11 文件 96/96）**；**Android debug x86_64 构建通过（145,046,802 B，zipalign PASS）**；**release arm64 legacy 回退签名构建通过（51,144,758 B / 48.78 MiB，publishable=false）**；临时目录自签 JKS 验证 `--sign` 正式签名路径（github 7 权限、play 6 权限无 `REQUEST_INSTALL_PACKAGES`，publishable=true）。**未在 GitHub runner 实际运行、未联网推送、未接 Play AAB/上传、未在 arm64 真机验收。**
> 测试日期：2026-12-18（本地 08:10–08:47；结果 JSON 内 UTC 2026-12-18T00:30Z–00:41Z）
> 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\`（仓库根 = `Pagekin\`）

---

## 1. 交付文件清单（全部在 `安卓移植\ci\` + 本报告）

| 文件 | 大小 | 说明 |
| --- | ---: | --- |
| `安卓移植\ci\lib\common.mjs` | 7,747 B | 公共库：子进程运行（流式回显+日志）、npm/npx CLI 定位（`node <cli.js>` 规避 Windows `npm.ps1` 执行策略）、Node test / Vitest 汇总解析、SHA-256、参数解析 |
| `安卓移植\ci\host-tests.mjs` | 12,786 B | 宿主持久层测试汇总（sqlite / electron-shim / entry / llm / knowledge），输出 `ci/out/host-tests-summary.json` |
| `安卓移植\ci\upstream-tests.mjs` | 15,140 B | 上游 `tsc --noEmit` + vitest node/browser 批次（fast/full），pnpm 11 自动回退 `npx --yes pnpm@11.11.0`，输出 `ci/out/upstream-tests-summary.json` |
| `安卓移植\ci\android-build.mjs` | 30,905 B | Android 构建脚本：可选 `cap sync` → Gradle → 复制 APK + `.sha256` → zipalign/apksigner/aapt2 检查 → manifest |
| `安卓移植\ci\release-notes.mjs` | 4,668 B | 从 manifest 生成 GitHub Release 说明（版本/渠道/签名/大小/SHA-256/校验/安装/GPL 源码链接） |
| `安卓移植\ci\workflows\android-ci.yml` | 14,147 B | GitHub Actions 模板（4 jobs：`host-tests` / `upstream-checks` / `android-build`×3 matrix / `release`） |
| `安卓移植\ci\README.md` | ~17 KB | 文件清单、前置工具链、脚本用法/参数、workflow 启用/secrets、本地验证摘要 |
| `安卓移植\ci\RELEASE_CHECKLIST.md` | ~16 KB | 版本号规则、签名 secrets、arm64 modern vs legacy、Play 渠道、GPL-3.0、回滚/灰度、资产命名、验证/adb 验收 |
| `安卓移植\ci\android-build.ps1` / `host-tests.ps1` / `upstream-tests.ps1` | 0.4–0.8 KB | Windows 本地包装，转发参数到对应 `.mjs` |
| `安卓移植\ci\out\` | 产物 | 本地验证产物：summary JSON、logs、2 个 APK + `.sha256`、`android-build-manifest.json`、`manifests\*.json`（不删除，详见 §4） |
| `安卓移植\验收\P4-7_CI与发布流水线_记录.md` | 本文件 | 验收记录 |

边界：未修改 `app\` 源文件（Gradle 构建仅重写 `app\android\app\build\` 中间产物/输出）、未改 `host\`、`poc\`、上游 `src\`/`electron\`、`.github\`。`app\build-output\` 既有文件全部未触碰（时间戳保持 05:43–07:44）。

---

## 2. 脚本用法与参数（摘要在 README，完整见 `安卓移植\ci\README.md`）

### 2.1 `host-tests.mjs`

```bash
node 安卓移植/ci/host-tests.mjs [--out <file>] [--no-install] [--only sqlite,entry] [--verbose]
```

| 包 | 步骤（与各包 package.json 等价） | 依赖 / 回退 |
| --- | --- | --- |
| `sqlite` | `node scripts/build.mjs` → `node --test` | esbuild：根 `node_modules` → `ESBUILD_PATH` → `host/llm/node_modules/esbuild` 自动回退 |
| `electron-shim` | `npm test`（内部 build + smoke + tsc --noEmit + `node --test`） | 仅 `@types/node` 由 `npm ci` 安装；esbuild/tsc 由 `ESBUILD_PATH`/`TSC_PATH` 回退 `host/llm/node_modules` |
| `entry` | `node scripts/build.mjs` → `node --test test/` → `node dist/pagekin-host.mjs --smoke` | build 自动写 `node_modules/{better-sqlite3,electron}` 转发 shim；smoke 解析 JSON `checks` 48 项 |
| `llm` | `npm test`（build + `node --test test/` + `node scripts/smoke.mjs`） | 同时解析 node test 汇总与 `smoke 8/8` |
| `knowledge` | `npm test`（build + build-compat + `node --expose-gc --test "test/*.test.mjs"`） | 含 20k chunks 基准 |

- 缺 `node_modules` 且有 `package-lock.json` 时默认执行 `npm ci --ignore-scripts --no-audit --no-fund`（`--no-install` 关闭）。
- 每步记录 exitCode/耗时/日志；解析 `tests/pass/fail` 与 smoke；某包失败后跳过该包后续步骤、其余包继续，最终 exit 1；输出 `out/host-tests-summary.json`、日志 `out/logs/<pkg>-<step>.log`。

### 2.2 `upstream-tests.mjs`

```bash
node 安卓移植/ci/upstream-tests.mjs [--mode fast|full] [--out <file>] [--no-install] [--only typecheck,node,browser] [--verbose]
```

- `fast`（默认）：
  - `typecheck`：`pnpm exec tsc --noEmit`
  - `node`：13 个文件（`editor/mobile` ×3、`MobileStageNav`、`model-settings-contract` / `reasoning-policy-settings` / `settings-branding`、4 个 `editor` stores、2 个 `editor` services）
  - `browser`：11 个 `.browser.tsx`（`mobile-stage-nav`、`MobileSheet`、`stage-shell-mobile`、`settings-mobile`、`mobile-library`、`library`、`mobile-editor-components`、`MobileCodeMirrorEditor`、`mobile-chapter-editor`、`mobile-review`、`mobile-annotation`）
- `full`：`tsc --noEmit` + 全部 node 单测（`vitest run`）+ 全部 browser 单测（`vitest run --config vitest.browser.config.ts`）。
- pnpm 解析：`PAGEKIN_PNPM` → PATH 上 `pnpm --version` 为 11.x → 否则 `npx --yes pnpm@11.11.0`（本机全局 pnpm 9.15.9 不兼容 pnpm 11 workspace 格式，自动回退 npx，日志确认 `pnpm.version=11.11.0, source=npx-fallback`）。
- 根 `node_modules` 缺失时默认 `pnpm install --ignore-scripts --frozen-lockfile`（`--no-install` 关闭）。
- browser 可执行文件：若 `AI_NOVEL_VITEST_CHROMIUM` 未设且无 Playwright chromium 缓存，自动探测本机 Edge/Chrome 并设置该变量（本机使用 `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`，记录在 summary `browser.source="auto-detected-local-browser"`）；CI 会先装 Playwright chromium，不会触发本机回退。
- 输出 `out/upstream-tests-summary.json`（每步 exitCode/耗时/vitest `Test Files`/`Tests` 解析/日志相对路径）与 `out/logs/upstream-<step>.log`。

### 2.3 `android-build.mjs`

```bash
node 安卓移植/ci/android-build.mjs [选项]
```

| 选项 | 说明 |
| --- | --- |
| `--channel github\|play` | 默认 github；传 `-PpagekinChannel=<ch>`。play 构建后 aapt2 断言无 `REQUEST_INSTALL_PACKAGES`，否则失败 |
| `--abi arm64-v8a\|x86_64\|all\|a,b` | 默认 `arm64-v8a`；`all` 不传 `-PpagekinAbi`（Capacitor 默认 `arm64-v8a,armeabi-v7a,x86_64`）；badging 校验 native-code 与期望一致 |
| `--legacy-packaging` | `-PpagekinLegacyNativePackaging=true`（`.so` deflate，`extractNativeLibs=true`） |
| `--release` / `--debug` | 默认 release（`assembleRelease`，R8+shrinkResources）；debug → `assembleDebug` |
| `--sign` | 要求 `PAGEKIN_KEYSTORE_FILE/PAGEKIN_KEYSTORE_PASSWORD/PAGEKIN_KEY_ALIAS/PAGEKIN_KEY_PASSWORD` 四项环境变量全且文件存在（仅 `--release`）；缺失/部分 → exit 2 明确报错；构建后 apksigner 断言非 Android Debug 证书 |
| （不传 `--sign`） | 四项全无 → release 回退 debug 签名，manifest `signing.mode="debug-fallback"`、`publishable=false` + warning；部分提供 → 报错（与 Gradle 一致） |
| `--sync` | 构建前在 `app\` 执行 `npx cap sync android`（默认跳过；CI 显式传 `--sync`） |
| `--release-asset` | 输出名 `pagekin-android-arm64-<versionName>.apk` + `.sha256`（仅 release+github+arm64-v8a） |
| `--asset-name <file.apk>` / `--out <dir>` | 自定义输出文件名（纯 basename）/ 输出目录（默认 `ci/out`） |
| `--no-zipalign` / `--dry-run` / `--help` | 跳过 zipalign / 只打印计划 / 帮助 |

流程：读取 `app\android\app\build.gradle` 的 `applicationId/versionName/versionCode` → 自动探测 JDK 21（`JAVA_HOME` → `D:\Tools\jdk21` → 常见目录）与 Android SDK（`ANDROID_HOME` → `D:\android-sdk`）→ 可选 cap sync → Gradle（Windows `gradlew.bat`，Linux `sh gradlew`；stdout 流式回显并写 `out/logs/<asset>.gradle.log`，提取 `[pagekin]` 标记行）→ 复制 APK 到 `out/<asset>.apk` 并写 `<sha256>  <file>` 格式 `.sha256`（不触碰 `app\build-output\`）→ `zipalign -c -P 16 -v 4`（失败→构建失败；缺失→warning+skipped）→ `apksigner verify --verbose --print-certs`（解析 v1/v2/v3、证书 DN/SHA-256、`isDebugCertificate`，兼容旧 `Signer #1` 与新 `V2 Signer:` 输出格式）→ `aapt2 dump badging`（包名/版本/ABI/权限，`minSdkVersion`/`sdkVersion` 均解析）→ 写 `out/android-build-manifest.json` 与 `out/manifests/<assetBase>.json`（失败也写并 exit 1）。

---

## 3. 本地运行结果

环境：Windows 11、Node **v26.13.0**（宿主/上游测试；CI 固定 24.5.0）、JDK **21.0.12.1**（`D:\Tools\jdk21`，由脚本自动探测）、Android SDK `D:\android-sdk`（build-tools `37.0.0`、platforms `android-37.0`）、全局 pnpm 9.15.9（脚本回退 npx pnpm 11.11.0）。

### 3.1 `host-tests.mjs`（最终重跑：2026-12-18T00:40:55Z，总 25.8s）

| 包 | 结果 | 耗时 | 测试 / smoke | 步骤耗时 |
| --- | --- | ---: | --- | --- |
| `sqlite` | PASS | 739 ms | **65 / 65** tests | build 134ms → test 603ms |
| `electron-shim` | PASS | 1.73 s | **91 / 91** tests（内部含 smoke 构建 + tsc） | test 1731ms |
| `entry` | PASS | 4.13 s | **53 / 53** tests + **smoke 48 / 48 checks**（JSON `ok:true`） | build 388ms → test 2739ms → smoke 1002ms |
| `llm` | PASS | 9.83 s | **35 / 35** tests + **smoke 8 / 8** | test 9826ms |
| `knowledge` | PASS | 9.39 s | **38 / 38** tests（含 20k chunks 基准） | test 9389ms |
| **合计** | **5/5 包 PASS** | **25.8 s** | **282 / 282 tests，56 / 56 smoke checks，0 fail** | exit code 0 |

- 产物：`安卓移植\ci\out\host-tests-summary.json`（6,086 B；含每包 `durationMs/tests/smoke/steps/log` 与 `totals`）；日志 `out\logs\{sqlite-build,sqlite-test,electron-shim-test,entry-build,entry-test,entry-smoke,llm-test,knowledge-test}.log`。
- 工具路径回退记录：本机根 `node_modules` 存在，`ESBUILD_PATH=node_modules/esbuild`、`TSC_PATH=node_modules/typescript/bin/tsc`；CI 无根 `node_modules` 时会自动指向 `host/llm/node_modules/*`。
- 说明：验证期间另一并行任务在改 `host/entry`（08:15–08:28 新增通道，`channels.total` 186→255），08:20 曾出现一次 5 个 entry 测试失败（255!==186），其更新完成后 08:28 起恢复 53/53 全绿；本轮未改 `host/` 任何文件。

### 3.2 `upstream-tests.mjs --mode fast`（最终重跑：2026-12-18T00:38:15Z，总 51.7s）

| 步骤 | 结果 | 耗时 | 数字 |
| --- | --- | ---: | --- |
| `typecheck` | PASS | 25.2 s | `tsc --noEmit` clean（TS 6.0.2） |
| `node` | PASS | 4.98 s | Test Files **13 / 13 passed**，Tests **106 / 106 passed**（vitest 4.1.12） |
| `browser` | PASS | 21.3 s | Test Files **11 / 11 passed**，Tests **96 / 96 passed**；本机 Edge 作为 `AI_NOVEL_VITEST_CHROMIUM`（Playwright 1.59.1 无 chromium 缓存时自动探测） |
| **合计** | **PASS** | **51.7 s** | exit code 0 |

- 产物：`安卓移植\ci\out\upstream-tests-summary.json`（6,033 B；`pnpm:{version:"11.11.0",source:"npx-fallback"}`、tools 版本、browser 来源、每步汇总）；日志 `out\logs\upstream-{typecheck,node,browser}.log`。
- 说明：验证期间上游并行的移动化样式修改（`src/styles/mobile-architecture.css` 08:22–08:25 被引用但尚未创建）导致 08:27 首轮 browser 6 个文件 `Failed to resolve import ... mobile-architecture.css`；该文件出现后 08:38 重跑 11/11 全绿。与脚本无关。`--mode full` 未在本地运行（预计全部 node + 全部 browser 串行耗时长，CI 可通过 `workflow_dispatch` 的 `upstream_mode=full` 触发）。`vitest.guards.config.ts` 未纳入（本机单独运行时 3 个 guard 用例失败、耗时 ~58s，疑似依赖 git/路径环境）。

### 3.3 `android-build.mjs`：debug + x86_64（最终重跑 2026-12-18T00:30:08Z）

命令：`node 安卓移植/ci/android-build.mjs --debug --abi x86_64 --channel github`（未传 `--sync`）

| 项 | 结果 |
| --- | --- |
| Gradle | `assembleDebug -PpagekinChannel=github -PpagekinAbi=x86_64 --console=plain`，BUILD SUCCESSFUL；总耗时 20.6s |
| 产物 | `安卓移植\ci\out\pagekin-android-x86_64-github-1.0-debug.apk` = **145,046,802 B（138.33 MiB）**；SHA-256 `d699fc943b3712dcc80b0a7742f1a18657750aaefe8b8e6becce78c0ecb4509d`；`.sha256` 同目录 |
| zipalign | `zipalign -c -P 16 -v 4` exit 0 / Verification successful（build-tools 37.0.0） |
| apksigner | verified=true，v2=true、v1/v3=false，DN `C=US, O=Android, CN=Android Debug`，`isDebugCertificate=true`（debug 构建预期），`publishable=false` |
| aapt2 badging | `com.pagekin.shutong` v1.0(1)，minSdk 26 / targetSdk 37 / compileSdk 37，native-code `['x86_64']`，权限 **7 项**（含 `REQUEST_INSTALL_PACKAGES`） |
| manifest | `out\android-build-manifest.json`（后续被 release 构建覆盖为最近一次）与 `out\manifests\pagekin-android-x86_64-github-1.0-debug.json`（6,089 B） |

### 3.4 `android-build.mjs`：release + github + arm64 + legacy（无签名变量 → 回退 debug 签名；2026-12-18T00:36:03Z）

命令：`node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset`

| 项 | 结果 |
| --- | --- |
| Gradle | `assembleRelease -PpagekinChannel=github -PpagekinAbi=arm64-v8a -PpagekinLegacyNativePackaging=true --console=plain`，BUILD SUCCESSFUL；总耗时 33.5s（首次 R8 release 增量） |
| 产物 | `安卓移植\ci\out\pagekin-android-arm64-1.0.apk` = **51,144,758 B（48.78 MiB）**；SHA-256 `2c88204d7313e88937cdf653b278c43e03840478c7590c7485c156c214efd70d`；`pagekin-android-arm64-1.0.apk.sha256` 96 B |
| 签名 | `signing.mode="debug-fallback"`，证书 `CN=Android Debug`（SHA-256 `433dfe8c…871c79`，v2=true），`publishable=false`，warning 明确标注禁止发布 |
| Gradle 标记 | `[pagekin] update channel = github (...)`、`[pagekin] release signing = FALLBACK debug signing (no PAGEKIN_KEYSTORE_* provided)`、`[pagekin] test WebView debugging overlay = off` |
| 校验 | zipalign PASS；badging v1.0(1)、native-code `['arm64-v8a']`、权限 7 项含 `REQUEST_INSTALL_PACKAGES` |
| manifest | `out\android-build-manifest.json`（6,771 B）+ `out\manifests\pagekin-android-arm64-1.0.json` |

> 注意：`ci\out\pagekin-android-arm64-1.0.apk` 是**回退 debug 签名的本地验证产物**，仅名字符合 release 资产模式，manifest 明示 `publishable=false`，**不可发布**。

### 3.5 临时目录签名 / Play 渠道 / release-notes 自测（`D:\Temp\opencode\ci-selftest-out\`）

临时 JKS：`D:\Temp\opencode\pagekin-ci-selftest.jks`（`CN=Pagekin CI Selftest, O=Pagekin Test, C=CN`，dummy 密码，不入库）；`PAGEKIN_KEYSTORE_FILE/PAGEKIN_KEYSTORE_PASSWORD/PAGEKIN_KEY_ALIAS/PAGEKIN_KEY_PASSWORD` 仅在当前进程 env 设置。

| 构建 | 结果 | 耗时 | 产物 / 关键数字 |
| --- | --- | ---: | --- |
| `--release --channel github --abi arm64-v8a --legacy-packaging --release-asset --sign --out D:\Temp\opencode\ci-selftest-out` | **PASS** | 14.2 s | `pagekin-android-arm64-1.0.apk` 51,144,758 B / 48.78 MiB，SHA-256 `1b319005…03777b`；`signing.mode="release-keystore"`，`publishable=true`，`isDebugCertificate=false`，证书 DN `CN=Pagekin CI Selftest, O=Pagekin Test, C=CN`，SHA-256 `a9f793cb…2fb7f799`（v2=true）；权限 7 项；Gradle 标记 `[pagekin] release signing = PAGEKIN_KEYSTORE (alias=pagekin-selftest, file=pagekin-ci-selftest.jks)` |
| 同一 keystore `--release --channel play --abi arm64-v8a --legacy-packaging --sign --out ...` | **PASS** | 23.4 s | `pagekin-android-arm64-play-1.0-release-legacy.apk` 51,144,710 B / 48.78 MiB，SHA-256 `bcc0b1bf…f870293`；`signing.mode="release-keystore"`、`publishable=true`；权限 **6 项**（INTERNET、FOREGROUND_SERVICE、FOREGROUND_SERVICE_DATA_SYNC、POST_NOTIFICATIONS、WAKE_LOCK、`com.pagekin.shutong.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`），**无 `REQUEST_INSTALL_PACKAGES`**；Gradle 标记 `[pagekin] update channel = play (store-managed; REQUEST_INSTALL_PACKAGES removed from merged manifest)` |
| `node 安卓移植/ci/release-notes.mjs <manifest> <dir> <out.md>` | **PASS** | — | 生成 `D:\Temp\opencode\release-notes-selftest.md`（github 签名 manifest 重生成 10 行核对正确：渠道 github、legacy、正式签名 DN/指纹、大小、SHA-256、zipalign/apksigner/权限校验行） |

### 3.6 错误路径 / dry-run（均按预期）

| 场景 | 结果 |
| --- | --- |
| `--debug --sign --dry-run` | exit 2：`--sign 只能与 --release 一起使用` |
| `--release --sign --dry-run`（无 env） | exit 2：列出缺少的 4 个环境变量 |
| 仅设 `PAGEKIN_KEYSTORE_FILE` + `--release --dry-run` | exit 2：`签名环境变量不完整：已提供 ...，缺少 ...` |
| `--release --channel play ... --release-asset --dry-run` | exit 2：`--release-asset 仅适用于 --release --channel github --abi arm64-v8a` |
| `--release --abi x86_64 --release-asset --dry-run` | exit 2（同上） |
| `--abi mips` / `--channel fdroid` / `--asset-name ..\evil.apk` | 均 exit 2 + 明确报错 |
| `host-tests --only nope` / `upstream-tests --mode slow` / `--only nope` | 均 exit 2 + 可选值提示 |
| debug x86_64 `--dry-run` | exit 0，打印解析后 assetName、版本、signing.mode、gradleArgs、javaHome `D:/Tools/jdk21`、sdkHome、build-tools 37.0.0 |

### 3.7 Workflow 本地校验（`安卓移植\ci\workflows\android-ci.yml`）

| 校验 | 结果 |
| --- | --- |
| PyYAML 6.0.4 解析（UTF-8） | **通过**：4 jobs（`host-tests`、`upstream-checks`、`android-build`、`release`），触发 `push`（branches + tags v*）/`pull_request`/`workflow_dispatch`，matrix 3 项（`github-arm64-release-modern`、`github-arm64-release-legacy`、`play-arm64-release-legacy`），`release` needs 三 job + `permissions: contents: write`，无 tab |
| 11 个 `run` 块 `bash -n`（Git Bash `D:\Software\Git\bin\bash.exe`） | **11/11 通过** |
| 模拟 `Prepare release signing keystore`（Git Bash） | 四项齐全：exit 0、`configured=true`、`GITHUB_ENV` 写入 4 个 `PAGEKIN_*` 键（heredoc）、解码出的 `pagekin-release.jks` 与原文件字节一致、不打印密钥；全空：exit 0、`configured=false` + `::warning::`；仅 1 项：exit 1 + `::error::签名 secrets 不完整（当前 1/4）` |
| 模拟 `Verify signed release artifact and tag` 的 node 校验 | 签名 github manifest + tag `v1.0` → exit 0（输出 `release artifact OK ...` 并写 `release-asset.txt`）；debug-fallback manifest → exit 1（拒绝发布）；tag `v1.0.1` → exit 1（tag 与 versionName 不匹配） |

---

## 4. `ci\out\` 本地验证产物（保留，不删除）

| 产物 | 大小 | 说明 |
| --- | ---: | --- |
| `android-build-manifest.json` / `manifests\pagekin-android-arm64-1.0.json` | 6,771 B | release arm64 legacy（debug-fallback）构建 manifest |
| `manifests\pagekin-android-x86_64-github-1.0-debug.json` | 6,089 B | debug x86_64 构建 manifest |
| `pagekin-android-x86_64-github-1.0-debug.apk` + `.sha256` | 145,046,802 B | debug x86_64 验证 APK |
| `pagekin-android-arm64-1.0.apk` + `.sha256` | 51,144,758 B | release arm64 legacy 回退签名验证 APK（**publishable=false，不可发布**） |
| `host-tests-summary.json` | 6,086 B | 宿主测试最终汇总（5/5 包，282 tests，56 smoke） |
| `upstream-tests-summary.json` | 6,033 B | 上游 fast 汇总（tsc + node 106 + browser 96） |
| `logs\` | 19 个日志 | 各包步骤（6）、upstream 步骤（3）、Gradle 构建/校验（8：两次构建各 4）、sqlite（2）日志 |

仓库外临时文件（均留在 `D:\Temp\opencode\`，未清理）：`pagekin-ci-selftest.jks`、`ci-selftest-out\`（签名自测 github/play APK+manifest+sha256）、`release-notes-selftest.md`、`wf-scripts\`（workflow run 块提取）、`gh-sim\`、`validate_wf.py`、各次运行日志 `*.log`。

---

## 5. Workflow jobs 与 Secrets 说明

模板位置：`安卓移植\ci\workflows\android-ci.yml`；启用：在仓库根 `Pagekin/` 执行 `cp 安卓移植/ci/workflows/android-ci.yml .github/workflows/android-ci.yml`（不改上游 `.github/`）。路径全部相对仓库根 `Pagekin/`（中文目录 UTF-8，ubuntu runner 支持）。

| Job | Runner / 工具链 | 关键步骤 | Artifacts |
| --- | --- | --- | --- |
| `host-tests` | ubuntu-latest；Node 24.5.0（`actions/setup-node@v4`，npm cache 4 个 lockfile） | `node 安卓移植/ci/host-tests.mjs`（自动 `npm ci` 缺依赖子包；esbuild/tsc 回退 `host/llm/node_modules`） | `host-tests-summary`（summary + logs） |
| `upstream-checks` | ubuntu-latest；Node 24.5.0；`pnpm/action-setup@v4`（11.11.0）+ pnpm cache；Playwright 浏览器 cache | `pnpm install --ignore-scripts --frozen-lockfile` → `pnpm exec playwright install --with-deps chromium` → `node 安卓移植/ci/upstream-tests.mjs --mode "$UPSTREAM_MODE" --no-install`（默认 fast，dispatch 可选 full） | `upstream-tests-summary` |
| `android-build`（matrix 3 项） | ubuntu-latest；Node 24.5.0（npm cache `app/package-lock.json`）；`actions/setup-java@v4` temurin 21；`android-actions/setup-android@v3` + `sdkmanager --install platforms;android-37.0 build-tools;37.0.0 platform-tools ndk;28.2.13676358 cmake;3.22.1`；Gradle cache（`~/.gradle/caches`+`wrapper`，key 含 wrapper/build.gradle/variables/gradle.properties） | `npm ci --ignore-scripts`（app）→ 签名准备（可选）→ `node 安卓移植/ci/android-build.mjs --sync --release --channel <ch> --abi arm64-v8a [--legacy-packaging] [--release-asset] [--sign]` → zipalign/apksigner/aapt2 校验在脚本内完成 | `android-github-arm64-release-modern`、`android-github-arm64-release-legacy`、`android-play-arm64-release-legacy`（整个 `安卓移植/ci/out/`） |
| `release` | ubuntu-latest；`permissions: contents: write`；`needs: [host-tests, upstream-checks, android-build]`；仅 `if: startsWith(github.ref, 'refs/tags/v')` | `actions/download-artifact@v4`（`android-*`）→ node 校验 manifest（`status=passed`、github+arm64+legacy、`--release-asset`、`signing.mode=release-keystore`、`publishable=true`、`isDebugCertificate=false`、`tag == v<versionName>`；不满足直接失败）→ `sha256sum -c` → `release-notes.mjs` 生成说明 → `gh release create "$TAG" <apk> <apk>.sha256 --title "Pagekin Android $TAG" --notes-file ... --verify-tag [--prerelease]`（tag 含 `-rc/-beta/-alpha/-pre` 标 prerelease；已有同名 Release 拒绝覆盖） | GitHub Release（APK + `.sha256` + 说明） |

顶层：`on.push`（branches `master/main/android/**` + tags `v*`）、`on.pull_request`（`master/main`）、`on.workflow_dispatch`（`upstream_mode: fast|full`、`skip_android: boolean`）；`permissions: contents: read`（仅 release job 提权）；`concurrency` 按 workflow+PR/ref 取消旧运行；`env: NODE_VERSION=24.5.0, CI=true`。

**Secrets（4 个，缺一不可；全缺则调试回退并拒绝发布）**：

| Secret | 用途 |
| --- | --- |
| `PAGEKIN_KEYSTORE_BASE64` | keystore 文件 base64；workflow 解码到 `$RUNNER_TEMP/pagekin-release.jks`（chmod 600），不打印/不入库/不进 artifact |
| `PAGEKIN_KEYSTORE_PASSWORD` | 写入 `GITHUB_ENV`（heredoc 防特殊字符），对应 `PAGEKIN_KEYSTORE_PASSWORD` |
| `PAGEKIN_KEY_ALIAS` | 对应 `PAGEKIN_KEY_ALIAS` |
| `PAGEKIN_KEY_PASSWORD` | 对应 `PAGEKIN_KEY_PASSWORD`（PKCS12 须等于 store 密码，否则用 JKS） |

- 逻辑：四项全有 → `configured=true` → 构建传 `--sign` → manifest `release-keystore` + 产物证书非 debug → `release` job 可发布；四项全无 → `configured=false` + `::warning::` → 不传 `--sign` → Gradle 回退 debug 签名、manifest `debug-fallback` + `publishable=false` → 仍可上传 artifacts 供检查，但 tag 触发 release 时被校验拒绝；1–3 项 → `::error::` 直接失败。
- job 内不使用 `pull_request_target`/不写 `contents: write`（除 release）；第三方 actions 使用版本 tag（`@v4`/`@v3`），未固定 commit SHA（本仓库既有 workflow 用 SHA；合并上游时可按需 pin）。

---

## 6. 发布说明模板（`RELEASE_CHECKLIST.md`）要点

- **版本号**：`versionName = <上游版本>-android.<构建号>`；`versionCode = 主*1_000_000 + 次*10_000 + 修订*100 + 构建号`；tag `v<versionName>`；当前 `build.gradle` 仍为 `1.0/1` 占位，首次发版前须更新（P4-7 不改 `app/`）。
- **签名**：4 个 secrets 列表、base64 生成方法、PKCS12 密码限制、keystore 离线备份、debug 回退禁发、apksigner 证书核对。
- **包体策略**：arm64 release legacy ~50.4 MB（≤120 MB 达标，推荐发布资产，代价安装解压约 124.5 MB）；modern ~134.5 MB（128.28 MiB，超 120 MB，仅对照/内部）；Play legacy APK；x86_64/debug/全 ABI 不发布；`zipalign -c -P 16` 与 ELF 16 KB 页对齐。
- **Play 渠道**：必须 `-PpagekinChannel=play`、移除 `REQUEST_INSTALL_PACKAGES`（6 项权限）、`storeManaged` 更新、aapt2 断言；明文流量策略；Play Console 数据安全/前台服务/GPL 声明；当前仅出 Play APK，AAB `bundleRelease` + Play Console 上传列为未完成。
- **GPL-3.0/许可**：随仓库 `LICENSE`、同 tag 对应源码链接、第三方 notices（Node/V8/OpenSSL/ICU/libuv、Capacitor、OFL 字体、Apache-2.0）、APK 误打包检查、release 禁 WebView 调试 overlay / `captureScreen` DEBUG_ONLY。
- **流程/灰度/回滚**：tag → CI →（prerelease）内部/封闭公测 2 周 → 正式 latest；Play 10%→50%→100%；APK 不降级（versionCode 单调 + 数据库版本门），停止推进 + hotfix；不删除/覆盖已发布 tag 与资产；发布前备份 APK/`.sha256`/manifest/`mapping.txt`/keystore；发布后 2 周值守。
- **资产命名**：`pagekin-android-arm64-<ver>.apk` + `pagekin-android-arm64-<ver>.apk.sha256`（`<sha256>  <file>` 格式）；不要把 modern/play/x86_64/debug 上传同一 Release。
- **验证步骤**：`sha256sum -c`、`zipalign -c -P 16 -v 4`、`apksigner verify --verbose --print-certs`、`aapt2 dump badging`（包名/版本/minSdk 26/targetSdk 37/ABI/权限 7 vs 6）、`adb install -r` 或 `adb push` + `pm install -r`、启动/桥接 ping/项目/生成取消/重启保数据/更新检查/安装器、升级保留数据、卸载重装、真机矩阵（Android 9 / 13 / 15+ arm64）。

---

## 7. 未验证项

1. **GitHub Actions runner 实际运行**：4 个 job 的路径（中文目录）、`android-actions/setup-android@v3` + sdkmanager 安装 NDK 28.2.13676358/CMake 3.22.1 耗时与磁盘、Gradle/pnpm/Playwright 缓存命中、`--sync`（`npx cap sync android`）在 Linux 上的行为、release job `gh release create` 均未在 GitHub 实际跑过（本地只验证脚本、YAML 解析、bash 语法与关键片段模拟）。
2. **正式签名 secrets**：真实 keystore 未配置/未验证；仅用临时自签 JKS（`D:\Temp\opencode\`）验证了 `--sign`、证书非 debug 断言、Play 6 权限；Workflow 里 base64 解码与 `GITHUB_ENV` 写入仅用 Git Bash 模拟（含特殊字符 dummy 密码），未在 Ubuntu runner 实测。
3. **Play 正式发布链路**：AAB（`bundleRelease`/`-PpagekinChannel=play`）、Play Console 上传、In-App Updates 接入、分阶段发布均未实现/未验证。
4. **上游 full 模式**：`--mode full`（全部 node 单测与全部 `.browser.tsx` 约 130 文件串行）未本地运行；`vitest.guards.config.ts` 未纳入且本机单独运行有 3 个失败（疑似 git/路径环境）。
5. **arm64 真机**：本机仅 x86_64 MEmu 模拟器（未触碰无线真机），未在 arm64 真机安装/启动/升级/验证安装器；release legacy 首次解压耗时与安装占用未实测；App 内更新对新命名资产 `pagekin-android-arm64-<ver>.apk` 的端到端仅在 P1-7 用 mock 名为 `pagekin-android-arm64-99.0.0.apk` 的资产验证过，真实 GitHub Release 链路未跑。
6. **CI 上 Node 24.5.0**：本机为 Node v26.13.0；宿主 engines 要求 >=24.5.0，`node --test` 输出 spec 格式在 24.5 下应一致但未实测；`npm ci` 在干净环境（无本地 node_modules）未实际执行（本机已有 node_modules，脚本跳过安装）。
7. **`--sync` 路径**：本地验证了 `npx cap --version`（9.2.0）可经 `node <npx-cli.js>` 调用，但未实际执行 `cap sync android` 以免改动 `app/android` 生成物；`--sync` 仅在 CI workflow 中启用。
8. **modern arm64 release 本地未用脚本重跑**：P1-9 已实测 134,510,531 B / 128.28 MiB；本轮脚本用 legacy 验证了同一 release 路径（modern 仅差 `-PpagekinLegacyNativePackaging` 不传）。

---

## 8. 踩坑与处理

1. **PowerShell 禁止 `npm.ps1`/`npx.ps1`（ExecutionPolicy）**：本机直接 `npm -v` 报 `PSSecurityException`。脚本用 `node <nodejs>/node_modules/npm/bin/{npm,npx}-cli.js` 直接执行，跨平台且不依赖 shell 策略（Windows `.cmd` 仅 gradlew.bat 走 `shell:true`）。
2. **全局 pnpm 9.15.9 无法读取 pnpm 11 workspace**：`pnpm --version` 在仓库根直接 `ERROR packages field missing or empty`。脚本探测版本，非 11.x 自动回退 `npx --yes pnpm@11.11.0`（日志有 npm warn Unknown project config 噪声，不影响退出码）；CI 用 pnpm/action-setup 11.11.0 直接命中 `path`。
3. **`electron-shim`/`sqlite` 依赖根 `node_modules` 的 esbuild/tsc**：两包 package.json/lock 不带 esbuild/typescript，干净 CI 会缺工具。`host-tests.mjs` 先装含 lockfile 的子包，再把 `ESBUILD_PATH`/`TSC_PATH` 回退指向 `host/llm/node_modules/{esbuild,typescript/bin/tsc}`。
4. **`host/entry` 测试依赖构建顺序**：build 需要 `sqlite/dist` 与 `electron-shim/dist` 先存在，且要写 `node_modules/{better-sqlite3,electron}` 转发 shim；脚本严格按 sqlite → electron-shim → entry 顺序执行并先 build 再 test/smoke。
5. **apksigner 37.0.0 输出格式变化**：证书行为 `V2 Signer: certificate DN:` / `V2 Signer: certificate SHA-256 digest:`，不是旧版 `Signer #1 certificate DN:`；首轮解析为 null，已兼容两种格式。aapt2 37 的 minSdk 行为 `minSdkVersion:'26'`（非 `sdkVersion`），已同时解析。
6. **CI 原生构建依赖 NDK/CMake**：`@capawesome/capacitor-nodejs` 用 CMake 构建 `libcapacitor-nodejs.so` 并下载 nodejs-mobile zip 到 `~/.gradle/caches/capawesome-capacitor-nodejs`；AGP 9.4.1 选用 NDK **28.2.13676358**、CMake **3.22.1**（从本机 `.cxx` 配置确认），已写入 workflow 的 sdkmanager 安装列表。`npm ci --ignore-scripts` 可跳过该插件只针对 iOS 的 postinstall 下载。
7. **workflow 签名准备脚本在 `set -u` 下引用未定义变量**：首次模拟全空/部分 secrets 时若环境变量完全未定义会 `unbound variable` 退出 1，导致“未配置 secrets”分支无法写入 `configured=false`。已改为 `${VAR:-}` + `if` 计数，模拟 all/none/partial 均正确。
8. **并行任务改动工作区**：验证期间另有任务在改 `host/entry`（08:15–08:28）与上游移动化样式（08:22–08:25，曾引用尚不存在的 `mobile-architecture.css`），导致 08:20 host/entry 与 08:27 upstream browser 各失败一次；对方完成后最终重跑全部通过。本任务对 `host/`、`src/` 零修改。
9. **zipalign/apksigner 日志路径**：`relRepo()` 对外部 SDK 路径会生成 `../../../../../android-sdk/...`；manifest 已改为记录 `tool: build-tools/<ver>/<tool>` + 绝对 `toolPath`。
10. **本机无 Playwright chromium**：upstream browser 通过 `AI_NOVEL_VITEST_CHROMIUM` 自动探测系统 Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`），96/96 通过；CI 仍按标准 `pnpm exec playwright install --with-deps chromium`。

---

## 9. 参考

- `安卓移植\03_安卓全量移植主计划.md` §11 发布与运维计划、§12
- `安卓移植\05_安卓技术适配设计.md` §10–§12（权限/更新/许可/CI）
- `安卓移植\验收\P1-7_更新机制_记录.md`（渠道开关/资产筛选/SHA-256/权限）
- `安卓移植\验收\P1-9_发布构建与包体优化_记录.md`（R8、legacy vs modern、签名钩子、zipalign/16KB、包体）
- `安卓移植\验收\P1-平台壳生产化_记录.md`
- `安卓移植\ci\README.md`、`安卓移植\ci\RELEASE_CHECKLIST.md`
