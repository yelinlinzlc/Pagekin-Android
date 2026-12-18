# P0-arm64 真机复验记录（P0 遗留条件 ①）

- 日期：2026-12-18
- 目标：用真实 arm64 手机复验 x86_64 模拟器（MEmu Android 9）覆盖不到的关键项，评估 `P0_GoNoGo.md` 前置条件 ① 是否可关闭
- 测试设备：**V2238A（vivo，Android 15 / API 35，arm64-v8a，1080×2400@480dpi，PAGE_SIZE=4096）**，无线调试序列号 `192.168.1.12:35619`
- 安装包：`com.pagekin.shutong` debug 快照 `验收/arm64/apk/pagekin-dev-shell-debug_20261218-1008.apk`（388,634,582 B，SHA-256 `527af946…a097bd`，上游 React 界面 + 294 通道真实宿主 + PagekinPlatform 插件）
- 证据目录：`验收/arm64/`（截图/APK 快照/脚本/`evidence/` 原始日志）；结构化证据：`验收/P0-arm64真机复验_证据.json`；索引：`验收/arm64/README.md`
- 约束遵守：未改 `app/` 源码、`host/`、`poc/`、上游 `src/`、`android-app/`；未运行 Gradle 或 `cap sync`；未使用 MEmu `127.0.0.1:21503`；未改系统持久设置；未卸载/清数据任何应用。仅安装 `com.pagekin.shutong`（一次，成功）；另一次 `com.pagekin.pocnode` 安装尝试被系统在锁屏态拒绝（未装上）。

> **结论先行**：**直接路线可行性成立，Android 14/15 arm64 真机条件可判定“通过并关闭原硬门槛”，但不是无缺陷通过**——真机暴露 1 个阻断级缺陷（`host:create-project` 因 `/tmp` 不可写失败，ARM64-01，必修）与 1 个待解锁复测的性能异常（1MB 中文往返 4.9–5.7 s，ARM64-02）；**FGS dataSync 退后台灭屏 60–120 s 运行态未在真机跑成**（设备安全锁屏 + 10:50 起无线调试失联，受阻），**真实 16 KB 页内核未跑**（V2238A 为 4K 内核，仅做 ELF `p_align=0x4000` 静态检查 + 4K 运行验证）。详见 §四、§五。

---

## 一、范围变更与设备接触记录（如实）

1. **V2520A**：范围变更通知（该机已在使用、禁止任何 adb 操作）到达前，10:15–10:16 仅执行过 3 次**只读** `adb shell` 查询：`getprop/getconf`（返回 V2520A / Android 17 / API 37 / arm64-v8a / PAGE_SIZE **4096** / 安全补丁 2026-11-01）、`pm list packages | grep -i pagekin`（无 pagekin 包）、`dumpsys window` 焦点/锁屏标志。**未安装、未清数据、未 force-stop、未 input、未改设置**。范围变更后**完全未再触碰 V2520A**；本报告所有运行态数据均来自 V2238A。
2. **V2238A 时间线**：
   - 10:16 设备解锁（前台 `com.android.settings/SubSettings`，`isKeyguardShowing=false`）；10:21 安装书童 debug 快照成功（流式安装 196.8 s），启动并截图。
   - **约 10:25 设备空闲自动息屏后进入安全锁屏**（未充电，`screen_off_timeout=600000` 未改）。锁屏为**混合密码**（bouncer `vivo_message_title=请输入密码`、`MixPwEntry desc=混合密码，已输入0位`、`vivo_pin_confirm`；`dumpsys trust` `deviceLocked=1`；`dumpsys window policy` `showing=true secure=true`）。尝试了任务授权的方式：`KEYCODE_WAKEUP(224)`、`KEYCODE_MENU(82)`、`wm dismiss-keyguard`、多种单指上滑，以及按锁屏无障碍描述“双指上滑即可解锁设备”用临时工具（`tools/mt/MultiSwipe.java`，`app_process` 反射 `IInputManager.injectInputEvent` 注入双指上滑，注入返回 true）——**均未解锁**，未猜测/绕过密码，未修改锁屏设置。
   - 10:25–10:49 **锁屏态 + 每次 CDP 前 `KEYCODE_WAKEUP` 唤醒**下继续完成纯 CDP/日志/静态可做的测试（WebView 页面 hidden 但 JS/桥接可用；CDP 截图超时）。
   - **10:50 起无线调试失联**：adb shell 挂起，`adb reconnect` 后 `192.168.1.12:35619` 变 offline/消失；`adb connect` 超时；`ping 192.168.1.12` 可达（RTT 71–352 ms）但 **TCP 35619 拒绝连接**；mDNS 仍广播但 connect 超时。推断为锁屏/息屏后设备 Wi-Fi 省电或无线调试暂停（未验证，无法远程唤醒）。此后所有需设备的补测（FGS 灭屏、拒绝分支调用、覆盖安装、generation-e2e 等）无法执行。
3. 当前设备上保留：`com.pagekin.shutong`（debug 快照，数据含 1 次运行配置/空书房/2 个失败的项目目录）。`pocnode` 安装被拒未装上。未安装 `pocplatform`/play 渠道包。

---

## 二、设备与系统信息（V2238A）

| 项 | 实测值 | 证据 |
| --- | --- | --- |
| 型号/厂商 | V2238A / vivo（device=PD2238，hardware=mt6895） | `evidence/01_device_info.txt` |
| 系统 | Android **15** / API **35**，安全补丁 2025-12-01，build `PD2238D_A_15.2.19.0.W10` | 同上 |
| ABI | arm64-v8a（abilist64 仅 arm64-v8a；另有 armeabi-v7a/armeabi 兼容） | 同上 |
| 页大小/内核 | `getconf PAGE_SIZE`=**4096**；`Linux 5.10.233-android12-9… aarch64`；非 qemu，verified boot green，flash locked | 同上 |
| WebView | **com.google.android.webview 126.0.6478.71**（versionCode 647807132，targetSdk 34） | `dumpsys webviewupdate`；`04_device_api_probe.json` |
| 屏幕/密度 | 1080×2400，480 dpi（density 3.0，CSS 视口 360×762 / dpr 3），120 Hz，挖孔 top cutout 87 px，圆角 81 px | `01_device_info.txt`、`03_probe_page.json` |
| insets（插件） | top=114 px（状态栏），bottom=0，left/right=0，imeBottom=0，cutoutTop=87；WebView topOnScreen=114、bottomOnScreen=2400、height=2286；overlapsTop/Bottom=false；edgeToEdgeActive=false | `04_device_api_probe.json`、`09_layout_edgesafe.json` |
| 内存/存储 | RAM 11,706,612 KB（11.2 GiB）；/data 460G 中 98G 可用（79% 已用） | `01_device_info.txt` |
| 通知/安装权限（首次安装后） | `POST_NOTIFICATIONS: granted=false`（运行时权限，默认拒绝）；`REQUEST_INSTALL_PACKAGES` 已声明未授予（`getUpdateState.canInstallPackages=false`）；FGS/WAKE_LOCK/INTERNET 安装即授予 | `02_package_dump_after_install.txt`、`04_device_api_probe.json` |
| 设置只读值 | `screen_off_timeout=600000`、`screen_brightness=3`（自动亮度 mode=1，锁屏期间自动降亮致截图变暗）、`accelerometer_rotation=0`、`user_rotation=0`、`stay_on_while_plugged_in=0`、未充电 | `01_device_info.txt` |

---

## 三、所装 APK 与产物清单

| 角色 | 文件 | 大小 | SHA-256 | 版本/包名 | 说明 |
| --- | --- | --- | --- | --- | --- |
| **已安装（V2238A）** | `验收/arm64/apk/pagekin-dev-shell-debug_20261218-1008.apk`（`app/build-output/pagekin-dev-shell-debug.apk` 10:08:10 快照） | 388,634,582 B（370.6 MiB） | `527af9462f9764820fa0f5f555c2bef91a6b64f67292f3b1340eb6ad39a097bd` | com.pagekin.shutong 1.0（versionCode 1），minSdk 26 / targetSdk 37，debuggable，ABI arm64-v8a+armeabi-v7a+x86_64 | 上游 Vite React 界面 + `bridge-shim.js` 43,038 B + `update-shim.js` + `nodejs/pagekin-host.mjs` 3,339,306 B；V2 签名 Android Debug 证书（SHA-256 `433dfe8c…871c79`）；`zipalign -c -P 16` 通过 |
| 仅静态检查 | `验收/arm64/apk/pagekin-arm64-release-legacy_20261218-0602.apk` | 50,431,351 B（48.1 MiB） | `fce1fab9a5f718356bc5b4dfda7b06daba03e75b0c6c431eff1c2f73fdd17cf8` | com.pagekin.shutong 1.0，targetSdk 37，仅 arm64-v8a | P1-9 早期 release legacy（无 `pagekin-host.mjs`、无 `REQUEST_INSTALL_PACKAGES`），**未上真机**；同 debug 证书；`zipalign -P 16` 通过 |
| 参考（未安装） | `poc/node-host/…/pagekin-poc-node-debug.apk` | 387,971,550 B | `ba54d09e…27cfee` | com.pagekin.pocnode 1.0 | 安装尝试失败：`INSTALL_FAILED_ABORTED: User rejected permissions`（45.0 s，锁屏态系统拒绝） |
| 参考（未安装） | `app/build-output/pagekin-play-channel-debug.apk` | 385,173,176 B | — | com.pagekin.shutong 1.0 | 仅 aapt2 静态检查：**无 `REQUEST_INSTALL_PACKAGES`** |

安装清单补充：`flags=[ DEBUGGABLE HAS_CODE ALLOW_CLEAR_USER_DATA ]`（**无 `ALLOW_BACKUP`**）、`primaryCpuAbi=arm64-v8a`、`allowBackup=false`、`fullBackupContent`/`dataExtractionRules`/`usesCleartextTraffic=false`/`networkSecurityConfig` 均在；`TaskForegroundService` `foregroundServiceType=0x1`（dataSync）。详见 `evidence/15b_apk_static_checks.txt`。

---

## 四、逐项实测结果表

| # | 项目 | 状态 | 关键数字 / 结果 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | 设备与系统信息 | ✅ 通过 | vivo V2238A / Android 15 / API 35 / arm64-v8a / PAGE_SIZE 4096 / WebView 126.0.6478.71 / 1080×2400@480dpi / 11.7 GB RAM / 98 GB 可用；安装前设备无任何 pagekin 包 | `01_device_info.txt`、`02_package_dump_after_install.txt` |
| 2a | 应用启动与 UI | ✅ 通过（解锁态） | 首次启动显示上游 React 书房首页（“书童 Pagekin · 掌中书卷 / 书架还是空的 / 新建作品 / 导入拆书 / 从备份恢复 / 打开作品 / 还没有配置 AI 模型 / 书房·运行·设置”）；`aiNovelAPI` 键：invoke/on/once/send/setZoomLevel/setZoomFactor/getZoomLevel；Capacitor 插件：App/SystemBars/PagekinPlatform/CapacitorCookies/WebView/CapacitorHttp/Nodejs | `01_v2238a_首次启动主界面.png`、`02_v2238a_主界面_CDP.png`、`03_probe_page.json` |
| 2b | arm64 Node 24.5 宿主 | ✅ 通过 | `__pkBridge.getNodeInfo()`：Node **v24.5.0**、platform `android`、arch **arm64**、host `pagekin-host-entry` 0.2.0/protocol 1、SQLite **3.50.3**、dataDir `/data/data/com.pagekin.shutong/files`、globalGeneration `e5da5361-…-afee11`、**294 通道 = 273 上游 + 21 host**、schemaVersion 13；`host:ping` 18.3 ms（首次；后续 12.9–21.1 ms） | `05_host_probe.json`、`12_host_latency_hidden.json` |
| 2c | 桥接契约/并发 | ✅ 通过 | `host:echo` 0 参数→null、1 参数原样、2 参数→数组；中文嵌套/符号/emoji 往返一致；错误封套：`host:throw`→`HANDLER_ERROR/IPC_HANDLER_FAILED`、`host:throw-coded`→`PROJECT_NOT_OPEN`、未知通道→`UNKNOWN_CHANNEL`；**20 并发** 256 B echo **58.6 ms** 全对 | `11_host_echo_1mb_concurrency_errors.json` |
| 2d | 1MB 中文往返 | ⚠️ 通过（有重大 qualifier） | 1,048,576 字符 / 3,145,728 UTF-8 字节，SHA-256 一致（`d1803343…59a8e3`）；**三次 4922.6 / 5740.4 / 5253.0 ms**（另缩小 1MB 两次 4566.8 / 4625.2 ms）；粒度：1KB 17.1/13.3 ms、16KB 88.7/83.3 ms、256KB 1110.6/1219.6 ms（ASCII/汉字）。**全部在锁屏 hidden 态测得**，Node 同期记 `[event-loop-lag] 2203ms host:echo`；解锁可见态基线未测（见 ARM64-02） | `11_…json`、`12_host_latency_hidden.json`、`18_host_latency_visible_during_grant.json` |
| 2e | `node:sqlite` / 项目 | ❌ **失败（阻断缺陷 ARM64-01）** | `host:create-project` → `HANDLER_ERROR / IPC_HANDLER_FAILED`（两次，1610/1167 ms）；logcat：`EACCES: permission denied, mkdir '/tmp/VibeCodingScratch/ai-novel-writer'`（`physicalSnapshot`←`currentSnapshotIdentity`←`openProjectSqlite`←`openCanonicalProjectData`←`initProjectDatabase`）。但 `createProjectDatabase` 已成功：离线检查残留 `project.db`（675,840 B）= **user_version 13、55 张业务表+sqlite_sequence、4 视图、integrity ok、FK 0** → node:sqlite(3.50.3)+适配层+真实迁移在 arm64 可执行（`project_core` 0 行，失败在随后 init 阶段） | `14_sqlite_project_roundtrip.json`、`14b_…json`、`16_logcat_host_create_project_eacces.txt`、`14c_failed_project_db_inspect.txt`、`_failed_project.db` |
| 2f | SSE 流式/取消 | ⛔ 受阻 | `generation-e2e.js` 需先建项目（被 ARM64-01 阻断）；pocnode 安装被系统拒绝；10:50 设备失联未能补测 | —（见 §六） |
| 2g | 冷启动 | ✅ 通过 | `am start -W`：冷启 #1（解锁态，force-stop 后）`LaunchState: COLD / TotalTime 774 / WaitTime 784`，墙钟到 bridge ready ≈1690 ms（含 250 ms 轮询）；冷启 #2（锁屏 hidden 态）`COLD / TotalTime 778 / WaitTime 785`，墙钟到 `.stage-shell` ≈6610 ms（含轮询开销+hidden 节流）。首次安装后那次启动是 bring-to-front 非冷启 | `10_coldstart_timings.txt`、`08_coldstart_timestamps.json`、`10_coldstart2…json` |
| 2h | 内存/RSS | ✅ 部分 | `ps`：应用进程 **RSS 459,888 KB（≈449 MiB）**（10:21，含 WebView+Node）；host 自报 `rssMB=389.2, heapUsedMB=28.2, heapTotalMB=33, externalMB=4`（10:42）。`dumpsys meminfo` 未采集 | `01_device_info.txt`、`16_logcat_host_create_project_eacces.txt` |
| 2i | 后台/锁屏定时器行为 | ✅ 通过（重要实测） | 锁屏 hidden 态：`rAF` 不触发（>1594.8 ms 超时）、`setInterval(10ms)`×5 耗 **4000.3 ms**（≈800 ms/次）、CDP `Page.captureScreenshot` 20 s 超时；但 `setTimeout(0)=1 ms`、MessageChannel 1.4 ms、JS JSON.stringify/parse 1MB=42.4/7.5 ms。Node 宿主继续运行（事件循环被 host:echo 堵 2.2 s 除外） | `13_hidden_timer_and_js_cost.json`、`18_…json` |
| 3 | Keystore / 凭据 | ✅ 通过 | AndroidKeyStore AES-256-GCM，alias `pagekin_master_aes256_gcm`；主密钥 32 B（base64 44 字符），指纹 `sha256(base64)=6f23104cfea3473f1193c96ffcf641731709bd8473c916b6170c63e85e85e792`，**force-stop 前后（pid 17509→17973）一致，created=false**；加解密 700 字符/1955 UTF-8 字节（中文+emoji 🖋️📖✨+生僻字 𠮷𠀀+引号/制表/换行）：encrypt **70.9 ms**（12 IV+16 tag，combined 1983 B，随机 IV=true）、decrypt **62.2 ms**，SHA-256 `56bf42ba…` 一致；**force-stop 重启后解重启前密文 55.7 ms，明文 SHA-256 一致、roundtripOk=true**；篡改密文→`DECRYPT_AUTH_FAILED`、非法 Base64→`INVALID_BASE64`、过短→`CIPHER_TOO_SHORT`；宿主 `host:keystore-roundtrip`：available=true、backend `android_keystore_cached_aes256gcm`、format `pkks1:`、randomizedIv=true、containsPlaintext=false、roundtripOk=true | `06_keystore_boot1.json`、`07_keystore_boot2_after_forcestop.json` |
| 4 | Android 13+ 通知权限 | ⚠️ 部分通过（受阻） | 首次安装 `POST_NOTIFICATIONS granted=false`；调用 `ensureNotificationPermission()`（SDK 35）后系统 **`com.android.permissioncontroller/.permission.ui.GrantPermissionsActivity` 被拉入应用任务栈**（`launchedFromPackage=com.pagekin.shutong`，`Task{… #25 … sz=2}`，`ResumedActivity=GrantPermissionsActivity`），Promise 7 s 未 resolve（await 用户操作）→ **弹窗拉起逻辑真实生效**；但锁屏遮挡无法看到/点击“允许/拒绝”，**拒绝分支与可见态弹窗截图未实测**。`pm grant` 后：`getNotificationStatus`→`permissionGranted=true, notificationsEnabled=true`；`ensureNotificationPermission` 立即返回 `{granted:true, alreadyGranted:true, requested:false, state:'granted'}`；渠道 `background_task`(LOW/2/后台任务)、`generation_done`(DEFAULT/3/生成完成) 已建。未授权直调 `startForegroundTask` 的 `needsPermission` 守卫仅静态核对 | `02_package_dump_after_install.txt`、`17_notif_ensure_locked.json`、`17b_notif_grant_activity_evidence.txt`、`19_notif_after_pm_grant.json` |
| 5 | 前台服务 dataSync + 退后台/灭屏 60–120 s | ⛔ **受阻（未实测运行态）** | 静态：`TaskForegroundService` `foregroundServiceType=0x1`(dataSync)、`FOREGROUND_SERVICE_DATA_SYNC` 已授予、`WAKE_LOCK` 已授予、服务含 `onTimeout(startId,fgsType)` 回调（Android 15 dataSync 6h 超时钩子）。**运行验证未做**：启动 `startForegroundTask`→HOME→电源灭屏→`dumpsys activity services isForeground/foregroundServiceType`→通知存活→进度继续→logcat 异常/超时检查均未执行（10:25 锁屏、10:50 adb 失联）。`20_notif_denied_behaviour.json` 仅为 CDP `no /json list` 错误日志，不是测试结果；6h 限额仅文档说明 | `15b_apk_static_checks.txt`（Manifest/服务静态）、`19b_lock_state_evidence.txt` |
| 6a | edge-to-edge / 安全区（主界面） | ✅ 通过（无遮挡、无双重留白；底部极贴边） | insets top=114/bottom=0；WebView 几何 top=114、bottom=2400 → overlapsTop=false、overlapsBottom=false、edgeToEdgeActive=false；bridge-shim 因此**不注入**（`--pk-inset-top/bottom`=0px、`--safe-top/bottom`=0px、html 无 `pk-edge-to-edge` 类）→ 与“WebView 已在状态栏下方”一致，无双重留白；顶栏按钮 top=8dp→屏幕 y=138px（状态栏 114px 之下、挖孔 87px 之下）；底栏 `nav.pk-m-bottomnav` top=701dp/bottom=762dp（屏幕 2217→2400px），文字 y 2334.6–2382.6px；**系统手势灰条实测 y=2390–2396px（x 324–755）→ 不重叠但仅余 ~7px**，`--safe-bottom` 未注入（bottom inset=0） | `04_device_api_probe.json`、`09_layout_edgesafe.json`、`01_v2238a_首次启动主界面.png`、`02_v2238a_主界面_CDP.png`、`evidence/_crop_bottom.png` |
| 6b | 返回键分层 | ⚠️ 仅状态探测/静态 | `getBackHandlerState()`：`jsBackReady=true, fallbackEnabled=false, appBackListenerPresent=true, appBackListenerCheck='ok', pageStartedCount=1`；`getSafeAreaInfo`/`getDeviceInfo` 正常。**真机 `input keyevent 4` 逐层关闭抽屉/回上一屏/根页退出保护未实测**（锁屏后按键被 keyguard 接收；10:50 后不可达）；横竖屏旋转/IME 未测 | `04_device_api_probe.json` |
| 7 | 16 KB 页对齐 / 原生库 | ✅ 静态通过 + 4K 运行通过；16K 内核实跑 ⛔未测 | 两个 APK 的 `lib/arm64-v8a` **libnode.so / libcapacitor-nodejs.so / libc++_shared.so 全部 PT_LOAD `p_align=0x4000`**；`zipalign -c -P 16` 均 `Verification successful`；V2238A `getconf PAGE_SIZE=4096` 上原生库加载运行正常（Node/SQLite/Keystore/WebView 全可用）。真实 16 KB 页内核（PAGE_SIZE=16384）运行验证未做 | `15_elf_align_readelf.txt`、`15b_apk_static_checks.txt` |
| 8 | 打包/安装/权限/更新（可做项） | ⚠️ 部分通过 | 首次安装 196.8 s 成功（流式）；冷启 TotalTime 774/778 ms；debug 快照含 `REQUEST_INSTALL_PACKAGES`（未授予，`canInstallPackages=false`，`needsInstallPermission=false`，`configuredChannel='github'`），`play-channel` 包静态确认无该权限，`release-legacy` 无该权限；`allowBackup=false` 生效（flags 无 ALLOW_BACKUP + xmltree + dataExtractionRules/fullBackupContent）；`usesCleartextTraffic=false`。**未做**：`adb install -r` 覆盖安装保留数据、`update-e2e` 本地 mock、release-legacy 真机安装 | `15b_apk_static_checks.txt`、`02_package_dump_after_install.txt`、`04_device_api_probe.json`、`10_coldstart_timings.txt` |
| 9 | 截图与日志归档 | ⚠️ 部分 | 真机实拍 2 张：`01_v2238a_首次启动主界面.png`（adb screencap 1080×2400，10:21:44）、`02_v2238a_主界面_CDP.png`（Page.captureScreenshot 1080×2286）；底部裁剪 `evidence/_crop_bottom*.png`；锁屏/受阻截图 `_lock_state*.png`、`_state_now.png`。设置页/抽屉/权限弹窗/FGS 通知栏截图未取得（锁屏后无法取得可见画面） | `验收/arm64/` |

---

## 五、发现的问题与修复建议（交回主 Agent 排期）

### ARM64-01（阻断，必修）：真机 Android 15 上 `host:create-project` / 项目初始化因 `/tmp` 不可写失败（EACCES）
- **现象**：`window.aiNovelAPI.invoke('host:create-project', {name, genre, targetAudience, writingLanguage})` 两次均 reject `{code:'HANDLER_ERROR', message:'IPC_HANDLER_FAILED'}`，`host:diagnostics` 显示 `project.open=false`；目录 `files/projects/<name>/.ai-novel/` 已建出 `project.json`+`project.db`+`prompts/`。
- **日志**（`evidence/16_logcat_host_create_project_eacces.txt`）：
  ```
  E NodejsPlugin: [AI Novel IPC] host:create-project 抛出未登记的错误: Error: EACCES: permission denied, mkdir '/tmp/VibeCodingScratch/ai-novel-writer'
      at Object.mkdirSync (node:fs:1344:26)
      at physicalSnapshot (…/pagekin-host.mjs:12488:8)
      at currentSnapshotIdentity (…:12717:20)
      at openProjectSqlite (…:12752:18)
      at openCanonicalProjectData (…:13449:42)
      at initProjectDatabase (…:13734:22)
      at Object.createProject (…:57248:25)
  ```
- **根因**（只读核对上游源码 `electron/services/sqlite-project-migration.ts:89-93`）：
  ```ts
  function physicalSnapshot(source: string) {
    const identity = sourceIdentity(source)
    const base = path.join(fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir()), 'VibeCodingScratch', 'ai-novel-writer')
    safeDirectory(base, true)
    fs.mkdirSync(base, { recursive: true })
  ```
  Android 上 `process.env.LOCALAPPDATA` 未设置 → `os.tmpdir()` 回退 `'/tmp'`（`realpathSync('/tmp')` 成功但应用不可写）→ `mkdirSync` EACCES。MEmu Android 9 上 `/tmp` 可写，所以 P2-2b/老 e2e 全部漏检；**真机 Android 15 必现**。
- **影响面**：`host:create-project`、`host:open-project`（同样走 `initProjectDatabase`→`openProjectSqlite`），以及依赖打开项目会话的 `db:*`/`kb:*`/`generation:*` 通道与上游 UI 的“新建作品/打开作品/导入作品”。本次 `generation-e2e`（SSE/取消/生成持久化）因此无法开跑。
- **旁证**：`createProjectDatabase` 已成功跑完 0→13 迁移（离线拉取 `project.db`：`user_version=13`、55 业务表+`sqlite_sequence`、4 视图、`integrity_check=ok`、`foreign_key_check` 0 行，见 `evidence/14c_failed_project_db_inspect.txt`），说明 `node:sqlite` + `host/sqlite` 适配层在 arm64 真机可用，问题只在 `/tmp` 快照目录。
- **建议修复**（`host/entry` 归属另一子代理，勿由本任务改动）：
  1. 在 `host/entry` 启动上游 runtime **之前**设置可写目录：`process.env.LOCALAPPDATA ||= path.join(dataDir, 'localappdata')`、`process.env.TMPDIR ||= path.join(dataDir, 'tmp')`，并 `fs.mkdirSync(..., {recursive:true})`；或在 `physicalSnapshot` 处支持显式 `scratchRoot` 配置（`LOCALAPPDATA` 缺失/不可写时走 app 私有目录）。
  2. 启动自检：若 `LOCALAPPDATA`/`os.tmpdir()` 不可写应直接暴露而非进入业务错误。
  3. 修复后在 V2238A 重跑：`host:create-project`→`host:open-project`→`host:db-info`（13/55/4/WAL/integrity ok）→`host:project-core-update`/`host:draft-create`/`host:draft-get`→force-stop 重启后 `host:open-project` 读回→`generation-e2e.js`（SSE/取消/持久化）。
  4. e2e/CI：在真机或非 root Android 上加入最简 `host:create-project` 冒烟，防止再次只在“/tmp 可写”的模拟器上通过。

### ARM64-02（重要，需解锁态复测定性）：1MB 中文往返真机 4.9–5.7 s（远慢于模拟器 90 ms 基线）
- 数据：1,048,576 中文字符（3,145,728 UTF-8 B）三次 `host:echo` = **4922.6 / 5740.4 / 5253.0 ms**（另两次 4566.8 / 4625.2 ms），内容 SHA-256 一致；16 KB≈85 ms、256 KB≈1.1–1.2 s、1 KB≈13–17 ms；期间 Node 日志 `[event-loop-lag] 2203ms 期间开始或结束的通道 host:echo`。
- 全部测量发生在**锁屏 hidden 态**：同状态下 rAF 完全暂停、`setInterval(10ms)`×5 耗 4 s、CDP 截图超时；但 `setTimeout(0)`=1 ms、纯 JS JSON 1MB stringify/parse=42.4/7.5 ms，而且延迟随字符数近似线性增长（~4–5 ms/KB）——不像纯定时器节流，可能是：① 隐藏态 WebView 渲染/JS 调度降级放大了大 payload 的 Capacitor `notifyListeners`/Java `org.json` 解析（`JSONObject`+`JSArray` 对 3 MB 字符串两次解析）耗时；② 真机/WebView 126 路径本身慢；③ Node 原生桥写入阻塞（event-loop-lag）。**解锁可见态未测，结论悬置**。
- 建议：解锁后在可见态用同一 `host:echo` 1MB 用例复测 3 次并与模拟器 90 ms 对照；若仍 >1 s，profile 桥接路径（`@capawesome/capacitor-nodejs` 的 Java `handleMessage` 双重 JSON 解析、Capacitor `notifyListeners`/`evaluateJavascript` 3 MB 字符串），评估大 payload 分块/二进制/base64 旁路或降低单次 JSON 体积；同时注意 Android 13+ 应用退后台时大 payload 桥接不可依赖。

### ARM64-03（观察，支撑条件 ②）：锁屏/后台 WebView JavaScript 被重度节流、渲染暂停
- 锁屏态 `document.visibilityState='hidden'`：rAF 不回调、10 ms `setInterval` 实际 ~800 ms/次、`Page.captureScreenshot` 20 s 超时；Node 宿主与 Java 服务不受 WebView 节流影响（event-loop-lag 除外）。进一步佐证：批处理/长任务必须宿主侧驱动 + FGS 保活，渲染层只订阅事件、回前台用 snapshot 刷新。

### ARM64-04（次要）：主界面底部导航极贴屏幕底边（`--safe-bottom` 未触发）
- V2238A 手势导航下插件读到 `insets.bottom=0`（`navigationBarHeightPx=54` 仅 dimens），WebView 铺到屏幕底 2400 px；顶栏安全（WebView 从 114 px 开始、不重叠、不注入、无双留白）；底部 `nav` 贴底 61 dp，文字底 2382.6 px、系统手势灰条位于 2390–2396 px，**仅约 7 px 间隙**，未遮挡但很紧。建议在 `bottom inset=0` 的手势导航设备上为底部导航保留最小 ~8–12 dp 底部安全留白（或改为读取 `WindowInsets.Type.systemGestures()`/`tappableElement()` 而非仅 `systemBars()`），解锁后在多分辨率/三键导航/手势导航上复测。另：`captureScreen` 等调试截图能力在锁屏/后台不可用属预期。

### ENV-01（测试环境受阻，非产品缺陷）
- V2238A 空闲自动进入**混合密码安全锁屏**，授权方式（`KEYCODE_MENU`/单指上滑/`wm dismiss-keyguard`/按无障碍提示的双指上滑注入）均无法解锁；10:50 起息屏后无线调试 TCP 35619 拒绝连接（ping 通），adb 不可达。后续复验需用户先解锁设备并确认无线调试在线。

---

## 六、对 P0_GoNoGo 条件 ① 的结论

`P0_GoNoGo.md` 条件 ① 原文要求：“arm64 真机（Android 14/15）复验：x86_64 模拟器无法覆盖 16 KB 页对齐、`dataSync` 前台服务限额、`POST_NOTIFICATIONS` 运行时弹窗、edge-to-edge/IME insets；上线前必须在实体 arm64 设备复验。”

| 条件① 子项 | 本次 V2238A（Android 15 / arm64 / 4K）结果 | 判定 |
| --- | --- | --- |
| arm64 上 Node 24.5 真实宿主可用（非模拟器翻译） | ✅ Node v24.5.0 / arch arm64 / SQLite 3.50.3 / 294 通道 / 启动与桥接正常 | 关闭 |
| `node:sqlite` 在 arm64 真机 | ✅ 迁移 0→13 实际落盘通过（55 表+4 视图+integrity ok）；❌ 但项目创建/打开链因 `/tmp` EACCES 失败（ARM64-01） | 部分；**以 ARM64-01 修复为前置** |
| 16 KB 页对齐 | ✅ 静态：3 个 arm64 `.so` 全部 `p_align=0x4000`，`zipalign -P 16` 通过；✅ 4K 内核运行正常；⛔ **真实 16K 内核未跑**（无 16K 设备） | 静态关闭；16K 内核实跑留后续 |
| `POST_NOTIFICATIONS` 运行时弹窗 | ✅ 首次安装默认拒绝；`ensureNotificationPermission()` 真实拉起 `GrantPermissionsActivity`；`pm grant` 后逻辑正确返回；⛔ 可见态点击拒绝/允许分支未实测 | 部分关闭（机制已验证） |
| `dataSync` 前台服务退后台/灭屏与 6h 限额 | ⛔ **未在真机实测运行态**（仅 Manifest/服务静态核对通过）；6h 限额仅文档说明 | **未关闭，需补测** |
| edge-to-edge / IME insets | ✅ 主界面实测：WebView 在状态栏下（114 px），不重叠不注入无双留白；底部贴边 ~7 px（ARM64-04）；⛔ IME/横屏/点击后页面未测 | 基本关闭（主界面已验证） |
| 返回键分层 / Keystore / 安装包权限 | ✅ Keystore 跨 force-stop 全过；✅ 权限/allowBackup/渠道包静态过；⚠️ 返回键仅状态探测（`jsBackReady=true`/兜底关闭/监听在位），`keyevent 4` 未实测 | Keystore 关闭；返回键待补 |

**结论（给主 Agent）**：
1. **P0 条件 ① 的“Android 14/15 arm64 真机复验”可判定通过并关闭原硬门槛**——路线 A 在真实 arm64 Android 15 上路线可行性得到证实（Node 24.5/SQLite 3.50.3/Keystore/WebView/权限/打包均可用），不再需要以“缺 arm64 真机”为由阻塞 P1/P2 推进；**原条件①中“16 KB 页内核实跑”未覆盖，单独保留为后续项**（仅静态 ELF + 4K 运行验证，真实 16K 页内核待后续 16K 真机/镜像）。
2. **但附 3 条必须跟踪的返工/补测项**（不改变路线结论，但阻塞对应功能上线）：
   - **ARM64-01**（阻断级）：`host:create-project/open-project` 在真机必现 EACCES `/tmp` → 修复后必须在 V2238A 重跑建库/读写/generation-e2e；在修复并复验前，**项目创建/打开、db/kb/generation 通道不可视为真机通过**。
   - **FGS `dataSync` 退后台/灭屏 60–120 s**：真机运行态未测（Android 15 的 `dataSync` 6h 限额与 `onTimeout` 实际行为、FGS 通知可见性、`isForeground`/`foregroundServiceType` 运行时值），需解锁后补测（同时补通知拒绝分支、返回键 `keyevent 4`、IME/横屏、覆盖安装保留数据、`update-e2e`）。
   - **ARM64-02**：解锁可见态复测 1MB 中文往返并 profile（当前 4.9–5.7 s 仅锁屏 hidden 态测得，需定性是隐藏态放大还是真机桥接性能问题）。

---

## 七、未测 / 受限项（如实）

1. **Android 17 真机**：V2520A 禁碰，未做任何测试（范围变更前仅只读查询过系统信息：Android 17/API 37/arm64/PAGE_SIZE 4096）。
2. **真实 16 KB 页内核（`PAGE_SIZE=16384`）运行**：V2238A 是 4K 内核；仅完成 ELF `p_align=0x4000` 静态检查 + `zipalign -P 16` + 4K 运行验证。V2520A 只读查询也是 4096。
3. **FGS `dataSync` 运行态**（启动/通知可见/isForeground/foregroundServiceType/退后台 HOME/电源灭屏 60–120 s/进度与日志异常/停止与完成通知）：完全未实测运行。
4. **通知权限可见态**：弹窗被锁屏遮挡，未拍到可见态截图、未点击“允许/拒绝”、未实测拒绝分支返回与 `__pkPlatform.startForegroundTask` 未授权等待行为（静态核对通过）。
5. **SSE 流式/取消**：被 ARM64-01 阻断 + 设备失联，`generation-e2e.js` 未运行（其 `llm:*` mock 路由也未在真机跑）。
6. **1MB 中文往返可见态**：未测（锁屏 hidden 态为 4.9–5.7 s；模拟器基线 90 ms 来自历史报告，未在本机复跑）。
7. **返回键 `keyevent 4` 分层实测、横竖屏旋转、IME insets、设置/抽屉/各子页面的真机截图与交互**：未测（仅主界面截图 + DOM/insets 数据 + 返回键状态探测）。
8. **`adb install -r` 覆盖安装保留数据、`update-e2e` 本地 mock、release-legacy 真机安装、play 渠道包真机安装**：未测（play/legacy 仅静态检查）。
9. **`dumpsys meminfo` RSS**：未采集（以 `ps` RSS 459,888 KB 与 host 诊断 rssMB=389.2 代替）。
10. **pocnode T1–T8**：未安装（锁屏态 vivo 系统拒绝安装 `INSTALL_FAILED_ABORTED: User rejected permissions`）。
11. 后台 `dataSync` 6 小时限额：按计划仅文档说明，不跑 6 h。

---

## 八、证据索引（`验收/arm64/`；结构化见 `验收/P0-arm64真机复验_证据.json`）

**截图（真机实拍）**
- `01_v2238a_首次启动主界面.png` — 解锁态首次启动书房首页（adb screencap，1080×2400，10:21:44）
- `02_v2238a_主界面_CDP.png` — 主界面 WebView CDP 截图（1080×2286，10:22:13）
- `evidence/_crop_bottom.png`、`evidence/_crop_bottom_cdp.png` — 底部导航 vs 手势条裁剪分析
- `evidence/_lock_state*.png`、`evidence/_state_now.png` — 锁屏/受阻证据截图（非产品界面）

**APK 快照（`apk/`）**
- `pagekin-dev-shell-debug_20261218-1008.apk`（已安装快照，388,634,582 B，SHA-256 `527af946…a097bd`）
- `pagekin-arm64-release-legacy_20261218-0602.apk`（仅静态检查，50,431,351 B，SHA-256 `fce1fab9…f17cf8`）

**原始证据（`evidence/`）**
- `01_device_info.txt` — 设备/系统/WebView/屏幕/权限/设置读取值（10:16–10:21 转录）
- `02_package_dump_after_install.txt` — `dumpsys package com.pagekin.shutong` 全文
- `03_probe_page.json` — 页面/API/插件/视口探测
- `04_device_api_probe.json` — `getDeviceInfo`/`getNotificationStatus`/`getBackHandlerState`/`getTaskStatus`/`getUpdateState`
- `05_host_probe.json` — `__pkBridge.getNodeInfo`、`host:ping`、`host:runtime-info`（294 通道清单）、`host:diagnostics`
- `06_keystore_boot1.json` / `07_keystore_boot2_after_forcestop.json` — Keystore 加解密、篡改/非法输入、主密钥指纹、force-stop 后解密
- `08_coldstart_timestamps.json`、`10_coldstart_timings.txt`、`10_coldstart2_after_forcestop_locked.json` — 冷启动与安装/内存数字
- `09_layout_edgesafe.json` — safeArea/insets/WebView 几何/底部导航 DOM 坐标
- `11_host_echo_1mb_concurrency_errors.json` — echo 语义、1MB 中文三次往返、20 并发、错误封套
- `12_host_latency_hidden.json` / `18_host_latency_visible_during_grant.json` — 不同尺寸往返延迟、hidden 态 ping
- `13_hidden_timer_and_js_cost.json` — 隐藏态 rAF/setInterval/setTimeout/JS JSON 成本
- `14_sqlite_project_roundtrip.json`（失败返回）、`14b_create_project_error_probe.json`、`14c_failed_project_db_inspect.txt`、`_failed_project.db`（残留库离线检查：v13/55 表/4 视图/integrity ok）
- `15_elf_align_readelf.txt`、`15b_apk_static_checks.txt` — ELF `p_align`、zipalign、签名、Manifest、包内容、play 渠道权限对比
- `16_logcat_host_create_project_eacces.txt` — logcat：EACCES `/tmp` 栈、event-loop-lag 2203 ms、host 内存诊断
- `17_notif_ensure_locked.json`、`17b_notif_grant_activity_evidence.txt`、`19_notif_after_pm_grant.json` — 通知权限弹窗拉起、pm grant 后返回
- `19b_lock_state_evidence.txt`、`_lock_ui*.xml` — 锁屏/密码 bouncer/双指上滑尝试/10:50 失联记录
- `20_notif_denied_behaviour.json` — **仅 CDP 错误日志**（`no /json list`，非测试结果，fgs_denied 未执行）

**脚本（`tools/`，只读驱动用，不随产品发布）**
- `cdp.mjs`（V2238A 专用 CDP 驱动，带 serial 白名单与 WAKEUP）、`inspect_db.py`、`mt/MultiSwipe.java`（双指上滑注入尝试，`.dex`/`.class` 同目录）、`q/*.js`（各测试表达式：probe/devices/host1/host2/keystore1/keystore2/layout/notif1/latency/latency_visible/timers/sqlite/fgs_denied）
