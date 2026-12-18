# 书童 Pagekin · 设计交付字体

由 `设计交付/scripts/subset_fonts.py` 从 `public/fonts/` 的原始字体生成，只写入 `设计交付/fonts/`。所有字体均为 SIL Open Font License 1.1，许可证副本在 `licenses/`。

```powershell
# 在 01_项目/Pagekin/安卓移植/设计交付 下（可重复执行）
python -X utf8 scripts/subset_fonts.py
# 可选：TTF 也用全量字符集（4 个中文字体合计约 24.78 MB，超过 20 MB 目标）
python -X utf8 scripts/subset_fonts.py --full-ttf
```

依赖：Python 3.12、fontTools 4.68.0、brotli 1.2.1（本机已装）。脚本不联网、不改源字体。

## 文件清单

| 文件 | 用途 |
| --- | --- |
| `fonts.css` | `@font-face` 集合，全部用相对路径 `./XXX.woff2`；字体族名 `Noto Serif SC`、`Noto Sans SC`、`LXGW WenKai`、`Instrument Serif`、`Inter`，另附与桌面版 `src/styles/paper-ink/fonts.css` 对应的 4 个拉丁标点变体（`Noto Sans SC Latin Quotes`、`Noto Serif SC Latin Quotes`、`Inter Latin Punctuation`、`Instrument Serif Latin Punctuation`）。原型 / WebView 直接 `<link rel="stylesheet" href="./fonts.css">`。 |
| `NotoSerifSC-VariableFont_wght.woff2` / `.ttf` | Noto Serif SC（衬线：标题 600、正文 400）；可变字体保留 `wght` 200–900，WOFF2 全量字符集，TTF 精简字符集（原生备用）。 |
| `NotoSansSC-VariableFont_wght.woff2` / `.ttf` | Noto Sans SC（界面无衬线）；保留 `wght` 100–900，WOFF2 全量、TTF 精简。 |
| `LXGWWenKai-Regular.woff2` / `.ttf` | 霞鹜文楷 Regular（400），手写补充；WOFF2 全量、TTF 精简。 |
| `LXGWWenKai-Medium.woff2` / `.ttf` | 霞鹜文楷 Medium（500），手写补充；WOFF2 全量、TTF 精简。 |
| `InstrumentSerif-Latin-Regular.woff2`、`InstrumentSerif-Latin-Italic.woff2` | Instrument Serif 原样复制（章节号 / 统计数字，regular + italic）。 |
| `Inter-VariableFont_opsz,wght.ttf`、`Inter-Italic-VariableFont_opsz,wght.ttf` | Inter 原始 TTF 原样复制（原生备用）。 |
| `Inter-VariableFont_opsz,wght.woff2`、`Inter-Italic-VariableFont_opsz,wght.woff2` | 同一份 Inter 无损转成 WOFF2 容器（字形、`opsz`/`wght` 轴不变），供 `fonts.css` 用。 |
| `charsets/woff2-full-unicodes.txt` | WOFF2 全量字符集的 `pyftsubset --unicodes-file` 清单（7,589 个码位，区间压缩格式）。 |
| `charsets/ttf-lite-unicodes.txt` | TTF 精简字符集的 unicode 清单（4,858 个码位）。 |
| `manifest.json` | 生成的清单：每个输出文件的大小、SHA-256、`maxp` 字形数、`cmap` 字符数、实际保留的 `fvar` 轴；字符集统计与合计大小。 |
| `licenses/` | 5 份 OFL 1.1 许可证副本（Instrument Serif、Inter、LXGW WenKai、Noto Sans SC、Noto Serif SC）。 |
| `设计交付/scripts/subset_fonts.py` | 生成脚本，内含字符集构造、项目用字列表、`pyftsubset` 调用、`fonts.css` 与 `manifest.json` 输出。 |

## 大小总表

### 中文字体（4 个字体，8 个输出文件）

| 字体 | 格式 | 字符集 | 原始 TTF | 输出大小 | 相对原始 |
| --- | --- | --- | ---: | ---: | ---: |
| Noto Serif SC（wght 200–900） | WOFF2 | full | 25,053,412 | 2,707,292（2.71 MB） | 10.8% |
| Noto Serif SC（wght 200–900） | TTF | lite | 25,053,412 | 3,381,088（3.38 MB） | 13.5% |
| Noto Sans SC（wght 100–900） | WOFF2 | full | 17,773,248 | 2,025,584（2.03 MB） | 11.4% |
| Noto Sans SC（wght 100–900） | TTF | lite | 17,773,248 | 2,441,312（2.44 MB） | 13.7% |
| LXGW WenKai Regular | WOFF2 | full | 25,575,676 | 1,643,744（1.64 MB） | 6.4% |
| LXGW WenKai Regular | TTF | lite | 25,575,676 | 2,147,392（2.15 MB） | 8.4% |
| LXGW WenKai Medium | WOFF2 | full | 25,379,848 | 1,673,068（1.67 MB） | 6.6% |
| LXGW WenKai Medium | TTF | lite | 25,379,848 | 2,137,692（2.14 MB） | 8.4% |
| **中文字体合计** | **WOFF2 ×4 + TTF ×4** | — | 93,782,184 | **18,157,172（18.16 MB）** | **19.4%** |

- **4 个中文字体输出合计 18,157,172 字节 = 18.16 MB（17.32 MiB）≤ 20 MB 目标**。
  - 其中 WOFF2（全量字符集）合计 8,049,688 字节 = 8.05 MB；
  - TTF（精简字符集）合计 10,107,484 字节 = 10.11 MB。
- 之所以 TTF 用精简字符集：WOFF2 全量 + TTF 全量时，实测 4 个 TTF 为 16,733,676 字节（16.73 MB），与 8.05 MB 的 WOFF2 合计 24,783,364 字节（24.78 MB），会超过 20 MB。现在 WOFF2（WebView / 原型主用）保留完整字符集，TTF（原生备用）保留一级 + 项目常用二级 + 项目日文汉字，合计压到 18.16 MB。需要全量原生 TTF 时加 `--full-ttf` 重跑。

### 拉丁字体（2 个字体，6 个文件）

| 字体 | 格式 | 原始大小 | 输出大小 |
| --- | --- | ---: | ---: |
| Instrument Serif Regular | WOFF2 | 21,032 | 21,032（原样复制） |
| Instrument Serif Italic | WOFF2 | 22,128 | 22,128（原样复制） |
| Inter Regular（opsz 14–32, wght 100–900） | TTF | 874,708 | 874,708（原样复制） |
| Inter Regular | WOFF2 | 874,708 | 348,932（容器转换） |
| Inter Italic（opsz 14–32, wght 100–900） | TTF | 904,532 | 904,532（原样复制） |
| Inter Italic | WOFF2 | 904,532 | 385,192（容器转换） |
| **拉丁字体合计** | — | — | **2,556,524（2.56 MB）** |

`fonts/` 下全部字体文件（中文 8 个 + 拉丁 6 个）合计 20,713,696 字节 = 20.71 MB；`fonts.css`、`manifest.json`、`charsets/`、`licenses/`、本 README 不计入字体大小。

## 字符集

| 组成 | 码位数 | 说明 |
| --- | ---: | --- |
| ASCII 可打印 | 95 | `U+0020–007E` |
| 常用西文标点 / 符号 | 84 | Latin-1 常用 12 个（`£ ¥ § © ® ° ± · × ÷ €` 等）；General Punctuation 32 个（`– — ‘ ’ “ ” „ † ‡ • … ‰ ′ ″ ‹ › ※`、em space、thin space 等）；带圈数字 `①–⑳` 20 个；箭头 / 数学 / 图形符号 20 个（`← ↑ → ↓ ↔ ⇔ − √ ≈ ≠ ≤ ≥ ■ □ ○ ● ★ ☆ ✓ ✕`） |
| CJK 符号与标点 | 64 | `U+3000–303F`：`　、。〃々〆〇〈〉《》「」『』【】〔〕〖〗〜・ー` 等 |
| 平假名 / 片假名 | 192 | `U+3040–309F`、`U+30A0–30FF` |
| 全角 ASCII 与全角货币 | 100 | `U+FF01–FF5E`（94 个）、`U+FFE0–FFE5`（6 个） |
| GB2312 第 1 区符号（去重后新增） | 38 | 与前面集合取并集后新增：`¤ ¨ ˇ ˉ ℃ № ∈ ∏ ∑ ∝ ∞ ∠ ∥ ∧ ∨ ∩ ∪ ∫ ∮ ∴ ∵ ∶ ∷ ∽ ≌ ≡ ≮ ≯ ⊙ ⊥ ⌒ ▲ △ ◆ ◇ ◎ ♀ ♂`（GB2312 第 1 区共 94 个符号，其余 56 个与 ASCII / 标点 / 箭头符号重复） |
| 基础符号小计（去重） | **573** | 上表并集，四种中文字体共用 |
| GB2312 汉字 | **6,763** | 由脚本按 GB2312 双字节枚举校验：一级 3,755 字（16–55 区）+ 二级 3,008 字（56–87 区） |
| 项目用 GB2312 二级汉字 | **277** | Pagekin 现有 `src/`、`docs/` 等中文文案里实际出现的二级字（如 黛、瑾、簪、岚、扉、琥珀、麒麟 等）；嵌入脚本并运行时扫描取并集 |
| 项目用 GB2312 之外汉字 | **253** | 项目现有文本（主要是日文界面文案）出现的 GB2312 外汉字，如 `両 並 伝 個 備 傷 剣 図 圧 執 変 実 対 導 層 巻 広 強 従 復 悪 愛 態 戦 晩 書 東 検 構 標 権 機 欄 歴 毎 気 決 満 現 環 異 発 盤 確 礎` 等；嵌入脚本并运行时扫描取并集 |
| **WOFF2 全量字符集（full）** | **7,589** | 基础 573 + GB2312 汉字 6,763 + 项目用 GB2312 外汉字 253 |
| **TTF 精简字符集（lite）** | **4,858** | 基础 573 + GB2312 一级 3,755 + 项目用二级 277 + 项目用 GB2312 外汉字 253 |

实际写入字体的 `cmap` 数略少于请求码位：WOFF2 为 7,580–7,581，TTF 为 4,849–4,850。差异来自原字体本身没有的少数码位（如 `U+2017/201B/201F/2023/2024`、部分古假名 `U+3040/3097/3098`、`✕ U+2715`、`鿿 U+9FFF` 等），子集化不会新增字形；`manifest.json` 的 `inspect.cmapCount` 记录了每个文件的实际值。

字符集取舍说明：

- WOFF2 面向 WebView / 原型，覆盖整个 GB2312（6,763 字）+ 假名 + 项目现有中文 / 日文用字，常见长篇小说用字不会缺字。
- TTF 定位为原生备用，字符集为 GB2312 一级 3,755 字（覆盖现代汉语约 99.5% 用字）+ 项目实际用到的二级字与日文汉字；默认不含其余约 2,700 个二级字。原生层若必须显示全量二级字，请改用 WebView 加载 WOFF2，或运行 `--full-ttf` 生成全量 TTF（超出 20 MB）。
- 默认字符集不含 GB2312 之外的生僻字（项目现有文案用到的 253 个除外）与 emoji；GB2312 之外的额外生僻字需扩充脚本中的字符集后重跑。

## pyftsubset 复现命令

脚本内部等价于：

```powershell
# 中文字体 WOFF2（全量）：以 Noto Serif SC 为例
python -X utf8 -m fontTools.subset "public/fonts/NotoSerifSC-VariableFont_wght.ttf" `
  --unicodes-file="设计交付/fonts/charsets/woff2-full-unicodes.txt" `
  --output-file="设计交付/fonts/NotoSerifSC-VariableFont_wght.woff2" `
  --flavor=woff2 --layout-features+=pwid

# 中文字体 TTF（精简；--full-ttf 时改用 woff2-full-unicodes.txt）
python -X utf8 -m fontTools.subset "public/fonts/NotoSerifSC-VariableFont_wght.ttf" `
  --unicodes-file="设计交付/fonts/charsets/ttf-lite-unicodes.txt" `
  --output-file="设计交付/fonts/NotoSerifSC-VariableFont_wght.ttf" `
  --layout-features+=pwid
```

其余三个中文字体同理（`NotoSansSC-VariableFont_wght`、`LXGWWenKai-Regular`、`LXGWWenKai-Medium`）。要点：

- 保留全部默认 layout features，并追加 `pwid`（比例标点，`Noto Sans SC Latin Quotes` / `Noto Serif SC Latin Quotes` 的 `font-feature-settings: "pwid"` 需要；对 LXGW WenKai 无影响）。未使用 `--layout-features=*`（避免 `aalt` 等把多余替代字形带回来），未用 `--no-hinting`（Noto 可变字体主要在 `gvar`，不用 hinting 也省不了多少）。
- Noto Serif SC / Noto Sans SC 保留 `fvar`（`wght` 轴）与 `gvar`，WOFF2 与 TTF 都是可变字体，不需要按字重实例化成多个静态文件。Inter 保留 `opsz`、`wght` 两个轴。
- Instrument Serif 的两个 woff2 与 Inter 的两个 TTF 直接复制；Inter 的 woff2 用 `fontTools.ttLib.TTFont(...).flavor = "woff2"` 无损转换容器（`Inter-VariableFont_opsz,wght.ttf` 874,708 → `.woff2` 348,932；Italic 904,532 → 385,192）。转换时设 `recalcTimestamp = False`，不修改 `head.modified`，因此重复运行字节级一致。
- 重复运行会覆盖全部生成文件；`manifest.json` 内含每个输出的 SHA-256 可供核对。
- 重新生成后如果源字体或字符集有变，请同步更新本 README 的大小表与 `tokens/README.md` 中引用的字体大小（如有）。

## 字符集构造（脚本内逻辑）

1. `gb2312_hanzi()`：遍历双字节编码 `0xB0–0xF7` × `0xA1–0xFE`，用 `bytes([hi, lo]).decode("gb2312")` 解码，落在 `U+4E00–U+9FFF` 的即汉字；`0xB0–0xD7` 为一级（3,755 字），`0xD8–0xF7` 为二级（3,008 字）。断言总数 3,755 + 3,008 才继续。
2. `base_codepoints()`：ASCII、西文标点与符号、CJK 标点、假名、全角形式、箭头 / 数学 / 图形符号，以及 GB2312 第 1 区符号。
3. 项目用字：`scan_project_hanzi()` 扫描 `01_项目/Pagekin` 下 `.ts/.tsx/.js/.mjs/.json/.md/.css/.html/.yml/.svg/.xml/.txt` 等文本（排除 `node_modules`、`.git`、`dist`、`build` 等以及本交付目录 `设计交付/`，避免扫描到生成的 README 反馈污染），收集出现在二级的汉字与 GB2312 之外的 BMP 汉字；并与脚本内嵌的 277 + 253 字列表取并集，保证脚本离开本仓库也能复现同一字符集。
4. `full = base ∪ 一级 ∪ 二级 ∪ 项目 GB2312 外汉字`；`lite = base ∪ 一级 ∪ 项目二级 ∪ 项目 GB2312 外汉字`。

## fonts.css 用法

```html
<link rel="stylesheet" href="./fonts.css">
<style>
  body { font-family: "Noto Sans SC", system-ui, sans-serif; }
  .headline { font-family: "Noto Serif SC", serif; font-weight: 600; }
  .prose { font-family: "Noto Serif SC", serif; font-size: 18px; line-height: 2.05; max-width: 34em; }
  .num { font-family: "Instrument Serif", serif; font-style: italic; }
  .handwrite { font-family: "LXGW WenKai", serif; }
</style>
```

- Noto Serif SC 声明 `font-weight: 200 900`（源字体 `wght` 轴实际范围 200–900；桌面 `src/styles/paper-ink/fonts.css` 写的是 `100 900`，浏览器会自行夹取，二者视觉一致）。
- Noto Sans SC `100 900`，LXGW WenKai 400 / 500，Instrument Serif 400 normal / italic，Inter 100 900 normal / italic。
- 另含 4 个拉丁标点 `@font-face`：`Noto Sans SC Latin Quotes` / `Noto Serif SC Latin Quotes` 打开 `pwid` 且只覆盖 `U+2018-2019, U+201C-201D`；`Inter Latin Punctuation` / `Instrument Serif Latin Punctuation` 覆盖 `U+2026, U+00B7, U+2022`。与 `DESIGN.md` 的英文界面字体序列对应，可选项。

## 许可与合规

- Noto Serif SC、Noto Sans SC、LXGW WenKai、Inter、Instrument Serif 均为 SIL Open Font License 1.1；完整许可证文本已复制到 `licenses/`，发布安装包时需随附（`public/fonts/THIRD_PARTY_NOTICES.md` 为原项目声明）。
- LXGW WenKai 的 OFL 附加许可明确允许对原始字体做子集化或转换为 WOFF/WOFF2 用于 Web 字体分发（前提是这些修改版本不作为可安装的桌面字体单独分发）。本交付里的 LXGW TTF 是嵌入 Android 应用的备用资源，不单独作为桌面字体分发；若单独再分发字体文件，请遵守 `licenses/LXGWWenKai-OFL-1.1.txt` 的保留字体名条款。
- Inter 的 WOFF2 只是同字体容器转换，未改动字形数据。
