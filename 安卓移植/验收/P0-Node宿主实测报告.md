# 书童 Pagekin · P0 Node 宿主实测报告（路线 A：Capacitor 9 + @capawesome/capacitor-nodejs 0.4.0）

> **结论：Go（Conditional）** — 路线 A 在 MEmu Android 9 / API 28 / x86_64 模拟器上实测跑通：Node 24.5.0-capawesome.1 原生 x86_64 二进制启动、桥接、`node:sqlite`、`worker_threads`、流式 HTTP/SSE、HTTPS fetch、后台 60s 心跳全部通过；放行条件为「真机 arm64 + Android 14/15 FGS 验收通过」。  
> 测试日期：2026-12-18（设备本地时间 04:15–04:23，UTC 2026-12-17 20:15–20:23）  
> 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\poc\node-host\`  
> 产物目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\poc\node-host\build-output\`  
> 测试设备：仅 `127.0.0.1:21503`（MEmu，Android 9 / API 28 / x86_64 / 1080x1920 / density 360 → CSS 视口 480x830 / WebView Chrome 104.0.5112.69）；未触碰无线真机。

---

## 1. 结论与关键数字

- **功能项**：T1–T7 全部 PASS（7 通过 / 0 失败，累计 4,832 ms）；**T8 后台心跳 PASS**（80 次 / 预期 80，最大间隔 1,040 ms，连续无断档）。
- **启动**：正常冷启动（force-stop 后，无重装、无资源重拷贝）Activity `TotalTime 476 ms`；页面脚本开始 → `ready` 事件 **81 ms**、→ `node-ready` 消息 **83 ms**；`Nodejs.start()` 调用 → `ready` **71 ms**、→ `node-ready` **73 ms**。首次安装后首次启动（含重拷贝 assets）为 `ready 295 ms / node-ready 297 ms`（Activity `+1s091ms`）。
- **桥接 1MB 中文**：1,048,576 个中文字符（UTF-8 3,145,728 字节）Node→Page→Node 完整往返 **80 ms**（Node→Page 32 ms，Page→Node 48 ms；冷启动首次运行 332 ms），SHA-256 一致。加压到 **4,194,304 中文字符（12,582,912 字节）往返 410 ms 仍通过**，未测到上限。
- **SQLite**：内置 `node:sqlite` 免 flag 可用（仅 `ExperimentalWarning`），SQLite **3.50.3**；WAL、中文、`json_extract`、`STRICT`、`RETURNING`、事务回滚、`backup()`、关闭重开持久化全部通过。`better-sqlite3@13.2.0` require 成功但打开失败：`MODULE_NOT_FOUND`（只带桌面 prebuild，无 Android）。
- **worker_threads 可用**：eval Worker 就绪 19 ms；1e7 求和 9 ms。
- **流式 HTTP/SSE**：10 条 SSE tick 到达时刻 305/606/906/1207/1508/1807/2108/2409/2708/3009 ms（跨度 2,704 ms，首字节 7 ms），证明逐块流式；`AbortController.abort()` 后 1 ms 以 `AbortError (code 20)` 结束，服务端 `slowClosedEarly=1` 且停止出 tick；`fetch('https://api.deepseek.com/v1/models')` 无 Key 拿到 **HTTP 401**（56 ms），TLS 正常。
- **child_process 与官方文档不符**：官方文档称「No child processes」，但该 24.5.0-capawesome.1 构建 `execSync('echo hello')` 与 `spawn('sh', ['-c','echo hi'])` 均实际执行成功（退出码 0）。记录为事实，不建议在未做真机 arm64 复验前依赖它承载 MCP。
- **后台行为（Android 9 / MEmu）**：HOME 后台 60.09 s（Node 侧记录 `pause`→`resume`），期间 Node 心跳无断档、进程 PID 不变（6964）、Activity resume 后 `am start` 直接回到前台任务。**Android 14/15 的 FGS/后台限制未在本次覆盖**，须由平台 PoC 深测。
- **体积代价**：debug APK **387,971,550 字节（约 370.0 MiB）**，因为同时打入 `arm64-v8a / armeabi-v7a / x86_64` 三套 `libnode.so`（每套 109–123 MB）。只保留 arm64-v8a（App Bundle 分包或 `abiFilters`）可降到约 130 MB 量级。

---

## 2. 环境与版本

### 2.1 宿主与模拟器

| 项 | 值 |
| --- | --- |
| 宿主 | Windows，Node **v26.13.0**（`C:\Program Files\nodejs`），npm 11.20.0，PowerShell 禁止 .ps1（全程 `npm.cmd` / `npx.cmd`） |
| JDK | Temurin **21.0.12.1+1 LTS**（`D:\Tools\jdk21`） |
| Android SDK | `D:\android-sdk`：platform `android-37.0`，build-tools `37.0.0`，NDK `27.0.12077973` / `28.2.13676358`，CMake `3.22.1` / `3.31.6` |
| Gradle / AGP | Gradle Wrapper **9.8.2** / AGP **9.4.1**（Capacitor 9.2.0 模板） |
| 模拟器 | MEmu，序列号 `127.0.0.1:21503`，型号 `NX809J`，Android **9（API 28）**，ABI 列表 `x86_64, arm64-v8a, x86, armeabi-v7a, armeabi`，物理 1080x1920 / density 360，逻辑 8 核 / 内存 5,951 MB（`MemTotal 6,094,256 kB`） |
| WebView | 当前实现 `com.android.chrome` **104.0.5112.69**，CSS 视口 `480x830`，DPR `2.25` |
| 设备时钟 | 与宿主相差约 **-1.7 s**（`hostMs=1797538845559` / `devMs=1797538843855` / `skewMs=-1704`）；所有耗时均为同侧计时，跨端时间戳仅作参考 |

### 2.2 工程与插件版本

| 组件 | 版本 / 配置 |
| --- | --- |
| 工程路径 | `D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\poc\node-host\`（路径含中文，`android\gradle.properties` 已追加 `android.overridePathCheck=true`） |
| appId / appName / webDir | `com.pagekin.pocnode` / `Pagekin Poc Node` / `www` |
| Capacitor | `@capacitor/core` `@capacitor/android` `@capacitor/cli` 均 **9.2.0** |
| Node 插件 | `@capawesome/capacitor-nodejs` **0.4.0**（npm 最新 0.4.x；0.4.x ↔ Capacitor ≥9） |
| 插件配置 | `plugins.Nodejs = { nodeDir: "nodejs", startMode: "manual" }`；页面注册 `ready/message` 监听后主动调用 `Nodejs.start({ args: [] })` |
| 前端打包 | `esbuild 0.25.12`：`web-src/app.js` → `www/app.js`（IIFE，`import { Nodejs } from '@capawesome/capacitor-nodejs'`） |
| Node 侧依赖 | `better-sqlite3` **13.2.0**（`npm install --omit=dev --ignore-scripts`，仅用于加载失败验证；node_modules 约 28.2 MB） |
| 嵌入式 Node | **24.5.0-capawesome.1**（`nodejs-mobile-v24.5.0-capawesome.1-android.zip`，134,010,179 字节，SHA-256 `1aba9dc5f9df5aed0b4fbfdb9b23252b4b5642fbc6df0e53a777669bbb5cc3b5`，与插件默认校验值一致） |
| APK 内 libnode ABI | `arm64-v8a`、`armeabi-v7a`、`x86_64`（无 32 位 x86）；`aapt2 badging` 显示 `native-code: 'arm64-v8a' 'armeabi-v7a' 'x86_64'` |

### 2.3 Node 运行时实测版本

| 字段 | 值 |
| --- | --- |
| `process.version` / `arch` / `platform` | `v24.5.0` / `x64` / `android` |
| `process.versions` | V8 `13.6.233.10-node.22`，OpenSSL `3.5.1`，uv `1.51.0`，sqlite `3.50.3`，modules `137`，napi `10`，icu `77.1`，tz `2025b` |
| `process.execPath` / `cwd` | `/system/bin/app_process64` / `/` |
| `app.datadir()` | `/data/user/0/com.pagekin.pocnode/files`（`realpath /data/data/com.pagekin.pocnode/files`，uid/gid 10056，mode `771`） |
| `process.config.variables`（节选） | `node_use_sqlite=true`、`node_use_openssl=true`、`v8_enable_pointer_compression=0`、`node_use_node_snapshot=false` |
| 启动警告 | `ExperimentalWarning: SQLite is an experimental feature and might change at any time`（无需 `--experimental-sqlite`，`NODE_OPTIONS=null`） |

> 说明：`Nodejs.start({ args })` 的 Java 实现把 `args` 拼在脚本路径**之后**（`node <script> <args...>`），无法传 Node CLI flag；实测 `node:sqlite` 不需要 flag，因此 `startMode: "manual"` + `args: []` 足够。

---

## 3. 工程结构与实现要点

```text
poc/node-host/
├─ package.json / package-lock.json
├─ capacitor.config.json              # appId、appName、webDir、startMode=manual、nodeDir=nodejs
├─ web-src/app.js                     # 页面源码（esbuild 打包到 www/app.js）
├─ www/
│  ├─ index.html                      # 页面壳 + 样式 + window.__pageStart 计时起点
│  ├─ app.js                          # 打包产物（41,154 字节）
│  └─ nodejs/
│     ├─ package.json                 # main: index.js；dependencies: better-sqlite3 13.2.0
│     ├─ index.js                     # Node 侧 T1–T8 测试实现 + bridge 通信
│     └─ node_modules/                # better-sqlite3 及其依赖（约 28.2 MB）
├─ tools/
│  ├─ sse-server.js                   # 宿主 SSE/HTTP 测试服务（127.0.0.1:8787，/sse /slow /stats /ping）
│  └─ cdp.js                          # Node 26 WebSocket CDP 驱动（eval/text/click/shot/targets/reload）
├─ android/                           # cap add android 生成（含 overridePathCheck）
└─ build-output/
   ├─ pagekin-poc-node-debug.apk
   ├─ poc-node-results-top.png / poc-node-results-full.png / poc-node-t8-background.png
   ├─ test-results.json / t8-result.json
   ├─ sse-server.log / gradle-build.log
```

**桥接协议（实测可用）**

- Node 侧：`const { app, channel } = require('bridge'); const dataDir = app.datadir();`
  - `channel.on('run-tests', async (runId) => { ... })`、`channel.on('t2-echo-res', ...)`、`channel.on('t8-start', ...)`
  - `channel.post('node-ready', info)`、`channel.post('test-result', item)`、`channel.post('t2-echo-req', nonce, payload, sentAt)`
  - `app.on('pause', pauseLock => { ...; pauseLock.release(); })`、`app.on('resume', ...)`（pause 回调必须 `release()`，否则会卡住插件暂停握手）
- 页面侧：`Nodejs.addListener('ready' | 'message', cb)`、`Nodejs.start({ args: [] })`、`Nodejs.send({ eventName, args: [...] })`
  - 收到 `node-ready` 后启用两个按钮；「运行全部测试」发送 `run-tests`；「启动 T8 后台心跳（80s）」发送 `t8-start`
  - `message` 事件 `t2-echo-req` 在页面回调内原样 `Nodejs.send({eventName:'t2-echo-res', ...})` 回传，用于 1MB 中文往返
  - 全部测试结果渲染进 `#results` 卡片并同步到 `window.__state`（`test-results.json` 即该对象快照）

**关键设计**

1. 用 `registerPlugin('Nodejs')` 的官方 ESM 包经 esbuild 打成 IIFE，页面直接引入；无运行时 CDN/依赖，离线可用。
2. `startMode: "manual"`：页面先 `await addListener('ready'/'message')`，再 `await Nodejs.start({ args: [] })`，避免自动启动时页面监听未挂好导致 `node-ready` 丢失，同时获得干净的「start 调用 → ready → node-ready」页面侧计时。
3. 测试编排在 Node 侧串行执行 T1→T7，每项结束即 `post('test-result')`，页面实时刷新 DOM；T8 通过单独按钮/CDP 触发，避免 80s 阻塞常规回归。
4. `bridge` 消息链路为 JSON 文本：页面 `send` 经 Java `JSArray.toString()` → C++ `GetStringUTFChars` → V8；Node→页面经 `MessageCodec` → C++ `StrDup` → Java `NewStringUTF` → 插件 `notifyListeners`。本轮未测非 BMP 字符（见第 8 节）。

---

## 4. T1–T8 实测结果

### 4.1 总表（最终一轮：runId `run-1797538699664`，进程 PID 6964，干净重启的 SSE 服务）

| 项 | 结果 | 关键数据 | 耗时 | 备注 |
| --- | --- | --- | --- | --- |
| T1 启动 | **PASS** | `v24.5.0 / x64 / android`，datadir `/data/user/0/com.pagekin.pocnode/files`，Node 内 `require('bridge')` 11 ms，uptime@ready 133 ms | 0 ms（测试本体） | 页面侧：`start()`→ready 272 ms、→node-ready 274 ms（本次为重装后启动，含 assets 重拷贝）；正常冷启动 **71/73 ms**，详见 4.2 |
| T2 桥接 | **PASS** | JSON echo 2 ms（141 字符完整回显，含中文/嵌套/引号换行）；1MB 中文（1,048,576 字符 / 3,145,728 UTF-8 字节）往返 **80 ms**（Node→Page 32 / Page→Node 48），SHA-256 一致；50 条 ping/pong 顺序一致 50/50（28 ms）；2M 中文字符 153 ms、4M 中文字符 410 ms 通过 | 693 ms | 冷启动首次 1MB 为 332 ms（Node→Page 260 / Page→Node 72）；未继续加压 8M+，**上限 ≥ 4,194,304 中文字符** |
| T3 SQLite | **PASS** | `node:sqlite` 免 flag；SQLite 3.50.3；WAL=`wal`；中文插入/查询、`json_extract`、`STRICT`、`RETURNING`、事务回滚（2→3→2）、`backup()`（5 ms，2 行）、关闭重开持久化（2 行，journal_mode=wal）全部通过；`better-sqlite3` require 成功、打开失败 `MODULE_NOT_FOUND` | 20 ms | 仅 `ExperimentalWarning: SQLite is an experimental feature and might change at any time` |
| T4 worker_threads | **PASS** | `new Worker(code, { eval: true })` 就绪 19 ms；1e7 求和 9 ms、1e6 求和 0 ms，结果 `50000005000000` / `500000500000` 正确；worker threadId=2 ≠ main 0 | 30 ms | 因同一进程此前已跑过一轮测试，Node 的 worker 序号递增到 2（第一轮为 threadId=1） |
| T5 流式 HTTP/SSE | **PASS** | SSE HTTP 200，首字节 7 ms，10 条 tick 到达 305…3009 ms（跨度 2,704 ms，总 3,010 ms）；`/slow` 首块 204 ms，`abort()` 后 1 ms 抛 `AbortError code=20`，服务端 `slowClosedEarly=1`、450 ms 后 `slowTicksTotal` 仍为 1；HTTPS `api.deepseek.com/v1/models` → **401**（56 ms） | 4,076 ms | 含 `adb reverse tcp:8787 tcp:8787`；服务端日志与统计见 4.5 |
| T6 基础 API | **PASS** | fs 写入 58 字节 mode 600，datadir 外 `/data/local/tmp` 写入被拒 `EACCES`（errno -13）；UUID/SHA-256/HMAC/RandomBytes 正常；path 正常；os `android/x64, Linux 4.19.71+, cpus=8, 5951MB` | 2 ms | 详见 4.6 |
| T7 child_process | **PASS（实测可用）** | require 成功；`execSync('echo hello')` → `hello`；`spawn('sh',['-c','echo hi'])` → `hi\n`、`code 0` | 11 ms | **与官方文档「No child processes」相反**；记录事实，不建议直接依赖（见第 7 节） |
| T8 后台心跳 | **PASS** | 80 s 心跳 80 次（预期 80）；最大间隔 **1,040 ms**；>2.5 s 间隔 0 次；`continuous=true`；HOME 后台 60.09 s（pause→resume）；PID 前后均为 6964 | 80.8 s | 期间 WebView JS 被暂停（页面状态停在 count=71），resume 后补收消息；暂停 1 次 / 恢复 1 次（见 4.8） |

### 4.2 T1 启动与计时

| 场景 | Activity 显示 | `start()` 调用→`ready` 事件 | `start()`→`node-ready` 消息 | 页面脚本开始→`node-ready` | `start()` Promise 返回 | Node 内 `require('bridge')` | `process.uptime()`@ready |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 首次安装后首次启动（PID 6336） | `+1s091ms` | 295 ms | 297 ms | 361 ms | 146 ms | 16 ms | 148 ms |
| 重装后启动（PID 6964，含 assets 重拷贝） | — | 272 ms | 274 ms | 317 ms | 139 ms | 11 ms | 133 ms |
| **正常冷启动**（force-stop 后，无重装，PID 8578） | **`TotalTime 476 ms`** | **71 ms** | **73 ms** | **83 ms** | **11 ms** | **9 ms** | **60 ms** |

- 插件启动线程内会先把 `assets/public/nodejs` 整个目录（含 `node_modules`，约 28 MB）拷贝到 `files/capawesome_nodejs/nodejs-project`；首次启动/每次 APK 更新（`packageInfo.lastUpdateTime` 变化）触发，耗时计入 `start()` Promise 返回前。常规冷启动跳过拷贝后仅 11 ms。
- 实测 `process.argv = ["/system/bin/app_process64", "/data/user/0/com.pagekin.pocnode/files/capawesome_nodejs/nodejs-project/index.js"]`。
- `T1` 的 `warnings` 仅 1 条：`ExperimentalWarning: SQLite is an experimental feature and might change at any time`（该进程此前同一 PID 的上一轮运行 T3 时触发，保存在全局 `warnings` 数组；首次 require `node:sqlite` 时产生）。

### 4.3 T2 桥接通信明细

- **JSON echo（含中文、嵌套、特殊字符）**：负载 141 字符：
  `{中文键:"书童 Pagekin 桥接测试", 嵌套:{列表:[1,"二",{三:true,空值:null}], 浮点:3.14159, 负数:-42}, 符号:"引号\" \\ 换行\n制表\t<tag>&amp;", 数组:["甲","乙","丙"]}`，往返 `JSON.stringify` 完全一致，2 ms（Node→Page 1 ms / Page→Node 1 ms）。
- **1MB 中文字符串往返**：`'书童'.repeat(524288)` = **1,048,576 字符 = 3,145,728 UTF-8 字节**（JSON 信封约 3.1 MB）。
  - 最终轮：往返 **80 ms**（Node→Page 32 ms / Page→Node 48 ms），回复 SHA-256 与原文一致：`5e8283981759b7cfd5d23d000b4c8975e52497eff8c9708df04221f95a569088`。
  - 冷启动首轮：往返 **332 ms**（Node→Page 260 ms / Page→Node 72 ms），同样校验通过。
- **50 条连续事件**：Node 同步连发 `t2-seq-ping(0..49)`，页面逐条 `send('t2-seq-pong', i)`；收到 50/50，顺序 `0..49` 完全一致，耗时 28 ms；页面侧 `seq.sentOrder` 同样为 0..49。
- **大消息上限探测**（`'汉'.repeat(n)`，均带 SHA/等值校验）：
  - 2,097,152 中文字符（6,291,456 字节）：**通过**，153 ms
  - 4,194,304 中文字符（12,582,912 字节）：**通过**，410 ms
  - 未继续探测 8M+（避免模拟器 OOM 中断后续 T8），结论：**未测到上限，已验证到 4M 中文字符（约 12 MiB UTF-8）**，相对 1MB 目标有 4× 余量。

### 4.4 T3 SQLite 明细

- 环境：`require('node:sqlite')` 成功；导出键 `DatabaseSync, StatementSync, backup, constants`；无 `NODE_OPTIONS`、无需 flag；SQLite `3.50.3`。
- 数据库：`/data/user/0/com.pagekin.pocnode/files/poc-sqlite.db`；备份：`.../poc-sqlite-backup.db`；目录权限 `771`、文件属主 `u0_a56`。
- 子项：
  - `PRAGMA journal_mode=WAL` → `wal`；重开后 `PRAGMA journal_mode` 仍 `wal`。
  - `CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL, meta TEXT NOT NULL, words INTEGER NOT NULL) STRICT` 成功。
  - 中文插入：`('书童·第一章', {"作者":"佚名","标签":["古籍","校勘"]}, 1200)`，`changes=1, lastInsertRowid="1"`；查询 `SELECT id, title, json_extract(meta,'$.作者') AS author, json_extract(meta,'$.标签[1]') AS tag1, words ...` 返回 `{id:1,title:"书童·第一章",author:"佚名",tag1:"校勘",words:1200}`。
  - `INSERT ... RETURNING id, title, words` → `{id:2,title:"书童·第二章",words:800}`。
  - STRICT 生效验证：向 INTEGER 列绑定字符串被拒：`code="ERR_SQLITE_ERROR", errcode=3091, errstr="constraint failed", message="cannot store TEXT value in INTEGER column books.words"`。
  - 事务回滚：`BEGIN` 插入后 `COUNT=3`，`ROLLBACK` 后 `COUNT=2`（before=2, during=3, after=2）。
  - 备份：`sqlite.backup(db, backupPath)` 为函数，5 ms 完成；打开备份文件查询 `rows=2, firstTitle="书童·第一章"`。
  - 关闭重开：`rowsBeforeClose=["书童·第一章","书童·第二章"]`，重开后完全一致（`persisted=true`）；关闭后目录中仅 `poc-sqlite.db`、`poc-sqlite-backup.db`（WAL 已 checkpoint 合并）。
- `better-sqlite3@13.2.0`：
  - 包内 `prebuilds/` 仅含 `darwin-arm64.node, darwin-x64.node, linux-arm64.node, linux-x64.node, linuxmusl-arm64.node, linuxmusl-x64.node, win32-arm64.node, win32-x64.node`（无 Android）。
  - `require('better-sqlite3')` 成功（`typeof === "function"`），`new BS(':memory:')` 抛错，错误原文：
    ```text
    code: MODULE_NOT_FOUND
    Cannot find module '/data/data/com.pagekin.pocnode/files/capawesome_nodejs/nodejs-project/node_modules/better-sqlite3/build/Release/better_sqlite3.node'
    Require stack:
    - /data/data/com.pagekin.pocnode/files/capawesome_nodejs/nodejs-project/node_modules/better-sqlite3/lib/binding.js
    - /data/data/com.pagekin.pocnode/files/capawesome_nodejs/nodejs-project/node_modules/better-sqlite3/lib/index.js
    - /data/data/com.pagekin.pocnode/files/capawesome_nodejs/nodejs-project/index.js
    ```
  - 结论：原计划用 `node:sqlite` 直接替代；无法使用需要桌面原生编译/未提供 Android prebuild 的 npm 原生插件。

### 4.5 T5 流式 HTTP / SSE / Abort / HTTPS 明细

宿主 `node tools/sse-server.js` 监听 `127.0.0.1:8787`，`adb -s 127.0.0.1:21503 reverse tcp:8787 tcp:8787` 映射到设备 loopback。

- **SSE 流式证明**：`GET http://127.0.0.1:8787/sse` → `200 OK`，`content-type: text/event-stream; charset=utf-8`，`transfer-encoding: chunked`。
  - 11 个 chunk 到达时刻（设备单调计时 `performance.now()`，ms）：`7(68B), 305, 606, 906, 1207, 1508, 1807, 2108, 2409, 2708, 3009(105B)`，每块 54 字节（首块 68B 为 `event: open`）。
  - 10 条 tick 到达时刻（ms）：`[305, 606, 906, 1207, 1508, 1807, 2108, 2409, 2708, 3009]`，首条 305 ms、末条 3009 ms、**跨度 2,704 ms**（服务端 300 ms 间隔 × 9），总耗时 3,010 ms。若整包缓冲，10 条会在同一时刻到达；逐条分隔 ~300 ms 证明真流式。
  - 服务端日志：`SSE open #1` 22.143Z → `SSE completed #1` 25.149Z（3.006 s）。
- **AbortController 取消**：`GET /slow` 收到首块 `tick 1 1797538705353`（204 ms）后调用 `abort()`；后续 `reader.read()` 在 **1 ms** 内 reject：`name="AbortError", code=20, message="This operation was aborted"`。
  - 取消后 350 ms 服务端 `/stats`：`slowStarted=1, slowClosedEarly=1, slowFinished=0, slowTicksTotal=1, activeSlow=0`；再等 450 ms 后 `slowTicksTotal` 仍为 1、`activeSlow=0`，确认服务端定时器已停止。
  - 服务端日志：`SLOW open #1` 25.152Z → `SLOW closed early after ticks=1 (closedByClient)` 25.355Z。
- **HTTPS fetch（TLS）**：`GET https://api.deepseek.com/v1/models`（无 Key）→ 状态 **401**，耗时 56 ms，响应正文（截断）：
  `{"error":{"message":"Authentication Fails (governor) (request_id: 92c71668-9073-4312-a8dc-13430f3d8fd0)","type":"authentication_error","param":null,"code":"authentication_error"}}`。能拿到 401 即证明 DNS/TCP/TLS/HTTP 链路完整。

### 4.6 T6 基础 Node API 明细

- **fs**：`t6-fs-test.txt` 同步写入+追加+读取，58 字节，mode `600`，内容 `书童 Pagekin 文件写入测试\nline2\n追加：第二行`；`fs.accessSync(R_OK|W_OK)` 通过；向 `/data/local/tmp/pagekin-poc-outside.txt` 写入被拒：`EACCES: permission denied`（`errno=-13`），确认应用沙箱隔离。
- **crypto**：`randomUUID()` = `500d5c4b-4706-41f8-ae0f-700e7888aad1`；`createHash('sha256').update('书童Pagekin').digest('hex')` = `3aff651f91e3175e7b0cb28503bbed9156e47e3e742c4260538aee164ef539dd`；HMAC-SHA256 与 `randomBytes` 正常。
- **path**：`sep="/"`、`delimiter=":"`、`join("书童","data","index.db")="书童/data/index.db"`、`basename("书童.db")`、`extname=".db"`、`normalize("/a//b/../书童/./c.txt")="/a/书童/c.txt"`。
- **os**：`platform=android, arch=x64, type=Linux, release=4.19.71+, version="#846 SMP PREEMPT Tue Aug 4 10:49:36 CST 2026", hostname=localhost, tmpdir=/data/user/0/com.pagekin.pocnode/cache, endianness=LE, cpus=8, cpuModel="AMD Ryzen 7 9700X 8-Core Processor", totalmem=6,240,518,144 (5951 MB), freemem=5,034,930,176 (4802 MB), loadavg=[0.03,0.05,0], userInfo={username:"u0_a56",uid:10056,gid:10056,homedir:"/data"}, interfaces=[wlan0, lo], machine=x86_64`。

### 4.7 T7 child_process 明细

- `require('node:child_process')` 成功，导出键：`_forkChild, ChildProcess, exec, execFile, execFileSync, execSync, fork, spawn, spawnSync`。
- `execSync('echo hello', { timeout: 2000 })` → `stdout="hello"`（成功）。
- `spawn('sh', ['-c', 'echo hi'])` → `stdout="hi\n", stderr="", error=null, close={code:0, signal:null}`（成功，无超时）。
- 与插件官方文档 Limitations「**No child processes**: The `child_process` module is not supported on mobile platforms.」矛盾：该 24.5.0-capawesome.1 构建在 Android x86_64 上实际可用（可能 fork 已启用或文档过时，未查证其实现原因）。
- 对计划的影响：不能按原假设「T7 必然失败 → 必须关闭 MCP」直接下结论；但这是**无文档保证的行为**，且只在 x86_64 模拟器验证，建议 MCP 仍以纯 JS/进程内方案为主，是否启用 child_process 取决于后续 arm64 真机复验与风险接受。

### 4.8 T8 后台心跳明细（Android 9 / MEmu）

- 配置：Node 侧 `t8-start({durationSec:80})`，每 1,000 ms 追加一个 `Date.now()` 到内存数组并 `appendFileSync` 到 `/data/user/0/com.pagekin.pocnode/files/t8-heartbeat.log`；同时监听 `bridge` 的 `app.on('pause'/'resume')`（pause 内立即 `pauseLock.release()`）记录到 `t8-lifecycle.log`。
- 时间线（设备时钟 epoch ms，UTC 对照）：
  - T8 开始：`1797538738189`（`2026-12-17T20:18:58.189Z`），duration 80,000 ms
  - `pause` 事件：`1797538749291`（`20:19:09.291Z`，t8 启动后 11.1 s）→ 宿主执行 `adb -s 127.0.0.1:21503 shell input keyevent 3`（HOME），当前 Activity 变为 `com.microvirt.launcher2/.Launcher`
  - `resume` 事件：`1797538809381`（`20:20:09.381Z`），与 pause 相隔 **60.090 s**（宿主等待 60 s 后执行 `am start -n com.pagekin.pocnode/.MainActivity`，系统提示 `Activity not started, its current task has been brought to the front`）
  - T8 结束：`1797538819024`（`20:20:19.024Z`），PID 仍为 `6964`
- 结果：`count=80, expected=80, maxGapMs=1040`（最大间隔在 `1797538766766` = `20:19:26.766Z`，处于后台期间，仅 1,040 ms 的定时抖动），`gapsOver2500ms=[]`，`continuous=true`；`lifecycle.pausesDuringT8` 1 条、`resumesDuringT8` 1 条。
- 页面侧观测：后台期间 WebView JS 被系统暂停（页面状态停留在 `count=71, elapsedMs=71829`，对应 ~20:19:48 的最后一次投递），Node 在后台继续产生心跳（`t8-heartbeat.log` 80 行，首 `1797538738190`，末 `1797538819023`）；resume 后 ~6 s 页面收到 `t8-result` 并渲染 PASS。说明 **Node 线程独立于 WebView JS 计时器**，但也说明后台期间 WebView 侧状态更新会被延后，UI 不能假设后台实时收到 tick。
- 结束后通过 `run-as com.pagekin.pocnode` 核实设备文件：`poc-sqlite.db` 8192B、`poc-sqlite-backup.db` 8192B、`t6-fs-test.txt` 58B、`t8-heartbeat.log` 1120B（80 行）、`t8-lifecycle.log` 61B、`t8-result.json` 1704B、`capawesome_nodejs/`。
- 范围声明：以上为 **Android 9（API 28）模拟器、无前台服务、targetSdk 37 应用在旧系统上的实际行为**；MEmu 内存充足、未触发低内存杀进程，且 Android 9 没有 Android 12+ 的 FGS 启动限制 / Android 14/15 的 FGS 类型与后台限制。**不能据此推断 Android 14/15 真机无需 FGS**，FGS 深测由平台 PoC 负责。
- 备注（测试环境噪声）：T8 结束后约 `04:20:27` Node 又记录到一次 `pause`（`1797538827126`），原因是同模拟器另一会话将 `com.pagekin.pocplatform/.MainActivity` 切到前台；之后我们 `am start` 自己的 Activity 时出现第二次 `resume`（`1797538927664`）。该事件在 T8 区间之外，不影响 T8 统计；同环境多会话共享模拟器时需注意前台切换与 CDP 截图阻塞（见第 6 节）。

---

## 5. APK 构建、安装与运行验证

| 项 | 值 |
| --- | --- |
| 工程内原始产物 | `poc\node-host\android\app\build\outputs\apk\debug\app-debug.apk` |
| 交付副本 | `poc\node-host\build-output\pagekin-poc-node-debug.apk` |
| 大小 | **387,971,550 字节**（370.0 MiB） |
| SHA-256 | `BA54D09EA2DD546EDC475D7E7EBC6BB3534D193C90B833DC9BC4C39AC727CFEE` |
| 构建 | `npx cap sync android` → `android\gradlew.bat assembleDebug --console=plain`；首次成功构建 28 s（含 CMake 三 ABI 编译），增量 5 s |
| 包信息（aapt2 badging） | `package: com.pagekin.pocnode`，versionCode 1 / versionName 1.0，minSdk **26**，targetSdk **37**，compileSdk **37**，label `Pagekin Poc Node`，`native-code: 'arm64-v8a' 'armeabi-v7a' 'x86_64'` |
| 签名 | 默认 debug 签名，仅开发验证 |
| APK 内 native 库 | `lib/x86_64/libnode.so` 123.04 MB（源 145.4 MB）、`lib/arm64-v8a/libnode.so` 117.5 MB（源 142.8 MB）、`lib/armeabi-v7a/libnode.so` 109.16 MB（源 137.6 MB），各 ABI 另含 `libc++_shared.so` 1.2/1.17/0.81 MB、`libcapacitor-nodejs.so` 0.11/0.11/0.05 MB |
| APK 内 web 资源 | `assets/public/index.html`、`app.js`（41,154B）、`nodejs/index.js`（44,360B）、`nodejs/package.json`、`nodejs/node_modules/...`（共 560 个 zip 条目） |
| 安装 | `adb -s 127.0.0.1:21503 install -r build-output\pagekin-poc-node-debug.apk` → `Performing Streamed Install` / `Success`（首次执行曾报一次含乱码的失败，重试同命令即 Success；日志未能可靠还原原文，重试与后续覆盖安装均稳定成功） |
| 启动 | `adb -s 127.0.0.1:21503 shell am start -n com.pagekin.pocnode/.MainActivity`；logcat 确认 `Capacitor: Loading app at https://localhost`、`NodejsPlugin: Notifying listeners for event ready`、`message` 事件携带 `node-ready`（`eventName":"node-ready"`，`version":"v24.5.0","arch":"x64","platform":"android"`） |
| 真机/其他设备 | 未触碰 `adb-10CG3D04DL00377-...` 无线真机；仅操作 `127.0.0.1:21503` |

**截图（CDP `Page.captureScreenshot`，保存于 `poc/node-host/build-output/`）**

1. `poc-node-results-top.png`（1080×1868，视口顶部，411,260 字节）：状态栏「全部测试完成」、版本/时序信息、按钮、汇总「7 通过 / 0 失败 / 共 7 项 · 累计 4832 ms」、T1 卡片。  
   ![结果顶部](../poc/node-host/build-output/poc-node-results-top.png)
2. `poc-node-results-full.png`（整页 480×3418 CSS，1080×7718 PNG，1,772,193 字节）：T1–T7 全部卡片 + T8 卡片 + 事件日志，T8 完成后重拍。  
   ![结果全页](../poc/node-host/build-output/poc-node-results-full.png)
3. `poc-node-t8-background.png`（1080×1868 视口，滚动至 T7/T8，311,438 字节）：T8 卡片「PASS · 持续 80.8s · 心跳 80 次（预期约 80）· 最大间隔 1040 ms · 连续=是 · 期间 pause 事件 1 次 · resume 事件 1 次」。  
   ![T8 后台结果](../poc/node-host/build-output/poc-node-t8-background.png)

**机器可读结果**：`build-output/test-results.json`（最终一轮 `window.__state` 全量快照，含 T1–T7、T8 状态/结果、页面计时、生命周期、日志）、`build-output/t8-result.json`、`build-output/sse-server.log`、`build-output/gradle-build.log`。

---

## 6. 遇到的坑与解决

1. **Gradle 下载 Node 二进制失败（最大阻塞）**
   - 现象：`./gradlew assembleDebug` 在 `:capawesome-capacitor-nodejs:downloadLibnode` 失败：
     `java.net.SocketException: 由于连接方在一段时间后没有正确答复或连接的主机没有反应，连接尝试失败`（连接 GitHub release asset `nodejs-mobile-v24.5.0-capawesome.1-android.zip`）。
   - 诊断：`curl.exe -I` / 小范围 Range 请求可拿到 302/206（总大小 134,010,179 字节），但整包下载在完成前被断开（curl exit 56），属网络/链路对 GitHub release CDN 大文件不稳。
   - 解决：用镜像 `https://gh-proxy.com/https://github.com/...` 分段续传（`curl -C -`）下载完整 zip，放到插件 Gradle 缓存期望路径 `C:\Users\Administrator\.gradle\caches\capawesome-capacitor-nodejs\nodejs-mobile-v24.5.0-capawesome.1-android.zip`，校验 SHA-256 `1aba9dc5f9df5aed0b4fbfdb9b23252b4b5642fbc6df0e53a777669bbb5cc3b5` 与插件默认值一致后重跑 `assembleDebug`，`downloadLibnode` 校验通过并自动解压，三 ABI CMake 构建一次通过（首次 28 s）。
   - 未修改 `android/variables.gradle`（保持插件默认 URL/校验值）。换机器遇到同样问题时：可预置上述缓存 zip（校验值不变），或按文档在 `variables.gradle` 配置 `nodejsMobileAndroidUrl` 指向可达镜像并保留 `nodejsMobileAndroidSha256` 校验。
2. **APK 体积 388 MB**
   - 插件默认 `abiFilters 'armeabi-v7a', 'arm64-v8a', 'x86_64'`，三套 `libnode.so` 约 110–123 MB/套全部入包；另 `www/nodejs/node_modules/better-sqlite3` 占 28.2 MB（仅测试加载失败用，其中 `deps/` 10 MB、`prebuilds/` 17 MB 全是桌面二进制）。
   - 解决（PoC 阶段不裁剪，保留三 ABI 以便真机/模拟器都能装）：正式产品应只打 arm64-v8a（App Bundle ABI split 或 `abiFilters`），并把 Node 工程依赖精简/打包（如 esbuild 单文件），APK 可望降到 ~130 MB 级以下。
3. **better-sqlite3 不可用**
   - 它 ship 的 `prebuilds/*.node` 只有 darwin/linux/win32 × x64/arm64；`lib/binding.js` 的 `PREBUILD_PLATFORMS` 不含 `android`，在 Android 上直接 `require('.../build/Release/better_sqlite3.node')` 报 `MODULE_NOT_FOUND`（且无 Android prebuild 可编译）。安装时用 `--ignore-scripts` 避免无意义 node-gyp 编译。**改用内置 `node:sqlite`**，能力完全满足（含 backup）。
4. **child_process 行为与文档相反**
   - 文档说移动端不支持子进程，实测 `execSync` / `spawn('sh', ...)` 可用。不要基于此直接设计；把它当作需真机复验的「未文档化能力」，并在计划评审时显式决策 MCP 路线。
5. **npm 11 的 install-scripts 提示**
   - `npm install` 报 `npm warn install-scripts 2 packages have install scripts not yet covered by allowScripts` 且退出码 1（@capawesome 的 postinstall 仅下载 iOS 二进制，esbuild 的 postinstall 仅校验，`@esbuild/win32-x64` 已随 optionalDependencies 安装）。Windows 下 esbuild 实际可运行（`node_modules\esbuild\bin\esbuild --version` → `0.25.12`），不影响构建。
6. **CDP 调试 MEmu 的坑**
   - `/proc/net/unix` 里同时存在多个应用的 `@webview_devtools_remote_<pid>`（本次看到 `com.pagekin.shutong`、`com.pagekin.pocplatform` 与 `com.pagekin.pocnode` 三个）；必须用 `adb -s 127.0.0.1:21503 shell pidof com.pagekin.pocnode` 取本应用 PID，再 `adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>`，不要按「第一个 socket」猜。
   - 同模拟器另一会话把 `com.pagekin.pocplatform` 切到前台后，对本应用 WebView 执行 `Page.captureScreenshot` 会**无限挂起**（页面不在前台/无帧）；`Runtime.evaluate` 仍可用。解决：截图前先 `am start -n com.pagekin.pocnode/.MainActivity` 确认 `mResumedActivity` 是本应用；我们在 `tools/cdp.js` 中给每条 CDP 请求加了 20 s 超时，避免再挂死。
   - MEmu `adb shell screencap` 对 WebView 只能截到白屏（已知 quirk），全部验证与截图走 CDP。
   - PowerShell 的 `$PID` 是只读自动变量，脚本里存应用 PID 需换名（如 `$appPid`）——本次一次 `adb forward` 因此打错 socket，改名后正常；这是操作脚本坑，不是应用问题。
7. **`startMode: manual` 与启动资源拷贝**
   - 插件在 `start()` 的后台线程里先递归拷贝 `assets/public/nodejs`（含 `node_modules`）到 `files/capawesome_nodejs/nodejs-project`，再 `callback.success()` 启动 Node；首次/APK 更新后首次启动 `start()` Promise 返回要 139–146 ms（拷贝完成前），平时冷启动仅 11 ms。Node 工程里不要放大体积的无用依赖。
   - `app.datadir()` 返回的是 `context.filesDir`（`/data/user/0/<pkg>/files`），不是被拷贝的 `nodejs-project` 目录；持久化文件写 datadir 正确。
   - 文档说明单实例：每次应用进程启动只能 `start()` 一次，不支持 stop/restart；页面刷新（WebView reload）不会重启 Node，但需处理重新注册监听与事件重放。
8. **`Nodejs.start({args})` 不能传 Node CLI flag**
   - 源码 `args.add("node"); args.add(scriptFile); args.addAll(options.getArgs());` 把参数放在脚本后面；`args` 是 `process.argv` 应用参数。`node:sqlite` 在 24.5.0 上免 flag，故无影响；若未来需 flag，可尝试 `start({env:{NODE_OPTIONS:'--...'}})`（未在本轮验证）。
9. **跨端时钟偏差**
   - 设备时钟比宿主慢约 1.7 s，SSE `serverSentAt` 与设备 `atEpoch` 不能直接相减；流式证明只用设备侧到达时刻差 + 服务端独立日志/统计交叉验证。

---

## 7. 对路线 A 的结论

**Go（Conditional）**：Capacitor 9.2.0 + `@capawesome/capacitor-nodejs` 0.4.0（Node 24.5.0-capawesome.1）在真实 Android WebView + 原生运行时里工作良好，核心 P0 能力全部实测通过，且性能余量充足（1MB 中文往返 80 ms、4M 字符 410 ms；SQLite 全功能；SSE/TLS/Worker 正常；Android 9 后台 60 s 无 FGS 连续运行）。可以作为书童 Pagekin 安卓移植的 Node 宿主主路线继续推进。

**放行条件（不满足则需回退评估或加约束）**

1. **真机 arm64 复验**：插件虽然内置 `arm64-v8a` 的 `libnode.so`，但本次只在 x86_64 模拟器实测；必须在 arm64 真机（优先 Android 14/15，targetSdk 37）复跑 T1–T8 与启动耗时/内存/稳定性。（无线真机按任务要求未动，需另行安排设备。）
2. **FGS 保活方案**：Android 9 后台无 FGS 可行不代表 Android 14/15；平台 PoC 需实测前台服务类型、POST_NOTIFICATIONS、电池优化豁免/Doze、锁屏与切后台下的 Node 心跳连续性，并确定「后台写作/同步任务」的合规前台服务形态。
3. **体积与依赖治理**：正式包只保留 arm64-v8a（或 AAB 分包）；移除 `better-sqlite3` 等无用原生依赖；Node 工程依赖与 assets 拷贝体积纳入构建预算。
4. **技术选型约束**：持久化统一走内置 `node:sqlite`（接受其 experimental 提示，或用稳定纯 JS 方案）；不依赖 `better-sqlite3`；`child_process`/MCP 在 arm64 真机复验前不作为必选能力。

---

## 8. 后续 P0 剩余项（建议清单）

1. **arm64 真机最小闭环**：同一 PoC（只打 arm64-v8a 以减体积）安装到 Android 14/15 真机，复跑 T1–T8，记录启动耗时（首启/冷启/热启）、RSS/内存峰值、CPU/耗电与长稳（≥30 分钟）。
2. **FGS 与后台/锁屏保活（平台 PoC）**：Android 14/15 前台服务声明与 `foregroundServiceType`、通知权限、后台启动限制、Doze/省电模式、灭屏+锁屏 10 分钟 Node 心跳连续性；验证 Node 长任务 + WebView 休眠时的消息补投（本轮已观察到后台期间 WebView JS 暂停、resume 后补收 `t8-result`，需在正式消息协议中设计幂等/重放）。
3. **1MB 桥接稳定性压测**：100 次 1MB 中文往返的 P50/P95/内存/GC；并发与多消息交错；WebView reload/Activity recreate 后监听重绑与事件恢复；长时运行（30 min）无泄漏。
4. **非 BMP 字符编码完整性**：生僻字（CJK Ext-B）、emoji、代理对经 Node→Java `NewStringUTF`（Modified UTF-8）与页面→Node `GetStringUTFChars` 的往返验证；书童正文若含此类字符，建议纳入必测。
5. **SQLite 工程化**：确定 schema/迁移机制、WAL checkpoint 策略、`sqlite.backup` 定时备份到 datadir、异常断电/磁盘满/并发 worker 写入策略；评估 `node:sqlite` experimental API 变更风险与 Node 版本锁定。
6. **SSE/HTTPS 真实业务验证**：带鉴权 Key 的实际 API 调用、长连接断线重连与代理环境（自签 CA、NODE_EXTRA_CA_CERTS）；确认服务端 → 设备方向（局域网/公网）可达性。
7. **child_process / MCP 决策**：在 arm64 真机复验 `execFile/spawn` 与二进制可执行权限；若确需 MCP stdio 子进程，评估无文档保证的风险并做兜底（纯 JS MCP client / 进程内工具调用）。
8. **构建可复现性**：把 Node 运行时 zip 预置/镜像方案写入构建说明（SHA-256 固定），处理中文路径 `android.overridePathCheck=true`，CI 缓存 Gradle/CMake。

---

## 9. 复现步骤摘要

```powershell
# 环境（仅当前 shell）
$env:JAVA_HOME='D:\Tools\jdk21'; $env:Path="D:\Tools\jdk21\bin;C:\Program Files\nodejs;$env:Path"
$env:ANDROID_HOME='D:\android-sdk'; $env:ANDROID_SDK_ROOT='D:\android-sdk'
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\poc\node-host'

# 依赖（已安装；node_modules 已含 better-sqlite3 13.2.0）
& "C:\Program Files\nodejs\npm.cmd" install --no-audit --no-fund
cd www\nodejs; & "C:\Program Files\nodejs\npm.cmd" install better-sqlite3 --omit=dev --ignore-scripts --no-audit --no-fund; cd ..\..

# 打包页面 + 同步 + 构建
& "C:\Program Files\nodejs\node.exe" node_modules\esbuild\bin\esbuild web-src\app.js --bundle --format=iife --target=chrome100 --outfile=www\app.js
& "C:\Program Files\nodejs\npx.cmd" cap sync android
cd android; .\gradlew.bat assembleDebug --console=plain; cd ..
Copy-Item android\app\build\outputs\apk\debug\app-debug.apk build-output\pagekin-poc-node-debug.apk -Force

# 宿主 SSE 测试服务 + 设备映射
Start-Process -FilePath "C:\Program Files\nodejs\node.exe" -ArgumentList @("`"$PWD\tools\sse-server.js`"","`"$PWD\build-output\sse-server.log`"","8787") -WindowStyle Hidden
$adb='D:\Tools\platform-tools\adb.exe'
& $adb -s 127.0.0.1:21503 reverse tcp:8787 tcp:8787

# 安装、启动、CDP
& $adb -s 127.0.0.1:21503 install -r build-output\pagekin-poc-node-debug.apk
& $adb -s 127.0.0.1:21503 shell am start -n com.pagekin.pocnode/.MainActivity
$appPid = (& $adb -s 127.0.0.1:21503 shell pidof com.pagekin.pocnode).Trim()
& $adb -s 127.0.0.1:21503 forward tcp:9223 "localabstract:webview_devtools_remote_$appPid"
& "C:\Program Files\nodejs\node.exe" tools\cdp.js eval "JSON.stringify(window.__state.pageTimings)"

# 运行全部测试（页面按钮等效）
& "C:\Program Files\nodejs\node.exe" tools\cdp.js click "#run-all"
# T8：点击 #run-t8 → 等 3s → adb shell input keyevent 3 → 等 60s → am start -n com.pagekin.pocnode/.MainActivity → 等 ~20s 读取 window.__state.t8.result
```

- 测试结束时宿主 SSE 服务仍在 `127.0.0.1:8787` 运行（PID 37672，日志 `build-output\sse-server.log`），`adb reverse tcp:8787 tcp:8787` 保持；如需直接点页面按钮重跑 T1–T7 可保持。收尾可执行 `Stop-Process -Id 37672` 与 `adb -s 127.0.0.1:21503 reverse --remove tcp:8787`。
- 测试结束前为测正常冷启动，已 force-stop 并重启过一次应用（当前为干净新进程，页面处于「Node 已就绪」未跑测试状态）；所有结果与截图已落盘于 `build-output\`。

### 产物清单（`poc/node-host/build-output/`）

| 文件 | 说明 |
| --- | --- |
| `pagekin-poc-node-debug.apk` | 最终 debug APK，387,971,550 字节，SHA-256 `BA54D09EA2DD546EDC475D7E7EBC6BB3534D193C90B833DC9BC4C39AC727CFEE` |
| `poc-node-results-top.png` | 结果页顶部截图（汇总 + T1） |
| `poc-node-results-full.png` | 结果页整页截图（T1–T7 + T8 + 日志） |
| `poc-node-t8-background.png` | T8 后台心跳 PASS 卡片截图 |
| `test-results.json` | 最终一轮 `window.__state` 全量快照（页面计时、boot、T1–T7、T8、错误/日志） |
| `t8-result.json` | T8 结果对象（80 个心跳时间戳、pause/resume、maxGap 等） |
| `sse-server.log` | 宿主 SSE 服务日志（SSE open/completed、SLOW closed early） |
| `gradle-build.log` | Gradle `assembleDebug` 完整输出（最终增量构建 `BUILD SUCCESSFUL in 5s`） |
