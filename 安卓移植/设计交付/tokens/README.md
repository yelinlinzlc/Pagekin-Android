# 书童 Pagekin · 设计令牌（Android 交付）

从 `src/styles/paper-ink/tokens.css`（数值唯一来源）、`src/styles/paper-ink/primitives.css`（控件尺寸与排版角色补充）和 `DESIGN.md` 生成。除本 README 外，下面所有文件都由 `scripts/build_tokens.py` 生成，改令牌请改 `tokens.css` / `DESIGN.md` 后重新运行脚本，不要手改生成物。

```powershell
# 在 01_项目/Pagekin/安卓移植/设计交付 下
python -X utf8 scripts/build_tokens.py
```

## 文件清单

| 文件 | 用途 |
| --- | --- |
| `tokens.json` | 结构化令牌：浅色 / 深色两套 50 个颜色（来源、hex、argb、rgba、alpha）、6 组阴影（逐层解析）、字号阶梯、12 个排版角色、间距、圆角、布局宽度、动效、z-index、字体栈，以及 `raw` 里的 tokens.css 原始声明。 |
| `android/values/colors.xml` | 浅色颜色资源，50 个 `<color>`，全部 `pagekin_` 前缀。 |
| `android/values-night/colors.xml` | 深色颜色资源，同名 50 个 `<color>`，系统切到深色模式自动生效。 |
| `android/values/dimens.xml` | 间距（`pagekin_space_*`）、圆角（`pagekin_radius_*`）、布局宽度、控件高度 / 图标 / 描边 / 焦点环 / 触控最小尺寸。单位 dp。 |
| `android/values/type.xml` | 字号阶梯（`pagekin_text_*`，sp）与正文 / 界面行高（`pagekin_leading_*`，sp）。 |
| `android/AndroidTokens.kt` | Jetpack Compose 令牌：`PagekinColors.Light` / `.Dark`、`PagekinTypography`、`PagekinSpacing`、`PagekinRadius`、`PagekinLayout`、`PagekinSizes`、`PagekinMotion`、`PagekinZIndex`、`PagekinShadows.Light` / `.Dark`。 |
| `scripts/build_tokens.py`（位于 `设计交付/scripts/`） | 生成器：解析 CSS、求值 `color-mix`、输出以上全部文件。 |

### 接入 Android 工程

把 `android/values/` 与 `android/values-night/` 复制到 `app/src/main/res/`（或对应模块的 `res/`），把 `AndroidTokens.kt` 放进 Compose 源码（包名 `com.pagekin.design`，按工程改 `package` 或直接使用）。XML 资源命名全部以 `pagekin_` 开头，不会和工程已有 `color` / `dimen` 冲突；生成时已用 XML 解析器校验，`--` 不会出现在注释里。

`AndroidTokens.kt` 只依赖 Compose UI / Animation（`androidx.compose.ui.graphics.Color`、`androidx.compose.ui.text.TextStyle`、`androidx.compose.ui.unit.dp/sp`、`androidx.compose.animation.core.CubicBezierEasing`）。字体文件与 `fonts.css` 在 `设计交付/fonts/`，接入时用 `FontFamily(Font(R.font.xxx))` 替换 `PagekinTypography` 中默认的 `fontFamily`（生成时字体族留空，样式值保持准确）。

## 令牌映射

命名规则：CSS 变量去掉 `--` 后，`-` → `_` 前缀 `pagekin_` 就是 XML 资源名；Kotlin 字段名用驼峰（`accent-hover` → `accentHover`，`surface-2` → `surface2`，`ink-2` → `ink2`）。

### 颜色（50 个）

- 浅色：`tokens.css` 的 `.paper-ink { … }` 块。
- 深色：`.paper-ink[data-theme="dark"]` 覆盖块。**深色块没有重写的派生变量**（如 `--accent-top`、`--accent-hover-top`、`--danger-edge`、`--danger-hover`）按 CSS 语义用深色基色重新求值，而不是沿用浅色结果；`DESIGN.md` 深色表里的 `danger-hover` 与此一致。
- 资源名：`--accent-hover` → `@color/pagekin_accent_hover` → `PagekinColors.Light.accentHover`。

**值格式**

| 字段 | 格式 | 示例 |
| --- | --- | --- |
| tokens.json `hex` | 不透明 `#RRGGBB`，带 alpha 用 CSS 8 位 `#RRGGBBAA` | `#2C4A8C`、`#17171A7D` |
| tokens.json `argb` | 始终 8 位 Android ARGB `#AARRGGBB` | `#FF2C4A8C`、`#7D17171A` |
| XML `<color>` | 不透明 `#RRGGBB`，带 alpha `#AARRGGBB` | `#2C4A8C`、`#7D17171A` |
| Kotlin | `Color(0xAARRGGBB)` | `Color(0xFF2C4A8C)`、`Color(0x7D17171A)` |

alpha 一律按 `round_half_up(a × 255)` 量化，例如 `.07` → `0.07 × 255 = 17.85` → `18` = `0x12`。

**`color-mix` 的近似算法**

Android 颜色资源不能写 `color-mix()`，生成器按 CSS Color 5 公式求值到 8 位色：

- `in srgb`：按预乘 alpha 做 sRGB 通道线性插值；与 `transparent` 混色时等价于保留色相、乘 alpha（如 `ink 49% + transparent` → `#7D17171A`）。
- `in oklab`：sRGB → 线性 → Oklab（L、a、b）插值 → 回到线性 sRGB → gamma，再四舍五入到 8 位（如浅色 `accent-top = color-mix(in oklab, #2C4A8C 97%, white)` → `#324F90`）。
- `var(--x)` 形式的别名（`layer`、`paper-top`、`paper-press`、`paper-foot`）直接取目标变量在当套主题下的值。

派生令牌结果（XML 与 Kotlin 用的值；`#AARRGGBB` 表示带 alpha；每个值在 XML 里都有对应注释）：

| 令牌 | 浅色 | 深色 | 求值方式（浅/深） |
| --- | --- | --- | --- |
| `layer` | `#FFFEFB` | `#1D1D22` | alias `paper` |
| `accent-edge` | `#263B6A` | `#6F7C9C` | srgb color-mix |
| `accent-press` | `#1E3261` | `#91A2CD` | srgb color-mix |
| `accent-base` | `#23345A` | `#5A647D` | srgb color-mix |
| `accent-top` | `#324F90` | `#ABC0F1` | oklab color-mix |
| `accent-hover-top` | `#253E74` | `#C4D2F5` | oklab color-mix |
| `paper-top` | `#FFFEFB` | `#222227` | alias / oklab color-mix |
| `paper-foot` | `#FBFAF7` | `#1D1D22` | oklab color-mix / alias |
| `paper-edge` | `#2917171A` | `#8C000000` | srgb color-mix / rgba |
| `paper-press` | `#F1F0EC` | `#18181B` | alias / srgb color-mix |
| `edge` | `#7D17171A` | `#66E6E4DF` | srgb color-mix |
| `edge-strong` | `#A817171A` | `#8FE6E4DF` | srgb color-mix |
| `lift-accent` | `#B8263B6A` | `#8C000000` | srgb color-mix / rgba |
| `wash` | `#0F17171A` | `#12E6E4DF` | srgb color-mix |
| `wash-strong` | `#1C17171A` | `#1FE6E4DF` | srgb color-mix |
| `danger-edge` | `#B3B42318` | `#B3F08A7E` | srgb color-mix |
| `danger-hover` | `#9E2118` | `#EF978C` | srgb color-mix |
| `danger-press` | `#8B2019` | `#C37269` | srgb color-mix |

其余 32 个颜色是 `tokens.css` 里的字面量（`#RRGGBB` 或 `rgba()`），直接量化，无近似歧义：`frame`、`sunken`、`surface`、`surface-2`、`paper`、`ink`~`ink-4`、`rule`、`rule-strong`、`track`、`accent`~`accent-track`、`ok`/`warn`/`danger` 组、`scrim`、`hi`、`paper-hi`、`lift`、`lift-soft`、`sink`。完整两套数值见 `tokens.json`。

### 阴影（6 组，浅深各一套）

`--focus-ring`、`--shadow-button`、`--shadow-panel`、`--shadow-pop`、`--shadow-seg`、`--shadow-dialog`。`tokens.json` 的 `shadows.<theme>.<name>.layers[]` 逐层给出 `offsetX/offsetY/blur/spread/color`（单位 px，XML / Compose 里 1:1 用 dp）；`AndroidTokens.kt` 里是 `PagekinShadows.Light/Dark.FocusRing / Button / Panel / Pop / Seg / Dialog`，类型 `List<PagekinShadowLayer>`。CSS 阴影有负 spread（如 `-12px`），Compose 原生 `Modifier.shadow` 只支持单层且没有 spread，需要按这个列表用 `drawBehind` / 自定义 drawable 精确还原，或用 Material elevation 近似。`--focus-ring` 两层颜色引用 `--paper` 与 `--accent`，已按当套主题解析。

### 排版

- 字体栈：`--font-ui` → `Noto Sans SC`，`--font-display` / `--font-prose` → `Noto Serif SC`，`--font-num` → `Instrument Serif`，`--font-mono` → `JetBrains Mono`（未内置，回退系统等宽）。`:lang(en)` 的英文界面字体序列记录在 `tokens.json` 的 `fonts.langEn`。字体文件见 `../fonts/`。
- 字号阶梯 `--fs-11` ~ `--fs-36`：XML `@dimen/pagekin_text_*`，Kotlin `PagekinFontSizes.fs11` ~ `.fs36`；正文 `--prose-size` 18sp → `pagekin_text_prose` / `PagekinFontSizes.prose`。
- 行高：prose 2.05（18sp × 2.05 = 36.9sp → `pagekin_leading_prose`）；界面基础 1.55（`.paper-ink` 的 `font: 400 13px/1.55`）。
- 每行 34em（`--prose-measure`）用于限制正文宽度，记在 `tokens.json` 的 `typography.prose.measure`。

排版角色（`DESIGN.md` front matter 的 `typography` + `primitives.css` 的行高 / 字重 / 字距；Kotlin `PagekinTypography.*`）：

| 角色 | 字体令牌 | 字号 | 字号令牌 | 字重 | 行高 | 字距 | 样式 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `headline-lg` | `font-display` | 36px | `fs-36` | 600 | — | — | normal |
| `headline-md` | `font-display` | 30px | `fs-30` | 600 | — | — | normal |
| `headline-sm` | `font-display` | 24px | `fs-24` | 600 | — | — | normal |
| `dialog-title` | `font-display` | 20px | `fs-20` | 600 | 1.4 | 0.02em | normal |
| `popover-title` | `font-display` | 16px | `fs-16` | 600 | 1.4 | 0.02em | normal |
| `notice-title` | `font-display` | 14px | `fs-14` | 600 | 1.6 | 0.02em | normal |
| `prose` | `font-prose` | 18px | `prose-size` | 400 | 2.05 | — | normal |
| `ui` | `font-ui` | 13px | `fs-13` | 400 | 1.55 | — | normal |
| `ui-sm` | `font-ui` | 12px | `fs-12` | 400 | 1.55 | — | normal |
| `ui-xs` | `font-ui` | 11px | `fs-11` | 400 | 1.55 | — | normal |
| `stat` | `font-num` | 30px | `fs-30` | 400 | 1.1 | — | italic |
| `mono` | `font-mono` | 12px | `fs-12` | 400 | — | — | normal |

`headline-*` 字重 600 来自 `DESIGN.md`「标题。Noto Serif SC，字重 600」；`dialog-title` / `popover-title` / `notice-title` 的 600、行高与 0.02em 字距来自 `primitives.css`；`stat` 的 italic、400、30/1.1 来自 `.pi-stat-value`；`ui*` 的 400 / 1.55 来自 `.paper-ink` 基础声明。`DESIGN.md` 没给行高的标题角色不擅自补值（Kotlin 里未设 `lineHeight`）。

### 间距、圆角、布局与控件尺寸

| 类别 | tokens.css / primitives.css | XML | Kotlin |
| --- | --- | --- | --- |
| 间距 | `--s-1` 4、`--s-2` 8、`--s-3` 12、`--s-4` 16、`--s-5` 20、`--s-6` 24、`--s-8` 32、`--s-10` 40、`--s-12` 48、`--s-16` 64（px） | `pagekin_space_1` … `pagekin_space_16` | `PagekinSpacing.s1` … `s16` |
| 圆角 | `--radius-sm` 4、`--radius` 6、`--radius-control` 9、`--radius-lg` 10、`--radius-panel` 14、`--radius-pill` 999 | `pagekin_radius_sm`、`pagekin_radius`、`pagekin_radius_control`、`pagekin_radius_lg`、`pagekin_radius_panel`、`pagekin_radius_pill` | `PagekinRadius.sm` / `.base` / `.control` / `.lg` / `.panel` / `.pill` |
| 布局 | `--sheet-w` 380、`--sheet-w-wide` 620、`--content-min-w` 600 | `pagekin_sheet_w`、`pagekin_sheet_w_wide`、`pagekin_content_min_w` | `PagekinLayout.sheetWidth` / `.sheetWidthWide` / `.contentMinWidth` |
| 控件高度 | 按钮中号 / 输入框 36、小号 28、大号 40、菜单项 34、分段项 26、侧页标签 28、通知标记 24、勾选框 16、开关 18（滑块 14） | `pagekin_control_height` 36、`pagekin_control_height_sm` 28、`pagekin_control_height_lg` 40、`pagekin_input_height` 36、`pagekin_menu_item_height` 34、`pagekin_seg_item_height` 26、`pagekin_sheet_tab_height` 28、`pagekin_toast_mark` 24、`pagekin_checkbox_size` 16、`pagekin_switch_height` 18、`pagekin_switch_thumb` 14 | `PagekinSizes.*` 同名驼峰 |
| 图标与触控 | 图标 14 / 16 / 18、线宽 1.75、按下下沉 1、焦点环 2 + 间距 2、Android 最小触控 48dp | `pagekin_icon_sm`、`pagekin_icon`、`pagekin_icon_lg`、`pagekin_icon_stroke`、`pagekin_press_offset`、`pagekin_focus_ring_width`、`pagekin_focus_ring_offset`、`pagekin_touch_min` | `PagekinSizes.iconSm` / `.icon` / `.iconLg` / `.iconStroke` / `.pressOffset` / `.focusRingWidth` / `.focusRingOffset` / `.touchMin` |

控件尺寸中 48dp 触控基线是 Android 平台补充，其余取自 `primitives.css`（`.pi-btn`、`.pi-input`、`.pi-menu-item`、`.pi-seg-item`、`.pi-check-box`、`.pi-switch`、`.pi-toast-mark` 等）与 `DESIGN.md`。桌面 px 与 Android dp 按 1:1 映射，没有另设缩放系数。

### 动效与 z-index

- `--ease: cubic-bezier(.2, .8, .2, 1)` → `tokens.json` `motion.ease.cubicBezier = [0.2, 0.8, 0.2, 1]` → `PagekinMotion.Ease = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)`。
- `--dur-fast` 140ms、`--dur` 220ms → `PagekinMotion.DurFastMs` / `DurMs`。`DESIGN.md` 的动效角色：`state-change` 140ms、`surface-enter` 220ms、`surface-exit` 140ms，均为同一条曲线，对应 `StateChangeMs` / `SurfaceEnterMs` / `SurfaceExitMs`。
- `--z-sheet` 5、`--z-popover` 15、`--z-scrim` 10010、`--z-dialog` 10011、`--z-prompt` 10012、`--z-toast` 10020 → `PagekinZIndex.*`；Compose 里如需真实层级可用 `Modifier.zIndex(PagekinZIndex.Dialog.toFloat())`。

## 重新生成与校验

`build_tokens.py` 每次运行都会重写 `tokens.json` 和 `android/` 下全部生成物；生成 XML 时会用 `xml.etree.ElementTree` 解析校验，遇到未归类的顶层变量或缺少的令牌会直接报错。`tokens.json` 的 `raw` 段保留 `tokens.css` 的原始声明，方便对照。
