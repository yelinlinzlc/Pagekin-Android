# P0-arm64 真机补测记录（续 P0-arm64 真机复验）

> 日期：2026-12-18 12:18–12:31 · 设备：**仅 V2238A**（`192.168.1.12:35619`，Android 15 / API 35 / arm64-v8a / 1080×2400 @480dpi / 3x / WebView 126，PAGE_SIZE 4096）；V2520A 未触碰。
> 上次报告：`P0-arm64真机复验_记录.md`（证据索引 `arm64/README.md`）。本次为设备解锁并重连无线调试后的补测，证据在 `验收/arm64/evidence/21*–49*`、`arm64/tools/q/*`。

## 一、做了什么

1. 用户解锁手机后重新连接 `adb connect 192.168.1.12:35619`；将系统 `screen_off_timeout` 从 `600000`（10 分钟）**临时**改为 `3600000`（60 分钟，测试结束后恢复原值；记录在案）避免安装/长测中途锁屏。
2. 重装最新 `saf-debug.apk`（= `pagekin-dev-shell-debug.apk`，389,564,987 B，SHA-256 `0A51FEBD2B8329F0424055CF9671BA3568F70DF7480D1751ABD99C1B377D11BE`，304 通道 = 282 上游 + 22 host，含 P2-11 真实 SAF）覆盖安装：`adb install -r` **117,749 ms** 成功（首次 555 s 失败是 9 分钟安装中屏幕超时锁屏导致系统 `INSTALL_FAILED_ABORTED: User rejected permissions`，调长超时后成功）。
3. 冷启动应用 → `launch TotalTime 746 ms / 895 ms`；页面 `document.visibilityState=visible`、`hasFocus=true`；真实移动壳书房首页（`data-mobile=true`，360×762 CSS 视口 @3x）；`host:runtime-info` **304 通道**。
4. 依次补测：解锁可见态 1MB 往返、通知运行时权限（拒绝 + 允许）、`dataSync` FGS 前后台与灭屏、返回键分层、横屏、Android 15 原生 SAF。

## 二、结果

### 1. 解锁可见态桥接延迟（`23_visible_latency.json`）
`visibility: visible / hasFocus: true`；`host:ping` 三次 33.8 / 19.2 / 20.8 ms。

| 载荷 | 锁屏 hidden 态（上次） | 解锁可见态（本次） |
| --- | ---: | ---: |
| 1 KB 中文 | — | 11.3 ms |
| 16 KB 中文 | — | 31.3 ms |
| 256 KB 中文 | — | 248.5 ms |
| **1 MB 中文字符（1,048,576 字 / 3 MB UTF-8）** | 4,922.6 / 5,740.4 / 5,253.0 ms | **936.2 ms** |
| 1 KB ASCII | — | 29.3 ms |
| 16 KB ASCII | — | 89.5 ms |
| 256 KB ASCII | — | 311.8 ms |
| 1 MB ASCII | — | 812.7 ms |

→ 锁屏 hidden 态的 4.9–5.7 s 主要是 WebView/JS 被后台节流（rAF 暂停、定时器拉长）；可见态 1 MB 中文 0.94 s，仍明显高于 MEmu x86_64（80 ms），主要受 arm64 真机桥接/JSON 序列化与设备性能影响。**P0 遗留「解锁可见态 1MB 复测」已补**。

### 2. Android 15 通知运行时权限（`24`–`33*`、`26/32` 两张截图、`arm64/evidence/32_notif_permission_dialog_allow_deny.png`）
- `pm revoke POST_NOTIFICATIONS` 后：`getNotificationStatus()` → `permissionGranted:false, notificationsEnabled:false`；**直接** `startForegroundTask()` → `{started:false, needsPermission:true, permissionGranted:false, permission:"POST_NOTIFICATIONS", sdkInt:35, reason:...}`，任务未启动（`task.running:false`）——正确拒绝。
- 经 `window.__pkPlatform.startForegroundTask()`（应触发 `ensureNotificationPermission`）：前台真实出现系统 `GrantPermissionsActivity` 弹窗（截图 `26_notif_permission_dialog_visible.png` 可见“书童 Pagekin 请求向您发送通知”+「允许」/「禁止且不再询问」）；`uiautomator` 拿到按钮 `permission_allow_button [270,1944][810,2082]`、`permission_deny_and_dont_ask_again_button [270,2106][810,2244]`。
- **拒绝分支**（点「禁止且不再询问」）：`ensureNotificationPermission()` resolve `{granted:false, state:"denied", requested:true, alreadyGranted:false, notificationsEnabled:false}`（用户操作耗时 21,243 ms）；权限变为 `granted=false, flags=[USER_SET|USER_FIXED|...]`；`startForegroundTask` 未启动。
- **允许分支**（清 flags 后重新弹出 `允许`/`禁止`）：点「允许」→ resolve `{granted:true, state:"granted", requested:true, notificationsEnabled:true}`（8,740 ms）；权限 `granted=true`；再调 `startForegroundTask`（`34_fgs_started.json`）→ `{started:true, needsPermission:false, permissionGranted:true, channelId:"background_task", notificationId:4201}`，`task.running=true, total=30`。
- → P0 遗留「通知权限可见态弹窗/拒绝分支/允许分支」全部补测通过。

### 3. `dataSync` 前台服务：后台/灭屏/停止（`35`–`41*`、`36_fgs_foreground_service.txt`、`37_fgs_background_15s.txt`、`38_fgs_screenoff_95s.txt`）
- 启动长任务（`fgs_long.js`，`total=1800`，文本「正在生成第 3 章（真机灭屏测试）」）后：
  - `dumpsys activity services`：`ServiceRecord com.pagekin.shutong/.TaskForegroundService`，**`isForeground=true foregroundId=4201 types=0x00000001`（dataSync）**，`startRequested=true`，`foregroundNoti=Notification(channel=background_task … flags=ONGOING_EVENT|FOREGROUND_SERVICE category=progress)`。
  - `dumpsys notification`：`NotificationRecord pkg=com.pagekin.shutong id=4201 importance=2`，`android.title=String (书童后台长任务)`、`android.text=String (正在生成第 3 章（真机灭屏测试） · 13/1800（1%）)`。
- **HOME 退后台 15 s**（launcher 为 `topResumedActivity`）：服务仍 `isForeground=true types=0x1`，通知 4201 仍在，进度 13/1800。
- **灭屏**：`input keyevent 26` → `mWakefulness=Asleep`、`deviceLocked=1`、`mHoldingDisplaySuspendBlocker=false`；等待 95 s 后检查：`mWakefulness=Awake`、`deviceLocked=0`（灭屏期间被唤醒/解锁，具体是谁触发未知；严格 95 s 灭屏时长未能保证），服务仍 **`isForeground=true types=0x1`**、通知 4201 仍在、**无** `ForegroundServiceDidNotStartInTimeException`/`MissingForegroundServiceTypeException`/`SecurityException`/`FATAL EXCEPTION`。
- 任务进度：`39/40/41` 三次查询：`progress` 0→218→253/1800，`elapsedMs` 218,939→253,708 ms → **每秒 1 次 tick 连续推进（253 次 / 253.7 s，无停滞）**；`startedAt` 12:22:42 至观测时刻 12:26:56。
- **观察到的风险**：在某次 `dumpsys power` 中看到 `PARTIAL_WAKE_LOCK 'pagekin:task' DISABLED (uid=10511 pid=25762) mIsFrozen`，即 vivo 在应用退后台一段时间后可能冻结进程（`mIsFrozen`）；虽然本次模拟 tick 未中断，但 **vivo 的省电冻结可能影响长时间后台任务**。建议：真机长任务期间保持前台服务 + 引导用户将书童加入电池白名单/后台高耗电允许；另外本测试任务是 Java `Handler` 计时器，**不代表 Node 宿主/WebView 在灭屏后台持续执行生成**（P0 PoC 已知 WebView JS 后台暂停；Node 宿主后台行为需真实生成链路在后台跑时另测）。
- **停止**：`stopForegroundTask()` → `wasRunning:true, stopReason:"plugin_call"`；`dumpsys activity services` 不再有 `TaskForegroundService`；`dumpsys power` 记录 `REL pagekin:task`；无崩溃。

### 4. 系统返回键分层（`42`–`44*`）
- 书房首页点击「设置」（`aria-label="设置"`）→ 真实设置页（AI 模型/检索模型/外观/分工模型/网络代理/提示词模板/写作 Skills/项目备份/关于与更新）。
- `input keyevent 4` → 回到书房首页；`getBackStats()`：`received:1, handledInApp:1, exitRequested:0, listenerAttached:true, appPluginAvailable:true, lastAction:"back:null->null"`。
- 书房根页再按 `input keyevent 4` → 回桌面 Launcher（`topResumedActivity=com.bbk.launcher2/.Launcher`），应用进程仍存活（未崩溃）；重启应用后 `getPersistedBackStats()`：`received:2, handledInApp:1, exitRequested:1, lastAction:"exit:not-ready"`。
- 小问题：根页退出时 `lastAction` 文本为 `"exit:not-ready"`（语义像“未就绪”其实是正常退出），仅诊断文案问题，计数正确。

### 5. 横屏 / edge-to-edge（`45_rotation_landscape.json`、`49_safearea_after_saf.json`）
- `wm user-rotation lock 1` 后：显示 `cur=2400x1080`、`ROTATION_90`；CSS 视口 **771×322 @3x**；`data-mobile=true`；`scrollWidth == clientWidth == 771`（无横向溢出）；随后 `wm user-rotation free` 恢复。
- `getSafeAreaInfo()`：`edgeToEdgeActive:false, appliedTop:false, appliedBottom:false`；`raw.insets.top=114px`（状态栏）、`bottom=0`；`webView.topOnScreenPx=114 → overlapsTopInset:false`、`bottomOnScreenPx=2400 → overlapsBottomInset:false`；CSS 变量 `--safe-top/--safe-bottom/--pk-inset-*` 均为 `0px`（因 WebView 未铺到系统栏下方，属预期而非漏注入；之前 ARM64-04 的“--safe-bottom 未注入”在此得到解释）。

### 6. Android 15 原生 SAF（`46*`–`48*`、截图 `46_documentsui_pick_activity.png`、`46c_documentsui_search.png`）
- 推送 fixture `saf-r15-fixture.txt`（48 B，SHA-256 `150223a71006f7a7…e6a30c`）到 `/sdcard/Download/`；`content call --uri content://media --method scan_file` 后 DocumentsUI 可见。
- 通过 CDP 调原生 `Capacitor.Plugins.PagekinPlatform.pickFiles({mimeTypes:['text/plain'], multiple:false, title:'选择测试文件'})` → 前台拉起 `com.android.documentsui/.picker.PickActivity`（Android 15 DocumentsUI 与 MEmu Android 9 不同：竖屏、底部抽屉、搜索框为 IME 输入）；搜索 `saf` 并点选 `saf-r15-fixture.txt` → 返回：
  `{canceled:false, files:[{path:"/data/data/com.pagekin.shutong/files/saf-inbox/mxshpslz-f0373d/saf-r15-fixture.txt", name:"saf-r15-fixture.txt", size:48, mime:"text/plain", uri:"content://com.android.providers.downloads.documents/document/msf%3A1000105200"}], session:"mxshpslz-f0373d", totalBytes:48}`；
  `adb shell run-as com.pagekin.shutong sha256sum <path>` = `150223a7…e6a30c`、48 字节，与 fixture 完全一致（流式暂存正确）。
- 再次调 `pickFiles` 后按系统返回键取消 → `{canceled:true, action:"pickFiles"}`（2,393 ms），应用回到前台、无异常。
- `getSafState()`：`inboxRoot=/data/user/0/com.pagekin.shutong/files/saf-inbox`、`treesRoot=.../saf-trees`，`persistedCount:0`（单文件 pick 走复制到 inbox 的临时授权，不持久化 URI；目录树授权的持久化在 MEmu `saf-e2e` 已验证）。
- 限制：真机上的 `dialog:select-knowledge-files`/拆书/导出目录等**完整上游 UI 全流程**尚未走（需先修 ARM64-01 能建项目），本次验证了原生 pickFiles 选择/取消与字节一致性；DocumentsUI 自动化在 Android 15 上依赖搜索框 IME（`input text` + `keyevent 66` 提交）与坐标点击。

## 三、仍未关闭 / 后续

- **ARM64-01**（`EACCES /tmp/VibeCodingScratch/ai-novel-writer`）：本次安装的 `saf-debug.apk`（10:49 构建）尚未包含修复；等 P2-12 新 APK 后需在 V2238A 上复验 `host:create-project`/`open-project`、读写、生成链路。
- **正文 IME/CodeMirror 走查**：因 ARM64-01 无法在真机建项（书房为空），未能进入正文编辑；待修复后补。
- **真实 Node 生成在灭屏后台的持续运行**：本次 FGS 测试的是 Java Handler 模拟任务与通知/服务保活，不是 Node SSE 生成；需真实生成 + 宿主侧驱动在后台/灭屏下另测。
- **vivo 后台冻结**：观察到 `mIsFrozen`/wakelock DISABLED，长任务需电池白名单或在报告/应用内提示。
- **16 KB 内核实跑**：V2238A 仍为 4K 页内核，只做静态 ELF `p_align=0x4000` + 4K 运行；真实 16 KB 页设备未覆盖。
- `screen_off_timeout` 仍为临时的 `3600000`（待 P2-12 真机复验后恢复 `600000`）。
- 系统 `wm user-rotation free` 已恢复；无其它系统设置改动；V2520A 未触碰。

## 四、P2-12 新 APK 复验（ARM64-01 关闭 + 真实 UI 建项 + IME 文本框）

> 2026-12-18 12:36–12:44 · V2238A（仍仅此一台）· 证据 `arm64/evidence/50*–62*`、`arm64/tools/q/arm64_create_project.js`、`click_new_project.js`、`new_project_choose_dir.js`、`click_create_project.js`、`new_project_state.js`、`form_fields.js`、`ime_prep.js`、`ime_state.js`、`library_state.js`

- **安装**：`adb install -r pagekin-dev-shell-debug.apk`（P2-12 构建，**387,623,836 B**，SHA-256 `92d125d3b5abe963a8c0d75aa98a445decddfc993a5f39503e61376a8f441d34`）无线成功，耗时 **57,497 ms**（屏幕未锁）；冷启动 `TotalTime 879 ms`，`topResumedActivity=com.pagekin.shutong/.MainActivity`。
- **323 通道**：`host:runtime-info` → `{total:323, upstream:301, test:22}`（debug 壳开启 22 条 `host:*` 测试通道；生产默认 `test=0` 为代码路径验证）。
- **ARM64-01 修复验证（已关闭）**：
  - `host:diagnostics().safeStorage` = `{available:true, backend:"android_keystore_cached_aes256gcm", real:true, source:"pk_master_key_file"}`；logcat `[host] keystore 已注入 source=pk_master_key_file backend=android_keystore_cached_aes256gcm real=true`、`[host] host runtime 启动完成 {"startMs":95,"importMs":197,"node":"v24.5.0","sqliteVersion":"3.50.3","schemaVersion":13,...}`；`run-as ls files/.pk-boot` → 不存在（一次性主密钥文件已被 Node 读取后删除，T3 生效）。
  - `host:create-project` **成功**：`projectId=157e8510-bf7e-4345-b203-8fcfc73c643d`，`projectPath=/data/data/com.pagekin.shutong/files/projects/真机ARM64复验`，`databasePath=.../.ai-novel/project.db`，timings `createDatabaseMs=420.7 / initDatabaseMs=39.3 / totalMs=471.8`（invoke 483.9 ms）。
  - `host:db-info`：`schemaVersion=13, userVersion=13, schemaCurrent=true, tableCount=55, viewCount=4, integrity="ok", foreignKeyCheckCount=0, journalMode="wal"`。
  - `files/tmp/VibeCodingScratch/` 由宿主创建；`files/projects/真机ARM64复验/.ai-novel/` 有 `project.db(675,840 B) + -wal + -shm + project.json + prompts`；logcat 无 `EACCES`/FATAL/`hostBootFailed`。→ **上次的 `EACCES mkdir '/tmp/VibeCodingScratch/ai-novel-writer'` 不再出现，ARM64-01 关闭。**
- **真实 UI 建项全链路（Android 15 SAF tree + upstream React）**：
  - 书房「新建作品」→ 弹出新建对话框（作品名/保存位置/选择/取消/创建作品）；CDP 填名 `真机ARM64新建` 并点「选择」→ `com.android.documentsui/.picker.PickActivity` 目录树选择器；在根目录点「下载」→「使用此文件夹」→ 系统确认「要允许书童 Pagekin 访问 下载 中的文件吗？」点「允许」→ 返回对话框（保存位置输入值=`下载`，创建作品可点）→ 点「创建作品」→ 进入真实工作区**设定页**（`真机ARM64新建 · 设定 还差 3 项 / 架构 未开始 / 蓝图 未开始 / 正文 未开始 / 类型·必填 / 篇幅 / 目标读者·必填 / … / 下一步：故事架构`）。
  - 磁盘：`files/saf-trees/753d8e8d8f/下载/真机ARM64新建/` 创建成功；截图 `arm64/evidence/57_after_create_project_ui.png`。
  - 说明：`host:create-project`（测试通道）创建的项目不会出现在书房最近列表（未走 SAF `project:create` 的 recent 登记）；随后经真实 UI + SAF 目录创建的项目正常进入工作区并落盘到 saf-trees 镜像。
- **IME 文本框（设定页核心大纲 textarea）**：
  - 点击 textarea（设备像素 528,1418）→ 软键盘弹出（`mInputShown=true`），WebView 视口高度 **762 → 472 CSS px**（缩 290 px），`visualViewport.height=472`、`innerHeight=472`、`docH=472`，焦点 `TEXTAREA`。
  - `adb shell input text "ARM64%sIME%stest%s2026"`（搜狗输入法）→ 值 `ARM64I MEtest 2026`（IME 分词插入空格）；候选栏态视口 694。截图 `arm64/evidence/61_ime_keyboard_open.png`。
  - 返回键：先收起键盘（`mInputShown=false`），视口回到 762，焦点留在 `TEXTAREA`，页面未被导航/未退出。
  - **未测**：CodeMirror 正文编辑器的 IME（进入正文需先完成设定→架构→蓝图→章节草稿流程，本轮未走完）；WebView 104/真机安全区与键盘叠加的 CodeMirror 细节待后续走查。
- **收尾**：`settings put system screen_off_timeout 600000` 已恢复原值（10 分钟）；`wm user-rotation free`；手机当前仍在书童设定页、Awake/Unlocked；V2520A 始终未触碰。

## 五、CodeMirror 正文编辑器 IME 真机走查（V2238A，P2-12 新包）

> 证据 `arm64/evidence/63*–83*`、`arm64/tools/q/{ide_probe,ide_seed,click_blueprint_tab,all_controls,click_more_blueprint,click_new_chapter,fill_blueprint,click_prose_tab,click_write_chapter,ide_create_draft,reload_page,click_continue_writing,cm_prep,cm_state,draft_check,draft_get}.js`、截图 `arm64/evidence/82_cm_editor_ime_portrait.png`

- **路径**：真实 UI 在「真机ARM64新建」工作区 → 蓝图阶段「更多蓝图操作 → 新建章节」→ 章节蓝图（标题「雨夜来客」、主角小目标、冲突与转折）→「保存此章」成功（toast「已保存」，阶段轨 **蓝图 1/100 章**）→ 正文阶段显示「第 1 章 · 雨夜来客 / 尚无草稿 / 写作此章」。上游在无草稿态没有「空白草稿」入口（`写作此章` 弹层要求已配置 AI 模型），故用 debug 测试通道 `host:draft-create` 写入草稿（id 1 / chapter 1 / v1 / 原始 28 字）→ 页面 reload → 书房显示最近作品「真机ARM64新建 · 继续写作」→ 点入 → 正文阶段 → 编辑器呈现「草稿 v1 · 28 字」与 CodeMirror（`.cm-editor` 存在），正文「雨夜的渡口只剩一盏灯。林舟把伞压低，听见身后有人踩着积水走近。」。
- **横屏 + 键盘（设备 771×322 @3x）**：设备在 `wm user-rotation free` 后因摆放方向处于横屏；点击编辑器后 `mInputShown=true`、焦点 `DIV.cm-content cm-lineWrapping`，`innerHeight/visualViewport.height` **322 → 92 CSS px**（键盘加候选栏约 230px）——横屏下编辑区仅剩 92px，功能可用但很局促（记录为体验问题，竖屏为主）。
- **竖屏 + 键盘（360×762 @3x，`wm user-rotation lock 0` 临时）**：点击编辑器（设备像素 408,1018）→ `mInputShown=true`，视口 **762 → 472 CSS px**；`adb shell input text "Hello%sCM%sIME%s2026"`（搜狗输入法）→ 文本插入 CodeMirror（输入法分词产生「雨夜的H了咯CMIME 20 26渡口只剩…」；标题栏字数 **28 → 36 字**）；候选栏态视口 694；截图 `82_cm_editor_ime_portrait.png`。
- **保存**：`adb shell input keycombination 113 47`（Ctrl+S）→ `host:draft-get 1` 返回 `wordCount:36, updatedAt:"2026-12-18 05:06:37", content:"雨夜的H了咯CMIME 20 26渡口只剩一盏灯。林舟把伞压低，听见身后有人踩着积水走近。"` → 编辑内容已落库。
- **收尾**：`wm user-rotation free` 已恢复；`screen_off_timeout=600000`；设备 Awake/Unlocked，书童在前台。
- **说明/遗留**：用 debug 测试通道 `host:draft-create` 准备草稿（真实 UI 无空草稿入口、无 AI 模型时无法「写作此章」）；Sogou 对 `adb input text` 的分词/插字属输入测试假象而非编辑器缺陷；横屏+IME 仅 92px 编辑区可作为后续 UX 优化点；**真实模型流式生成进编辑器**（非 mock）在真机上尚未走查；物理键盘/中文整句输入未专门验证。
