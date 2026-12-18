# P0 决策门评审：Go / No-Go 结论

- 日期：2026-12-18
- 评审范围：路线 A（Capacitor 9 + `@capawesome/capacitor-nodejs` Node 24.5 宿主 + 原 React 渲染层 + Kotlin/Java 平台插件）的 10 条 PoC 硬门槛（定义见 `01_安卓移植工程量评估与计划.md` 附录 A）
- 实测环境：逍遥模拟器 MEmu 实例 0（`127.0.0.1:21503`）· Android 9（API 28）· x86_64 · WebView `com.android.chrome 104.0.5112.69` · 1080×1920 / 360 dpi（CSS 视口 480×830）
- 实测产物：
  - 原型壳：`android-app/build-output/pagekin-design-prototype-debug.apk`（13.68 MB）
  - Node 宿主 PoC：`poc/node-host/build-output/pagekin-poc-node-debug.apk`（370 MiB，含三 ABI + 测试依赖）
  - 平台能力 PoC：`poc/platform/build-output/pagekin-poc-platform-debug.apk`（4.8 MB）
  - 报告：`验收/P0-模拟器原型验证记录.md`、`验收/P0-Node宿主实测报告.md`、`验收/P0-平台能力实测报告.md`

## 结论

> **GO（Conditional）—— 继续路线 A，不切保底路线 B。**
> 三项独立 PoC 全部跑通：界面原型渲染（浏览器视口 + MEmu WebView）、Node 24.5 宿主（T1–T8 全过）、平台能力（12 通过 / 0 失败 / 2 记录项）。
> 附 5 条前置条件（均为工程实现项/真机复验项，不影响继续投入 P1/P2）：
> 1. **arm64 真机（Android 14/15）复验**：x86_64 模拟器无法覆盖 16 KB 页对齐、`dataSync` 前台服务限额、`POST_NOTIFICATIONS` 运行时弹窗、edge-to-edge/IME insets；上线前必须在实体 arm64 设备复验（目前 `adb devices` 里有一台无线设备，未获授权未动）。
> 2. **长任务编排下沉宿主**：Node PoC 实测显示应用退后台后 WebView 页面状态停住（Node 侧心跳 80/80 继续，页面停留在 count=71，resume 后才补收消息）——批量创作/多步工作流不能只依赖渲染层 `workflows`，需由宿主侧驱动 + 前台服务保活。
> 3. **返回键/生命周期**：平台 PoC 确认 Capacitor 默认不拦截返回键，`keyevent 4` 直接结束 Activity 并丢页面状态；P1 必须接 `OnBackPressedDispatcher` / `@capacitor/app` 做分层返回与退出保护。
> 4. **SQLite 语义适配层落地**：`node:sqlite` 实测可用（SQLite 3.50.3），但上游 71 个文件依赖 `better-sqlite3` API；`host/sqlite/` 适配层（并发子任务进行中）需通过语义测试后才能接入 P2。
> 5. **正式包 ABI/包体**：仅打 `arm64-v8a`、剔除测试依赖（`better-sqlite3` 约 28 MB 等）；当前估算约 130 MB，略高于 120 MB 目标，需在 P1 阶段做字体/资源/Node 裁剪评估。

## 一、10 条硬门槛逐条判定

| # | 门槛 | 实测证据 | 判定 |
| --- | --- | --- | --- |
| 1 | Node 24.5 运行时启动 | `@capawesome/capacitor-nodejs` 0.4.0 · Node `v24.5.0-capawesome.1` / arch x64 / android；冷启→`node-ready` 83 ms（`start()`→ready 71 ms；首次含资源拷贝约 295 ms）；APK 含 arm64-v8a / armeabi-v7a / x86_64 三套 `libnode.so` | ✅ 通过 |
| 2 | 桥接性能与正确性 | JSON 中文嵌套 echo 2 ms；1 MB 中文（3,145,728 UTF-8 字节）往返 **80 ms**（冷启首轮 332 ms），SHA-256 一致；2M/4M 字符 153/410 ms；50 条事件顺序 50/50（28 ms） | ✅ 通过（目标 ≤300 ms） |
| 3 | `node:sqlite` | 免 flag（仅 ExperimentalWarning），SQLite **3.50.3**；WAL、中文、`json_extract`/`json_each`、`STRICT`、`RETURNING`、事务回滚、`backup()`、关闭重开持久化全部通过；`better-sqlite3` 仅带桌面 prebuild，打开报 `MODULE_NOT_FOUND`（按计划替换） | ✅ 通过（真机同版本复验 + 适配层测试为条件 4） |
| 4 | `worker_threads` | eval Worker 就绪 19 ms；1e7 求和 9 ms，结果正确，worker threadId=2 ≠ main=0 | ✅ 通过 |
| 5 | LLM SSE 流式 | 真流式：10 条 tick 到达 305…3009 ms（跨度 2,704 ms，首字节 7 ms）；`AbortController` 取消后 1 ms 抛 `AbortError`，服务端 `slowClosedEarly=1` 停止推送；HTTPS `api.deepseek.com/v1/models` 返回 401（TLS 正常，56 ms） | ✅ 通过 |
| 6 | 灭屏/后台长任务 | 平台 PoC：`dataSync` 前台服务（`isForeground=true foregroundId=4201`）+ `PARTIAL_WAKE_LOCK`；切后台 + 灭屏 60s（`mWakefulness=Asleep`）期间进度持续，回前台 71/90、最终 90/90（90.003 s）；通知栏「停止」动作生效并回传 `taskStopped`；完成通知点击拉起 MainActivity；Node PoC：后台 80s 心跳 80/80、最大间隔 1.04 s | ✅ 通过（Android 9；30 分钟长跑与 Android 14/15 `dataSync` 限额留待条件 1） |
| 7 | WebView 后台工作流 | Node PoC：HOME 后台 60 s 期间 Node 心跳继续，但页面状态停在 count=71、WebView JS 被暂停，resume 后补收；平台 PoC：60s 窗口内 `setInterval` 无 >2.2s 间隔、`visibilitychange` hidden→visible 正常 | ⚠️ 有条件：不能依赖渲染层后台编排 → 宿主侧驱动批处理/长任务（条件 2） |
| 8 | 文件系统 / SAF | 应用私有目录读写正常（写 58B mode 600；datadir 外写 `EACCES`）；SAF `pickTextFile` 读 159B 中文+emoji 一致、超 64KB 拒绝 `FILE_TOO_LARGE`；`exportTextFile` 写出 `/sdcard/Download/pagekin-poc-export.txt` 174B 校验一致、无需存储权限 | ✅ 通过（项目 manifest 校验/归档 `lstat` 等 P2 复验） |
| 9 | 体积与合规 | 三套 ABI + 28 MB 测试依赖的 PoC APK 370 MiB；正式包 arm64-only 估约 130 MB（目标 ≤120 MB，需裁剪）；targetSdk 37 / minSdk 26；16 KB 页对齐仅能在 arm64 真机/工具检查；GPL 与第三方 notices 已有清单 | ⚠️ 有条件（条件 1、5） |
| 10 | 杀进程恢复 | Node/平台 PoC 未覆盖真实账本恢复；Keystore 已完成 `force-stop` 后跨启动解密验证（三次启动密文 SHA-256 一致）；上游已有 `fenceProjectSession`、生成账本、`unsaved-edits`、`recovery_candidates` 可在 P2 接入后做专项（`P4-4`） | ⚠️ 待 P2/P4 验证（非路线风险，属实现验收项） |

## 二、关键实测数据摘录

### Node 24.5 宿主（`poc/node-host/`，报告 42 KB）
- `process.version=v24.5.0`、`arch=x64`、`platform=android`；`app.datadir()=/data/user/0/com.pagekin.pocnode/files`；`os`: Linux 4.19.71+ / 8 CPUs / 5951 MB。
- 启动：Activity 冷启 476 ms；页面脚本→ready 81 ms / →node-ready 83 ms。
- 桥接：1 MB 中文往返 80 ms（Node→Page 32 / Page→Node 48）；4M 字符 410 ms，未测到上限。
- `node:sqlite`：免 flag；WAL/中文/JSON/STRICT/RETURNING/事务回滚/`backup()`/重开持久化全过；`better-sqlite3@13.2.0` require 成功但打开失败（仅桌面 prebuild）。
- 意外发现：`child_process.execSync / spawn` 在该运行时实测可用（与官方文档相反，属无文档保证行为）；MCP 仍按计划不依赖。
- 构建坑：Gradle `downloadLibnode` 直连 GitHub 失败，改用 `gh-proxy.com` 续传并按插件默认 SHA-256（`1aba9dc5…b5cc3b5`）校验通过，未改 `variables.gradle`。
- 仍在运行：宿主 SSE 服务（`127.0.0.1:8787`）+ `adb reverse tcp:8787`。

### 平台能力（`poc/platform/`，报告 39 KB）
- 本地插件 `PagekinPlatformPlugin`（Java）+ `TaskForegroundService` + `TaskActionReceiver`，已放进 `poc/platform/` 可复用。
- 设备信息：Android 9 (API 28)；ABI 列表含 x86_64/arm64-v8a 等；WebView 104.0.5112.69；insets top=54px bottom=0px。
- Keystore：AES-256-GCM（AndroidKeyStore 直接加密，12B 随机 IV + 16B tag）；3,996 字符（中文+emoji+生僻字）往返 6 ms；篡改密文 `DECRYPT_AUTH_FAILED`、非法 Base64 `INVALID_BASE64`、过短 `CIPHER_TOO_SHORT`；`force-stop` / 覆盖安装 / 返回键退出重开三次跨启动解密一致。
- 通知与前台服务：渠道 `background_task`(LOW) / `generation_done`(DEFAULT)；自动任务 8 次进度更新（约 1 s/次，总 8.07 s），显式任务 20s 精确 1 s/次；`dumpsys` 见 `isForeground=true`；通知动作「停止」停服务并让 WebView 收到 `taskStopped`；完成通知 4202 点击拉起 MainActivity；灭屏 60s 后台任务 90/90。
- 权限：`POST_NOTIFICATIONS`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK` 已声明；Android 9 直接 `granted`；SDK ≥33 运行时请求分支已写但无 13+ 设备未实测。
- SAF：pick/export 均实测通过（见门槛 8）。
- 返回键：默认不拦截，`keyevent 4` 结束 Activity、页面状态丢失 → P1 必须接分层返回与退出保护。
- 坑：该 PoC 工程里 CDP `Page.captureScreenshot` 在 WebView 上挂起，改用插件调试方法 `captureScreen`（`webView.draw` / `PixelCopy`，会阻塞 UI 1–2.3 s，不进生产）；Android 9 下 WebView 已在状态栏下方（高 1866px），按插件 insets 再 padding 会双重留白，Android 15 edge-to-edge 后才依赖 insets。

## 三、路线 A 保留的风险与缓解

| 风险 | 现状 | 缓解 / 触发回退条件 |
| --- | --- | --- |
| arm64 真机 + Android 14/15 未验 | 仅 Android 9 x86_64 模拟器 | P1 开始前/并行在 arm64 真机复验 Node 启动、`node:sqlite`、FGS `dataSync`、通知权限、16 KB 对齐；任一关键项在真机不可修 → 评估路线 B（Kotlin 宿主，43 人月中位） |
| 渲染层后台暂停 | Node PoC 实测 WebView JS 后台暂停；平台 PoC 60s 窗口定时器仍跑（测量口径不同） | 按最坏情况设计：批量/多步工作流由宿主生成运行时驱动（上游已有 `generation:begin-batch` 等通道），渲染层只订阅事件；事件缓冲 + 回前台 `generation:snapshot` 刷新 |
| 安装包 130 MB | 三 ABI + 测试依赖 370 MiB；arm64-only 估 130 MB | 仅 `arm64-v8a`、剔除测试依赖与 source map、字体按需/精简、R8 资源压缩；目标 ≤120 MB，必要时接受 130 MB 并记录 |
| 平台 PoC 截屏/CDP 差异 | 平台 PoC 工程 CDP 截屏挂起（Node PoC 与原型工程可截） | 仅影响自动化截图手段；真机验证用 MEmu 插件 `captureScreen` 或系统截图，不进生产 |
| `better-sqlite3` 语义迁移 | 适配层开发中（`host/sqlite/`） | 适配层全量语义测试 + 5 份 legacy SQL 夹具；若无法收敛，自编 arm64 预编译（+1–3 人月） |

## 四、下一步（P0 → P1/P2 并发）

1. **P1-2 桥接层整合**：新建统一工程（建议 `安卓移植/app/`，或从 `poc/node-host` 演进）合并 Node 宿主 + `poc/platform` 的 `PagekinPlatformPlugin`（Keystore/通知/FGS/SAF/deviceInfo），实现真实 `window.aiNovelAPI`（invoke/result/event/send/二进制编解码/取消/事件缓冲）与 `ipc-client` 对接；替换原型假数据。
2. **P1 平台壳补齐**：通知权限（SDK 13+）、分层返回/退出保护（`@capacitor/app` 或 `OnBackPressedDispatcher`）、安全区/IME insets 下发、更新机制骨架。
3. **P2 宿主层**：Electron API 垫片 + `host/sqlite/` 适配层接入上游 `electron/` 入口（esbuild 打包，alias 替换 `better-sqlite3`/`electron`），先打通「启动宿主 → 打开项目 → 读配置/作品列表」最小链路；随后 P2-5 通道接线、P2-6 生成运行时。
4. **arm64 真机复验**：需要一台可授权使用的 arm64 Android 14/15 真机（当前 `adb` 里的无线设备未动，等确认）。
5. **仍并行的子代理**：`host/sqlite/` SQLite 适配层、D3-5 CodeMirror 触摸化组件；上游 D3 后续（书房/运行/设置根页、正文逐域迁移）继续按 07 §6 推进。
