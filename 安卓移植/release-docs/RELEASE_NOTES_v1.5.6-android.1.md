# 书童 Pagekin Android · v1.5.6-android.1（初代正式版）

- **版本**：`1.5.6-android.1`（`versionCode 1050601`）
- **平台**：Android 8.0+（`minSdk 26`，`targetSdk 37`），仅 `arm64-v8a`
- **渠道**：GitHub 直装（含应用内更新）
- **发布日期**：2026-12-19

## 下载

| 文件 | 大小 | SHA-256 |
| --- | ---: | --- |
| `pagekin-android-arm64-1.5.6-android.1.apk` | 53,635,171 B（51.15 MiB） | `ae76486aa161e7923c21674d17046f0398fea6499d734557185a9c4a8cd46f7b` |
| `pagekin-android-arm64-1.5.6-android.1.apk.sha256` | 108 B | 校验文件 |

校验（Windows PowerShell / cmd）：`certutil -hashfile pagekin-android-arm64-1.5.6-android.1.apk SHA256`；Linux / macOS：`sha256sum pagekin-android-arm64-1.5.6-android.1.apk`。

## 签名信息

- 签名证书 DN：`CN=YelinMoon Pagekin Android, OU=Android, O=YelinMoon, L=Changsha, ST=Hunan, C=CN`
- 证书 SHA-256 指纹：`7c7224c498af6d3079b4cf3179f0b58d451bb9219130e332ba96ee222b2435b3`
- 非 debug 证书（`isDebugCertificate=false`、`publishable=true`）；后续版本升级必须使用同一 keystore 签名。

## 安装说明

1. 下载 APK 后点击安装；首次安装需允许「安装未知来源应用」。
2. **如果你之前装过测试自签版**（`pagekin-selftest.jks` 签名的 debug / selftest release 包），由于签名不同无法覆盖安装：请先在旧版「设置 → 项目备份 / 导出与备份」中导出备份，再卸载旧版，安装本正式版后恢复。
3. 作品、模型配置与 API Key 均保存在应用私有目录，卸载会清除本地数据；「清除数据」不可恢复。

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

## 更新内容（初代正式版）

- **完整移植**：基于上游 Pagekin 1.5.6 渲染层，Capacitor 9.2.0 + `@capawesome/capacitor-nodejs`（Node.js 24.5.0 arm64）+ 自研 `PagekinPlatformPlugin` 原生插件承载系统能力；305 个生产通道 + 23 个 `host:*` 调试通道（release 默认关闭测试通道）。
- **写作闭环**：书房 / 新建作品 / 设定 / 架构 / 蓝图 / 正文编辑（含手机输入法 IME、Ctrl+S 落库）/ 生成与取消 / 审稿 / 修稿 / 定稿 / 版本历史 / 回收站。
- **模型与知识库**：AI 模型与检索模型配置、测试连接、流式生成；API Key 以 `enc:v1:` + Android Keystore（AES-256-GCM）加密落盘，不存明文；模型端点仅允许 `https://`（`http://` 仅回环/私网/`.local`）；知识库索引与检索。
- **数据与备份**：SAF 系统文件选择器导入导出、项目归档导出/恢复、WebDAV 备份（凭据由 Android Keystore 保护）；「数据与存储」页展示五类占用并支持清理缓存。
- **应用内更新**：GitHub Releases 检查更新 → 下载 → SHA-256 校验（fail-closed）→ 系统安装器安装；更新源已指向本仓库。
- **通知与后台**：3 个通知渠道、生成完成通知点击直达正文对应章节、`dataSync` 前台服务；应用关闭系统云备份与设备迁移（`allowBackup=false`）。
- **移动端界面**：底部导航 3 项（书房 / 运行 / 设置）、作品顶栏 + 横向阶段轨、资料抽屉、设置页选择器与**全部 `<select>` 统一为纸墨风格底部抽屉**、状态栏与页面实际底色融合（含深色主题与图标明暗联动）。
- **关于与支持**：关于与更新页含版本/更新/许可/隐私/源码提供说明与「关注与支持」（维护者霖、抖音号 YelinMoon、邮箱、微信赞赏码、项目仓库入口）。
- **外链**：官方主页 / GitHub Star / 模型服务商资源 / 问卷 / 帮助文档仅在你明确点击时通过系统浏览器打开（`Intent.ACTION_VIEW`，仅 `http/https`），不加载进应用内 WebView。
- **合规**：GPL-3.0-only；`LICENSE`、`NOTICES.md`、`PRIVACY.md`、`SOURCE_OFFER.md` 随包（`assets/public/`）并随仓库发布。

## 对应源码（GPL-3.0）

- 仓库：<https://github.com/yelinlinzlc/Pagekin-Android>
- 对应 tag 源码：<https://github.com/yelinlinzlc/Pagekin-Android/tree/v1.5.6-android.1>
- 上游桌面版：<https://github.com/EthanYoQ/Pagekin>（上游版权与 GPL 声明见 `LICENSE` 与 `安卓移植/release-docs/NOTICES.md`）

## 已知限制

- 仅提供 `arm64-v8a` APK；`x86_64` debug 包仅用于 MEmu 模拟器测试，不随 Release 分发。
- 正式签名 keystore 当前仅保存在维护者本机（`安卓移植/keystore/`，未提交仓库）；丢失后无法向已安装用户推送覆盖更新。
- Google Play 渠道包（`-PpagekinChannel=play`，无 `REQUEST_INSTALL_PACKAGES` 权限）另行用于 Play 上架，不在本 Release 附件中。
