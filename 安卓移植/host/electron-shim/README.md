# @pagekin/electron-shim（P2-1 Electron API 垫片）

把上游 Pagekin `electron/` 主进程代码原样跑在 Android Node 宿主（Node 24.5）里所需的最小 `electron` 模块兼容层。
零运行时依赖（仅 `node:events` / `node:fs` / `node:os` / `node:path` / `node:url`），独立 TS/ESM/CJS 包，供 P2-2 宿主入口通过 **esbuild alias** 或 **`node_modules/electron` shim** 接入。

- 入口：`dist/index.mjs`（ESM）、`dist/index.cjs`（CJS）、`dist/index.d.ts`（类型）
- 构建：`node scripts/build.mjs`（复用 Pagekin 根目录 `esbuild@0.28.2` 与 `typescript@6.0.2`；可用 `ESBUILD_PATH` / `TSC_PATH` 覆盖）
- 测试：`node scripts/run-tests.mjs`（= 构建 → 构建真实上游模块冒烟包 → `tsc --noEmit` → `node --test`，`NODE_ENV=test`，输出落盘 `artifacts/test-run.txt`）
- 上游扫描：`node scripts/scan-upstream.mjs` → `artifacts/upstream-scan.{json,md}`

## 目录

```text
src/
  types.ts   公共类型（HostEnvironment / IpcMain* / WebContents / Dialog* / Notification* …）
  core.ts    全部实现（共享 runtime + App/IpcMain/BrowserWindow/dialog/shell/Notification/safeStorage/Menu/nativeImage/session/net/占位）
  index.ts   具名导出 + 默认导出对象 + 宿主辅助函数
scripts/
  build.mjs / typecheck.mjs / run-tests.mjs / scan-upstream.mjs / build-smoke.mjs / make-node-modules-shim.mjs / shared.mjs
test/        node --test 测试（9 个文件，91 用例）
support/     测试辅助（临时目录、PNG/JPEG 头、环境变量/console 捕获）
dist/        构建产物（已生成）
artifacts/   构建/测试日志、上游扫描、真实上游模块冒烟 bundle、node_modules shim 示例
```

## 快速接入

### 1) 宿主初始化（必须在 import 上游 `main.ts` 之前）

```js
import { configureHost, app, BrowserWindow, setSender, invokeFromRenderer, emitFromRenderer, dispatchNotificationEvent } from '@pagekin/electron-shim'

configureHost({
  dataDir: '/data/user/0/com.pagekin.shutong/files', // 必须已存在或由宿主创建
  platform: 'android',
  version: '1.5.6',
  locale: 'zh-CN',
  isPackaged: true,
  sendToRenderer: (channel, ...args) => postEvent(channel, args.length <= 1 ? args[0] : args), // 桥接 ipc:event
  openExternal: async (url) => openUrlViaAndroid(url),
  pickFiles: (options) => pickViaAndroid(options),      // -> string[] | { canceled, filePaths } | Promise<…>
  pickDirectory: (options) => pickDirViaAndroid(options),
  saveFile: (options) => saveViaAndroid(options),
  notify: (payload) => showAndroidNotification(payload), // payload.id / title / body / silent；点击时调 dispatchNotificationEvent(payload.id, 'click')
  keystoreEncrypt: (plain) => encryptSync(plain),       // 同步，返回 Buffer | Uint8Array | base64 字符串
  keystoreDecrypt: (buf) => decryptSync(buf),           // 同步，入参 Buffer，返回 string
  quit: (code) => hostQuit(code),
  exit: (code) => hostExit(code),
})

// 虚拟窗口：loadURL 更新 webContents.mainFrame.url（startup-controller 信任校验会比对它）
const win = new BrowserWindow({ width: 1440, height: 900, title: '书童' })
await win.loadURL('https://localhost/')
setSender(win.webContents) // 之后 invokeFromRenderer/emitFromRenderer 的 event.sender 即该 webContents

// 宿主 router：
//   ipc:invoke(id, channel, args) → value = await invokeFromRenderer(channel, ...args) → ipc:result {id, value} / {id, error:{message}}
//   ipc:send(channel, args)       → emitFromRenderer(channel, ...args)
//   Android 通知点击/关闭          → dispatchNotificationEvent(id, 'click' | 'close')
```

### 2) 方式 A：esbuild alias（推荐给打包构建）

```js
import esbuild from 'esbuild'
await esbuild.build({
  entryPoints: ['android-host-entry.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'nodejs-project/host.mjs',
  external: ['node:*'],
  alias: { electron: '<绝对路径>/安卓移植/host/electron-shim/dist/index.mjs' },
})
```

CLI：

```powershell
npx esbuild android-host-entry.ts --bundle --platform=node --format=esm --target=node22 `
  --external:node:* --alias:electron=D:/工程/AI产物/娱乐/01_项目/Pagekin/安卓移植/host/electron-shim/dist/index.mjs `
  --outfile=nodejs-project/host.mjs
```

注意（与 P2-3 §6 的发现一致）：
- alias 必须指向 **`dist/index.mjs` 文件**，不要指向包目录（esbuild 会解析 `main → dist/index.cjs`，ESM bundle 内 CJS 入口会产生 `__require` 互操作问题）；若入口是 CJS，可改为指向 `dist/index.cjs`。
- esbuild 的 `--alias` **不会重写** `const require = createRequire(import.meta.url); require('electron')` 这种局部 `require` 调用。上游主进程没有这种写法（只 `import ... from 'electron'`），但若后续出现或为了保险，同时提供方式 B。

### 3) 方式 B：`node_modules/electron` shim（external / createRequire 通用）

```powershell
# 自包含拷贝（把 dist 拷进目标 node_modules/electron）
node scripts/make-node-modules-shim.mjs <nodejs-project>/node_modules/electron

# 或转发式（index.cjs/index.mjs 转发回 dist/，适合开发期）
node scripts/make-node-modules-shim.mjs <nodejs-project>/node_modules/electron --forward ../../host/electron-shim/dist
```

生成的包：`package.json`（`name: "electron"`, `main: ./index.cjs`, `exports: { ".": { import: ./index.mjs, require: ./index.cjs, types: ./index.d.ts } }`）+ `index.mjs` / `index.cjs` / `*.d.ts`。
打包时保持 `--external:electron`，运行时 Node 从 bundle 所在目录向上解析到 `nodejs-project/node_modules/electron`。示例产物见 `artifacts/node_modules-shim-example/node_modules/electron/`。

**多实例共享**：ESM `dist/index.mjs`、CJS `dist/index.cjs`、alias 内联副本、`node_modules/electron` 拷贝包都通过 `globalThis[Symbol.for('pagekin.electron-shim.runtime.v1')]` 共享同一个 runtime（host 配置、`ipcMain` 路由、窗口表、通知表、quit 记录）。因此 CJS/ESM 混用不会状态分裂；`resetHostForTests()` 从任意副本调用都清同一份状态。

## HostEnvironment（`configureHost(patch)`，字段均可选除 `dataDir`）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | `<os.tmpdir()>/pagekin-electron-shim` | 应用私有数据根；`appData`/`userData` 默认指向它（`getPath` 时自动 `mkdir -p` appData/userData/logs/temp） |
| `paths` | `{}` | 按名字覆盖 `app.getPath`（`app.setPath` 优先级更高） |
| `version` / `locale` / `isPackaged` / `appName` | `'1.5.6'` / `'zh-CN'` / `true` / `'ai-novel-writer'` | `app.getVersion/getLocale/isPackaged/getName` |
| `platform` | `process.platform` | 逻辑平台（`setHostPlatform('android')`），不修改 `process.platform`；影响 safeStorage 默认 backend 名 |
| `sendToRenderer(channel, ...args)` | 无（仅记 `sentMessages`） | `webContents.send` 转发目标 |
| `openExternal(url, options)` | 无 → resolve `true` | `shell.openExternal`；返回 `false` / reject 会原样传给调用方 |
| `pickFiles(options)` / `pickDirectory(options)` | 无 → `{canceled:true, filePaths:[]}` + 警告 | `showOpenDialog`（`properties` 含 `openDirectory` 时走 `pickDirectory`） |
| `saveFile(options)` | 无 → `{canceled:true, filePath:''}` + 警告 | `showSaveDialog` |
| `showMessageBox(options)` | 无 → `{response: cancelId ?? defaultId ?? 0, checkboxChecked}` + 警告 | `dialog.showMessageBox`（上游 `project:import-legacy-copy` 确认框；默认返回取消） |
| `pickFilesSync` / `pickDirectorySync` / `saveFileSync` / `showMessageBoxSync` | 无 | 同步对话框优先使用；也可以 `queueSyncDialogResult('open'\|'save'\|'messageBox', value)` 预置 FIFO 队列 |
| `notify(payload)` | 无 → 记录 + 警告 | `payload = { id, title, body, silent, icon, options, notification }`；实例或 `id` 可用于 `dispatchNotificationEvent` |
| `notificationSupported` | `true` | `Notification.isSupported()` |
| `keystoreEncrypt(plain)` / `keystoreDecrypt(buffer)` | 无 | **同步** Keystore 钩子；两者都存在且 `keystoreAvailable !== false` 时 `isEncryptionAvailable() === true`，`encryptString` 返回 `Buffer`（接受 host 返回 `Buffer/Uint8Array/base64 字符串`） |
| `keystoreAvailable` / `keystoreBackend` | 自动 / `android_keystore` | 可用性开关 / `getSelectedStorageBackend()` 返回值 |
| `allowInsecureSafeStorageFallback` | `NODE_ENV === 'test'` | 仅开发回退：密文带 `shim-insecure-v1:` 前缀（base64，**未加密**）；为 false 且无 host keystore 时 `isEncryptionAvailable() === false`、`encryptString` 抛明确错误 |
| `requestSingleInstanceLock(data)` | 返回 `true` | `app.requestSingleInstanceLock` |
| `quit(code)` / `exit(code)` | 记录到 `getQuitCalls()` | `app.quit()` 走完 before-quit/window close/will-quit/quit 后调 `quit(0)`；`app.exit(code)` 立即销毁窗口后调 `exit(code)` |
| `consoleWarnings` / `onWarning(w)` | `NODE_ENV !== 'test'` / 无 | 警告同时写入 `getShimWarnings()`（`{code, message, at}`），可选镜像到 `console.warn` / 回调 |

`configureHost` 是**合并**语义（只覆盖传入的键；可选回调传 `undefined` 可清除）。`resetHostForTests()` 重置 host、路径、开关、`ipcMain` 方法（恢复被上游包装的 `handle/handleOnce`）、路由、窗口、通知、safeStorage 警告、菜单、session 等全部状态。

对话框 host 返回值归一化：

- `pickFiles` / `pickDirectory`：`string` → `{canceled:false, filePaths:[s]}`；`string[]`（过滤空串）；`{canceled?, filePaths?, filePath?}`；`null/undefined/false/[]/''/{canceled:true}` → `{canceled:true, filePaths:[]}`。
- `saveFile`：`string` → `{canceled:false, filePath}`；`{filePath}` / `{filePaths:[...]}` / `{canceled}`；取消 → `{canceled:true, filePath:''}`。
- 同步版 `showOpenDialogSync` 返回 `string[] | undefined`，`showSaveDialogSync` 返回 `string | undefined`（取消 = `undefined`，Electron 语义）。

## 导出清单

Electron API：`app`、`commandLine`（同 `app.commandLine`）、`BrowserWindow`、`Notification`、`Menu`、`NativeImage`、`ipcMain`、`dialog`、`shell`、`safeStorage`、`nativeImage`、`session`、`net`、`webFrame`、`ipcRenderer`、`contextBridge`；告警占位 Proxy：`autoUpdater`、`clipboard`、`globalShortcut`、`powerSaveBlocker`、`Tray`、`screen`、`crashReporter`、`desktopCapturer`。
默认导出：上述 Electron API 组成的对象（`import electron from 'electron'` 可用）。

宿主辅助：`configureHost`、`getHostEnvironment`、`setHostPlatform`、`getHostPlatform`、`resetHostForTests`、`getShimWarnings`、`clearShimWarnings`、`getSentNotifications`、`getQuitCalls`、`invokeFromRenderer`、`emitFromRenderer`、`setSender`、`getSender`、`registerIpcHandlersFrom`、`createVirtualSender`、`queueSyncDialogResult`、`clearSyncDialogQueue`、`dispatchNotificationEvent`、`getExposedInMainWorld`、`normalizeOpenDialogResult` / `normalizeSaveDialogResult` / `normalizeMessageBoxResult`、`__dropRuntimeForTests`。

## 已实现 / 占位 / 未实现

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| `app` 路径/版本/locale/命令表/单例锁/事件/quit/exit | ✅ 已实现 | `quit()` 完整虚拟流程：`before-quit`（可取消）→ 关闭窗口（`close` 可 `preventDefault`）→ `window-all-closed`（重入 `app.quit()` 折叠）→ `will-quit`（可取消/延后）→ `quit` → `host.quit(0)` |
| `ipcMain` handle/handleOnce/on/once/off/removeHandler/removeAllListeners + 路由辅助 | ✅ 已实现 | 重复 `handle` 抛 Electron 语义错误；支持上游运行时改写 `ipcMain.handle/handleOnce` |
| `BrowserWindow` / `VirtualWebContents` | ✅ 虚拟实现 | 不创建真实窗口；`send → host.sendToRenderer`；`loadURL/loadFile` 记录并更新 `mainFrame.url`；`setWindowOpenHandler` 存档 + 非 Electron 辅助 `requestWindowOpen()`；`simulateNavigation()` / `simulateCrash()` 触发 `will-navigate`/`did-navigate`/`render-process-gone` |
| `dialog` 异步 open/save/messageBox + 同步版 | ✅ 已实现 | 同步版走 `*Sync` 回调 / 预置队列 / 非 thenable 返回；遇到异步 host 回调无法等待时返回取消并记录警告 |
| `shell.openExternal` / `showItemInFolder` | ✅ 已实现 | `openPath` / `trashItem` 占位（警告 + no-op/错误串） |
| `Notification` | ✅ 已实现 | `show/click/close`、`isSupported`、`handleActivation`（点击同时触发 activation 回调）；无真实系统通知 |
| `safeStorage` | ✅ 已实现 | host 同步 Keystore 优先；无 host 时 `NODE_ENV=test`/显式开关下用带标记的不安全 base64 回退，否则 `isEncryptionAvailable()=false` 且 `encryptString` 抛明确错误 |
| `Menu` / `nativeImage` | ✅ 占位实现 | `Menu` 记录模板/应用菜单；`nativeImage` 解析 PNG/JPEG/GIF/WebP 文件头尺寸，无图像编码器（`toPNG/toJPEG/toBitmap` 返回空 Buffer → 上游头像压缩保留原图；记录一次警告） |
| `session` | 🟡 占位 | `defaultSession`/`fromPartition`/`fromPath`；`setProxy` 仅记录配置并警告（安卓不做系统代理）；`clearCache` 等 resolve；权限/证书回调仅记录 |
| `net` | 🟡 部分实现 | `net.fetch` 委托 Node 全局 `fetch`；`isOnline()=true`；`request`/`resolveHost` 明确抛错 + 警告 |
| `webFrame` / `ipcRenderer` / `contextBridge`（preload 面） | 🟡 占位 | Node 宿主不跑 preload；`webFrame` 仅内存缩放状态；`ipcRenderer.invoke` reject；`contextBridge` 记录 API（Android 由 `app/www/bridge-shim.js` 提供 `window.aiNovelAPI`） |
| `autoUpdater`/`clipboard`/`globalShortcut`/`powerSaveBlocker`/`Tray`/`screen`/`crashReporter`/`desktopCapturer` | 🟡 告警 Proxy | 上游非测试代码 0 引用；任何属性访问/调用记录 `placeholder.*` 警告且不生效（不会静默吞掉） |
| `electron-updater` | ❌ 不在垫片范围 | 上游经 `createRequire` 加载；P2-2 按设计卸载更新运行时 |
| 真实窗口、真实系统通知、图像编解码、系统代理、证书钩子 | ❌ 未实现 | 见上 |

## 测试与冒烟

`node scripts/run-tests.mjs` → 91 用例全过（9 个文件）。`test/09-import-upstream-smoke.test.mjs` 导入 `scripts/build-smoke.mjs` 生成的真实上游模块 bundle：

- esbuild alias 形态：`artifacts/smoke/upstream-smoke-alias.mjs`（`electron → dist/index.mjs`，无残留 electron specifier）
- `node_modules/electron` 形态：`artifacts/smoke/node_modules-mode/{app-bundle.mjs,app-bundle.cjs}`（`electron` external，解析到本地 shim 包）

冒烟覆盖上游真实模块：`electron/ipc/handle.ts`、`utils/remembered-dialog.ts`、`services/import-source-identity-secret.ts`、`controllers/startup-controller.ts`、`controllers/window-controller.ts`、`application-menu.ts`、`services/avatar-image.ts`、`services/official-homepage-navigation.ts`、`services/single-instance-runtime.ts`（连带 `app-data-locator`/`config-utils`/`unsaved-edits-store`/`session-end-hold` 等 14 个上游模块）。

## 已知限制（摘要）

- 对话框同步版无法等待异步 host（Android SAF 是异步的 → 上游只调用异步版；同步版留给测试/预设队列）。
- `safeStorage` 钩子是同步的：Android Keystore 的 Capacitor 调用是异步的，P2-2 需在启动阶段先异步取/建主密钥并缓存，再用 `node:crypto`（或同步原生桥）实现同步 `keystoreEncrypt/keystoreDecrypt`。
- `webContents.send` 在销毁后丢弃并记警告（Electron 抛 `Object has been destroyed`）；`invokeFromRenderer` 直接 reject 处理器原始错误（不做 Electron 的 `Error invoking remote method 'x': ...` 二次包装）。
- 子进程/窗口坐标/真实导航/缩放/通知权限均不在垫片内（由 Android 壳或 WebView 桥负责）。
- 本机验证 Node v26.13.0；目标 Node 24.5 真机/模拟器复测清单见验收记录。
