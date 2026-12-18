# 书童 Pagekin Android —— 对应源码提供说明（GPL-3.0）

> 适用：书童 Pagekin Android 独立重写版 APK（`com.pagekin.shutong`，基于 Pagekin 1.5.6 源码修改，非上游官方发布）及同 tag 发布的 GitHub Release 资产。
> 本文件随 APK 打包（`assets/public/SOURCE_OFFER.md`），用于履行 **GNU GPL v3.0（GPL-3.0-only）** 关于"对应源码（Corresponding Source）"的义务。

## 1. 许可与义务

- 书童 Pagekin 上游以 **GPL-3.0-only** 开源（上游根 `LICENSE` 为 GPL v3 标准文本）；本 Android 独立重写版同样以 GPL-3.0-only 分发。
- 每个公开分发的 APK / Release 资产均对应可构建该二进制的完整对应源码，包括：
  - 上游书童 Pagekin 源码：`src/`、`electron/`、`public/`、`index.html`、`vite.config.ts`、`package.json`、`pnpm-lock.yaml`、`scripts/`、`plugins/`、`LICENSE` 等；
  - Android 独立重写层（本仓库主要新增/重写部分）：`安卓移植/host/`（入口/垫片/SQLite/LLM/知识库/归档/导入/WebDAV 等）、`安卓移植/app/`（Capacitor 壳、原生插件、`app/www` 部署来源与构建脚本）、`安卓移植/ci/`（构建/测试/发布脚本与 workflow 模板）、`安卓移植/release-docs/`；
  - 构建脚本与配置（Gradle、Capacitor、CI workflow、上述目录内 `package-lock.json` 等），不包含第三方签名 keystore/密码或开发机私有临时产物。
- 上游项目与版权署名：上游书童 Pagekin 桌面版 <https://github.com/EthanYoQ/Pagekin>（详见 `NOTICES.md`；本仓库保留上游完整源码、`LICENSE` 与修改声明）。
- 第三方组件（Node.js/libnode、Capacitor、yauzl、字体、AndroidX 等）按各自许可分发，notices 与许可原文见同目录 `NOTICES.md` 与 `licenses/`；其源码可从各自上游项目获取。

## 2. 获取对应源码

**对应版本**：发布 tag `v<versionName>`（与 APK 的 `versionName`、GitHub Release tag 一致；例如 `v1.5.6-android.1`）。

1. **GitHub 仓库（推荐，GPLv3 §6(c) 网络方式）**  
   - 仓库：<https://github.com/yelinlinzlc/Pagekin-Android>  
   - 对应 tag 源码：`https://github.com/yelinlinzlc/Pagekin-Android/tree/v<versionName>`  
   - 归档下载：`https://github.com/yelinlinzlc/Pagekin-Android/archive/refs/tags/v<versionName>.tar.gz`（或 `.zip`）  
   - Android 衍生说明与构建记录：对应 tag 的 `安卓移植/` 目录（含 `验收/P4-7_CI与发布流水线_记录.md`、`验收/P4-12_发布收尾_记录.md` 及后续记录）。
2. **随发布资产/书面方式（如仓库不可公开访问或你无法联网获取）**  
   - 维护者在每个 Release 页面同时提供对应源码包（`Source code (zip/tar.gz)`）或按 GPLv3 §6(b) 提供**书面要约**：自分发之日起至少 **3 年内**，向任何第三方提供对应源码的机器可读副本，收费不超过执行源码分发的合理成本。  
   - 源码获取联系：`3497683510@qq.com`（维护者：霖，抖音号 `YelinMoon`） / <https://github.com/yelinlinzlc/Pagekin-Android/issues>  
   - 源码提供 URL：<https://github.com/yelinlinzlc/Pagekin-Android>（对应 tag：`https://github.com/yelinlinzlc/Pagekin-Android/tree/v<versionName>`）

> **发布前检查**：如仓库为私有，必须启用上述书面要约/随包源码方式，并将占位项填写为真实可用的联系方式与 URL；公开仓库需确保 tag 实际已推送且可访问（`release-notes.mjs` 生成的源码链接即指向 `tree/v<versionName>`）。

## 3. 本安卓衍生版的修改说明

依据 GPLv3 对修改版本的要求，本衍生版相对于上游桌面版的主要修改（以对应 tag 源码为准）：

1. **应用壳与桥接**：以 Capacitor 9（`@capacitor/android`、`@capacitor/core`、`@capacitor/app`）+ `@capawesome/capacitor-nodejs` 承载 WebView 渲染层与内嵌 Node.js 24.5（nodejs-mobile）宿主；新增 `PagekinPlatformPlugin` 原生插件（Keystore 加解密、前台服务/通知、SAF 系统文件选择器与树写入、更新下载/安装、设备信息等）及 `bridge-shim.js` / `update-shim.js` / `compat/*` WebView 兼容垫片。
2. **Node 宿主适配**：`安卓移植/host/entry` 将上游 `electron/` 主进程能力打包为 `pagekin-host.mjs`，提供 Electron API 垫片（`host/electron-shim`）、`better-sqlite3` → `node:sqlite` 适配（`host/sqlite` 与自包含垫片）、LLM 协议层（`host/llm`）、知识库向量替代层（`host/knowledge`）、归档/导入/WebDAV 独立包（`host/archive`、`host/import`、`host/webdav`），并在 Android 上禁用桌面更新器/用量统计上报/外链自动打开等桌面专有行为；移除 `@lancedb/lancedb`、`apache-arrow` 等原生依赖（以自写 stub 替代）。
3. **移动端界面与交互**：上游渲染层新增移动布局/抽屉/底部导航、移动编辑器与知识库/蓝图/伏笔/审稿等页面适配（见上游 `src/` 中移动化组件与对应 D3 系列验收记录）。
4. **构建与发布流水线**：`安卓移植/ci/` 新增构建（`android-build.mjs`）、宿主/上游测试汇总脚本、Release notes 生成、GitHub Actions workflow（`.github/workflows/android-ci.yml`）与发布检查清单；新增 `release-docs/` 许可/隐私/源码提供文档。

## 4. 构建说明（概要）

- 环境：Node.js 24.5+、pnpm 11.11.0、JDK 21、Android SDK `platforms;android-37.0` / `build-tools;37.0.0` / `platform-tools` / NDK `28.2.13676358` / CMake `3.22.1`。
- 步骤（详见 `安卓移植/ci/README.md`、`安卓移植/ci/RELEASE_CHECKLIST.md`）：
  1. 上游：`pnpm install --ignore-scripts --frozen-lockfile` → `pnpm build`（产出 `dist/`）。
  2. 部署 WebView 资源：`node 安卓移植/app/tools/deploy-upstream-www.mjs`（将 `dist/` 部署到 `安卓移植/app/www`，保留 `nodejs/` 与 shim）。
  3. 构建宿主：`安卓移植/host/entry` 的 `npm run build`（产出 `dist/pagekin-host.mjs`，部署到 `app/www/nodejs/`）。
  4. 将 `安卓移植/release-docs/` 的 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses/` 复制到 `app/www/`（详见 `release-docs/README.md`），再 `npx cap sync android`。
  5. 构建 APK：`node 安卓移植/ci/android-build.mjs --release --channel github --abi arm64-v8a --legacy-packaging --release-asset --sign --sync`（正式签名需四个 `PAGEKIN_KEYSTORE_*` 环境变量；无密钥时回退 debug 签名且 `publishable=false`，产物会被隔离）。
- 对应 CI 流水线见 `.github/workflows/android-ci.yml`（与 `安卓移植/ci/workflows/android-ci.yml` 同步）。

## 5. 无担保声明

本程序按 GPL-3.0 分发，**不提供任何明示或默示的担保**，包括但不限于适销性与特定用途适用性。完整条款以 `LICENSE` 为准。
