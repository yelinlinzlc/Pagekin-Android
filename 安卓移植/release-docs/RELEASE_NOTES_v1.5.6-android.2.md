# 书童 Pagekin Android · v1.5.6-android.2

- **版本**：`1.5.6-android.2`（`versionCode 1050602`）
- **平台**：Android 8.0+（`minSdk 26`，`targetSdk 37`），仅 `arm64-v8a`
- **渠道**：GitHub 直装（含应用内更新）
- **发布日期**：2026-12-19

## 下载

| 文件 | 大小 | SHA-256 |
| --- | ---: | --- |
| `pagekin-android-arm64-1.5.6-android.2.apk` | 53,634,963 B（51.15 MiB） | `883c046648d509cb26f05e1d333066f853d2d01f52fd8e8930ef9492cc12a486` |
| `pagekin-android-arm64-1.5.6-android.2.apk.sha256` | 校验文件 | — |

校验：`certutil -hashfile <apk> SHA256`（Windows）或 `sha256sum <apk>`（Linux/macOS）。

## 签名信息

- 签名证书 DN：`CN=YelinMoon Pagekin Android, OU=Android, O=YelinMoon, L=Changsha, ST=Hunan, C=CN`
- 证书 SHA-256 指纹：`7c7224c498af6d3079b4cf3179f0b58d451bb9219130e332ba96ee222b2435b3`（与 `v1.5.6-android.1` 同一正式 keystore）
- 非 debug 证书（`publishable=true`）

## 安装说明

1. 已安装 `v1.5.6-android.1` 正式签名版的用户可直接覆盖升级到本版（签名相同，数据保留）。
2. 之前安装过测试自签版（`pagekin-selftest.jks` 签名）的设备，因签名不同无法覆盖：请先在旧版「导出与备份」中导出备份，卸载旧版后安装本版，再恢复备份。

## 本版更新（独立化与文案整理）

- **界面文案独立化**：
  - 关于页不再显示上游旧名「AI小说作家」，改为「Android 独立重写版」；
  - 移除上游腾讯问卷入口（关于页问卷行与章节里程碑问卷提示均不再出现）；
  - 关于页支持行改为「在 GitHub 上支持本项目」，文案聚焦本 Android 项目；Star 提示改为「如果这个安卓版帮到了你，欢迎在 GitHub 仓库点个 Star…」；
  - 关于页简介改为「作品都存在这台设备上」等面向移动端的表述；保留「关注与支持」（维护者、抖音号、邮箱、项目仓库、微信赞赏码）。
- **文档与仓库独立化**：
  - 根 `README.md` 重写为本 Android 项目的独立说明（下载、功能、架构、构建、维护者）；上游原始 README / CONTRIBUTING 存档到 `docs/upstream/`；
  - `PRIVACY.md`、`SOURCE_OFFER.md`、`NOTICES.md`、发布说明统一改称「Android 独立重写版（基于 Pagekin 1.5.6 源码修改，非上游官方发布）」；
  - GPL-3.0 要求的上游版权与署名仅保留在 `NOTICES.md` / `LICENSE` / 对应源码说明等必要位置。
- **功能与修复**：沿用 `v1.5.6-android.1` 全部能力（完整写作闭环、模型与知识库、API Key 加密、SAF/归档/WebDAV、通知与前台服务、应用内更新、纸墨风格下拉抽屉、状态栏与底色融合等）。

## 界面预览（设计原型图，非实机截图）

> 实际界面以安装版本为准。

<table>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/01-library.png" width="220" alt="书房首页"><br>书房首页</td>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/02-blueprint.png" width="220" alt="章节蓝图"><br>章节蓝图</td>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/03-writing.png" width="220" alt="正文写作与审稿"><br>正文写作与审稿</td>
  </tr>
  <tr>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/04-review.png" width="220" alt="审稿报告"><br>审稿报告</td>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/05-models.png" width="220" alt="AI 模型设置"><br>AI 模型设置</td>
    <td align="center"><img src="https://raw.githubusercontent.com/yelinlinzlc/Pagekin-Android/main/docs/android/screenshots/06-settings.png" width="220" alt="设置"><br>设置</td>
  </tr>
</table>

## 对应源码（GPL-3.0）

- 仓库：<https://github.com/yelinlinzlc/Pagekin-Android>
- 对应 tag 源码：<https://github.com/yelinlinzlc/Pagekin-Android/tree/v1.5.6-android.2>
- 上游项目与版权署名：Pagekin（书童）桌面版 <https://github.com/EthanYoQ/Pagekin>（版权归 `AI Novel Writer Maintainers` / EthanYoQ 所有；详见 `LICENSE` 与 `安卓移植/release-docs/NOTICES.md`）

## 已知限制

- 仅提供 `arm64-v8a` APK；`x86_64` debug 包仅用于 MEmu 模拟器测试，不随 Release 分发。
- 正式签名 keystore 仅保存在维护者本机（`安卓移植/keystore/`，不提交仓库）。
- Google Play 渠道包（`-PpagekinChannel=play`，无 `REQUEST_INSTALL_PACKAGES` 权限）另行用于 Play 上架，不在本 Release 附件中。
