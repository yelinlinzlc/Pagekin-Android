# 书童 Pagekin Android —— 第三方组件与开源许可声明（NOTICES）

> 适用对象：书童 Pagekin Android 独立重写版 APK（`com.pagekin.shutong`，基于 Pagekin 1.5.6 源码修改，非上游官方发布；GitHub 直装渠道与 Google Play 渠道）。
> 本文件随 APK 分发（包内路径 `assets/public/NOTICES.md`）；完整许可原文位于包内 `assets/public/LICENSE`、`assets/public/licenses/` 与 `assets/public/fonts-mobile/licenses/`（仓库原件见 `安卓移植/release-docs/`）。
> 核对基准：2026-12-18，`安卓移植/app/www`、`安卓移植/app/www/nodejs/pagekin-host.mjs`、`安卓移植/app/package.json` / `package-lock.json`、上游 `package.json` 与 `LICENSE`、Gradle 依赖声明（`安卓移植/app/android/variables.gradle`）及本机 nodejs-mobile 分发物 `LICENSE`。标注 **「待核」** 的条目需在正式发布前由维护者/法务复核确认。

---

## 1. 本项目与上游（GPL-3.0-only）

| 项 | 内容 |
| --- | --- |
| 名称 | 书童 Pagekin Android 独立重写版（本仓库 `https://github.com/yelinlinzlc/Pagekin-Android`；基于 Pagekin 1.5.6 源码修改，上游项目页 `https://github.com/EthanYoQ/Pagekin`） |
| 上游版权 | 上游 `package.json` 作者字段为 `AI Novel Writer Maintainers`，README 载明由 **EthanYoQ** 维护；上游根 `LICENSE` 为 GPL-3.0 标准文本，未单列版权行（**版权署名行待核**，建议上游在 README/LICENSE 明确 `Copyright (c) … AI Novel Writer Maintainers / EthanYoQ`） |
| 许可 | **GPL-3.0-only**（GNU General Public License v3.0，29 June 2007；上游根 `LICENSE` 原文副本见同目录 `LICENSE`，SHA-256 `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`） |
| 修改声明 | 本 APK 是在 Pagekin 1.5.6 源码基础上**独立重写的 Android 版**（非上游官方发布）：重写移动端界面与交互、Android 应用壳（Capacitor 9，`安卓移植/app/`）、Node 宿主入口与 Electron 兼容垫片/持久层适配/SAF 桥接/更新安装等（`安卓移植/host/`、原生插件 `PagekinPlatformPlugin`）以及构建/发布脚本（`安卓移植/ci/`、`安卓移植/release-docs/`）。对应源码按 GPL-3.0 随发布 tag 提供，见 `SOURCE_OFFER.md`。 |
| 许可字段一致性 | 已统一（P4-13）：上游根 `package.json`、`安卓移植/app/package.json`、`安卓移植/host/*/package.json`（8 个包）共 10 个文件的 `license` 字段均为 `"GPL-3.0-only"`。 |

GPL-3.0 完整条款见 `LICENSE`。本项目按 GPL-3.0 分发，**不提供任何担保**（含适销性、特定用途适用性）；第三方组件在其各自许可下分发。

---

## 2. 随 APK 分发的运行时组件

### 2.1 Node.js 24.5 / libnode（nodejs-mobile v24.5.0-capawesome.1）

- 文件：`lib/arm64-v8a/libnode.so`（以及 `libc++_shared.so`、`libcapacitor-nodejs.so`）；由 `@capawesome/capacitor-nodejs` Gradle 任务下载 `nodejs-mobile-v24.5.0-capawesome.1-android.zip` 并链接。
- 来源：<https://github.com/capawesome-team/nodejs-mobile/releases/tag/v24.5.0-capawesome.1>（基于 Node.js 24.5.0）。
- 许可：**Node.js 采用 MIT**（Copyright Node.js contributors；Joyent 部分同为 MIT）；内嵌 V8（BSD-3-Clause）、OpenSSL（Apache-2.0）、ICU（Unicode-3.0）、libuv（MIT）、zlib、llhttp、nghttp2 / ngtcp2 / nghttp3、c-ares、brotli、zstd、simdjson、simdutf、ada、undici、corepack、npm 等外部维护组件，各自许可原文见 `licenses/nodejs-mobile-LICENSE.txt`（142,067 B，nodejs-mobile 分发包内 `LICENSE` 原文，列出 Node.js 本体 + 42 个外部组件：Acorn、c-ares、cjs-module-lexer、ittapi、amaro、swc、ICU、libuv、llhttp、corepack、undici、postject、OpenSSL、Punycode.js、V8、SipHash、zlib、simdjson、simdutf、ada、minimatch、npm、GYP、inspector_protocol、jinja2、markupsafe、cpplint.py、gypi_to_gn.py、gtest、nghttp2、large_pages、caja、brotli、zstd、HdrHistogram、node-heapdump、rimraf、uvwasi、ngtcp2、nghttp3、node-fs-extra、on-exit-leak-free）。
- **待核**：libnode.so 实际编译裁剪（如 npm/corepack 是否编入）与 `LICENSE` 的对应关系；`nodejs-mobile` 定制补丁（capawesome 仓库）自述许可。

### 2.2 Capacitor 与原生插件

| 组件 | 版本 | 许可 | 版权 / 备注 | 许可原文 |
| --- | --- | --- | --- | --- |
| `@capacitor/core` | 9.2.0 | MIT | Copyright (c) 2017-present Drifty Co. | `licenses/capacitor-core-LICENSE.txt` |
| `@capacitor/android` | 9.2.0 | MIT | Copyright (c) 2017-present Drifty Co.（与 core 同一许可文本） | `licenses/capacitor-core-LICENSE.txt` |
| `@capacitor/app` | 9.0.2 | MIT | Copyright 2020-present Ionic（https://ionic.io） | `licenses/capacitor-app-LICENSE.txt` |
| `@capawesome/capacitor-nodejs` | 0.4.0 | MIT | Copyright (c) 2026 Robin Genz | `licenses/capawesome-capacitor-nodejs-LICENSE.txt` |

> `@capacitor/cli` 9.2.0 为 devDependency，仅构建期使用，**不随 APK 分发**。

### 2.3 宿主 Node 编译包 `pagekin-host.mjs`（`assets/public/nodejs/pagekin-host.mjs`）

该文件由 esbuild 打包 `安卓移植/host/entry` 与上游 `electron/` 相关代码。按打包产物内 `node_modules/.pnpm/<pkg>@<ver>` 模块头核对，**明确内嵌的第三方 npm 代码**仅有：

| 组件 | 版本 | 许可 | 版权 | 许可原文 |
| --- | --- | --- | --- | --- |
| `yauzl` | 2.10.0 | MIT | Copyright (c) 2014 Josh Wolfe | `licenses/yauzl-LICENSE.txt` |
| `fd-slicer` | 1.1.0 | MIT | Copyright (c) 2014 Andrew Kelley | `licenses/fd-slicer-LICENSE.txt` |
| `pend` | 1.2.0 | MIT (Expat) | Copyright (c) 2014 Andrew Kelley | `licenses/pend-LICENSE.txt` |
| `buffer-crc32` | 0.2.13 | MIT | Copyright (c) 2013 Brian J. Brennan | `licenses/buffer-crc32-LICENSE.txt` |

- `better-sqlite3`：**APK 中未打包上游 `better-sqlite3` 原生模块**（13.0.3，MIT，Copyright (c) 2012-2026 Joshua Wise）。`assets/public/nodejs/node_modules/better-sqlite3/` 是安卓移植自研的自包含 API 兼容垫片（`version: 0.0.0-pagekin-host-sqlite-selfcontained`，基于 Node 内置 `node:sqlite`），属本项目 GPL-3.0-only 代码；**若后续引入上游原生模块，需补充其 MIT 许可与二进制声明（待核）**。
- `@lancedb/lancedb` 0.22.3（Apache-2.0）与 `apache-arrow` 18.1.0（Apache-2.0）：宿主编译时由本项目自写的 `lancedb-stub.ts` / `apache-arrow-stub.ts` 替代（源码注释确认），**未内嵌上游代码、不随 APK 分发**。
- 其余宿主安全/归档/导入/知识库/LLM 适配代码为本项目 GPL-3.0-only 代码（`安卓移植/host/*`、上游 `electron/` 代码均在 GPL-3.0 下）。

### 2.4 WebView 渲染层（`assets/public/assets/*.js`、`*.css`）

由上游 Vite 构建打包进 APK。以下为上游 `package.json` `dependencies` 中在 `src/` 有引用、随渲染层分发的直接组件（版本/许可读取自本机 `node_modules/*/package.json`）：

| 组件 | 版本 | 许可 |
| --- | --- | --- |
| `react` | 19.2.5 | MIT |
| `react-dom` | 19.2.5 | MIT |
| `zustand` | 5.0.12 | MIT |
| `@codemirror/lang-markdown` / `language` / `language-data` / `search` / `state` / `view` | 6.5.1 / 6.12.3 / 6.5.2 / 6.7.1 / 6.6.0 / 6.41.0 | MIT |
| `@lezer/highlight`（以及 `@codemirror/*` 的 `@lezer/*` 传递依赖） | 1.2.3 等 | MIT |
| `@uiw/react-codemirror` | 4.25.9 | MIT |
| `@radix-ui/react-dialog` | 1.1.17 | MIT |
| `@radix-ui/react-tooltip` | 1.2.10 | MIT |
| `lucide-react` | 1.8.0 | ISC |
| `diff-match-patch` | 1.0.5 | Apache-2.0 |
| `clsx` | 2.1.1 | MIT |
| `tailwind-merge` | 3.5.0 | MIT |
| `class-variance-authority` | 0.7.1 | Apache-2.0 |
| `tailwindcss-animate` | 1.0.7 | MIT |

- **传递依赖待核**：上表组件的传递依赖（如 `@radix-ui/*` 内部包、`@floating-ui/*`、`aria-hidden`、`use-sync-external-store`、`style-mod`、`w3c-keyname`、`crelt`、`@lezer/common` / `lr` / `json` 等，均属 MIT/ISC/BSD/Apache-2.0 等宽松许可）未逐项列出；正式发布前建议用 `pnpm licenses list --prod` / `license-checker` 生成完整清单并冻结（**待核**）。
- 上游 `package.json` 声明但当前 `src/` 未检出引用、因而**按本构建不随 APK 分发**的依赖：`react-markdown`、`remark-gfm`、`rehype-raw`、`react-resizable-panels`、`@radix-ui/react-label` / `react-select` / `react-separator` / `react-slot` / `react-tabs`、`@lancedb/lancedb`、`apache-arrow`、`flatbuffers`、`reflect-metadata`、`better-sqlite3`（原生）、`electron-updater`、以及全部 devDependencies（`electron`、`electron-builder`、`vite`、`vitest`、`storybook`、`playwright` 等）。如后续版本启用需补充对应 notices（**待核**）。
- **PDF.js**：当前 APK 与 `package.json` / `pnpm-lock.yaml` / `app/www` 均未包含 `pdfjs-dist` 或 PDF.js 代码，**未随包分发**；若后续启用 PDF 预览（Apache-2.0），需补充其许可与 notice（**待核**）。

### 2.5 字体（SIL Open Font License 1.1）

APK 内 `assets/public/fonts-mobile/` 随包分发 5 个字体家族（WOFF2 子集；变量/静态 8 个文件）与对应许可原文 `assets/public/fonts-mobile/licenses/*-OFL-1.1.txt`。字体在 **SIL Open Font License 1.1** 下独立于本项目的 GPL-3.0-only 分发（OFL 许可文本已随 `licenses/` 及上游 `public/fonts/THIRD_PARTY_NOTICES.md` 提供）：

| 字体 | 包内文件（WOFF2 子集） | 版权 / 许可文件 |
| --- | --- | --- |
| Noto Serif SC（2.003-H1） | `NotoSerifSC-VariableFont_wght.woff2` | Copyright 2012 Google Inc. All Rights Reserved.；`NotoSerifSC-OFL-1.1.txt` |
| Noto Sans SC（2.004-H2） | `NotoSansSC-VariableFont_wght.woff2` | Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name "Source"；`NotoSansSC-OFL-1.1.txt` |
| LXGW WenKai（1.522） | `LXGWWenKai-Regular.woff2`、`LXGWWenKai-Medium.woff2` | Copyright 2021-2026 LXGW（含 Reserved Font Name 与 ADDITIONAL PERMISSION，明确允许为 Web font 交付做 WOFF/WOFF2 子集化）；Copyright 2020 The Klee Project Authors；`LXGWWenKai-OFL-1.1.txt` |
| Inter（4.001） | `Inter-VariableFont_opsz,wght.woff2`、`Inter-Italic-VariableFont_opsz,wght.woff2` | Copyright 2020 The Inter Project Authors；`Inter-OFL-1.1.txt` |
| Instrument Serif（Google Fonts v5 / @fontsource/instrument-serif 5.3.0 Latin 子集） | `InstrumentSerif-Latin-Regular.woff2`、`InstrumentSerif-Latin-Italic.woff2` | Copyright 2022 The Instrument Serif Project Authors；`InstrumentSerif-OFL-1.1.txt` |

- 说明：`fonts-mobile/*.woff2` 为上游 TTF 的移动端 WOFF2 子集（未在 `app/www` 部署完整 TTF）；子集化脚本与源文件哈希见上游 `public/fonts/THIRD_PARTY_NOTICES.md`。LXGW 许可的 ADDITIONAL PERMISSION 覆盖 WebView 字体子集化场景；Noto Sans SC 的 Reserved Font Name 为 "Source"（当前文件名/字族名未使用该保留名）。**子集生成方式与命名合规待维护者复核（待核）**。
- 完整 TTF 字体（`public/fonts/*.ttf`，约 95.6 MB）**不随 APK 分发**。

### 2.6 AndroidX / Android 平台库（Apache License 2.0）

由 `@capacitor/android`、`@capacitor/app`、`@capawesome/capacitor-nodejs` 的 Gradle 依赖引入（版本见 `安卓移植/app/android/variables.gradle`），以 **Apache-2.0** 分发（Copyright The Android Open Source Project）：

| 组件 | 版本 |
| --- | --- |
| `androidx.appcompat:appcompat` | 1.8.0 |
| `androidx.core:core` | 1.19.1 |
| `androidx.activity:activity` | 1.13.0 |
| `androidx.fragment:fragment` | 1.9.1 |
| `androidx.coordinatorlayout:coordinatorlayout` | 1.3.0 |
| `androidx.webkit:webkit` | 1.17.1 |
| `androidx.window:window` / `window-java` | 1.5.1 |
| `androidx.core:core-splashscreen` | 1.2.0 |

- Apache-2.0 许可原文：<https://www.apache.org/licenses/LICENSE-2.0>；APK 内 `META-INF/androidx/*/LICENSE.txt` 随 Gradle 合并资源附带（P4-11 审计实测 3 份）。
- **待核**：AndroidX 的传递依赖（如 Kotlin stdlib、annotation、lifecycle、collection 等，通常同为 Apache-2.0）以及是否包含 `androidx.core:core` 以外的其他 Apache-2.0 库，完整清单建议用 Gradle `dependencies --configuration releaseRuntimeClasspath` 生成并冻结。

### 2.7 构建期工具（不随 APK 分发）

Gradle 9.8.2、Android Gradle Plugin 9.4.1、JDK 21（Temurin）、Android SDK build-tools 37.0.0 / platform 37.0 / NDK 28.2.13676358 / CMake 3.22.1、Node.js 24.5（CI）、pnpm 11.11.0、esbuild 0.28.2、TypeScript 6.0.2、Capacitor CLI 9.2.0 等仅用于构建，不随 APK 分发。

---

## 3. 许可文本索引（APK 内路径）

| 文本 | APK 内路径 | 仓库原文 |
| --- | --- | --- |
| GPL-3.0（本项目/上游） | `assets/public/LICENSE` | `LICENSE`、`安卓移植/release-docs/LICENSE` |
| Node.js / libnode 及各组件 | `assets/public/licenses/nodejs-mobile-LICENSE.txt` | `安卓移植/release-docs/licenses/` |
| Capacitor core/android、Capacitor app | `assets/public/licenses/capacitor-core-LICENSE.txt`、`capacitor-app-LICENSE.txt` | 同上 |
| @capawesome/capacitor-nodejs | `assets/public/licenses/capawesome-capacitor-nodejs-LICENSE.txt` | 同上 |
| yauzl / fd-slicer / pend / buffer-crc32 | `assets/public/licenses/{yauzl,fd-slicer,pend,buffer-crc32}-LICENSE.txt` | 同上 |
| 字体 OFL-1.1（5 个） | `assets/public/fonts-mobile/licenses/*-OFL-1.1.txt` | `安卓移植/app/www/fonts-mobile/licenses/`、上游 `public/fonts/licenses/` |
| AndroidX（Apache-2.0） | `META-INF/androidx/*/LICENSE.txt`（Gradle 自动附带） | — |
| 隐私政策 | `assets/public/PRIVACY.md` | `安卓移植/release-docs/PRIVACY.md` |
| 源码提供说明 | `assets/public/SOURCE_OFFER.md` | `安卓移植/release-docs/SOURCE_OFFER.md` |

---

## 4. 待核清单（正式发布前由维护者/法务确认）

1. 上游版权署名行（根 `LICENSE` 无版权行；上游 `README`/`package.json` 的维护者与作者信息）。
2. （已完成，P4-13）上游根 `package.json`、`安卓移植/app/package.json`、`安卓移植/host/*/package.json` 的 `license` 字段已统一为 `GPL-3.0-only`。
3. 渲染层前端依赖的完整传递依赖许可清单（用 `pnpm licenses list --prod` / `license-checker` 冻结）。
4. AndroidX / Kotlin 等 Gradle 传递依赖的完整清单与许可（`gradlew :app:dependencies --configuration releaseRuntimeClasspath`）。
5. `libnode.so` 实际编入组件与 nodejs-mobile `LICENSE` 42 项列表的对应关系（裁剪/补丁情况）。
6. WOFF2 字体子集的生成脚本、源文件哈希与 Reserved Font Name 命名合规复核。
7. 如后续版本启用上游 `better-sqlite3` 原生模块、PDF.js、LanceDB / Apache Arrow、react-markdown 等，补充对应许可与 notices。
