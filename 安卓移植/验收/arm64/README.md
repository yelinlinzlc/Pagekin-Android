# 验收/arm64/ 证据索引（P0-arm64 真机复验 · V2238A）

报告：`../P0-arm64真机复验_记录.md` ｜ 结构化证据：`../P0-arm64真机复验_证据.json`

| 路径 | 内容 |
| --- | --- |
| `01_v2238a_首次启动主界面.png` | 解锁态首次启动书房首页（adb screencap 1080×2400，10:21:44） |
| `02_v2238a_主界面_CDP.png` | 主界面 WebView CDP 截图（1080×2286，10:22:13） |
| `apk/pagekin-dev-shell-debug_20261218-1008.apk` | **已安装到 V2238A 的 debug 快照**（388,634,582 B；SHA-256 `527af9462f9764820fa0f5f555c2bef91a6b64f67292f3b1340eb6ad39a097bd`） |
| `apk/pagekin-arm64-release-legacy_20261218-0602.apk` | P1-9 早期 arm64-only release legacy（50,431,351 B；SHA-256 `fce1fab9a5f718356bc5b4dfda7b06daba03e75b0c6c431eff1c2f73fdd17cf8`），仅静态检查，未上真机 |
| `evidence/01_device_info.txt` | V2238A 设备/系统/WebView/屏幕/权限/设置只读值 |
| `evidence/02_package_dump_after_install.txt` | `dumpsys package com.pagekin.shutong` 全文（安装后） |
| `evidence/03_probe_page.json` | 页面 URL/API/插件/视口（360×762@3x） |
| `evidence/04_device_api_probe.json` | getDeviceInfo / getNotificationStatus / getBackHandlerState / getTaskStatus / getUpdateState |
| `evidence/05_host_probe.json` | Node v24.5.0 arm64、SQLite 3.50.3、294 通道（273+21）、host:diagnostics |
| `evidence/06_keystore_boot1.json` | Keystore 加解密、篡改/非法输入、主密钥指纹（boot1） |
| `evidence/07_keystore_boot2_after_forcestop.json` | force-stop 后原密文解密成功、主密钥指纹一致（boot2） |
| `evidence/08_coldstart_timestamps.json`、`10_coldstart_timings.txt`、`10_coldstart2_after_forcestop_locked.json` | 安装 196.8s、冷启 TotalTime 774/778ms、RSS |
| `evidence/09_layout_edgesafe.json` | safeArea/insets/WebView 几何/底栏 DOM 坐标/未注入变量=0px |
| `evidence/11_host_echo_1mb_concurrency_errors.json` | echo 语义、1MB 中文 3 次 4922.6/5740.4/5253.0ms、20 并发 58.6ms、错误封套 |
| `evidence/12_host_latency_hidden.json`、`18_host_latency_visible_during_grant.json` | 1KB–1MB 往返延迟梯度（锁屏 hidden 态） |
| `evidence/13_hidden_timer_and_js_cost.json` | hidden 态 rAF 暂停、setInterval 10ms×5=4000ms、JS JSON 成本 |
| `evidence/14_sqlite_project_roundtrip.json` | `host:create-project` 失败返回 `HANDLER_ERROR/IPC_HANDLER_FAILED` |
| `evidence/14b_create_project_error_probe.json` | 复测同错误 + diagnostics（project.open=false） |
| `evidence/14c_failed_project_db_inspect.txt`、`evidence/_failed_project.db` | 失败后残留 project.db 离线检查：user_version 13、55 表+sqlite_sequence、4 视图、integrity ok、FK 0 |
| `evidence/15_elf_align_readelf.txt` | 两个 APK 的 arm64 `.so` 全部 PT_LOAD `p_align=0x4000` |
| `evidence/15b_apk_static_checks.txt` | SHA-256、badging、Manifest、权限（play 渠道无 REQUEST_INSTALL_PACKAGES）、zipalign -P 16、apksigner、包内容 |
| `evidence/16_logcat_host_create_project_eacces.txt` | logcat：EACCES mkdir `/tmp/VibeCodingScratch/ai-novel-writer` 完整栈、event-loop-lag 2203ms、host 内存诊断 |
| `evidence/17_notif_ensure_locked.json`、`17b_notif_grant_activity_evidence.txt` | 通知权限首次未授权；ensureNotificationPermission 拉起 `GrantPermissionsActivity`（任务栈/resumed 输出）但被锁屏遮挡 |
| `evidence/19_notif_after_pm_grant.json` | `pm grant` 后 granted=true、ensure 立即返回 alreadyGranted |
| `evidence/19b_lock_state_evidence.txt`、`evidence/_lock_ui*.xml`、`evidence/_lock_state*.png`、`evidence/_state_now.png` | 安全锁屏（混合密码 bouncer）、解锁尝试、10:50 失联经过 |
| `evidence/20_notif_denied_behaviour.json` | **仅 CDP 错误日志（no /json list），非测试结果** |
| `evidence/_crop_bottom*.png` | 底部导航与手势条像素分析裁剪 |
| `tools/cdp.mjs` | V2238A 专用 CDP 驱动（serial 白名单；调用前 KEYCODE_WAKEUP） |
| `tools/q/*.js` | 各测试注入表达式源码（可复现） |
| `tools/inspect_db.py` | 残留 project.db 只读检查脚本 |
| `tools/mt/MultiSwipe.java`（+classes.dex/class） | 按锁屏提示注入双指上滑的临时工具（未解锁成功；未修改系统设置） |
| `tools/mt/`、`evidence/_so_tmp/` | `_so_tmp` 提取的临时 .so 副本已清理（readelf 结果保留在 `15_elf_align_readelf.txt`） |

> 注：设备在 10:25 后处于安全锁屏态，10:50 起无线调试端口 35619 不再接受连接（ping 可达），所有后续锁屏态数据均通过 `KEYCODE_WAKEUP` + CDP 获取；V2520A 在范围变更后未再触碰。

## 补测证据（2026-12-18 12:18–12:31，V2238A 解锁后；详见 `../P0-arm64真机补测_记录.md`）

| 路径 | 内容 |
| --- | --- |
| `evidence/21_after_saf_install_probe.json` | 重装 saf-debug.apk（304 通道）后页面/桥接探测（可见态、aiNovelAPI、插件） |
| `evidence/22_device_apis_after_saf.json` | 设备 API 探测（通知/任务/返回/更新状态） |
| `evidence/23_visible_latency.json` | 解锁可见态延迟：1MB 中文 **936.2ms**、1MB ASCII 812.7ms、16KB 中文 31.3ms、256KB 中文 248.5ms、1KB 中文 11.3ms、ping 19–34ms |
| `evidence/24_notif_revoked_direct.json` | revoke 后直接 `startForegroundTask` 被拒：`started:false, needsPermission:true`，任务未启动 |
| `evidence/25_fgs_wrapped_trigger.json`、`26_notif_permission_dialog_visible.png` | 经 `__pkPlatform.startForegroundTask` 触发系统权限弹窗（GrantPermissionsActivity，截图可见） |
| `evidence/27_after_notif_denied.png`、`28_fgs_wrapped_result_denied.json` | 弹窗等待态（首次未点中）与 wrapped 结果占位（后被 30/33 取代） |
| `evidence/29_notif_trigger2.json`、`30_notif_denied_result.json` | 第二次请求弹窗；点「禁止且不再询问」→ `granted:false, state:"denied", requested:true`（21.2s）；权限 `USER_FIXED` |
| `evidence/31_notif_trigger_allow.json`、`32_notif_permission_dialog_allow_deny.png`、`33_notif_allowed_result.json` | 清 flags 后再弹窗（允许/禁止）；点「允许」→ `granted:true, state:"granted"`（8.7s） |
| `evidence/34_fgs_started.json` | `startForegroundTask` 成功：`started:true, needsPermission:false, notificationId:4201`，任务 running total=30 |
| `evidence/35_fgs_long_started.json`、`36_fgs_foreground_service.txt` | 长任务（total=1800）启动；`TaskForegroundService isForeground=true foregroundId=4201 types=0x1`（dataSync） |
| `evidence/37_fgs_background_15s.txt` | HOME 退后台 15s：仍 isForeground=true，通知 4201 标题/文本（13/1800） |
| `evidence/38_fgs_screenoff_95s.txt` | 灭屏后 95s 观察：服务仍 isForeground=true types=0x1、通知 4201 在；设备已 Awake/unlocked（灭屏时长不严格） |
| `evidence/39_fgs_status_after_screenoff.json`（无 /json list）、`40_fgs_status_refg.json` | 回前台后任务 progress 218/1800、elapsedMs 218,939（1/s 无停滞） |
| `evidence/41_fgs_stopped.json` | `stopForegroundTask` → `wasRunning:true, stopReason:"plugin_call"`，服务移除、wakelock REL |
| `evidence/42_back_open_settings.json`、`43_back_after_settings.json`、`44_back_persisted.json` | 返回键：设置→书房 `handledInApp:1`；根页→桌面 `exitRequested:1`（`lastAction:"exit:not-ready"`）；重启后 persisted 保留 |
| `evidence/45_rotation_landscape.json` | 横屏 `wm user-rotation lock 1`：viewport 771×322 @3x，`data-mobile=true`，scrollWidth==clientWidth==771 |
| `evidence/46_saf_pick_trigger.json`、`46_documentsui_pick_activity.png`、`46c_documentsui_search.png`、`47_saf_pick_result_r15.json` | Android 15 原生 SAF `pickFiles`：DocumentsUI PickActivity → 选 `saf-r15-fixture.txt` → 暂存 48B SHA 一致（`run-as sha256sum`） |
| `evidence/48_saf_pick_trigger.json`、`48_saf_pick_cancel_result.json` | 再次 pickFiles 后返回键取消 → `{canceled:true, action:"pickFiles"}`（2,393ms） |
| `evidence/49_safearea_after_saf.json` | `getSafeAreaInfo`：`edgeToEdgeActive:false`，insets top=114px，WebView top=114 不重叠，CSS `--safe-*`=0px 属预期 |
| `tools/q/notif_trigger.js`、`notif_result.js`、`notif_denied_direct.js`、`fgs_start.js`、`fgs_status.js`、`fgs_stop.js`、`fgs_long.js`、`fgs_wrapped_trigger.js`、`fgs_wrapped_result.js`、`back_settings_open.js`、`back_status.js`、`back_persisted.js`、`viewport.js`、`saf_pick_trigger.js`、`saf_pick_result.js`、`safearea.js` | 补测用 CDP 注入脚本 |
| `tools/ui_texts.py` 等（主 Agent 临时脚本在 `D:\Temp\opencode\`） | UI dump 解析辅助 |

> 补测期间：`settings put system screen_off_timeout 3600000`（原 600000，待 P2-12 新包真机复验后恢复）；`wm user-rotation free` 已恢复；V2520A 未触碰；`adb install -r` 重装 saf-debug.apk 成功耗时 117,749 ms（首次 555 s 因屏幕自动锁屏被 `INSTALL_FAILED_ABORTED: User rejected permissions` 拒绝）。

## P2-12 新 APK 复验证据（12:36–12:44）

| 路径 | 内容 |
| --- | --- |
| `evidence/50_arm64_create_project.json` | 新 APK（323 通道，SHA `92d125d3…`）`host:create-project` 成功（483.9 ms）+ `host:db-info`（v13/55 表/4 视图/integrity ok/WAL）+ diagnostics（`source:"pk_master_key_file"`, `real:true`） |
| `evidence/51_library_state_after_project.json` / `51_library_after_project.png` | 书房状态（测试通道建的项目不进最近列表，书架仍空） |
| `evidence/52_click_new_project.json`–`57_after_create_project_ui.json` / `57_after_create_project_ui.png` | 真实 UI：新建作品对话框 → SAF 目录树选「下载」→ 允许 → 保存位置「下载」→ 创建作品 → 工作区设定页 |
| `evidence/58_setup_form_fields.json`、`59_ime_prep.json`、`60_ime_focused_before_type.json`、`61_ime_after_type.json`、`61_ime_keyboard_open.png`、`62_ime_after_back.json` | IME：textarea 聚焦后键盘弹出、视口 762→472、输入文本 `ARM64I MEtest 2026`、返回键收键盘回到 762 |
| `tools/q/arm64_create_project.js`、`click_new_project.js`、`new_project_choose_dir.js`、`click_create_project.js`、`new_project_state.js`、`library_state.js`、`form_fields.js`、`ime_prep.js`、`ime_state.js` | 复验脚本 |

## CodeMirror 正文 IME 走查证据（V2238A，P2-12 新包）

| 路径 | 内容 |
| --- | --- |
| `evidence/63_ide_probe.json` | `host:diagnostics` 显示 UI 打开的 SAF 项目 `files/saf-trees/753d8e8d8f/下载/真机ARM64新建` open=true / schema 13 / 323 通道 |
| `evidence/64_ide_seed.json` | 直接用 `db:blueprint-upsert`/`db:draft-create` 调试失败 `PROJECT_SESSION_REQUIRED`（db 通道末参需会话上下文，UI 自动附带） |
| `evidence/65*–69*` | 真实 UI：蓝图阶段 → 更多蓝图操作 → 新建章节 → 章节蓝图填「雨夜来客」+ 主角目标/冲突 → 保存此章（蓝图 1/100，已保存） |
| `evidence/70*–71*` | 正文阶段：第 1 章·雨夜来客，尚无草稿；「写作此章」弹层要求配置 AI 模型 |
| `evidence/72_ide_create_draft.json` | debug 测试通道 `host:draft-create` 创建草稿 id 1（chapter 1 / v1 / 内容 28 字） |
| `evidence/73*–76*` | 页面 reload → 书房「继续写作」→ 工作区 → 正文阶段显示「草稿 v1 · 28 字」+ `.cm-editor` |
| `evidence/77*–78*` | 横屏 771×322 下点击 CodeMirror：`mInputShown=true`，视口 322→92 CSS px（记录：横屏+键盘编辑区仅 92px） |
| `evidence/79*–81*` | 竖屏 360×762：点击编辑器视口 762→472；输入 `Hello CM IME 2026` → CM 文本变化、字数 28→36 |
| `evidence/82_cm_editor_ime_portrait.png`、`82_cm_after_ctrl_s.json`、`83_draft_get_after_type.json` | 截图；Ctrl+S（`input keycombination 113 47`）后 `host:draft-get 1`：`wordCount=36, updatedAt=05:06:37, content=雨夜的H了咯CMIME 20 26渡口只剩…`（已落库） |
| `tools/q/cm_prep.js`、`cm_state.js`、`draft_check.js`、`draft_get.js`、`reload_page.js`、`click_continue_writing.js` 等 | 走查注入脚本 |
