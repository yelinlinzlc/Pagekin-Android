# 书童 Pagekin · Android 版（掌中书卷）

**面向长篇小说的本地优先写作应用 —— Android 端独立重写版**，由 霖（`YelinMoon`）维护。

本仓库以 Pagekin 1.5.6 源码（GPL-3.0-only）为基础，独立重写了移动端界面、Android 应用壳、Node 宿主适配层与系统集成；本仓库不是上游官方发布，上游桌面版归其原作者所有。

[下载最新正式版](https://github.com/yelinlinzlc/Pagekin-Android/releases/latest) · [问题反馈](https://github.com/yelinlinzlc/Pagekin-Android/issues) · [隐私政策](安卓移植/release-docs/PRIVACY.md) · [对应源码说明](安卓移植/release-docs/SOURCE_OFFER.md)

## 界面预览（设计原型图）

> 以下为设计原型预览图（非实机截图），实际界面以安装版本为准。

<table>
  <tr>
    <td align="center"><img src="docs/android/screenshots/01-library.png" width="220" alt="书房首页"><br>书房首页</td>
    <td align="center"><img src="docs/android/screenshots/02-blueprint.png" width="220" alt="章节蓝图"><br>章节蓝图</td>
    <td align="center"><img src="docs/android/screenshots/03-writing.png" width="220" alt="正文写作与审稿"><br>正文写作与审稿</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/android/screenshots/04-review.png" width="220" alt="审稿报告"><br>审稿报告</td>
    <td align="center"><img src="docs/android/screenshots/05-models.png" width="220" alt="AI 模型设置"><br>AI 模型设置</td>
    <td align="center"><img src="docs/android/screenshots/06-settings.png" width="220" alt="设置"><br>设置</td>
  </tr>
</table>

## 下载与安装

- **最新正式版**：见 [Releases](https://github.com/yelinlinzlc/Pagekin-Android/releases/latest)
- **当前版本**：`v1.5.6-android.2`（`versionCode 1050602`），`arm64-v8a`，Android 8.0+（`minSdk 26`，`targetSdk 37`）
- **下载文件**：`pagekin-android-arm64-1.5.6-android.2.apk`（53,634,963 B）
  - SHA-256：`883c046648d509cb26f05e1d333066f853d2d01f52fd8e8930ef9492cc12a486`
  - 同页提供 `.apk.sha256` 校验文件
- **正式签名证书**：`CN=YelinMoon Pagekin Android, OU=Android, O=YelinMoon, L=Changsha, ST=Hunan, C=CN`
  - 证书 SHA-256 指纹：`7c7224c498af6d3079b4cf3179f0b58d451bb9219130e332ba96ee222b2435b3`
- 已安装 `v1.5.6-android.1` 正式签名版的用户可直接覆盖升级到本版；之前安装过测试自签版（`pagekin-selftest.jks`）的设备，由于签名不同无法覆盖安装：请先在旧版中导出备份，再卸载旧版后安装正式版。

## 功能

- **完整写作闭环**：书房 / 新建作品 / 导入拆书 / 设定 / 架构 / 蓝图 / 正文编辑（含手机输入法 IME、Ctrl+S 落库）/ 生成与取消 / 审稿 / 修稿 / 定稿 / 版本历史 / 回收站。
- **模型与知识库**：AI 模型与检索模型配置、测试连接、流式生成；API Key 使用 `enc:v1:` + Android Keystore（AES-256-GCM）加密落盘，不存明文；知识库索引与语义检索；模型端点仅允许 `https://`（`http://` 仅回环、私网与 `.local`）。
- **数据与备份**：SAF 系统文件选择器导入导出、项目归档导出/恢复、WebDAV 备份（凭据由 Android Keystore 保护）；「数据与存储」页展示五类占用并支持清理缓存。
- **应用内更新**：GitHub Releases 检查更新 → 下载 → SHA-256 校验（fail-closed）→ 系统安装器安装；更新源指向本仓库。
- **通知与后台**：3 个通知渠道、生成完成通知点击直达正文对应章节、`dataSync` 前台服务；关闭系统云备份与设备迁移（`allowBackup=false`）。
- **移动端界面**：底部导航 3 项（书房 / 运行 / 设置）、作品顶栏 + 横向阶段轨、资料抽屉、设置页选择器与全部下拉框统一为纸墨风格底部抽屉、状态栏与页面实际底色融合（含深色主题与图标明暗联动）。
- **外链**：官方主页、GitHub Star、模型服务商资源等仅在你明确点击时通过系统浏览器打开（`Intent.ACTION_VIEW`，仅 `http/https`），不加载进应用内 WebView。
- **关于与支持**：版本/更新/许可/隐私/源码提供说明与「关注与支持」（维护者、抖音号、邮箱、微信赞赏码、项目仓库入口）。

## 架构与独立重写部分

- `安卓移植/host/`：Node.js 宿主入口、Electron 兼容垫片、SQLite/LLM/知识库/归档/导入/WebDAV 适配、安全存储。
- `安卓移植/app/`：Capacitor 9 Android 壳、自研 `PagekinPlatformPlugin` 原生插件（Keystore、SAF、通知/前台服务、更新安装、状态栏融合等）、`bridge-shim.js` / `update-shim.js` / `compat/*` 移动端桥接与 WebView 兼容层。
- `安卓移植/ci/`：构建、签名、发布脚本与 CI 模板。
- `安卓移植/release-docs/`：隐私政策、第三方许可声明（NOTICES）、源码提供说明与发布说明。
- `安卓移植/keystore/`：正式签名 keystore（**仅本地保存，不提交仓库**）。
- `src/`、`electron/`：上游 Pagekin 1.5.6 基础源码（GPL-3.0-only），本仓库在其上完成移动端适配与独立文案调整。
- `docs/android/screenshots/`：设计原型预览图；`docs/upstream/`：上游原始 README / CONTRIBUTING 存档。

## 从源码构建（概要）

环境要求：Node.js 24.5+、pnpm 11.11、JDK 21、Android SDK 37（`platforms;android-37.0`、`build-tools;37.0.0`）、NDK `28.2.13676358`、CMake `3.22.1`。

1. 安装依赖：仓库根 `pnpm install --ignore-scripts --frozen-lockfile`；`安卓移植/app` 执行 `npm ci --ignore-scripts`；`安卓移植/host/*` 各包执行 `npm ci --ignore-scripts` 并按需先构建 `electron-shim`、`sqlite`、`knowledge`、`archive`、`webdav`、`llm`、`entry`。
2. 构建前端与宿主：仓库根 `vite build` → `node 安卓移植/app/tools/deploy-upstream-www.mjs` → `node 安卓移植/host/entry/scripts/deploy-app.mjs --no-build`。
3. 准备发布文档：`node 安卓移植/ci/prepare-release.mjs --version <versionName> --code <versionCode>`。
4. 打包：`node 安卓移植/ci/android-build.mjs --debug --abi all --sync`（调试）；正式发布包设置 `PAGEKIN_KEYSTORE_FILE / PAGEKIN_KEYSTORE_PASSWORD / PAGEKIN_KEY_ALIAS / PAGEKIN_KEY_PASSWORD` 后执行 `node 安卓移植/ci/android-build.mjs --release --abi arm64-v8a --channel github --legacy-packaging --release-asset --sign --sync`（Play 渠道用 `--channel play`）。

更详细的工作区说明、验收记录与构建脚本见 [`安卓移植/README.md`](安卓移植/README.md) 与 [`安卓移植/ci/README.md`](安卓移植/ci/README.md)。

## 许可证、署名与上游

- 本项目与上游 Pagekin 均以 **GPL-3.0-only** 分发，完整条款见 [`LICENSE`](LICENSE)。
- 本项目是独立的 Android 重写版，**非上游官方发布**；本仓库保留上游完整源码、版权与许可声明，并在 `安卓移植/release-docs/NOTICES.md` 中载明修改说明。
- 上游 Pagekin（书童）项目地址：<https://github.com/EthanYoQ/Pagekin>（版权归 `AI Novel Writer Maintainers` / EthanYoQ 所有；桌面版安装包、更新与官方支持请以该上游仓库为准）。
- 对应源码获取方式见 [`安卓移植/release-docs/SOURCE_OFFER.md`](安卓移植/release-docs/SOURCE_OFFER.md)；隐私政策见 [`安卓移植/release-docs/PRIVACY.md`](安卓移植/release-docs/PRIVACY.md)。

## 维护者与联系

- 维护者：霖（抖音号 `YelinMoon`）
- 邮箱：`3497683510@qq.com`
- 问题反馈：<https://github.com/yelinlinzlc/Pagekin-Android/issues>
- 应用内「设置 → 关于与更新 → 关注与支持」中有项目仓库入口与微信赞赏码（赞赏完全自愿）。
