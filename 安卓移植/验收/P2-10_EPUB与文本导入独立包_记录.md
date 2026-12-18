# 书童 Pagekin · P2-10 EPUB/TXT/MD 解析与拆章独立包验收记录（`@pagekin/host-import`）

> **结论：完成（本机 Node v26.13.0 全绿）。** 在 `01_项目\Pagekin\安卓移植\host\import\` 新建独立 TS/ESM 工程，用 esbuild 把**上游真实解析代码**（`electron\services\epub-extraction-service.ts`、`src\shared\draft-units.ts`）只读打包，加上自写的编码探测 / 拆章扩展 / 元数据·目录·封面 / 预检 / 失败诊断层，产出单文件 ESM `dist\pagekin-import.mjs`（**133,373 B / 130.2 KiB**，SHA-256 `8aee227efbdf7fe62bd86639b262c59b063054ebe49de6609a19045a2b624acb`，16 个输入）。对外提供 `inspectFile` / `extractEpub` / `parsePlainText` / `splitChapters` 及标题/编码/字数工具。`node --test test/` **26 通过 / 0 失败**（3 个文件，110.74 ms）；`tsc --noEmit` **0 错误**；产物扫描 **27/27 PASS**（无静态 `electron` / `yauzl` / `better-sqlite3` / `@lancedb` / `apache-arrow` 残留，剩余 import 只有 `node:` 内置模块）。上游对比 oracle（`artifacts\upstream-epub-extraction.mjs`）与逐字复制的上游切章 Oracle 双重校验了核心行为一致性。未接 `host\entry`（本批仅解析层）、未上模拟器/设备；`gb18030` 依赖运行时 full-ICU `TextDecoder`，设备侧待下一批接入时实测（见 §9）。
>
> - 工程目录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\import\`
> - 本记录：`D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\验收\P2-10_EPUB与文本导入独立包_记录.md`
> - 记录日期：2026-12-18
> - 运行时基线：目标 Node **24.5.0**（Android 宿主）；本机实测 **v26.13.0** / esbuild **0.28.2** / TypeScript **6.0.3（lock 解析）** / `yauzl@2.10.0`（纯 JS，依赖 `buffer-crc32@0.2.13` / `fd-slicer@1.1.0` / `pend@1.2.0`）
> - 只读复用：上游 `electron\services\epub-extraction-service.ts`、`src\shared\draft-units.ts`、`electron\controllers\import-controller.ts`（逻辑参考）、`electron\services\__tests__\epub-test-fixture.ts`（格式参考）；**未改动** `host\entry\`、`app\`、`host\archive\`、`host\knowledge\`、`host\sqlite\`、`host\electron-shim\`、`poc\`、上游 `src\` / `electron\` 及任何已有文件

---

## 1. 关键数字

| 维度 | 结果 |
| --- | --- |
| 自动化测试 | **26 通过 / 0 失败**（`node --test test/`：`01-epub` 10 + `02-text-split` 9 + `03-inspect-bundle` 7；最新一轮 110.74 ms；`artifacts\test-run.txt`） |
| 类型检查 | `tsc --noEmit -p tsconfig.json` **exit 0**（`artifacts\typecheck.txt` 0 B） |
| 打包产物 | `dist\pagekin-import.mjs` **133,373 B（130.2 KiB）**，SHA-256 `8aee227efbdf7fe62bd86639b262c59b063054ebe49de6609a19045a2b624acb` |
| 打包输入（metafile） | **16** = 上游 `electron/` **1**（`epub-extraction-service.ts`）+ 上游 `src/` **1**（`draft-units.ts`）+ 本工程 `src/` **10** + `node_modules` **4**（yauzl / buffer-crc32 / fd-slicer / pend）；`electron` alias 已配置但本依赖图未触达（0 输入） |
| 上游对比 oracle | `artifacts\upstream-epub-extraction.mjs` **61,215 B**（5 输入：上游 `epub-extraction-service.ts` + yauzl 链），供测试直接调用 `extractEpubChapters` 做逐字对比 |
| 产物/残留扫描 | **27/27 PASS**（`scripts\scan-bundle.mjs`，`artifacts\scan-report.txt`）：静态 `electron`/`yauzl`/`better-sqlite3`/`@lancedb`/`apache-arrow` import 全 0，`require("electron")`/`require("yauzl")` 0，剩余 import 仅 `node:` 内置；`createRequire` banner 在 |
| 合成基准（本机 Node 26.13，3 轮中位数，`artifacts\bench.json`） | EPUB 夹具 **60,514 B / 120 章 / 48,096 字 / 165,936 内容字节**：`extractEpub` **18.38 ms**（min 17.67 / max 33.86，首轮含 JIT）、raw 对照 15.46 ms、`inspectFile` 15.16 ms、上游 `extractEpubChapters` 13.92 ms；TXT 夹具 **212,135 B / 200 章 / 60,552 字**：`parsePlainText(string)` 3.30 ms、`(buffer)` 3.01 ms、`inspectFile` 2.86 ms |
| 依赖安装 | `npm.cmd install --offline --no-audit --no-fund`（本机 npm 缓存，10 包，不联网）：运行时 `yauzl@^2.10.0`；dev `esbuild@^0.28.2`、`typescript@^6.0.2`（lock 6.0.3）、`@types/node@^24.19.5`、`@types/yauzl@^2.10.3` |
| 真实 `.epub` 夹具 | 仓库搜索（排除 `node_modules`）`*.epub` **0 个**；全部样本程序化生成（ZIP 构造器自写，支持 stored + deflate），另用打包的上游 `extractEpubChapters` 作真实对照 |

---

## 2. 交付物（`安卓移植\host\import\`）

| 路径 | 说明 |
| --- | --- |
| `package.json` / `package-lock.json` | `@pagekin/host-import` v0.1.0，`type: module`；脚本 `build` / `scan` / `typecheck` / `test` / `bench`；无 BOM UTF-8 |
| `tsconfig.json` | ES2022 / ESNext / Bundler，`strict`，`noEmit`，`electron → ../electron-shim/dist/index.d.ts` |
| `src\index.ts` | 公共出口 + 上游 `extractEpubChapters` / `EpubExtractionError` / `EPUB_MAX_*` / `countDraftUnits` 再导出 |
| `src\errors.ts` | `ImportError`（`code` / `detail` / `message` / `cause`）、13 个错误码、`importErrorCode`、`describeImportError` |
| `src\limits.ts` | `DEFAULT_PARSE_LIMITS`、`resolveParseLimits`（校验正整数）；归档上限直接复用上游 `EPUB_MAX_ARCHIVE_ENTRIES/ENTRY_BYTES/EXTRACTED_BYTES` 常量 |
| `src\types.ts` | 全部公开 TS 类型（`ParsedChapter`、`EpubExtractionResult`、`PlainTextParseResult`、`FileInspection`、`ParseLimits` 等） |
| `src\input.ts` | `path`/`buffer` 加载与大小上限、`displayFileName`、`detectFormat`、`isZipMagic` |
| `src\encoding.ts` | BOM 探测、无 BOM UTF-16 NUL 启发、严格 UTF-8、GB18030 启发 + UTF-8 有损密度判别、有损兜底、强制编码；`decodeText` / `detectTextEncoding` |
| `src\entities.ts` | 基础 + 扩展 HTML 命名实体解码（`decodeResidualEntities`）、属性/元素正则读取、`markupToText`（解码后剥离 OPF 描述里的转义 HTML） |
| `src\split.ts` | 上游 controller 切章逻辑的独立移植 + 扩展：`splitChapters`、`hasChapterHeadings`、`isChapterHeading`、`extractChapterNumber`、`extractChapterTitle`、`chineseNumToArabic`、`duplicateChapterNumbers`、`normalizeNewlines`、`fileStem` |
| `src\text.ts` | `parsePlainText`（同步纯函数） |
| `src\epub.ts` | `extractEpub`：调用上游抽取 + 自写 ZIP 信息读取（元数据 / nav·NCX 目录 / 封面 / 失败诊断 / 内嵌标题拆分 / 扩展实体解码） |
| `src\inspect.ts` | `inspectFile`：统一预检，内容/文件错误返回 `ok:false + error`，不抛 |
| `scripts\build.mjs` | esbuild 打包主 bundle + 上游对比 oracle；写 `artifacts\build-meta.json` / `build-log.txt` |
| `scripts\scan-bundle.mjs` | 27 项检查，写 `artifacts\scan-report.txt` |
| `scripts\bench.mjs` | 120 章 EPUB + 200 章 TXT 基准，写 `artifacts\bench.json` |
| `test\helpers.mjs` | 独立 ZIP 写入器（stored + deflate、UTF-8 名、CRC32）、EPUB 夹具构件（`containerXml` / `opfXml` / `xhtml` / `utf16le` / `utf16be` / `buildStandardEpub` / `buildLargeEpub`） |
| `test\upstream-reference-split.mjs` | 逐字复制上游 `import-controller.ts` 纯切章逻辑作为 parity Oracle |
| `test\01-epub.test.mjs`（10） | EPUB 3 / 嵌套变体 / EPUB 2 NCX+封面 / 封面变体 / 错误分类 / DRM / 空书无章上限 / 单文档多章上限 / 路径输入 / 与上游 oracle 逐字对比 |
| `test\02-text-split.test.mjs`（9） | 标题与拆章全类型 / 标题识别与中文数字 / 上游切章 Oracle 对比 / 换行等价 / 整本无标题 / 空与仅标题 / 编码（BOM、UTF-16、GB18030、强制）/ 坏字节容错 / 限制与非法输入 |
| `test\03-inspect-bundle.test.mjs`（7） | `inspectFile` EPUB / 单文档多章 / TXT-MD / 失败封套 / 格式判定与路径 / API 面与 `ImportError` / bundle 元数据与残留 |
| `dist\pagekin-import.mjs` | 单文件 ESM 产物（133,373 B） |
| `artifacts\` | `build-meta.json`、`build-log.txt`、`scan-report.txt`、`scan-run.txt`、`test-run.txt`、`typecheck.txt`、`bench.json`、`bench-run.txt`、`upstream-epub-extraction.mjs` |
| `README.md` | 包说明、API、错误码、结构、命令、差异/遗留指引 |

---

## 3. 任务 1：上游链路与外部依赖盘点

### 3.1 上游模块

| 上游文件（行数） | 职责 | 外部依赖 | 现有测试 / 夹具 | 本包结论 |
| --- | --- | --- | --- | --- |
| `electron\services\epub-extraction-service.ts`（353） | 导出 `EPUB_MAX_ARCHIVE_ENTRIES=10000` / `EPUB_MAX_ENTRY_BYTES=32MB` / `EPUB_MAX_EXTRACTED_BYTES=128MB`、`EpubExtractionError`（`EPUB_DRM_UNSUPPORTED` / `EPUB_EXPANSION_LIMIT` / `EPUB_INVALID_ARCHIVE`）、`extractEpubChapters(buffer, overrides)`。`yauzl` 严格索引（UTF-8 名、zip-slip、重复名、加密条目 → DRM、条目/单条/累计上限）；`container.xml` → OPF manifest/spine → 过滤 `linear="no"` 与 `properties="nav"`；`encryption.xml` 仅放行 `idpf.org/2008/embedding` / Adobe RC 且目标为 manifest 字体；`readEntry` 严格 UTF-8（或 UTF-16 BOM / `<?` 嗅探）；`htmlToText` 去注释/script/style、块级标签转换行、保留段落、基础实体（`amp/apos/gt/lt/nbsp/quot` + 数字）；`extractDocumentTitle` 取首个 `h1-h6` 否则 `title` 否则文件名 | `node:path`、`node:stream`(类型)、`yauzl`（纯 JS） | `electron\services\__tests__\epub-extraction-service.test.ts`（10 个 `it`/`it.each`：EPUB2/3 spine 顺序、UTF-16、字体混淆、DRM、坏 zip/缺 container/zip-slip、条目/字节上限）；夹具 `epub-test-fixture.ts` 的 `storedZip()`（仅 stored） | **纯 Node，直接原样打包复用**；本包 `extractEpub` 内部以相同上限调用它作为章节抽取权威 |
| `electron\controllers\import-controller.ts`（587） | `dialog:select-novel-files`：Electron dialog + 安全文件授权 + 安全读（`readBytes`/`readText`）+ 解析 + `ImportInspectionStore` / `ImportRunRepository` 持久化。解析纯逻辑（**均未导出**）：`RE_CN_CHAPTER` / `RE_EN_CHAPTER` / `RE_MD_HEADING`（51–57 行）、`chineseNumToArabic`（127）、`extractChapterNumber`（154）、`isChapterHeading`（164）、`extractTitle`（169）、`sourceMediaType`（195）、`splitSingleFileContent`（201）、`hasChapterHeadings`（256）；EPUB 分支 481–506 行（`extractEpubChapters` 后若 `hasChapterHeadings(chapter.content)` 再 `splitSingleFileContent`，否则 `{number:index+1,title,content,wordCount}`）；TXT 分支 507–543 行（无标题整本：`number=extractChapterNumber(stem)||1`、`title=stem`）；原稿重复章号校验（末尾 `AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:n`）；参考导入用 `usedLocalNumbers/nextLocalNumber` 就地补号 | `electron`、DB、授权、inspection store、`crypto`、`fs`、`path` 等 | `electron\controllers\__tests__\import-controller-persistence.test.ts`（解析持久化/限额/仅标题/空文件）、`import-controller-secure-file.test.ts`（EPUB 单文档多章拆分、DRM/坏包文案、`GBK .txt → SECURE_FS_INVALID_TEXT`）、`import-controller-app-data-errno.test.ts`、`import-parsed-title-blueprint.test.ts`；`electron\services\__tests__\import-inspection-store.test.ts` | 不整包打包（依赖过重）；**纯切章逻辑独立移植到 `src/split.ts`**，核心语义与上游一致 + 扩展（见 §8）；上限与返回形状对齐 |
| `electron\services\import-inspection-store.ts` | 预检摘要：`PREVIEW_CHAPTER_LIMIT=8`、`MAX_IMPORT_CHAPTER_BYTES=16MB`、逐章 `contentFingerprint=sha256(content)`、`contentSize`、总字节上限 128MB | —（仅参考） | 同上 | 不打包；`previewLimit` 默认 8、`maxChapterBytes` 默认 16MB 与之一致；预检形状对齐 `ImportInspectionSummary` |
| `src\shared\import-limits.ts` | `MAX_IMPORT_CHAPTERS=5000`、`MAX_IMPORT_SOURCE_FILES=5000`、`MAX_IMPORT_TOTAL_BYTES=128MB` | 无 | — | 数值复刻进 `src\limits.ts`（`IMPORT_MAX_CHAPTERS` / `IMPORT_MAX_FILE_BYTES`） |
| `src\shared\import-run.ts` / `import-global-facts.ts` / `import-fill-empty.ts` / `import-generation.ts` | 导入运行/收据/预检/生成上下文类型与纯函数（阶段计划、checkpoint id 等），不参与文件解析 | 类型为主 | `import-run-orchestrator.test.ts` 等 | 不打包；仅对齐类型（`ImportChapterInput{number,title,content,contentFingerprint,contentSize}`、`ImportInspectionSummary`） |
| `src\shared\draft-units.ts` | `countDraftUnits(text)`（v3：NFC 后 Han 字数 + Unicode 词数 + 其他可见码点）、`DRAFT_UNIT_ALGORITHM_VERSION=3` | 仅类型 `i18n/types`、`writing-language` | 被多处间接覆盖 | **纯函数，原样打包复用**（`wordCount` 与上游 controller 完全同源） |
| `src\shared\chapter-number-title.ts` | `titleIsOwnChapterNumber(number, title)`（判断标题是否只是章号本身） | 无 | 无独立测试 | 与解析无直接关系，未打包（接入续写/重命名时可参考） |
| `src\services\workflows\commands\import-novel.command.ts`（855） | 导入后的 LLM 推演（全局设定 / 蓝图 / 角色卡增量修复），消费 `context.data.chapters: ImportedChapter[]`（`{number,title,content,wordCount}`），无拆章/编码逻辑 | LLM / workflow / IPC | `import-*.test.ts` 多份 | 不打包；本包输出可映射为 `ImportedChapter`（`content ← text`） |
| `electron\security\windows-safe-file-system.ts`（参考） | `readText` 仅 `TextDecoder('utf-8',{fatal:true})`，GBK 抛 `SECURE_FS_INVALID_TEXT`；`MAX_TEXT_BYTES=64MB`/次 | helper 可执行文件（Android 不适用） | `import-controller-secure-file.test.ts` 的 GBK 用例 | 不打包；本包 `decodeText` 补齐 BOM / UTF-16 / GB18030 / 坏字节容错，作为差异记录 |
| `electron\repositories\import-run-repository.ts`（2,826，只读来源相关） | `beginParsing` / `commitParsedSource` / `finalizeParsing` / `failParsedSource`；`sourceDisplay` 要求 `displayName/mediaType/size`；章节 `contentFingerprint`/`contentSize` 来自 controller | SQLite | 多份 | 不打包（无 DB）；接入步骤见 §6 |
| `electron\services\__tests__\epub-test-fixture.ts` | `storedZip(files)` 手写 stored ZIP | — | 被 `epub-extraction-service.test.ts` / `import-controller-secure-file.test.ts` 引用 | 参考其格式；本包测试自写 `test\helpers.mjs`（stored + deflate + 可配置变体） |

### 3.2 外部依赖结论

- **ZIP**：仅 `yauzl@2.10.0`（上游已用，纯 JS，3 个传递依赖 `buffer-crc32` / `fd-slicer` / `pend`）。esbuild 内联进单文件；其 `require('fs')` 由 banner `const require = createRequire(import.meta.url)` 承接（与 P2-5a/P2-8 同方案）。本包自写的信息读取也走同一个 pinned `yauzl` 副本。
- **XML / HTML 解析**：上游无 DOM 解析器，全部为正则 + 基础实体解码；本包沿用正则路线（`src\entities.ts`），不引入新依赖。ZIP 写入仅在测试 helper 中自写（`node:zlib.deflateRawSync`），无需 `yazl`/`archiver`/`jszip`。
- **编码**：不引入 `iconv-lite`（npm 缓存无此包、不联网）；用 Node 内置 `TextDecoder`（full-ICU 支持 `gb18030`/`gbk`/`big5`/`shift_jis`/`euc-kr`；本机 ICU 78.3 实测 `gb18030`、`gbk` 可用，`fatal` 对非法字节抛 `TypeError`）。本包额外实现了 BOM/UTF-16 启发/UTF-8 有损/GB18030 启发选优。
- **无 Electron / DB / LLM**：依赖图零 `electron`、零 `better-sqlite3`、零 `@lancedb`/`apache-arrow`（扫描确认）。

### 3.3 可复用 / 需适配 / 自写

| 分类 | 内容 |
| --- | --- |
| **直接打包复用（未改一行）** | `extractEpubChapters`、`EpubExtractionError`、`EPUB_MAX_*`（`electron/services/epub-extraction-service.ts`）；`countDraftUnits`（`src/shared/draft-units.ts`） |
| **移植适配（上游私有逻辑独立实现）** | 标题正则/中文数字/章号/标题/整段切章/`hasChapterHeadings`（`src/split.ts`）；整本无标题的标题与章号回退；EPUB 单文档内嵌标题拆分（controller 481–506 行等价）；`sourceMediaType` 规则（仅文档化，生成后交调用方） |
| **自写新增** | `src/encoding.ts`（编码探测/容错/强制）、`src/entities.ts`（扩展实体 + 标记文本提取）、`src/epub.ts` 信息层（元数据、EPUB3 nav + EPUB2 NCX 目录、封面 4 级解析、失败细分诊断、双 ZIP 读取）、`src/input.ts`（path/buffer 上限、格式判定）、`src/text.ts`、`src/inspect.ts`、`src/errors.ts`、`src\limits.ts` |

---

## 4. 任务 2：打包模块与替换

### 4.1 esbuild 配置（`scripts\build.mjs`）

- 入口：`src\index.ts` → `dist\pagekin-import.mjs`；另把上游 `electron\services\epub-extraction-service.ts` 单独打成 `artifacts\upstream-epub-extraction.mjs`（**仅测试对照用**，不进主包）。
- `platform: node`、`format: esm`、`target: node22`、`external: ['node:*']`、`treeShaking`、`keepNames`、`metafile`。
- **alias**：`yauzl → host\import\node_modules\yauzl\index.js`（pin 单副本）；`electron → host\electron-shim\dist\index.mjs`（已配置，但本依赖图不触达）；未 alias `better-sqlite3`（不需要）。
- **banner**：`import { createRequire as __pagekinImportCreateRequire } from 'node:module'; const require = __pagekinImportCreateRequire(import.meta.url);`
- 产物 meta：`artifacts\build-meta.json`（大小/SHA-256/输入分类/残留/对照 oracle 信息）、`artifacts\build-log.txt`。

### 4.2 打包输入（16）

| 分类 | 模块 |
| --- | --- |
| 上游 `electron/`（1） | `../../../electron/services/epub-extraction-service.ts` |
| 上游 `src/`（1） | `../../../src/shared/draft-units.ts` |
| 本工程 `src/`（10） | `encoding.ts`、`entities.ts`、`epub.ts`、`errors.ts`、`index.ts`、`input.ts`、`inspect.ts`、`limits.ts`、`split.ts`、`text.ts` |
| `node_modules`（4） | `yauzl/index.js`、`fd-slicer/index.js`、`buffer-crc32/index.js`、`pend/index.js` |
| `electron` shim | 0（alias 未触达） |

### 4.3 残留扫描（27/27 PASS）

- 静态 `electron` / `yauzl` / `buffer-crc32` / `fd-slicer` / `pend` / `better-sqlite3` / `@lancedb/lancedb` / `apache-arrow` import **全 0**；`require("electron")`、`require("yauzl")`、`import("electron")` 全 0；剩余 `from "..."` 仅 `node:` 内置；无开发机绝对路径泄漏。
- 主 bundle 字节 133,373 B ≤ 500 KB 断言（测试）；对照 oracle 61,215 B 存在且导出 `extractEpubChapters`。

---

## 5. 公开 API 与错误码

### 5.1 签名

```ts
inspectFile(options: {
  path?: string; buffer?: Buffer | Uint8Array; fileName?: string
  encoding?: string; splitEmbeddedHeadings?: boolean   // 默认 true
  limits?: Partial<ParseLimits>; previewTextLength?: number  // 默认 80
}): Promise<FileInspection>                              // 内容/文件错误不抛，返回 ok:false + error

extractEpub(options: {
  path?: string; buffer?: Buffer | Uint8Array; fileName?: string
  splitEmbeddedHeadings?: boolean   // 默认 true（等价 controller 单文档拆章）；false = 上游 extractEpubChapters 逐字 raw
  includeCover?: boolean            // 默认 true
  includeToc?: boolean              // 默认 true
  decodeExtraEntities?: boolean     // 默认 true
  limits?: Partial<ParseLimits>
}): Promise<{
  format:'epub'; fileName: string; size: number
  metadata: { title; authors[]; language; publisher; identifier; description; subjects[]; date; series; direction:'ltr'|'rtl'|'default' }
  chapters: Array<{ index; number; title; text; wordCount }>
  toc: Array<{ title; href; path: string|null; fragment: string|null; depth: number }>
  cover: { path; mediaType; size; data?: Buffer } | null
  chapterCount; spineCount; totalWords; contentBytes; warnings: string[]
}>

parsePlainText(options: {
  text?: string; buffer?: Buffer | Uint8Array; fileName?: string
  encoding?: string   // 强制编码或 auto
  limits?: Partial<ParseLimits>
}): {                                   // 同步，纯函数
  format:'txt'|'md'; fileName; size; encoding: TextEncodingInfo
  chapters: Array<{ index; number; title; text; wordCount }>
  chapterCount; totalWords; contentBytes
  hasChapterHeadings; empty; titleOnly; duplicateNumbers: number[]; warnings: string[]
}

splitChapters(text: string, options?: { fileName?; headingMaxLength?; maxChapters?; maxChapterBytes? }): ParsedChapter[]

// 辅助导出
hasChapterHeadings(text, options?) / isChapterHeading(line, options?) / extractChapterNumber(line)
extractChapterTitle(line, options?) / chineseNumToArabic(str) / duplicateChapterNumbers(chapters)
normalizeNewlines(text) / fileStem(fileName) / decodeText(buffer,{encoding?}) / detectTextEncoding(buffer,{encoding?})
detectFormat(fileName, buffer) / displayFileName(value) / isZipMagic(buffer)
DEFAULT_PARSE_LIMITS / resolveParseLimits / IMPORT_MAX_* / EPUB_MAX_*（上游常量）
ImportError / importErrorCode / describeImportError
extractEpubChapters / EpubExtractionError / EpubChapter（上游原函数与类型再导出）
countDraftUnits / DRAFT_UNIT_ALGORITHM_VERSION（上游字数算法再导出）
```

### 5.2 默认限制（`DEFAULT_PARSE_LIMITS`）

| 限制 | 默认值 | 对齐 |
| --- | ---: | --- |
| `maxFileBytes` | 128 MB | `MAX_IMPORT_TOTAL_BYTES`（上游 controller 选择总上限） |
| `maxArchiveEntries` | 10,000 | 上游 `EPUB_MAX_ARCHIVE_ENTRIES` |
| `maxArchiveEntryBytes` | 32 MB | 上游 `EPUB_MAX_ENTRY_BYTES` |
| `maxArchiveExtractedBytes` | 128 MB | 上游 `EPUB_MAX_EXTRACTED_BYTES` |
| `maxChapters` | 5,000 | `MAX_IMPORT_CHAPTERS` |
| `maxChapterBytes` | 16 MB | `ImportInspectionStore` 的 `MAX_IMPORT_CHAPTER_BYTES` |
| `maxCoverBytes` | 8 MB | 本包封面保护（超限省略 `data` + warning） |
| `maxTocEntries` | 10,000 | 目录条目保护（超限截断 + `toc_truncated`） |
| `headingMaxLength` | 60 | 标题候选行最大 trim 后长度 |
| `previewLimit` | 8 | 上游 `PREVIEW_CHAPTER_LIMIT` |

### 5.3 错误码

| code | 触发场景（测试覆盖） |
| --- | --- |
| `IMPORT_INVALID_INPUT` | 缺/多/错类型参数、非法 limits、空/错 encoding（如 `text` 与 `buffer` 同传、`maxChapters:0`、`previewLimit:0`） |
| `IMPORT_FILE_READ_FAILED` | `path` 不存在（`stat:ENOENT`）、目录（`not_a_file`）、读失败 |
| `IMPORT_FILE_TOO_LARGE` | buffer / 字符串 / 文件超过 `maxFileBytes` |
| `IMPORT_CHAPTER_COUNT_EXCEEDED` | 拆出章节数超过 `maxChapters`（TXT 与 EPUB 单文档多章 / 多文档均测） |
| `IMPORT_CHAPTER_TOO_LARGE` | 单章 UTF-8 字节超过 `maxChapterBytes` |
| `TEXT_EMPTY` / `TEXT_TITLE_ONLY` | `inspectFile` 对空文本 / 仅标题文本（`parsePlainText` 返回软状态不抛，见 §8） |
| `TEXT_ENCODING_UNSUPPORTED` | UTF-32 BOM、强制未知编码、空 encoding、运行时无对应解码器 |
| `EPUB_INVALID_ARCHIVE` | 非 zip（`not_zip`）、空文件（`empty_file`）、截断/损坏（`corrupt_zip`）、缺 `META-INF/container.xml`（`missing_container`）、container 无 rootfile（`invalid_container`）、缺 OPF（`missing_package`）、非包 XML（`invalid_package`）、重复条目（`duplicate_entry`）、zip-slip/非法名（yauzl `strictFileNames` 报错 → `corrupt_zip`）、spine 断链（`broken_spine`）、缺章节文件（`missing_content_document`）、不可解码 XHTML（`undecodable_document`）、非法 `encryption.xml` |
| `EPUB_DRM_UNSUPPORTED` | zip 条目加密、`encryption.xml` AES 等非字体混淆、未知字体算法 |
| `EPUB_EXPANSION_LIMIT` | 条目数 / 单条 / 累计超限（用 `maxEntries`、`maxArchiveEntryBytes` 覆写测） |
| `EPUB_EMPTY_BOOK` | 合法容器 + OPF，但 spine 为空（`empty_spine`）或无非线性之外的 XHTML 内容文档（`no_content_documents`） |
| `EPUB_NO_CHAPTERS` | spine 有内容文档，但全部无可见正文（`no_readable_chapters`；仅 `script/style`/空白/`nav`/`linear=no`） |

`ImportError` 消息格式 `"CODE: 英文描述 (detail)"`，`cause` 保留上游 `EpubExtractionError`；`code` 为权威，`detail` 用于定位/测试。

---

## 6. 接入 `host\entry`（`import-controller` / 导入拆书工作流 / 原稿续写）步骤

> 本批不修改 `host\entry\`；以下为下一批落地清单。

### 6.1 引入方式（二选一，推荐 A）

- **A. 作为已构建包直接引入**：在 `host\entry` 的 esbuild 配置里加 alias `'@pagekin/host-import' → ../import/dist/pagekin-import.mjs`（或相对 import `../../../import/dist/pagekin-import.mjs`）；entry 仍是单文件 `pagekin-host.mjs`（体积约 +133 KB 内联，或 entry 若直接 import `../import/src/index.ts` 可由 esbuild 去重上游 `epub-extraction-service.ts` 与 `yauzl`，体积更小）。`host\entry` 不需要新增 npm 依赖（yauzl 已在其 bundle 中）。
- **B. 单独资产**：把 `dist\pagekin-import.mjs` 随 `pagekin-host.mjs` 一起部署到 `app\www\nodejs\`，在 `app\www\nodejs\index.js` 动态 import 后传入 host runtime。需要同步改 `deploy-app.mjs` / APK 资产校验，不推荐此批引入额外文件。
- 前置：`安卓移植\host\import` 的 `dist\pagekin-import.mjs` 必须先构建（或纳入 CI 顺序：host/import build+test → host/entry build）。`host\electron-shim` 不是本包运行依赖。

### 6.2 SAF 选取文件 → Buffer

1. Android 侧（Capacitor/原生插件）把 SAF `ACTION_OPEN_DOCUMENT` 返回的 `content://` URI 用 `ContentResolver.openInputStream(uri)` 读成字节；超过上限（建议与 `maxFileBytes=128MB` 一致，按剩余总量再收紧）先 `AssetFileDescriptor.length` 拒绝；只接受 `.txt/.md/.text/.epub`（与上游 filters 一致）。
2. 把 `{ buffer, fileName: displayName }`（`fileName` 仅基名，不带路径）交给 host runtime 的 `dialog:select-novel-files` 实现（上游 `showOpenDialogInLastDirectory` 在 Android 不可用）。原 `externalFileGrants` 的 URL/POSIX 路径授权可保留给项目内文件，SAF 导入源建议改为一次性内存句柄/Buffer 传递，不再让 `windowsSafeFileSystem.readText` 解码导入源（它只支持严格 UTF-8）。
3. 预检：`const info = await inspectFile({ buffer, fileName, limits: remainingLimits })`：
   - `info.ok === false` → 用 `info.error.code` 映射文案（见 §6.4），不创建 import run 或按上游 `failParsedSource` 记失败；
   - `info.ok === true` → 展示 `info.preview`（≤8 章标题/字数/预览文本）、`chapterCount`、`totalWords`、`encoding`、`metadata`、`hasCover`、`tocCount`、`duplicateNumbers`。
   - EPUB 预检默认 `splitEmbeddedHeadings:true`，与后续真实拆章相同，预览章数 = 最终导入章数。

### 6.3 正式解析与映射到上游形状

```ts
// host/entry adapter 伪代码（伪代码不落盘）
const limits = { /* 同 §5.2，按项目剩余 maxTotalBytes / maxChapters 收紧 */ }

if (format === 'epub') {
  const out = await extractEpub({ buffer, fileName, limits })     // 默认 splitEmbeddedHeadings:true = 上游 controller 行为
  parsed = out.chapters.map(ch => ({ number: ch.number, title: ch.title, content: ch.text, wordCount: ch.wordCount }))
  // metadata/toc/cover 可按需给「导入原稿续写」预填书名、作者、目录导航、封面
} else {
  const out = parsePlainText({ buffer, fileName, limits })        // 同步；可放进 worker/next tick 避免阻塞大文件
  if (out.empty)      -> 上游 error.importSelectionEmpty（空文件）
  if (out.titleOnly)  -> 上游 error.importSelectionTitleOnly（只有标题没正文）
  if (out.duplicateNumbers.length && purpose === 'author-manuscript')
                      -> `AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:${out.duplicateNumbers[0]}`（上游 controller 同款文案）
  parsed = out.chapters.map(ch => ({ number: ch.number, title: ch.title, content: ch.text, wordCount: ch.wordCount }))
  // encoding.lossy === true 时建议提示「有无法识别的字节，已用 � 代替」；encoding.encoding==='gb18030' 时无需提示或提示已按 GBK/GB18030 解码
}
// 参考导入（reference）就地去重章号：沿用上游 controller 的 usedLocalNumbers / nextLocalNumber 逻辑，或其余章节顺序编号
// 指纹与大小（上游 ImportRunRepository 要求）：
const contentFingerprint = sha256Hex(parsed.content)             // node:crypto
const contentSize = Buffer.byteLength(parsed.content, 'utf8')
// sourceDisplay：mediaType = .epub ? 'application/epub+zip' : (.md ? 'text/markdown' : 'text/plain')
// size：与原 controller 对齐可传 Buffer.byteLength(parsed.map(c=>c.content).join(''),'utf8')；
//       本包 out.contentBytes 是各章正文 utf8 字节和（不含被剥离的标题行），偏保守。
// 写入：ImportInspectionStore.create（预览上限 8、每章 ≤16MB、总 ≤128MB）或 ImportRunRepository.beginParsing/commitParsedSource/finalizeParsing
```

- **EPUB 单文档多章**：默认已在 `extractEpub` 内按上游 controller 规则拆分（`hasChapterHeadings` → `splitChapters`，无标题 spine 文档 `number = spine位置+1`，`title` 取 `title/h1/h6` 或文件名）。所以 `host/entry` **不需要**再对 `chapter.text` 二次调用上游私有拆章逻辑；若 raw 模式（`splitEmbeddedHeadings:false`）取回，则对含标题的 `text` 调 `splitChapters` 自行复刻 controller 分支即可。
- **原稿续写（author-manuscript）**：
  - 用 `duplicateNumbers`（或逐章扫描 `number`）在写库前拒绝 `AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:n`；
  - 无标题整本的 `number` 取自文件名词干（`第12章 归途.txt` → 12），否则 1；`splitChapters` 的 `number` 保留标题原号（`第X节`/`第X回` 也解析为数字），未编号标题（序章/楔子/番外）取运行序号，可能出现重复（已通过 `duplicateNumbers` 暴露），由原稿校验/参考重编号统一处理；
  - 章节 `title` 已剥去「第X章」前缀（如 `第一章 初遇` → `初遇`），与原 controller 的 `extractTitle` 一致；整本无标题保留文件名；下游 `authorChapterTitle` / `importTitlesRepeat` 逻辑可直接消费；
  - 段落以 LF 换行保留（CRLF/CR 归一），段间空行保留；指纹/字节数自算。
- **多文件**：逐个 `inspectFile`（可并行读但串行解析）+ 串行 `extractEpub`/`parsePlainText`，按上游 `maxSourceFiles` / 剩余 `maxTotalBytes` / `maxChapters` 收紧 `limits`；空文件与仅标题文件沿用上游「跳过并标记失败、其余继续、最终返回 failed」语义（参考导入软状态在 `inspectFile` 已变为错误码，`parsePlainText` 仍可拿到 `empty/titleOnly` 标志）。
- **与 `db:import-run-*` 衔接**：本包不写 DB；`ImportRunRepository.beginParsing` → 逐源 `commitParsedSource`（`number/sourceChapterNumber/title/content/contentFingerprint/contentSize`）→ `finalizeParsing` 由 host/entry 现有 db-controller（P2-5a 已注册）承接，无需改动。

### 6.4 错误码 → 上游 i18n 文案映射建议

| 本包 code | 建议上游文案 / 处理 |
| --- | --- |
| `EPUB_DRM_UNSUPPORTED` | 现有 `error.epubDrmUnsupported` |
| `EPUB_EXPANSION_LIMIT` | 现有 `error.epubExpansionLimit` |
| `EPUB_INVALID_ARCHIVE` | 现有 `error.epubInvalidArchive`（`detail` 仅日志） |
| `EPUB_EMPTY_BOOK` / `EPUB_NO_CHAPTERS` | 新增文案：EPUB 没有可导入的正文（建议复用 `error.epubInvalidArchive` 或新增 key） |
| `TEXT_EMPTY`（`inspectFile`）/ `parsePlainText.empty` | 现有 `error.importSelectionEmpty` |
| `TEXT_TITLE_ONLY`（`inspectFile`）/ `parsePlainText.titleOnly` | 现有 `error.importSelectionTitleOnly` |
| `IMPORT_CHAPTER_COUNT_EXCEEDED` | 现有 `error.importChapterCountExceeded`（`{max}`） |
| `IMPORT_FILE_TOO_LARGE` / `IMPORT_CHAPTER_TOO_LARGE` | 现有 `error.importSourceBytesExceeded*` 或新增文案（含上限字节） |
| `TEXT_ENCODING_UNSUPPORTED` | 新增文案：文件编码不支持，请另存为 UTF-8 |
| `IMPORT_FILE_READ_FAILED` | 新增 / 参考 `readFailureNote`（`detail` 含 `stat:ENOENT`、`not_a_file`、`read:EACCES` 等） |
| `IMPORT_INVALID_INPUT` | 内部错误，不应呈现给用户 |
| `duplicateNumbers`（原稿） | 现有 `error.authorManuscriptDuplicateChapter` / `AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:n` |

### 6.5 设备侧加载注意

- 本包 ESM 顶层用 `createRequire(import.meta.url)`（banner）解析内联 CJS；与 `pagekin-host.mjs` 现有做法一致。
- `decodeText` 的 `gb18030` 依赖 Node 的 full-ICU `TextDecoder`；官方 Node ≥13 默认 full-icu，但设备端 Node **24.5.0** 本批未实测。接入时在启动自检 `new TextDecoder('gb18030').encoding === 'gb18030'`；若缺失，自动模式会落到 UTF-8 有损（文本会乱码），建议 UI 明确报 `TEXT_ENCODING_UNSUPPORTED` 或改用内置解码表（遗留 §9）。

---

## 7. 任务 3：测试结果与样本覆盖

### 7.1 汇总

| 项 | 结果 |
| --- | --- |
| `node --test test/` | **26 tests / 26 pass / 0 fail**，110.74 ms（`artifacts\test-run.txt`） |
| 分文件 | `01-epub.test.mjs` 10；`02-text-split.test.mjs` 9；`03-inspect-bundle.test.mjs` 7 |
| `tsc --noEmit` | exit 0（`artifacts\typecheck.txt` 0 B） |
| `scan-bundle.mjs` | 27/27 PASS（`artifacts\scan-report.txt`） |
| `bench.mjs` | 见 §1 表；`artifacts\bench.json` / `bench-run.txt` |
| 构建 | `dist\pagekin-import.mjs` 133,373 B，16 inputs；oracle 61,215 B，5 inputs；`artifacts\build-log.txt` |

### 7.2 样本覆盖（全部程序化构造，不依赖外部下载）

| 要求 | 本包样本 / 用例 | 断言要点 |
| --- | --- | --- |
| ① 最小合法 EPUB（`mimetype` stored 首条、`container.xml`、OPF metadata/manifest/spine、多 XHTML 中文标题/段落/实体/嵌套标签） | `01-epub.test.mjs` 测试 1（`buildStandardEpub`：`compress:false`，`mimetype` 首条 stored；OPS/package.opf；2 章 + nav + linear=no 注释；`<em>/<strong>/&amp;/&#x4E16;/&#30028;`；`<script>/<style>`；`&ldquo;/&mdash;`） | spine 顺序（manifest 逆序）、标题 `雨夜/重逢`、正文逐字、脚本/样式/非线性注释剔除、字数=`countDraftUnits`、`totalWords`/`contentBytes`、元数据 10 字段、nav 目录 3 条（嵌套 depth 2、fragment）、封面字节相等、`decodeExtraEntities:false`、`includeCover/Toc:false`、`maxTocEntries:1` 截断 |
| ① 变体：嵌套目录 / 非 latin 文件名 / 缺 title / 空章节 | 测试 4（deflate 全压缩；`OEBPS/Text/卷一/开篇.xhtml`；URL 编码 + 空格文件名 `Text/%E7%AC%AC...%20...xhtml`；UTF-16LE BOM 章节；无 `<title>` 与无标题标签；空章节含 script；`text/html` 章节；nav 跳过；linear=no 跳过；无 `dc:title`） | 5 章（含单文档 2 章 + 无标题文档 fallback `untitled`/`开篇`）、章号 `[1,2,3,4,4]` 重复检测 + warning、metadata.title 回退首章、TOC 相对路径解析、raw 模式与上游 oracle 逐字一致（4 章，标题 `第一章 初遇/untitled/第三章 归途/开篇`） |
| ① 变体：EPUB 2 + NCX + 封面 + 竖排方向 + 字体重混淆 | 测试 5（`content.opf` 在根目录，packageDir `.`；NCX 3 个 navPoint 嵌套；`page-progression-direction="rtl"`；`calibre:series`；`meta name=cover` 指向不存在 id → 回退 guide cover 页 `<img src="front.jpg">`；`encryption.xml` 仅字体 `idpf.org/2008/embedding`） | NCX depth `[1,2,1]`、path/fragment、封面 `art/front.jpg` bytes 相等、`direction:'rtl'`、series、元数据、chapter 标题/正文 |
| ① 封面 4 级解析 | 测试 6 | `meta name=cover` 指非 cover 命名图片；guide 直接指图片；封面超 `maxCoverBytes` → 省略 data + `cover_too_large`；guide 页无 `<img>` → null；manifest id/href 含 cover 回退 |
| ① 单文档多章 + 章数上限 | 测试 2（12 个 `<h2>第N章</h2>` 于一个 spine 文档） | 默认拆 12 章；`maxChapters:5` → `IMPORT_CHAPTER_COUNT_EXCEEDED` |
| ② TXT/MD 标题：第X章/第X节/Chapter N/序章/楔子/番外/Markdown | `02-text-split.test.mjs` 测试 1（12 个标题：`序章 雪夜`、`第一章 初遇`、`第2章 重逢`、`第二章 铜镜`（重复）、`第3节 小节标题`、`第三章：终局`、`Chapter 4 The Return`、`CHAPTER 5 - Last`、`## 第6章 Markdown 标题`、`### Chapter 7 MD English`、`# 番外一 如果`、`番外`） | 章数 12、`[index,number,title,text]` 逐项、`duplicateNumbers [1,2,3]`、warning、字数/总字数/内容字节；`splitChapters(sample)` 与 `parsePlainText.chapters` 完全一致 |
| ② 标题识别 / 中文数字 / 标题提取 | 测试 2 | 19 个正例 + 8 个反例（另单独断言 `第3章` 为标题、超长行被拒）；句号守卫（`第一章的内容…。` 否、`第1章 谁在那儿？` 是、`第1章 结束。` 否）；长度守卫；`chineseNumToArabic` 十/二十三/一百零五/两千三百/十二万三千/42；`extractChapterNumber` 文件名 `小说_第12章_标题` → 12；`第7节` → 7 |
| ② 与上游切章逐字一致 | 测试 3（逐字复制的 `referenceSplitSingleFileContent`：8 组样本含多行前言、仅标题、中文数字、前导零、重复章号、MD 带标题） + 断言 bare MD `### 第3章` 标题差异（上游保留 `###`，本包剥除） | `{number,title,text,wordCount}` deepEqual |
| ② 无标题整本 | 测试 5 | `第12章 归途.txt` → 1 章、number 12、title 词干；无文件名 → `正文`/1；`D:\书稿\小说_第3章_草稿.txt` → 基名、number 3；`.md` 无标题 → format md、title `笔记`、正文保留含 `# 书名` |
| ② 空 / 仅标题 | 测试 6 | `text:''`、空白+BOM、空 buffer → `empty:true`、0 章；`第1章 只有标题\n第2章 仍然只有标题`、标题+空正文 → `titleOnly:true`、0 章、`hasChapterHeadings:true` |
| ② CRLF / LF / CR、BOM、UTF-16、GB18030 | 测试 4、7 | LF/CRLF/CR 完全等价且段间空行/缩进保留；UTF-8 BOM、UTF-16LE BOM、UTF-16BE BOM、无 BOM UTF-16LE（ASCII 开头）、GB18030（86 字节真实 GB18030 样本、CRLF）→ 编码信息精确断言、章节与 UTF-8 文本一致；强制 `utf-8` / `gbk` 别名、`encoding:''` → INVALID_INPUT |
| ② 坏字节容错 | 测试 8 | UTF-8 中夹 `[0xFF,0x80]` → `utf-8/utf8-lossy/lossy:true/replacements:2`，有效文本保留、`U+FFFD` 出现、warning `lossy_decoding`；GB18030 末尾追加 `0xFF` → 仍识别 `gb18030`、lossy 1 个替换、2 章正确；纯二进制不崩溃；UTF-32 BOM / 未知强制编码 → `TEXT_ENCODING_UNSUPPORTED` |
| ② 重复章号 / 段落空行 | 测试 1、2、4 | 见上；`第3节` 与前文 `第3章` 重复也计入 `duplicateNumbers` |
| ② 限制 / 非法输入 | 测试 9 | `maxChapters:2` 对 4 章抛 `IMPORT_CHAPTER_COUNT_EXCEEDED`；`maxChapterBytes:50` → `IMPORT_CHAPTER_TOO_LARGE`；`maxFileBytes` buffer/字符串 → `IMPORT_FILE_TOO_LARGE`；`{}`、text+buffer、错误类型、`splitChapters(123)`、`maxChapters:0` → `IMPORT_INVALID_INPUT` |
| ③ EPUB 错误 | `01-epub` 测试 7/8/9 | 非 zip（`not_zip`）、空文件（`empty_file`）、0.6 截断、EOCD 截断、非法 UTF-8 XHTML（`undecodable_document`）、缺 container、缺 package、坏 container、zip-slip `../evil.txt`、重复条目（`duplicate_entry`）、缺章节文件（`missing_content_document`）；AES DRM → `EPUB_DRM_UNSUPPORTED`；`<encryption/>` 畸形 → `EPUB_INVALID_ARCHIVE`；空 spine、仅 nav+linear=no、全空白/仅脚本章节 → `EPUB_EMPTY_BOOK`/`EPUB_NO_CHAPTERS`；`maxArchiveEntries:3` / `maxArchiveEntryBytes:64` → `EPUB_EXPANSION_LIMIT`；`maxFileBytes:64`、`maxChapterBytes:8`、`maxChapters:1`、`maxChapters:0`、`{}`、`null`、错类型 buffer → 对应 code；缺失/目录路径 → `IMPORT_FILE_READ_FAILED`；磁盘 `path` 与 `Uint8Array` 输入 |
| ③ `inspectFile` | `03-inspect-bundle` 测试 1–5 | EPUB 正常（preview/remaining/metadata/cover 元数据无 data/tocCount/spineCount）、previewLimit=1 + previewTextLength=5 码点截断、单文档多章默认拆/`splitEmbeddedHeadings:false` 不拆；TXT GB18030 预检、10 章截 8 + remaining 2 + duplicate [3] + textPreview；MD；空 → `ok:false TEXT_EMPTY` + encoding 保留；仅标题 → `ok:false TEXT_TITLE_ONLY`；坏 zip/DRM/空书/过大/编码不支持/章数超限/路径缺失/目录 → `ok:false` 对应 code 且不抛；格式判定（无扩展 ZIP→epub、无扩展文本→txt、`.md` 给 ZIP 字节→按扩展当 md、扩展优先）；程序性参数错误仍 reject；`fileName` 基名化 |
| ④ 真实 `.epub` fixtures | 仓库内 **0 个**（`*.epub` 搜索排除 node_modules 为空） | 以 **打包上游 `extractEpubChapters` oracle** 对照替代：`01-epub` 测试 3（标准书）与测试 4（嵌套变体）断言 raw 模式 `{title, text}` 与上游 `{title, content}` 逐字 deepEqual；`03` 断言再导出的 `extractEpubChapters` 是真实上游实现（坏包抛 `EpubExtractionError`） |
| ④ bundle / API 面 | `03` 测试 6–7 | 21 个导出函数 + `ImportError`/`EpubExtractionError`/常量/`countDraftUnits('雨落长安，陆云飞归来。')===9`/`('Café 灯火未熄')===5`；`ImportError` 字段与 `describeImportError`；build-meta 与 dist 大小/SHA/输入分类一致；残留全 0；oracle 存在且体积一致 |

### 7.3 备注

- 测试样本均由 `test\helpers.mjs` 自写 ZIP 构造器生成（`crc32` 独立实现，stored + `deflateRawSync`，UTF-8 名 flag `0x0800`，`mimetype` 强制 stored），不依赖 `yauzl` 写能力；`01` 的非法 UTF-8 用例验证上游读取路径。
- 测试文件通过动态 `import('../dist/pagekin-import.mjs')` 加载，`package.json` 的 `npm test` 先 build 再 `node --test test/`；本轮最终 `test-run.txt` 为 build 后运行。

---

## 8. 与上游行为差异

| # | 差异 | 原因 / 影响 |
| --- | --- | --- |
| 1 | 标题识别扩展：`第X节` / `第X回`、`序章/序言/楔子/引子/前言/后记/尾声/终章/番外N/Prologue/Epilogue`、Markdown `#{1,6}`（上游仅 `第X章`、`Chapter N`、`#{1,3}` 包装的章/Chapter） | 任务要求常见标题与序章/楔子/番外；核心 `第X章`/`Chapter N`/带标题 MD 与上游逐字一致（oracle） |
| 2 | 标题候选守卫：trim 后行长 ≤ `headingMaxLength`(60) 且**不含 `。`** 才算标题（上游无限制） | 防止「第一章的内容很简单，他翻了过去。」类段落误拆；代价是含句号的标题（如 `第1章 结束。`）会被当正文。含 `？`/`！` 的标题仍识别 |
| 3 | Markdown 裸标题（无尾随标题）`### 第3章`：本包 title=`第3章`（剥 `#`），上游 `extractTitle` 返回整行 `### 第3章` | 有测试显式记录；带尾随标题的 MD 标题与上游一致 |
| 4 | CRLF / CR 在拆分前归一为 LF | 上游 `readText` 不归一，`\r` 可能残留在正文行尾；本包输出干净 LF，整本/章节文本逐字对比以上游 LF 输入为基准 |
| 5 | 文本编码：BOM（UTF-8/UTF-16LE/BE）剥离；无 BOM UTF-16（ASCII 开头）启发；GB18030 自动识别；坏字节有损兜底（`U+FFFD` + `lossy`） | 上游 `windowsSafeFileSystem.readText` 严格 UTF-8，GBK 直接 `SECURE_FS_INVALID_TEXT` 拒读；本包按任务要求支持 GB18030 探测与容错 |
| 6 | 章节文本额外解码常见 HTML 命名实体（`&ldquo; &rdquo; &mdash; &hellip;` 等约 60 个，`decodeExtraEntities` 默认 `true`） | 上游仅解 `amp/apos/gt/lt/nbsp/quot` + 数字实体，其余保留字面量；设 `false` 即与上游逐字一致（parity 测试）；极端 `&amp;mdash;` 会被二次解成 `—` |
| 7 | EPUB 新增元数据/目录/封面；失败细分 `EPUB_EMPTY_BOOK` / `EPUB_NO_CHAPTERS` 与 `detail` | 上游只有 3 个 code 且缺 container/空书/无正文都归 `EPUB_INVALID_ARCHIVE`；本包保留上游 3 个 code 的语义与 i18n 映射，`detail` 仅辅助 |
| 8 | `extractEpub` 默认 `splitEmbeddedHeadings:true`（单文档内嵌标题拆成多章，等价上游 controller 后处理）；`false` 时返回上游 `extractEpubChapters` 原样 | 上游 `extractEpubChapters` 本身不拆内嵌标题（由 controller 做）；两种模式均有测试；raw 模式 `decodeExtraEntities:false` 与上游 oracle 逐字一致 |
| 9 | 中文数字支持 `万`/`两`/`〇`；`第X节`/`第X回` 章号提取 | 上游数字表缺 `万`（`第一万零三章` 会算错）且只认 `章`；≤9999 常见写法结果一致 |
| 10 | 文本 `empty` / `titleOnly` 在 `parsePlainText` 是软状态（0 章不抛）、在 `inspectFile` 映射为 `ok:false` + `TEXT_EMPTY`/`TEXT_TITLE_ONLY`；EPUB 空/无正文直接抛 `EPUB_EMPTY_BOOK`/`EPUB_NO_CHAPTERS` | 对齐上游 controller 对空/仅标题分别有专门文案；调用方可选择用哪一层 |
| 11 | 每章 UTF-8 ≤ `maxChapterBytes`(16MB)、TOC ≤ `maxTocEntries`(10k)、封面 ≤ `maxCoverBytes`(8MB) 保护 | 上游在 `ImportInspectionStore.create` 才拒 16MB 章节；本包拆章时即拒；封面超限仅 warning 不影响正文；TOC 超限截断 + warning |
| 12 | `contentBytes` = 各章正文 utf8 字节和（TXT 不含标题行；EPUB 不含被剥离的标题行/标签） | 上游 controller `reserveSourceBytes` 对 TXT 计整个 trim 后原文（含标题行）、对 EPUB 计 `map(content).join('')`；接入时如需严格一致请自行按原文或 `Buffer.byteLength` 重算（见 §6.3） |
| 13 | `extractEpub` 元数据解析失败不丢弃章节（仅 warning `metadata_unavailable` + 空元数据/目录/封面） | 上游只抽章节，无此路径；成功抽取后信息层异常降级 |
| 14 | `sourceMediaType` 未作为 API 导出（仅文档化规则） | 上游 controller 私有函数；接入层按扩展名 3 行映射即可 |

---

## 9. 遗留与风险

1. **设备未实测**：按任务不连模拟器/设备；目标 Android 宿主 Node **24.5.0** 上未跑本 bundle。重点待验证：`TextDecoder('gb18030')`/`gbk` 是否可用（依赖 full-ICU；官方 Node ≥13 默认带，但自编译 Node 可能裁掉 legacy ICU）→ 若不可用，自动模式对 GBK 会落到 UTF-8 有损乱码且无 warning（仅 `encoding.encoding==='utf-8' && lossy`）；建议接入时启动探测，缺失则对 `gb18030` 候选显式报 `TEXT_ENCODING_UNSUPPORTED` 或内嵌解码表。另待验证 Android 文件系统读 10–100 MB buffer 的耗时/内存峰值。
2. **无真实外部 EPUB 样本**：仓库无 `*.epub`；全部夹具为合成的规范子集。未验证的真实世界构造：不规范 OPF（缺 `media-type`、非标准 spine/guide）、多 rootfile、多 rendition、`container.xml` 非 UTF-8、加密字体之外的 Adobe/LCP DRM 混合、超大目录/附录、`file://` 引用等。建议下一批收集 5–10 本真实公版 EPUB（含 EPUB2/3、竖排、脚注、ruby、图片）做回归。
3. **DRM**：只检测不破解——zip 加密条目、`encryption.xml` 中非字体混淆（AES/Sigil/Readium LCP 等）→ `EPUB_DRM_UNSUPPORTED`；仅放行标准字体混淆（`http://www.idpf.org/2008/embedding`、`http://ns.adobe.com/pdf/enc#RC` + manifest 字体）。Adobe ADEPT 等若未写 `encryption.xml` 但正文乱码，会被当普通文本导入（与上游同）。
4. **复杂 CSS / 隐藏文本**：沿用上游正则 `htmlToText`，只去掉 `script/style/注释` 并把块级标签转换行。`display:none`/`visibility:hidden`/`hidden` 属性/`@font-face` 之外的样式文本**不会**被剔除；内联图片 `alt` 丢失（只保留 `<img>` 外文本），表格无列结构；SVG 内 `<text>` 会被保留（标签剥离后）。需要精确排版时须换 DOM/CSS 解析器（未引入）。
5. **脚注 / 尾注 / 注释**：`linear="no"`（常见注释/答案页）与 `nav` 已跳过；但 EPUB3 `epub:type="footnote/endnote/note"` 的 `<aside>`、行内 `<sup>` 链接与注文不会被单独剔除，可能混入正文；`<ruby><rt>` 振假名/拼音会紧跟基字混排（标签剥离后连在一起）。未做专门测试。
6. **竖排 / 从右到左**：仅把 spine `page-progression-direction` 暴露为 `metadata.direction`（`rtl` 用例已测）；`writing-mode: vertical-rl`、`-epub-writing-mode` 等 CSS 不影响纯文本抽取（字符顺序按文档流），未做竖排专项验证；EPUB3 `page-progression-direction="rtl"` + 横排中文混用由调用方决定是否使用。
7. **目录**：仅取第一个 `epub:type="toc"` 的 `<nav>`（无则第一个 nav）里的 `<a>` 链接；分组 `<span>` 标签不产出条目；不解析 `page-list`/`landmarks`；NCX 只取 `<navPoint>` 的 `navLabel/text` 与 `content/@src`；TOC 路径不做存在性校验；`maxTocEntries` 截断只记 warning；HTML 实体在标题中已解。
8. **编码边界**：
   - UTF-32（BOM）明确 `TEXT_ENCODING_UNSUPPORTED`；无 BOM UTF-32 不识别。
   - 无 BOM UTF-16 只对 ASCII 主导（NUL 奇偶位）文本启发；纯中文无 BOM UTF-16 会落到 UTF-8 有损（应带 BOM 或强制 `encoding:'utf-16le'`）。
   - 自动模式只识别 UTF-8 / UTF-16(BOM/ASCII 启发) / GB18030；Big5、Shift_JIS、EUC-KR、Windows-1252 需显式 `encoding` 强制（`TextDecoder` 支持则可用）。
   - GBK 与「少量坏字节的 UTF-8」用 U+FFFD 密度启发区分（阈值见 `encoding.ts`）：极短/绝大多数为 ASCII 仅夹少量 GBK 字节的文件可能判为 UTF-8 有损；反之损坏严重的 UTF-8 可能被判 GB18030。已在 `encoding.ts` 注释与 README 说明；留作后续用真实样本调参。
   - 有损解码的 `replacementCharacters` 按解码后 `U+FFFD` 计数；原文若本来含 `U+FFFD` 也会计入。
9. **性能 / 大数据**：整文件读入内存（≤128MB/文件，多文件合计由调用方控制）；EPUB 被 `yauzl` 打开两次（上游章节抽取 + 本包信息层）——基准 120 章 EPUB：`extractEpub` 18.4 ms vs 上游 13.9 ms（raw 15.5 ms），`inspectFile` 15.2 ms，可接受；极大单章（接近 16MB）会再触发一次 `countDraftUnits` 全量扫描。`parsePlainText` 同步执行，128MB 文件解码/拆分会阻塞 JS 线程数百 ms，host 层若同时导入大文件建议放 `setImmediate`/worker 或在 UI 显示进度。拆章为 `O(n)` 字符串切分，5000 章上限前不会 OOM（失败前已积累的章节数组随异常释放）。EPUB 单文档 5000+ 标题在 `maxChapters` 处快速抛错。
10. **标题规则残留**：`卷一/第一部/篇/序/尾声之外的自定义标题`、`番外：标题` 之外的 `Extra`/`Interlude`、`Chapter One`（英文单词数字）、全角数字 `第１章`、`1. 标题` 等不识别；`序章` 等未编号标题与后续 `第1章` 同时出现会按上游语义产生重复章号（`duplicateNumbers` 可见）。`第X章` 后无分隔且紧跟正文（`第1章雪夜`）按上游识别为标题；短的 `第一章…` 无句号行仍可能误拆。
11. **未接 `host\entry`**：本批未注册 `import-controller`、未做 SAF 选取/授权、未写 `ImportInspectionStore`/`ImportRunRepository`、未加新错误码的 i18n 文案、未改 `app`/部署脚本。`project:import-legacy-copy` 的 `apache-arrow` 遗留与 P2-5a §8 相同，仍归后续批次。
12. **EPUB 信息层细节**：`dc:title` 只取首个；creator 角色（`opf:role`）忽略；`meta refines`、多语言（`dc:language` 多值取首）、`belongs-to-collection` 系列号（`group-position`）忽略；描述被压成单行纯文本；`identifier` 取首个（不保证是 ISBN）；封面只取一张（不校验图片格式/尺寸）；guide cover 页仅找首个 `<img src>` / `<image xlink:href>`（不跟随 CSS background）；EPUB3 `properties="cover-image"` 优先于 `meta name=cover` / guide。
13. **License/依赖**：`yauzl@2.10.0`（MIT）及其 3 个传递依赖均为纯 JS；无原生模块。`npm install --offline` 依赖本机缓存，换机需联网或复用 lock+缓存。

---

## 10. 复现命令

```powershell
$env:Path="C:\Program Files\nodejs;$env:Path"
Set-Location 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\import'

# 依赖（已离线安装；换机需要缓存或联网）
npm.cmd install --offline --no-audit --no-fund

# 构建（主 bundle + 上游 oracle；写 artifacts\build-meta.json / build-log.txt）
node scripts\build.mjs

# 测试 / 类型检查 / 扫描 / 基准
node --test test/
node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json
node scripts\scan-bundle.mjs
node scripts\bench.mjs
```

---

## 11. 踩坑记录

1. **PowerShell `Set-Content -Encoding UTF8` 给 `package.json` 写 BOM** → `scan-bundle.mjs` 的 `JSON.parse` 立即炸 `Unexpected token ﻿`。用无 BOM 写入重写 `package.json`，并在扫描脚本里对 `package.json` 读取做 `replace(/^\uFEFF/,'')` 兜底。
2. **`yauzl` `strictFileNames` 对 `../evil.txt` 在索引阶段就触发 `error` 事件**（不是 `entry` 事件）→ 诊断 detail 为 `corrupt_zip` 而非 `invalid_entry_name`；仍归 `EPUB_INVALID_ARCHIVE`。测试按真实行为断言 code；重复条目另由自写索引器的 `duplicateEntries` 精确识别为 `duplicate_entry`。
3. **OPF `<dc:description>&lt;p&gt;…&lt;b&gt;…` 转义 HTML**：只做「剥标签 → 解实体」会留下 `<p>`/`<b>` 字面量；`markupToText` 改为「剥标签 → 解实体 → 若仍含标签再剥一次 → 再解实体」，并只把块级标签/`<br>` 替换为空格、行内标签直接去标签（得到 `一部关于长安与旧镜的小说。`）。
4. **GB18030 几乎能解码任意字节序列**：最初「UTF-8 严格失败 → GB18030 试解」会把「中间夹 2 个坏字节的 UTF-8 中文」整段错判为 GBK 乱码（`isPlausible` 只查控制符/私用区，区分不了）。改为先算 UTF-8 有损解码的 `U+FFFD` 密度：稀疏（1–2 个）→ 判 UTF-8 有损；密集（≥20% 或 ≥3 个且 ≥1%）→ 判 GB18030（GB 解码自身有损时要求更高密度且 GB 替换数 ≤ UTF-8 替换数/4）。两种坏字节用例均覆盖。
5. **测试夹具的 nav 相对路径**：nav 在 `OEBPS/Text/nav.xhtml` 时 `href="Text/第一章.xhtml"` 会被正确解析为 `OEBPS/Text/Text/…`（相对 nav 所在目录），不是解析器 bug；夹具改为相对链接并在断言里同时校验 `href` 与解析后 `path`。
6. **stored ZIP 的 payload 损坏不会让 yauzl 报错**（yauzl 不校验 CRC，只校验大小与 UTF-8/路径）；「截断/损坏」用例改用 EOCD 截断、zlib deflate 变体或**章节 XHTML 内非法 UTF-8 字节**（触发上游严格解码失败 → `undecodable_document`）。
7. **Markdown 裸标题差异**：上游 `extractTitle('### 第3章')` 回退返回带 `###` 的整行，本包剥除后返回 `第3章`；parity 样本全部用带尾随标题的 MD 标题（`### 第3章 尾声`），并单独断言这处有意差异。
8. **单文档多章章号重复（上游同款）**：无标题的后续 spine 文档取 `spine位置+1`，若前一个单文档拆出多章且号较大，会与位置号撞车（嵌套变体 `[1,2,3,4,4]`）；这是上游 controller 既有行为，本包保留并用 `duplicateNumbers` + `warnings` 显式暴露，供接入层按参考/原稿分别重编号或报错。
9. **`assertSourceShape` 用 `asserts input is SourceInput & Record<string, unknown>` 窄化 `InspectFileOptions`** 导致 `options.limits` 变 `unknown`、tsc 报错；改为返回 `void` 的校验函数并在 `readSource` 内局部断言。
10. **`parsePlainText` 曾用 `options.encoding ? … : {}`** 把空串当 auto，导致 `encoding:''` 不报错；改为 `!== undefined` 传递，`decodeText` 对空串抛 `IMPORT_INVALID_INPUT`。
