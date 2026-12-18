# 书童 Pagekin · P2-1 Electron API 垫片验收记录（`@pagekin/electron-shim`）

> **结论：完成（本地宿主环境全绿）。** 在 `01_项目\Pagekin\安卓移植\host\electron-shim\` 交付零运行时依赖的独立 TS/ESM/CJS 垫片包，覆盖上游 `electron/` 非测试代码实际使用的全部 `electron` API（`app` / `ipcMain` / `BrowserWindow`+`WebContents` / `dialog` / `shell` / `Notification` / `safeStorage` / `Menu` / `nativeImage`），并以「已实现 / 占位 / 未实现」分级列出未用导出；`npm test`（`node scripts/run-tests.mjs`）**91 通过 / 0 失败**（9 个测试文件），`tsc --noEmit` exit 0；用 esbuild 打包 **14 个上游真实 `electron/` 模块**并分别以 **esbuild alias** 与 **`node_modules/electron` shim** 两种形态在 Node 中实际调用通过（`handle.ts` 守卫与错误脱敏、`remembered-dialog.ts` 记住目录、`import-source-identity-secret.ts` 写密钥、`startup-controller.ts` 信任发送者、`window-controller.ts` 关窗守卫 + `app.quit()` 握手、`application-menu.ts`、`avatar-image.ts`、`official-homepage-navigation.ts`、`single-instance-runtime.ts`）。唯一未完成项为 **Node 24.5 真机/模拟器复测**（本机 Node v26.13.0 / npm 11.20.0，未连设备）。
>
> - 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\electron-shim\`
> - 本记录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\验收\P2-1_Electron垫片_记录.md`
> - 记录日期：2026-12-18
> - 运行时基线：目标 Node **24.5.0**（Android 宿主）；本机实测 Node **v26.13.0**，构建用 Pagekin 根 `esbuild@0.28.2` + `typescript@6.0.2`，本包本地仅安装 `@types/node@24.19.x`（devDependency，供 `tsc` 用）
> - 只读参考：`electron/`、`src/`、`安卓移植\05_安卓技术适配设计.md` §3、`验收\P2-3_宿主SQLite适配层_记录.md`、`验收\P0-平台能力实测报告.md`、`app\www\bridge-shim.js`、`app\www\nodejs\index.js`；未改动 `app\`、`poc\`、`host\sqlite\`、上游源码或其他已有文件

---

## 1. 交付物

| 路径（相对 `安卓移植\host\electron-shim\`） | 说明 |
| --- | --- |
| `src/types.ts` | 公共类型：`HostEnvironment`、`ConfigureHostOptions`、`IpcMain`/`IpcMainInvokeEvent`/`IpcMainEvent`、`WebContents`、`OpenDialogOptions/ReturnValue`、`SaveDialog*`、`MessageBox*`、`Notification*` 等 |
| `src/core.ts` | 全部实现（约 1,100 行 TS）：共享 runtime、`AppShim`、`CommandLineShim`、`VirtualWebContents`、`BrowserWindow`、`Notification`、`Menu`、`NativeImage`、`SessionShim`、`ipcMain`、dialog/shell/safeStorage、`configureHost`/`resetHostForTests`、路由/通知辅助、告警 Proxy |
| `src/index.ts` | 具名导出 + 默认导出对象 + 宿主辅助函数 |
| `dist/index.mjs` / `dist/index.cjs` / `dist/index.d.ts` + `core.d.ts` + `types.d.ts` | 构建产物（ESM 73,406 B；CJS 77,709 B；d.ts 由 `tsc -p tsconfig.build.json` 生成） |
| `package.json` / `tsconfig.json` / `tsconfig.build.json` / `README.md` | 包元数据（`exports` import/require/types）、构建/测试/接入说明 |
| `scripts/build.mjs` / `typecheck.mjs` / `run-tests.mjs` | 构建、类型检查、一条命令测试（含冒烟包重建） |
| `scripts/scan-upstream.mjs` → `artifacts/upstream-scan.{json,md}` | 上游 `electron/**` 只读扫描（225 文件 / 31 引用 / 32 条 import / 52 个 API 成员） |
| `scripts/build-smoke.mjs` → `artifacts/smoke/upstream-smoke-alias.mjs`、`artifacts/smoke/node_modules-mode/{app-bundle.mjs,app-bundle.cjs,node_modules/electron/*}` | 真实上游模块冒烟 bundle：alias 形态 + `node_modules/electron` 形态（ESM/CJS） |
| `scripts/make-node-modules-shim.mjs` → `artifacts/node_modules-shim-example/node_modules/electron/` | 生成 `node_modules/electron` 转发/自包含 shim 包（P2-2 可直接复用）；示例为转发形态 |
| `test/*.test.mjs`（9 个文件，91 用例）+ `support/helpers.mjs` | `node --test` 测试 |
| `artifacts/build-log.txt` / `smoke-build.txt` / `test-run.txt` | 原始命令输出 |

---

## 2. 上游 `electron/` 非测试代码对 `electron` 的使用盘点

扫描脚本：`node scripts/scan-upstream.mjs`（只读 `electron/**/*.ts`，排除 `__tests__`、`*.test.ts`、`*.spec.ts`、`*.d.ts`；剥离注释与字符串后按符号/成员统计）。完整数据：`artifacts/upstream-scan.json`、`artifacts/upstream-scan.md`。

### 2.1 总览

| 项 | 数量 | 说明 |
| --- | ---: | --- |
| 扫描的非测试 `.ts` 文件 | **225** | 设计文档写的「226」为含 `.d.ts` 的口径 |
| 引用 `electron` 的文件 | **31** | 26 个含运行时值导入（25 个主进程文件 + `preload.ts`），5 个 `import type` 仅类型 |
| `import ... from 'electron'` 语句 | **32** | `controllers/kb-controller.ts` 有值导入 + 类型导入各一条；无 `require('electron')` / 动态 `import('electron')` / `electron/xxx` 子路径 |
| 运行时值符号 | 12 个 | `app`、`BrowserWindow`、`ipcMain`、`dialog`、`shell`、`Notification`、`safeStorage`、`Menu`、`nativeImage`、命名空间 `electron`（`windows-safe-file-system.ts`、`portable-export-host.ts`、`project-sqlite-host.ts`）、`ipcRenderer`/`contextBridge`/`webFrame`（仅 `preload.ts`） |
| 仅类型导入符号 | 7 个 | `IpcMain`、`IpcMainInvokeEvent`、`WebContents`、`OpenDialogOptions`、`OpenDialogReturnValue`、`SaveDialogOptions`、`SaveDialogReturnValue` |
| `session` / `net` | **0 次** | 上游未从 `electron` 导入；`electron/network-proxy.ts` 用 Node `http` + `undici`（`global-dispatcher.ts`） |
| `autoUpdater`（electron） | **0 次** | 更新走 `createRequire` 加载 `electron-updater`（`services/electron-updater-adapter.ts:56`），不在 `electron` 模块；P2-2 按设计移除更新运行时 |

仅类型导入（5 文件）：`controllers/db-controller.ts`、`controllers/generation-controller.ts`、`services/ipc-slow-call-log.ts`、`services/unsaved-edits-store.ts`、`services/usage-stats/events.ts`。

命名空间 `import * as electron from 'electron'`（3 文件）：
- `security/windows-safe-file-system.ts:258`：`electron.app.isPackaged === true`（`isPackaged` 传入后仍读取默认值）；
- `services/portable-export-host.ts:50`、`services/project-sqlite-host.ts:45`：`Object.keys(electron)` 作为 `electronExports` 传给 worker，`services/worker-electron-stub.ts` 用 `module.registerHooks` 在 worker 里生成同名 `undefined` 导出（`registerHooks` 为 Node 22.15+/24 可用，本机 26.13 可用；未在 Node 24.5 设备复测）。因此垫片必须以 **ESM 具名导出** 提供全部符号（`Object.keys(namespace)` 列出）。

### 2.2 API 盘点表（API → 使用文件 → 垫片行为）

| API / 调用形态 | 使用文件（行号） | 垫片行为 |
| --- | --- | --- |
| `app.getPath('appData' \| 'userData')`、`app.setPath('userData', abs)` | `main.ts:78-84,302`、`services/import-source-identity-secret.ts:16`、`utils/config-utils.ts` 间接 | ✅ `configureHost({ dataDir })` 后 `appData`/`userData` 默认 `= dataDir`；`setPath` 覆盖（接受绝对路径，相对路径解析并记警告；不校验目录是否存在）；`getPath` 时对 `appData/userData/logs/temp` 自动 `mkdir -p` |
| `app.getVersion()` | `main.ts:273`、`controllers/usage-stats-controller.ts:38` | ✅ `host.version`，默认 `'1.5.6'`（= 上游 `package.json`） |
| `app.getLocale()` | 15 处 / 10 文件：`main.ts:141`、`app-data-controller.ts:50`、`character-avatar-controller.ts:24`、`external-file-grant-controller.ts:25`、`import-controller.ts:75`、`import-run-failure.ts:44,54,56`、`kb-controller.ts:43,80`、`project-archive-controller.ts:33`、`project-controller.ts:56,66`、`usage-stats-controller.ts:36` | ✅ `host.locale`，默认 `'zh-CN'`；另有 `getSystemLocale()` 等 |
| `app.isPackaged` | `main.ts:153,239,263,264,271`、`usage-stats-controller.ts:22`、`windows-safe-file-system.ts:258` | ✅ getter，默认 `true`，`configureHost({ isPackaged })` 可改 |
| `app.commandLine.appendSwitch(name[, value])` / `.getSwitchValue(name)` / `.hasSwitch(name)` | `main.ts:55,78`、`usage-stats-controller.ts:22` | ✅ 内存 `Map`；默认空表（`hasSwitch('user-data-dir') === false`）；剥离前导 `-`/`--`；`appendSwitch('x')` 记空串；另实现 `appendArgument/removeSwitch` |
| `app.requestSingleInstanceLock()` | `main.ts:97,225` | ✅ 默认恒 `true`；`configureHost({ requestSingleInstanceLock })` 可覆盖（返回 `false` 时 `main.ts` 走 `quit()`）；`releaseSingleInstanceLock()` no-op |
| `app.on('second-instance' \| 'window-all-closed' \| 'activate' \| 'before-quit' \| 'will-quit' \| 'browser-window-focus')`、`app.off('before-quit')` | `main.ts:99,194,202`、`controllers/window-controller.ts:28-29`、`project-archive-controller.ts:185`、`usage-stats-controller.ts:66-67` | ✅ `app` 继承 Node `EventEmitter`（`on/once/off/removeListener/removeAllListeners`）；`browser-window-focus/blur/created/closed` 由虚拟窗口触发；`before-quit`/`will-quit` 传可 `preventDefault()` 事件对象 |
| `app.whenReady().then(...)` | `main.ts:209` | ✅ 返回已 resolve Promise；`isReady()` 微任务后为 true；`ready` 事件触发一次 |
| `app.quit()` | `main.ts:98,197`、`window-controller.ts:102`、`project-archive-controller.ts:188` | ✅ 虚拟流程：`before-quit`（可取消）→ 逐个 `win.close()`（`close` 可 `preventDefault`）→ 全部关闭后触发 `window-all-closed`（内部重入 `app.quit()` 折叠）→ `will-quit`（可取消/延后）→ `quit(event, 0)` → `host.quit(0)`（默认记入 `getQuitCalls()`）；有窗口拒绝关闭则中止、不调 `host.quit` |
| `app.exit(code)` | `main.ts:124,234,292` | ✅ 立即销毁全部窗口（不触发 `close`/`before-quit`/`will-quit`）→ `quit(event, code)` → `host.exit(code)`；期间 `window-all-closed` 里重入 `app.quit()` 被忽略 |
| `app.setAppUserModelId(id)` | `main.ts:57`（win32 分支） | ✅ 记录，`getAppUserModelId()` 可读 |
| `app.dock?.setIcon(...)` | `main.ts:154`（darwin 分支） | ✅ `app.dock === undefined`（可选链安全；Android 上分支不进入） |
| `new BrowserWindow(options)`（1440×900 / show:false 等） | `main.ts:136-150,175-182` | ✅ 类；记录 `options`（浅拷贝 + `webPreferences` 拷贝）；虚拟窗口注册到 `getAllWindows()`；`show !== false` 时初始 focused 并触发 `app` 的 `browser-window-created` + `browser-window-focus` |
| `win.loadURL(url)` / `win.loadFile(file)` | `main.ts:168,170,188` | ✅ 记入 `win.loadHistory`；同步更新 `webContents.mainFrame.url`（`loadFile` 转 `file://` URL）；返回 resolved Promise；不做 I/O |
| `win.setMenuBarVisibility(false)`、`getTitle/setTitle`、`getBounds/setBounds`、`setFullScreen` | `main.ts:157` 等 | ✅ 虚拟状态记录 |
| `win.on('close' \| 'closed')`、`event.preventDefault()`、`win.close()`、`win.destroy()`、`win.isDestroyed()`、`win.id` | `controllers/window-controller.ts:29,38-49,73-74,103`、`main.ts:130` | ✅ `close` 可取消；`destroy` 强制；销毁顺序：移除注册 → `webContents` 发 `destroyed` → `win` 发 `closed` → `app` 发 `browser-window-closed` → 无窗口时 `window-all-closed` |
| `win.isMinimized()/restore()/show()/focus()/isFocused()/minimize()/maximize()/unmaximize()/isMaximized()` | `services/single-instance-runtime.ts:17-22`（`focusExistingInstance`）、`window-controller.ts:55-68`、`stage-notification-controller.ts:13,18` | ✅ 虚拟状态机；`focus()/show()` 触发 `focus` + `app` `browser-window-focus`，`minimize()/blur()` 触发 `blur` + `app` `browser-window-blur` |
| `BrowserWindow.getAllWindows()` / `fromWebContents(webContents)` | `main.ts:129,204,297`、`kb-controller.ts:186`、`writing-stats-controller.ts:9`、`stage-notification-controller.ts:10-12,18`、`window-controller.ts:16` | ✅ 仅返回存活窗口；`fromWebContents` 按 `webContents` 实例同一性返回窗口（销毁后返回 `null`） |
| `win.webContents.send(channel, ...args)` | `main.ts:131`、`kb-controller.ts:187`、`writing-stats-controller.ts:10`、`window-controller.ts:48`、`project-archive-controller.ts:259`（`event.sender.send('portable-export:progress', payload)`） | ✅ 记入 `webContents.sentMessages`（上限 500）并调用 `host.sendToRenderer(channel, ...args)`；无 host 仅记录；host 抛错/异步失败记警告不抛出；销毁后调用丢弃 + 警告 |
| `webContents.id`、`isDestroyed()`、`isCrashed()`、`isLoadingMainFrame()`、`once('destroyed')`、`on('will-navigate' \| 'did-navigate' \| 'render-process-gone')`、`setWindowOpenHandler(handler)` | 32 处 `sender.id`（9 个 controller）、`window-controller.ts:34-43,101`、`main.ts:130,159,165`、`kb-controller.ts`、`project-archive-controller.ts:163`、`external-file-grant-controller.ts:73`、`import-controller.ts:285`、`project-controller.ts:393`、`kb-controller.ts:448`、`character-avatar-controller.ts:43-44` | ✅ `id` 从 1 递增的正整数；`mainFrame = { url, routingId, frameTreeNodeId, processId }`（稳定引用，`event.senderFrame === sender.mainFrame`）；`setWindowOpenHandler` 存 handler 并记录 `windowOpenRequests`；`once('destroyed')` 在 webContents 销毁时触发后清监听；非 Electron 辅助 `requestWindowOpen(url, details?)`、`simulateNavigation(url)`（`will-navigate` 可 `preventDefault`，未拦截时更新 URL 并触发 `did-navigate`）、`simulateCrash()` |
| `ipcMain.handle(channel, listener)`、`handleOnce`、`removeHandler`、`on/once` 及运行时改写 `ipcMain.handle` | `ipc/handle.ts:40`（全部 controller 经 `handle()`）、`main.ts:189,238-239`、`usage-stats-controller.ts:64`、`services/ipc-slow-call-log.ts:25-40`、`services/usage-stats/events.ts:78-88` | ✅ 路由表 + 可写普通对象方法；重复注册抛 `Attempted to register a second handler for '<channel>'`；`handle` 与 `handleOnce` 共用表；`removeHandler` 单删；`guardIpcRegistration` 改写 `handle`/`handleOnce`、`installIpcSlowCallLog`/`observeUsage` 改写 `handle` 均生效；`resetHostForTests()` 恢复原始方法引用 |
| `IpcMainInvokeEvent` / `IpcMainEvent` 形态 | `ipc/handle.ts`、全部 controller（`event.sender.id`、`event.sender.once('destroyed', ...)`、`event.sender.isDestroyed()`）、`startup-controller.ts:22-30`（`event.sender === sender && event.senderFrame === sender.mainFrame`） | ✅ invoke 事件 `{ sender, senderFrame: sender.mainFrame ?? null, ports: [] }`；`on` 事件另带 `frameId/processId/returnValue/defaultPrevented/preventDefault()/reply(channel, ...args)`（`reply` 调 `sender.send`）；`setSender(win.webContents)` 后 `event.sender === win.webContents` 且 `senderFrame === sender.mainFrame`，满足信任校验 |
| `dialog.showOpenDialog(options)` | `utils/remembered-dialog.ts:35`，经 9 个通道：`skills:pick-local`（file/folder）、`character-avatar:choose`（file）、`dialog:select-export-directory`（dir）、`dialog:select-novel-files`（file+multi）、`dialog:select-knowledge-files`（file+multi）、`dialog:select-project-archive`（file）、`dialog:select-project-restore-target`（dir）、`dialog:select-legacy-project`（dir）、`dialog:select-folder`（dir） | ✅ options 浅拷贝（`filters`/`properties` 再拷贝）后传给 `host.pickDirectory`（`properties` 含 `'openDirectory'`）或 `host.pickFiles`；返回 `{ canceled, filePaths }`；兼容 `(browserWindow, options)` 重载；无 host → `{ canceled: true, filePaths: [] }` + 一次警告 |
| `dialog.showSaveDialog(options)` | `utils/remembered-dialog.ts:48`，通道 `dialog:select-project-archive-export` | ✅ 传 `host.saveFile`；返回 `{ canceled, filePath }`（取消 `filePath: ''`）；无 host → `{ canceled: true, filePath: '' }` + 警告 |
| `dialog.showMessageBox(options)` | `controllers/project-controller.ts:413`（`project:import-legacy-copy` 警告确认框，`buttons: [取消, 开始导入]`、`defaultId: 0`、`cancelId: 0`，期望 `response === 1` 才继续） | ✅ 传 `host.showMessageBox`；返回 `{ response, checkboxChecked }`；无 host → `response = cancelId ?? defaultId ?? 0`（默认取消，不误触发导入）+ 警告 |
| `dialog.showOpenDialogSync` / `showSaveDialogSync` / `showMessageBoxSync` | 上游未调用（按任务要求实现） | ✅ `host.*Sync` → `queueSyncDialogResult` FIFO 预设 → 非 thenable 的异步 host 返回值；遇 Promise 无法同步等待时返回取消/默认值 + `dialog.sync-host-async` 警告 |
| `shell.openExternal(url)` | `main.ts:160,248,275`、`controllers/model-provider-resource-controller.ts:14`、`official-homepage-controller.ts:13`、`user-survey-controller.ts:9`、`services/official-homepage-navigation.ts:22`（注入自 `main.ts:160`） | ✅ 调 `host.openExternal(url, options)`；host 返回 `boolean` 透传，返回 `undefined` → `true`，无 host → resolved `true`；host 抛错/reject 原样传给调用方；非字符串/空串 reject `TypeError` |
| `shell.showItemInFolder` | 上游非测试代码 **0 次**（设计映射表提及，按任务实现） | ✅ 空实现（仅参数类型校验，不触达 `openExternal`） |
| `new Notification({ title, body })`、`.on('click' \| 'close')`、`.show()`、`Notification.isSupported()`、`Notification.handleActivation(cb)` | `controllers/stage-notification-controller.ts:7,10,12-20` | ✅ 构造记录 `options/title/body/silent/icon` 并分配自增 `id`（从 1 起）；`show()` 记 `getSentNotifications()`、触发 `show` 事件、调 `host.notify(payload)`（无 host 记警告）；`on('click')` 同时触发 `handleActivation` 回调；`dispatchNotificationEvent(idOrInstance, 'click'\|'close'\|'show')` 供宿主路由；`close()` 发 `close`；`isSupported()` 默认 `true`（`host.notificationSupported === false` 时 false） |
| `safeStorage.isEncryptionAvailable()` / `encryptString(plain)` / `decryptString(Buffer)` / `getSelectedStorageBackend?()` | `controllers/cloud-backup-controller.ts:7,267`（把 `safeStorage` 作为 `SafeStorageLike` 注入）→ `services/cloud-credential-store.ts:186,215,250,252` | ✅ 全同步；`host.keystoreEncrypt`/`keystoreDecrypt` 均为函数且 `keystoreAvailable !== false` → `isEncryptionAvailable()=true`、backend 默认 `'android_keystore'`（可配 `keystoreBackend`）；`encryptString` 返回 `Buffer`（host 可返回 `Buffer/Uint8Array/base64 字符串`），`decryptString` 入参转 `Buffer`；无 host 时：`NODE_ENV=test` 或 `allowInsecureSafeStorageFallback: true` → 不安全回退（`shim-insecure-v1:` + base64 + 一次 `safeStorage.insecure-fallback` 警告）；否则 `isEncryptionAvailable()=false`（上游自动降级 session-only）且 `encryptString/decryptString` 抛明确错误 |
| `Menu.buildFromTemplate(template)` / `Menu.setApplicationMenu(menu)` | `application-menu.ts:4-20` | ✅ `Menu` 实例记录 `template` 与浅拷贝 `items`；`setApplicationMenu` 记录，`Menu.getApplicationMenu()` 可读；`append/insert/getMenuItemById/popup` 最小实现（`popup` 警告 no-op） |
| `nativeImage.createFromBuffer(bytes)` → `.isEmpty()` / `.getSize()` / `.resize({ width\|height, quality })` / `.toPNG()` / `.toJPEG(quality)` | `services/avatar-image.ts:30-38` | ✅ 纯 JS 解析 PNG/JPEG/GIF/WebP 头得到真实尺寸；`resize` 等比/指定尺寸；**无图像编码器**：`toPNG()/toJPEG()/toBitmap()` 返回 0 字节 `Buffer` + 一次 `nativeImage.no-encoder` 警告 → 上游 `compressAvatarImage` 因 `encoded.byteLength > 0` 不成立而**保留原图字节**（不损坏头像）；另实现 `createFromPath`（读文件头，缺失→空图）、`createEmpty`、`createFromDataURL`、`createFromBitmap`、`createNamedImage`、`createThumbnailFromPath` |
| `ipcRenderer.invoke/on/once/removeListener/send`、`contextBridge.exposeInMainWorld`、`webFrame.setZoomLevel/setZoomFactor/getZoomLevel` | `preload.ts:1-33`（预加载脚本，Android 由 `app/www/bridge-shim.js` 提供同签名 `window.aiNovelAPI`） | 🟡 占位：`ipcRenderer.invoke` reject 明确错误（+警告），`send/sendSync` 警告 no-op，EventEmitter 监听仍可本地触发；`contextBridge.exposeInMainWorld` 记录 API（`getExposedInMainWorld()`）+ 一次警告；`webFrame` 仅内存 `zoomLevel`（`factor = 1.2^level`）+ 一次警告不驱动 WebView |
| `session` / `net` | 上游 0 引用 | 🟡 占位：`session.defaultSession.setProxy` 仅记录配置 + 警告、`clearCache/clearStorageData` resolve、权限/证书回调仅记录；`net.fetch` 委托 Node 全局 `fetch`、`net.isOnline()=true`、`net.request/net.resolveHost` 明显抛错 + 警告 |
| 未使用的 Electron 导出（`autoUpdater`/`clipboard`/`globalShortcut`/`powerSaveBlocker`/`Tray`/`screen`/`crashReporter`/`desktopCapturer`） | 上游 0 引用 | 🟡 告警 Proxy：属性访问/调用/`new` 记录 `placeholder.access`/`placeholder.call` 警告并返回占位 Proxy（`.then` 返回 `undefined` 不挂起 `await`） |
| `electron-updater`（`nodeRequire('electron-updater')`） | `services/electron-updater-adapter.ts:56` | ❌ 不在 `electron` 模块内；P2-2 按设计移除更新运行时（不调用 `startUpdateRuntime` / 不打包 `electron-updater`） |

### 2.3 上游对 `ipcMain` 的包装链（垫片需容忍方法被改写）

`main.ts` 启动顺序：`installIpcSlowCallLog(ipcMain)`（`services/ipc-slow-call-log.ts:25-40`，把 `ipcMain.handle` 换成计时包装）→ `guardIpcRegistration(ipcMain, rejectUnlistedIpc(app.isPackaged))`（`ipc/handle.ts:64-75`，同时改写 `handle` 与 `handleOnce`，仅放行经 `handle()` 注册的通道）→ `registerIPCHandlers()`（`usage-stats-controller.ts:64` 的 `observeUsage(ipcMain, onEvent)` 再改写一次 `handle`）。垫片把 `ipcMain` 做成**普通可写对象**（方法为自有属性），`resetHostForTests()` 恢复规范方法引用；冒烟测试里用真实 `handle.ts` 的 `guardIpcRegistration`/`rejectUnlistedIpc` 实测通过。

---

## 3. 垫片导出清单与行为

### 3.1 导出清单（`src/index.ts`）

- **Electron API 对象**：`app`、`commandLine`（同 `app.commandLine`）、`BrowserWindow`、`Notification`、`Menu`、`NativeImage`（类）、`ipcMain`、`dialog`、`shell`、`safeStorage`、`nativeImage`、`session`、`net`、`webFrame`、`ipcRenderer`、`contextBridge`；
- **告警占位 Proxy**：`autoUpdater`、`clipboard`、`globalShortcut`、`powerSaveBlocker`、`Tray`、`screen`、`crashReporter`、`desktopCapturer`；
- **默认导出**：上述 Electron API 组成的对象（`import electron from 'electron'` / `electron.app` 可用）；
- **宿主配置/诊断**：`configureHost`、`getHostEnvironment`、`setHostPlatform`、`getHostPlatform`、`resetHostForTests`、`getShimWarnings`、`clearShimWarnings`、`getSentNotifications`、`getQuitCalls`；
- **宿主 router 辅助**：`invokeFromRenderer(channel, ...args)`、`emitFromRenderer(channel, ...args)`、`setSender(webContentsLike | null)`、`getSender()`、`createVirtualSender({ id?, url? })`、`registerIpcHandlersFrom(router)`（支持 `{ channel: fn }` 或 `{ channels: { channel: fn } }`，批量注册并返回注销函数，中途失败回滚）；
- **对话框同步预设**：`queueSyncDialogResult('open' | 'save' | 'messageBox', value)`、`clearSyncDialogQueue(kind?)`；
- **通知事件路由**：`dispatchNotificationEvent(idOrInstance, 'click' | 'close' | 'show' | 'reply' | 'action' | 'failed', ...args)`；
- **其他**：`getExposedInMainWorld()`、`normalizeOpenDialogResult`、`normalizeSaveDialogResult`、`normalizeMessageBoxResult`、`INSECURE_SAFE_STORAGE_PREFIX`、`DEFAULT_APP_VERSION`、`DEFAULT_APP_LOCALE`、`__dropRuntimeForTests()`；
- **类型**：`HostEnvironment`、`ConfigureHostOptions`、`ShimWarning`、`IpcMain`、`IpcMainInvokeEvent`、`IpcMainEvent`、`IpcHandlerMap`、`IpcRouterLike`、`WebContents`、`WebFrameMainLike`、`OpenDialogOptions`、`OpenDialogReturnValue`、`SaveDialogOptions`、`SaveDialogReturnValue`、`MessageBoxOptions`、`MessageBoxReturnValue`、`BrowserWindowConstructorOptions`、`WindowOpenHandler`、`WindowOpenHandlerResponse`、`NotificationConstructorOptions`、`NotificationPayload`、`MenuItemConstructorOptions`、`NativeImageResizeOptions`、`NativeImageSize`、`SafeStorageLike`、`ShimRuntime` 等。

### 3.2 已实现 / 占位 / 未实现

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| `app` 路径、版本、locale、`isPackaged`、`commandLine`、单例锁、事件、`quit`/`exit`、`setAppUserModelId` | ✅ 已实现 | 见 §2.2；`quit()` 支持 `before-quit`/窗口 `close`/`will-quit` 三级取消与重入折叠；`exit()` 跳过退出事件 |
| `ipcMain`（handle/handleOnce/on/once/off/removeListener/removeHandler/removeAllListeners）+ `invokeFromRenderer`/`emitFromRenderer`/`setSender`/`registerIpcHandlersFrom` | ✅ 已实现 | 重复 handle 抛错；支持上游运行时改写方法；invoke 事件 / on 事件形态区分 |
| `BrowserWindow` + `VirtualWebContents` | ✅ 虚拟实现 | 无真实窗口；`send→host.sendToRenderer`；`loadURL/loadFile` 记录并更新 `mainFrame.url`；窗口状态机与 `app` 窗口事件；`will-navigate`/`did-navigate`/`render-process-gone`/`destroyed`；`setWindowOpenHandler` 存档 |
| `dialog` 异步 open/save/messageBox + 同步版 + `showErrorBox` | ✅ 已实现 | 返回值归一化；无 host 取消 + 警告；`showMessageBox` 默认 `cancelId`（安全默认：不误确认） |
| `shell.openExternal`、`showItemInFolder` | ✅ 已实现 | `openPath`/`trashItem` 为告警占位（不影响上游） |
| `Notification` | ✅ 已实现 | 事件 `show/click/close`；`handleActivation`；`isSupported`；宿主事件路由 helper；无真实系统通知 |
| `safeStorage` | ✅ 已实现 | 同步 host Keystore 钩子优先；不安全回退仅在 `NODE_ENV=test` 或显式 `allowInsecureSafeStorageFallback: true` 时可用并带 `shim-insecure-v1:` 前缀与警告；生产无 host → 不可用 + 明确抛错 |
| `Menu` / `nativeImage` | ✅ 占位实现 | 见 §2.2；`nativeImage` 头解析尺寸可用，编码输出为空 Buffer（有意让上游保留原图） |
| `session` | 🟡 占位 | `defaultSession`/`fromPartition`（缓存）/`fromPath`；`setProxy` 仅记录 + 警告；`clearCache/clearStorageData` resolve；权限/证书回调记录 |
| `net` | 🟡 部分实现 | `net.fetch` = Node 全局 `fetch`（真实可用）；`isOnline()=true`；`request`/`resolveHost` 抛明确错误 + 警告 |
| `webFrame` / `ipcRenderer` / `contextBridge` | 🟡 占位 | preload 在 Android 不运行；见 §2.2 |
| 8 个未用导出（`autoUpdater` 等） | 🟡 告警 Proxy | 访问/调用/构造均记警告，不静默吞关键调用 |
| `electron-updater`、真实窗口、真实系统通知、图像编码、系统级代理、证书钩子、`Tray`/剪贴板/快捷键 | ❌ 未实现 | 不在垫片范围 / 上游未用 / 由 Android 壳与 WebView 桥承担 |

### 3.3 关键行为细节

1. **自愈式共享 runtime**：全部可变状态挂在 `globalThis[Symbol.for('pagekin.electron-shim.runtime.v1')]`。ESM `dist/index.mjs`、CJS `dist/index.cjs`、esbuild alias 内联副本、`node_modules/electron` 拷贝包在同一进程内共享同一份 `host`/`ipcMain` 路由/窗口表/通知表/quit 记录，避免 ESM+CJS 双实例状态分裂（测试 `09` 显式断言 `alias.shim.app === nmBundle.shim.app === cjsBundle.shim.app === app`）。
2. **默认路径**：`getPath` 对 `appData`/`userData`/`home` → `dataDir`；`temp` → `<dataDir>/tmp`；`logs` → `<dataDir>/logs`；`downloads`/`documents`/`desktop`/`music`/`pictures`/`videos` → `<dataDir>/<name>`；`sessionData` → `<dataDir>/sessionData`（或覆盖后的 userData 下）；`recent` → `<appData>/recent`；`crashDumps` → `<temp>/crashDumps`；`exe`/`module` → `process.execPath`。未知名字抛 `Failed to get '<name>' path.`（setPath 同理）。宿主可用 `paths: { name: dir }` 或 `app.setPath(name, dir)` 覆盖；`setPath` 不要求目录已存在（上游 `main.ts` 首次启动直接 `setPath('userData', path.join(appData, 'ai-novel-writer'))`）。
3. **`app.quit()` 虚拟状态机**：`quitActive` 防重入；`exit()` 期间 `exiting=true` 使窗口销毁触发的 `window-all-closed → app.quit()` 被忽略；`before-quit` / `will-quit` 事件对象 `{ preventDefault(), defaultPrevented }`；窗口 `close` 事件 `{ preventDefault(), defaultPrevented }`。`window-controller.ts` 的「退出先问渲染端 → `window:resolve-close` proceed → 再次 `app.quit()`」完整链路在冒烟测试中跑通且 `host.quit(0)` 只调一次。
4. **IPC 事件信任**：`invokeFromRenderer` 每次构造新事件对象；`event.sender = getSender()`；`event.senderFrame = sender.mainFrame ?? null`。默认 sender 为独立 `VirtualWebContents(id=1, url='https://localhost/')`；宿主在创建窗口并 `loadURL(rendererUrl)` 之后调 `setSender(win.webContents)`。`startup-controller.ts` 的三重校验（`event.sender === trusted`、`event.senderFrame === sender.mainFrame`、URL 去 hash 相等）在冒烟测试中验证通过。
5. **错误语义**：`ipcMain.handle` 重复注册抛 `Error("Attempted to register a second handler for '<channel>'")`；`invokeFromRenderer` 无处理器时抛 `Error("No handler registered for '<channel>'")`；handler 抛错/reject 时 `invokeFromRenderer` 以**原错误对象** reject（上游 `handle.ts` 已把未登记错误脱敏成 `IPC_HANDLER_FAILED`，冒烟测试验证）。`handleOnce` 被调用前即从表移除（即使抛错也消费掉）。
6. **警告与诊断**：所有警告统一进 `getShimWarnings()`（`{ code, message, at }`，环形上限 300；`warnOnce` 去重）；`consoleWarnings` 默认在 `NODE_ENV !== 'test'` 时镜像到 `console.warn`（`[electron-shim] ...`），测试环境保持安静；支持 `onWarning` 回调。主要 code：`dialog.host-missing`、`dialog.sync-host-async`、`dialog.showErrorBox`、`safeStorage.insecure-fallback`、`safeStorage.*` 抛错、`notification.no-host`、`notification.notify.failed`、`notification.show.closed`、`notification.activation.failed`、`nativeImage.no-encoder`、`menu.placeholder`、`shell.placeholder`、`session.setProxy`、`session.placeholder`、`net.request`、`net.resolveHost`、`webFrame.placeholder`、`ipcRenderer.placeholder`、`contextBridge.placeholder`、`placeholder.access`、`placeholder.call`、`webContents.send.destroyed`、`webContents.openDevTools`、`sendToRenderer.failed`、`host.quit.failed`、`host.exit.failed`、`app.setPath.relative`、`app.placeholder`、`window.open` 等。

---

## 4. HostEnvironment 接口

`configureHost(patch)` 为**合并**语义；传入 `undefined` 的可选字段会被删除（如 `configureHost({ showMessageBox: undefined })` 清除既有回调）。`getHostEnvironment()` 返回浅拷贝。

| 字段 | 类型 | 默认 | 被谁消费 |
| --- | --- | --- | --- |
| `dataDir` | `string` | `<os.tmpdir()>/pagekin-electron-shim` | `app.getPath` 默认根（不可为空串） |
| `paths` | `Record<string, string>` | `{}` | `app.getPath` 覆盖（`setPath` 优先） |
| `platform` | `string`（可 `'android'`） | `process.platform` | 仅垫片内部默认值；不修改 `process.platform` |
| `version` | `string` | `'1.5.6'` | `app.getVersion()` |
| `locale` | `string` | `'zh-CN'` | `app.getLocale()` / `getSystemLocale()` |
| `isPackaged` | `boolean` | `true` | `app.isPackaged` |
| `appName` | `string` | `'ai-novel-writer'` | `app.getName()` |
| `appPath` / `homeDir` / `tmpDir` | `string?` | 无 | `app.getAppPath()` / `getPath('home' \| 'temp')` |
| `sendToRenderer` | `(channel, ...args) => void` | 无 | `webContents.send` |
| `openExternal` | `(url, options?) => unknown` | 无 → `true` | `shell.openExternal`（返回 `false`/reject 透传） |
| `pickFiles` / `pickDirectory` | `(options) => unknown`（值或 Promise） | 无 → 取消 + 警告 | `showOpenDialog` |
| `saveFile` | `(options) => unknown` | 无 → 取消 + 警告 | `showSaveDialog` |
| `showMessageBox` | `(options) => unknown` | 无 → `cancelId ?? defaultId ?? 0` + 警告 | `showMessageBox` |
| `pickFilesSync` / `pickDirectorySync` / `saveFileSync` / `showMessageBoxSync` | 同步函数 | 无 | 同步对话框版 |
| `notify` | `(payload: NotificationPayload) => unknown` | 无 → 记录 + 警告 | `Notification.show()`；`payload.notification` 为实例引用，`payload.id` 可用于 `dispatchNotificationEvent` |
| `notificationSupported` | `boolean` | `true` | `Notification.isSupported()` |
| `keystoreEncrypt` | `(plain: string) => Buffer \| Uint8Array \| string`（同步） | 无 | `safeStorage.encryptString` |
| `keystoreDecrypt` | `(encrypted: Buffer) => string`（同步） | 无 | `safeStorage.decryptString` |
| `keystoreAvailable` | `boolean` | 由两个函数是否齐全决定 | `safeStorage.isEncryptionAvailable()` |
| `keystoreBackend` | `string` | `android_keystore`（platform=android）/`host_keystore` | `safeStorage.getSelectedStorageBackend()` |
| `allowInsecureSafeStorageFallback` | `boolean` | `NODE_ENV === 'test'` | 无 host keystore 时是否允许 `shim-insecure-v1:` 回退 |
| `requestSingleInstanceLock` | `(additionalData?) => boolean` | 恒 `true` | `app.requestSingleInstanceLock()` |
| `quit` / `exit` | `(code?: number) => void` | 记录到 `getQuitCalls()` | `app.quit()` 完成后 / `app.exit(code)` |
| `consoleWarnings` / `onWarning` | `boolean` / `(w: ShimWarning) => void` | `NODE_ENV !== 'test'` / 无 | 警告输出 |

---

## 5. 接入示例

### 5.1 esbuild alias

```js
await esbuild.build({
  entryPoints: ['android-host-entry.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22',
  outfile: 'nodejs-project/host.mjs', external: ['node:*'],
  alias: { electron: '<Pagekin>/安卓移植/host/electron-shim/dist/index.mjs' },
})
```

- **必须指向 `dist/index.mjs` 文件**（不要指向包目录或 `dist/index.cjs` 用于 ESM 输出）——与 P2-3 §6 的发现一致：指向目录会解析 `main → index.cjs`，ESM bundle 内 CJS 互操作会生成 `__require` 运行时错误；入口本身是 CJS bundle 时改用 `format: 'cjs'` 并对齐 `dist/index.cjs`。
- esbuild alias 只重写 `import ... from 'electron'`（及未遮蔽的 `require('electron')`）；上游主进程 32 条 import 全部是静态 `import`，alias 可完全消除 `electron` specifier（冒烟包实测 `leftoverElectronSpecifiers=0`）。若后续出现 `createRequire(import.meta.url)('electron')` 局部 `require`，请同时部署 §5.2 的 `node_modules/electron` shim。

### 5.2 `node_modules/electron` shim

```powershell
# 方式 1：自包含拷贝（推荐发布；把 dist 拷入目标 node_modules/electron）
node scripts/make-node-modules-shim.mjs <nodejs-project>/node_modules/electron

# 方式 2：转发式（开发期；index.cjs/index.mjs 转发回 dist/）
node scripts/make-node-modules-shim.mjs <nodejs-project>/node_modules/electron --forward ../../host/electron-shim/dist
```

生成内容：`package.json`（`name:"electron"`、`main:"./index.cjs"`、`exports["."] = { types, import: "./index.mjs", require: "./index.cjs", default: "./index.cjs" }`）+ `index.mjs`/`index.cjs`/`index.d.ts`/`core.d.ts`/`types.d.ts`。打包时保留 `--external:electron`，运行时 Node 从 bundle 所在目录向上解析到 `nodejs-project/node_modules/electron`。仓库内已验证产物：`artifacts/smoke/node_modules-mode/`（自包含拷贝 + ESM/CJS bundle）与 `artifacts/node_modules-shim-example/node_modules/electron/`（转发式示例）。

注意：Android 打包的 `nodejs-project` 不要带上桌面 `electron`/`electron-updater` 包（PoC 已知桌面 `electron` 二进制与 prebuilds 体积大且不可用）；`node_modules/electron` 只放本垫片包。

---

## 6. 测试结果

### 6.1 一条命令

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\electron-shim'
& "C:\Program Files\nodejs\npm.cmd" test        # = node scripts/run-tests.mjs
# 或分别执行： node scripts/build.mjs ; node scripts/build-smoke.mjs ; node scripts/typecheck.mjs ; $env:NODE_ENV='test'; node --test
```

`run-tests.mjs` 依次执行：`build.mjs` → `build-smoke.mjs` → `tsc --noEmit -p tsconfig.json` → `NODE_ENV=test node --test`，输出落盘 `artifacts/test-run.txt`（构建日志 `artifacts/build-log.txt`、`artifacts/smoke-build.txt`）。

### 6.2 原始结果

```text
built dist: dist/index.mjs 73406B, dist/index.cjs 77709B, dist/index.d.ts 5665B, dist/core.d.ts 15430B, dist/types.d.ts 9732B
esbuild 0.28.2 node v26.13.0

[alias] artifacts/smoke/upstream-smoke-alias.mjs 340667B inputs=31 upstreamModules=14 leftoverElectronSpecifiers=0
[alias] upstream: electron/application-menu.ts, electron/controllers/startup-controller.ts, electron/controllers/window-controller.ts, electron/ipc/handle.ts, electron/services/app-data-locator.ts, electron/services/avatar-image.ts, electron/services/import-source-identity-secret.ts, electron/services/official-homepage-navigation.ts, electron/services/session-end-hold.ts, electron/services/single-instance-runtime.ts, electron/services/unsaved-edits-store.ts, electron/utils/config-utils.ts, electron/utils/remembered-dialog.ts, electron/utils/windows-file-busy-retry.ts
[node_modules] artifacts/smoke/node_modules-mode/app-bundle.mjs 261970B importsElectron=true
[node_modules] artifacts/smoke/node_modules-mode/app-bundle.cjs 265211B requiresElectron=true
[node_modules] shim -> artifacts/smoke/node_modules-mode/node_modules/electron/index.mjs 73406B
[node_modules] forwarding example -> artifacts/node_modules-shim-example/node_modules/electron (index.cjs/index.mjs forward to dist/)

$ tsc --noEmit -p tsconfig.json  (exit 0)
(no output)

$ NODE_ENV=test node --test  (exit 0)
ℹ tests 91
ℹ suites 0
ℹ pass 91
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 186.5924
```

**通过 / 失败数：91 通过 / 0 失败**（`test/` 下 9 个 `.test.mjs` 文件；`tsc --noEmit` exit 0；`npm test` 实测 exit 0）。

### 6.3 分文件结果

| 测试文件 | 用例数 | 覆盖内容 | 结果 |
| --- | ---: | --- | --- |
| `01-app.test.mjs` | 15 | 默认 host（版本/locale/isPackaged/whenReady）、`configureHost({dataDir})` 路径推导与 `paths` 覆盖、`setPath('userData')` 与相对路径警告、可配置项与 `setHostPlatform` 不改 `process.platform`、`commandLine` 开关表、事件 `on/once/off`、`requestSingleInstanceLock`、`quit()` 完整时序与 `before-quit`/窗口 close/`will-quit` 取消及重入折叠、`exit(code)` 跳过退出事件、默认 quit 记录、`resetHostForTests` | 全过 |
| `02-ipc-main.test.mjs` | 12 | `handle`+`invokeFromRenderer` 事件形态/参数/同步与异步/错误透传、重复注册报错文案、`handleOnce`、类型校验、`removeHandler`/无 handler 拒绝、`on/once/emitFromRenderer` 与 `preventDefault`/`removeAllListeners`、`reply()`、`setSender`/默认 sender/`createVirtualSender`、上游改写 `handle`/`handleOnce` 后 `resetHostForTests` 恢复规范方法引用、`registerIpcHandlersFrom` 两种形态与回滚 | 全过 |
| `03-window.test.mjs` | 10 | 构造 options 记录与 `getAllWindows`/`fromWebContents`/`fromId`、`webContents.send→host.sendToRenderer` 与 `sentMessages`、无 host/host 抛错/异步失败容错、`close` 取消与 `destroy` 事件顺序/`window-all-closed` 仅末窗触发/销毁后 send、`app` 窗口事件与窗口状态机、`loadURL/loadFile` 记录与 `mainFrame.url`、`will-navigate` 可取消/`did-navigate`、`setWindowOpenHandler`+`requestWindowOpen`、`simulateCrash`/`simulateNavigation`/`once('destroyed')`、`fromWebContents(event.sender)` 窗口操作 | 全过 |
| `04-dialog.test.mjs` | 12 | `showOpenDialog→pickFiles` options 拷贝透传、`openDirectory→pickDirectory`、返回值 11 种归一化、`showSaveDialog→saveFile` 与 9 种归一化、`(win, options)` 重载、无 host 取消 + 去重警告、host 拒绝透传、`showMessageBox` 映射/安全默认/重载/checkbox、同步版 `*Sync`、`queueSyncDialogResult` FIFO、异步 host 遇同步版警示、`showErrorBox` 警告 | 全过 |
| `05-shell-notification.test.mjs` | 8 | `shell.openExternal` 委托/默认 `true`/返回 `false`/抛错/reject/非法 URL、`showItemInFolder` 空实现、`Notification` 构造与 `show()→host.notify(payload)`/`show` 事件/幂等、`click`/`close` 事件（实例 emit 与 `dispatchNotificationEvent(id, ...)`）、`handleActivation` 点击触发（含异常隔离）、`isSupported`、无 host/抛错/异步失败容错 | 全过 |
| `06-safe-storage.test.mjs` | 9 | 注入 host Keystore 同步往返与 backend、`base64 字符串`/`Uint8Array` 返回归一化、`keystoreBackend`/错误透传/返回类型校验、`keystoreAvailable=false`、仅单侧函数不可用、`NODE_ENV=test` 不安全回退（前缀/往返/警告/拒绝非回退密文/类型校验）、生产无 host（`isEncryptionAvailable=false` + 明确抛错）、`allowInsecureSafeStorageFallback` 双向开关、注入 Keystore 优先于回退 | 全过 |
| `07-menu-nativeimage.test.mjs` | 6 | `Menu.buildFromTemplate`/`setApplicationMenu`/`getApplicationMenu`/`null` 清除/参数校验、`append/insert/getMenuItemById/popup` 警告、`nativeImage.createFromBuffer` PNG 尺寸/缩放/裁剪/空 Buffer 编码与一次警告、JPEG/GIF/WebP 头/空图/非法输入/`createFromBuffer` 显式尺寸/`scaleFactor`、`createFromPath`/`createFromDataURL`/`createFromBitmap`/`createNamedImage`/`createThumbnailFromPath`、上游头像压缩算法回退保留原图 | 全过 |
| `08-placeholders.test.mjs` | 7 | 导出面与默认导出对象一致、`session`（`fromPartition` 缓存/`setProxy` 警告/config/`clearCache`/权限与 UA/占位警告）、`net.fetch` 真实委托（`data:` URL）/`isOnline`/`request`/`resolveHost` 抛错、告警 Proxy（`.then` 不挂起、访问/调用/`new` 警告）、`webFrame` 缩放状态与校验、`ipcRenderer` 占位与本地事件、`contextBridge` 记录 | 全过 |
| `09-import-upstream-smoke.test.mjs` | 12 | 冒烟包检查（alias 零残留、node_modules 解析到本地 shim、转发示例）、多副本共享 runtime、真实 `handle.ts` 全流程、`remembered-dialog.ts` + `app-data-locator`、`import-source-identity-secret.ts`、`startup-controller.ts` 信任校验、`window-controller.ts` 关窗守卫 + `app.quit()` 握手、`application-menu.ts` + `avatar-image.ts` + `official-homepage-navigation.ts`、`single-instance-runtime.ts`、node_modules ESM/CJS bundle、转发示例包、dist CJS 入口 | 全过 |

### 6.4 「导入上游真实模块冒烟」明细

构建：`scripts/build-smoke.mjs` 用 esbuild 读取上游只读源码打包 `electron/ipc/handle.ts`、`electron/utils/remembered-dialog.ts`、`electron/services/import-source-identity-secret.ts`、`electron/controllers/startup-controller.ts`、`electron/controllers/window-controller.ts`、`electron/application-menu.ts`、`electron/services/avatar-image.ts`、`electron/services/official-homepage-navigation.ts`、`electron/services/single-instance-runtime.ts`（连带 `app-data-locator.ts`、`utils/config-utils.ts`、`unsaved-edits-store.ts`、`session-end-hold.ts`、`windows-file-busy-retry.ts`，共 **14 个上游模块**）。

| 形态 | 产物 | 运行时解析 | 结果 |
| --- | --- | --- | --- |
| A. esbuild alias（`alias: { electron: dist/index.mjs }`） | `artifacts/smoke/upstream-smoke-alias.mjs`（340,667 B，31 inputs，`electron` 残留 0） | 垫片代码内联进 bundle，经 `globalThis` runtime 与外部 `dist/index.mjs` 共享状态 | ✅ 12 个冒烟用例通过 |
| B1. `node_modules/electron`（ESM bundle，`electron` external） | `artifacts/smoke/node_modules-mode/app-bundle.mjs`（`import … from "electron"` 保留）+ `node_modules/electron/index.mjs`（拷贝） | Node 从 bundle 位置解析到 `node_modules-mode/node_modules/electron/index.mjs`；`createRequire(...).resolve('electron')` 断言指向该目录而非 Pagekin 桌面 `node_modules/electron` | ✅ |
| B2. `node_modules/electron`（CJS bundle，`require("electron")`） | `artifacts/smoke/node_modules-mode/app-bundle.cjs` + `node_modules/electron/index.cjs` | 与 ESM 副本共享同一 runtime；CJS bundle 注册的 handler 可被 ESM 侧 `invokeFromRenderer` 调用 | ✅ |
| B3. 转发式 shim 示例 | `artifacts/node_modules-shim-example/node_modules/electron/`（`make-node-modules-shim.mjs` 生成，转发到 `dist/`） | ESM `export *` / CJS `module.exports = require(...)` 均解析到 `dist` 且共享 runtime | ✅ |

真实上游函数调用结果摘要：

- **`electron/ipc/handle.ts`**：`handle()` 注册的 handler 收到 `{ sender, senderFrame === sender.mainFrame, ports: [] }` 与原始参数；抛未登记错误（含 `SQLITE_CANTOPEN: C:\...`）时渲染端只拿到 `IPC_HANDLER_FAILED`、原文进 main 日志；已登记码（`ProjectSessionStaleError('PROJECT_SESSION_STALE')`）原实例透传；失败封套 `{success:false,error:'raw'}` 归一为 `IPC_HANDLER_FAILED`、成功封套原样；真实 `guardIpcRegistration` + `rejectUnlistedIpc(false)` 下直接 `ipcMain.handle` 抛「没有经 electron/ipc/handle.ts 的 handle() 注册」、经 `handle()` 注册成功；`rejectUnlistedIpc(true)` 下直接注册被包上同款脱敏；随后 `resetHostForTests()` 恢复规范 `ipcMain.handle`。
- **`electron/utils/remembered-dialog.ts` + `app-data-locator.ts`**：安装真实 `installGlobalDataLocator(tempGlobalRoot, …)` 后，首次 `showOpenDialogInLastDirectory('import-source', opts)` 原样透传 options 并写入 `config.json.dialogDirectories['import-source'] = dirname(选中文件)`；同 kind 二次打开 options 自动带 `defaultPath = 记住的目录`；取消不改记忆；`openDirectory` 记住所选目录本身；`showSaveDialogInLastDirectory('project-archive', {defaultPath:'backup.pkarchive'})` 记住 `dirname(filePath)` 且下次 `defaultPath = path.join(记住目录, 'backup.pkarchive')`；无 host 时返回 `{canceled:true,filePaths:[]}` + 警告。
- **`electron/services/import-source-identity-secret.ts`**：`loadApplicationImportSourceSecret()` 在 `app.getPath('userData')`（= `configureHost({dataDir})`）下创建 32 字节 `import-source-identity.secret`，二次调用复用同一密钥；换 `dataDir` 得到不同密钥；`app.setPath('userData', dirC)` 后写入 `dirC`。
- **`electron/controllers/startup-controller.ts`**：`win.loadURL('https://localhost/')` + `setSender(win.webContents)` + `getTrustedSender: () => win.webContents` 时 `startup:get-state` 返回 `{ state:'ready', globalGeneration:'gen-smoke-1', launchId }`；带 hash 的 URL 仍可信；`startup:open-file-helper-guide` 转发 locale 并返回 true；换成另一个 `VirtualWebContents` sender 后返回 `{state:'blocked'}` / `false`。
- **`electron/controllers/window-controller.ts` + `app.quit()`**：`installWindowCloseGuard(win)` + `registerWindowController()` 后，`window:minimize` → `{success:true}` 且 `isMinimized()`，`window:toggle-maximize` 切换 `{success:true,maximized}`，`window:hold-session-end(null)` → `{success:true}`；`app.quit()` 被 close guard 拦截，`host.sendToRenderer` 收到 `('window:close-requested', { requestId: '<winId>:1' })`，`host.quit` 未调用；`window:resolve-close` 传错/过期 id → `{success:false}`；`cancel` → 窗口存活；再次 `app.quit()` 发出新 id `:2`；`proceed` → 窗口销毁、`host.quit(0)` 恰好一次、`webContents.sentMessages` 记有 `window:close-requested`；窗口销毁后 `window:minimize` → `{success:false}`。
- **`electron/application-menu.ts` / `avatar-image.ts` / `official-homepage-navigation.ts`**：`installApplicationMenu()` 后 `Menu.getApplicationMenu().items` 为 `fileMenu, editMenu, View, windowMenu, help`（非 darwin 共 5 项；View 子菜单 5 项）；`compressAvatarImage(fakePng(1024,512)+4096B, 'png')` 返回**原 Buffer**（`toPNG()` 空 Buffer → 保留原图，`extension` 仍 `'png'`）；`detectAvatarExtension`/`avatarMime` 正常；官方首页 `WindowOpenHandler` 拦截 `window.open` 返回 `{action:'deny'}` 并通过 `shell.openExternal` 调 `host.openExternal(OFFICIAL_HOMEPAGE_URL)`，非官方 URL 不触发。
- **`electron/services/single-instance-runtime.ts`**：`configureSingleInstanceRuntime` 在默认锁下返回 `true` 并注册 `second-instance`；触发后最小化窗口被 `restore()/show()/focus()`；host 返回 `requestSingleInstanceLock()=false` 时返回 `false` 并触发 `app.quit() → host.quit(0)`；`releaseSmokeRequested=true` 时短路不请求锁。

---

## 7. 已知差异与未实现项

| # | 项 | 差异 / 限制 | 影响与处理 |
| --- | --- | --- | --- |
| 1 | 对话框同步版 `showOpenDialogSync/showSaveDialogSync/showMessageBoxSync` | host 回调是异步（返回 Promise）时无法同步等待：优先用 `host.*Sync`，其次 `queueSyncDialogResult` 预设 FIFO，再次非 thenable 返回值；否则返回取消/默认值并记 `dialog.sync-host-async` | 上游只调用异步版 `showOpenDialog/showSaveDialog/showMessageBox`；同步版仅测试/预设队列可用 |
| 2 | `safeStorage` 必须同步 | 只接受同步 `host.keystoreEncrypt/keystoreDecrypt`；Android Keystore 的 Capacitor 调用是异步的，无法直接透传 | P2-2 启动时先异步取得/创建主密钥并缓存，再用 `node:crypto` AES-256-GCM（或同步原生桥）实现这两个同步函数；未就绪时生产环境 `isEncryptionAvailable()` 返回 `false`，上游自动降级为 session-only（有 `CLOUD_CREDENTIAL_SESSION_ONLY` 提示，不崩溃） |
| 3 | 无 host Keystore 时 `NODE_ENV=test` 默认可用不安全回退 | 回退密文为 `shim-insecure-v1:` + base64（未加密），只应出现在测试/开发；生产 `NODE_ENV` 未设且未显式开启时 `isEncryptionAvailable()` 为 `false` 且 `encryptString` 抛明确错误 | 不得在生产配置 `allowInsecureSafeStorageFallback: true`；P2-2 必须注入 Keystore 实现 |
| 4 | `BrowserWindow` / `WebContents` 为虚拟对象 | 不创建真实窗口、不渲染、不导航、不加载 preload；`loadURL/loadFile` 仅记录并同步更新 `mainFrame.url`（`isLoadingMainFrame()` 默认 false）；无 `webContents.session`、`executeJavaScript` 恒 resolve `undefined`、`openDevTools/reload` no-op/警告；`webContents.send` 在销毁后丢弃并记警告（Electron 抛 `Object has been destroyed`） | Android 的真实窗口/导航/缩放/安全区由 WebView + Capacitor 壳负责；P2-2 用 `await win.loadURL(rendererUrl)`（或直接设 `win.webContents.mainFrame.url`）+ `setSender(win.webContents)` 对齐信任校验 |
| 5 | 通知 `handleActivation` 语义 | 上游只在 `process.platform === 'win32'` 注册 `Notification.handleActivation`（Android 上 `process.platform==='android'` 不进入）；垫片仍保留该 API，且实例 `click` 事件同时触发 activation 回调 | 无害（`focusExistingInstance` 幂等）；Android 通知点击由宿主 `dispatchNotificationEvent(id, 'click')` 路由到 `notification.on('click')` 处理器 |
| 6 | `nativeImage` 无图像编码器 | 能解析 PNG/JPEG/GIF/WebP 头尺寸、等比 resize/crop，但 `toPNG()/toJPEG()/toBitmap()` 返回空 Buffer（并记一次警告）；`createFromNamedImage` 返回空图；`toDataURL` 返回空 data URL；`createThumbnailFromPath` 仅返回请求尺寸占位 | 上游 `compressAvatarImage` 因此原样保留头像字节（不会损坏，也不会压缩）；若以后要压缩头像需在宿主接原生编解码 |
| 7 | `session` / `net` | 上游未用；`session.setProxy` 仅记录不设系统代理（Android 不支持系统级代理），`net.fetch` 用 Node 全局 `fetch`，`net.request/resolveHost` 抛错；`session` 的 cookies/webRequest 等未提供 | P2-2 用 `electron/network-proxy.ts`（undici dispatcher）处理应用内代理；需要 Electron `net` 细节时再扩展 |
| 8 | 告警 Proxy 占位导出 | `autoUpdater/clipboard/globalShortcut/powerSaveBlocker/Tray/screen/crashReporter/desktopCapturer` 访问/调用返回新 Proxy 并记警告，不会真正生效；不返回可用结果 | 上游非测试代码 0 引用；如未来使用会先看到 `placeholder.*` 警告 |
| 9 | `electron-updater` | 不在垫片范围（上游 `createRequire('electron-updater')`） | P2-2 不调用 `startUpdateRuntime` / 不打包 `electron-updater`；`app` 的 `autoUpdater` 占位 Proxy 仅防误用 |
| 10 | `invokeFromRenderer` 错误包装 | reject 处理器原始错误（保留 `name/message/code/实例`），不做 Electron 渲染端的 `Error invoking remote method '<channel>': Error: …` 二次包装 | 上游 `handle.ts` 已脱敏为 `IPC_HANDLER_FAILED` 或已登记码；P2-2 router 用 `error.message` 回传 `bridge-shim`（其构造 `Error(message)` 并带 `code`） |
| 11 | `app.getPath` 细节 | `setPath` 不校验目录存在、不自动创建目标目录；默认 `getPath` 会 `mkdir -p` `appData/userData/logs/temp`；`sessionData` 默认 `<dataDir>/sessionData`（Electron 默认 `userData`）；`home` 默认 `dataDir`（Android 无桌面 home 概念） | 上游只依赖 `userData`/`appData` 为绝对路径且可写；P2-2 传存在的 `dataDir` 即可 |
| 12 | `app.quit()` / 窗口事件时序 | 同步触发；`browser-window-focus` 在 `show !== false` 的新窗口构造时同步触发一次；销毁顺序为 webContents `destroyed` → window `closed` → app `browser-window-closed` → 末窗 `window-all-closed`；`will-quit` 被 `preventDefault()` 后需再次 `app.quit()` | 与上游 `window-controller`、`project-archive-controller` 用法对齐（冒烟验证）；`browser-window-focus` 早于真实 Electron 的异步聚焦，不影响 usage-stats 采样 |
| 13 | IPC 事件/参数 | 不做结构化克隆（同进程直接传引用；二进制需 P2-2 桥接层自行 base64 编解码）；`emitFromRenderer` 的 `event.preventDefault()` 只置 `defaultPrevented` 标志不拦截；`on` 监听器抛错按 Node EventEmitter 语义上抛 | 与 P1-2 协议（JSON 载荷）一致；上游主进程 IPC 参数基本为 JSON |
| 14 | `ipcMain` 细节 | `handle` 校验通道非空字符串、listener 为函数；重复注册抛错文案 `Attempted to register a second handler for '<channel>'`；`removeAllListeners()` 只清 `on/once` 监听，不清 invoke handler（需 `removeHandler`） | 与 Electron 语义一致；`registerIpcHandlersFrom` 批量注册遇重复/非法会回滚已注册项 |
| 15 | `process.platform` 未被垫片改写 | `configureHost({platform:'android'})` / `setHostPlatform('android')` 只影响垫片内部（如默认 backend 名）；`process.platform` 仍是运行时真实值（Android 上为 `'android'`，本机测试为 `'win32'`） | 上游 `process.platform === 'win32'/'darwin'/'linux'` 分支在 Android 上自然不进入；`windows-safe-file-system.ts` 的 win32 helper 路径不进入（P2-2 不打包 win32 helper） |
| 16 | 未做真实窗口/通知/SAF/Keystore 集成 | 全部平台能力通过 `HostEnvironment` 注入；本包只做 Node 层兼容与虚拟化 | 平台壳集成属 P2-2；P0 插件可复用能力见 §8 |
| 17 | 运行环境 | 本机 Node **v26.13.0**（win32）验证；目标 Node **24.5.0**（Android）未连设备复测 | 代码只用 Node 22+ 既有 API（`node:events/fs/os/path/url`、`EventEmitter`、`globalThis.fetch`、`Symbol.for`）；`tsc` target ES2022、esbuild target node22；真机复测清单见 §8 |
| 18 | 类型层 | `dist/*.d.ts` 覆盖本垫片导出与上游 `import type` 的 7 个符号；未提供 Electron 全局命名空间 `Electron.IpcMainInvokeEvent`（上游 `project-controller.ts:388` 用到） | P2-2 用 esbuild 打包（类型擦除）不受影响；若对上游跑 `tsc` 需补全局 `Electron` 声明或 types 路径映射 |
| 19 | `app.dock`、`app.on('ready')`、`whenReady` | `dock` 恒 `undefined`；`ready` 事件在 runtime 创建/重置后的微任务里触发，`isReady()` 很快为 `true`；`whenReady()` 立即 resolve | 上游只用 `app.dock?.setIcon`（darwin 分支）与 `app.whenReady().then(...)`，兼容 |
| 20 | `worker-electron-stub` | 依赖 Node `module.registerHooks`（22.15+/24 有，本机 26.13 可用）为 worker 生成 `electron` 具名导出桩；垫片只保证 `Object.keys(electron)` 含全部符号 | P2-2 若 worker 打包 `portable-export-worker`/`project-sqlite-worker`，需在 24.5 设备实测 `registerHooks` 与 `Object.keys` 传入的符号列表（`data:text/javascript` 动态模块） |

---

## 8. 下一步 P2-2 接入建议

1. **启动顺序**：宿主入口先 `configureHost({...})`，再 `await import('./upstream/main')`（或等价入口）。`main.ts` 在模块顶层执行 `app.commandLine.getSwitchValue('user-data-dir')` 与 `app.setPath('userData', resolveDefaultUserData(app.getPath('appData')))`：默认 `dataDir = <filesDir>` → `userData = <filesDir>/ai-novel-writer`、`VELA_HOME = <filesDir>/ai-novel-writer-data`（`resolveGlobalDataRoots` 在 `userData === appData/ai-novel-writer` 时改用 `-data` 后缀）；若想固定布局，用 `configureHost({ dataDir, paths: { appData, userData } })`（`paths` 优先于默认）或不要在开关表里设 `user-data-dir`（一旦设置必须是绝对路径，否则 `main.ts` 抛 `USER_DATA_PATH_MUST_BE_ABSOLUTE`）。
2. **窗口与信任发送者**：宿主创建 `const win = new BrowserWindow({...})` 后 `await win.loadURL(RENDERER_URL)`（`RENDERER_URL` 与传给 startup-controller / `getTrustedSender` 的 `rendererUrl` 相同，如 `https://localhost/`），然后 `setSender(win.webContents)`；`getTrustedSender: () => win.webContents`。这样上游 `startup-controller.ts` 的 `event.sender === sender && event.senderFrame === sender.mainFrame && URL(去 hash) 相等` 校验通过（已在冒烟中验证）。若后续 WebView 真实 URL 变化（hash 路由无影响；pathname 变化会失配），需要同步 `win.webContents.mainFrame.url`。
3. **IPC 路由映射**（对照 `app/www/bridge-shim.js` 协议 v0.1.0 / `app/www/nodejs/index.js`）：
   - `ipc:invoke (id, channel, args)` → `try { value = await invokeFromRenderer(channel, ...args); post ipc:result({id, value}) } catch (e) { post ipc:result({id, error: {message: e.message, code: e.code ?? e.name}} ) }`；向上游 `handle()` 已脱敏错误，不要额外套 `IPC_HANDLER_FAILED`。
   - `ipc:send (channel, args)` → `emitFromRenderer(channel, ...args)`（目前上游主进程未用 `ipcRenderer.send`，保留通道）。
   - `sendToRenderer(channel, ...args)` → 若 `args.length <= 1` 发 `payload = args[0]`，否则发 `args`；对应 `bridge-shim` 的 `on(channel, cb(payload))`。上游所有事件都是单 payload（`update:state`、`writing-stats:changed`、`window:close-requested`、`portable-export:progress`）。
   - 握手 `bridge:ready` 仍由 router 发；`setSender` 不要因页面 reload 改变（同一 virtual webContents 即同一 sender，文件名/授权按 `sender.id` 绑定，reload 后 id 不变）。
4. **safeStorage/Keystore（同步钩子）**：P0 `PagekinPlatformPlugin` 的 `encrypt/decrypt` 是异步 Capacitor 方法。建议宿主启动阶段（在 `registerCloudBackupController` 可能读取凭据之前）：
   - 方案 A（推荐，设计 §2.2）：经桥接异步从 Android Keystore 取出/创建 32 字节主密钥（或直接取 `encrypt("master")` 包装的 DEK）缓存到内存，再用 `node:crypto` AES-256-GCM 实现同步 `keystoreEncrypt/keystoreDecrypt`（随机 IV + auth tag，输出 Buffer 格式自定如 `v1|iv|tag|ct`）；
   - 方案 B：新增同步原生桥（JNI/native addon 或 `@capawesome` 同步通道不可用时）直接同步调 Keystore；
   - 未就绪前保持 `keystoreEncrypt/keystoreDecrypt` 未注入（生产下上游自动 session-only 降级，不崩溃），就绪后 `configureHost({ keystoreEncrypt, keystoreDecrypt, keystoreBackend: 'android_keystore' })`；绝不在生产启用 `allowInsecureSafeStorageFallback`。
5. **平台能力映射（P0 实测可用）**：
   - `notify(payload)` → 走 `generation_done` 通知渠道（或复用插件通知能力；注意 PoC 的 `sendDoneNotification` 是固定文案，正式版需扩展标题/正文参数）；点击/关闭通过 `dispatchNotificationEvent(payload.id, 'click' | 'close')` 回灌。
   - `openExternal(url)` → `Intent.ACTION_VIEW`（PoC 插件未暴露，需在 P1/P2 壳补一个 `openUrl` 方法；`shell.showItemInFolder` 上游未用）。
   - `pickFiles/pickDirectory/saveFile` → SAF `ACTION_OPEN_DOCUMENT`/`ACTION_OPEN_DOCUMENT_TREE`/`ACTION_CREATE_DOCUMENT`；P0 只有 64KB 文本读写 `pickTextFile/exportTextFile`，正式版需扩展为「选择后复制到宿主暂存目录并返回真实路径」「保存返回目标 token，宿主写完再复制到 SAF URI」（设计 §3 表）。在此之前无 host 时上游得到 `{canceled:true}`（UI 按取消处理，不崩溃）。
   - `requestSingleInstanceLock` 恒 true（单 Activity 单 Node 进程）；返回键/退出保护用 `app.quit()` 的 `before-quit`/窗口 `close` 守卫流程（上游 `window-controller` 已对接 `window:resolve-close`）。
6. **不进入宿主的部分**：不调用 `startUpdateRuntime`/`registerMCPHandlers`（设计 §3 建议关闭 MCP）；`electron-updater` 不打包；`preload.ts` 不打包（WebView 用 `bridge-shim.js`）；`windows-safe-file-system` 的 win32 helper 不打包。`Object.keys(electron)` 的符号列表会随 `dist/index.mjs` 具名导出变化（当前 24+ 符号），worker stub 使用它，无需手工维护列表。
7. **打包形态**：推荐 `esbuild alias → dist/index.mjs`（主宿主 bundle 为 ESM）+ `node_modules/electron` 转发/拷贝 shim 作为兜底（防 `createRequire`/external）。`dist/` 仅约 151 KB（两个 bundle）+ 31 KB d.ts，不带 `test/`、`artifacts/`、`node_modules/@types`。若主 bundle 是 CJS，可同时 alias 到 `dist/index.cjs`（runtime 共享，不分裂状态）。
8. **Node 24.5 真机/模拟器复测清单（必做，本次未连设备）**：
   - 在 MEmu Android 9 与 arm64 Android 14/15 各跑一遍：把 `host/electron-shim`（`dist/` + `test/01`–`08` 中不依赖上游路径的用例 + `support/`）与 `artifacts/smoke` 推入宿主运行；或直接在 APK 的 Node 入口执行 `configureHost` + 冒烟路由。
   - 重点核对 Node 24.5：`globalThis[Symbol.for]` 共享、`EventEmitter` 行为、`globalThis.fetch`、`fs.mkdirSync(recursive)`、`node:url pathToFileURL`、`module.registerHooks`（`worker-electron-stub`，Node 22.15+ 引入，24.5 应有但未实测）、`node --test`（若在设备跑测试）、`process.platform === 'android'` 下 `main.ts`/`stage-notification-controller` 分支行为（win32/darwin 分支不进入）。
   - 真机集成后首测顺序：`configureHost` → 创建窗口/`loadURL`/`setSender` → 上游 `registerIPCHandlers()`（验证 `guardIpcRegistration` + 全部 controller 注册无重复/缺失）→ `startup:get-state`（信任校验）→ 一个 `dialog:*` 通道（SAF）→ `window:notify-stage`（通知）→ `cloud-backup` 凭据读写（Keystore 同步钩子）。

---

## 9. 复现步骤

```powershell
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\electron-shim'
& "C:\Program Files\nodejs\npm.cmd" install --no-audit --no-fund   # 仅 @types/node（devDependency）
& "C:\Program Files\nodejs\npm.cmd" test                          # 构建 + 冒烟包 + tsc + node --test → 91 pass / 0 fail
node scripts/scan-upstream.mjs                                    # 刷新 artifacts/upstream-scan.{json,md}
node scripts/make-node-modules-shim.mjs <targetNodeModulesElectron> [--copy | --forward <relToDist>]
```

关键证据文件：`artifacts/build-log.txt`、`artifacts/smoke-build.txt`、`artifacts/test-run.txt`、`artifacts/upstream-scan.md`、`artifacts/smoke/upstream-smoke-alias.mjs`、`artifacts/smoke/node_modules-mode/`、`artifacts/node_modules-shim-example/`。
