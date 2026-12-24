#!/usr/bin/env python3
"""thu_ppt_to_pptx.py — 把 longcarve-deck 的 thu-ppt 固定舞台 deck 导出回原生 .pptx。

和 tools/pptx_to_thu_ppt.py 互为逆过程：那边把 pptx 拆成固定 1280×720 舞台的
HTML（绝对定位矩形 / 图片 / 文本框 / 表格 / 内联 SVG 图表 / 讲者备注），这边把
这些元素逐个映射回 DrawingML / PresentationML，产出的 pptx 在 PowerPoint 里
打开要和原来那份 pptx 视觉一致。

支持的元素（就是 thu-ppt 转换器会写出来的全部东西）：
  div.thu-fill        → <p:sp> 纯色矩形
  img.thu-pic         → <p:pic> 图片（data: URI 或 assets/ 相对路径；按内容去重）
  .thu-t / h2.thu-t   → <p:sp> 文本框（定位/字号/粗斜体/颜色/对齐/行距/多段）
  table.thu-table     → <p:graphicFrame> 原生 a:tbl（列宽/行高/单元格填充/边框/
                        内边距/对齐/字号/粗体/颜色）
  div.thu-chartbox    → <p:pic>，嵌 SVG（asvg:svgBlip）+ 无头 Chrome 栅格化的
                        PNG 回退（--charts png 可只嵌 PNG）
  aside.notes         → notesSlide（Notes 段 + Sources 段 + 项目符号）

用法：
    python3 tools/thu_ppt_to_pptx.py --deck <deck 目录>
    python3 tools/thu_ppt_to_pptx.py --deck <deck 目录> -o out.pptx --charts svg

默认输出 <deck 目录>/<deck.id>.pptx。
"""
from __future__ import annotations

import argparse
import base64
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import tomllib
from urllib.parse import unquote
from xml.sax.saxutils import escape as xml_escape
import zipfile

TEMPLATE_DIR = Path(__file__).resolve().parent / "thu_ppt_template"
EMU_PER_PX = 9525            # 12192000 EMU / 1280 px
SLIDE_W_EMU = 12192000
SLIDE_H_EMU = 6858000
FONT_CN = "Microsoft YaHei"
FONT_MATH = "Cambria Math"
SVG_FONT = "Microsoft YaHei"
NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main"

# ---------------------------------------------------------------------------
# 极简 HTML DOM
# ---------------------------------------------------------------------------
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
        "meta", "param", "source", "track", "wbr"}


class Node:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag: str, attrs: dict | None = None, parent=None):
        self.tag = tag
        self.attrs = attrs or {}
        self.children: list = []
        self.parent = parent

    @property
    def classes(self) -> list[str]:
        return (self.attrs.get("class") or "").split()

    def has(self, c: str) -> bool:
        return c in self.classes

    def style(self) -> dict:
        return parse_style(self.attrs.get("style", ""))

    def text(self) -> str:
        out = []
        for ch in self.children:
            out.append(ch if isinstance(ch, str) else ch.text())
        return "".join(out)

    def iter(self):
        yield self
        for ch in self.children:
            if isinstance(ch, Node):
                yield from ch.iter()

    def find(self, pred):
        for n in self.iter():
            if isinstance(n, Node) and pred(n):
                return n
        return None

    def findall(self, pred) -> list:
        return [n for n in self.iter() if isinstance(n, Node) and pred(n)]


class _Builder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root")
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        n = Node(tag, dict(attrs), self.cur)
        self.cur.children.append(n)
        if tag not in VOID:
            self.cur = n

    def handle_startendtag(self, tag, attrs):
        n = Node(tag, dict(attrs), self.cur)
        self.cur.children.append(n)

    def handle_endtag(self, tag):
        p = self.cur
        while p is not self.root and p.tag != tag:
            p = p.parent
        if p is not self.root:
            self.cur = p.parent

    def handle_data(self, data):
        self.cur.children.append(data)

    def handle_comment(self, data):
        pass


def parse_html(html: str) -> Node:
    b = _Builder()
    b.feed(html)
    b.close()
    return b.root


# ---------------------------------------------------------------------------
# CSS / 数值小工具
# ---------------------------------------------------------------------------
def parse_style(s: str) -> dict:
    d: dict[str, str] = {}
    for part in (s or "").split(";"):
        if ":" not in part:
            continue
        k, v = part.split(":", 1)
        k = k.strip().lower()
        v = v.strip()
        if k:
            d[k] = v
    return d


_NUM = re.compile(r"^(-?[\d.]+)\s*(px|pt|%)?$")


def css_num(v: str | None, default: float = 0.0) -> float:
    """CSS 长度 → px（pt 按 4/3 折算）。"""
    if v is None:
        return default
    m = _NUM.match(str(v).strip())
    if not m:
        return default
    x = float(m.group(1))
    unit = m.group(2) or "px"
    if unit == "pt":
        x = x * 4 / 3
    return x


def fmt(x: float) -> str:
    if abs(x - round(x)) < 1e-6:
        return str(int(round(x)))
    return f"{x:.4f}".rstrip("0").rstrip(".")


def emu(px_val: float) -> int:
    return int(round(px_val * EMU_PER_PX))


def parse_color(v: str | None) -> str | None:
    """#rgb/#rrggbb/rgb()/rgba() → 'RRGGBB'；none/transparent → None。"""
    if not v:
        return None
    v = v.strip().lower()
    if v in ("none", "transparent", "initial", "inherit"):
        return None
    m = re.match(r"^#([0-9a-f]{3,8})$", v)
    if m:
        h = m.group(1)
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        elif len(h) == 4:
            h = "".join(c * 2 for c in h)
        if len(h) == 8:
            alpha = int(h[6:8], 16)
            if alpha == 0:
                return None
            h = h[:6]
        if len(h) == 6:
            return h.upper()
        return None
    m = re.match(r"^rgba?\(([^)]+)\)$", v)
    if m:
        parts = [p.strip() for p in m.group(1).replace("/", " ").split()]
        if len(parts) >= 3:
            try:
                rgb = [int(round(float(p.rstrip("%")))) for p in parts[:3]]
            except ValueError:
                return None
            if len(parts) >= 4:
                a = parts[3]
                try:
                    av = float(a.rstrip("%")) / (100 if a.endswith("%") else 1)
                except ValueError:
                    av = 1.0
                if av <= 0:
                    return None
            return "".join(f"{max(0, min(255, c)):02X}" for c in rgb)
    m = re.match(r"^#?([0-9a-f]{6})$", v)
    if m:
        return m.group(1).upper()
    return None


def esc(s: str) -> str:
    return xml_escape(s, {'"': "&quot;"})


def esc_text(s: str) -> str:
    return xml_escape(s)


def is_bold(weight: str | None) -> bool:
    if not weight:
        return False
    w = weight.strip().lower()
    if w in ("bold", "bolder"):
        return True
    try:
        return float(w) >= 600
    except ValueError:
        return False


def font_face(family: str | None) -> str:
    if family and "cambria math" in family.lower():
        return FONT_MATH
    return FONT_CN


# ---------------------------------------------------------------------------
# 媒体仓库（全 deck 共用，按内容寻址去重）
# ---------------------------------------------------------------------------
class MediaStore:
    def __init__(self):
        self.by_sha: dict[str, tuple[str, bytes]] = {}
        self.ext_by_sha: dict[str, str] = {}

    def add(self, data: bytes, ext: str) -> str:
        import hashlib
        sha = hashlib.sha1(data).hexdigest()
        if sha in self.by_sha:
            return self.by_sha[sha][0]
        ext = (ext or "png").lower().lstrip(".")
        if ext == "jpg":
            ext = "jpeg"
        name = f"image{len(self.by_sha) + 1}.{ext}"
        self.by_sha[sha] = (name, data)
        return name


def sniff_ext(data: bytes, fallback: str = "png") -> str:
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if b"<svg" in data[:400].lower():
        return "svg"
    return fallback


def load_img_src(src: str, deck_dir: Path) -> tuple[bytes, str]:
    src = (src or "").strip()
    if src.startswith("data:"):
        head, _, payload = src.partition(",")
        mime = head[5:].split(";")[0] or "image/png"
        if ";base64" in head:
            data = base64.b64decode(payload)
        else:
            data = unquote(payload).encode("utf-8")
        ext = mimetypes.guess_extension(mime) or ".png"
        return data, sniff_ext(data, ext.lstrip("."))
    p = deck_dir / unquote(src)
    if not p.is_file():
        raise FileNotFoundError(f"image not found: {src} (looked at {p})")
    data = p.read_bytes()
    ext = p.suffix.lstrip(".") or sniff_ext(data)
    return data, sniff_ext(data, ext)


def png_size(data: bytes) -> tuple[int, int] | None:
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
        w, h = struct.unpack(">II", data[16:24])
        return w, h
    return None


# ---------------------------------------------------------------------------
# SVG 序列化 + 栅格化
# ---------------------------------------------------------------------------
_ATTR_CASE = {
    "viewbox": "viewBox",
    "preserveaspectratio": "preserveAspectRatio",
    "gradientunits": "gradientUnits",
    "gradienttransform": "gradientTransform",
    "clippathunits": "clipPathUnits",
    "markerwidth": "markerWidth",
    "markerheight": "markerHeight",
    "refx": "refX",
    "refy": "refY",
    "textlength": "textLength",
    "lengthadjust": "lengthAdjust",
    "startoffset": "startOffset",
}


def _svg_attr_name(a: str) -> str:
    return _ATTR_CASE.get(a.lower(), a)


def _svg_escape_attr(v: str) -> str:
    return xml_escape(v, {'"': "&quot;"})


def serialize_svg_node(node: Node, is_root: bool = False) -> str:
    tag = node.tag
    attrs: list[tuple[str, str]] = []
    seen = set()
    if is_root:
        attrs.append(("xmlns", "http://www.w3.org/2000/svg"))
        seen.add("xmlns")
    for k, v in node.attrs.items():
        kl = k.lower()
        if kl in seen or kl == "style" or kl == "role":
            continue
        seen.add(kl)
        attrs.append((_svg_attr_name(kl), v))
    if is_root:
        attrs.append(("role", "img"))
    if tag == "text" and "font-family" not in node.attrs:
        attrs.append(("font-family", SVG_FONT))
    a_str = "".join(f' {k}="{_svg_escape_attr(str(v))}"' for k, v in attrs)
    inner = []
    for ch in node.children:
        if isinstance(ch, str):
            inner.append(esc_text(ch))
        else:
            inner.append(serialize_svg_node(ch))
    body = "".join(inner)
    if not body:
        return f"<{tag}{a_str}/>"
    return f"<{tag}{a_str}>{body}</{tag}>"


def find_chrome(explicit: str | None = None) -> str | None:
    cands = []
    if explicit:
        cands.append(explicit)
    if os.environ.get("LC_CHROME"):
        cands.append(os.environ["LC_CHROME"])
    cands += [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        shutil.which("google-chrome"),
        shutil.which("google-chrome-stable"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        shutil.which("microsoft-edge"),
    ]
    for c in cands:
        if c and Path(c).exists():
            return str(c)
    return None


def rasterize_svg(svg_xml: str, w: float, h: float, out_png: Path,
                  chrome: str, scale: float, workdir: Path) -> bool:
    """把独立 SVG 用无头 Chrome 截成透明底 PNG。"""
    W = max(1, int(math.ceil(w)))
    H = max(1, int(math.ceil(h)))
    html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}
svg{{display:block;width:{W}px;height:{H}px}}
text{{font-family:"{SVG_FONT}","PingFang SC","Hiragino Sans GB","Noto Sans SC",sans-serif}}
</style></head><body>{svg_xml}</body></html>
"""
    wrapper = workdir / (out_png.stem + ".html")
    wrapper.write_text(html, encoding="utf-8")
    profile = workdir / "chrome-profile"
    cmd = [
        chrome, "--headless=new", "--disable-gpu", "--hide-scrollbars",
        "--default-background-color=00000000",
        f"--force-device-scale-factor={fmt(scale)}",
        f"--window-size={W},{H}",
        f"--user-data-dir={profile}",
        "--virtual-time-budget=1500",
        "--run-all-compositor-stages-before-draw",
        f"--screenshot={out_png}",
        wrapper.as_uri(),
    ]
    try:
        r = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=90, check=False)
    except (subprocess.TimeoutExpired, OSError) as e:
        print(f"WARNING: chrome rasterize failed ({e}) for {out_png.name}")
        return False
    return r.returncode == 0 and out_png.is_file() and out_png.stat().st_size > 0


# ---------------------------------------------------------------------------
# OOXML 小构件
# ---------------------------------------------------------------------------
def xfrm_xml(x: float, y: float, w: float, h: float) -> str:
    return (f'<a:xfrm><a:off x="{emu(x)}" y="{emu(y)}"/>'
            f'<a:ext cx="{max(1, emu(w))}" cy="{max(1, emu(h))}"/></a:xfrm>')


def solid_fill_xml(color: str | None) -> str:
    if not color:
        return "<a:noFill/>"
    return f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'


def rpr_xml(st: dict) -> str:
    size_px = css_num(st.get("font-size"), 24.0)
    sz = max(100, int(round(size_px * 0.75 * 100)))
    b = ' b="1"' if is_bold(st.get("font-weight")) else ' b="0"'
    i = ' i="1"' if (st.get("font-style") or "").strip().lower() in ("italic", "oblique") else ""
    color = parse_color(st.get("color")) or "000000"
    face = font_face(st.get("font-family"))
    attrs = f'sz="{sz}"{b}{i}'
    return (f'<a:rPr {attrs}><a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
            f'<a:latin typeface="{face}"/><a:ea typeface="{face}"/><a:cs typeface="{face}"/></a:rPr>')


_ALIGN = {"left": "l", "start": "l", "center": "ctr", "right": "r", "end": "r",
          "justify": "just"}


def algn_of(v: str | None) -> str | None:
    if not v:
        return None
    return _ALIGN.get(v.strip().lower())


def _lnspc_for_css_line_height(v: str | None) -> str:
    """HTML line-height（相对 CSS 字号）→ DrawingML spcPct。

    浏览器默认 line-height 1.2 ≈ PowerPoint 默认 100%；所以 pptpct = L / 1.2。
    0.98 → 81.67% → 取整到千分位 82000，和 pptxgenjs 原值完全对上。
    """
    if not v:
        return ""
    val = v.strip().lower()
    if val in ("normal", "initial", "inherit"):
        return ""
    try:
        if val.endswith("px") or val.endswith("pt"):
            return ""
        ratio = float(val)
    except ValueError:
        return ""
    pct = ratio / 1.2 * 100.0
    pct_int = int(round(pct)) * 1000
    return f'<a:lnSpc><a:spcPct val="{pct_int}"/></a:lnSpc>'


def collapse_ws(s: str) -> str:
    return re.sub(r"[ \t\r\n\f]+", " ", s)


# ---------------------------------------------------------------------------
# 文本框 / 段落
# ---------------------------------------------------------------------------
INHERIT_TEXT = ("font-size", "color", "font-weight", "font-style", "font-family",
                "text-align", "line-height")


def merge_text_style(parent: dict, node: Node) -> dict:
    st = {k: parent[k] for k in INHERIT_TEXT if k in parent}
    cs = node.style()
    for k in INHERIT_TEXT:
        if k in cs:
            st[k] = cs[k]
    if node.tag in ("b", "strong"):
        st["font-weight"] = "700"
    elif node.tag in ("i", "em"):
        st["font-style"] = "italic"
    return st


def collect_runs(node: Node, st: dict, runs: list) -> None:
    """把 node 的子内容摊平成 [(text|None, style)]；None 表示换行。"""
    for ch in node.children:
        if isinstance(ch, str):
            t = collapse_ws(ch)
            if t:
                runs.append((t, st))
        elif ch.tag == "br":
            runs.append((None, st))
        else:
            st2 = merge_text_style(st, ch)
            collect_runs(ch, st2, runs)


def trim_runs(runs: list) -> list:
    if not runs:
        return runs
    out = list(runs)
    # 段首空格
    while out and (out[0][0] is None or not out[0][0].strip()):
        if out[0][0] is None:
            break
        out.pop(0)
    if out and out[0][0] is not None:
        out[0] = (out[0][0].lstrip(" "), out[0][1])
        if not out[0][0]:
            out.pop(0)
    while out and (out[-1][0] is None or not out[-1][0].strip()):
        if out[-1][0] is None:
            break
        out.pop()
    if out and out[-1][0] is not None:
        out[-1] = (out[-1][0].rstrip(" "), out[-1][1])
        if not out[-1][0]:
            out.pop()
    # 合并相邻同样式 run
    merged: list = []
    for text, st in out:
        if text and merged and merged[-1][0] is not None and merged[-1][1] is st:
            merged[-1] = (merged[-1][0] + text, st)
        elif text and merged and merged[-1][0] is not None and merged[-1][1] == st:
            merged[-1] = (merged[-1][0] + text, st)
        else:
            merged.append((text, st))
    return merged


SLDNUM_FIELD_ID = "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}"


def paragraph_xml(runs: list, algn: str | None, lnspc: str,
                  slide_field: bool = False) -> str:
    ppr = ""
    if algn or lnspc:
        attr = f' algn="{algn}"' if algn else ""
        ppr = f"<a:pPr{attr}>{lnspc}</a:pPr>"
    inner = []
    if slide_field and len(runs) == 1 and runs[0][0] is not None:
        text, st = runs[0]
        # 页码用真正的 slidenum 域（和原 pptx 的 layout 页码一致：重排/增删页会自动更新）
        inner.append(f'<a:fld id="{SLDNUM_FIELD_ID}" type="slidenum">{rpr_xml(st)}'
                     f'<a:t>{esc_text(text)}</a:t></a:fld>')
        return f"<a:p>{ppr}{''.join(inner)}</a:p>"
    for text, st in runs:
        if text is None:
            inner.append("<a:br/>")
            continue
        space = ' xml:space="preserve"' if (text[:1].isspace() or text[-1:].isspace()) else ""
        inner.append(f'<a:r>{rpr_xml(st)}<a:t{space}>{esc_text(text)}</a:t></a:r>')
    if not inner:
        return f"<a:p>{ppr}</a:p>"
    return f"<a:p>{ppr}{''.join(inner)}</a:p>"


def textbox_paragraphs(el: Node) -> list[str]:
    """把一个 .thu-t 元素变成 <a:p> 列表。"""
    root_st = merge_text_style({"font-size": "24px"}, el)
    is_pagenum = "thu-pagenum" in el.classes
    blocks = [c for c in el.children if isinstance(c, Node) and c.tag in ("p", "div", "li")]
    paras: list[str] = []
    if blocks:
        for blk in blocks:
            st = merge_text_style(root_st, blk)
            runs: list = []
            collect_runs(blk, st, runs)
            runs = trim_runs(runs)
            algn = algn_of(st.get("text-align"))
            lnspc = _lnspc_for_css_line_height(st.get("line-height"))
            paras.append(paragraph_xml(runs, algn, lnspc, slide_field=is_pagenum))
    else:
        runs = []
        collect_runs(el, root_st, runs)
        runs = trim_runs(runs)
        algn = algn_of(root_st.get("text-align"))
        lnspc = _lnspc_for_css_line_height(root_st.get("line-height"))
        paras.append(paragraph_xml(runs, algn, lnspc, slide_field=is_pagenum))
    return paras


def textbox_xml(el: Node, box: tuple[float, float, float, float],
                shape_id: int, name: str) -> str:
    x, y, w, h = box
    paras = textbox_paragraphs(el)
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{shape_id}" name="{esc(name)}"/>'
        f'<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
        f'<p:spPr>{xfrm_xml(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:noFill/><a:ln w="0"><a:noFill/><a:prstDash val="solid"/></a:ln></p:spPr>'
        f'<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr">'
        f'<a:noAutofit/></a:bodyPr><a:lstStyle/>{"".join(paras)}</p:txBody></p:sp>'
    )


# ---------------------------------------------------------------------------
# 形状 / 图片
# ---------------------------------------------------------------------------
def rect_shape_xml(box, color: str, shape_id: int, name: str) -> str:
    x, y, w, h = box
    return (
        f'<p:sp><p:nvSpPr><p:cNvPr id="{shape_id}" name="{esc(name)}"/>'
        f'<p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
        f'<p:spPr>{xfrm_xml(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        f'<a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
        f'<a:ln w="0"><a:noFill/><a:prstDash val="solid"/></a:ln></p:spPr></p:sp>'
    )


def pic_xml(box, rid: str, shape_id: int, name: str,
            alt_svg_rid: str | None = None, descr: str = "") -> str:
    x, y, w, h = box
    blip = f'<a:blip r:embed="{rid}">'
    if alt_svg_rid:
        blip += ('<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">'
                 '<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" '
                 f'r:embed="{alt_svg_rid}"/></a:ext></a:extLst>')
    blip += "</a:blip>"
    return (
        f'<p:pic><p:nvPicPr><p:cNvPr id="{shape_id}" name="{esc(name)}" descr="{esc(descr)}"/>'
        f'<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>'
        f'<p:blipFill>{blip}<a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        f'<p:spPr>{xfrm_xml(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    )


# ---------------------------------------------------------------------------
# 表格
# ---------------------------------------------------------------------------
_BORDER_SIDES = ("left", "right", "top", "bottom")
_BORDER_TAG = {"left": "lnL", "right": "lnR", "top": "lnT", "bottom": "lnB"}


def border_xml(side: str, val: str | None) -> str:
    tag = _BORDER_TAG[side]
    val = (val or "").strip().lower()
    if not val or val == "none":
        return f'<a:{tag} w="0"><a:noFill/><a:prstDash val="solid"/></a:{tag}>'
    m = re.match(r"^([\d.]+)\s*px\s+solid\s+(.+)$", val)
    if not m:
        return f'<a:{tag} w="0"><a:noFill/><a:prstDash val="solid"/></a:{tag}>'
    w_px = float(m.group(1))
    color = parse_color(m.group(2)) or "000000"
    return (f'<a:{tag} w="{emu(w_px)}"><a:solidFill><a:srgbClr val="{color}"/></a:solidFill>'
            f'<a:prstDash val="solid"/></a:{tag}>')


def _paddings(padding: str | None) -> tuple[float, float, float, float]:
    """CSS padding → (top, right, bottom, left) px。"""
    if not padding:
        return 0.0, 0.0, 0.0, 0.0
    parts = [css_num(p.strip(), 0.0) for p in padding.strip().split() if p.strip()]
    if not parts:
        return 0.0, 0.0, 0.0, 0.0
    if len(parts) == 1:
        t = r = b = l = parts[0]
    elif len(parts) == 2:
        t = b = parts[0]
        r = l = parts[1]
    elif len(parts) == 3:
        t, r, b = parts
        l = r
    else:
        t, r, b, l = parts[:4]
    return t, r, b, l


def cell_paragraph_xml(td_style: dict, text: str) -> str:
    algn = algn_of(td_style.get("text-align")) or "l"
    st = {"font-size": td_style.get("font-size", "24px"),
          "color": td_style.get("color", "#000000"),
          "font-weight": td_style.get("font-weight", "400"),
          "font-style": td_style.get("font-style", "normal"),
          "font-family": td_style.get("font-family", "")}
    size_px = css_num(st.get("font-size"), 24.0)
    sz = max(100, int(round(size_px * 0.75 * 100)))
    t = collapse_ws(text or "").strip()
    if not t:
        return f'<a:p><a:pPr algn="{algn}"/><a:endParaRPr lang="zh-CN" sz="{sz}"/></a:p>'
    space = ' xml:space="preserve"' if (t[:1].isspace() or t[-1:].isspace()) else ""
    return (f'<a:p><a:pPr algn="{algn}"/>'
            f'<a:r>{rpr_xml(st)}<a:t{space}>{esc_text(t)}</a:t></a:r>'
            f'<a:endParaRPr lang="zh-CN" sz="{sz}"/></a:p>')


def table_xml(tbl_el: Node, box: tuple[float, float, float, float],
              shape_id: int, name: str) -> str:
    x, y, box_w, box_h = box
    grid = []
    for col in tbl_el.findall(lambda n: n.tag == "col"):
        grid.append(css_num(col.style().get("width"), 0.0))
    if not grid:
        grid = [box_w]
    rows = tbl_el.findall(lambda n: n.tag == "tr")
    row_heights = []
    for tr in rows:
        h = css_num(tr.style().get("height"), 0.0)
        row_heights.append(h)
    total_h = sum(h for h in row_heights if h > 0) or box_h
    # 若个别行没写高度，用表格总高均摊补齐
    if any(h <= 0 for h in row_heights) and rows:
        known = sum(h for h in row_heights if h > 0)
        rest = max(0.0, (box_h or total_h) - known)
        missing = sum(1 for h in row_heights if h <= 0)
        per = rest / missing if missing and rest > 0 else (total_h / len(rows))
        row_heights = [h if h > 0 else per for h in row_heights]
        total_h = sum(row_heights)

    out = [f'<a:tbl><a:tblPr firstRow="0" firstCol="0" lastRow="0" lastCol="0" bandRow="0" bandCol="0"/>'
           '<a:tblGrid>' + "".join(f'<a:gridCol w="{emu(w)}"/>' for w in grid) + '</a:tblGrid>']
    for ri, tr in enumerate(rows):
        cells = [c for c in tr.children if isinstance(c, Node) and c.tag in ("td", "th")]
        out.append(f'<a:tr h="{emu(row_heights[ri])}">')
        for td in cells:
            st = td.style()
            span = int(td.attrs.get("colspan") or 1)
            t, r, b, l = _paddings(st.get("padding"))
            va = (st.get("vertical-align") or "middle").lower()
            anchor = {"middle": "ctr", "center": "ctr", "top": "t", "bottom": "b"}.get(va, "ctr")
            tcpr = (f'<a:tcPr marL="{emu(l)}" marR="{emu(r)}" marT="{emu(t)}" marB="{emu(b)}" '
                    f'anchor="{anchor}">'
                    + border_xml("left", st.get("border-left"))
                    + border_xml("right", st.get("border-right"))
                    + border_xml("top", st.get("border-top"))
                    + border_xml("bottom", st.get("border-bottom"))
                    + solid_fill_xml(parse_color(st.get("background")))
                    + "</a:tcPr>")
            span_attr = f' gridSpan="{span}"' if span > 1 else ""
            cell_body = "".join(cell_paragraph_xml(st, td.text()) for _ in [0])
            out.append(f'<a:tc{span_attr}><a:txBody><a:bodyPr/><a:lstStyle/>{cell_body}</a:txBody>{tcpr}</a:tc>')
        out.append("</a:tr>")
    out.append("</a:tbl>")
    tbl_xml = "".join(out)
    return (
        f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{shape_id}" name="{esc(name)}"/>'
        f'<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/>'
        f'</p:nvGraphicFramePr>'
        f'<p:xfrm><a:off x="{emu(x)}" y="{emu(y)}"/>'
        f'<a:ext cx="{emu(sum(grid))}" cy="{emu(total_h)}"/></p:xfrm>'
        f'<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        f'{tbl_xml}</a:graphicData></a:graphic></p:graphicFrame>'
    )


# ---------------------------------------------------------------------------
# 单页渲染
# ---------------------------------------------------------------------------
class SlideBuilder:
    def __init__(self, media: MediaStore, chart_dir: Path, chrome: str | None,
                 chart_mode: str, raster_scale: float, chart_cache: dict):
        self.media = media
        self.chart_dir = chart_dir
        self.chrome = chrome
        self.chart_mode = chart_mode
        self.raster_scale = raster_scale
        self.chart_cache = chart_cache
        self.next_id = 2
        self.rels: list[tuple[str, str, str]] = []   # (rId, Type, Target)
        self.rid_seq = 0
        self.used_names: dict[str, int] = {}

    def add_rel(self, typ: str, target: str) -> str:
        self.rid_seq += 1
        rid = f"rId{self.rid_seq}"
        self.rels.append((rid, typ, target))
        return rid

    def new_id(self) -> int:
        i = self.next_id
        self.next_id += 1
        return i

    def auto_name(self, base: str) -> str:
        k = self.used_names.get(base, 0) + 1
        self.used_names[base] = k
        return f"{base} {k}" if k > 1 else base

    def shape_name(self, el: Node) -> str:
        cls = el.classes
        if el.tag == "h2" and "thu-title" in cls:
            return self.auto_name("Title")
        if "thu-sub" in cls:
            return self.auto_name("Subtitle")
        if "thu-src" in cls:
            return self.auto_name("Source")
        if "thu-pagenum" in cls:
            return self.auto_name("Page Number")
        return self.auto_name("TextBox")

    def render(self, canvas: Node, deck_dir: Path, stage: tuple[float, float]):
        sw, sh = stage
        sx = SLIDE_W_EMU / sw
        sy = SLIDE_H_EMU / sh
        shapes: list[str] = []
        for el in canvas.children:
            if not isinstance(el, Node):
                continue
            st = el.style()
            box = (css_num(st.get("left")), css_num(st.get("top")),
                   css_num(st.get("width")), css_num(st.get("height")))
            cls = el.classes
            if el.tag == "div" and "thu-fill" in cls:
                color = parse_color(st.get("background"))
                if not color:
                    continue
                shapes.append(rect_shape_xml(box, color, self.new_id(), self.auto_name("Rectangle")))
            elif el.tag == "img" and "thu-pic" in cls:
                data, ext = load_img_src(el.attrs.get("src", ""), deck_dir)
                name = self.media.add(data, ext)
                rid = self.add_rel(
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
                    f"../media/{name}")
                shapes.append(pic_xml(box, rid, self.new_id(), self.auto_name("Picture"),
                                      descr=el.attrs.get("alt", "")))
            elif "thu-chartbox" in cls:
                svg = el.find(lambda n: n.tag == "svg")
                if svg is None:
                    continue
                xml = self.chart_shape(svg, box, deck_dir)
                if xml:
                    shapes.append(xml)
            elif el.tag == "table" and "thu-table" in cls:
                shapes.append(table_xml(el, box, self.new_id(), self.auto_name("Table")))
            elif "thu-t" in cls or (el.tag in ("div", "h2") and el.text().strip()
                                     and self._looks_like_text(el)):
                if not el.text().strip():
                    continue
                shapes.append(textbox_xml(el, box, self.new_id(), self.shape_name(el)))
            else:
                print(f"WARNING: unsupported slide element <{el.tag} class=\"{' '.join(cls)}\"> skipped")
        return shapes, (sx, sy)

    @staticmethod
    def _looks_like_text(el: Node) -> bool:
        return bool(el.text().strip()) and el.tag in ("div", "h2", "h1", "h3", "p")

    def chart_shape(self, svg: Node, box, deck_dir: Path) -> str | None:
        vb = (svg.attrs.get("viewbox") or "").split()
        w = css_num(svg.attrs.get("width"), 0.0) or css_num(box[2])
        h = css_num(svg.attrs.get("height"), 0.0) or css_num(box[3])
        if len(vb) == 4:
            try:
                w = w or float(vb[2])
                h = h or float(vb[3])
            except ValueError:
                pass
        w = w or box[2]
        h = h or box[3]
        svg_xml = serialize_svg_node(svg, is_root=True)
        import hashlib
        key = hashlib.sha1(svg_xml.encode("utf-8")).hexdigest()[:16]

        png_name = None
        svg_name = None
        if self.chart_mode in ("svg", "png"):
            cached = self.chart_cache.get(key)
            if cached is None:
                cached = {}
                self.chart_cache[key] = cached
                if self.chrome:
                    png_path = self.chart_dir / f"chart-{len(self.chart_cache):02d}.png"
                    ok = rasterize_svg(svg_xml, w, h, png_path, self.chrome,
                                       self.raster_scale, self.chart_dir)
                    if ok:
                        png_data = png_path.read_bytes()
                        cached["png"] = png_data
                cached["svg"] = svg_xml.encode("utf-8")
            png_data = cached.get("png")
            svg_data = cached.get("svg")
            if png_data:
                png_name = self.media.add(png_data, "png")
            if self.chart_mode == "svg" and svg_data:
                svg_name = self.media.add(svg_data, "svg")
            if not png_data and self.chart_mode == "svg" and svg_data:
                # 没有 Chrome 时退化为只嵌 SVG（PowerPoint 2016+ 可显示）
                pass
            if not png_data and not svg_data:
                return None
        if not png_name and not svg_name:
            print("WARNING: chart could not be rasterized (no Chrome?) — skipped")
            return None
        alt_svg_rid = None
        if svg_name:
            alt_svg_rid = self.add_rel(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
                f"../media/{svg_name}")
        png_rid = self.add_rel(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
            f"../media/{png_name or svg_name}")
        return pic_xml(box, png_rid, self.new_id(), self.auto_name("Chart"),
                       alt_svg_rid=alt_svg_rid)


# ---------------------------------------------------------------------------
# 备注页
# ---------------------------------------------------------------------------
def notes_paragraphs(aside: Node | None) -> list[str]:
    if aside is None:
        return []
    normal, sources = [], []
    for ch in aside.children:
        if not isinstance(ch, Node):
            continue
        if ch.tag == "p":
            txt = collapse_ws(ch.text()).strip()
            if not txt:
                continue
            (sources if "src" in ch.classes else normal).append(txt)
        elif ch.tag in ("ul", "ol"):
            for li in ch.findall(lambda n: n.tag == "li"):
                txt = collapse_ws(li.text()).strip()
                if txt:
                    normal.append(txt)
    if not normal and not sources:
        return []
    paras: list[str] = []

    def plain_run(t: str, bold=False) -> str:
        b = ' b="1"' if bold else ""
        space = ' xml:space="preserve"' if (t[:1].isspace() or t[-1:].isspace()) else ""
        return f'<a:r><a:rPr{b}/><a:t{space}>{esc_text(t)}</a:t></a:r>'

    def bullet(t: str) -> str:
        return ('<a:p><a:pPr marL="228600" indent="-114300"><a:spcAft><a:spcPts val="0"/></a:spcAft>'
                '<a:buChar char="•"/></a:pPr>' + plain_run(t) + '</a:p>')

    paras.append("<a:p>" + plain_run("Notes", bold=True) + "</a:p>")
    paras.extend(bullet(t) for t in normal)
    if sources:
        paras.append("<a:p/>")
        paras.append("<a:p/>")
        paras.append("<a:p>" + plain_run("Sources", bold=True) + "</a:p>")
        paras.extend(bullet(t) for t in sources)
    return paras


def notes_slide_xml(paras: list[str]) -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr><a:xfrm/></p:grpSpPr>'
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph type="sldImg" idx="0"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/>'
        '<p:txBody><a:bodyPr/><a:lstStyle/>' + "".join(paras) + '</p:txBody></p:sp>'
        '<p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number Placeholder 3"/><p:cNvSpPr/>'
        '<p:nvPr><p:ph type="sldNum" idx="5"/></p:nvPr></p:nvSpPr><p:spPr/>'
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>'
        '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>'
    )


# ---------------------------------------------------------------------------
# 读取 deck
# ---------------------------------------------------------------------------
def load_deck_slides(deck_dir: Path) -> list[tuple[Node, Node | None]]:
    """按 build.py 的顺序（title_section 在前，sections/*.html 排序）返回
    [(section 节点, aside 或 None)]。"""
    cfg = tomllib.loads((deck_dir / "deck.toml").read_text(encoding="utf-8")).get("deck", {})
    files: list[Path] = []
    title_file = (cfg.get("title_section") or "").strip()
    if title_file:
        tf = deck_dir / title_file
        if tf.is_file():
            files.append(tf)
    sec_dir = deck_dir / "sections"
    if sec_dir.is_dir():
        files.extend(sorted(p for p in sec_dir.glob("*.html")
                            if p.resolve() != (deck_dir / title_file).resolve()
                            if not p.name.startswith("_")))
    if not files:
        raise SystemExit(f"ERROR: no title_section/sections found under {deck_dir}")
    slides: list[tuple[Node, Node | None]] = []
    for f in files:
        doc = parse_html(f.read_text(encoding="utf-8"))
        secs = doc.findall(lambda n: n.tag == "section" and "thu-slide" in n.classes)
        for sec in secs:
            aside = sec.find(lambda n: n.tag == "aside" and "notes" in n.classes)
            slides.append((sec, aside))
    if not slides:
        raise SystemExit(f"ERROR: no <section class=\"thu-slide\"> found under {deck_dir} "
                         f"(this exporter only supports thu-ppt fixed-stage decks)")
    return slides


def stage_size(sec: Node) -> tuple[float, float]:
    frame = sec.find(lambda n: "stage-frame" in n.classes)
    if frame is None:
        return 1280.0, 720.0
    try:
        w = float(frame.attrs.get("data-stage-w") or 1280)
        h = float(frame.attrs.get("data-stage-h") or 720)
    except ValueError:
        return 1280.0, 720.0
    return w, h


# ---------------------------------------------------------------------------
# 打包
# ---------------------------------------------------------------------------
def slide_xml(shapes: list[str], bg: str = "FFFFFF") -> str:
    body = "".join(shapes)
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="' + bg + '"/></a:solidFill>'
        '<a:effectLst/></p:bgPr></p:bg>'
        '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
        '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
        + body + '</p:spTree></p:cSld>'
        '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
    )


def rels_xml(rels: list[tuple[str, str, str]]) -> str:
    items = "".join(
        f'<Relationship Id="{rid}" Type="{typ}" Target="{esc(target)}"/>'
        for rid, typ, target in rels)
    return ('<?xml version="1.0" encoding="utf-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + items + '</Relationships>')


RT = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def slide_master_xml() -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:cSld name="Blank"><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'
        '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
        '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
        '</p:spTree></p:cSld>'
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" '
        'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" '
        'hlink="hlink" folHlink="folHlink"/>'
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId2"/></p:sldLayoutIdLst>'
        '</p:sldMaster>'
    )


def slide_layout_xml() -> str:
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
        'type="blank" preserve="1">'
        '<p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/>'
        '<p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>'
        '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>'
        '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
    )


def presentation_xml(n_slides: int, have_notes: bool) -> str:
    sld_ids = "".join(
        f'<p:sldId id="{256 + i}" r:id="rId{100 + i}"/>' for i in range(n_slides))
    notes_lst = '<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>' if have_notes else ''
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">'
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
        + notes_lst +
        f'<p:sldIdLst>{sld_ids}</p:sldIdLst>'
        f'<p:sldSz cx="{SLIDE_W_EMU}" cy="{SLIDE_H_EMU}" type="screen16x9"/>'
        '<p:notesSz cx="6858000" cy="9144000"/>'
        '<p:defaultTextStyle><a:defPPr><a:defRPr lang="zh-CN"/></a:defPPr></p:defaultTextStyle>'
        '</p:presentation>'
    )


def presentation_rels(n_slides: int, have_notes: bool) -> str:
    rels = [("rId1", f"{RT}/slideMaster", "slideMasters/slideMaster1.xml")]
    nxt = 2
    if have_notes:
        rels.append((f"rId{nxt}", f"{RT}/notesMaster", "notesMasters/notesMaster1.xml"))
        nxt += 1
    rels.append((f"rId{nxt}", f"{RT}/presProps", "presProps.xml"))
    nxt += 1
    rels.append((f"rId{nxt}", f"{RT}/theme", "theme/theme1.xml"))
    nxt += 1
    rels.append((f"rId{nxt}", f"{RT}/tableStyles", "tableStyles.xml"))
    nxt += 1
    assert nxt <= 100, "too many fixed rels"
    for i in range(n_slides):
        rels.append((f"rId{100 + i}", f"{RT}/slide", f"slides/slide{i + 1}.xml"))
    return rels_xml(rels)


def content_types_xml(n_slides: int, media_exts: set[str], n_notes: int) -> str:
    P = "application/vnd.openxmlformats-officedocument.presentationml"
    defaults = [
        ("rels", "application/vnd.openxmlformats-package.relationships+xml"),
        ("xml", "application/xml"),
    ]
    ext_map = {"png": "image/png", "jpeg": "image/jpeg", "jpg": "image/jpeg",
               "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml"}
    for e in sorted(media_exts):
        defaults.append((e, ext_map.get(e, "application/octet-stream")))
    overrides = [
        ("/docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"),
        ("/docProps/app.xml", "application/vnd.openxmlformats-officedocument.extended-properties+xml"),
        ("/ppt/presentation.xml", f"{P}.presentation.main+xml"),
        ("/ppt/presProps.xml", f"{P}.presProps+xml"),
        ("/ppt/tableStyles.xml", f"{P}.tableStyles+xml"),
        ("/ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml"),
        ("/ppt/slideMasters/slideMaster1.xml", f"{P}.slideMaster+xml"),
        ("/ppt/slideLayouts/slideLayout1.xml", f"{P}.slideLayout+xml"),
    ]
    if n_notes:
        overrides.append(("/ppt/notesMasters/notesMaster1.xml", f"{P}.notesMaster+xml"))
    for i in range(n_slides):
        overrides.append((f"/ppt/slides/slide{i + 1}.xml", f"{P}.slide+xml"))
    for i in range(n_notes):
        overrides.append((f"/ppt/notesSlides/notesSlide{i + 1}.xml", f"{P}.notesSlide+xml"))
    d = "".join(f'<Default Extension="{e}" ContentType="{ct}"/>' for e, ct in defaults)
    o = "".join(f'<Override PartName="{p}" ContentType="{ct}"/>' for p, ct in overrides)
    return ('<?xml version="1.0" encoding="utf-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            + d + o + '</Types>')


def doc_props(title: str, n_slides: int, n_notes: int) -> tuple[str, str]:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    core = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        f'<dc:title>{esc_text(title)}</dc:title><dc:creator>longcarve-deck</dc:creator>'
        '<cp:lastModifiedBy>longcarve-deck</cp:lastModifiedBy>'
        f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created>'
        f'<dcterms:modified xsi:type="dcterms:W3CDTF">{now}</dcterms:modified>'
        '</cp:coreProperties>'
    )
    app = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" '
        'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
        '<Application>longcarve-deck</Application><PresentationFormat>On-screen Show (16:9)</PresentationFormat>'
        f'<Slides>{n_slides}</Slides><Notes>{n_notes}</Notes><HiddenSlides>0</HiddenSlides>'
        '<Company></Company><AppVersion>16.0000</AppVersion></Properties>'
    )
    return core, app


def export_deck(deck_dir: Path, out_path: Path, *, charts: str = "svg",
                chrome_path: str | None = None, scale: float = 2.0,
                notes: bool = True) -> dict:
    cfg = tomllib.loads((deck_dir / "deck.toml").read_text(encoding="utf-8")).get("deck", {})
    deck_id = cfg.get("id") or deck_dir.name
    title = cfg.get("title") or deck_id

    slides = load_deck_slides(deck_dir)
    media = MediaStore()
    chrome = find_chrome(chrome_path)
    if charts != "none" and chrome is None:
        print("WARNING: no Chrome/Chromium found; charts will be embedded as SVG only "
              "(pass --chrome PATH or set LC_CHROME)")
    chart_cache: dict = {}
    chart_dir = Path(tempfile.mkdtemp(prefix="lc-chart-"))
    try:
        slide_parts: list[tuple[str, list[tuple[str, str, str]]]] = []
        notes_parts: list[tuple[str, int, bool]] = []      # (xml, slide_index, has_notes)
        for idx, (sec, aside) in enumerate(slides):
            canvas = sec.find(lambda n: "stage-canvas" in n.classes)
            if canvas is None:
                print(f"WARNING: slide {idx + 1} has no .stage-canvas — skipped")
                continue
            stage = stage_size(sec)
            sb = SlideBuilder(media, chart_dir, chrome, charts, scale, chart_cache)
            # rId1 = slideLayout
            sb.add_rel(f"{RT}/slideLayout", "../slideLayouts/slideLayout1.xml")
            shapes, _scale = sb.render(canvas, deck_dir, stage)
            paras = notes_paragraphs(aside) if notes else []
            notes_rel_id = None
            if paras:
                sb.rid_seq += 0
                notes_rel_id = sb.add_rel(f"{RT}/notesSlide", f"../notesSlides/notesSlide{idx + 1}.xml")
            slide_parts.append((slide_xml(shapes), sb.rels))
            if paras:
                notes_parts.append((notes_slide_xml(paras), idx + 1, True))
        n_slides = len(slide_parts)
        if n_slides == 0:
            raise SystemExit("ERROR: nothing exported")

        # notesSlide 的编号可能因无备注的页而错位：重新按连续序号写
        # （上面用 idx+1 命名，这里改成按实际 notes 计数连续编号）
        # 简化：重新生成 slide rels 里的 notesSlide target
        notes_by_slide: dict[int, str] = {}
        fixed_notes: list[str] = []
        note_no = 0
        # 先建映射：slide_parts 顺序即 1..n；notes_parts 带原始 idx(1-based)
        for xml, sidx, _ in notes_parts:
            note_no += 1
            notes_by_slide[sidx] = f"notesSlide{note_no}.xml"
            fixed_notes.append(xml)
        for i, (sx, rels) in enumerate(slide_parts):
            new_rels = []
            for rid, typ, target in rels:
                if typ.endswith("/notesSlide"):
                    target = f"../notesSlides/{notes_by_slide[i + 1]}"
                new_rels.append((rid, typ, target))
            slide_parts[i] = (sx, new_rels)

        total_notes = len(fixed_notes)
        have_notes = total_notes > 0

        # 打包
        tmp = Path(tempfile.mkdtemp(prefix="lc-pptx-"))
        try:
            zpath = tmp / "out.pptx"
            with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
                media_exts = {name.rsplit(".", 1)[-1] for name, _ in media.by_sha.values()}
                z.writestr("[Content_Types].xml",
                           content_types_xml(n_slides, media_exts, total_notes))
                z.writestr("_rels/.rels", rels_xml([
                    ("rId1", f"{RT}/officeDocument", "ppt/presentation.xml"),
                    ("rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
                     "docProps/core.xml"),
                    ("rId3", f"{RT}/extended-properties", "docProps/app.xml"),
                ]))
                core, app = doc_props(title, n_slides, total_notes)
                z.writestr("docProps/core.xml", core)
                z.writestr("docProps/app.xml", app)
                z.writestr("ppt/presentation.xml", presentation_xml(n_slides, have_notes))
                z.writestr("ppt/_rels/presentation.xml.rels",
                           presentation_rels(n_slides, have_notes))
                for name in ("presProps.xml", "tableStyles.xml", "theme1.xml"):
                    src = TEMPLATE_DIR / name
                    dst = "ppt/theme/theme1.xml" if name == "theme1.xml" else f"ppt/{name}"
                    z.writestr(dst, src.read_bytes())
                z.writestr("ppt/slideMasters/slideMaster1.xml", slide_master_xml())
                z.writestr("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels_xml([
                    ("rId1", f"{RT}/theme", "../theme/theme1.xml"),
                    ("rId2", f"{RT}/slideLayout", "../slideLayouts/slideLayout1.xml"),
                ]))
                z.writestr("ppt/slideLayouts/slideLayout1.xml", slide_layout_xml())
                z.writestr("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels_xml([
                    ("rId1", f"{RT}/slideMaster", "../slideMasters/slideMaster1.xml"),
                ]))
                if have_notes:
                    z.writestr("ppt/notesMasters/notesMaster1.xml",
                               (TEMPLATE_DIR / "notesMaster1.xml").read_bytes())
                    z.writestr("ppt/notesMasters/_rels/notesMaster1.xml.rels", rels_xml([
                        ("rId1", f"{RT}/theme", "../theme/theme1.xml"),
                    ]))
                for i, (sx, rels) in enumerate(slide_parts):
                    z.writestr(f"ppt/slides/slide{i + 1}.xml", sx)
                    z.writestr(f"ppt/slides/_rels/slide{i + 1}.xml.rels", rels_xml(rels))
                # 备注页 rels：找它对应的 slide 号
                slide_of_note = {sidx: f"slide{sidx}.xml" for sidx in notes_by_slide}
                note_no = 0
                for sidx in sorted(notes_by_slide):
                    note_no += 1
                    xml = fixed_notes[note_no - 1]
                    z.writestr(f"ppt/notesSlides/{notes_by_slide[sidx]}", xml)
                    z.writestr(f"ppt/notesSlides/_rels/{notes_by_slide[sidx]}.rels", rels_xml([
                        ("rId1", f"{RT}/slide", f"../slides/{slide_of_note[sidx]}"),
                        ("rId2", f"{RT}/notesMaster", "../notesMasters/notesMaster1.xml"),
                    ]))
                for name, data in media.by_sha.values():
                    z.writestr(f"ppt/media/{name}", data)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(zpath, out_path)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    finally:
        shutil.rmtree(chart_dir, ignore_errors=True)

    return {
        "deck": deck_id, "title": title, "slides": n_slides, "notes": total_notes,
        "out": str(out_path), "bytes": out_path.stat().st_size,
        "media": len(media.by_sha),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--deck", required=True, metavar="DIR", help="thu-ppt longcarve deck 目录")
    ap.add_argument("-o", "--out", default=None, metavar="FILE",
                    help="输出 .pptx（默认 <deck>/<deck.id>.pptx）")
    ap.add_argument("--charts", choices=("svg", "png", "none"), default="svg",
                    help="svg=嵌 SVG+PNG 回退（默认）；png=只嵌栅格 PNG；none=略过图表")
    ap.add_argument("--scale", type=float, default=2.0,
                    help="图表栅格化倍率（默认 2）")
    ap.add_argument("--chrome", default=None, metavar="PATH",
                    help="Chrome/Chromium 可执行文件（用来把 SVG 图表栅格化成 PNG）")
    ap.add_argument("--no-notes", action="store_true", help="不导出讲者备注")
    ap.add_argument("--json", action="store_true", help="打印 JSON 结果")
    a = ap.parse_args()

    deck_dir = Path(a.deck).resolve()
    if not (deck_dir / "deck.toml").is_file():
        print(f"ERROR: {deck_dir} is not a deck (no deck.toml)", file=sys.stderr)
        return 2
    cfg = tomllib.loads((deck_dir / "deck.toml").read_text(encoding="utf-8")).get("deck", {})
    out = Path(a.out).resolve() if a.out else deck_dir / f"{cfg.get('id') or deck_dir.name}.pptx"
    info = export_deck(deck_dir, out, charts=a.charts, chrome_path=a.chrome,
                       scale=a.scale, notes=not a.no_notes)
    if a.json:
        print(json.dumps(info, ensure_ascii=False))
    else:
        print(f"exported {info['out']}  ({info['slides']} slides, {info['notes']} notes, "
              f"{info['media']} media, {info['bytes']:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())