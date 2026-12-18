# 安卓移植发布文档（release-docs）

本目录存放书童 Pagekin Android 发布所需的**许可、第三方 notices、隐私政策与源码提供说明**。P4-12 只在本目录生成文件，**未修改 `安卓移植/app/www` 或 `安卓移植/app/android/.../assets/public`**；正式打包前由主 Agent 按 §3 复制进 `app/www`（再 `cap sync` 进 APK）。

## 1. 文件清单

| 文件 | 作用 | 是否放入 `app/www` |
| --- | --- | --- |
| `LICENSE` | 上游根 `LICENSE` 原文副本（GPL-3.0，SHA-256 `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`，35,149 B） | 是 |
| `NOTICES.md` | 上游版权 / GPL-3.0-only、Node.js/libnode（nodejs-mobile）、Capacitor、@capawesome/capacitor-nodejs、yauzl 及依赖、better-sqlite3 垫片说明、WebView 前端依赖、SIL OFL 1.1 字体、AndroidX 等 notices 与待核清单 | 是 |
| `PRIVACY.md` | 中文隐私政策草案（本地优先、无遥测、数据位置、网络请求、权限用途、数据删除、联系方式/URL 占位） | 是 |
| `SOURCE_OFFER.md` | GPL-3.0 对应源码提供说明与修改声明（tag/仓库链接、书面要约占位、构建步骤概要） | 是 |
| `licenses/` | 完整许可原文：`nodejs-mobile-LICENSE.txt`（142 KB，Node.js + 42 个组件）、Capacitor core/app、@capawesome/capacitor-nodejs、yauzl、fd-slicer、pend、buffer-crc32 | 是（整目录） |
| `RELEASE_NOTES_TEMPLATE.md` | GitHub Release 发布说明人工补充模板（自动部分由 `ci/release-notes.mjs` 生成） | 否 |
| `README.md` | 本说明 | 否 |

> 字体许可原文已在 `安卓移植/app/www/fonts-mobile/licenses/`（5 个 `*-OFL-1.1.txt`），随 `cap sync` 自动进入 APK 的 `assets/public/fonts-mobile/licenses/`，无需再复制。

## 2. 发布前需填写的占位项（草案）

- `PRIVACY.md`：维护者名称/联系方式、公开访问 URL（Google Play 隐私政策链接必填）、生效日期；并核对与实现一致（M-05 公网 HTTP 限制、M-06 API Key 加密、WebDAV 接入、FGS 类型/通知文案）。
- `SOURCE_OFFER.md`：源码获取联系方式；若仓库非公开，填写/落实源码包 URL 或书面要约。
- `NOTICES.md`：§4 待核清单（上游版权署名行、传递依赖完整清单、libnode 裁剪、字体子集命名等）；`签名字段/版本` 不写入静态文件，由 Release 说明按 tag 生成。

## 3. 如何进入 `app/www` 与 APK（主 Agent 接手步骤）

**已完成（P4-13）**：`安卓移植/app/tools/deploy-upstream-www.mjs` 的 `PRESERVE` 已包含 `LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md`、`licenses`，部署前校验本目录齐全，部署后自动重新复制并输出 `complianceFiles=12 / complianceBytes=215655`；`安卓移植/ci/prepare-release.mjs` 也会把这些文档复制到 `app/www` 与 `android/app/src/main/assets/public`。首次实际部署（P4-13 后重建）已验证 APK 内 `assets/public/{LICENSE,NOTICES.md,PRIVACY.md,SOURCE_OFFER.md,licenses/*}` 齐全。

以下手工命令仅用于复核对齐：

```powershell
# 1) 先完成上游 dist 部署（若已部署可跳过）
node 安卓移植\app\tools\deploy-upstream-www.mjs

# 2) 复制 release-docs 到 app/www（LICENSE/NOTICES/PRIVACY/SOURCE_OFFER + licenses/）
$dst = '安卓移植\app\www'
Copy-Item '安卓移植\release-docs\LICENSE' $dst -Force
Copy-Item '安卓移植\release-docs\NOTICES.md' $dst -Force
Copy-Item '安卓移植\release-docs\PRIVACY.md' $dst -Force
Copy-Item '安卓移植\release-docs\SOURCE_OFFER.md' $dst -Force
Copy-Item '安卓移植\release-docs\licenses' $dst -Recurse -Force

# 3) 同步到 Android 工程 assets（或由 android-build.mjs --sync 执行 npx cap sync android）
Push-Location 安卓移植\app; npx cap sync android; Pop-Location
```

对应的 APK 内路径（`assets/public/` 来自 `app/www`）：

- `assets/public/LICENSE`
- `assets/public/NOTICES.md`
- `assets/public/PRIVACY.md`
- `assets/public/SOURCE_OFFER.md`
- `assets/public/licenses/*.txt`
- `assets/public/fonts-mobile/licenses/*-OFL-1.1.txt`（原有）
- `assets/public/assets/index-*.js`（当前 React 构建，非原型 `app.js`）

`.github/workflows/android-ci.yml` 的 `release` job 已做独立断言：上述文件缺失、存在旧原型文件、签名非正式或证书指纹不符时拒绝创建 Release。

## 4. 校验命令（本地/发布前）

```bash
# APK 内是否包含许可/隐私/源码提供文档
unzip -Z1 <apk> | grep -E '^assets/public/(LICENSE|NOTICES\.md|PRIVACY\.md|SOURCE_OFFER\.md|licenses/|fonts-mobile/licenses/)'

# 确认是当前 React 构建而非旧原型
unzip -Z1 <apk> | grep -E '^assets/public/assets/index-.*\.js$'
unzip -Z1 <apk> | grep -E '^assets/public/(app|core|screens|styles)\.(js|css)$' && echo '发现旧原型文件'

# 与仓库 release-docs 哈希对照
sha256sum 安卓移植/release-docs/LICENSE
```

`release-notes.mjs` 已在 release 说明中写明包内 `LICENSE`/`NOTICES.md`/`licenses/`/`PRIVACY.md` 与仓库 `release-docs/` 的对应关系；`RELEASE_CHECKLIST.md` §8 将本项列为发布硬门槛。
