# P4-14 119 条 Parity 正式走查清单编制 — 记录

> **快照时间：2026-12-18 13:40（+08:00）**（只读编制：未改任何源码/配置/测试/已有文档；未使用 MEmu/真机/adb 设备；未构建/安装/重跑测试/联网。只新增 `验收\walkthrough\` 与本报告。）
> **口径**：`安卓移植\04_功能对齐验收清单.md` v1.0 的 **16 模块 119 条**（与 `03_安卓全量移植主计划.md` P4-3「对照 04 清单 119 项逐项签署」同口径），**不是**另行构造的 119 条。
> **快照后可能变更的条目**（并行任务正在改写，执行走查前请重核）：
> 1. **D3-4n（进行中，13:32–13:39 已陆续落盘）**：`MobileFindReplacePanel.tsx`（13:39 含选项行 Aa/正则/全词，D-06）、`CodeMirrorEditor.tsx`（13:39）、`mobile-polish.css`（13:32）、`AboutLegal.tsx` + `AboutSection.tsx`（13:35，G-05 许可/隐私/源码子页）、新测试 `mobile-annotation-polish.browser.tsx`（13:37）与 `mobile-find-options.browser.tsx`（13:39）；批注输入抽屉/`批注 N` chip（D-05）与 G-08 跟随系统主题尚未见落盘、无验收记录。→ 影响 **WRITE-09、WRITE-10、SET-04、REL-04、REL-05、UI-05、SET-01**，状态只可能上调。
> 2. **P2-13 已于 13:36 落盘完成报告**（`P2-13_系统通知与存储信息通道_记录.md`）：328 通道 = 305 生产/上游 + 23 `host:*`；`notify-e2e` 8/8、`storage-e2e` 6/6、`host/entry` 83/83、smoke 70 checks、新 APK 388,501,307 B。→ **RUN-04、POST-03、SET-03、SET-04、SYS-01** 的覆盖引用已按报告更新；但 P2-13 §10 明确「上游渲染层尚未消费 `notification:action` 做导航/取消 run」，且真机未测。
> 3. **上游 dist 未重新部署**：`app/www/assets` 仍是 **09:18:59** 的 `index-BR9NgcwP.js`（D3-4h 时代），**D3-4i–4n 全部未进包**；`app/www/nodejs/pagekin-host.mjs` 为 13:24:37（3,536,210 B）。→ 所有「新页面」条目（WRITE-08/11/12/13/14/16/17、POST-01/02、SET-03/04、UI-05、BLUE-05/06 等）在重新 `vite build` + `deploy-upstream-www` + 重打包前设备上不可见。
> 4. **正式 release 构建 / `prepare-release` 实跑未做**（版本仍 1.0/1、publishable=false）→ **REL-01、REL-04、REL-05、SYS-07** 等行随后续发布动作变化。

---

## 1. 结论先行

1. **119 条口径已确认**：即 `04_功能对齐验收清单.md` 的显式 16 模块 119 条（A 7 / B 12 / C 5 / D 7 / E 8 / F 5 / G 17 / H 3 / I 9 / J 7 / K 5 / L 6 / M 3 / N 12 / O 6 / P 7），优先级 P0 **56** / P1 **47** / P2 **16**，与 04 文档逐条核对 0 差异（`parity-119.csv` 直接沿用原编号）。
2. **状态计数（静态快照）**：**自动覆盖 22 / 部分覆盖 91 / 仅实现未测 2 / 未实现 4 / 豁免 0**。即 **115/119（96.6%）仍有至少一层缺口**需要设备走查或补测；根因不是「没做」而是「做了但没联跑」：D3-4i–4m 页面只有 browser mock 测试且未进 `app/www`，宿主层很厚（328 通道、e2e 14 个脚本、单测 300+）但多数未与 React 移动 UI 串成一条设备闭环。
3. **P0 56 条中：自动覆盖 17、未自动覆盖 39（部分覆盖 38 + 未实现 1）**。这 39 条是设备走查必须优先做的；Top 20 见 §3.2，最大空白是 **真实草稿→流式生成→恢复卡→审稿→修稿→定稿→后处理（WRITE-02/03/04/05/06/08/11、POST-01/02、RUN-01/02/03、BLUE-05）**，以及 **发布门槛（REL-01 可发布签名包、REL-06 设备矩阵、REL-04/05 合规入包）**。
4. **未实现 4 条**：`LIB-04` 删除作品（移动书房/作品菜单无删除入口，仅桌面有）、`SET-05` 参与改进计划（宿主 `usage-stats` 降级隐藏）、`SYS-03` 局域网 Ollama 明文策略（release 全禁明文、debug 仅回环；P4-11 M-05 未修）、`REL-06` 设备矩阵（仅 MEmu Android 9 + V2238A Android 15）。**仅实现未测 2 条**：`LIB-06` 旧项目导入（SAF 已接、无 e2e）、`SYS-07` 更新后缓存/资源无残留（hash 资产 + 无 SW，无覆盖安装实测）。**119 条内豁免 0 条**；`mcp:*` 9 通道豁免在清单之外（见 §3.4）。
5. **3 批设备走查计划（40 + 39 + 40 = 119，无重复）**：B1 MEmu「新 UI 部署回归 + 书房/设置/模型/架构/角色 + 知识库前半」（5–6 h）；B2 MEmu「写作闭环 蓝图→伏笔→写/审/修/定稿→后处理→运行→返回保护」（10–12 h，含新增 `mobile-writing-e2e.js`）；B3 V2238A 真机为主「知识库后半/导入/导出备份/WebDAV/Skills/系统体验/数据兼容/发布合规」（10–12 h + 发布/桌面/矩阵另计）。**硬前置**：重新构建并部署上游 dist（当前 `app/www` 为 09:18 旧构建）。详见 `walkthrough\batches.md`。

### 1.1 状态计数表（按优先级）

| 状态 | P0 | P1 | P2 | 合计 | 占比 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 自动覆盖 | 17 | 5 | 0 | **22** | 18.5% |
| 部分覆盖 | 38 | 40 | 13 | **91** | 76.5% |
| 仅实现未测 | 0 | 0 | 2 | **2** | 1.7% |
| 未实现 | 1 | 2 | 1 | **4** | 3.4% |
| 豁免 | 0 | 0 | 0 | **0** | 0% |
| **合计** | **56** | **47** | **16** | **119** | 100% |

### 1.2 模块分布表

| 模块（04 编号） | 条数 | 自动覆盖 | 部分覆盖 | 仅实现未测 | 未实现 | P0/P1/P2 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| A 书房与作品管理（LIB） | 7 | 2 | 3 | 1 | 1 | 4/2/1 |
| B 模型与设置（MOD/SET） | 12 | 3 | 8 | 0 | 1 | 5/5/2 |
| C 设定与架构（ARCH） | 5 | 0 | 5 | 0 | 0 | 3/2/0 |
| D 角色与时间线（CHAR） | 7 | 1 | 6 | 0 | 0 | 2/4/1 |
| E 章节蓝图（BLUE） | 8 | 1 | 7 | 0 | 0 | 2/4/2 |
| F 剧情与伏笔（THREAD） | 5 | 1 | 4 | 0 | 0 | 2/3/0 |
| G 正文写稿/审稿/修稿/定稿（WRITE） | 17 | 1 | 16 | 0 | 0 | 8/6/3 |
| H 定稿后处理（POST） | 3 | 0 | 3 | 0 | 0 | 2/1/0 |
| I 知识库与检索（KB） | 9 | 5 | 4 | 0 | 0 | 7/1/1 |
| J 导入/拆解/仿写/续写（IMP） | 7 | 1 | 6 | 0 | 0 | 3/3/1 |
| K 运行侧页与通知（RUN） | 5 | 0 | 5 | 0 | 0 | 3/1/1 |
| L 导出/备份/WebDAV（DATA） | 6 | 3 | 3 | 0 | 0 | 3/3/0 |
| M 写作 Skills（SKILL） | 3 | 0 | 3 | 0 | 0 | 0/3/0 |
| N 外观/语言/系统体验（UI/SYS） | 12 | 1 | 9 | 1 | 1 | 4/6/2 |
| O 数据兼容与一致性（DC） | 6 | 2 | 4 | 0 | 0 | 3/1/2 |
| P 发布与合规（REL） | 7 | 1 | 5 | 0 | 1 | 5/2/0 |
| **合计** | **119** | **22** | **91** | **2** | **4** | **56/47/16** |

### 1.3 建议走查方式分布

| 方式 | 条数 | 说明 |
| --- | ---: | --- |
| MEmu 自动 CDP | 58 | 主流程/新 UI/宿主联跑（B1/B2 为主） |
| MEmu + V2238A | 31 | MEmu 走流程、V2238A 补 SAF/IME/权限/大字号/旋转 |
| V2238A 真机 | 16 | 仅真机可验（Android 15 SAF、POST_NOTIFICATIONS、外接键盘、真实 WebDAV、正式包、基准） |
| 仅单测 | 11 | 数据层/静态/纯逻辑已覆盖，MEmu 抽测 |
| 无需 | 2 | SET-05 待产品拍板、REL-02 外部发版流程 |
| 真机矩阵（其他设备） | 1 | REL-06 |

---

## 2. 口径来源与快照

### 2.1 口径来源

- **119 条原始定义**：`安卓移植\04_功能对齐验收清单.md`（v1.0，基准 Pagekin v1.5.6 / commit `0297b2c`）文末统计「合计 119」；正文 16 张表逐条给出 `ID | 功能与行为要求 | 安卓适配/验收要点 | 阶段 M1/M2/M3 | 优先级 P0/P1/P2`。本清单直接抽取 119 行，不改 ID/优先级/章节归属。
- **验收标准**：`03_安卓全量移植主计划.md` L47「119 条中 P0 100% 通过；P1 100% 通过或发布评审书面豁免；P2 完成或有明确排期；所有『与桌面一致』条目有真机验收记录」；WBS P4-3「功能 parity 走查（3 轮，对照 04 清单 119 项逐项签署）与缺陷分诊」。
- **辅助口径**：`09_安卓页面与交互设计规格.md`（49 条页面/浮层 A-01…H-06，P4-9 映射 `audit\P4-9_规范页面映射.csv`）作为「实现位置/差异」的参照，不等同于 119 条；`验收\进度看板.md`、D3-4f–4m 记录、P1-10、P2-11、P2-12、P2-13、P4-7/9/10/11/12/13 记录、`app\tools\*.js`、`host\entry\test\*.mjs`、`host\*\test\*`、`src\**\__tests__\mobile*.browser.tsx` 等用于填写覆盖/状态。

### 2.2 快照读数（13:40 +08:00）

| 项 | 快照读数 |
| --- | --- |
| 通道 | 328 = 305 生产/上游（301 上游 + 4 生产 `storage:*`/`app:get-info`）+ 23 `host:*` 测试/适配（P2-13 报告；`mcp:*` 9 条仍未注册=豁免） |
| `host/entry` 单测 | P2-13 记录 83/83 + smoke 70 checks（静态 `test()` 计 85：01..11 文件 13/5/6/6/1/14/8/8/8/7/8） |
| 独立宿主包 | sqlite 65、knowledge 40（6 文件）、archive 39（6 文件）、webdav 44（8 文件）、import 29（3 文件）、llm 35/35（P2-6a 记录）、electron-shim 92 |
| 移动 browser 测试 | 28 文件 **177 条 `it()`**（26 个 `mobile*` + `notification-permission` + 桌面回归套件；另 Node `MobileStageNav.test.tsx` 11 + `editor/mobile` 29 = 40）。**未计入** D3-4n 13:37–13:39 新落盘的 2 个测试文件（`mobile-annotation-polish.browser.tsx`、`mobile-find-options.browser.tsx`，条数/结果未定） |
| 已部署上游 UI | `app/www/assets` **09:18:59**（`index-BR9NgcwP.js` 231 KB）——**无 D3-4i–4n** |
| 已部署宿主 | `app/www/nodejs/pagekin-host.mjs` 13:24:37，3,536,210 B |
| APK | `app/build-output/pagekin-dev-shell-debug.apk` 388,501,307 B，13:17:36（debug，占位 1.0/1） |
| e2e 结果 JSON（`app/build-output`） | `upstream` 12/12、`host` 16/16、`project` 16/16、`generation` 11/11（13:27）；`notify` 8/8、`storage` 6/6（13:26）；`kb` 10/10、`saf` 13/13、`archive` 通过（13:27–13:29）；`webdav` 11/11（meta 12:31）、`update-channel` 5/5（12:32）、`platform-prod` 11/11（12:36）、`update-e2e` 15/15（12:37）+ play 10/10（12:23）——后四者结果文件 meta 未在 13:26–13:29 回归中更新（P2-13 记录称全过；严格口径为「未在最终 bundle 上见新时间戳」） |

> 注：`upstream-e2e` 13:27 的 12/12 是在**旧 dist（09:18）+ 328 通道**上跑的，因此不构成 D3-4i–4n 页面覆盖；P2-13 报告称 13:26–13:29 回归含 `webdav`/`update-channel`/`platform-prod`，但 `build-output\*-results.json` 中这 3 个的 `meta.finishedAt` 仍为 12:31–12:36，执行 B3 前建议在最终包上重跑一次并核对时间戳。

### 2.3 编制方法

- 只读读取上述文档/记录/结果文件/脚本文本与 `src`、`host`、`app` 关键源码（mtime/SHA 未固定，用 mtime 判断并行改动）；未启动设备/构建/测试。
- 每条 119 行由人工逐条对照「04 需求 + 09/实现位置 + browser `it()` 标题 + e2e step + host `test()` 标题 + 记录结论」判定状态；生成脚本在 `D:\Temp\opencode\p414_*.js`（CSV/JSON 两次解析校验：120 行 × 11 列、119 唯一 ID）。

---

## 3. 覆盖统计与缺口

### 3.1 状态口径

- **自动覆盖（22）**：核心验收行为已有自动化断言通过且关键跨层路径无明显空白（可为「browser 全套 + host 数据层 + e2e」组合，或「宿主 e2e + browser」组合）。
- **部分覆盖（91）**：有实现+部分自动化，但只覆盖一层（多为 browser mock 或仅宿主 API）或部分分支；**必须在设备上走查**。
- **仅实现未测（2）**：有实现/接线，无任何对应自动化。
- **未实现（4）**：无实现/无入口/策略冲突/外部门槛未做。
- **豁免（0）**：119 条内无。

### 3.2 P0 且未自动覆盖清单（39 条 = 全部必须优先做的 P0）

**Top 20（按缺口风险排序，建议作为 B2/B3 首批）**

| # | ID | 功能 | 当前状态 | 为什么还没自动覆盖 / 首要缺口 |
| ---: | --- | --- | --- | --- |
| 1 | WRITE-02 | 生成草稿：上下文组装+流式+取消 | 部分覆盖 | 宿主 `generation-e2e` 11/11 只测 API/SSE；**React 移动 UI 真流式 e2e 空白**（`upstream-e2e` 只到空章）；建议 `mobile-writing-e2e.js` |
| 2 | WRITE-03 | 失败/中断恢复卡（采用/复制/不再恢复）跨重启 | 部分覆盖 | 只有 browser mock 放弃确认 + `generation-e2e:generation.cancel` 宿主恢复候选；UI 采用/复制/跨重启未联跑 |
| 3 | WRITE-04 | 草稿编辑/自动保存/离开保护/杀进程未提交恢复 | 部分覆盖 | 真机只验了 CodeMirror IME 输入 28→36 字 + Ctrl+S 落库；防抖自动保存、离开保护、unsaved-edits 恢复无 e2e；横屏+键盘仅 92px |
| 4 | POST-01 | 定稿后处理三步（入 KB/要点/角色状态，不多发请求） | 部分覆盖 | `finalization`/`finalization-generation` 无任何宿主行为 e2e；`PostProcessSteps` 仅 browser mock；FGS 未联测 |
| 5 | BLUE-05 | 写第 N 章写作弹层/真实启动 | 部分覆盖 | 移动 browser 未成功执行 `launchChapterWrite`（mock 未注册 activeRuns）；预检/离线/排队/启动均未走 |
| 6 | WRITE-08 | 定稿确认抽屉（三后果/改章名再确认）/只读/触发后处理 | 部分覆盖 | D3-4k 仅 browser（`mobile-chapter-flow` 8 条）且**未部署**；真实定稿 UI 流程无 e2e |
| 7 | WRITE-11 | 重新打开修改 + 替换前影响清单三卡 | 部分覆盖 | D3-4k 仅 browser；`chapter:reopen`/`replacement-impacts` 宿主通道无行为测试（P4-9：chapter 12 条 10 条未测） |
| 8 | RUN-02 | 实时输出逐句/取消/批量暂停恢复/15 秒等待/后台缓冲 | 部分覆盖 | RunSheet 仅 mock；真实 WebView 后台暂停后事件缓冲未实证；批量暂停/恢复与 15s 等待无断言 |
| 9 | RUN-03 | 恢复卡片与恢复候选跨重启 | 部分覆盖 | 同 WRITE-03；UI「采用/复制/不再恢复」未与真实宿主跨重启联跑 |
| 10 | RUN-01 | 运行侧页三页签/所有生成任务 | 部分覆盖 | **根运行页全作品列表未实现**（`projectRuns(undefined)` 为空，仅空态/全局日志/诊断）；有作品时底栏运行仍进工作区侧页 |
| 11 | REL-01 | 可发布签名 APK + 应用内更新 + 旧→新覆盖安装数据保留 | 部分覆盖 | 更新机制 e2e 全过，但**至今无可发布签名 release 包**（占位 1.0/1、publishable=false，发布阻断 B1）；旧→新覆盖安装数据保留未真机跑 |
| 12 | REL-06 | 设备矩阵 Android 10–16/低端/平板 | 未实现 | 仅 MEmu Android 9 + V2238A Android 15；发布 P0 门槛未满足 |
| 13 | SYS-01 | 通知权限（Android 13+）+ 安装未知应用 + 拒绝降级 | 部分覆盖 | P2-13 仅在 MEmu 模拟拒权；**原生无 `openNotificationSettings` → D3-4m「去开启」不渲染**；D3-4m 权限行/H-02 抽屉未与真实通道在 V2238A 联调 |
| 14 | UI-03 | 横屏/平板/安全区/软键盘/edge-to-edge | 部分覆盖 | V2238A 实测横屏 771×322 + 键盘**仅 92px 编辑区**；平板 ≥600dp、分屏未测；V2238A `edgeToEdgeActive=false` |
| 15 | SYS-05 | 生命周期恢复/20 轮随机操作+强杀/低内存/无 ANR | 部分覆盖 | 只做了 force-stop 持久化各脚本；无 20 轮混沌、低内存回收、来电/分屏；「回到上次页面」未实现 |
| 16 | DATA-01 | 导出 3 格式 + SAF + 与桌面同夹具 diff | 部分覆盖 | `saf-e2e` 已验导出目录树与 `fs:grant-write-file/mkdir` 回写，但**ExportDialog 真实点击导出 UI 全链**与桌面 diff 未做；大文件进度未测 |
| 17 | ARCH-02 | 架构四节 手写/AI 生成/重生成/取消/失败恢复 | 部分覆盖 | browser mock 覆盖页签/范围提交；真实生成流/取消/失败重试/防丢确认无 e2e |
| 18 | CHAR-04 | 按第 N 章时间线取人物状态（第 3 章变/第 5 章变/写第 2 章） | 部分覆盖 | **P0 专项零夹具**：只有上游 continuity 纯函数单测与 prepare 快照；无端到端请求体断言 |
| 19 | IMP-05 | 导入断点续跑/批次不重复提交 | 部分覆盖 | 仅桌面 `import-novel-resume.browser` 与移动布局；`db:import-run-*` 仅注册未测；杀进程/断网续跑零 e2e |
| 20 | WRITE-05 | 审稿报告（勾选/自定义/引用跳转） | 部分覆盖 | browser 8 条 mock 完整，但审稿生成/提交（`review-revision` 4 通道）无宿主行为 e2e，无设备走查（WRITE-06 修稿同理） |

**其余 19 条（同为 P0 未自动覆盖，按模块）**

| 模块 | 条目 | 主要缺口 |
| --- | --- | --- |
| A | LIB-01、LIB-02 | 非当前作品无进度/字数；新建作品上游仅单步「作品名+位置」，无类型/受众/语言/章数/每章字数向导（与 04 口径差异需产品确认）；设备 UI 建项未覆盖字段 |
| B | MOD-01、MOD-03、MOD-06 | 模型表单/分工/重排仅 mock 或未点名；**模型 API Key 明文存 models.json（P4-11 M-06 未修）** |
| C | ARCH-01、ARCH-03 | 设定页保存+IME 无设备 e2e；四节确认门槛仅在 UI 层，通道能否绕过未断言 |
| F | THREAD-02 | 到期/逾期/指派线索写入提示词无断言（需抓 mock 请求体） |
| H | POST-02 | 后处理失败重试幂等仅 UI mock；`finalization:retry` 未测 |
| I | KB-02、KB-04、KB-08 | 定稿自动入 KB+过期文档无 e2e；重建 UI+FGS 未联跑；**KB-08 缺「同数据集 top-K 重合 ≥95%」验收报告与中端机 ≤200ms 实测** |
| J | IMP-02 | 参考小说用途路径无设备 e2e；上游单对话框非 6 步向导 |
| L | DATA-01 | 见 Top 20 #16 |
| N | UI-03、SYS-01、SYS-04、SYS-05 | SYS-04：根页/返回退出**无活跃任务保护**（「转到后台」BottomSheet 未做）；预测性返回未接 |
| O | DC-01、DC-02 | 缺 50+ 章真实桌面作品字段级 diff 报告；**安卓→桌面 v1.5.6 真实恢复未做**；桌面 LanceDB 向量不迁移（vectorless） |
| P | REL-01、REL-04、REL-05、REL-06 | 合规文档 `release-docs` 未入包（未执行 prepare-release）；D3-4n 许可页未落盘；PRIVACY 联系方式待填；M-06 与「凭据加密」文案一致性风险 |

### 3.3 自动覆盖的 22 条（已有自动化证据）

| ID | 优先级 | 关键自动化证据（脚本/步骤） |
| --- | --- | --- |
| LIB-03 | P0 | `project-e2e`:project.create/open/switch + 过期 lease 拒绝；`upstream-e2e`:persistence.force_stop_relaunch；`06-project-db#3-#5,#12,#14` |
| LIB-05 | P0 | `project-e2e`:project.create/open/restart.persist；`host-e2e`:sqlite.project_migration；`06-project-db#3,#13,#14`；`02-sqlite-repositories#1-#5`；V2238A P0-arm64 建项 v13/55 表 integrity ok |
| MOD-02 | P0 | `host/llm` 35/35 错误映射（P2-6a）；`generation-e2e`:llm.connect(200/401)；`settings-mobile#3` |
| MOD-05 | P0 | `host/llm` 35/35 四协议流式/取消/错误映射；`generation-e2e`:generation.complete/cancel/errors（mock SSE 12 片 342 字/取消 0 新事件/恢复候选） |
| SET-01 | P1 | `upstream-e2e`:settings.appearance_dark_light；`settings-mobile#5`；`mobile-library#9`/`mobile-blueprint#5`/`mobile-editor-components#2/#3/#9` 深色 |
| CHAR-01 | P0 | `mobile-architecture×12(#7-#12)`；`project-e2e`:db.character；`06-project-db#7` |
| BLUE-01 | P0 | `mobile-blueprint×6(#1/#3/#5/#6)`；`upstream-e2e`:workspace.blueprint_chapter；`project-e2e`:db.blueprint；`06-project-db#6`；V2238A P0 补测三 蓝图 1/100 保存 |
| THREAD-01 | P0 | `mobile-plot×6(#1-#6)`；`project-e2e`:db.misc(narrative-thread-list) |
| WRITE-01 | P0 | `mobile-stage-nav×6`+Node 11；`stage-shell-mobile×5`；`mobile-chapter-editor#1`；`mobile-chapter-flow#7`（隐藏桌面标签条）；`upstream-e2e`:workspace.manuscript_chapter |
| KB-01 | P0 | `saf-e2e`:dialog.select_knowledge_files.single/multi、real_ui.knowledge_import；`kb-e2e`:kb.no_embedding/kb.semantic/kb.clear；`mobile-tools#1/#2`；`08-kb#3/#8` |
| KB-03 | P0 | `kb-e2e` 10/10（embed.config/backfill/semantic/generation.prepare/restart/kb.clear）；`host/knowledge` 40；`08-kb#3-#8` |
| KB-05 | P1 | `host/knowledge 02-vector-search#4`（rerank 重排/失败回退/HTTP client） |
| KB-06 | P0 | `kb-e2e`:kb.no_embedding；`host/knowledge 04-fts-fallback` 7 条（中文拆词、rank 与上游逐行参考一致）；`08-kb#3` |
| KB-07 | P0 | `host/knowledge 03-filters-timeline` 5 条（beforeChapter N 排除 ≥N 定稿）；`08-kb#4`；`kb-e2e`:generation.prepare |
| IMP-01 | P0 | `saf-e2e`:dialog.select_novel_files.single_txt/multi_txt_epub；`host/import` 29（EPUB/TXT 与上游 oracle 逐字对照/GB18030/坏 zip/DRM）；`mobile-tools#6-#8` |
| DATA-02 | P0 | `archive-e2e`:archive.export_real_saf/restore_real_saf/cancel_dialog；`host/archive` 39（含真实桌面 .ainovel schema 7/8/11→13）；`10-p2-12#4` |
| DATA-03 | P1 | `webdav-e2e` 11/11（凭据 pkks1: 密文/绑定/备份/列表/恢复副本/取消/清凭据/真实 UI 面板）；`host/webdav` 44；`10-p2-12#5` |
| DATA-06 | P0 | `host/sqlite` 65（5 份 legacy SQL 夹具指纹 + 真实迁移链→v13 + differential）；`host-e2e`:sqlite.project_migration；`host/archive 04-upstream-fixtures`；V2238A P0 迁移 |
| UI-01 | P1 | `upstream-e2e`:settings.appearance_dark_light；`mobile-library#9`、`mobile-blueprint#5`、`mobile-editor-components#2/#3/#9`；tokens 检查 |
| DC-03 | P0 | `host/sqlite` 65/65（WAL/FK/事务嵌套/错误码/JSON/STRICT/RETURNING/backup/busy/differential）；`host-e2e`:sqlite.project_migration；V2238A SQLite 3.50.3 |
| DC-04 | P1 | `host/sqlite 02#3`（中文/emoji/生僻字）；V2238A Keystore 中文+emoji+𠮷𠀀 SHA 一致；`host-e2e`:bridge.big1mb；`saf-e2e`:fixtures.push_verify 中文名 |
| REL-03 | P0 | P1-9：3 个 `.so` `p_align=0x4000` + `zipalign -c -P 16` + V2 签名；V2238A Android 15（4K 内核）安装运行（真实 16KB 内核未覆盖） |

### 3.4 未实现 / 仅实现未测 / 豁免清单

**未实现（4）**

| ID | 优先级 | 事实与依据 |
| --- | --- | --- |
| LIB-04 | P1 | `MobileLibrary.tsx`/`MobileWorkMenuSheet.tsx` 无删除作品入口（仅桌面 `StageLibrary.tsx` 顶栏菜单有）；宿主 `project:delete` 已由 `project-e2e:project.switch` 验证；上游 workMenu 无删除/重命名/概览项（D3-4i 未自造） |
| SET-05 | P2 | `host/entry` 把 `usage-stats:*` 降级为 `{state:'unavailable'}`，Android 关于页不渲染该行；需产品/合规拍板「启用真实遥测」或「保持隐藏+书面豁免」 |
| SYS-03 | P1 | `network_security_config`：release `base-config cleartextTrafficPermitted=false`、debug 仅 `127.0.0.1/localhost/::1`；**私有网段（192.168/10.x）未放行**→局域网 Ollama 明文不可用；宿主无 fetch/URL 策略（P4-11 M-05 未修） |
| REL-06 | P0 | 仅 MEmu（Android 9 x86_64）+ V2238A（Android 15 arm64）；无 Android 10–14/16、低端 4GB、平板 |

**仅实现未测（2）**

| ID | 优先级 | 事实 |
| --- | --- | --- |
| LIB-06 | P2 | `dialog:select-legacy-project` 已接 SAF（host-runtime L1005/L1425）+ 上游 `legacy-project-copy-import` + 空书房「导入旧项目副本」入口（`mobile-library#5` 仅断言入口）；无 e2e，host 测试未点名 legacy copy |
| SYS-07 | P2 | Vite hash 资产 + 无 Service Worker；无覆盖安装旧→新/降级拒绝实测（且当前版本号占位 1.0/1，无正式旧/新包） |

**豁免（119 条内 0 条；清单外豁免与「已实现待联调」事项）**

- `mcp:*` **9 条通道豁免**（`mcp:load-config/connect/disconnect/disconnect-all/list-tools/list-resources/call-tool/get-servers-status/get-config-path`）：无上游 UI 调用；UI-05 规范明确设置不出现 MCP；`call-tool` 与「不执行脚本/工具调用」方向冲突；P2-12 不接，宿主通道 305 生产不含 `mcp:*`。
- **G-12 数据与存储（09 G-12）**：D3-4m 页面 + P2-13 4 条生产通道已落地（`storage:get-usage/clear-cache/get-data-version`、`app:get-info`；`storage-e2e` 6/6、`mobile-data-storage` 6/6 mock）→ 状态「已实现，**待真机/真实通道联调**」（写入 SET-03/SET-04/UI-05/SYS-01 行备注）。
- **A-01 启动/恢复页版本门**：`MobileStartup.tsx` 版本门面板已有（`mobile-startup#4` mock）；**宿主 `startup:get-state` 未注入 `versionGate`**（grep 0 命中）→ SYS-06 仅部分覆盖。
- **根运行页全作品列表**：`MobileRootRun` 复用 `RunSheet root`，`projectRuns(..., undefined)` 为空→仅空态/全局日志/诊断；有作品时底栏运行仍进工作区侧页（F-01 部分）。
- **E-03 三分段导出/备份页**：未做 09 的「导出/本机备份/WebDAV」三分段独立页；ExportDialog 全屏 + ProjectBackupPanel CSS 适配 + 宿主 5+8 通道已通。
- **横屏 + 键盘 92px**：V2238A 实测横屏 771×322 + 键盘编辑区仅 92px（体验点未优化）；平板 ≥600dp 未测。
- **通知路由渲染层未接**（P2-13 §10.1/10.2）：`window:notify-stage` 仅 `{title,body}`，route 由标题推断；渲染层未订阅 `notification:action` 做 `navigate(route)`/`cancelWorkflow(runId)`；停止动作宿主只记录不取消；真实 UI 生成完成出通知未串跑。
- **原生通知设置跳转缺失**：`PagekinPlatformPlugin.java` 只有 `ensureNotificationPermission/getNotificationStatus/showStageNotification/...`，无 `openNotificationSettings/openAppSettings/openSystemSettings` → NotificationPermissionRow 的 `去开启` 按钮永不出现在真机（仅引导文案 + 重新检查）。
- **模型 API Key 明文**（P4-11 M-06）：仅 WebDAV 凭据 `pkks1:` 走 Keystore；`models.json` 中 API Key 明文；主密钥一次性文件直传已修（P2-12 T3）。
- **关于页版本/文案**：`AboutSection.tsx` 仍显示 `__APP_VERSION__`（1.5.6）而非 Android versionName（1.0/1 在 G-12 页），文案「作品都存在你的电脑上」为桌面口径（D3-4n 许可页可能顺带改，快照时仅落盘 AboutLegal.tsx）。
- **已部署 dist 滞后**：`app/www/assets` 09:18（`index-BR9NgcwP.js`）无 D3-4i–4n；D3-4i 作品菜单/统计、D3-4j 对话框/角色导入/生成蓝图/批量、D3-4k 定稿/影响清单/回收站/目录/版本、D3-4l 启动/版本历史/蓝图建议/更新 BottomSheet、D3-4m G-12/通知权限行均仅源码+browser 测试。
- **既有非阻塞失败**：`CharacterCardImportButton.browser` 2 条、`later-blueprint-check.browser` 5 条、`survey-link-missing` 1、`annotation-revision-history` 1 等 `vi.mock` 环境失败（各 D3 记录归因）；`check-i18n-coverage` 既有 6 处 plural 告警；无一次全量 `pnpm test`/`lint`/桌面 Electron 真窗口回归。

### 3.5 其他值得写进走查记录的静态观察

- `host/entry` 静态 `test()` 85 个 vs P2-13 记录 83/83（差 2 可能为辅助/嵌套 test）；`host/entry/test/06` 标题仍写「294 channels」、`07`/`08` 标题亦为 294 旧文案（断言已更新到 328？P2-13 记录 83/83 通过，属标题陈旧）。
- `archive-e2e.js` 结果 JSON `tests` 只列 6 条 + `logcat.health`，P2-12 记录称 8/8（可能 2 条在 test 内复合或未列入 `tests`）。
- `upstream-e2e.js` 的 `EXPECTED` 已更新为 328 通道；设置步骤仍只遍历 9 页（第 10 页「数据与存储」未加入）。
- `webdav-e2e.log`（12:31 运行）头部仍写「323 通道（301 上游 + 22 host）」；最新结果文件 meta 未更新到 13:26–13:29 回归（见 §2.2 注）。
- 119 条中的「数据/文件」类别的真实文件链已大幅前移：SAF 5 类通道（P2-11）、archive/cloud-backup/update 19 条（P2-12）、storage/app-info 4 条（P2-13）均已注册并有设备通道级或真实 SAF e2e；剩余缺口主要是「React 移动 UI 点击 → 通道 → 回写」的整链断言。

---

## 4. 建议走查批次（摘要，完整计划见 `walkthrough\batches.md`）

| 批次 | 主题 | 设备 | 条数 | P0/P1/P2 | 预计耗时 | 核心预置 | 复用脚本 | 新增脚本（建议） |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| **B1** | 新 UI 部署回归 + 书房/设置/模型/架构/角色 + 知识库前半 | MEmu（SYS-03/06 移 V2238A） | 40 | 17/18/5 | 5–6 h | 新 dist 包；2 部作品夹具；mock LLM（200/401/429）+ /v1/models；KB 夹具；旧 .vela 目录 | `host-e2e`、`project-e2e`、`upstream-e2e`(扩展)、`kb-e2e`、`saf-e2e`、`generation-e2e`、`storage-e2e` | `mobile-parity-settings-e2e.js`、`parity-char-timeline-e2e.js` |
| **B2** | 写作闭环：蓝图→伏笔→写/审/修/定稿→后处理→运行→返回保护 | MEmu 为主（SYS-04 加 V2238A 手势） | 39 | 18/15/6 | 10–12 h | 1 部 5 章作品（架构 4/4、角色/线索/定稿/草稿/回收站/版本）；mock LLM 慢流（审稿意见/修稿差异/后处理失败/批量 2 章） | `generation-e2e` mock 复用、`platform-prod-e2e`、`host-e2e` 返回/关闭守卫、`arm64\tools\q\cm_*` 片段 | **`mobile-writing-e2e.js`**（★）、`parity-write-extras-e2e.js`、`host/entry/test/12-parity-gaps.test.mjs` |
| **B3** | 知识库后半/导入/导出备份/WebDAV/Skills/系统体验/数据兼容/发布合规 | V2238A 为主 + MEmu 配合 | 40 | 21/14/5 | 10–12 h + 外部另计 | 正式签名旧/新包；V2238A SAF 夹具；mock embedding/rerank/WebDAV/update feed；50+ 章桌面归档；恶意/正常 SKILL；外接键盘 | `saf-e2e`、`archive-e2e`、`webdav-e2e`、`update-channel-e2e`、`notify-e2e`、`storage-e2e`、`update-e2e`、`arm64\tools\cdp.mjs`+`q\*` | `parity-export-ui-e2e.js`、`parity-backup-archive-ui-e2e.js`、`parity-notify-device-e2e.js`、`parity-device-matrix-e2e.js`、`parity-lifecycle-chaos-e2e.js`、`parity-update-release-e2e.js`、`perf/device-run.mjs` |

**特别覆盖（任务点名）落位**：D3-4j 对话框/角色导入/生成蓝图/批量 → B1 ARCH-04、B2 BLUE-02/06/07、CHAR-06；D3-4k 定稿/影响清单/回收站/目录/版本 → B2 WRITE-08/11/14/17；D3-4l 启动/版本历史/后续建议/更新 → B1 SET-04/UI-05、B2 WRITE-12/13；D3-4m G-12 页/通知权限行 → B1 SET-03、B3 SYS-01；D3-4n（查找选项/批注抽屉/许可页）→ B2 WRITE-09/10、B3 REL-04/05；F-02 通知 → B2 RUN-04/B3 POST-03+SYS-01（`notify-e2e` 8/8 + 真机补测）；H-03 更新提示 → B1 SET-04（`update-channel-e2e:real_ui.about_update_check` + `mobile-updates` 6 条）；F-02/通知权限行/中文 IME/1.6× 字号/横竖屏/三语 → B3 V2238A 专项（`parity-notify-device-e2e.js`、`parity-device-matrix-e2e.js`）。

**统一前置（必须）**：① 重新 `vite build` → `deploy-upstream-www.mjs` → 同步 `assets\public` → 重打 debug 包 → 安装 MEmu；② 推夹具到 `/sdcard/Download`；③ 起 mock LLM/embedding/rerank/WebDAV/update feed + `adb reverse`；④ V2238A 通知权限每轮前 `pm revoke` 或在全新安装上测。

---

## 5. 局限与坑

1. **静态编制，未实机执行**：未启动模拟器/真机、未 adb 设备操作、未构建/安装、未重跑测试、未联网；所有通过数/时间引用现有记录与 `build-output\*-results.json`。
2. **并行改动时效**：快照 13:40；P2-13 报告 13:36 落盘（`notify-e2e` 8/8、`storage-e2e` 6/6、83/83、70 checks、328 通道、APK 388,501,307 B）；D3-4n 13:32–13:39 仍在写 `MobileFindReplacePanel.tsx`/`CodeMirrorEditor.tsx`/`mobile-polish.css`/`AboutLegal.tsx`/`AboutSection.tsx`/2 个新测试；`进度看板.md` 13:37 更新。之后的状态变化未纳入（见开头「快照后可能变更的条目」1–4）。
3. **browser `it()` 数为静态正则计数**：`it.each`/条件 skip/辅助 `test(` 可能造成 ±1–2 差异；host/entry 静态 85 vs 记录 83 即一例。
4. **状态判定含人工判断**：`自动覆盖` vs `部分覆盖` 的边界按 §3.1 口径；同一证据较多时偏向 `部分覆盖`（保守），因此「部分覆盖 91」是保守上界，不会漏掉需要走查的项。
5. **e2e 覆盖为「脚本步骤断言」级**：`notify-e2e` 的 `click.hot_route` 只证明 WebView 收到 `notification:action` + 宿主 diagnostics 记录 click，不代表上游 UI 已导航；`saf-e2e` 的 UI 步只覆盖知识库导入；`upstream-e2e` 是 09:18 旧 dist。
6. **没有 git 元数据**：仓库无 `.git`，只能以 mtime/记录判断改动，无法出 diff；不排除快照后文件继续变化。
7. **设备资源约束**：MEmu 被 P2-13/主 Agent 使用、V2238A 主 Agent 在用、V2520A 用户在用；本编制未占用任何设备；执行 B3 前需主 Agent 排期（B1/B2 需独占 MEmu 约 1.5–2 天，B3 需 V2238A 约 1.5–2 天 + 正式包/桌面/额外设备）。

---

## 6. 产物清单

- `安卓移植\验收\walkthrough\parity-119.csv`（119 行 × 11 列，UTF-8 BOM）
- `安卓移植\验收\walkthrough\parity-119.json`（机器可读，含 `走查批次`/`批次设备`）
- `安卓移植\验收\walkthrough\batches.md`（3 批设备走查计划 + 复用/新增脚本索引 + 统一前置）
- `安卓移植\验收\walkthrough\README.md`（清单使用说明、字段/记法/状态口径）
- `安卓移植\验收\P4-14_Parity走查清单_记录.md`（本报告）
- 临时生成脚本（不在项目内）：`D:\Temp\opencode\p414_*.js`（CSV/JSON/批次构建与校验）
