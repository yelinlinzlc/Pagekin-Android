#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""书童 Pagekin · 设计交付字体子集生成器。

读取（只读，不修改）：
  01_项目/Pagekin/public/fonts/ 下的原始字体与 licenses/

输出（仅写入 01_项目/Pagekin/安卓移植/设计交付/fonts/）：
  - 4 个中文字体的 .woff2（全量字符集，WebView / 原型用）
  - 4 个中文字体的 .ttf（精简字符集，原生备用；加 --full-ttf 可改为全量，会超过 20 MB）
  - Instrument Serif 两个 woff2 原样复制
  - Inter 两个 TTF 原样复制，并转成 woff2（内容不变，仅换容器）
  - licenses/ 许可证副本
  - fonts.css（相对路径 ./XXX.woff2 的 @font-face，可直接被原型引用）
  - charsets/woff2-full-unicodes.txt、charsets/ttf-lite-unicodes.txt
  - manifest.json（字符集统计、大小、SHA-256、字体轴信息）

字符集：
  full（WOFF2）：
    - ASCII 可打印（U+0020–007E）
    - 常用西文标点与符号（Latin-1 常用、General Punctuation、带圈数字、箭头 / 数学 / 图形符号）
    - CJK 符号与标点（U+3000–303F）、全角 ASCII 与全角货币符号（FF01–FF5E、FFE0–FFE5）
    - 日文平假名 / 片假名（U+3040–30FF）
    - GB2312 全部汉字 6763 字（一级 3755 + 二级 3008）
    - GB2312 第 1 区符号（± × ÷ ℃ ☆ ★ ○ ● ※ → ← ↑ ↓ 等 94 区内的符号）
    - Pagekin 项目文本实际用到的 GB2312 之外汉字（日文界面汉字如 両並伝個 等，共 253 字，嵌入在脚本中）
  lite（TTF，默认）：
    - 上述基础符号 / 假名 / 标点
    - GB2312 一级汉字 3755 字
    - 常用二级汉字：Pagekin 项目现有文案用到的 277 字（嵌入在脚本中；运行时也会扫描项目文本取并集）
    - Pagekin 项目文本用到的 GB2312 之外汉字 253 字

复现命令：
  python -X utf8 scripts/subset_fonts.py
  python -X utf8 scripts/subset_fonts.py --full-ttf   # TTF 也用全量字符集（总大小会超过 20 MB）

依赖：Python 3.10+，fontTools（>=4.50），brotli（WOFF2 需要）。本机实测 fontTools 4.68.0。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

DELIVERY = Path(__file__).resolve().parent.parent          # .../Pagekin/安卓移植/设计交付
PROJECT = DELIVERY.parent.parent                            # .../Pagekin
SRC_DIR = PROJECT / "public" / "fonts"
OUT_DIR = DELIVERY / "fonts"
CHARSET_DIR = OUT_DIR / "charsets"
LICENSE_SRC = SRC_DIR / "licenses"
LICENSE_OUT = OUT_DIR / "licenses"

# 中文字体：(源文件名去扩展名, 字体族, 说明)
CHINESE_FONTS = [
    ("NotoSerifSC-VariableFont_wght", "Noto Serif SC", "衬线，标题 / 正文；可变字体 wght 200–900"),
    ("NotoSansSC-VariableFont_wght", "Noto Sans SC", "无衬线，界面；可变字体 wght 100–900"),
    ("LXGWWenKai-Regular", "LXGW WenKai", "霞鹜文楷 Regular 400，手写补充"),
    ("LXGWWenKai-Medium", "LXGW WenKai", "霞鹜文楷 Medium 500，手写补充"),
]

# 原样复制的拉丁字体
COPY_FONTS = [
    ("InstrumentSerif-Latin-Regular.woff2", "Instrument Serif", "数字 / 章节号（normal）"),
    ("InstrumentSerif-Latin-Italic.woff2", "Instrument Serif", "数字 / 章节号（italic）"),
    ("Inter-VariableFont_opsz,wght.ttf", "Inter", "英文界面（正体，原样保留供原生用）"),
    ("Inter-Italic-VariableFont_opsz,wght.ttf", "Inter", "英文界面（斜体，原样保留供原生用）"),
]
# 转成 WOFF2 的拉丁字体（内容不变，仅换容器；供 fonts.css / WebView）
TO_WOFF2 = [
    ("Inter-VariableFont_opsz,wght.ttf", "Inter-VariableFont_opsz,wght.woff2"),
    ("Inter-Italic-VariableFont_opsz,wght.ttf", "Inter-Italic-VariableFont_opsz,wght.woff2"),
]

# Pagekin 现有文案实际用到的 GB2312 二级汉字（277 字，按码位排序；2026-12-18 扫描 src/docs 等文本得到）
EMBEDDED_PROJECT_L2 = (
    "丐仵佚佝倌倏偻兀兮冢冽凫剜匕匾厝叨叩叱叽吆呷咂咔咚咣咧咿哐哒哝哧哽唠啐啜啧喃嗑嗒嗤嗦嗯嘀嘈嘟嘭噗噜噤噼嚓囔坂坨塾"
    "壑妪媪嬉屐岐岚岬峋峥崛崴崽嶙巅幡廪廿弈弩後徙忪恙悖愣慵戛戥扉抻拗挲捋捺掬掰摞擀攥旮旯暧杈杞杵枭枸栀栉桠桡棂楣榫榻"
    "槌橘橹檐殓氤汩沓洇浏浣渲漉漕漩漪潺濡炖炷烊焐焯煨熵熹牍珀珩琥瑾甬痂癖皴盹睿瞌砣砺硌祛祠禅穹窦笃笊笏笠笤笸篾簌粝粼"
    "粽绛绾缜缭缰罅羁翕耦耷聒胫胭腌舐艄芪芷苒茔茱茴荠莅菖萸蒺蒿蕻薇藓藜蘅蚱蛐蛳蜓蜢蜷蜻蜿袅裢褡褶讪诙趄趔趿跄跛跷踉踝"
    "踮踱踹轱轳辄辇辘酽鏊锃锞镂镖镯闩阈阖阱隍雎霁霎霭颔饨饷馄馊馍馗馨驿髻鬓鬟魅鲢鲦鲫鲱鸠鸢鸩鸶鹜鹭麒麟麸黏黛鼾"
)
# Pagekin 项目文本里出现的 GB2312 之外汉字（253 字，含日文界面汉字：両並伝個 等）
EMBEDDED_PROJECT_EXTRA_CJK = (
    "両並伝併係俠個倣値側備傷優兩冊凍処別剣創効動勝勢協単參収員問啰営噂囲図圧執堅報場増壊変奨実対専導層嵐巻広張強従復"
    "徴応悪愛態憶戦戻払扱抔抜択拠拡挿捗捨採揃換損敗敵時晩書東枠査棄検極構標権機欄欸歴毎気決況済減測満準無現環異発盤硯"
    "確礎種窣窸競筆箇節範築簡粋約紐紙細終組経結絡統絶継続綿緊総緑緒線締編練縮繰習聞脇脈萬葉蘇術補製複見規視覚覧親観訂"
    "計記設許診証評詞試話該詳認語誤説読誰調論識譜護負貫貳費貼資質跡跶蹚車軌転較載込連週進遅過達違適選還釈針録鎖鐘長閉"
    "開間関閲闘陣陸険階際離雲霧響項順須頭頼題願類飛魚鮮鶩黒齢鿿"
)

TEXT_EXTS = {".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".html", ".txt",
             ".yml", ".yaml", ".svg", ".xml"}
SKIP_DIRS = {"node_modules", ".git", "dist", "build", "release", "out", "target", ".next"}


# ---------------------------------------------------------------------------
# 字符集
# ---------------------------------------------------------------------------
def gb2312_hanzi():
    """枚举 GB2312 双字节编码，得到一级（16–55 区）与二级（56–87 区）汉字码位。"""
    l1, l2 = [], []
    for hi in range(0xB0, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            if len(ch) == 1 and 0x4E00 <= ord(ch) <= 0x9FFF:
                (l1 if hi <= 0xD7 else l2).append(ord(ch))
    if len(l1) != 3755 or len(l2) != 3008:
        raise RuntimeError(f"GB2312 汉字枚举异常：一级 {len(l1)}，二级 {len(l2)}")
    return l1, l2


def base_codepoints():
    cps = set(range(0x20, 0x7F))  # ASCII 可打印
    # Latin-1 常用：NBSP £ ¥ § © ® ° ± · × ÷ €
    cps.update({0xA0, 0xA3, 0xA5, 0xA7, 0xA9, 0xAE, 0xB0, 0xB1, 0xB7, 0xD7, 0xF7, 0x20AC})
    # General Punctuation：– — ‘ ’ “ ” „ † ‡ • … ‰ ′ ″ ‹ › ※ 等
    cps.update(range(0x2010, 0x2028))
    cps.update({0x2030, 0x2032, 0x2033, 0x2039, 0x203A, 0x203B})
    cps.update({0x2003, 0x2009})  # em space / thin space
    cps.update(range(0x2460, 0x2474))  # ①–⑳
    # CJK 符号与标点：　、。〃々〆〇〈〉《》「」『』【】〔〕〖〗〜・ー 等
    cps.update(range(0x3000, 0x3040))
    # 平假名 / 片假名
    cps.update(range(0x3040, 0x3100))
    # 全角 ASCII 字母数字标点、全角货币符号
    cps.update(range(0xFF01, 0xFF5F))
    cps.update(range(0xFFE0, 0xFFE6))
    # 箭头、数学与常用图形符号
    cps.update({0x2190, 0x2191, 0x2192, 0x2193, 0x2194, 0x21D4, 0x2212, 0x221A, 0x2248,
                0x2260, 0x2264, 0x2265, 0x25A0, 0x25A1, 0x25CB, 0x25CF, 0x2605, 0x2606,
                0x2713, 0x2715})
    # GB2312 第 1 区符号（± × ÷ ∵ ∴ ♂ ♀ ° ′ ″ ℃ ＄ ¤ ￥ ☆ ★ ○ ● ◎ ◇ ◆ □ ■ △ ▲ ※ → ← ↑ ↓ 〓 等）
    for lo in range(0xA1, 0xFF):
        try:
            ch = bytes([0xA1, lo]).decode("gb2312")
        except UnicodeDecodeError:
            continue
        if len(ch) == 1:
            cps.add(ord(ch))
    return cps


def scan_project_hanzi(l1_cps, l2_cps):
    """扫描 Pagekin 文本，找出现有文案用到的一级/二级/GB2312 外汉字（排除交付产物目录）。"""
    if not PROJECT.is_dir():
        return set(), set()
    gb_all = set(l1_cps) | set(l2_cps)
    delivery_resolved = DELIVERY.resolve()
    used_l2, extra_cjk = set(), set()
    for dirpath, dirnames, filenames in os.walk(PROJECT):
        cur = Path(dirpath).resolve()
        dirnames[:] = [
            d for d in dirnames
            if d not in SKIP_DIRS and not d.startswith(".") and (cur / d).resolve() != delivery_resolved
        ]
        if cur == delivery_resolved or delivery_resolved in cur.parents:
            continue
        for fn in filenames:
            if Path(fn).suffix.lower() not in TEXT_EXTS:
                continue
            try:
                text = (Path(dirpath) / fn).read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for ch in text:
                cp = ord(ch)
                if 0x4E00 <= cp <= 0x9FFF:
                    if cp in set(l2_cps):
                        used_l2.add(cp)
                    elif cp not in gb_all:
                        if 0x3400 <= cp <= 0x9FFF:
                            extra_cjk.add(cp)
    return used_l2, extra_cjk


def build_charsets():
    l1, l2 = gb2312_hanzi()
    l1_set, l2_set = set(l1), set(l2)
    base = base_codepoints()

    used_l2, extra_cjk = scan_project_hanzi(l1, l2)
    embedded_l2 = {ord(c) for c in EMBEDDED_PROJECT_L2}
    embedded_extra = {ord(c) for c in EMBEDDED_PROJECT_EXTRA_CJK}
    used_l2 |= embedded_l2 & l2_set
    extra_cjk |= embedded_extra
    extra_cjk -= l1_set | l2_set

    full = sorted(base | l1_set | l2_set | extra_cjk)
    lite = sorted(base | l1_set | used_l2 | extra_cjk)
    info = {
        "gb2312": {"level1": len(l1_set), "level2": len(l2_set), "total": len(l1_set | l2_set)},
        "baseSymbolsKanaPunct": len(base),
        "projectLevel2Used": len(used_l2),
        "projectExtraCjk": len(extra_cjk),
        "fullCount": len(full),
        "liteCount": len(lite),
    }
    return full, lite, info


def format_unicodes(cps):
    parts = []
    i = 0
    n = len(cps)
    while i < n:
        j = i
        while j + 1 < n and cps[j + 1] == cps[j] + 1:
            j += 1
        if i == j:
            parts.append("U+%04X" % cps[i])
        elif j == i + 1:
            parts.append("U+%04X" % cps[i])
            parts.append("U+%04X" % cps[j])
        else:
            parts.append("U+%04X-%04X" % (cps[i], cps[j]))
        i = j + 1
    return ",".join(parts)


# ---------------------------------------------------------------------------
# 运行 pyftsubset / 字体检查
# ---------------------------------------------------------------------------
def run_subset(src: Path, dst: Path, unicodes_file: Path, flavor: str | None = None):
    cmd = [
        sys.executable, "-X", "utf8", "-m", "fontTools.subset", str(src),
        f"--unicodes-file={unicodes_file}",
        f"--output-file={dst}",
        "--layout-features+=pwid",
    ]
    if flavor:
        cmd.append(f"--flavor={flavor}")
    started = time.time()
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout + "\n" + proc.stderr + "\n")
        raise RuntimeError(f"pyftsubset 失败: {src.name} -> {dst.name}")
    return time.time() - started


def inspect_font(path: Path):
    from fontTools.ttLib import TTFont

    f = TTFont(str(path), lazy=True)
    try:
        cmap = f.getBestCmap() or {}
        axes = []
        if "fvar" in f:
            for a in f["fvar"].axes:
                axes.append({
                    "tag": a.axisTag, "min": a.minValue, "default": a.defaultValue, "max": a.maxValue,
                })
        return {
            "flavor": f.flavor,
            "glyphs": int(f["maxp"].numGlyphs),
            "cmapCount": len(cmap),
            "axes": axes,
        }
    finally:
        f.close()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def human_mb(n: int) -> str:
    return f"{n / 1_000_000:.2f} MB"


# ---------------------------------------------------------------------------
# fonts.css
# ---------------------------------------------------------------------------
def render_fonts_css():
    faces = [
        ("Noto Serif SC", "./NotoSerifSC-VariableFont_wght.woff2", "200 900", "normal", None, None),
        ("Noto Sans SC", "./NotoSansSC-VariableFont_wght.woff2", "100 900", "normal", None, None),
        ("LXGW WenKai", "./LXGWWenKai-Regular.woff2", "400", "normal", None, None),
        ("LXGW WenKai", "./LXGWWenKai-Medium.woff2", "500", "normal", None, None),
        ("Instrument Serif", "./InstrumentSerif-Latin-Regular.woff2", "400", "normal", None, None),
        ("Instrument Serif", "./InstrumentSerif-Latin-Italic.woff2", "400", "italic", None, None),
        ("Inter", "./Inter-VariableFont_opsz,wght.woff2", "100 900", "normal", None, None),
        ("Inter", "./Inter-Italic-VariableFont_opsz,wght.woff2", "100 900", "italic", None, None),
        # 与 src/styles/paper-ink/fonts.css 对应的拉丁标点变体（同一文件，仅加特性 / unicode-range）
        ("Noto Sans SC Latin Quotes", "./NotoSansSC-VariableFont_wght.woff2", "100 900", "normal", '"pwid"', "U+2018-2019, U+201C-201D"),
        ("Noto Serif SC Latin Quotes", "./NotoSerifSC-VariableFont_wght.woff2", "200 900", "normal", '"pwid"', "U+2018-2019, U+201C-201D"),
        ("Inter Latin Punctuation", "./Inter-VariableFont_opsz,wght.woff2", "100 900", "normal", None, "U+2026, U+00B7, U+2022"),
        ("Instrument Serif Latin Punctuation", "./InstrumentSerif-Latin-Regular.woff2", "400", "normal", None, "U+2026, U+00B7, U+2022"),
    ]
    lines = [
        "/* 书童 Pagekin · 设计交付字体（WebView / 原型可直接引用）",
        "   由 设计交付/scripts/subset_fonts.py 生成；url 均相对本文件。",
        "   中文字体的 WOFF2 为全量字符集（ASCII + 标点符号 + 假名 + GB2312 6763 字 + 项目用 GB2312 外汉字）；",
        "   同名 TTF 为原生备用（精简字符集，见 README.md）；Inter / Instrument Serif 为原样内容。",
        "   字体族名：Noto Serif SC、Noto Sans SC、LXGW WenKai、Instrument Serif、Inter。 */",
        "",
    ]
    for family, url, weight, style, feature, urange in faces:
        lines.append("@font-face {")
        lines.append(f"  font-family: '{family}';")
        lines.append(f"  src: url('{url}') format('woff2');")
        lines.append(f"  font-weight: {weight};")
        lines.append(f"  font-style: {style};")
        lines.append("  font-display: swap;")
        if feature:
            lines.append(f"  font-feature-settings: {feature};")
        if urange:
            lines.append(f"  unicode-range: {urange};")
        lines.append("}")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def main():
    parser = argparse.ArgumentParser(description="生成 Pagekin 设计交付字体子集")
    parser.add_argument("--full-ttf", action="store_true", help="TTF 也使用全量字符集（总大小会超过 20 MB）")
    args = parser.parse_args()

    if not SRC_DIR.is_dir():
        raise SystemExit(f"找不到源字体目录: {SRC_DIR}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    CHARSET_DIR.mkdir(parents=True, exist_ok=True)
    LICENSE_OUT.mkdir(parents=True, exist_ok=True)

    full, lite, charset_info = build_charsets()
    full_path = CHARSET_DIR / "woff2-full-unicodes.txt"
    lite_path = CHARSET_DIR / "ttf-lite-unicodes.txt"
    full_path.write_text(format_unicodes(full) + "\n", encoding="utf-8", newline="\n")
    lite_path.write_text(format_unicodes(lite) + "\n", encoding="utf-8", newline="\n")

    print("字符集：")
    print(f"  base 符号/假名/标点: {charset_info['baseSymbolsKanaPunct']}")
    print(f"  GB2312 汉字: {charset_info['gb2312']['total']}（一级 {charset_info['gb2312']['level1']}，二级 {charset_info['gb2312']['level2']}）")
    print(f"  项目用二级汉字: {charset_info['projectLevel2Used']}；项目用 GB2312 外汉字: {charset_info['projectExtraCjk']}")
    print(f"  full(WOFF2)={charset_info['fullCount']}；lite(TTF)={charset_info['liteCount']}")

    manifest = {
        "generatedBy": "scripts/subset_fonts.py",
        "sourceDir": "public/fonts",
        "subsetTool": "pyftsubset (fontTools)",
        "extraOptions": ["--layout-features+=pwid"],
        "charset": {
            **charset_info,
            "fullDescription": "ASCII 可打印 + 常用西文标点/符号 + CJK 符号与标点 + 全角形式 + 平假名/片假名 + GB2312 第 1 区符号 + GB2312 全部汉字 6763 + 项目用 GB2312 外汉字 253",
            "liteDescription": "ASCII 可打印 + 常用西文标点/符号 + CJK 符号与标点 + 全角形式 + 平假名/片假名 + GB2312 第 1 区符号 + GB2312 一级汉字 3755 + 项目用二级汉字 277 + 项目用 GB2312 外汉字 253",
        },
        "ttfCharset": "full" if args.full_ttf else "lite",
        "fonts": [],
    }

    # 1) 中文字体：WOFF2（full）+ TTF（lite / full）
    for base, family, role in CHINESE_FONTS:
        src = SRC_DIR / f"{base}.ttf"
        if not src.is_file():
            raise SystemExit(f"缺少源字体: {src}")
        entry = {"family": family, "role": role, "source": src.name, "sourceBytes": src.stat().st_size, "outputs": []}
        for fmt, cps_file, charset_name in (
            ("woff2", full_path, "full"),
            ("ttf", lite_path, "full" if args.full_ttf else "lite"),
        ):
            dst = OUT_DIR / f"{base}.{fmt}"
            secs = run_subset(src, dst, cps_file, flavor="woff2" if fmt == "woff2" else None)
            inspect = inspect_font(dst)
            entry["outputs"].append({
                "file": dst.name, "format": fmt, "charset": charset_name,
                "bytes": dst.stat().st_size, "sha256": sha256_file(dst), "inspect": inspect,
            })
            print(f"  {base}.{fmt}: {dst.stat().st_size:,} bytes ({human_mb(dst.stat().st_size)}), cmap {inspect['cmapCount']}, glyphs {inspect['glyphs']}, {secs:.1f}s")
        manifest["fonts"].append(entry)

    # 2) 拉丁字体：原样复制 + Inter 转 woff2
    for fname, family, role in COPY_FONTS:
        src = SRC_DIR / fname
        dst = OUT_DIR / fname
        if not src.is_file():
            raise SystemExit(f"缺少源字体: {src}")
        shutil.copy2(src, dst)
        key = "Inter" if family == "Inter" else "Instrument Serif"
        parent = next((e for e in manifest["fonts"] if e["family"] == key), None)
        if parent is None:
            parent = {"family": family, "role": role, "source": None, "sourceBytes": None, "outputs": []}
            manifest["fonts"].append(parent)
        parent["outputs"].append({
            "file": dst.name, "format": dst.suffix.lstrip("."), "charset": "original",
            "bytes": dst.stat().st_size, "sha256": sha256_file(dst), "inspect": inspect_font(dst),
        })
        print(f"  {dst.name}: {dst.stat().st_size:,} bytes（原样复制）")

    from fontTools.ttLib import TTFont

    for src_name, out_name in TO_WOFF2:
        src = SRC_DIR / src_name
        dst = OUT_DIR / out_name
        font = TTFont(str(src))
        font.flavor = "woff2"
        # 不改 head.modified 时间戳，保证重复运行字节级一致（否则 WOFF2 压缩结果会随保存时间变化）
        font.recalcTimestamp = False
        font.save(str(dst))
        font.close()
        parent = next(e for e in manifest["fonts"] if e["family"] == "Inter")
        parent["outputs"].append({
            "file": dst.name, "format": "woff2", "charset": "original",
            "bytes": dst.stat().st_size, "sha256": sha256_file(dst), "inspect": inspect_font(dst),
            "note": "由同目录 TTF 原样转容器（glyph / 轴不变）",
        })
        print(f"  {dst.name}: {dst.stat().st_size:,} bytes（TTF -> WOFF2，内容不变）")

    # 3) 许可证副本（OFL 要求随字体分发）
    for f in sorted(LICENSE_SRC.glob("*.txt")):
        shutil.copy2(f, LICENSE_OUT / f.name)

    # 4) fonts.css
    (OUT_DIR / "fonts.css").write_text(render_fonts_css(), encoding="utf-8", newline="\n")

    # 5) 汇总大小
    chinese_entries = [e for e in manifest["fonts"] if e["source"]]
    woff2_total = sum(o["bytes"] for e in chinese_entries for o in e["outputs"] if o["format"] == "woff2")
    ttf_total = sum(o["bytes"] for e in chinese_entries for o in e["outputs"] if o["format"] == "ttf")
    latin_total = sum(o["bytes"] for e in manifest["fonts"] if not e["source"] for o in e["outputs"])
    manifest["totals"] = {
        "chineseWoff2Bytes": woff2_total,
        "chineseTtfBytes": ttf_total,
        "chineseAllBytes": woff2_total + ttf_total,
        "latinBytes": latin_total,
        "allFontFilesBytes": woff2_total + ttf_total + latin_total,
    }
    (OUT_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )

    total = manifest["totals"]
    print("")
    print(f"中文字体 WOFF2 合计: {total['chineseWoff2Bytes']:,} bytes ({human_mb(total['chineseWoff2Bytes'])})")
    print(f"中文字体 TTF 合计:   {total['chineseTtfBytes']:,} bytes ({human_mb(total['chineseTtfBytes'])})")
    print(f"4 个中文字体输出合计: {total['chineseAllBytes']:,} bytes ({human_mb(total['chineseAllBytes'])})")
    print(f"拉丁字体（含原样 TTF 与 woff2）: {total['latinBytes']:,} bytes ({human_mb(total['latinBytes'])})")
    if total["chineseAllBytes"] > 20_000_000:
        print("提示：中文字体合计超过 20 MB 目标。")
    else:
        print("中文字体合计在 20 MB 目标内。")


if __name__ == "__main__":
    main()
