# 书童 Pagekin · P1-10 上游真实 React 渲染层装进 `app\www` 端到端记录（P2-2c）

> **结论：跑通。** 上游 `src/` 的 Vite 真实构建产物（`dist/`，index `index-BR9NgcwP.js` / CSS `index-PyCvW9xs.css` / 193 个 assets）已部署进 `app\www` 并装进 debug APK；MEmu（`-s 127.0.0.1:21503`，Android 9 / x86_64 / WebView Chrome 104 / 480×830）上**真实 React 应用**（非设计原型，`window.PK` 不存在）以移动壳启动：`.stage-shell[data-mobile="true"]`、底部导航「书房/运行/设置」、PK Mobile WOFF2 子集字体生效，`window.aiNovelAPI` 7 方法齐全、真实 Node 宿主 **294 通道 = 273 上游 + 21 host**，启动/运行 **0 JS 异常 / 0 console.error**。
>
> 设备端新增 `upstream-e2e.js` **12/12 PASS**：冷启动 → 设置 9 个子页全走查（含外观深浅色切换）→ 书房空态 → **真实新建作品对话框**（`dialog:select-folder` → `project:create` → `project:open`）→ 设定 / 架构四节页签 / 蓝图新建并保存第 1 章 / 正文第 1 章 → 作品资料抽屉 + 回收站 → 运行侧页 → **force-stop 重启持久化**（书架仍有作品、重新打开后蓝图 1/100 章仍在）。回归：本地 `node --test` **61/61**、`--smoke` **ok=true / 62 checks**；设备 5 套旧 e2e 全部通过：`host-e2e` **16/16**、`project-e2e` **16/16**、`generation-e2e` **11/11**、`kb-e2e` **10/10**、`platform-prod-e2e` **11/11**。
>
> 热修 4 类：① 宿主注册上游 `chapter-lifecycle / finalization / user-survey / usage-stats(降级)` 控制器（通道 275→294），修掉进入正文/打开项目时的未捕获异常 `chapter:list-incomplete-deletions` 及 `chapter:trash-list` / `chapter:replacement-impacts` / `usage-stats:read` 告警；② `bridge-shim.js` 安全区补注 `--safe-top/right/bottom/left`（上游 `mobile.css` 消费的变量名）；③ 部署层 WebView 104 兼容垫片（`color-mix()` 书封兜底色、`:has()` 顶栏去重观察器、迷你封面裁剪、窗口 `__pkBack` 返回键分层）；④ 5 套旧 e2e 去掉原型 DOM 依赖改为上游页面断言（详见 §8）。
>
> 仍留缺口（不阻塞本次目标，详见 §9）：`cloud-backup:*`（项目备份页出现 1 条 `[app-errors] 未标记的失败：未知通道: cloud-backup:view` 告警，页面照常显示「尚未配置 WebDAV」）、`update:*`（关于页仍写「仅 Windows/macOS 可用」，Android 更新走 P1-7 `window.pkUpdate`）、`character-avatar:*`、`fs:grant-* / dialog:select-export-directory`（SAF/导出）、`dialog:select-novel-files`（导入拆书）、`project:archive-*`、`mcp:*`；全量 TTF 未部署（`/fonts/*.ttf` 404，回退系统字体，移动层用 PK Mobile WOFF2）。
>
> - 记录：`安卓移植\验收\P1-10_上游React装进app端到端_记录.md`（2026-12-18）
> - 未改动上游 `src/`、`electron/`（只读 + 构建到其 `dist/`/`dist-electron/`）；未动 `poc\`、`android-app\`、`设计原型\`
> - APK：`安卓移植\app\build-output\pagekin-dev-shell-debug.apk` **388,634,582 B**，SHA-256 `527AF9462F9764820FA0F5F555C2BEF91A6B64F67292F3B1340EB6AD39A097BD`（已安装到 MEmu）
> - Host bundle：**3,339,306 B**，SHA-256 `3b4e673754b7f9373be144f20142496f5ac116385350526f101f6b692ad3c9a1`（inputs 321 / upstream electron 186 / upstream src 115 / host entry 13；DLL 0 static electron / 0 static better-sqlite3 / `createRequire("better-sqlite3")` 8）

---

## 1. 交付物清单

| 路径（相对 `安卓移植\` 或注明） | 说明 |
| --- | --- |
| `Pagekin\dist\`（上游构建产物，109,341,351 B / 226 files） | `node node_modules/vite/bin/vite.js build` 产出：`index.html`、`assets\`（193 文件 4,837,248 B）、`fonts\`（14 文件 95,630,570 B，**未部署**）、`fonts-mobile\`（14 文件 8,853,208 B） |
| `app\tools\deploy-upstream-www.mjs`（新增） | 部署脚本：清旧上游 web 产物（保留 `nodejs/`、`bridge-shim.js`、`update-shim.js`）→ 复制 `dist/{assets,fonts-mobile,小文件}`（跳过 `dist\fonts`）→ 复制 `tools\compat\*` → 改写 `index.html` 在 module 入口前注入 classic 脚本；写 `app\build-output\upstream-www-deploy.json` |
| `app\tools\compat\webview104.css`、`webview104.js`、`upstream-back.js`（新增，部署到 `app\www\compat\`） | 部署层 WebView 104 兼容垫片（不改上游 src）：`color-mix()` 书封色兜底、`:has()` 书房顶栏去重、迷你封面裁剪、`window.__pkBack` 上游 DOM 返回键分层 |
| `app\www\`（部署结果：224 文件 17,186,230 B） | `index.html`（注入后 SHA-256 `fed1981711e16a5a8cf0aa3e45ad4371a5acd7514e2c3df63cd1b25f16441ee9`）、`assets/`(193)、`fonts-mobile/`(14)、`compat/`(3)、`bridge-shim.js`(43,038 B)、`update-shim.js`、`nodejs/`(7 文件，含 `pagekin-host.mjs` 3,339,306 B) |
| `app\build-output\legacy-prototype-www\` | 旧原型 UI 文件移出 `www\`（`app.js/core.js/data.js/icons.js/screens.js/styles.css/index.html/`、旧 `fonts/`），未删除、不再被加载 |
| `app\www\bridge-shim.js`（热修） | `applySafeAreaInsets` 除 `--pk-inset-top/bottom` 外同步写入 `--safe-top/right/bottom/left`（上游 `mobile.css` 的 `--inset-*` 消费） |
| `安卓移植\host\entry\src\host-runtime.ts`（热修） | 注册 `registerChapterLifecycleController()`、`registerFinalizationController()`、`registerUserSurveyController()`；注册 3 条降级的 `usage-stats:*` 处理器（与上游 `usage-stats-controller` 的 `!setup` 分支返回一致） |
| `安卓移植\host\entry\scripts\build.mjs`（热修） | esbuild 增加 `define: { __BUILD_DATE__, __APP_VERSION__ }`（与上游 vite define 一致，供上游模块引用） |
| `安卓移植\host\entry\test\{01,03,04,06,07,08}-*.test.mjs` | 通道数断言 275/254 → **294/273**、bundle 元数据 310/177 → **321/186**；test 06 增补 P1-10 新通道分组断言、test 04 增补新上游模块 mustHave |
| `安卓移植\host\entry\artifacts\{build-meta.json,test-run-p1-10.txt,smoke-report-p1-10.json,smoke-stderr-p1-10.txt,deploy-app.json}` | 构建/测试/smoke/部署产物 |
| `app\www\nodejs\pagekin-host.mjs` | 经 `deploy-app.mjs --no-build` 重新部署 3,339,306 B（其余 6 个文件未变） |
| `app\tools\upstream-probe.js`、`cdp-attach.js`（新增，诊断工具） | 冷启动探针 / 附着 CDP 求值 + 截图；`upstream-probe.js` 产出 `upstream-probe.json` |
| `app\tools\upstream-e2e.js`（新增） | **P1-10 设备端验收脚本**（12 步），产出 `upstream-e2e-results.json` / `upstream-e2e.log` / `upstream-e2e-*.png` |
| `app\tools\{host,project,generation,kb,platform-prod}-e2e.js`（更新） | 去原型 DOM 依赖、改上游页面断言 + 通道数 294/273；`host-e2e` 增补关闭守卫/返回键适配断言；`platform-prod-e2e` 重写安全区/edge-to-edge/6 步返回键回归（详见 §8） |
| `app\build-output\upstream-e2e-*.png`（9 张）+ `upstream-*.png`（探针截图） | 设备真实界面截图（CDP `Page.captureScreenshot`，另有原生 `captureScreen` 产物 `upstream-e2e.png` 159,193 B） |
| `app\build-output\pagekin-dev-shell-debug.apk`、`gradle-build-p1-10.log`、`cap-sync-p1-10.log`、`upstream-vite-build.log`、`upstream-www-deploy.json` | APK 与构建/部署日志 |

---

## 2. 上游构建（`Pagekin\`）

- 现状检查：`node node_modules/typescript/bin/tsc --noEmit` 首次 23s 报 `src/components/stage/__tests__/mobile-tools.browser.tsx` 2 条 TS 错（并行 D3-4g 正在编辑该文件的瞬时状态）；约 2 分钟后复查 **exit 0（19.3s）**。构建前未改任何上游源码。
- 构建命令：`node node_modules/vite/bin/vite.js build`（未走 `pnpm`；vite 8.2.4 + rolldown；`vite-plugin-electron` 顺带产出 `dist-electron/` 23 文件 2,199,118 B，接受）。
- 耗时：**2.3 s**（exit 0）；日志 `app\build-output\upstream-vite-build.log`。
- `dist\` 构成（`LastWriteTime 2026-12-18 09:18:59`）：

| 部分 | 文件数 | 字节 |
| --- | ---: | ---: |
| `dist\assets\` | 193 | 4,837,248 |
| `dist\fonts\`（全量 TTF+2 WOFF2+licenses） | 14 | 95,630,570（**跳过不部署**） |
| `dist\fonts-mobile\`（WOFF2 子集+licenses） | 14 | 8,853,208 |
| 顶层（index.html/svg/smoke html） | 5 | — |
| **合计** | **226** | **109,341,351** |

- `dist\index.html` 使用 `base: './'`：入口 `./assets/index-BR9NgcwP.js` + modulepreload + `./assets/index-PyCvW9xs.css`；CSS 内字体路径是绝对 `/fonts/*.ttf`（未部署）与 `/fonts-mobile/*.woff2`（已部署），在 Capacitor `https://localhost/` 根下解析。
- 未改上游 `src/`；`public/` 未改。构建产物中不含 `验收截图`/docs。上游 `src` 在本次任务期间仍被并行 D3 子任务修改（例如 `data-library-home` 顶栏去重是本次 dist 构建后才进 src 的），本记录固定以 09:18 构建的 dist 为准，未纳入后续上游改动。

---

## 3. `app\www` 部署与桥接保留

`node tools\deploy-upstream-www.mjs`（`app\tools\deploy-upstream-www.mjs`）：

1. 清理 `www\` 下除 `nodejs/`、`bridge-shim.js`、`update-shim.js` 外的旧文件；旧原型 UI 已先行移到 `app\build-output\legacy-prototype-www\`。
2. 复制 `dist\assets`（193）、`dist\fonts-mobile`（14）、`dist` 顶层小文件；**不复制 `dist\fonts`（95.6 MB）**。
3. 复制 `tools\compat\*` → `www\compat\`（`upstream-back.js` 4,111 B、`webview104.css` 3,118 B、`webview104.js` 1,687 B）。
4. 注入 `www\index.html`（在 `<script type="module">` 入口之前，顺序固定）：

```html
<script src="./compat/upstream-back.js"></script>
<script src="./bridge-shim.js"></script>
<script src="./update-shim.js"></script>
<link rel="stylesheet" href="./compat/webview104.css">
<script src="./compat/webview104.js"></script>
<script type="module" crossorigin src="./assets/index-BR9NgcwP.js"></script>
```

5. 部署结果：`upstream-www-deploy.json`：`copiedFiles=215, copiedBytes=13,720,074, skippedFontsBytes=95,630,570, wwwTotal=17,186,230 B / 224 files, assets=193, fontsMobile=8,853,208 B/14 files`。

`npx cap sync android`（exit 0，`cap-sync-p1-10.log`）→ `android\app\src\main\assets\public\` 含：`index.html`、`assets\`(193)、`fonts-mobile\`(14)、`compat\`(3)、`bridge-shim.js`、`update-shim.js`、`nodejs\`（`pagekin-host.mjs` 3,339,306 B、`index.js`、`package.json`、`node_modules\better-sqlite3\{package.json,index.cjs,core.cjs,index.mjs}`）、Capacitor 生成的 `cordova.js`/`cordova_plugins.js`。逐文件 SHA-256 对比 `www` 与 `assets\public` 的关键 7 文件全部一致；APK 内 `assets/public/` 226 文件，zip 检查 `index.html`/`compat/upstream-back.js`/`nodejs/pagekin-host.mjs`/`fonts-mobile/NotoSerifSC-*.woff2` 存在、`fonts/*.ttf` 不存在。

**APK**：`gradlew.bat assembleDebug --console=plain`（8s，exit 0）→ 复制到 `app\build-output\pagekin-dev-shell-debug.apk`：**388,634,582 B**，SHA-256 `527AF9462F9764820FA0F5F555C2BEF91A6B64F67292F3B1340EB6AD39A097BD`（较 P2-7b 385,908,974 B +2,725,608 B：+13.7 MB 上游 dist 部署 −9.2 MB 旧原型资源 + ~2.5 MB 宿主 bundle 增长 + compat；因 `fonts\` 未部署省下 95.6 MB）。安装方式同前：`adb push` 到 `/data/local/tmp/pagekin-debug-p1-10.apk` + `pm install -r`。

---

## 4. 启动与冷启动时间（MEmu 127.0.0.1:21503）

`upstream-e2e.js` 每轮先 `pm clear com.pagekin.shutong` → `run-as mkdir -p files/projects` → 冷启动：

| 指标 | 实测 |
| --- | --- |
| `am start -W` ThisTime / TotalTime | 450 ms / 450 ms（多轮 450–1016 ms 波动） |
| 进程启动 → `bridge:ready` + 上游移动书房首次可交互（`document.body.innerText` 非空且 `.stage-shell[data-mobile=true]`） | **1,150 ms**（多轮 0.9–1.6 s；P1-2 原型壳基线 431 ms / bridge ready 947 ms） |
| force-stop 后冷重启 → 书架持久化作品可交互 | 867 ms（ThisTime 441 ms） |
| 宿主启动日志 | `host runtime 启动完成`：`node v24.5.0` / `sqliteVersion 3.50.3` / `schemaVersion 13` / `channels 294(273+21)` / `keystore android_keystore_cached_aes256gcm` / `httpProxyCompat polyfilled` / `blockedCode null` |
| 页面异常/错误 | `exceptions 0 / consoleErrors 0 / warnings 0（启动）/ netFailures 0`；404 仅未部署的 `/fonts/*.ttf`、`/fonts/InstrumentSerif-Latin-Italic.woff2` 与 `favicon.ico` |

启动调用序列（logcat `[host] invoke`）：`startup:get-state` → `startup:appearance-ack` → `usage-stats:read` → `update:get-state` → `config:get` ×2 → `llm:list-models` / `get-default-model` / `get-default-embedding-model` / `get-default-rerank-model` / `get-stage-models` → `project:recent-list` → `project:smoke-open-request` → `writing-stats:read` → `update:get-state`。其中 `update:get-state` 仍未注册（渲染层静默忽略）。

---

## 5. 设备端端到端验证（`app\tools\upstream-e2e.js`，12/12 PASS，41.5 s）

日志 `app\build-output\upstream-e2e.log`，结果 `upstream-e2e-results.json`，截图 `app\build-output\upstream-e2e-*.png`。

| # | 步骤 | 结果与关键证据 |
| --- | --- | --- |
| 1 | `boot.upstream_ui` | 标题「书童 Pagekin」/`lang=zh-CN`/视口 480×830 dpr2.25；`class=paper-ink stage-shell data-theme=light data-shell-presentation=stage data-library=true data-mobile=true data-pk-lib-home=true`；书房根页移动顶栏 `display:none`、页内品牌行「书童 Pagekin · 掌中书卷」；底部导航「书房 运行 设置」；正文「书架还是空的 / 新建作品 / 导入拆书 / 从备份恢复 / 打开作品 / 还没有配置 AI 模型」；`window.PK === undefined`；`window.aiNovelAPI` 7 方法齐全；桥接 ready，`__pkBridge.info().node.channels=294`、`host:runtime-info` = 273 上游 + 21 host（含 `chapter:trash-list`/`finalization:commit`/`usage-stats:read`/`user-survey:open`）；字体 `PK Mobile Serif/Sans=true`，`Noto Serif SC/Noto Sans SC=false`；0 异常；截图 `upstream-e2e-boot-library.png` |
| 2 | `nav.settings_sections` | 底栏「设置」→ 顶栏「设置 AI 模型」；`select.stage-set-pages` 9 项逐一切换：`appearance`（改动立即生效/主题）、`embedding`（检索模型/还没有配置检索模型）、`stage-models`（分工模型/还没有 AI 模型）、`proxy`（网络代理/启用代理）、`prompts`（提示词模板/创作资料角色提取）、`skills`（写作 Skills/导入写作 Skill）、`backup`（项目备份/把作品打包存到本机）、`about`（关于与更新/版本 1.5.6）、`llm`（AI 模型/添加模型）全部渲染且顶栏为「设置 …」；唯一告警 `[app-errors] 未标记的失败：未知通道: cloud-backup:view`（backup 页，容忍）；截图 `upstream-e2e-settings-appearance.png` |
| 3 | `settings.appearance_dark_light` | 外观页点「深色」→ `.paper-ink[data-theme=dark]`、localStorage `ai-novel-writer-appearance-v3` → `colorTheme:"dark", revision:2`；点「浅色」切回 light；截图 `upstream-e2e-appearance-dark.png`（深色界面正常渲染） |
| 4 | `library.empty_state` | 底栏「书房」→ 空书房全部 CTA/文案；顶栏去重属性保持 |
| 5 | `project.create_via_dialog` | 点「新建作品」→ Radix 对话框「新建作品/作品名/保存位置/选择/取消/创建作品」；`host:dialog-queue {kind:'pickDirectory', value:{canceled:false, filePaths:['/data/data/com.pagekin.shutong/files/projects']}}` → 点「选择」→ 路径栏显示 `projects` → 原生 setter 填作品名「端到端验收-xxxxx」→ 点「创建作品」→ 约 2.5 s 进入移动「设定」工作区：顶栏「端到端验收-xxxxx 设定」、阶段轨 4 步（设定 还差 3 项 / 架构 未开始 / 蓝图 未开始 / 正文 未开始）、正文含「先定下这本书的设定 / 类型 / 篇幅 / 目标读者 / 核心大纲 / 下一步：故事架构」；0 异常/0 未知通道；截图 `upstream-e2e-setup.png` |
| 6 | `workspace.architecture_tabs` | 阶段轨「架构」→ `.pk-ma-arch-tab` 4 个（故事前提/角色名单/世界观/情节大纲）逐个点击均渲染对应内容；顶栏「… 架构」；截图 `upstream-e2e-architecture.png` |
| 7 | `workspace.blueprint_chapter` | 阶段轨「蓝图」→ 空态「逐章规划/还没有章节蓝图」→ `button[aria-label="更多蓝图操作"]` → 菜单项「新建章节/保存全部(disabled)/重新加载蓝图/清空全部蓝图…」→ 点「新建章节」→ 第 1 章章节蓝图详情（「第 1 章 · 章节蓝图 / 章节定位 / 出场人物 / 主角小目标 / 冲突与转折 / 悬念钩子 / 前后衔接与视角 / 作者微操指导 / 章节要点 / 上一章 写第 1 章 下一章」）→ 点「保存此章」→ 显示「已保存」且阶段轨「蓝图 1/100 章」；截图 `upstream-e2e-blueprint-chapter.png` |
| 8 | `workspace.manuscript_chapter` | 阶段轨「正文」→ 顶栏「端到端验收-xxxxx 正文 · 第 1 章」，正文「尚无草稿 · 目标 3,000 字 / 写作 审稿 修稿 定稿 / 写作此章 / 本章蓝图 只读 / 这一章还是空白」；本步 **0 异常、0 未知通道告警**（此前 `chapter:list-incomplete-deletions` 未捕获异常与 `chapter:replacement-impacts` 告警已由热修消除）；截图 `upstream-e2e-manuscript.png` |
| 9 | `workspace.resource_sheet_trash` | 顶栏 `button[aria-label="作品资料"]` → 移动底部抽屉 `.pk-m-sheet`「作品资料 《…》· 角色、线索、知识与数据都在这里」8 项（角色名单/剧情与伏笔/知识库/版本历史/回收站/导出与备份/写作 Skills/写作统计）→ 点「回收站」打开回收站对话框（`chapter:trash-list` 已注册，无告警/异常）→ Escape/关闭恢复 |
| 10 | `nav.run_sheet` | 顶栏返回书房 → 底栏「运行」→ 运行侧页 `.pi-sheet`（页签「进行中/历史/诊断」+「没有进行中的运行」空态），历史/诊断可切；截图 `upstream-e2e-run-sheet.png` |
| 11 | `persistence.force_stop_relaunch` | force-stop → PID 变化（8212→8538）→ `am start -W` 441 ms → 867 ms 恢复书架：最近作品继续写作卡「端到端验收-xxxxx · 上次打开 · 今天」+「共 1 部作品」+ 书架封面色 `rgb(255,254,251)`（paper 色调兜底生效）、顶栏隐藏+品牌行；截图 `upstream-e2e-restart-library.png`；点「继续写作」重新 `project:open` → 工作区「设定」，阶段轨保留「蓝图 1/100 章」（已保存蓝图跨进程持久化）；截图 `upstream-e2e-restart-workspace.png` |
| 12 | `errors.summary` | 重开会话全程：exceptions 0 / consoleErrors 0 / netFailures 0 / 未知通道告警 0；http 404 仅 `/fonts/NotoSerifSC-VariableFont_wght.ttf`、`/fonts/InstrumentSerif-Latin-Italic.woff2`（允许的未部署字体）；logcat 无 `FATAL EXCEPTION`；宿主启动日志 294 通道 |

另外的探针实测（`upstream-probe.js` / `cdp-attach.js`，截图保留在 `build-output\upstream-*.png`）：
- 首次进入工作区时真实调用了 `project:create`(224ms)/`project:open`(21ms)/`db:project-core-get`/`db:blueprint-get-all`/`db:draft-list-all`/`prompt:load-global`/`fs:list-dir` 等（logcat 逐条可见）。
- 「写第 1 章」弹出 `MobileSheet`「写第 1 章 · 将按本章蓝图与上下文生成 · 本次模型 · 请选择 AI 模型 · 没有可用模型，请到「设置 → AI 模型」添加或设为默认。去设置 · 作者微操指导 · 更多 · 知识库检索关键词 · 取消 / 开始写第 1 章」——无模型时按设计提示去设置，不阻塞。
- 角色名单页（架构 → 角色名单 → 打开角色名单）：「角色名单 0 位角色 新建角色 / 粘贴 / 导入角色卡 / 还没有角色。新建一位，或导入角色卡。」正常。
- 资源页「作品资料 · 剧情与伏笔」正常（伏笔线索/剧情树/选择模型/生成剧情树空态）。
- 返回键分层探针：书房根页 keyevent 4 → 退出到 Launcher（`getBackStats` 持久化 `received 1 / exitRequested 1`）；工作区返回 → 回书房（`handledInApp+1, exit 0`，前台 MainActivity）；资料抽屉打开时返回 → 仅关抽屉（停留工作区，`handled+1, exit 0`）；设置页返回 → 回书房（`handled+1, exit 0`）。

---

## 6. 热修（桥接 / 宿主 / 部署层）

### 6.1 宿主缺口 → 注册上游真实控制器（通道 275 → 294）

首次跑上游 UI 捕获到的缺口（均在原 275 通道之外）：

| 阶段 | 现象（原文） | 根因 |
| --- | --- | --- |
| 启动 | `WARNING: [ignored] 使用统计状态读不出 Error: 未知通道: usage-stats:read`（`error.code=UNKNOWN_CHANNEL`） | `usage-stats-controller` 未注册 |
| 启动 | `update:get-state` 返回 `未知通道: update:get-state`（渲染层静默 catch） | `update-controller` 未注册（桌面更新器；Android 走原生 P1-7 更新） |
| 打开作品 | `WARNING: [ignored] chapter trash unavailable Error: 未知通道: chapter:trash-list` | `chapter-lifecycle-controller` 未注册 |
| 进入正文第 1 章 | 未捕获异常 `EXC: Error: 未知通道: chapter:list-incomplete-deletions` | 同上 |
| 工作区 | `WARNING: [ignored] chapter replacement impacts unavailable Error: 未知通道: chapter:replacement-impacts` | 同上 |
| 设置→项目备份 | `WARNING: [app-errors] 未标记的失败：未知通道: cloud-backup:view` | `cloud-backup-controller` 未注册（云端 WebDAV，留缺口） |

热修内容（`host\entry\src\host-runtime.ts`，与上游 `electron/ipc-handlers.ts` 同序）：

- `registerFinalizationController()` → `finalization:commit`、`finalization:retry`（2）
- `registerChapterLifecycleController()` → `chapter:delete-finalized`、`chapter:retry-deletion`、`chapter:confirm-legacy-knowledge-absent`、`chapter:reopen`、`db:blueprint-set-title`、`chapter:remove-replaced-knowledge`、`chapter:remove-replaced-manuscripts`、`chapter:replacement-impacts`、`chapter:replacement-impact-preview`、`chapter:list-incomplete-deletions`、`chapter:trash-list`、`chapter:trash-restore`、`chapter:trash-purge`（13，其中 `db:blueprint-set-title` 归 `db:` 组 102→103）
- `registerUserSurveyController()` → `user-survey:open`（1，`shell.openExternal` 在宿主 `openExternal` 钩子记录）
- `usage-stats:read/choose/mark-used`（3）：**不调用**上游 `registerUsageStatsController()`，而由宿主直接 `handle()` 注册与上游 `!setup` 分支完全一致的降级返回（`{state:'unavailable'}` / `{success:false,failure:{code:'CONFIG_WRITE_FAILED'}}` / `undefined`）。原因：上游 `usageStatsSetup()` 在 `process.platform === 'android'` 时因 `PLATFORMS` 无 android 必然返回 `null`（设备端行为就是这 3 条降级；设备实测已注册且启动无告警）；若直接调真实 controller，本地 Windows 测试/smoke 会进入遥测分支并 `UsageStatsService.start()` 设置 2 分钟 `setTimeout`，导致 `close()` 后子进程 20s/60s 不退出（已复现 test 04 ETIMEDOUT）。同时 `build.mjs` 增加 `__BUILD_DATE__`/`__APP_VERSION__` define（上游该模块引用 Vite define 常量，esbuild 缺省会 `__BUILD_DATE__ is not defined`）。

通道统计：**294 = 273 上游 + 21 host**（+19：chapter 12 + db:blueprint-set-title 1 + finalization 2 + usage-stats 3 + user-survey 1）。回归后上游/本地均无 `chapter:*`/`usage-stats:*` 告警；`cloud-backup:view` 与 `update:get-state` 保留（见 §9）。

### 6.2 `bridge-shim.js` 安全区变量映射

上游 `src/styles/mobile.css` 的移动壳消费 `--safe-top/right/bottom/left`（缺省回退 `env(safe-area-inset-*)`，Android WebView 恒为 0），而 P1-2 `bridge-shim.js` 只写 `--pk-inset-top/bottom`（原型 CSS 用）。热修 `applySafeAreaInsets()` 同时写入：

```js
root.style.setProperty('--safe-top', topCss + 'px');
root.style.setProperty('--safe-right', '0px');
root.style.setProperty('--safe-bottom', bottomCss + 'px');
root.style.setProperty('--safe-left', '0px');
```

设备模拟验证（`platform-prod-e2e`）：SDK35 重叠几何时 `--pk-inset-*`/`--safe-*` = 24/16px → 上游 `--inset-top/bottom` 解析 24/16px → `.pk-m-topbar` padding-top 24px、`.pk-m-bottomnav` padding-bottom 16px；Android 9 实测全部 0px、无额外 padding/双重留白；恢复真实设备后归零。Android 15 真机仍未验（仅逻辑模拟）。

### 6.3 部署层 WebView 104 兼容垫片（`app\tools\compat\`，不改上游 `src/`）

MEmu WebView UA：`Chrome/104.0.5112.69`；`CSS.supports('selector(:has(*))')=false`、`CSS.supports('color','color-mix(in srgb, red 10%, transparent)')=false`（dist CSS 中 `color-mix(` 206 处、`:has(` 45 处）。

1. `webview104.css`：
   - `@supports not (color: color-mix(in srgb, red 10%, transparent))` → 为 `.paper-ink[data-mobile='true'] .stage-book[data-tone=navy|sand|sage|umber|paper]` 提供与 `stage-library.css` 同权重的 sRGB 近似色（亮/暗两套，例：navy `#202E4D`/ink `#EEEDE8`；暗 navy `#393D4B`/ink `#E6E4DF`），并补回因 `color-mix()` 整条失效的封面 `box-shadow`。修复前书封背景为 `rgba(0,0,0,0)`、竖向标题裸露。
   - `@supports not selector(:has(*))` → `.paper-ink.stage-shell[data-mobile='true'][data-pk-lib-home='true'] > .pk-m-topbar { display:none }`（等价上游 `:has(.stage-panel[data-page='library'])` 去重）。
   - `.pk-ml-mini-cover .stage-book-cover { overflow:hidden }` + `.stage-book-title { max-width:100% }`：长中文书名（vertical-rl 多列）在 62px 迷你封面内裁剪，不再向左溢出（修复前 rect x=-21 w=101）。
2. `webview104.js`：`MutationObserver`（25ms 防抖）在 `.stage-shell[data-mobile=true]` 含 `.stage-panel[data-page=library]` 时设置 `data-pk-lib-home='true'`，否则移除（settings/工作区恢复顶栏）。
3. `upstream-back.js`：提供 `window.__pkBack()`（原先只有原型 `app.js` 提供，上游 React 应用没有）。顺序：打开的菜单 → Radix 对话框（Escape）→ `.pk-m-sheet-scrim` 点关闭 → `.pi-sheet` 找「收起/关闭/取消」按钮或 Escape → 非书房页点移动顶栏带 `aria-label` 含「返回」的按钮 → 书房根页返回 `false`（交 `bridge-shim` → `App.exitApp()`）。

实测：兼容后 `upstream-e2e-restart-library.png`/`upstream-e2e-library-book.png` 中书房只显示页内品牌行（不再重复「书童/书房」MobileTopBar），书封色调可见、迷你封面标题在封面内裁剪。注意：仍存在少数非关键 `:has()` 样式（如 `.pi-popover:has(.stage-goal-setting)`、设置行 `:has(> .stage-set-row-ctl > .pi-check:only-child)`、运行/章节侧页槽高度）在 WebView 104 不生效，仅局部间距差异，不影响功能。

### 6.4 字体验证与取舍

- 未部署 `dist\fonts\`（95.6 MB 全量 TTF）以控制 APK；部署 `dist\fonts-mobile\`（8.85 MB WOFF2 子集，`mobile.css` 内联 `@font-face` 用 `/fonts-mobile/*.woff2`，族名 `PK Mobile Serif/Sans/WenKai/Num/Inter` 等）。
- 设备 `document.fonts` 实测（`upstream-probe.json` / `upstream-e2e-results.json`）：`status=loaded`，`fontCount=24`，加载成功族 `["PK Mobile Serif","PK Mobile Sans"]`（含 `PK Mobile Serif Latin Quotes`）；`check(16px "PK Mobile Serif/Sans")=true`；`Noto Serif SC/Noto Sans SC/LXGW WenKai/Inter = false`（未部署，安全回退）。移动顶栏/标题/正文截图字形清晰、标题为宋体子集（PK Mobile Serif）、正文为黑体子集（PK Mobile Sans）。
- 取舍：未部署族名的 `/fonts/*.ttf` 在启动/切页时产生 404（`NotoSerifSC-VariableFont_wght.ttf`、`InstrumentSerif-Latin-Italic.woff2`（fonts.css 斜体声明被预取）等；`favicon.ico` 404），不产生 console.error/异常；上游桌面令牌 `--font-ui/--font-display`（"Noto Sans SC"/"Noto Serif SC"）在 Android 回退系统字体；若后续需要桌面完整字体观感，可把 8 个 WOFF2 以 `@font-face` 覆盖 `/fonts/` 族名或部署压缩 TTF（约 +95 MB 包体），本轮不做。

---

## 7. 界面可达清单（上游真实页面，480×830 移动壳）

| 页面/浮层 | 状态 | 证据 |
| --- | --- | --- |
| 书房空态 / 最近作品 / 有书架（1 部，继续写作卡 + 2 列书架） | ✅ 可达 | `upstream-e2e-boot-library.png`、`upstream-e2e-restart-library.png`、`upstream-e2e-library-book.png` |
| 设置 9 子页：AI 模型 / 检索模型 / 外观 / 分工模型 / 网络代理 / 提示词模板 / 写作 Skills / 项目备份 / 关于与更新 | ✅ 全部可达（项目备份告警 1 条，降级显示） | `upstream-e2e-settings-appearance.png`、`upstream-e2e-appearance-dark.png`、`upstream-settings.png`、`upstream-settings-dark.png` |
| 新建作品对话框（作品名/保存位置/选择/取消/创建作品） | ✅ 真实流程成功 | `upstream-newwork-dialog.png`、`upstream-after-create.png` |
| 工作区 设定（类型/篇幅/目标读者/叙事视角/故事结构/写作语言/伏笔提醒/6 项设定细则/核心大纲/底部 CTA） | ✅ 可达 | `upstream-e2e-setup.png` |
| 工作区 架构（四节 2×2 页签 + 吸底 CTA） | ✅ 四节可切 | `upstream-e2e-architecture.png`、`upstream-stage-characters.png` |
| 角色名单页（0 位角色空态） | ✅ 可达 | `upstream-character-roster.png` |
| 工作区 蓝图（空态 + 更多蓝图操作菜单 + 新建章节 → 第 1 章详情 → 保存） | ✅ 真实保存成功 | `upstream-e2e-blueprint-chapter.png`、`upstream-newchapter-dialog.png` |
| 工作区 正文 · 第 1 章（尚无草稿态；写第 1 章 MobileSheet 提示选择模型） | ✅ 可达（未接真实 LLM 生成；未出现 CodeMirror 因无草稿） | `upstream-e2e-manuscript.png`、`upstream-chapter-editor.png` |
| 作品资料底部抽屉（8 项） | ✅ 可达 | `upstream-resource-sheet.png` |
| 回收站对话框 | ✅ 可达（无告警） | `upstream-e2e.log` step 9 |
| 资料子页「剧情与伏笔」 | ✅ 可达 | `upstream-plot.png` |
| 运行侧页（进行中/历史/诊断） | ✅ 可达 | `upstream-e2e-run-sheet.png`、`upstream-run-page.png` |
| 深色主题 | ✅ 可达并持久化外观档案 | `upstream-e2e-appearance-dark.png` |
| 进入正文前需要蓝图/章节（无章节时点「正文」停在上一个可用阶段） | ⚠️ 上游逻辑；建蓝图后正文可达（step 8 已证） | — |

**未做/被阻塞的界面路径**：真实 AI 模型表单填写与连接测试（`llm:save-model`/`test-connection` 已在 generation-e2e 覆盖，UI 表单未逐步点）、写第 1 章真实生成（需真实/回环 LLM，UI 侧只验证到选模型提示）、导出/项目备份文件选择（SAF/`fs:grant-*` 未接）、导入拆书（`dialog:select-novel-files` 未接）、角色头像（`character-avatar:*` 未接）、语言切英文/日文（未走查；i18n 字典随上游打包）、外观→界面/写作字体切换（全量 TTF 未部署，切到非 PK Mobile 族会回退系统字体）。

---

## 8. 回归结果（全部实跑，无伪造）

### 8.1 本地宿主（Windows Node v26.13.0）

| 项 | 结果 |
| --- | --- |
| `node scripts/build.mjs` | exit 0：`dist/pagekin-host.mjs` **3,339,306 B**，sha256 `3b4e673754b7f9373be144f20142496f5ac116385350526f101f6b692ad3c9a1`，inputs 321（upstream electron 186 / upstream src 115 / host entry 13）；leftover：静态 electron 0 / 静态 better-sqlite3 0 / `require("electron")` 0 / `createRequire("better-sqlite3")` 8 |
| `node --test test/` | **61 / 61 PASS**（0 fail，~2.7 s；`artifacts/test-run-p1-10.txt`）；断言更新：通道 294/273/21、bundle inputs 321 / upstreamElectron 186，test 06 新增 chapter 12 / finalization 2 / usage-stats 3 / user-survey 1 分组与 8 条新通道存在性，test 04 mustHave 增补 5 个上游模块 |
| `node dist/pagekin-host.mjs --smoke` | **ok=true，62 checks 全 ok，1.0 s**，channels 294=273+21，bundleBytes 3,339,306，totalMs 892（`artifacts/smoke-report-p1-10.json`） |
| `tsc --noEmit -p host/entry/tsconfig.json` | 仅 2 条 P2-2 既有上游错误（`model-provider-resource-controller.ts:14`、`official-homepage-controller.ts:13`）；新增/改动 0 错 |
| `deploy-app.mjs --no-build` | 部署 7 文件到 `app/www/nodejs`（`pagekin-host.mjs` 3,339,306 B） |

### 8.2 设备端（MEmu 127.0.0.1:21503，最终 APK `527AF946…`）

| 套件 | 结果 | 说明/改动 |
| --- | --- | --- |
| `tools/upstream-e2e.js`（新增） | **12 / 12 PASS**（41.5 s） | 见 §5 |
| `tools/host-e2e.js` | **16 / 16 PASS**（Σ10.7 s；`host-e2e.log`/`host-e2e-results.json`） | ① `waitAppReady` 改 `#root`+`.stage-shell`+正文；② `ui.render` 改为上游移动书房断言（data-mobile、顶栏去重、品牌行、底栏 书房/运行/设置、PK Mobile 字体、294 通道、脚本顺序 upstream-back→bridge-shim→update-shim→webview104）；③ `ui.reload` 排除 `/fonts/*.ttf` 404 日志、断言重载后 `.stage-shell[data-mobile=true]`+library 面板；④ `bridge.event_push` 改为真实关闭守卫语义：`window:close` → 收到 `window:close-requested`（requestId 形如 `id:seq`）→ 上游 `useWindowCloseGuard` 无未保存修改自动 `resolve-close(proceed)` → host `windowCount 1→0`（`quitCalls` 仍 0）、重复/伪造 requestId 返回 `{success:false}`、`off()` 后监听数恢复到渲染层原有计数；此步放在返回键回归之后（关闭窗口后不能再 reload 该页，后续 `persist.restart` 会 force-stop 启新进程）⑤ `native.back_sheet` 改为上游流程：reload 让 recent-list 显示步骤 10 的项目 → 继续写作进入工作区 → 顶栏作品资料抽屉 → keyevent 4 仅关抽屉（`handledInApp+1, exit 0`，停留工作区）；⑥ 通道数 294/273、bundle 7 文件断言不变 |
| `tools/project-e2e.js` | **16 / 16 PASS**（5.86 s） | 仅 `waitAppReady` 改上游壳；通道 294/273；其余 16 步（对话框预置/项目创建/打开/切项目/DB 15 组/重启持久化）原样通过 |
| `tools/generation-e2e.js` | **11 / 11 PASS**（9.55 s） | 仅 `waitAppReady` + 通道数；真实 mock LLM SSE 生成/取消/重启持久化原样通过 |
| `tools/kb-e2e.js` | **10 / 10 PASS**（6.0 s） | 仅 `waitAppReady` + 通道数；向量/FTS/回填/重建/重启原样通过 |
| `tools/platform-prod-e2e.js` | **11 / 11 PASS**（Σ13.2 s） | 重写为上游 UI 语义：`waitAppReady`/`platformSnapshot`/`getUi` 改上游 DOM 与 `data-pk-lib-home`；安全区实测改 `#root > .paper-ink`/`.stage-shell`/`.pk-m-topbar`/`.pk-m-bottomnav` 断言；edge-to-edge 模拟改断言 `--safe-*`/`--inset-*` 与顶栏 padding-top 24px/底栏 padding-bottom 16px；6 步返回键回归全部改为上游流程（`ensureLibraryRoot`/`ensureProjectOpen`（继续写作或预置 pickDirectory 走新建作品对话框）/`openResourceSheet`，配合部署层 `__pkBack`）：① 抽屉返回只关抽屉 ② 作品资料子页「剧情与伏笔」返回回书房 + 工作区返回回书房（各 1 次，handled+2/exit 不变）③ 设置返回回书房、运行侧页返回只收起侧页再返回回书房（handled+3）④ reload 竞态后工作区→书房、子页→书房 2 次单步不双退 ⑤ 书房根页返回退出（`__pkBack=false`→`App.exitApp`→79ms 切到 Launcher；重开后抽屉/工作区/根页退出重复，持久化统计为页面会话内 2/2/0→3/2/1）⑥ `setBackHandlerReady(false)` 原生兜底退出不经 JS（持久化统计不变，`back fallback` 日志出现），重开后自动恢复 JS 分层并验证工作区返回。注：上游移动顶栏的返回按钮语义就是「返回书房」（资源子页也是直接回书房，无多级栈），断言按实测语义改写并在步骤名中注明；`bridge.shim` 统计 `lastAction` 因 `snapshotPkUi` 依赖 `window.PK` 显示为 `back:null->null`/`exit:not-ready`（计数正确，仅字符串装饰，见 §9） |

未重跑的旧套件：`bridge-e2e.js`（P1-2 原型专用，P2-2b 起已预期 3/14）、`update-e2e.js`（P1-7 原生更新，依赖原型 `window.pkUpdate` 仍由 `update-shim.js` 提供但 UI 断言为原型，未纳入本次要求；`update-shim.js` 已保留注入）。

---

## 9. 未解决 / 遗留项与下一步

1. **尚未注册的上游通道（不在 294 内）**
   - `cloud-backup:*`（8：connect/view/confirm-binding/backup/list/restore-copy/cancel/clear-credential）：设置→项目备份页实测 1 条 `[app-errors] 未标记的失败：未知通道: cloud-backup:view`，页面降级显示「尚未配置 WebDAV」；WebDAV 云备份需要网络/凭据模型，暂不接。
   - `update:*`（6：get-state/check/download/open-release/defer-reminder/quit-and-install）：上游桌面更新器；关于页文案「更新检查只在已安装的 Windows 或 macOS 应用中可用」；`update:get-state` 被静默忽略；Android 更新走 P1-7 原生插件 + `window.pkUpdate`（`update-shim.js` 保留），与上游 About 更新 UI 未打通。
   - `character-avatar:choose/commit/read-batch/remove`（4）：需要 `CharacterAssetService`（文件/头像资产与项目数据根），角色有头像后相关 UI 会告警；本轮角色名单空态未触达。
   - `dialog:select-export-directory`、`fs:grant-read-file`、`fs:grant-write-file`、`fs:grant-mkdir`（4）+ `dialog:select-novel-files`（1）+ `project:archive-export/restore` + `dialog:select-project-archive*`（5）：导出/项目备份本地存档/拆书导入/知识库文件导入，阻塞于真实 SAF 文件选择授权（P0-4/P1 遗留）；`import-controller`、`external-file-grant-controller`、`project-archive-controller` 均未注册。
   - `mcp:*`（9）：上游 `mcp-ipc-bridge` 未打入宿主。
2. **SAF 真实目录选择**：新建作品目前依赖测试预置 `host:dialog-queue`(pickDirectory) + `run-as mkdir files/projects`；不预置时 `dialog:select-folder` 返回 `null`（效果等于用户取消，不报错）。需要把 Android SAF `ACTION_OPEN_DOCUMENT_TREE` 接到 `dialog:select-folder`/export/import 通道；同时 `external-file-grants` 的 grantId 语义需桥接（P2-5a 已预留）。
3. **返回键统计里的动作名**：`bridge-shim.js` 的 `snapshotPkUi()` 读 `window.PK.state`（原型状态）→ 上游 UI 下 `lastAction` 为 `back:null->null` / `exit:not-ready`；`received/handledInApp/exitRequested` 计数正确、行为正确。若要动作名可读，可在 `__pkBack`/shim 记录上游 DOM 状态（低优先级）。
4. **WebView 104 其余 `:has()` 样式**：运行/章节/审阅侧页槽高度、每日目标弹层 `:has()`、设置行 `:has(> .pi-check:only-child)` 等在 Chrome 104 不生效（仅局部布局差异）；本轮只补齐影响首页/书封/返回键的三处。后续要么升级 WebView（Chrome ≥111 支持 `color-mix()` 与 `:has()`），要么继续在部署层 `@supports not` 补规则。
5. **全量字体 vs 包体**：未部署 `dist\fonts`（省 95.6 MB），桌面字体令牌回退系统字体；如要桌面级字形一致，可把 8 个 WOFF2 以 `@font-face` 同名覆盖或打包压缩子集；APK 387.7 MB 主要仍是 debug 全 ABI + libnode.so（P1-9 已给 release legacy arm64 48.1 MB）。
6. **上游 `src` 并行变更**：本轮 dist 构建于 09:18；之后上游已出现 `data-library-home`（StageShell JS 判定去重，兼容 WebView 104）等并行改动未纳入此包。下次重跑 `vite build` + `deploy-upstream-www.mjs` 即可（部署脚本会自动带上新的 `index.html`/assets；若上游已自带 `data-library-home`，compat 规则与它互不冲突）。
7. **真实 IME / 软键盘 / 编辑器正文**：正文第 1 章只有空态（无草稿），未触发 CodeMirror 移动编辑器（D3-4b/D3-5）、IME 组合输入与软键盘遮挡走查；需配置模型生成/导入草稿后再验。
8. **Android 15 edge-to-edge 真机**：只做了 `platform.insets_edge_to_edge_sim` 逻辑模拟（`--safe-*` 生效→顶栏 24px/底栏 16px），未在 Android 15 真机验证；`--safe-left/right` 目前恒 0（横向 cutout 未处理）。
9. **上游页面小差异**：阶段轨点「正文」在无蓝图/章节时会停在当前可用阶段（上游 `landing` 逻辑）；资源子页返回直接回书房（上游移动顶栏语义）；资源页/工作区的阶段页签条（设定/架构/蓝图/第1章）在移动宽度仍显示（上游 D3 现状）。

---

## 10. 复现命令（PowerShell，UTF-8 控制台）

```powershell
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$env:JAVA_HOME='D:\Tools\jdk21'; $env:ANDROID_HOME='D:\android-sdk'; $env:ANDROID_SDK_ROOT='D:\android-sdk'
$env:Path="D:\Tools\jdk21\bin;C:\Program Files\nodejs;$env:Path"

# 1) 上游构建（Pagekin\）
cd "D:\工程\AI产物\娱乐\01_项目\Pagekin"
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build

# 2) 宿主构建/测试/smoke/部署（host\entry）
cd "安卓移植\host\entry"
node scripts/build.mjs
node --test test/
node dist/pagekin-host.mjs --smoke
node scripts/deploy-app.mjs --no-build

# 3) 部署上游 web 到 app\www（保留 nodejs/ 与 bridge-shim.js）
cd ..\..\app
node tools/deploy-upstream-www.mjs
.\node_modules\.bin\cap.cmd sync android
cd android; .\gradlew.bat assembleDebug --console=plain; cd ..
Copy-Item android\app\build\outputs\apk\debug\app-debug.apk build-output\pagekin-dev-shell-debug.apk -Force

# 4) 安装（MEmu 独占）
$adb='D:\Tools\platform-tools\adb.exe'
& $adb -s 127.0.0.1:21503 push build-output\pagekin-dev-shell-debug.apk /data/local/tmp/pagekin-debug-p1-10.apk
& $adb -s 127.0.0.1:21503 shell pm install -r /data/local/tmp/pagekin-debug-p1-10.apk

# 5) 设备验收（app\；upstream-e2e 自行 pm clear）
node tools/upstream-e2e.js *> build-output\upstream-e2e.log
node tools/host-e2e.js *> build-output\host-e2e.log
node tools/project-e2e.js *> build-output\project-e2e.log
node tools/generation-e2e.js *> build-output\generation-e2e.log
node tools/kb-e2e.js *> build-output\kb-e2e.log
node tools/platform-prod-e2e.js *> build-output\platform-prod-e2e.log
```

---

## 11. 坑记录

1. **`__BUILD_DATE__ is not defined`**：`usage-stats-controller` 引用 Vite define 常量；宿主 esbuild 不 define 会在启动时抛错。加 `define` 后解决。
2. **`registerUsageStatsController()` 导致本地 smoke/测试子进程 2 分钟不退出**：Windows/win32 下 `usageStatsSetup` 进入遥测分支并 `setTimeout(..., 2*60_000)`；设备端 `process.platform === 'android'` 本就走 `!setup` 降级分支。改为宿主直接注册等价 3 条降级 handler，本地测试 61/61 + smoke 1.0s 退出。
3. **选择目录预设路径不存在 → `ENOENT realpath` → `IPC_HANDLER_FAILED`**：upstream `externalFileGrantService.issueDirectory` 对目录做 `realpathSync`；`files/projects` 在全新数据下尚未创建（`createProject` 才会 mkdir）。e2e 先 `run-as com.pagekin.shutong mkdir -p files/projects` 再预置 `pickDirectory`。
4. **`__pkBridge.info().node.channels` 是数字（总数）不是对象**：通道明细在 `host:runtime-info` 的 `channels.{total,upstream,test,upstreamChannels,testChannels}`。
5. **`bridge.event_push` 在上游 UI 下语义变化**：原型的 `window:close` 没人应答，测试自己 `resolve-close(cancel)`；上游 `useWindowCloseGuard` 无未保存修改会自动 `proceed` → host 销毁虚拟窗口（`windowCount→0`，不 quit）。之后若 `location.reload()`，`Nodejs.start` 走 `NODE_ALREADY_RUNNING` + `ipc:handshake`，但 host 活动窗口已销毁、`bridge:ready` 发不到页面 → `waitAppReady` 超时（已复现）。故 `bridge.event_push` 移到返回键/页面回归之后、`persist.restart`（新进程）之前；`off()` 断言改为「恢复渲染层原有监听计数」。
6. **上游移动顶栏返回 = 回书房**：资源子页「作品资料 · 剧情与伏笔」的顶栏返回按钮 aria-label 也是「返回书房」，点击直接回书房而非回工作区（与原型多级栈不同）；返回键 e2e 已按该语义重写。
7. **`data-pk-lib-home` 异步一拍**：`MutationObserver` 25ms 防抖，React 刚切回书房的同一 tick 顶栏还未隐藏；e2e 等待条件需包含 `topbarVisible === false`（已修）。
8. **持久化返回键统计是页面会话内计数**：重开新页面后 `persistBackStats` 从本页 `received/handledInApp/exitRequested` 重新累计覆盖写；不是跨页累加（本轮 e2e 曾按累加断言失败，已按实际语义 2/2/0 → 3/2/1 断言）。
9. **`snapshotPkUi()` 找不到原型状态**：`bridge-shim` 的 `window.__pkBack()` 判定与 `lastAction` 文案仍按 `window.PK` 记录（`back:null->null`/`exit:not-ready`），不影响按钮是否处理/退出与计数。
10. **adb pull 中文路径失败**：`adb.exe` 不能直接在 `D:\工程\AI产物\...` 下建输出文件（`cannot create file/directory`）；探针 `upstream-probe.js` 改为 pull 到 `%TEMP%` ASCII 路径再复制（e2e 用 CDP `Page.captureScreenshot`，不经过 adb）。
11. **PowerShell 传复杂 JS 给 node argv 会被引号/编码破坏**：诊断一律写临时 `.js` 文件再用 `cdp-attach.js --file`；拼接脚本用 node 文件执行（不在 `node -e` 里塞中文/多层引号）。
12. **`--headless` 无关噪声**：`node --test`/`--smoke` 的 `[ignored] Failed to cancel OpenAI stream reader DOMException [AbortError]: GENERATION_STOPPED` 为 P2-6b 既有预期 stderr，非失败。
