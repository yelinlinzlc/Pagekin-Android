# P4-14 Parity 119 走查清单 · 使用说明

> 快照：**2026-12-18 13:40（+08:00）**（只读编制；未实机执行、未改任何源码/配置/测试/已有文档）。
> 来源口径：`安卓移植/04_功能对齐验收清单.md` v1.0（基准 Pagekin v1.5.6 / commit `0297b2c`）的 **16 模块 119 条**，与 `03_安卓全量移植主计划.md` P4-3「功能 parity 走查（3 轮，对照 04 清单 119 项逐项签署）」及验收标准「119 条中 P0 100% 通过；P1 100% 通过或书面豁免；P2 完成或有明确排期」同一口径。
> 并行改动提示：编制期间 **P2-13**（13:36 落盘完成）与 **D3-4n**（13:32–13:38 陆续落盘 `MobileFindReplacePanel.tsx`/`CodeMirrorEditor.tsx`/`mobile-polish.css`/`AboutLegal.tsx`/`AboutSection.tsx` 与 2 个新 browser 测试，报告与最终测试未出）仍在写入；`app/www/assets` 仍是 09:18 构建（D3-4i–4n 未进包）。执行前请重核受影响行（见报告 §2）。

## 1. 文件清单

| 文件 | 说明 |
| --- | --- |
| `parity-119.csv` | 119 条主清单（UTF-8 带 BOM，Excel 可直接打开；RFC 4180 引号转义）；列见 §2 |
| `parity-119.json` | 同内容机器可读版（无 BOM），额外含 `走查批次`（B1/B2/B3）与 `批次设备` 两个字段，便于筛选/生成看板 |
| `batches.md` | 3 批设备走查计划：每批设备/耗时/预置/复用脚本/新增脚本/条目表；统一前置（重新部署上游 dist 等） |
| `README.md` | 本文件 |

配套报告：`安卓移植/验收/P4-14_Parity走查清单_记录.md`（结论先行、统计、P0 未覆盖 Top 20、口径与局限）。

## 2. `parity-119.csv` 字段解释

| 列 | 含义 | 取值/记法 |
| --- | --- | --- |
| `ID` | 04 清单原始编号 | `LIB-01` … `REL-07`（16 模块，原编号不改） |
| `类别` | 04 清单模块 | `A 书房与作品管理`、`B 模型与设置`、…、`P 发布与合规` |
| `功能/场景` | 04 清单「功能与行为要求」的简写 | 保留验收硬指标（如 CHAR-04 专项、KB-08 ≥95%） |
| `优先级` | 04 清单原始优先级 | `P0`（56 条）/ `P1`（47 条）/ `P2`（16 条）；与 04 文档逐条核对 0 差异 |
| `上游桌面参照（页面/组件）` | 桌面参照物（Electron 渲染层/controller） | 上游 `src/components/**`、`electron/**` 或 09 规范页面编号（A-01…H-06） |
| `安卓实现位置（组件/CSS/通道）` | 安卓侧实现落点 | 上游移动组件/样式（`src/components/mobile/*`、`src/styles/mobile*.css`）、宿主 `host/**`、应用 `app/**`、通道名 |
| `现有自动化覆盖（…）` | 现有自动化证据（**引用现有记录/结果文件，不是本次重跑**） | 记法见 §3 |
| `当前状态` | 静态判定（口径见 §4） | `自动覆盖` / `部分覆盖` / `仅实现未测` / `未实现` / `豁免` |
| `建议走查方式` | 该条建议的执行载体（§5） | `MEmu 自动 CDP` / `V2238A 真机` / `MEmu + V2238A` / `仅单测` / `无需` / `真机矩阵（其他设备）` |
| `走查步骤要点` | 可执行、简短的设备/单测步骤（含预置数据与预期） | 编号/箭头串联；细节预置见 `batches.md` |
| `备注/风险` | 已知缺口、与 09/04 差异、并行改动影响 | 以快照 13:40 为准 |

### 2.1 `parity-119.json`

`{ generatedAt, source, count: 119, items: [ { 11 个中文字段同 CSV, "走查批次": "B1|B2|B3", "批次设备": "..." } ] }`。

## 3. 自动化覆盖记法（`现有自动化覆盖` 列）

- `B <file>×N(#a/#b)`：移动相关 browser 测试文件（`src/**/__tests__/<file>.browser.tsx`），静态 `it()` 条数 **N**，`#n` 为该文件内第 n 条 `it()`（按文件出现顺序，1 起）。快照共 **28 个相关 browser 文件、177 条 `it()`**（26 个 `mobile*` + `notification-permission` + 桌面回归类 `stage-shell-mobile` 等；`mobile-later-blueprint`/`mobile-history`/`mobile-startup`/`mobile-updates`/`mobile-trash`/`mobile-chapter-flow` 等 D3-4k/4l 新增）。**未计入** D3-4n 13:37–13:39 新落盘的 `mobile-annotation-polish.browser.tsx`、`mobile-find-options.browser.tsx`（条数/结果未定）。`Node` 另有 `MobileStageNav.test.tsx` 11 条 + `editor/mobile/__tests__/*` 29 条（=40，D3-1/5）。
- `E <script>:<step>[,<step>]`：设备端 e2e 脚本（`安卓移植/app/tools/*.js`）的 step 名（脚本内 `step('...')` 第一参数，非行号）。脚本列表与步骤名见 `batches.md` §4。
- `H <test-file>#n`：`host/entry/test/` 本地 `node --test` 第 n 条 `test()`；`H host/<包> N`：独立宿主包测试数（`host/sqlite` 65、`host/knowledge` 40、`host/archive` 39、`host/webdav` 44、`host/import` 29、`host/llm` 35/35 引自 P2-6a 记录）。
  - 简写：`01-runtime`=01-runtime-protocol、`02-sqlite-repo`=02-sqlite-repositories、`03-events`=03-events-dialogs-close、`04-bundle`=04-bundle-artifact、`05-blocked`=05-blocked-startup、`06-project-db`=06-project-db-lifecycle、`07-generation`=07-generation-runtime、`08-kb`=08-kb-integration、`09-saf`=09-saf-bridge、`10-p2-12`=10-p2-12、`11-p2-13`=11-p2-13。
- `G up`/`上游`：仅上游桌面测试（`src/**/__tests__/*.test.ts(x)`），未在安卓宿主重跑。
- 数字为**静态计数/现有记录引用**；P2-13 记录：`host/entry` 83/83、smoke 70 checks、328 通道（305 生产/上游 + 23 `host:*`）；app 结果 JSON 快照最近时间见 `batches.md` §4。

## 4. `当前状态` 判定口径

| 状态 | 定义 | 数量 | 说明 |
| --- | --- | ---: | --- |
| `自动覆盖` | 该条**核心验收行为**在现有自动化（browser 交互 / host 行为单测 / 设备 e2e）中有通过断言，且跨层关键路径无空白；设备走查以抽检/回归为主 | **22** | 例：LIB-03/05、MOD-02/05、CHAR-01、BLUE-01、THREAD-01、WRITE-01、KB-01/03/05/06/07、IMP-01、DATA-02/03/06、DC-03/04、REL-03、UI-01、SET-01 |
| `部分覆盖` | 有实现且有自动化，但只覆盖一层（如仅 browser mock 或仅宿主 API）或只覆盖部分分支；**关键路径必须设备走查** | **91** | 绝大多数条目：D3 页面有 browser mock 但缺宿主/设备 e2e；或宿主 API 有 e2e 但 UI 未联跑 |
| `仅实现未测` | 源码有实现/入口/接线，但无对应自动化断言（或仅上游桌面测试） | **2** | LIB-06 旧项目导入、SYS-07 更新后缓存/资源无残留 |
| `未实现` | 源码缺口 / 宿主未提供 / 平台降级隐藏 / 移动无入口 | **4** | LIB-04 删除作品（移动无入口）、SET-05 参与改进计划（宿主降级隐藏）、SYS-03 局域网 Ollama 明文策略、REL-06 设备矩阵 |
| `豁免` | 按规范/产品决定不做 | **0** | 119 条内无豁免；`mcp:*` 9 通道豁免在 119 条之外（影响 UI-05/G-06，见报告 §3.4） |
| 合计 | | **119** | P0 56 / P1 47 / P2 16 |

> 判定基于 13:40 快照的源码/记录/结果文件；D3-4n 与正式 release 构建落地后，WRITE-09、WRITE-10、SET-04、REL-01、REL-04、REL-05、UI-05 等行可能上调。

## 5. `建议走查方式` 取值

| 取值 | 含义 |
| --- | --- |
| `MEmu 自动 CDP` | 在 MEmu（Android 9 / x86_64 / 480×830 / WebView 104）用 CDP 脚本自动走查（`127.0.0.1:21503`，脚本带 `-s`） |
| `V2238A 真机` | 需 V2238A（Android 15/API 35/arm64/WebView 126）验证：SAF DocumentsUI、POST_NOTIFICATIONS 真实弹窗、IME、旋转/字号/多语言、真实 WebDAV、正式签名包 |
| `MEmu + V2238A` | 两层都要：MEmu 走主流程/回归，V2238A 补平台特有分支 |
| `仅单测` | 数据层/宿主语义/静态检查足够（e2e 已覆盖或无需 UI），MEmu 仅抽测 |
| `无需` | 不消耗设备：待产品拍板（SET-05）或外部发版流程（REL-02） |
| `真机矩阵（其他设备）` | 需 V2238A/MEmu 之外的 Android 10–14/16、低端/平板设备（REL-06） |

## 6. 使用流程

1. **先读报告** `../P4-14_Parity走查清单_记录.md` §2 快照限制 → 完成 `batches.md` §0.1 统一前置（**重新构建/部署上游 dist** 是 B1 新 UI 条目的硬前置）。
2. 按 `batches.md` 的 B1 → B2 → B3 顺序执行；每批按条目表的 ID 打开 CSV 对应行读「走查步骤要点」与「备注/风险」。
3. 执行时建议在副本/看板中回填 5 列：`实际结果（通过/不通过/差异/跳过）`、`设备与包（SHA/版本）`、`时间`、`证据（results JSON/截图/日志路径）`、`缺陷 ID/差异说明`；原清单保持只读基线。
4. 每条通过标准 = 该行「走查步骤要点」全部断言成立且步骤中列出的已知差异已写入备注；不通过按 S0–S3 分诊（参照 03 主计划 P4-3）。
5. 完成后签署：P0 100% 通过；P1 全部通过或书面豁免；P2 完成或有排期（04 清单规则）。

## 7. 维护与更新规则

- 每次合并上游或 CI 通道契约守卫提示新增通道/功能（04 清单文末要求）时追加条目并重编 119 基线。
- D3-4n 完成、上游 dist 重新部署、正式签名 release 构建、`prepare-release` 实跑、桌面 v1.5.6 双向归档验证、设备矩阵补充后，更新对应行的 `现有自动化覆盖`/`当前状态`/`备注/风险`（重点：WRITE-09、WRITE-10、SET-04、UI-05、REL-01、REL-04、REL-05、REL-06、DC-01、DC-02、KB-08、CHAR-04）。
- 重新生成 CSV/JSON：编制脚本存于 `D:\Temp\opencode\p414_build_csv.js`（+ `p414_rows1..3.js`、`p414_batches.js`、`p414_batches_md.js`），修改行数据后按序执行即可（写出 `parity-119.csv` → `parity-119.json` → 批次字段 → `batches.md` 条目表）。

## 8. 局限

- **静态编制，未实机执行**：未启动 MEmu/V2238A、未调用 adb 设备、未构建/安装/重跑测试；所有通过数与时间为**引用现有记录/结果文件**。
- **并行改动**：D3-4n（批注抽屉/查找选项/许可页/跟随系统）与正式 release 构建在编制期间进行；快照后个别条目会滞后（报告 §2 列明）。
- **测试数为静态 `it()` 计数**：可能与实际运行条数差 1–2（如 `it.each`、skip、嵌套 helper）；`host/entry` 静态 `test()` 计 85 而 P2-13 记录 83/83。
- **e2e 覆盖为「脚本文本/步骤断言」级**：`notify-e2e` 验证到 WebView 收到 `notification:action` 事件，不等同于上游 UI 已导航到对应页面（P2-13 §10 已注明）。
