# `@pagekin/host-import` — Pagekin Android 独立导入解析包（P2-10）

纯解析层，无数据库 / LLM / Electron 运行时依赖：EPUB / TXT / MD 的编码探测、拆章、字数统计、元数据 / 目录 / 封面读取与文件预检。单文件 ESM 产物 `dist/pagekin-import.mjs`（esbuild 打包，`yauzl` 及 3 个纯 JS 依赖内联，Node 内置模块 external）。

## 上游复用与新增

| 能力 | 来源 | 说明 |
| --- | --- | --- |
| `extractEpubChapters`（ZIP 安全、DRM 判定、spine 顺序、XHTML→文本、去 script/style、UTF-16/UTF-8 严格解码、上限） | **上游原样打包** `electron/services/epub-extraction-service.ts` | 章节文本抽取的唯一权威实现；`extractEpub` 内部直接调用 |
| `countDraftUnits`（v3 字数算法） | **上游原样打包** `src/shared/draft-units.ts` | 所有章节 `wordCount` 与 `totalWords` |
| 章节标题识别 / 切分（`RE_CN_CHAPTER` / `RE_EN_CHAPTER` / `RE_MD_HEADING` / `chineseNumToArabic` / `extractChapterNumber` / `splitSingleFileContent` / `hasChapterHeadings`） | **上游 `electron/controllers/import-controller.ts` 模块私有逻辑的独立移植**（`src/split.ts`） | 上游未导出且 controller 依赖 Electron/DB；核心 `第X章` / `Chapter N` / 整本无标题 / 仅标题 / 重复章号 / 前言语义与上游一致（测试用逐字复制的上游 Oracle 对比），并扩展 `第X节` / `第X回` / 序章 / 楔子 / 番外 / `#`~`######` MD 标题 / 长度与句号守卫 / CRLF 归一 |
| 元数据、EPUB3 nav / EPUB2 NCX 目录、封面解析、失败细分、编码探测 / 容错解码 | **本包自写**（`src/epub.ts`、`src/encoding.ts`、`src/entities.ts`、`src/input.ts`、`src/text.ts`、`src/inspect.ts`） | 上游 controller 不做元数据/目录/封面，`readText` 仅严格 UTF-8（GBK 直接报 `SECURE_FS_INVALID_TEXT`） |

## 公开 API

```js
import {
  inspectFile, extractEpub, parsePlainText, splitChapters,
  hasChapterHeadings, isChapterHeading, extractChapterNumber, extractChapterTitle,
  decodeText, detectTextEncoding, countDraftUnits,
  ImportError, importErrorCode, describeImportError,
  DEFAULT_PARSE_LIMITS, resolveParseLimits,
} from '@pagekin/host-import'
```

### `extractEpub({ path | buffer, fileName?, splitEmbeddedHeadings?, includeCover?, includeToc?, decodeExtraEntities?, limits? })`

- 返回 `{ format:'epub', fileName, size, metadata, chapters, toc, cover, chapterCount, spineCount, totalWords, contentBytes, warnings }`。
- `chapters[]`：`{ index, number, title, text, wordCount }`，按 spine 顺序；`number` 来自内嵌标题，无标题的 spine 文档取 `spine位置+1`（与上游 controller 一致，可能重复，见 `warnings: 'duplicate_chapter_numbers'`）。
- `splitEmbeddedHeadings` **默认 `true`**：对每个 spine 文档若 `hasChapterHeadings(text)` 则走 `splitChapters`（等价上游 controller 在单文档内拆多章）；设 `false` 得到与上游 `extractEpubChapters` 逐字一致的 raw 结果（`title` = 上游 title，`text` = 上游 content）。
- `decodeExtraEntities` **默认 `true`**：补解上游未处理的常见 HTML 命名实体（`&mdash; &ldquo; &rdquo; &hellip; &nbsp;` 以外的 `mdash/ldquo/...` 约 60 个）；`false` 保持上游字面量。
- `metadata`：`{ title, authors[], language, publisher, identifier, description, subjects[], date, series, direction }`；`direction` 取 spine `page-progression-direction`（`ltr|rtl|default`）。缺 `dc:title` 时回退首章标题 → 文件名词干。
- `toc[]`：`{ title, href, path, fragment, depth }`；优先 EPUB3 `properties="nav"` 的 `<nav epub:type="toc">` 嵌套 `<ol>`，否则 EPUB2 NCX `<navPoint>`；`depth` 从 1 开始；`path` 是相对 nav/NCX 所在目录解析后的归档路径（去 `#fragment`）。
- `cover`：`{ path, mediaType, size, data? } | null`。解析顺序：EPUB3 `properties="cover-image"` → EPUB2 `<meta name="cover" content="id">` → guide `<reference type="cover">`（图片或 XHTML 封面页里的 `<img src>` / `<image xlink:href>`）→ manifest 中 id/href 含 `cover/封面` 的图片。`includeCover:false` 不读图片字节；超过 `maxCoverBytes` 记 `warnings: 'cover_too_large'` 并省略 `data`。
- 出错抛 `ImportError`（见下）；`inspectFile` 则把它变成 `ok:false + error`。

### `parsePlainText({ text | buffer, fileName?, encoding?, limits? })`

同步纯函数。返回 `{ format:'txt'|'md', fileName, size, encoding, chapters, chapterCount, totalWords, contentBytes, hasChapterHeadings, empty, titleOnly, duplicateNumbers, warnings }`。

- `encoding` 探测顺序：BOM（UTF-8 / UTF-16LE / UTF-16BE；UTF-32 BOM → `TEXT_ENCODING_UNSUPPORTED`）→ 无 BOM UTF-16 NUL 模式启发（ASCII 主导文本）→ 严格 UTF-8 → GB18030 启发（用 UTF-8 有损解码的 U+FFFD 密度判断是否真的是 GBK，避免把少量坏字节的 UTF-8 误判成 GBK）→ 有损 UTF-8 兜底（U+FFFD，`lossy:true`，`replacementCharacters`）。
- `encoding` 可强制指定（如 `'gb18030'` / `'gbk'` / `'utf-8'` / `'utf-16le'`）；未知 / 空串报错。
- 换行 CRLF / CR → LF；剥离 BOM；章正文 `trim()`，段间空行保留。
- 有标题：`splitChapters`；无标题：整本一章，`title` = 文件名词干（无文件名用 `正文`），`number` = 文件名中章号或 1（上游 controller 同款回退）。
- `empty:true`（无可见文本）/ `titleOnly:true`（有标题但无正文）是**软状态**：不抛错，`chapters: []`，供调用方映射上游 `error.importSelectionEmpty` / `error.importSelectionTitleOnly`。
- `duplicateNumbers`：出现多次的章号升序；`warnings` 含 `duplicate_chapter_numbers` / `lossy_decoding` / `decoded_as_gb18030`。

### `inspectFile({ path | buffer, fileName?, encoding?, splitEmbeddedHeadings?, limits?, previewTextLength? })`

始终 resolve（程序性参数错误除外）：

- 成功：`{ ok:true, fileName, format:'epub'|'txt'|'md', size, chapterCount, totalWords, contentBytes, preview[≤previewLimit(默认8)], previewRemaining, ... }`
  - EPUB 额外：`metadata` 摘要、`hasCover`、`cover{path,mediaType,size}`、`tocCount`、`spineCount`、`duplicateNumbers`、`warnings`。
  - 文本额外：`encoding`、`hasChapterHeadings`、`empty`、`titleOnly`、`duplicateNumbers`、`warnings`。
  - `preview[i]` = `{ index, number, title, wordCount, textPreview }`（`textPreview` 空白折叠后前 80 个码点，不泄露全文）。
- 内容 / 文件失败：`ok:false, error:{ code, message, detail? }`（坏 zip / DRM / 空书 / 章节上限 / 编码不支持 / 文件读失败 / 文件过大，以及文本 `TEXT_EMPTY` / `TEXT_TITLE_ONLY`）。
- 格式判定：扩展名优先（`.epub`→epub，`.md/.markdown`→md，`.txt/.text`→txt），无已知扩展名时 ZIP 魔数 (`PK\x03\x04`) → epub，否则 txt；与上游 controller 仅按 `.epub` 走 EPUB 路径一致。

### `splitChapters(text, { fileName?, headingMaxLength?, maxChapters?, maxChapterBytes? })`

纯函数 → `ParsedChapter[]`。标题规则：

| 类型 | 规则（trim 后，行长 ≤ `headingMaxLength`(默认60) 且不含 `。`） | 示例 → title / number |
| --- | --- | --- |
| `chapter` | `^第([零〇一二两三四五六七八九十百千万\d]+)章[\s：:·—-]*(.*)$` | `第一章 初遇` → `初遇` / 1；`第1章` → `第1章` / 1 |
| `hui` / `section` | 同上 `回` / `节` | `第3节 小节` → `小节` / 3 |
| `english` | `^Chapter\s+(\d+)[\s：:·—-]*(.*)$` (i) | `CHAPTER 5 - Last` → `Last` / 5 |
| `special` | `序章｜序言｜楔子｜引子｜前言｜后记｜尾声｜终章｜番外N｜Prologue｜Epilogue` + 可选分隔同位标题 | `序章 雪夜` → `雪夜` / 序号；`楔子` → `楔子` / 序号 |
| Markdown | `#{1,6}\s+` + 以上任一规则（剥去 `#`） | `## 第6章 标题` → `标题` / 6 |

未编号标题 `number` 回退为第几次「非空正文 flush」的序号（与上游 `autoNumber` 一致，含被丢弃的仅标题章）。只有标题无正文时返回 `[]`；无任何标题时返回整本一章。

### 错误码

| code | 触发 |
| --- | --- |
| `IMPORT_INVALID_INPUT` | 缺 / 多 / 错类型参数，非法 limits / encoding |
| `IMPORT_FILE_READ_FAILED` | `path` 不存在、目录、无权限（`detail: stat:ENOENT` / `not_a_file` / `read:EACCES`…） |
| `IMPORT_FILE_TOO_LARGE` | 源文件 / buffer / 字符串超过 `maxFileBytes`（默认 128 MB） |
| `IMPORT_CHAPTER_COUNT_EXCEEDED` | 拆出章节数超过 `maxChapters`（默认 5000） |
| `IMPORT_CHAPTER_TOO_LARGE` | 单章 UTF-8 字节数超过 `maxChapterBytes`（默认 16 MB） |
| `TEXT_EMPTY` / `TEXT_TITLE_ONLY` | `inspectFile` 对空文本 / 仅标题文本（`parsePlainText` 返回软状态不抛） |
| `TEXT_ENCODING_UNSUPPORTED` | 强制未知编码、UTF-32 BOM、运行时缺解码器 |
| `EPUB_INVALID_ARCHIVE` | 非 zip、空文件、截断 / 损坏、缺 container / opf、重复条目、非法条目名（zip-slip）、缺章节文件、不可解码 XHTML、非法加密元数据；`detail` 给出细分（`not_zip` / `missing_container` / `missing_package` / `duplicate_entry` / `undecodable_document`…） |
| `EPUB_DRM_UNSUPPORTED` | zip 条目录加密、加密资源非标准字体混淆、未知字体算法 |
| `EPUB_EXPANSION_LIMIT` | 条目数 > `maxArchiveEntries`(10000) / 单条 > `maxArchiveEntryBytes`(32 MB) / 累计 > `maxArchiveExtractedBytes`(128 MB) |
| `EPUB_EMPTY_BOOK` | 合法容器与 OPF，但 spine 为空 / 无非线性之外的 XHTML 内容文档 |
| `EPUB_NO_CHAPTERS` | spine 有内容文档，但全部为空 / 仅 script/style / nav / 非线性 |

`ImportError` 字段：`code`、`detail?`、`message`（`"CODE: 描述 (detail)"`），`cause?`（上游 `EpubExtractionError` 等）。

## 包内结构

```
src/index.ts      公共出口 + 上游再导出
src/errors.ts     ImportError / code / 描述工具
src/limits.ts     默认限制（复用上游 EPUB_MAX_* 常量）
src/types.ts      TS 类型
src/input.ts      路径 / buffer 读取、文件名归一、格式判定
src/encoding.ts   BOM/UTF-16/UTF-8/GB18030 探测与容错解码
src/entities.ts   实体解码、属性 / 元素正则解析、markupToText
src/split.ts      标题识别、章号解析、splitChapters 纯函数
src/text.ts       parsePlainText
src/epub.ts       extractEpub（上游抽取 + 元数据/目录/封面/诊断）
src/inspect.ts    inspectFile
scripts/build.mjs     esbuild 打包主 bundle + 上游对比 oracle，写 build-meta/build-log
scripts/scan-bundle.mjs  27 项产物 / 残留扫描
scripts/bench.mjs    合成 120 章 EPUB / 200 章 TXT 基准
test/helpers.mjs     自写 ZIP（stored+deflate）与 EPUB 夹具构造器
test/upstream-reference-split.mjs  上游 controller 切分逻辑逐字 Oracle
test/01-epub.test.mjs / 02-text-split.test.mjs / 03-inspect-bundle.test.mjs
```

## 命令

```powershell
$env:Path="C:\Program Files\nodejs;$env:Path"
cd 'D:\工程\AI产物\娱乐\01_项目\Pagekin\安卓移植\host\import'
node scripts\build.mjs
node scripts\scan-bundle.mjs
node --test test/
node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json
node scripts\bench.mjs
```

## 已知差异与遗留

见验收记录 `安卓移植\验收\P2-10_EPUB与文本导入独立包_记录.md` §与上游差异 / §遗留。
