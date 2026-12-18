# 书童 Pagekin Android 隐私政策

> **版本**：2026-12-19（Android 独立重写版 `1.5.6-android.2`）；随 APK 打包为 `assets/public/PRIVACY.md`。
> **适用应用**：书童 Pagekin Android 独立重写版（基于 Pagekin 1.5.6 源码修改，非上游官方发布；包名 `com.pagekin.shutong`，GitHub 直装渠道与 Google Play 渠道）。
> **维护者 / 联系方式**：霖（抖音号 `YelinMoon`）· 邮箱 `3497683510@qq.com` · GitHub：<https://github.com/yelinlinzlc/Pagekin-Android/issues>
> **公开访问 URL**：<https://github.com/yelinlinzlc/Pagekin-Android>
> **生效日期**：2026-12-18；适用于对应 Release 及之后版本，直至更新。

书童 Pagekin Android 是一款**本地优先**的长篇写作工作台（Android 端独立重写，非上游官方发布）。本政策说明本应用如何存储、处理和对外传输你的数据，以及你享有哪些控制权。

## 1. 概要

- **本地优先**：作品、章节、项目数据库、知识库、设置与凭据默认保存在你的设备上（应用私有目录），由 Android 应用沙箱保护。
- **无账号、无遥测**：本应用不要求注册账号，不集成第三方广告、分析（统计）或崩溃上报 SDK，**不会向开发者/维护者服务器上传你的作品内容、提示词、模型 API Key、设备标识或使用统计**。
- **联网仅限你主动配置或触发的功能**：云端/本地模型服务、WebDAV 备份（如版本提供）与更新检查（仅 GitHub 直装渠道），详见 §3。
- **系统备份已关闭**：应用声明 `android:allowBackup="false"` 并排除云备份/设备迁移，本地数据不会被系统自动备份到云端或迁移到新设备；卸载或清除应用数据会删除本地数据，请提前导出备份。

## 2. 数据存储位置与内容

以下数据保存在应用私有目录（`/data/data/com.pagekin.shutong/`，即应用沙箱内 `files/`、`cache/`、`shared_prefs/` 与 WebView 数据目录）：

| 数据 | 位置 / 说明 |
| --- | --- |
| 作品与项目数据（章节、蓝图、角色、伏笔、统计、审稿批注等） | `files/projects/<项目名>/`（项目数据库 `.ai-novel/project.db` 等） |
| 知识库与向量索引 | 项目内 `.ai-novel/knowledge.db` 等 |
| 应用配置、模型列表与密钥 | `files/ai-novel-writer/`（如 `models.json`、`config.json`、`prompts/`）。**模型 API Key 以 `enc:v1:` + Android Keystore（AES-256-GCM）加密后保存，不在磁盘落明文**；Keystore 不可用时拒绝保存而非回退明文；仍依赖 Android 沙箱与 `allowBackup=false` 保护，共享设备或已 root 设备上可能被读取，请妥善保管设备。 |
| WebDAV 云备份凭据（如版本提供该功能） | 密码经 Android Keystore 包装的加密后存储在应用私有目录（`cloud-backup-credentials.json` 与 `shared_prefs/`）；如果 Keystore 不可用则仅保留在本次会话内存中，不写明文。WebDAV 端保存的备份文件由你与服务商控制。 |
| 任务通知状态 | `shared_prefs/pagekin_task_state.xml`（任务标题/进度，用于前台服务通知） |
| 系统文件选择器（SAF）持久化授权 | `shared_prefs/pagekin_saf_prefs.xml`（你授权访问的文档/目录 URI 记录）及临时导入目录 `files/saf-inbox/`、`files/saf-trees/`、`files/saf-saves/`；全部通过系统 DocumentsUI 选择，不申请存储权限 |
| 更新包缓存与临时文件 | `cache/updates/`（仅 GitHub 渠道下载的更新 APK/校验文件）、`files/tmp/` |
| WebView 本地数据 | 应用 WebView 数据目录（localStorage 中的外观设置等） |

应用不读取其他应用的私有数据；未声明存储读写、位置、相机、麦克风、通讯录、短信等敏感权限。

## 3. 网络请求与数据共享

本应用本身不运营用于收集用户内容的服务器。仅在以下场景发生网络通信，数据直接发送给你选择的服务提供方，**开发者/维护者不接收这些数据**：

1. **你配置的模型 / 向量 / 重排等第三方 API**（OpenAI 兼容、OpenAI Responses、Gemini、Anthropic、Ollama 等）：当你生成、续写、检查或测试连接时，相关提示词、作品上下文、所选模型与 API Key 会发送到你在设置中填写的服务端点；这些数据由该服务商按其隐私政策处理。请只配置你信任的服务商。
2. **你配置的 WebDAV 备份服务（如版本提供）**：上传/下载加密后的凭据与备份归档到你填写的 WebDAV 地址；WebDAV 传输本身**不是端到端加密**，服务商可读取备份内容，建议使用可信服务或自建服务器。
3. **更新检查（仅 GitHub 直装渠道）**：你在「设置 → 关于 → 检查更新」主动检查更新（或手动打开 Release 页面）时，应用访问 GitHub Releases API / 你配置的更新源获取最新版本信息与 `.sha256` 校验文件，不携带作品内容或设备标识；下载的更新 APK 暂存于应用缓存 `cache/updates/`，校验 SHA-256 后由系统安装器校验签名并安装。Google Play 渠道由 Google Play 商店管理更新，不访问 GitHub 更新源。
4. **本地 / 局域网模型服务**：请求发往 `localhost` 或你所在局域网的服务，不经过互联网。
5. **外部链接**：仅在你明确点击时（如关于页的 GitHub 主页/Star、模型服务商资源页、用户问卷、帮助文档、检查更新/Release 页面），应用通过 Android 系统浏览器（`Intent.ACTION_VIEW`，仅允许 `http`/`https`）打开对应网页，不会把外部页面加载进应用内 WebView，也不会自动打开浏览器；网页由你选择的浏览器按其隐私政策处理。

> **传输加密说明**：release 禁止 WebView 明文 HTTP 与 Android 明文网络配置（`usesCleartextTraffic=false`）。模型端点仅允许 `https://`；`http://` 仅放行回环地址（`localhost`/`127.0.0.1`/`::1`）、可信局域网私网网段（`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`fc00::/7`、`fe80::/10`）与 `*.local`；公网 `http://` 明文档端点会被宿主拒绝（`MODEL_ENDPOINT_INSECURE`）。通过 `http://` 局域网端点发送的数据不受加密保护。

**我们不收集/不共享**：我们不会收集或向任何第三方出售、出租你的作品内容、提示词、API Key、设备标识符（IMEI/Android ID/广告 ID）、精确位置、通讯录、照片或使用遥测数据。应用不含广告或第三方统计分析 SDK。上游桌面版的用量统计服务在 Android 版中被禁用/不注册。

## 4. Android 权限与用途

| 权限 | 用途 | 渠道 |
| --- | --- | --- |
| `INTERNET` | 访问你配置的模型/向量/重排服务、WebDAV（如提供）与更新源 | 两渠道 |
| `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC` | 在长任务（导出/归档/备份/向量构建等后台进度）期间维持前台服务通知；声明类型为 `dataSync`（随版本可能按商店政策调整类型与文案） | 两渠道 |
| `POST_NOTIFICATIONS` | 显示任务进度/完成通知（Android 13+ 需你授权；通知可能显示任务标题/进度，可在系统设置中关闭通知权限） | 两渠道 |
| `WAKE_LOCK` | 长时间生成/导出任务运行期间保持唤醒，任务结束后释放 | 两渠道 |
| `REQUEST_INSTALL_PACKAGES` | **仅 GitHub 直装渠道**：手动下载更新 APK 后调起系统安装器；首次需你在系统设置中允许「安装未知应用」。Google Play 渠道通过 Manifest overlay 移除此权限，由 Play 商店管理更新 | 仅 `github` |
| 系统文件选择器（SAF：`ACTION_OPEN_DOCUMENT` / `ACTION_CREATE_DOCUMENT` / `ACTION_OPEN_DOCUMENT_TREE`） | 导入/导出作品、备份与归档；不申请任何存储读写权限 | 两渠道 |
| `com.pagekin.shutong.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` | AndroidX 自动生成的 signature 级内部权限（非用户授权项） | 两渠道 |

未申请：位置、相机、麦克风、通讯录、日历、短信、电话、`READ/WRITE_EXTERNAL_STORAGE`、`QUERY_ALL_PACKAGES`。

## 5. 你的权利与数据删除

- **应用内删除**：使用应用内提供的项目删除/设置清除/断开备份等功能（若当前界面提供）。
- **清除全部本地数据**：系统设置 → 应用 → 书童 Pagekin → 存储 → **清除数据**，或直接**卸载应用**。由于系统备份已关闭，卸载或清除后应用私有目录内的作品、数据库、配置与凭据将被删除且无法恢复；请先在应用内导出项目/归档备份。
- **外部副本**：你通过系统文件选择器导出到设备/网盘的文件、上传到 WebDAV 的备份、发送给模型服务商的内容，需由你在相应存储位置或服务商处自行删除。
- **更新缓存**：`cache/updates/` 中的 APK 缓存可随清除缓存/清除数据删除。
- 如对本政策或数据处理有疑问，可通过邮箱 `3497683510@qq.com` 或 GitHub Issues（<https://github.com/yelinlinzlc/Pagekin-Android/issues>）联系维护者。

## 6. 儿童隐私

本应用面向长篇写作用户，不面向 13 岁以下儿童；我们不会主动收集儿童个人信息。若你使用第三方模型或 WebDAV 服务，请遵守相应服务商的年龄与内容条款。

## 7. 政策变更与声明

- 本政策随应用版本更新；重大变更会在 Release 说明或应用内显著位置提示。
- **发布说明**：本政策已按 `1.5.6-android.1` 实现核对（模型 API Key 以 `enc:v1:` + Keystore 加密、模型端点 HTTPS/私网策略、WebDAV 备份与 Keystore 凭据、前台服务与通知权限）。Google Play 数据安全表单申报仍需在 Play Console 逐项核对（不收集/不共享由开发者服务器处理；数据在设备端处理；用户主动发起的第三方传输需如实说明）。

## 8. 支持与关注

- 维护者：霖（抖音号 `YelinMoon`）；项目仓库：<https://github.com/yelinlinzlc/Pagekin-Android>；联系邮箱：`3497683510@qq.com`。
- 应用内「设置 → 关于与更新 → 关注与支持」展示抖音号与微信赞赏码（`sponsor-qr.png`）；赞赏完全自愿，不影响任何功能使用。
