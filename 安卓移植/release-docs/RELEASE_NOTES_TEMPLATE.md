# 书童 Pagekin Android `v<versionName>` 发布说明模板

> 使用方式：GitHub Release 的说明由 `node 安卓移植/ci/release-notes.mjs <android-build-manifest.json> <artifactDir> <out.md>` 自动生成（版本/渠道/ABI/签名证书/大小/SHA-256/校验/安装/手动更新/许可隐私/已知限制）。本模板供维护者在自动生成内容前后补充人工段落；发布前逐项替换 `<...>` 占位符并删除不适用段落。

## 摘要

- 版本：`<versionName>`（versionCode `<versionCode>`，tag `v<versionName>`）
- 渠道：`github`（GitHub 直装，声明的 7 项权限含 `REQUEST_INSTALL_PACKAGES`）/ `play`（商店管理更新，无 `REQUEST_INSTALL_PACKAGES`）
- 发布类型：正式 / 预发布（`-alpha` / `-beta` / `-rc` / `-pre` 自动标记 prerelease）
- 对应上游版本：`<上游版本，例如 1.5.6>`；基线提交：`<git commit>`

## 本次变更

- **新功能**：`<...>`
- **修复**：`<...>`
- **安全/合规**：`<...>`
- **移动端适配**：`<...>`
- **已知问题/限制**：`<...>`

## 升级与兼容性

- 支持 Android 8.0（API 26）及以上，arm64-v8a；推荐 Android 13+。
- `versionCode` 较上一版本严格递增：`<上一版本 versionCode> → <本版本 versionCode>`；同签名可覆盖升级并保留数据。
- 升级前建议导出项目/归档备份；卸载或清除应用数据将删除本地全部数据（系统备份已关闭）。
- 数据库/归档格式变更：`<无 / 说明兼容与迁移>`

## 下载与校验（由 release-notes.mjs 自动生成对应内容，人工核对）

| 资产 | 大小 | SHA-256 |
| --- | ---: | --- |
| `pagekin-android-arm64-<versionName>.apk` | `<bytes> B（<MiB> MiB）` | `<sha256>` |
| `pagekin-android-arm64-<versionName>.apk.sha256` | — | `<sha256>  pagekin-android-arm64-<versionName>.apk` |

```bash
sha256sum -c pagekin-android-arm64-<versionName>.apk.sha256
adb install -r pagekin-android-arm64-<versionName>.apk
```

- 更新方式：GitHub 渠道可在「设置 → 关于 → 检查更新」中使用应用内更新（强制校验 SHA-256，缺少校验资产 fail-closed，安装前校验包名/签名；以对应版本验收为准），也可从 Release 页面同时下载 APK 与 `.sha256`，`sha256sum -c` 校验后手动安装；首次安装需在系统设置中允许「安装未知应用」。Play 渠道由应用商店托管更新。
- 只上传 `github-arm64-release-legacy` 的 APK + `.sha256`；不要上传 modern / play / x86_64 / debug / `*.UNPUBLISHED.apk` 或 `ci/out/unpublished/` 下的历史验证包。

## 许可、隐私与源码

- 许可：**GPL-3.0-only**；对应源码：`https://github.com/yelinlinzlc/Pagekin-Android/tree/v<versionName>`（若仓库不可公开访问，必须同时提供源码包/书面要约，见 `SOURCE_OFFER.md`）。
- APK 内随包文档：`assets/public/LICENSE`、`assets/public/NOTICES.md`、`assets/public/licenses/`、`assets/public/fonts-mobile/licenses/`、`assets/public/PRIVACY.md`、`assets/public/SOURCE_OFFER.md`。
- 隐私政策公开 URL：`<待填写>`；隐私政策草案：`安卓移植/release-docs/PRIVACY.md`。
- 第三方组件摘要：Node.js 24.5 / libnode（nodejs-mobile v24.5.0-capawesome.1）、Capacitor 9、@capawesome/capacitor-nodejs 0.4.0、yauzl 2.10.0（含 fd-slicer/pend/buffer-crc32）、WebView 前端依赖、SIL OFL 1.1 字体、AndroidX（Apache-2.0）；详见 `NOTICES.md`。

## 发布核对清单（维护者勾选，不随 Release 正文发布）

- [ ] `versionName` / `versionCode` 已按 `RELEASE_CHECKLIST.md` §1 更新并提交，`versionCode` 大于上一发布
- [ ] `ci/out` 为从当前 tag/HEAD 重新构建的产物；manifest `signing.publishable=true`、`signing.mode=release-keystore`、`isDebugCertificate=false`
- [ ] `.github/workflows/android-ci.yml` 4 个 job 全绿（`host-tests`、`upstream-checks`、`android-build` ×4、`release`）
- [ ] `release-docs` 已部署进 `app/www` 并 `cap sync`，APK 内含 `LICENSE` / `NOTICES.md` / `PRIVACY.md` / `SOURCE_OFFER.md` / `licenses/`
- [ ] 签名 secrets 未过期，keystore 已离线备份；Release 正文未泄露密钥/密码
- [ ] 失败时保留已发布 tag 与资产，发布 hotfix 版本（递增 `versionCode`）
