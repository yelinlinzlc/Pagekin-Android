// 书童 Pagekin · paper-ink 设计令牌（Jetpack Compose）
// 来源：src/styles/paper-ink/tokens.css、primitives.css、DESIGN.md
// 生成：安卓移植/设计交付/scripts/build_tokens.py（请勿手改）
// 说明：
//   - 颜色为 Android ARGB（0xAARRGGBB）；color-mix（sRGB / Oklab）已求值为近似色。
//   - 字号单位 sp；间距 / 圆角 / 控件尺寸单位 dp。
//   - 字体：标题与正文 Noto Serif SC（600 / 400），界面 Noto Sans SC（400 / 500 / 600），
//     数字 Instrument Serif Italic，等宽诊断 JetBrains Mono，手写 LXGW WenKai，拉丁 Inter。
//     字体文件见 设计交付/fonts；接入时用 FontFamily(Font(R.font.xxx)) 替换默认字体族。
package com.pagekin.design

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

data class PagekinColorScheme(
    val frame: Color,
    val sunken: Color,
    val surface: Color,
    val surface2: Color,
    val paper: Color,
    val ink: Color,
    val ink2: Color,
    val ink3: Color,
    val ink4: Color,
    val rule: Color,
    val ruleStrong: Color,
    val track: Color,
    val accent: Color,
    val accentHover: Color,
    val accentInk: Color,
    val accentSoft: Color,
    val accentLine: Color,
    val accentTrack: Color,
    val ok: Color,
    val okSoft: Color,
    val warn: Color,
    val warnSoft: Color,
    val danger: Color,
    val dangerInk: Color,
    val dangerSoft: Color,
    val dangerLine: Color,
    val scrim: Color,
    val layer: Color,
    val accentEdge: Color,
    val accentPress: Color,
    val accentBase: Color,
    val accentTop: Color,
    val accentHoverTop: Color,
    val hi: Color,
    val paperHi: Color,
    val paperTop: Color,
    val paperFoot: Color,
    val paperEdge: Color,
    val paperPress: Color,
    val edge: Color,
    val edgeStrong: Color,
    val lift: Color,
    val liftSoft: Color,
    val liftAccent: Color,
    val sink: Color,
    val wash: Color,
    val washStrong: Color,
    val dangerEdge: Color,
    val dangerHover: Color,
    val dangerPress: Color,
)

object PagekinColors {
    /** 浅色主题：tokens.css 的 .paper-ink 基础块 */
    val Light: PagekinColorScheme = PagekinColorScheme(
        frame = Color(0xFFEEEDE8),
        sunken = Color(0x0D17171A),
        surface = Color(0xFFF7F6F2),
        surface2 = Color(0xFFF1F0EC),
        paper = Color(0xFFFFFEFB),
        ink = Color(0xFF17171A),
        ink2 = Color(0xFF55555E),
        ink3 = Color(0xFF696972),
        ink4 = Color(0xFFA1A1A8),
        rule = Color(0x1217171A),
        ruleStrong = Color(0x2417171A),
        track = Color(0x1A17171A),
        accent = Color(0xFF2C4A8C),
        accentHover = Color(0xFF1F3870),
        accentInk = Color(0xFFFFFFFF),
        accentSoft = Color(0x172C4A8C),
        accentLine = Color(0x592C4A8C),
        accentTrack = Color(0x2E2C4A8C),
        ok = Color(0xFF2F6B4F),
        okSoft = Color(0x1A2F6B4F),
        warn = Color(0xFFB54708),
        warnSoft = Color(0x1AB54708),
        danger = Color(0xFFB42318),
        dangerInk = Color(0xFFFFFFFF),
        dangerSoft = Color(0x14B42318),
        dangerLine = Color(0x80B42318),
        scrim = Color(0x5917171A),
        layer = Color(0xFFFFFEFB),
        accentEdge = Color(0xFF263B6A),
        accentPress = Color(0xFF1E3261),
        accentBase = Color(0xFF23345A),
        accentTop = Color(0xFF324F90),
        accentHoverTop = Color(0xFF253E74),
        hi = Color(0x47FFFFFF),
        paperHi = Color(0xE6FFFFFF),
        paperTop = Color(0xFFFFFEFB),
        paperFoot = Color(0xFFFBFAF7),
        paperEdge = Color(0x2917171A),
        paperPress = Color(0xFFF1F0EC),
        edge = Color(0x7D17171A),
        edgeStrong = Color(0xA817171A),
        lift = Color(0x2917171A),
        liftSoft = Color(0x1A17171A),
        liftAccent = Color(0xB8263B6A),
        sink = Color(0x3317171A),
        wash = Color(0x0F17171A),
        washStrong = Color(0x1C17171A),
        dangerEdge = Color(0xB3B42318),
        dangerHover = Color(0xFF9E2118),
        dangerPress = Color(0xFF8B2019),
    )
    /** 深色主题：tokens.css 的 [data-theme="dark"] 覆盖块（未覆盖的派生令牌按深色基色重算） */
    val Dark: PagekinColorScheme = PagekinColorScheme(
        frame = Color(0xFF111113),
        sunken = Color(0x40000000),
        surface = Color(0xFF18181C),
        surface2 = Color(0xFF222228),
        paper = Color(0xFF1D1D22),
        ink = Color(0xFFE6E4DF),
        ink2 = Color(0xFFA3A2AB),
        ink3 = Color(0xFF8B8A93),
        ink4 = Color(0xFF5E5D66),
        rule = Color(0x14FFFFFF),
        ruleStrong = Color(0x29FFFFFF),
        track = Color(0x1AFFFFFF),
        accent = Color(0xFFA9BEF0),
        accentHover = Color(0xFFC2D1F5),
        accentInk = Color(0xFF111113),
        accentSoft = Color(0x24A9BEF0),
        accentLine = Color(0x73A9BEF0),
        accentTrack = Color(0x38A9BEF0),
        ok = Color(0xFF8CC3A2),
        okSoft = Color(0x248CC3A2),
        warn = Color(0xFFE7A869),
        warnSoft = Color(0x24E7A869),
        danger = Color(0xFFF08A7E),
        dangerInk = Color(0xFF111113),
        dangerSoft = Color(0x24F08A7E),
        dangerLine = Color(0x8CF08A7E),
        scrim = Color(0x8C000000),
        layer = Color(0xFF1D1D22),
        accentEdge = Color(0xFF6F7C9C),
        accentPress = Color(0xFF91A2CD),
        accentBase = Color(0xFF5A647D),
        accentTop = Color(0xFFABC0F1),
        accentHoverTop = Color(0xFFC4D2F5),
        hi = Color(0x80FFFFFF),
        paperHi = Color(0x0FFFFFFF),
        paperTop = Color(0xFF222227),
        paperFoot = Color(0xFF1D1D22),
        paperEdge = Color(0x8C000000),
        paperPress = Color(0xFF18181B),
        edge = Color(0x66E6E4DF),
        edgeStrong = Color(0x8FE6E4DF),
        lift = Color(0x80000000),
        liftSoft = Color(0x66000000),
        liftAccent = Color(0x8C000000),
        sink = Color(0x73000000),
        wash = Color(0x12E6E4DF),
        washStrong = Color(0x1FE6E4DF),
        dangerEdge = Color(0xB3F08A7E),
        dangerHover = Color(0xFFEF978C),
        dangerPress = Color(0xFFC37269),
    )

    fun of(darkTheme: Boolean): PagekinColorScheme = if (darkTheme) Dark else Light
}

object PagekinFontSizes {
    val fs11: TextUnit = 11.sp
    val fs12: TextUnit = 12.sp
    val fs13: TextUnit = 13.sp
    val fs14: TextUnit = 14.sp
    val fs16: TextUnit = 16.sp
    val fs20: TextUnit = 20.sp
    val fs24: TextUnit = 24.sp
    val fs30: TextUnit = 30.sp
    val fs36: TextUnit = 36.sp
    val prose: TextUnit = 18.sp
}

object PagekinTypography {
    // fontFamily 暂留空：界面接入随包字体后，统一为各 TextStyle 设置 FontFamily。
    // 对应字体族：headline* / dialogTitle / popoverTitle / noticeTitle / prose -> Noto Serif SC（标题 600）
    // ui / uiSm / uiXs -> Noto Sans SC；stat -> Instrument Serif（Italic）；mono -> JetBrains Mono。
    /** headline-lg：Noto Serif SC 600 */
    val headlineLg: TextStyle = TextStyle(fontSize = 36.sp, fontWeight = FontWeight.SemiBold)
    /** headline-md：Noto Serif SC 600 */
    val headlineMd: TextStyle = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.SemiBold)
    /** headline-sm：Noto Serif SC 600 */
    val headlineSm: TextStyle = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.SemiBold)
    /** dialog-title：Noto Serif SC 600 */
    val dialogTitle: TextStyle = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, lineHeight = 28.sp, letterSpacing = 0.4.sp)
    /** popover-title：Noto Serif SC 600 */
    val popoverTitle: TextStyle = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.4.sp, letterSpacing = 0.32.sp)
    /** notice-title：Noto Serif SC 600 */
    val noticeTitle: TextStyle = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, lineHeight = 22.4.sp, letterSpacing = 0.28.sp)
    /** prose：Noto Serif SC 400（行高 2.05，每行约 34em） */
    val prose: TextStyle = TextStyle(fontSize = 18.sp, fontWeight = FontWeight.Normal, lineHeight = 36.9.sp)
    /** ui：Noto Sans SC 400 */
    val ui: TextStyle = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Normal, lineHeight = 20.15.sp)
    /** ui-sm：Noto Sans SC 400 */
    val uiSm: TextStyle = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Normal, lineHeight = 18.6.sp)
    /** ui-xs：Noto Sans SC 400 */
    val uiXs: TextStyle = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Normal, lineHeight = 17.05.sp)
    /** stat：Instrument Serif Italic 400 */
    val stat: TextStyle = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.Normal, fontStyle = FontStyle.Italic, lineHeight = 33.sp)
    /** mono：JetBrains Mono 400 */
    val mono: TextStyle = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Normal)
}

object PagekinSpacing {
    val s1: Dp = 4.dp
    val s2: Dp = 8.dp
    val s3: Dp = 12.dp
    val s4: Dp = 16.dp
    val s5: Dp = 20.dp
    val s6: Dp = 24.dp
    val s8: Dp = 32.dp
    val s10: Dp = 40.dp
    val s12: Dp = 48.dp
    val s16: Dp = 64.dp
}

object PagekinRadius {
    val sm: Dp = 4.dp
    val base: Dp = 6.dp
    val control: Dp = 9.dp
    val lg: Dp = 10.dp
    val panel: Dp = 14.dp
    val pill: Dp = 999.dp
}

object PagekinLayout {
    val sheetWidth: Dp = 380.dp
    val sheetWidthWide: Dp = 620.dp
    val contentMinWidth: Dp = 600.dp
}

object PagekinSizes {
    /** primitives.css 按钮中号 .pi-btn / 输入框 .pi-input 高度；DESIGN.md 按钮默认中号 */
    val controlHeight: Dp = 36.dp
    /** primitives.css 按钮小号（.pi-btn 小号）/ 分段侧页标签高度 */
    val controlHeightSm: Dp = 28.dp
    /** primitives.css 按钮大号高度 */
    val controlHeightLg: Dp = 40.dp
    /** primitives.css .pi-input 高度 */
    val inputHeight: Dp = 36.dp
    /** primitives.css 菜单项 .pi-menu-item 高度 */
    val menuItemHeight: Dp = 34.dp
    /** primitives.css 分段切换项 .pi-seg-item 高度 */
    val segItemHeight: Dp = 26.dp
    /** primitives.css 分段侧页标签高度 */
    val sheetTabHeight: Dp = 28.dp
    /** primitives.css .pi-check-box 边长 */
    val checkboxSize: Dp = 16.dp
    /** primitives.css .pi-switch 高度 */
    val switchHeight: Dp = 18.dp
    /** primitives.css .pi-switch 滑块（::after） */
    val switchThumb: Dp = 14.dp
    /** primitives.css .pi-toast-mark 高度 */
    val toastMark: Dp = 24.dp
    /** primitives.css 小按钮 / 小图标按钮内 svg */
    val iconSm: Dp = 14.dp
    /** primitives.css 默认按钮、输入框、通知内 svg */
    val icon: Dp = 16.dp
    /** primitives.css 大按钮、对话框标记内 svg */
    val iconLg: Dp = 18.dp
    /** DESIGN.md 按钮、通知与对话框标记图标线宽 */
    val iconStroke: Dp = 1.75.dp
    /** DESIGN.md 按钮按下时下沉 1px */
    val pressOffset: Dp = 1.dp
    /** tokens.css focus-ring 第一层扩散 2px */
    val focusRingWidth: Dp = 2.dp
    /** tokens.css focus-ring 两层间距 2px（内层 2px，外层 4px） */
    val focusRingOffset: Dp = 2.dp
    /** Android 最小触控目标 48dp（Material / 无障碍基线，非桌面令牌） */
    val touchMin: Dp = 48.dp
}

object PagekinMotion {
    /** --ease：cubic-bezier(0.2, 0.8, 0.2, 1)，起步快、收尾慢 */
    val Ease: Easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1.0f)
    const val DurFastMs: Int = 140
    const val DurMs: Int = 220
    const val StateChangeMs: Int = 140
    const val SurfaceEnterMs: Int = 220
    const val SurfaceExitMs: Int = 140
}

object PagekinZIndex {
    const val Sheet: Int = 5
    const val Popover: Int = 15
    const val Scrim: Int = 10010
    const val Dialog: Int = 10011
    const val Prompt: Int = 10012
    const val Toast: Int = 10020
}

/** 单层阴影（对应 CSS box-shadow 的一层；offset / blur / spread 单位 dp）。多层按列表顺序叠加绘制。 */
data class PagekinShadowLayer(
    val offsetX: Dp,
    val offsetY: Dp,
    val blur: Dp,
    val spread: Dp,
    val color: Color,
)

object PagekinShadows {
    /** 浅色主题阴影（多层按 CSS 顺序） */
    object Light {
        /** focus-ring：0 0 0 2px var(--paper), 0 0 0 4px var(--accent) */
        val FocusRing: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 2.dp, color = Color(0xFFFFFEFB)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 4.dp, color = Color(0xFF2C4A8C)),
        )
        /** shadow-button：0 1px 2px rgba(23, 23, 26, .18) */
        val Button: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 1.dp, blur = 2.dp, spread = 0.dp, color = Color(0x2E17171A)),
        )
        /** shadow-panel：0 0 0 1px rgba(23, 23, 26, .07), 0 8px 24px -12px rgba(23, 23, 26, .16) */
        val Panel: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x1217171A)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 8.dp, blur = 24.dp, spread = (-12).dp, color = Color(0x2917171A)),
        )
        /** shadow-pop：0 0 0 1px rgba(23, 23, 26, .08), 0 16px 40px -12px rgba(23, 23, 26, .28) */
        val Pop: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x1417171A)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 16.dp, blur = 40.dp, spread = (-12).dp, color = Color(0x4717171A)),
        )
        /** shadow-seg：0 1px 2px rgba(23, 23, 26, .12) */
        val Seg: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 1.dp, blur = 2.dp, spread = 0.dp, color = Color(0x1F17171A)),
        )
        /** shadow-dialog：0 0 0 1px rgba(23, 23, 26, .08), 0 2px 6px -2px rgba(23, 23, 26, .08), 0 28px 56px -24px rgba(23, 23, 26, .42) */
        val Dialog: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x1417171A)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 2.dp, blur = 6.dp, spread = (-2).dp, color = Color(0x1417171A)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 28.dp, blur = 56.dp, spread = (-24).dp, color = Color(0x6B17171A)),
        )
    }
    /** 深色主题阴影（多层按 CSS 顺序） */
    object Dark {
        /** focus-ring：0 0 0 2px var(--paper), 0 0 0 4px var(--accent) */
        val FocusRing: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 2.dp, color = Color(0xFF1D1D22)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 4.dp, color = Color(0xFFA9BEF0)),
        )
        /** shadow-button：0 1px 2px rgba(0, 0, 0, .4) */
        val Button: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 1.dp, blur = 2.dp, spread = 0.dp, color = Color(0x66000000)),
        )
        /** shadow-panel：0 0 0 1px rgba(255, 255, 255, .06), 0 12px 32px -16px rgba(0, 0, 0, .7) */
        val Panel: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x0FFFFFFF)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 12.dp, blur = 32.dp, spread = (-16).dp, color = Color(0xB3000000)),
        )
        /** shadow-pop：0 0 0 1px rgba(255, 255, 255, .08), 0 20px 48px -12px rgba(0, 0, 0, .65) */
        val Pop: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x14FFFFFF)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 20.dp, blur = 48.dp, spread = (-12).dp, color = Color(0xA6000000)),
        )
        /** shadow-seg：0 1px 2px rgba(0, 0, 0, .5) */
        val Seg: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 1.dp, blur = 2.dp, spread = 0.dp, color = Color(0x80000000)),
        )
        /** shadow-dialog：0 0 0 1px rgba(255, 255, 255, .08), 0 2px 6px -2px rgba(0, 0, 0, .5), 0 32px 72px -24px rgba(0, 0, 0, .8) */
        val Dialog: List<PagekinShadowLayer> = listOf(
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 0.dp, blur = 0.dp, spread = 1.dp, color = Color(0x14FFFFFF)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 2.dp, blur = 6.dp, spread = (-2).dp, color = Color(0x80000000)),
            PagekinShadowLayer(offsetX = 0.dp, offsetY = 32.dp, blur = 72.dp, spread = (-24).dp, color = Color(0xCC000000)),
        )
    }
}
