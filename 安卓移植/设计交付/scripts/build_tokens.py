#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""书童 Pagekin · paper-ink 设计令牌生成器。

读取（只读，不修改）：
  - 01_项目/Pagekin/src/styles/paper-ink/tokens.css   （数值唯一来源）
  - 01_项目/Pagekin/src/styles/paper-ink/primitives.css（排版角色的行高/字重，补充信息）
  - 01_项目/Pagekin/DESIGN.md                         （typography / motion 角色、设计规则）

输出（仅写入 01_项目/Pagekin/安卓移植/设计交付/tokens/）：
  - tokens.json
  - android/values/colors.xml           浅色颜色资源
  - android/values-night/colors.xml     深色颜色资源
  - android/values/dimens.xml           间距 / 圆角 / 布局 / 控件与触控尺寸
  - android/values/type.xml             字号 / 行高
  - android/AndroidTokens.kt            Jetpack Compose 令牌对象（浅色 + 深色）

（同目录 README.md 为手写说明，不由脚本覆盖。）
可重复执行：python -X utf8 scripts/build_tokens.py
"""
from __future__ import annotations

import json
import math
import re
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# ---------------------------------------------------------------------------
# 路径
# ---------------------------------------------------------------------------
DELIVERY = Path(__file__).resolve().parent.parent          # .../Pagekin/安卓移植/设计交付
PROJECT = DELIVERY.parent.parent                            # .../Pagekin (src/、public/、DESIGN.md 所在)
STYLE_DIR = PROJECT / "src" / "styles" / "paper-ink"
TOKENS_CSS = STYLE_DIR / "tokens.css"
PRIMITIVES_CSS = STYLE_DIR / "primitives.css"
DESIGN_MD = PROJECT / "DESIGN.md"
OUT_DIR = DELIVERY / "tokens"
ANDROID_DIR = OUT_DIR / "android"
VALUES_DIR = ANDROID_DIR / "values"
NIGHT_DIR = ANDROID_DIR / "values-night"

# ---------------------------------------------------------------------------
# 令牌清单（与 tokens.css 对应）
# ---------------------------------------------------------------------------
COLOR_ORDER = [
    # 纸与墨
    "frame", "sunken", "surface", "surface-2", "paper",
    "ink", "ink-2", "ink-3", "ink-4", "rule", "rule-strong", "track",
    # 黛蓝强调色
    "accent", "accent-hover", "accent-ink", "accent-soft", "accent-line", "accent-track",
    # 语义色
    "ok", "ok-soft", "warn", "warn-soft", "danger", "danger-ink", "danger-soft", "danger-line",
    # 遮罩与浮层底
    "scrim", "layer",
    # 派生色（color-mix / var）
    "accent-edge", "accent-press", "accent-base", "accent-top", "accent-hover-top",
    "hi", "paper-hi", "paper-top", "paper-foot", "paper-edge", "paper-press",
    "edge", "edge-strong", "lift", "lift-soft", "lift-accent", "sink", "wash", "wash-strong",
    "danger-edge", "danger-hover", "danger-press",
]
SHADOW_ORDER = [
    "focus-ring", "shadow-button", "shadow-panel", "shadow-pop", "shadow-seg", "shadow-dialog",
]
FS_ORDER = [11, 12, 13, 14, 16, 20, 24, 30, 36]
SPACE_ORDER = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16]
RADIUS_ORDER = ["radius-sm", "radius", "radius-control", "radius-lg", "radius-panel", "radius-pill"]
FONT_TOKENS = ["font-ui", "font-display", "font-prose", "font-num", "font-mono"]
Z_ORDER = ["z-sheet", "z-popover", "z-scrim", "z-dialog", "z-prompt", "z-toast"]
LAYOUT_TOKENS = ["sheet-w", "sheet-w-wide", "content-min-w"]
MOTION_TOKENS = ["ease", "dur-fast", "dur"]

# 由 primitives.css / DESIGN.md 补充的排版角色信息
ROLE_EXTRAS = {
    "headline-lg": {"weight": 600},
    "headline-md": {"weight": 600},
    "headline-sm": {"weight": 600},
    "dialog-title": {"weight": 600, "lineHeight": 1.4, "letterSpacing": "0.02em"},
    "popover-title": {"weight": 600, "lineHeight": 1.4, "letterSpacing": "0.02em"},
    "notice-title": {"weight": 600, "lineHeight": 1.6, "letterSpacing": "0.02em"},
    "prose": {"weight": 400},
    "ui": {"weight": 400, "lineHeight": 1.55},
    "ui-sm": {"weight": 400, "lineHeight": 1.55},
    "ui-xs": {"weight": 400, "lineHeight": 1.55},
    "stat": {"weight": 400, "fontStyle": "italic", "lineHeight": 1.1},
    "mono": {"weight": 400},
}
ROLE_TOKENS = {
    "headline-lg": ("font-display", "fs-36"),
    "headline-md": ("font-display", "fs-30"),
    "headline-sm": ("font-display", "fs-24"),
    "dialog-title": ("font-display", "fs-20"),
    "popover-title": ("font-display", "fs-16"),
    "notice-title": ("font-display", "fs-14"),
    "prose": ("font-prose", "prose-size"),
    "ui": ("font-ui", "fs-13"),
    "ui-sm": ("font-ui", "fs-12"),
    "ui-xs": ("font-ui", "fs-11"),
    "stat": ("font-num", "fs-30"),
    "mono": ("font-mono", "fs-12"),
}

# 控件 / 触控尺寸（来自 primitives.css 与 DESIGN.md；桌面 px 直接映射为 Android dp）
CONTROL_SIZES = [
    ("control_height", 36, "primitives.css 按钮中号 .pi-btn / 输入框 .pi-input 高度；DESIGN.md 按钮默认中号"),
    ("control_height_sm", 28, "primitives.css 按钮小号（.pi-btn 小号）/ 分段侧页标签高度"),
    ("control_height_lg", 40, "primitives.css 按钮大号高度"),
    ("input_height", 36, "primitives.css .pi-input 高度"),
    ("menu_item_height", 34, "primitives.css 菜单项 .pi-menu-item 高度"),
    ("seg_item_height", 26, "primitives.css 分段切换项 .pi-seg-item 高度"),
    ("sheet_tab_height", 28, "primitives.css 分段侧页标签高度"),
    ("checkbox_size", 16, "primitives.css .pi-check-box 边长"),
    ("switch_height", 18, "primitives.css .pi-switch 高度"),
    ("switch_thumb", 14, "primitives.css .pi-switch 滑块（::after）"),
    ("toast_mark", 24, "primitives.css .pi-toast-mark 高度"),
    ("icon_sm", 14, "primitives.css 小按钮 / 小图标按钮内 svg"),
    ("icon", 16, "primitives.css 默认按钮、输入框、通知内 svg"),
    ("icon_lg", 18, "primitives.css 大按钮、对话框标记内 svg"),
    ("icon_stroke", 1.75, "DESIGN.md 按钮、通知与对话框标记图标线宽"),
    ("press_offset", 1, "DESIGN.md 按钮按下时下沉 1px"),
    ("focus_ring_width", 2, "tokens.css focus-ring 第一层扩散 2px"),
    ("focus_ring_offset", 2, "tokens.css focus-ring 两层间距 2px（内层 2px，外层 4px）"),
    ("touch_min", 48, "Android 最小触控目标 48dp（Material / 无障碍基线，非桌面令牌）"),
]

# ---------------------------------------------------------------------------
# CSS 解析
# ---------------------------------------------------------------------------
def strip_comments(css: str) -> str:
    return re.sub(r"/\*.*?\*/", "", css, flags=re.S)


def parse_blocks(css: str):
    return [(m.group(1).strip(), m.group(2)) for m in re.finditer(r"([^{}]+)\{([^{}]*)\}", css)]


def extract_vars(block: str):
    out = {}
    for m in re.finditer(r"(--[A-Za-z0-9-]+)\s*:\s*([^;]+);", block):
        out[m.group(1)] = " ".join(m.group(2).split())
    return out


def read_tokens_css():
    css = strip_comments(TOKENS_CSS.read_text(encoding="utf-8"))
    blocks = parse_blocks(css)
    light, lang_en, dark, root_font = {}, {}, {}, None
    for sel, body in blocks:
        sel_norm = " ".join(sel.split())
        if sel_norm == ".paper-ink":
            light.update(extract_vars(body))
            fm = re.search(r"(?:^|;)\s*font\s*:\s*([^;]+);", body)
            if fm:
                root_font = " ".join(fm.group(1).split())
        elif ":lang(en)" in sel_norm:
            lang_en.update(extract_vars(body))
        elif 'data-theme="dark"' in sel_norm:
            dark.update(extract_vars(body))
    if not light or not dark:
        raise RuntimeError("tokens.css 结构无法识别：缺少浅色或深色块")
    return light, dark, lang_en, root_font


def parse_design_roles():
    """从 DESIGN.md front matter 的 typography: 段读取角色（fontFamily/fontSize/lineHeight）。"""
    text = DESIGN_MD.read_text(encoding="utf-8")
    m = re.search(r"^typography:\s*$(.*?)^rounded:\s*$", text, flags=re.M | re.S)
    if not m:
        raise RuntimeError("DESIGN.md 中未找到 typography 段")
    roles = {}
    current = None
    for line in m.group(1).splitlines():
        rm = re.match(r"^  ([A-Za-z0-9-]+):\s*$", line)
        if rm:
            current = rm.group(1)
            roles[current] = {}
            continue
        pm = re.match(r"^    ([A-Za-z0-9]+):\s*(.*?)\s*$", line)
        if pm and current:
            val = pm.group(2)
            if len(val) >= 2 and val[0] == "'" and val[-1] == "'":
                val = val[1:-1]
            roles[current][pm.group(1)] = val
    return roles


def parse_design_motion():
    text = DESIGN_MD.read_text(encoding="utf-8")
    m = re.search(r"^motion:\s*$(.*?)^# paper-ink-tokens:end", text, flags=re.M | re.S)
    if not m:
        return {}
    roles = {}
    current = None
    for line in m.group(1).splitlines():
        rm = re.match(r"^  ([A-Za-z0-9-]+):\s*$", line)
        if rm:
            current = rm.group(1)
            roles[current] = {}
            continue
        pm = re.match(r"^    ([A-Za-z0-9]+):\s*(.*?)\s*$", line)
        if pm and current:
            val = pm.group(2).strip("'")
            roles[current][pm.group(1)] = val
    return roles


# ---------------------------------------------------------------------------
# 颜色求值（sRGB / Oklab 的 color-mix 与 rgba/var 解析）
# ---------------------------------------------------------------------------
class Color:
    __slots__ = ("r", "g", "b", "a")

    def __init__(self, r, g, b, a=1.0):
        self.r, self.g, self.b, self.a = float(r), float(g), float(b), float(a)

    def __repr__(self):
        return f"Color({self.r:.2f},{self.g:.2f},{self.b:.2f},{self.a:.3f})"


def split_top_level(s: str, sep=","):
    out, buf, depth = [], [], 0
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == sep and depth == 0:
            out.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    out.append("".join(buf).strip())
    return out


def split_ws_top_level(s: str):
    out, buf, depth = [], [], 0
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch.isspace() and depth == 0:
            if buf:
                out.append("".join(buf))
                buf = []
        else:
            buf.append(ch)
    if buf:
        out.append("".join(buf))
    return out


def parse_alpha(text: str) -> float:
    t = text.strip()
    if t.endswith("%"):
        return float(t[:-1]) / 100.0
    return float(t)


def parse_color_literal(text: str) -> Color:
    t = text.strip()
    low = t.lower()
    if low == "transparent":
        return Color(0, 0, 0, 0.0)
    if low == "white":
        return Color(255, 255, 255, 1.0)
    if low == "black":
        return Color(0, 0, 0, 1.0)
    m = re.match(r"^#([0-9a-fA-F]{3,8})$", t)
    if m:
        h = m.group(1)
        if len(h) in (3, 4):
            r, g, b = [int(ch * 2, 16) for ch in h[:3]]
            a = int(h[3] * 2, 16) / 255.0 if len(h) == 4 else 1.0
            return Color(r, g, b, a)
        if len(h) == 6:
            return Color(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 1.0)
        if len(h) == 8:
            return Color(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(h[6:8], 16) / 255.0)
    m = re.match(r"^rgba?\((.*)\)$", t, flags=re.I)
    if m:
        parts = split_top_level(m.group(1))
        if len(parts) not in (3, 4):
            raise ValueError(f"无法解析颜色: {text!r}")
        rgb = []
        for p in parts[:3]:
            if p.endswith("%"):
                rgb.append(float(p[:-1]) * 2.55)
            else:
                rgb.append(float(p))
        a = parse_alpha(parts[3]) if len(parts) == 4 else 1.0
        return Color(rgb[0], rgb[1], rgb[2], a)
    raise ValueError(f"无法解析颜色: {text!r}")


def srgb_to_linear(c: float) -> float:
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c: float) -> float:
    c = min(max(c, 0.0), 1.0)
    return (12.92 * c if c <= 0.0031308 else 1.055 * (c ** (1 / 2.4)) - 0.055) * 255.0


def srgb_to_oklab(col: Color):
    r, g, b = (srgb_to_linear(col.r), srgb_to_linear(col.g), srgb_to_linear(col.b))
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l_, m_, s_ = (math.copysign(abs(v) ** (1 / 3), v) for v in (l, m, s))
    L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
    A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
    B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    return L, A, B


def oklab_to_srgb(L: float, A: float, B: float) -> Color:
    l_ = L + 0.3963377774 * A + 0.2158037573 * B
    m_ = L - 0.1055613458 * A - 0.0638541728 * B
    s_ = L - 0.0894841775 * A - 1.2914855480 * B
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    return Color(linear_to_srgb(r), linear_to_srgb(g), linear_to_srgb(b), 1.0)


def mix_colors(c1: Color, c2: Color, w1: float, w2: float, alpha_mult: float, space: str) -> Color:
    a = w1 * c1.a + w2 * c2.a
    if a <= 1e-12:
        return Color(0, 0, 0, 0.0)
    if space == "srgb":
        r = (w1 * c1.a * c1.r + w2 * c2.a * c2.r) / a
        g = (w1 * c1.a * c1.g + w2 * c2.a * c2.g) / a
        b = (w1 * c1.a * c1.b + w2 * c2.a * c2.b) / a
        return Color(min(max(r, 0), 255), min(max(g, 0), 255), min(max(b, 0), 255), a * alpha_mult)
    if space == "oklab":
        L1, A1, B1 = srgb_to_oklab(c1)
        L2, A2, B2 = srgb_to_oklab(c2)
        L = (w1 * c1.a * L1 + w2 * c2.a * L2) / a
        A = (w1 * c1.a * A1 + w2 * c2.a * A2) / a
        B = (w1 * c1.a * B1 + w2 * c2.a * B2) / a
        out = oklab_to_srgb(L, A, B)
        return Color(out.r, out.g, out.b, a * alpha_mult)
    raise ValueError(f"不支持的 color-mix 色彩空间: {space}")


class ThemeResolver:
    def __init__(self, decls: dict, label: str):
        self.decls = decls
        self.label = label
        self.cache = {}

    def resolve_token(self, token: str, stack=()):
        if token in self.cache:
            return self.cache[token]
        if token in stack:
            raise RuntimeError(f"颜色循环引用: {' -> '.join(stack + (token,))}")
        key = "--" + token
        if key not in self.decls:
            raise KeyError(f"{self.label} 缺少变量 {key}")
        col, origin = self.resolve_expr(self.decls[key], stack + (token,))
        self.cache[token] = (col, origin)
        return col, origin

    def resolve_expr(self, expr: str, stack=()):
        s = expr.strip()
        if s.startswith("var(") and s.endswith(")"):
            inner = s[4:-1].strip()
            token = inner[2:] if inner.startswith("--") else inner
            col, _ = self.resolve_token(token, stack)
            return col, "alias"
        if s.startswith("color-mix(") and s.endswith(")"):
            inner = s[len("color-mix("):-1]
            parts = split_top_level(inner)
            space_m = re.match(r"^in\s+([a-zA-Z]+)$", parts[0].strip())
            if not space_m:
                raise ValueError(f"无法解析 color-mix: {expr!r}")
            space = space_m.group(1).lower()
            if len(parts) != 3:
                raise ValueError(f"color-mix 仅支持两色: {expr!r}")
            stops = []
            for stop in parts[1:]:
                stop = stop.strip()
                pm = re.match(r"^(.*?)\s+([0-9.]+)%$", stop)
                if pm:
                    col_expr, pct = pm.group(1).strip(), float(pm.group(2))
                else:
                    col_expr, pct = stop, None
                col, _ = self.resolve_expr(col_expr, stack)
                stops.append((col, pct))
            (c1, p1), (c2, p2) = stops
            if p1 is None and p2 is None:
                p1 = p2 = 50.0
            elif p1 is None:
                p1 = 100.0 - p2
            elif p2 is None:
                p2 = 100.0 - p1
            total = p1 + p2
            if total <= 0:
                raise ValueError(f"color-mix 百分比无效: {expr!r}")
            alpha_mult = 1.0 if total >= 100.0 else total / 100.0
            col = mix_colors(c1, c2, p1 / total, p2 / total, alpha_mult, space)
            return col, f"color-mix({space})"
        return parse_color_literal(s), "literal"


def half_up(x: float) -> int:
    return int(math.floor(x + 0.5))


def clamp8(x) -> int:
    return max(0, min(255, int(x)))


def fmt_num(x) -> str:
    if isinstance(x, float) and x.is_integer():
        x = int(x)
    return str(x)


def fmt_alpha(a: float) -> str:
    s = f"{a:.4f}".rstrip("0").rstrip(".")
    return s if s else "0"


def finalize_color(col: Color, source: str, origin: str) -> dict:
    r8, g8, b8 = clamp8(half_up(col.r)), clamp8(half_up(col.g)), clamp8(half_up(col.b))
    a8 = clamp8(half_up(col.a * 255.0))
    rgb6 = f"#{r8:02X}{g8:02X}{b8:02X}"
    hex_val = rgb6 if a8 == 255 else f"{rgb6}{a8:02X}"
    argb = f"#{a8:02X}{r8:02X}{g8:02X}{b8:02X}"
    rgba = f"rgba({r8}, {g8}, {b8}, {fmt_alpha(col.a)})"
    return {
        "source": source,
        "hex": hex_val,
        "argb": argb,
        "rgba": rgba,
        "rgb": [r8, g8, b8],
        "alpha": round(col.a, 4),
        "alpha8": a8,
        "origin": origin,
    }


def xml_color_value(c: dict) -> str:
    """colors.xml 用值：不透明 #RRGGBB，带 alpha #AARRGGBB。"""
    return c["hex"] if c["alpha8"] == 255 else c["argb"]


def expand_formula(theme: str, resolver: ThemeResolver, raw: str) -> str:
    """把公式里的 var(--x) 换成本主题的最终 hex，便于在注释里说明近似过程。"""
    def repl(m):
        token = m.group(1)
        col, origin = resolver.resolve_token(token)
        c = finalize_color(col, raw, origin)
        return xml_color_value(c)
    return re.sub(r"var\(--([A-Za-z0-9-]+)\)", repl, raw)


# ---------------------------------------------------------------------------
# 阴影解析
# ---------------------------------------------------------------------------
def parse_shadow(resolver: ThemeResolver, expression: str):
    layers_out = []
    for layer_src in split_top_level(expression):
        tokens = split_ws_top_level(layer_src)
        inset = False
        lengths = []
        color_expr = None
        for tok in tokens:
            if tok == "inset":
                inset = True
            elif re.match(r"^-?[0-9.]+(?:px)?$", tok):
                # CSS 里 0 可以不带单位（例如 `0 8px 24px -12px rgba(...)`）
                v = float(tok[:-2] if tok.endswith("px") else tok)
                lengths.append(int(v) if v.is_integer() else v)
            else:
                color_expr = tok
        if color_expr is None:
            raise ValueError(f"阴影缺少颜色: {layer_src!r}")
        while len(lengths) < 4:
            lengths.append(0)
        col, origin = resolver.resolve_expr(color_expr)
        color_obj = finalize_color(col, color_expr, origin)
        layers_out.append({
            "inset": inset,
            "offsetX": lengths[0],
            "offsetY": lengths[1],
            "blur": lengths[2],
            "spread": lengths[3],
            "color": color_obj,
        })
    return {
        "source": expression,
        "unit": "px",
        "layers": layers_out,
    }


# ---------------------------------------------------------------------------
# 主构建
# ---------------------------------------------------------------------------
def px_num(value: str, unit="px"):
    m = re.match(r"^(-?[0-9.]+)" + re.escape(unit) + r"$", value.strip())
    if not m:
        raise ValueError(f"无法解析尺寸 {value!r}")
    v = float(m.group(1))
    return int(v) if v.is_integer() else v


def families_of(stack: str):
    out = []
    for part in split_top_level(stack):
        p = part.strip()
        if len(p) >= 2 and p[0] == p[-1] and p[0] in "\"'":
            p = p[1:-1]
        out.append(p)
    return out


def build():
    light_raw, dark_over, lang_raw, root_font = read_tokens_css()
    dark_effective = {**light_raw, **dark_over}

    # 覆盖检查：所有顶层变量都必须归类
    known = {"--" + t for t in COLOR_ORDER + SHADOW_ORDER + FONT_TOKENS + Z_ORDER
             + LAYOUT_TOKENS + RADIUS_ORDER + MOTION_TOKENS}
    known |= {"--fs-%d" % n for n in FS_ORDER}
    known |= {"--s-%d" % n for n in SPACE_ORDER}
    known |= {"--prose-size", "--prose-lh", "--prose-measure"}
    unknown = sorted(set(light_raw) - known)
    if unknown:
        raise RuntimeError(f"tokens.css 存在未归类的顶层变量: {unknown}")
    missing = sorted(known - set(light_raw))
    if missing:
        raise RuntimeError(f"tokens.css 缺少预期变量: {missing}")

    # 颜色
    light_res = ThemeResolver(light_raw, "light")
    dark_res = ThemeResolver(dark_effective, "dark")
    colors = {"light": {}, "dark": {}}
    for token in COLOR_ORDER:
        for theme_name, resolver, raw_map in (("light", light_res, light_raw), ("dark", dark_res, dark_effective)):
            col, origin = resolver.resolve_token(token)
            colors[theme_name][token] = finalize_color(col, raw_map["--" + token], origin)

    # 阴影 / focus-ring
    shadows = {"light": {}, "dark": {}}
    for token in SHADOW_ORDER:
        shadows["light"][token] = parse_shadow(light_res, light_raw["--" + token])
        shadows["dark"][token] = parse_shadow(dark_res, dark_effective["--" + token])

    # 字号
    fs_scale = {}
    for n in FS_ORDER:
        tok = f"fs-{n}"
        fs_scale[tok] = {"px": px_num(light_raw["--" + tok])}

    # 间距
    spacing = {}
    for n in SPACE_ORDER:
        tok = f"s-{n}"
        spacing[tok] = {"px": px_num(light_raw["--" + tok])}

    # 圆角
    radius = {}
    for tok in RADIUS_ORDER:
        radius[tok] = {"px": px_num(light_raw["--" + tok])}

    # 布局
    layout = {}
    for tok in LAYOUT_TOKENS:
        layout[tok] = {"px": px_num(light_raw["--" + tok])}

    # 字体栈
    fonts = {}
    for tok in FONT_TOKENS:
        fonts[tok] = {"token": tok, "css": light_raw["--" + tok], "families": families_of(light_raw["--" + tok])}
    lang_fonts = {}
    for tok in ("font-ui", "font-display"):
        if "--" + tok in lang_raw:
            val = lang_raw["--" + tok]
            lang_fonts[tok] = {"token": tok, "css": val, "families": families_of(val), "scope": ":lang(en)"}

    # 排版角色（DESIGN.md + primitives.css 补充）
    design_roles = parse_design_roles()
    roles = {}
    for role, spec in design_roles.items():
        entry = {}
        font_token, size_token = ROLE_TOKENS.get(role, (None, None))
        entry["fontFamily"] = spec.get("fontFamily")
        if font_token:
            entry["fontToken"] = font_token
        entry["fontSize"] = spec.get("fontSize")
        if entry["fontSize"]:
            entry["fontSizePx"] = px_num(entry["fontSize"])
        if size_token:
            entry["sizeToken"] = size_token
        extras = ROLE_EXTRAS.get(role, {})
        for key in ("weight", "fontStyle", "letterSpacing"):
            if key in extras:
                entry[key] = extras[key]
        if "lineHeight" in extras:
            entry["lineHeight"] = extras["lineHeight"]
        if spec.get("lineHeight") is not None:
            entry["lineHeight"] = float(spec["lineHeight"])
        roles[role] = entry

    base_font = {"weight": 400, "sizeToken": "fs-13", "sizePx": 13, "lineHeight": 1.55, "fontToken": "font-ui", "css": root_font}

    typography = {
        "base": base_font,
        "scale": fs_scale,
        "prose": {
            "size": {"token": "prose-size", "px": px_num(light_raw["--prose-size"])},
            "lineHeight": {"token": "prose-lh", "unitless": float(light_raw["--prose-lh"])},
            "measure": {"token": "prose-measure", "em": px_num(light_raw["--prose-measure"], "em")},
        },
        "roles": roles,
        "weights": {
            "regular": 400,
            "medium": 500,
            "semibold": 600,
            "bold": 700,
            "note": "DESIGN.md：标题与正文用 Noto Serif SC，标题字重 600；界面按钮 500，说明正文 400。",
        },
    }

    # 动效
    ease_css = light_raw["--ease"]
    bez = re.match(r"^cubic-bezier\(([^)]+)\)$", ease_css)
    bezier = [float(x.strip()) for x in bez.group(1).split(",")] if bez else None
    dur_fast = px_num(light_raw["--dur-fast"], "ms")
    dur = px_num(light_raw["--dur"], "ms")
    design_motion = parse_design_motion()
    motion_roles = {}
    for role, spec in design_motion.items():
        d = px_num(spec.get("duration", "0ms"), "ms")
        tf = spec.get("timingFunction", ease_css)
        bm = re.match(r"^cubic-bezier\(([^)]+)\)$", tf)
        motion_roles[role] = {
            "duration": spec.get("duration"),
            "durationMs": d,
            "timingFunction": tf,
            "cubicBezier": [float(x.strip()) for x in bm.group(1).split(",")] if bm else None,
        }
    motion = {
        "ease": {"token": "ease", "css": ease_css, "cubicBezier": bezier},
        "durations": {
            "fast": {"token": "dur-fast", "css": light_raw["--dur-fast"], "ms": dur_fast},
            "base": {"token": "dur", "css": light_raw["--dur"], "ms": dur},
        },
        "roles": motion_roles,
    }

    # z-index
    z_index = {}
    for tok in Z_ORDER:
        name = tok[2:]  # z-sheet -> sheet
        z_index[name] = {"token": tok, "value": int(float(light_raw["--" + tok]))}

    tokens_json = {
        "meta": {
            "name": "书童 Pagekin · paper-ink",
            "version": 1,
            "sources": [
                "src/styles/paper-ink/tokens.css",
                "src/styles/paper-ink/primitives.css",
                "DESIGN.md",
            ],
            "generator": "安卓移植/设计交付/scripts/build_tokens.py",
            "conventions": {
                "colors.hex": "#RRGGBB（不透明）或 #RRGGBBAA（带 alpha，CSS 8 位写法）",
                "colors.argb": "#AARRGGBB（Android / Compose，始终 8 位）",
                "colors.source": "tokens.css 原文（浅色取基础块，深色取覆盖后的有效声明）",
                "colorMix": "color-mix(in srgb|oklab, …) 已按 CSS Color 5 公式求值并量化到 8 位；带透明度的混色按预乘 alpha 处理",
                "units": "字号 px（Android 用 sp），间距 / 圆角 / 布局 / 阴影 px（Android 用 dp）",
            },
        },
        "colors": colors,
        "shadows": shadows,
        "typography": typography,
        "fonts": {"families": fonts, "langEn": lang_fonts},
        "spacing": spacing,
        "radius": radius,
        "layout": layout,
        "motion": motion,
        "zIndex": z_index,
        "raw": {
            "light": light_raw,
            "darkOverrides": dark_over,
            "darkEffective": dark_effective,
            "langEn": lang_raw,
        },
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    VALUES_DIR.mkdir(parents=True, exist_ok=True)
    NIGHT_DIR.mkdir(parents=True, exist_ok=True)

    (OUT_DIR / "tokens.json").write_text(
        json.dumps(tokens_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )

    write_colors_xml(VALUES_DIR / "colors.xml", "light", tokens_json, light_res, light_raw)
    write_colors_xml(NIGHT_DIR / "colors.xml", "dark", tokens_json, dark_res, dark_effective)
    write_dimens_xml(VALUES_DIR / "dimens.xml", tokens_json)
    write_type_xml(VALUES_DIR / "type.xml", tokens_json)
    write_kotlin(ANDROID_DIR / "AndroidTokens.kt", tokens_json)
    print(f"OK: {OUT_DIR / 'tokens.json'}")
    print(f"OK: {VALUES_DIR / 'colors.xml'} / {NIGHT_DIR / 'colors.xml'}")
    print(f"OK: {VALUES_DIR / 'dimens.xml'} / {VALUES_DIR / 'type.xml'}")
    print(f"OK: {ANDROID_DIR / 'AndroidTokens.kt'}")


# ---------------------------------------------------------------------------
# Android XML 输出
# ---------------------------------------------------------------------------
COLOR_SECTIONS = [
    ("纸与墨（frame / sunken / surface / surface-2 / paper / ink / rule / track）",
     ["frame", "sunken", "surface", "surface-2", "paper", "ink", "ink-2", "ink-3", "ink-4", "rule", "rule-strong", "track"]),
    ("黛蓝强调色（accent）",
     ["accent", "accent-hover", "accent-ink", "accent-soft", "accent-line", "accent-track"]),
    ("语义色（ok / warn / danger）",
     ["ok", "ok-soft", "warn", "warn-soft", "danger", "danger-ink", "danger-soft", "danger-line"]),
    ("遮罩与浮层底（scrim / layer）",
     ["scrim", "layer"]),
    ("派生色：强调色（tokens.css 由 color-mix 求得，已求值成近似 hex）",
     ["accent-edge", "accent-press", "accent-base", "accent-top", "accent-hover-top"]),
    ("派生色：纸面与受光（tokens.css 由 color-mix / var 求得）",
     ["hi", "paper-hi", "paper-top", "paper-foot", "paper-edge", "paper-press"]),
    ("派生色：边线、投影与淡墨底（tokens.css 由 color-mix / rgba 求得）",
     ["edge", "edge-strong", "lift", "lift-soft", "lift-accent", "sink", "wash", "wash-strong"]),
    ("派生色：危险态（tokens.css 由 color-mix 求得）",
     ["danger-edge", "danger-hover", "danger-press"]),
]


def xml_comment_safe(text: str) -> str:
    # XML 注释中不允许出现连续两个连字符
    if "--" in text:
        raise ValueError(f"XML 注释含非法 '--': {text}")
    return text


def write_colors_xml(path: Path, theme: str, data: dict, resolver: ThemeResolver, raw_map: dict):
    theme_cn = "浅色" if theme == "light" else "深色"
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        f"<!-- 书童 Pagekin · paper-ink 颜色令牌（{theme_cn}）",
        "     来源：src/styles/paper-ink/tokens.css + DESIGN.md",
        "     生成：安卓移植/设计交付/scripts/build_tokens.py（请勿手改）",
        "     值格式：#RRGGBB 不透明；#AARRGGBB 带 alpha；color-mix 已按 sRGB / Oklab 求值成近似色，见上方注释。 -->",
        "<resources>",
    ]
    for title, tokens in COLOR_SECTIONS:
        lines.append(f"    <!-- {xml_comment_safe(title)} -->")
        for token in tokens:
            c = data["colors"][theme][token]
            name = "pagekin_" + token.replace("-", "_")
            if c["origin"] != "literal":
                raw = raw_map["--" + token]
                if raw.startswith("var("):
                    target = raw[4:-1].strip().lstrip("-")
                    comment_body = f"{token}: alias of {target} = {xml_color_value(c)}"
                else:
                    expanded = expand_formula(theme, resolver, raw)
                    comment_body = f"{token}: {expanded} = {xml_color_value(c)}"
                comment = xml_comment_safe(comment_body)
                lines.append(f"    <!-- {comment} -->")
            lines.append(f'    <color name="{name}">{xml_color_value(c)}</color>')
        lines.append("")
    if lines[-1] == "":
        lines.pop()
    lines.append("</resources>")
    text = "\n".join(lines) + "\n"
    validate_xml_text(text)
    path.write_text(text, encoding="utf-8", newline="\n")


def write_dimens_xml(path: Path, data: dict):
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<!-- 书童 Pagekin · paper-ink 尺寸令牌（间距 / 圆角 / 布局 / 控件与触控尺寸）",
        "     来源：src/styles/paper-ink/tokens.css、primitives.css、DESIGN.md",
        "     生成：安卓移植/设计交付/scripts/build_tokens.py（请勿手改）",
        "     单位：dp（桌面 px:dp = 1:1）；触控最小目标 48dp。 -->",
        "<resources>",
        "",
        "    <!-- 间距：4dp 倍数阶梯（s-1 至 s-16） -->",
    ]
    for n in SPACE_ORDER:
        tok = f"s-{n}"
        v = data["spacing"][tok]["px"]
        lines.append(f'    <dimen name="pagekin_space_{n}">{fmt_num(v)}dp</dimen>')
    lines += ["", "    <!-- 圆角 -->"]
    radius_names = {
        "radius-sm": "pagekin_radius_sm",
        "radius": "pagekin_radius",
        "radius-control": "pagekin_radius_control",
        "radius-lg": "pagekin_radius_lg",
        "radius-panel": "pagekin_radius_panel",
        "radius-pill": "pagekin_radius_pill",
    }
    for tok in RADIUS_ORDER:
        v = data["radius"][tok]["px"]
        lines.append(f'    <dimen name="{radius_names[tok]}">{fmt_num(v)}dp</dimen>')
    lines += ["", "    <!-- 布局宽度（DESIGN.md：侧页默认 380dp，诊断加宽 620dp，内容区最小 600dp） -->"]
    layout_names = {"sheet-w": "pagekin_sheet_w", "sheet-w-wide": "pagekin_sheet_w_wide", "content-min-w": "pagekin_content_min_w"}
    for tok in LAYOUT_TOKENS:
        v = data["layout"][tok]["px"]
        lines.append(f'    <dimen name="{layout_names[tok]}">{fmt_num(v)}dp</dimen>')
    lines += ["", "    <!-- 控件高度、图标、描边、焦点环与触控尺寸（primitives.css + DESIGN.md） -->"]
    for name, value, note in CONTROL_SIZES:
        lines.append(f"    <!-- {xml_comment_safe(note)} -->")
        lines.append(f'    <dimen name="pagekin_{name}">{fmt_num(value)}dp</dimen>')
    lines += ["</resources>"]
    text = "\n".join(lines) + "\n"
    validate_xml_text(text)
    path.write_text(text, encoding="utf-8", newline="\n")


def write_type_xml(path: Path, data: dict):
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<!-- 书童 Pagekin · paper-ink 字号与行高令牌",
        "     来源：src/styles/paper-ink/tokens.css、primitives.css、DESIGN.md",
        "     生成：安卓移植/设计交付/scripts/build_tokens.py（请勿手改）",
        "     字体族（随包字体见 设计交付/fonts）：",
        "       标题 / 正文：Noto Serif SC（400 / 600）；界面：Noto Sans SC（400 / 500）；",
        "       数字：Instrument Serif Italic；等宽诊断：JetBrains Mono（未内置时用系统 monospace）；",
        "       手写补充：LXGW WenKai（400 / 500）；英文界面：Inter。 -->",
        "<resources>",
        "",
        "    <!-- 字号阶梯（9 级，sp） -->",
    ]
    for n in FS_ORDER:
        v = data["typography"]["scale"][f"fs-{n}"]["px"]
        lines.append(f'    <dimen name="pagekin_text_{n}">{fmt_num(v)}sp</dimen>')
    prose_size = data["typography"]["prose"]["size"]["px"]
    prose_lh = data["typography"]["prose"]["lineHeight"]["unitless"]
    lines += [
        "",
        "    <!-- 正文（prose）：18sp，行高 2.05（36.9sp），每行约 34em -->",
        f'    <dimen name="pagekin_text_prose">{fmt_num(prose_size)}sp</dimen>',
        f'    <dimen name="pagekin_leading_prose">{fmt_num(round(prose_size * prose_lh, 2))}sp</dimen>',
        "",
        "    <!-- 界面行高：基础行高 1.55（primitives.css / tokens.css 的 .paper-ink font 声明） -->",
    ]
    for name, size in (("ui", 13), ("ui_sm", 12), ("ui_xs", 11)):
        lines.append(f'    <dimen name="pagekin_leading_{name}">{fmt_num(round(size * 1.55, 2))}sp</dimen>')
    lines += ["</resources>"]
    text = "\n".join(lines) + "\n"
    validate_xml_text(text)
    path.write_text(text, encoding="utf-8", newline="\n")


def validate_xml_text(text: str):
    import xml.etree.ElementTree as ET
    ET.fromstring(text)


# ---------------------------------------------------------------------------
# Kotlin（Jetpack Compose）输出
# ---------------------------------------------------------------------------
def kt_ident(token: str) -> str:
    parts = token.split("-")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def kt_color_literal(c: dict) -> str:
    # c["argb"] == "#AARRGGBB"
    return "Color(0x" + c["argb"][1:] + ")"


def kt_dp(value) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if value < 0:
        return f"({value}).dp"
    return f"{fmt_num(value)}.dp"


def kt_sp(value) -> str:
    return f"{fmt_num(round(value, 4))}.sp"


def shadow_layers_kt(layers, color_expr_fn, indent="        ") -> str:
    parts = []
    for layer in layers:
        parts.append(
            "PagekinShadowLayer("
            f"offsetX = {kt_dp(layer['offsetX'])}, offsetY = {kt_dp(layer['offsetY'])}, "
            f"blur = {kt_dp(layer['blur'])}, spread = {kt_dp(layer['spread'])}, "
            f"color = {color_expr_fn(layer)})"
        )
    inner = (",\n" + indent + "    ").join(parts)
    return "listOf(\n" + indent + "    " + inner + ",\n" + indent + ")"


def write_kotlin(path: Path, data: dict):
    L = []
    L += [
        "// 书童 Pagekin · paper-ink 设计令牌（Jetpack Compose）",
        "// 来源：src/styles/paper-ink/tokens.css、primitives.css、DESIGN.md",
        "// 生成：安卓移植/设计交付/scripts/build_tokens.py（请勿手改）",
        "// 说明：",
        "//   - 颜色为 Android ARGB（0xAARRGGBB）；color-mix（sRGB / Oklab）已求值为近似色。",
        "//   - 字号单位 sp；间距 / 圆角 / 控件尺寸单位 dp。",
        "//   - 字体：标题与正文 Noto Serif SC（600 / 400），界面 Noto Sans SC（400 / 500 / 600），",
        "//     数字 Instrument Serif Italic，等宽诊断 JetBrains Mono，手写 LXGW WenKai，拉丁 Inter。",
        "//     字体文件见 设计交付/fonts；接入时用 FontFamily(Font(R.font.xxx)) 替换默认字体族。",
        "package com.pagekin.design",
        "",
        "import androidx.compose.animation.core.CubicBezierEasing",
        "import androidx.compose.animation.core.Easing",
        "import androidx.compose.ui.graphics.Color",
        "import androidx.compose.ui.text.TextStyle",
        "import androidx.compose.ui.text.font.FontStyle",
        "import androidx.compose.ui.text.font.FontWeight",
        "import androidx.compose.ui.unit.Dp",
        "import androidx.compose.ui.unit.TextUnit",
        "import androidx.compose.ui.unit.dp",
        "import androidx.compose.ui.unit.sp",
        "",
    ]

    # 颜色
    L.append("data class PagekinColorScheme(")
    for tok in COLOR_ORDER:
        L.append(f"    val {kt_ident(tok)}: Color,")
    L.append(")")
    L.append("")
    L.append("object PagekinColors {")
    for theme_name, theme_label in (("light", "Light"), ("dark", "Dark")):
        selector_desc = "tokens.css 的 .paper-ink 基础块" if theme_name == "light" else 'tokens.css 的 [data-theme="dark"] 覆盖块（未覆盖的派生令牌按深色基色重算）'
        theme_cn = "浅色" if theme_name == "light" else "深色"
        L.append(f"    /** {theme_cn}主题：{selector_desc} */")
        L.append(f"    val {theme_label}: PagekinColorScheme = PagekinColorScheme(")
        for tok in COLOR_ORDER:
            c = data["colors"][theme_name][tok]
            L.append(f"        {kt_ident(tok)} = {kt_color_literal(c)},")
        L.append("    )")
    L += [
        "",
        "    fun of(darkTheme: Boolean): PagekinColorScheme = if (darkTheme) Dark else Light",
        "}",
        "",
    ]

    # 字号
    L.append("object PagekinFontSizes {")
    for n in FS_ORDER:
        L.append(f"    val fs{n}: TextUnit = {n}.sp")
    L.append(f"    val prose: TextUnit = {fmt_num(data['typography']['prose']['size']['px'])}.sp")
    L += ["}", ""]

    # 排版角色
    L += [
        "object PagekinTypography {",
        "    // fontFamily 暂留空：界面接入随包字体后，统一为各 TextStyle 设置 FontFamily。",
        "    // 对应字体族：headline* / dialogTitle / popoverTitle / noticeTitle / prose -> Noto Serif SC（标题 600）",
        "    // ui / uiSm / uiXs -> Noto Sans SC；stat -> Instrument Serif（Italic）；mono -> JetBrains Mono。",
    ]
    role_order = [
        "headline-lg", "headline-md", "headline-sm", "dialog-title", "popover-title", "notice-title",
        "prose", "ui", "ui-sm", "ui-xs", "stat", "mono",
    ]
    role_field = {
        "headline-lg": "headlineLg", "headline-md": "headlineMd", "headline-sm": "headlineSm",
        "dialog-title": "dialogTitle", "popover-title": "popoverTitle", "notice-title": "noticeTitle",
        "prose": "prose", "ui": "ui", "ui-sm": "uiSm", "ui-xs": "uiXs", "stat": "stat", "mono": "mono",
    }
    role_family = {
        "headline-lg": "Noto Serif SC 600", "headline-md": "Noto Serif SC 600", "headline-sm": "Noto Serif SC 600",
        "dialog-title": "Noto Serif SC 600", "popover-title": "Noto Serif SC 600", "notice-title": "Noto Serif SC 600",
        "prose": "Noto Serif SC 400（行高 2.05，每行约 34em）",
        "ui": "Noto Sans SC 400", "ui-sm": "Noto Sans SC 400", "ui-xs": "Noto Sans SC 400",
        "stat": "Instrument Serif Italic 400", "mono": "JetBrains Mono 400",
    }
    weight_map = {400: "FontWeight.Normal", 500: "FontWeight.Medium", 600: "FontWeight.SemiBold", 700: "FontWeight.Bold"}
    for role in role_order:
        r = data["typography"]["roles"][role]
        args = []
        size_px = r["fontSizePx"]
        weight = r.get("weight")
        style = r.get("fontStyle")
        lh = r.get("lineHeight")
        ls = r.get("letterSpacing")
        args.append(f"fontSize = {fmt_num(size_px)}.sp")
        if weight:
            args.append(f"fontWeight = {weight_map.get(int(weight), 'FontWeight.Normal')}")
        if style == "italic":
            args.append("fontStyle = FontStyle.Italic")
        if lh:
            args.append(f"lineHeight = {kt_sp(float(size_px) * float(lh))}")
        if ls:
            m = re.match(r"^([0-9.]+)em$", str(ls))
            if m:
                args.append(f"letterSpacing = {kt_sp(float(size_px) * float(m.group(1)))}")
        L.append(f"    /** {role}：{role_family[role]} */")
        L.append(f"    val {role_field[role]}: TextStyle = TextStyle({', '.join(args)})")
    L += ["}", ""]

    # 间距
    L.append("object PagekinSpacing {")
    for n in SPACE_ORDER:
        L.append(f"    val s{n}: Dp = {fmt_num(data['spacing'][f's-{n}']['px'])}.dp")
    L += ["}", ""]

    # 圆角
    L.append("object PagekinRadius {")
    radius_fields = {"radius-sm": "sm", "radius": "base", "radius-control": "control",
                     "radius-lg": "lg", "radius-panel": "panel", "radius-pill": "pill"}
    for tok in RADIUS_ORDER:
        L.append(f"    val {radius_fields[tok]}: Dp = {fmt_num(data['radius'][tok]['px'])}.dp")
    L += ["}", ""]

    # 布局与控件尺寸
    L.append("object PagekinLayout {")
    L.append(f"    val sheetWidth: Dp = {fmt_num(data['layout']['sheet-w']['px'])}.dp")
    L.append(f"    val sheetWidthWide: Dp = {fmt_num(data['layout']['sheet-w-wide']['px'])}.dp")
    L.append(f"    val contentMinWidth: Dp = {fmt_num(data['layout']['content-min-w']['px'])}.dp")
    L += ["}", ""]
    L.append("object PagekinSizes {")
    for name, value, note in CONTROL_SIZES:
        field = name
        parts = name.split("_")
        field = parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])
        L.append(f"    /** {note} */")
        L.append(f"    val {field}: Dp = {kt_dp(value)}")
    L += ["}", ""]

    # 动效
    b = data["motion"]["ease"]["cubicBezier"]
    L += [
        "object PagekinMotion {",
        f"    /** --ease：cubic-bezier({', '.join(fmt_num(x) for x in b)})，起步快、收尾慢 */",
        f"    val Ease: Easing = CubicBezierEasing({', '.join(str(x) + 'f' for x in b)})",
        f"    const val DurFastMs: Int = {data['motion']['durations']['fast']['ms']}",
        f"    const val DurMs: Int = {data['motion']['durations']['base']['ms']}",
        f"    const val StateChangeMs: Int = {data['motion']['roles']['state-change']['durationMs']}",
        f"    const val SurfaceEnterMs: Int = {data['motion']['roles']['surface-enter']['durationMs']}",
        f"    const val SurfaceExitMs: Int = {data['motion']['roles']['surface-exit']['durationMs']}",
        "}",
        "",
    ]

    # z-index
    field_map = {"sheet": "Sheet", "popover": "Popover", "scrim": "Scrim", "dialog": "Dialog", "prompt": "Prompt", "toast": "Toast"}
    L.append("object PagekinZIndex {")
    for name in ("sheet", "popover", "scrim", "dialog", "prompt", "toast"):
        L.append(f"    const val {field_map[name]}: Int = {data['zIndex'][name]['value']}")
    L += ["}", ""]

    # 阴影
    # 阴影中的颜色在 tokens.json 里没有 token 名（focus-ring 是 paper/accent，其余是 rgba），
    # 所以直接用解析后的 ARGB 字面量，保证与 tokens.json 一致。
    shadow_field = {"focus-ring": "FocusRing", "shadow-button": "Button", "shadow-panel": "Panel",
                    "shadow-pop": "Pop", "shadow-seg": "Seg", "shadow-dialog": "Dialog"}
    L += [
        "/** 单层阴影（对应 CSS box-shadow 的一层；offset / blur / spread 单位 dp）。多层按列表顺序叠加绘制。 */",
        "data class PagekinShadowLayer(",
        "    val offsetX: Dp,",
        "    val offsetY: Dp,",
        "    val blur: Dp,",
        "    val spread: Dp,",
        "    val color: Color,",
        ")",
        "",
        "object PagekinShadows {",
    ]
    for theme_name, theme_label in (("light", "Light"), ("dark", "Dark")):
        L.append(f"    /** {'浅色' if theme_name == 'light' else '深色'}主题阴影（多层按 CSS 顺序） */")
        L.append(f"    object {theme_label} {{")
        for tok in SHADOW_ORDER:
            sh = data["shadows"][theme_name][tok]
            fn = lambda layer: kt_color_literal(layer["color"])
            L.append(f"        /** {tok}：{sh['source']} */")
            L.append(f"        val {shadow_field[tok]}: List<PagekinShadowLayer> = {shadow_layers_kt(sh['layers'], fn, '        ')}")
        L.append("    }")
    L += [
        "}",
    ]

    text = "\n".join(L) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    build()
