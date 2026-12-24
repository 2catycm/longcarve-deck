#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pptx_to_thu_ppt.py — 把「清华 · 顶边白底」版式的 .pptx 复刻成固定舞台 deck。

    python3 tools/pptx_to_thu_ppt.py 答辩.pptx --out ../中期答辩-longcarve

读一份 pptx（Walnut Exporter / 工作台 pptxgenjs 导出的 16:9 稿），按 1280×720
的像素坐标逐元素还原成 `theme = "thu-ppt"` 的 longcarve-deck：

  * 版式里的静态装饰（紫页眉带 / 底栏 / 校徽 / 校名 / 页码）→ 每页都带的
    `.thu-fill` / `.thu-pic` / 页码文本，页码里的 `slidenum` 域换成当前页序；
  * 占位符（title / subTitle / body）继承版式里的位置与字符样式，文本取幻灯片；
  * 普通文本框 → 绝对定位的 `.thu-t`；出处（body idx2）带 `cite` 类；
  * 表格 a:tbl → `.thu-table`（列宽、行高、单元格边距、四条边框、底色、字号）；
  * 图表（柱状 / 折线）→ 内联 SVG 的 `.thu-chartbox`，按 PowerPoint 的版面几何
    手绘网格线、柱、曲线、数据标签、图例；
  * 讲者备注 notesSlide → `<aside class="notes">`（Notes 段与 Sources 段）。

生成的 deck 目录结构：

    <out>/
      deck.toml               # theme = "thu-ppt"，title_section = "cover.html"
      cover.html              # 第 1 页（手写标题页位）
      sections/01-*.html …    # 第 2 页起，一页一个片段
      assets/…                # 从 pptx media 拷出的图片

只依赖标准库（zipfile + ElementTree）。
"""

from __future__ import annotations

import argparse
import html as _html
import posixpath
import re
import shutil
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

EMU = 9525.0  # 1 px @96dpi

NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
NS_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
A = "{%s}" % NS_A
P = "{%s}" % NS_P
R = "{%s}" % NS_R
C = "{%s}" % NS_C

ALGN = {"l": "left", "ctr": "center", "r": "right", "just": "justify", "dist": "justify"}
ANCHOR = {"t": "flex-start", "ctr": "center", "b": "flex-end"}
FONT_STACK = {
    "Microsoft YaHei": None,  # theme default
    "微软雅黑": None,
    # 单引号：这段 CSS 会原样写进 HTML 的 style="…"，双引号会把属性截断。
    # 装了 Cambria Math 的机器（Windows/Office）直接用原字体；没装的 mac 退到
    # 浏览器 serif（Times 的括号字形最接近原 pptx 渲染，实测 MAE 7.0 vs 7.15）。
    "Cambria Math": "'Cambria Math',serif",
}


# --------------------------------------------------------------------------
# 小工具
# --------------------------------------------------------------------------

def n(v: float) -> str:
    """数字 → 紧凑字符串（最多两位小数）。"""
    return ("%.2f" % float(v)).rstrip("0").rstrip(".")


def px(v) -> float:
    return round(int(v) / EMU, 2)


def esc(s: str) -> str:
    return _html.escape(s or "", quote=False)


def attr(s: str) -> str:
    return _html.escape(s or "", quote=True)


def find(el, path):
    return None if el is None else el.find(path)


def resolve(base_part: str, target: str) -> str:
    """把 rels 的 Target 解析成 zip 内的 part 名。"""
    if target.startswith("/"):
        return target.lstrip("/")
    return posixpath.normpath(posixpath.join(posixpath.dirname(base_part), target))


def read_rels(z: zipfile.ZipFile, part: str) -> dict:
    """part 的 .rels 映射：rId → {'target': part 名, 'type': 类型尾段, 'external': bool}"""
    rp = posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels")
    out = {}
    if rp not in z.namelist():
        return out
    root = ET.fromstring(z.read(rp))
    for rel in root.findall("{%s}Relationship" % NS_REL):
        rid = rel.get("Id")
        target = rel.get("Target", "")
        external = rel.get("TargetMode") == "External"
        out[rid] = {
            "target": target if external else resolve(part, target),
            "type": rel.get("Type", "").rsplit("/", 1)[-1],
            "external": external,
        }
    return out


# --------------------------------------------------------------------------
# 字符样式
# --------------------------------------------------------------------------

def style_from_rpr(rpr) -> dict:
    """a:rPr / a:defRPr / a:endParaRPr → 样式 dict。"""
    st = {}
    if rpr is None:
        return st
    if rpr.get("sz"):
        st["size"] = round(int(rpr.get("sz")) / 100.0 * 4.0 / 3.0, 2)  # pt → px
    if rpr.get("b") is not None:
        st["bold"] = rpr.get("b") in ("1", "true")
    if rpr.get("i") is not None:
        st["italic"] = rpr.get("i") in ("1", "true")
    sf = rpr.find(f"{A}solidFill/{A}srgbClr")
    if sf is not None and sf.get("val"):
        st["color"] = sf.get("val").upper()
    lat = rpr.find(f"{A}latin")
    if lat is not None and lat.get("typeface"):
        st["font"] = lat.get("typeface")
    return st


def style_diff(st: dict, base: dict) -> str:
    """st 相对 base 的差异 → 内联 CSS。"""
    out = []
    for k in ("size", "color", "bold", "italic", "font"):
        if k in st and st.get(k) != base.get(k):
            if k == "size":
                out.append(f"font-size:{n(st[k])}px")
            elif k == "color":
                out.append(f"color:#{st[k]}")
            elif k == "bold":
                out.append(f"font-weight:{700 if st[k] else 400}")
            elif k == "italic":
                out.append(f"font-style:{'italic' if st[k] else 'normal'}")
            elif k == "font":
                ff = FONT_STACK.get(st[k], None)
                if ff:
                    out.append(f"font-family:{ff}")
    return ";".join(out)


def base_css(st: dict) -> str:
    """盒子级的字符样式 CSS。"""
    out = []
    if "size" in st:
        out.append(f"font-size:{n(st['size'])}px")
    if st.get("bold"):
        out.append("font-weight:700")
    if st.get("italic"):
        out.append("font-style:italic")
    if "color" in st:
        out.append(f"color:#{st['color']}")
    if st.get("font"):
        ff = FONT_STACK.get(st["font"])
        if ff:
            out.append(f"font-family:{ff}")
    return ";".join(out)


def paras_from_txbody(txbody, base_style: dict, base_algn: str):
    """txBody 的 a:p 列表 → [{segs:[(text, style)], algn, lnspc, spc_bef, has_fld}]"""
    paras = []
    if txbody is None:
        return paras
    for p in txbody.findall(f"{A}p"):
        ppr = p.find(f"{A}pPr")
        algn = base_algn
        lnspc = None
        spc_bef = None
        lvl_style = dict(base_style)
        if ppr is not None:
            if ppr.get("algn"):
                algn = ppr.get("algn")
            sp = ppr.find(f"{A}lnSpc/{A}spcPct")
            if sp is not None and sp.get("val"):
                lnspc = int(sp.get("val")) / 100000.0
            sb = ppr.find(f"{A}spcBef/{A}spcPts")
            if sb is not None and sb.get("val"):
                spc_bef = int(sb.get("val")) / 100.0 * 4.0 / 3.0  # pt → px
            lvl_style.update(style_from_rpr(ppr.find(f"{A}defRPr")))
        segs = []
        has_fld = None
        for ch in list(p):
            tag = ch.tag[len(A):] if ch.tag.startswith(A) else ch.tag
            if tag == "r":
                st = dict(lvl_style)
                st.update(style_from_rpr(ch.find(f"{A}rPr")))
                t = ch.find(f"{A}t")
                text = (t.text or "") if t is not None else ""
                if text:
                    segs.append((text, st))
            elif tag == "fld":
                st = dict(lvl_style)
                st.update(style_from_rpr(ch.find(f"{A}rPr")))
                t = ch.find(f"{A}t")
                text = (t.text or "") if t is not None else ""
                ftype = ch.get("type") or ""
                if ftype == "slidenum":
                    has_fld = "slidenum"
                if text or ftype == "slidenum":
                    segs.append((text, st))
            elif tag == "br":
                segs.append(("\n", dict(lvl_style)))
        paras.append({"segs": segs, "algn": algn, "lnspc": lnspc,
                      "spc_bef": spc_bef, "has_fld": has_fld})
    return paras


def render_paras(paras, base_st: dict, base_algn: str, page_no: str | None = None) -> str:
    """段落 list → 若干 <p>。全篇单段单样式时直接返回纯文本。"""
    # 单段单样式 → 裸文本
    if len(paras) == 1:
        pr = paras[0]
        segs = [s for s in pr["segs"]]
        if segs and all(s[1] == base_st for s in segs) and "\n" not in "".join(s[0] for s in segs) \
                and pr["algn"] == base_algn and not pr.get("lnspc") and not pr.get("spc_bef"):
            txt = "".join(s[0] for s in segs)
            if pr.get("has_fld") == "slidenum":
                txt = page_no if page_no is not None else txt
            return esc(txt)
    out = []
    for pr in paras:
        segs = pr["segs"]
        if not segs:
            continue
        first_st = segs[0][1]
        if all(s[1] == first_st for s in segs) and "\n" not in "".join(s[0] for s in segs):
            txt = "".join(s[0] for s in segs)
            if pr.get("has_fld") == "slidenum":
                txt = page_no if page_no is not None else txt
            inner = esc(txt)
        else:
            parts = []
            for text, st in segs:
                if text == "\n":
                    parts.append("<br>")
                    continue
                if pr.get("has_fld") == "slidenum":
                    text = page_no if page_no is not None else text
                d = style_diff(st, first_st)
                parts.append(f'<span style="{d}">{esc(text)}</span>' if d else esc(text))
            inner = "".join(parts)
        css = []
        if pr["algn"] != base_algn:
            css.append(f"text-align:{ALGN.get(pr['algn'], 'left')}")
        if pr.get("lnspc") and abs(pr["lnspc"] - 1.0) > 0.005:
            css.append(f"line-height:{n(1.2 * pr['lnspc'])}")
        if pr.get("spc_bef"):
            css.append(f"margin-top:{n(pr['spc_bef'])}px")
        d = style_diff(first_st, base_st)
        if d:
            css.append(d)
        st_attr = f' style="{";".join(css)}"' if css else ""
        out.append(f"<p{st_attr}>{inner}</p>")
    return "".join(out)


# --------------------------------------------------------------------------
# 几何
# --------------------------------------------------------------------------

def xfrm_box(el):
    """a:xfrm → (x, y, w, h) px，没有 off/ext 时返回 None。"""
    if el is None:
        return None
    off = el.find(f"{A}off")
    ext = el.find(f"{A}ext")
    if off is None or ext is None:
        return None
    return (px(off.get("x")), px(off.get("y")), px(ext.get("cx")), px(ext.get("cy")))


def box_css(box) -> str:
    x, y, w, h = box
    return f"left:{n(x)}px;top:{n(y)}px;width:{n(w)}px;height:{n(h)}px"


def xfrm_apply(tr, box):
    """在 group 变换 tr=(sx, sy, dx, dy) 下换算 box。"""
    if box is None or tr is None:
        return box
    sx, sy, dx, dy = tr
    x, y, w, h = box
    return (round(x * sx + dx, 2), round(y * sy + dy, 2), round(w * sx, 2), round(h * sy, 2))


# --------------------------------------------------------------------------
# 版式（layout）：静态装饰 + 占位符定义
# --------------------------------------------------------------------------

class Layout:
    def __init__(self, root):
        self.chrome = []     # 每页都画的元素（装饰、页码、静态文字）
        self.ph = []         # 占位符定义
        sp_tree = root.find(f".//{P}spTree")
        if sp_tree is not None:
            self._walk(sp_tree, None)

    # -- 遍历（支持 grpSp 变换） --
    def _walk(self, parent, tr):
        for ch in list(parent):
            tag = ch.tag.split("}")[-1]
            if tag in ("nvGrpSpPr", "grpSpPr"):
                continue
            if tag == "grpSp":
                self._walk(ch, self._grp_tr(ch, tr))
            elif tag == "sp":
                self._add_sp(ch, tr)
            elif tag == "pic":
                self._add_pic(ch, tr)

    @staticmethod
    def _grp_tr(grp, tr):
        xf = grp.find(f"{P}grpSpPr/{A}xfrm")
        if xf is None:
            return tr
        off = xf.find(f"{A}off")
        ext = xf.find(f"{A}ext")
        cho = xf.find(f"{A}chOff")
        che = xf.find(f"{A}chExt")
        if None in (off, ext, cho, che):
            return tr
        sx = px(ext.get("cx")) / max(px(che.get("cx")), 1e-6)
        sy = px(ext.get("cy")) / max(px(che.get("cy")), 1e-6)
        dx = px(off.get("x")) - px(cho.get("x")) * sx
        dy = px(off.get("y")) - px(cho.get("y")) * sy
        if tr is not None:
            sx2, sy2, dx2, dy2 = tr
            sx, sy, dx, dy = sx * sx2, sy * sy2, dx * sx2 + dx2, dy * sy2 + dy2
        return (sx, sy, dx, dy)

    def _add_sp(self, sp, tr):
        ph = sp.find(f".//{P}ph")
        if ph is not None:
            self.ph.append(self._placeholder(sp, ph, tr))
            return
        # 静态形状：只认有纯色填充的矩形，或带文字的形状（如 Page number）
        box = xfrm_apply(tr, xfrm_box(sp.find(f"{P}spPr/{A}xfrm")))
        if box is None:
            return
        sp_pr = sp.find(f"{P}spPr")
        fill = None
        if sp_pr is not None:
            sf = sp_pr.find(f"{A}solidFill/{A}srgbClr")
            if sf is not None:
                fill = sf.get("val")
        tx = sp.find(f"{P}txBody")
        name = ""
        cnv = sp.find(f"{P}nvSpPr/{P}cNvPr")
        if cnv is not None:
            name = cnv.get("name") or ""
        paras = []
        anchor = "t"
        if tx is not None:
            body_pr = tx.find(f"{A}bodyPr")
            if body_pr is not None and body_pr.get("anchor"):
                anchor = body_pr.get("anchor")
            paras = paras_from_txbody(tx, {}, "l")
        has_text = any(s[0] for p in paras for s in p["segs"])
        if fill:
            self.chrome.append({"kind": "rect", "box": box, "fill": fill})
        if has_text:
            self.chrome.append({"kind": "text", "box": box, "paras": paras,
                                "anchor": anchor, "name": name})

    def _add_pic(self, pic, tr):
        box = xfrm_apply(tr, xfrm_box(pic.find(f"{P}spPr/{A}xfrm")))
        blip = pic.find(f".//{A}blip")
        rid = blip.get(f"{R}embed") if blip is not None else None
        if box is None or not rid:
            return
        self.chrome.append({"kind": "pic", "box": box, "rid": rid,
                            "prst": _prst(pic)})

    def _placeholder(self, sp, ph, tr):
        ptype = ph.get("type") or "obj"
        idx = ph.get("idx")
        box = xfrm_apply(tr, xfrm_box(sp.find(f"{P}spPr/{A}xfrm")))
        tx = sp.find(f"{P}txBody")
        anchor = "ctr"
        algn = "l"
        style = {}
        if tx is not None:
            body_pr = tx.find(f"{A}bodyPr")
            if body_pr is not None and body_pr.get("anchor"):
                anchor = body_pr.get("anchor")
            algn, style = _lst_style(tx, style)
            # 没有 lstStyle 时退到提示文字自己的 rPr
            if not style:
                r = tx.find(f".//{A}r/{A}rPr")
                style = style_from_rpr(r)
                if algn == "l":
                    p = tx.find(f"{A}p/{A}pPr")
                    if p is not None and p.get("algn"):
                        algn = p.get("algn")
        return {"type": ptype, "idx": idx, "box": box, "anchor": anchor,
                "algn": algn, "style": style}


def _lst_style(tx, style):
    """layout 占位符的 lstStyle → (algn, defRPr 样式)。"""
    algn = "l"
    lst = tx.find(f"{A}lstStyle")
    if lst is None:
        return algn, style
    for lvl in (lst.find(f"{A}defPPr"), lst.find(f"{A}lvl1pPr")):
        if lvl is None:
            continue
        if lvl.get("algn"):
            algn = lvl.get("algn")
        style.update(style_from_rpr(lvl.find(f"{A}defRPr")))
    return algn, style


def _prst(el):
    """形状预设（roundRect / ellipse …）与 adjust 值，用于图片裁形。"""
    pg = el.find(f"{P}spPr/{A}prstGeom")
    if pg is None:
        return None
    out = {"prst": pg.get("prst")}
    gd = pg.find(f"{A}avLst/{A}gd")
    if gd is not None and gd.get("fmla"):
        m = re.search(r"val\s+(\d+)", gd.get("fmla"))
        if m:
            out["adj"] = int(m.group(1)) / 100000.0
    return out


# --------------------------------------------------------------------------
# 表格
# --------------------------------------------------------------------------

def _ln(tc_pr, tag):
    ln = tc_pr.find(f"{A}{tag}") if tc_pr is not None else None
    if ln is None:
        return None
    if ln.find(f"{A}noFill") is not None:
        return "none"
    sf = ln.find(f"{A}solidFill/{A}srgbClr")
    if sf is None:
        return None
    w = px(ln.get("w")) if ln.get("w") else 1.0
    return f"{n(max(w, 1.0))}px solid #{sf.get('val').upper()}"


def render_table(tbl, box) -> str:
    grid = [px(g.get("w")) for g in tbl.findall(f"{A}tblGrid/{A}gridCol")]
    rows = []
    for tr in tbl.findall(f"{A}tr"):
        h = px(tr.get("h")) if tr.get("h") else None
        rows.append((h, [tc_html(tc) for tc in tr.findall(f"{A}tc")]))
    width = sum(grid)
    # 列宽以 tblGrid 的合计为准；box 的宽高写全，别把两个 width 拼在一起
    x, y, _w, h = box
    out = [f'<table class="thu-table" style="left:{n(x)}px;top:{n(y)}px;width:{n(width)}px;height:{n(h)}px">']
    out.append("<colgroup>" + "".join(f'<col style="width:{n(w)}px">' for w in grid) + "</colgroup>")
    out.append("<tbody>")
    for h, cells in rows:
        hattr = f' style="height:{n(h)}px"' if h else ""
        out.append(f"<tr{hattr}>" + "".join(cells) + "</tr>")
    out.append("</tbody></table>")
    return "".join(out)


def tc_html(tc) -> str:
    tc_pr = tc.find(f"{A}tcPr")
    css = []
    if tc_pr is not None:
        fill = tc_pr.find(f"{A}solidFill/{A}srgbClr")
        if fill is not None:
            css.append(f"background:#{fill.get('val').upper()}")
        for tag, prop in (("lnL", "border-left"), ("lnR", "border-right"),
                          ("lnT", "border-top"), ("lnB", "border-bottom")):
            b = _ln(tc_pr, tag)
            if b:
                css.append(f"{prop}:{b}")
        mar = lambda k, d: px(tc_pr.get(k)) if tc_pr.get(k) else d
        css.append("padding:%spx %spx %spx %spx" % (
            n(mar("marT", 3.6)), n(mar("marR", 14.4)), n(mar("marB", 3.6)), n(mar("marL", 14.4))))
        anchor = tc_pr.get("anchor") or "t"
    else:
        anchor = "t"
    css.append("vertical-align:" + {"t": "top", "ctr": "middle", "b": "bottom"}.get(anchor, "top"))
    tx = tc.find(f"{A}txBody")
    body_style = {}
    algn = "l"
    paras = []
    if tx is not None:
        for p in tx.findall(f"{A}p"):
            ppr = p.find(f"{A}pPr")
            if ppr is not None and ppr.get("algn"):
                algn = ppr.get("algn")
        first_rpr = tx.find(f".//{A}r/{A}rPr")
        body_style = style_from_rpr(first_rpr)
        paras = paras_from_txbody(tx, body_style, algn)
    css.append("text-align:" + ALGN.get(algn, "left"))
    if body_style:
        bcss = base_css(body_style)
        if bcss:
            css.append(bcss)
    if len(paras) == 1:
        pr = paras[0]
        segs = pr["segs"]
        if segs and all(s[1] == body_style for s in segs) and "\n" not in "".join(s[0] for s in segs):
            inner = esc("".join(s[0] for s in segs))
        else:
            inner = _cell_rich(paras, body_style, algn)
    else:
        inner = _cell_rich(paras, body_style, algn)
    return f'<td style="{";".join(css)}">{inner}</td>'


def _cell_rich(paras, base_st, base_algn) -> str:
    out = []
    for pr in paras:
        segs = pr["segs"]
        if not segs:
            continue
        first_st = segs[0][1]
        if all(s[1] == first_st for s in segs) and "\n" not in "".join(s[0] for s in segs):
            inner = esc("".join(s[0] for s in segs))
        else:
            buf = []
            for text, st in segs:
                if text == "\n":
                    buf.append("<br>")
                    continue
                d = style_diff(st, first_st)
                buf.append(f'<span style="{d}">{esc(text)}</span>' if d else esc(text))
            inner = "".join(buf)
        css = []
        if pr["algn"] != base_algn:
            css.append(f"text-align:{ALGN.get(pr['algn'], 'left')}")
        d = style_diff(first_st, base_st)
        if d:
            css.append(d)
        if css:
            out.append(f'<p style="{";".join(css)}">{inner}</p>')
        elif len(paras) > 1:
            out.append(f"<p>{inner}</p>")
        else:
            out.append(inner)
    return "".join(out)


# --------------------------------------------------------------------------
# 图表 → SVG
# --------------------------------------------------------------------------

PLOT_L = 45.0          # 绘图区左边（相对图表框）
PLOT_RM = 15.0         # 绘图区右边留白
PLOT_T = 44.0          # 无图例（或图例在别处）时的上边
PLOT_T_LEGEND_BAR = 77.0   # 柱状 + 顶部图例：图例占一行，绘图区下移
PLOT_T_LEGEND_LINE = 40.0  # 折线 + 顶部图例
PLOT_B = 325.5         # 绘图区下边（x 轴线）
INK = "#302838"
MUTED = "#595565"
AXIS = "#81788A"
GRID = "#E1DCE4"


def fmt_num(v: float, code: str | None) -> str:
    code = (code or "General").strip()
    if code in ("", "General", "general", "@"):
        s = ("%.6f" % v).rstrip("0").rstrip(".")
        return "0" if s in ("-0", "") else s
    m = re.search(r"0(?:\.(0+))?", code)
    d = len(m.group(1)) if (m and m.group(1)) else 0
    if "%" in code:
        return f"{v * 100:.{d}f}%"
    if "#,##0" in code or "," in code.split(".")[0]:
        return f"{v:,.{d}f}"
    return f"{v:.{d}f}"


def _pt_map(ref_el) -> dict:
    """c:strRef / c:numRef → {idx: value}"""
    out = {}
    if ref_el is None:
        return out
    for pt in ref_el.findall(f".//{C}pt"):
        v = pt.find(f"{C}v")
        try:
            idx = int(pt.get("idx"))
        except (TypeError, ValueError):
            idx = len(out)
        out[idx] = (v.text or "") if v is not None else ""
    return out


def _series_pts(ser) -> list:
    vals = []
    node = ser.find(f"{C}val")
    if node is None:
        return vals
    ref = node.find(f".//{C}numRef")
    if ref is None:
        ref = node.find(f".//{C}numLit")
    if ref is None:
        ref = node.find(f".//{C}numCache")
    if ref is None:
        return vals
    m = {}
    if ref.tag == f"{C}numCache":
        pts = ref.findall(f"{C}pt")
    else:
        pts = ref.findall(f".//{C}pt")
    for pt in pts:
        v = pt.find(f"{C}v")
        try:
            idx = int(pt.get("idx"))
        except (TypeError, ValueError):
            idx = len(m)
        try:
            m[idx] = float(v.text) if v is not None and v.text not in (None, "") else None
        except ValueError:
            m[idx] = None
    if m:
        vals = [m.get(i) for i in range(max(m) + 1)]
    return vals


def _txpr(el):
    """c:txPr / c:dLbls 的 txPr → (size px, bold, color)"""
    dr = el.find(f"{A}p/{A}pPr/{A}defRPr") if el is not None else None
    st = style_from_rpr(dr)
    size = st.get("size")
    color = st.get("color")
    if color is None:
        sc = dr.find(f"{A}solidFill/{A}schemeClr") if dr is not None else None
        if sc is not None:
            color = {"tx1": "302838", "bg1": "FFFFFF", "tx2": "595565"}.get(sc.get("val"), "302838")
    return size, st.get("bold", False), color


def _ln_style(ln_el, default_color="#660874", default_w=2.8):
    """a:ln → (color | None, width px, cap)"""
    if ln_el is None:
        return default_color, default_w, "butt"
    if ln_el.find(f"{A}noFill") is not None:
        return None, 0.0, "butt"
    sf = ln_el.find(f"{A}solidFill/{A}srgbClr")
    color = ("#" + sf.get("val")) if sf is not None else default_color
    w = px(ln_el.get("w")) if ln_el.get("w") else default_w
    return color, max(w, 0.5), (ln_el.get("cap") or "butt")


def render_chart(chart_xml: bytes, box) -> str:
    W, H = box[2], box[3]
    root = ET.fromstring(chart_xml)
    chart = root.find(f"{C}chart")
    plot = chart.find(f"{C}plotArea")
    bar = plot.find(f"{C}barChart")
    line = plot.find(f"{C}lineChart")
    is_line = line is not None
    node = line if is_line else bar
    sers = node.findall(f"{C}ser")

    # ---- 轴 ----
    val_ax = plot.find(f"{C}valAx")
    cat_ax = plot.find(f"{C}catAx")
    vmin, vmax, unit, vfmt = 0.0, None, None, "General"
    if val_ax is not None:
        sc = val_ax.find(f"{C}scaling")
        if sc is not None:
            mn = sc.find(f"{C}min")
            mx = sc.find(f"{C}max")
            if mn is not None and mn.get("val") is not None:
                vmin = float(mn.get("val"))
            if mx is not None and mx.get("val") is not None:
                vmax = float(mx.get("val"))
        u = val_ax.find(f"{C}majorUnit")
        if u is not None and u.get("val") is not None:
            unit = float(u.get("val"))
        nf = val_ax.find(f"{C}numFmt")
        if nf is not None and nf.get("formatCode"):
            vfmt = nf.get("formatCode")
    # 轴样式
    grid_color, grid_w = GRID, 1.0
    if val_ax is not None:
        gln = val_ax.find(f"{C}majorGridlines/{C}spPr/{A}ln")
        if gln is not None:
            gc, gw, _ = _ln_style(gln, GRID, 1.0)
            if gc:
                grid_color, grid_w = gc, gw
    cat_color, cat_w, _ = _ln_style(
        cat_ax.find(f"{C}spPr/{A}ln") if cat_ax is not None else None, AXIS, 1.4)
    val_line = None
    if val_ax is not None:
        vl = val_ax.find(f"{C}spPr/{A}ln")
        if vl is not None and vl.find(f"{A}noFill") is None:
            vc, vw, _ = _ln_style(vl, AXIS, 1.0)
            val_line = (vc, vw)
    ylab_size, ylab_bold, ylab_color = _txpr(val_ax.find(f"{C}txPr")) if val_ax is not None else (None, False, None)
    xlab_size, xlab_bold, xlab_color = _txpr(cat_ax.find(f"{C}txPr")) if cat_ax is not None else (None, False, None)
    ylab_size = (ylab_size or 16.0)
    ylab_color = "#" + (ylab_color or "595565")
    xlab_size = (xlab_size or 17.33)
    xlab_color = "#" + (xlab_color or "302838")

    # ---- 图例 ----
    legend = chart.find(f"{C}legend")
    has_legend = legend is not None
    leg_size, leg_bold, leg_color = _txpr(legend.find(f"{C}txPr")) if has_legend else (None, False, None)
    leg_size = leg_size or 18.67
    leg_color = "#" + (leg_color or "302838")

    # ---- 绘图区 ----
    L = PLOT_L
    R = W - PLOT_RM
    if is_line:
        T = PLOT_T_LEGEND_LINE if has_legend else PLOT_T
    else:
        T = PLOT_T_LEGEND_BAR if has_legend else PLOT_T
    B = PLOT_B if abs(H - 359) < 1 else H - 33.5

    # ---- 数据 ----
    cats, ser_data = [], []
    for si, ser in enumerate(sers):
        c_ref = ser.find(f"{C}cat")
        if c_ref is not None and not cats:
            cm = _pt_map(c_ref)
            cats = [cm.get(i, "") for i in range(len(cm))]
        vals = _series_pts(ser)
        if len(vals) > len(cats):
            cats += [""] * (len(vals) - len(cats))
        # 系列颜色
        color = "660874" if si == 0 else "116B68"
        sp_pr = ser.find(f"{C}spPr")
        if sp_pr is not None:
            sf = sp_pr.find(f"{A}solidFill/{A}srgbClr")
            if sf is not None:
                color = sf.get("val")
        if is_line:
            color, lw, cap = _ln_style(ser.find(f"{C}spPr/{A}ln"), "#" + color, 3.5)
            color = color.lstrip("#")
        else:
            lw, cap = 0.0, "butt"
        # dPt 覆写
        dpts = {}
        for dp in ser.findall(f"{C}dPt"):
            sf = dp.find(f"{C}spPr/{A}solidFill/{A}srgbClr")
            if sf is not None:
                dpts[int(dp.find(f"{C}idx").get("val"))] = sf.get("val")
        # 数据标签：series 级 dLbls 与图级 dLbls 合并。工作台版式把标签写成
        # 13pt 粗体墨色（10 分钟稿写在图级 dLbls 里）；98 页稿的 series 级 dLbls
        # 是 pptxgenjs 的默认 10pt 常规，与盲审渲染不符，按缺省处理。
        dl = ser.find(f"{C}dLbls")
        cdl = node.find(f"{C}dLbls")
        show_val, dl_fmt, dl_pos = False, None, "outEnd"
        dl_size, dl_bold, dl_color = None, False, None
        if dl is not None and len(dl) and dl.find(f"{C}showVal") is not None:
            sv = dl.find(f"{C}showVal")
        else:
            sv = cdl.find(f"{C}showVal") if cdl is not None else None
        show_val = sv is not None and sv.get("val") in ("1", "true")
        if dl is not None:
            dele = dl.find(f"{C}delete")
            if dele is not None and dele.get("val") in ("1", "true"):
                show_val = False
        for src in (dl, cdl):
            if src is None:
                continue
            dnf = src.find(f"{C}numFmt")
            if dnf is not None and dnf.get("formatCode") and dl_fmt is None:
                dl_fmt = dnf.get("formatCode")
            dp = src.find(f"{C}dLblPos")
            if dp is not None and dp.get("val"):
                dl_pos = dp.get("val")
        for src in (dl, cdl):
            if src is None:
                continue
            s_sz, s_b, s_c = _txpr(src.find(f"{C}txPr"))
            if s_sz and not (abs(s_sz - 13.34) < 0.1 and not s_b):
                dl_size, dl_bold, dl_color = s_sz, s_b, s_c
                break
        if dl_size is None:
            dl_size, dl_bold, dl_color = 17.33, True, "302838"
        # 名称
        name = ""
        tx = ser.find(f"{C}tx")
        if tx is not None:
            v = tx.find(f".//{C}v")
            if v is not None:
                name = v.text or ""
        # marker
        marker, msize, mcolor = False, 8.0, color
        mk = ser.find(f"{C}marker")
        if mk is not None:
            sym = mk.find(f"{C}symbol")
            marker = sym is None or (sym.get("val") not in ("none",))
            sz = mk.find(f"{C}size")
            if sz is not None and sz.get("val"):
                msize = float(sz.get("val"))
            sf = mk.find(f"{C}spPr/{A}solidFill/{A}srgbClr")
            if sf is not None:
                mcolor = sf.get("val")
        smooth = False
        sm = ser.find(f"{C}smooth")
        if sm is not None:
            smooth = sm.get("val") in ("1", "true")
        ser_data.append({"name": name, "color": color, "dpts": dpts, "vals": vals,
                         "show_val": show_val, "fmt": dl_fmt, "dl_size": dl_size,
                         "dl_bold": dl_bold, "dl_color": dl_color, "dl_pos": dl_pos,
                         "lw": lw, "cap": cap, "marker": marker, "msize": msize,
                         "mcolor": mcolor, "smooth": smooth})

    # 值域
    allv = [v for s in ser_data for v in s["vals"] if v is not None]
    if vmax is None:
        vmax = max(allv) if allv else 1.0
        if vmin < 0:
            vmax = max(vmax, 0.0)
    if unit is None:
        rng = vmax - vmin
        unit = 10 ** len(str(int(max(rng, 1)))) / 10.0

    # ---- 刻度 ----
    ticks = []
    if unit and unit > 0:
        k = 0
        while True:
            tv = vmin + k * unit
            if tv > vmax + 1e-9:
                break
            ticks.append(round(tv, 10))
            k += 1
            if k > 50:
                break
    # 轴刻度若是清一色整数（步长≥1），就不带无意义的小数尾巴：导出的 pptx 个别图
    # 把 valAx 写成 0.0 / 0.00（sourceLinked），而工作台版式显示的是整数。
    if vfmt and "." in vfmt and unit and unit >= 1 and ticks and \
            all(abs(t - round(t)) < 1e-9 for t in ticks):
        vfmt = "0"
    y_of = lambda v: B - (v - vmin) / (vmax - vmin) * (B - T)
    ncat = max(len(cats), 1)
    slot = (R - L) / ncat
    cx_of = lambda i: L + (i + 0.5) * slot

    out = []
    # 网格线 + y 刻度
    for tv in ticks:
        y = y_of(tv)
        out.append(f'<line x1="{n(L)}" y1="{n(y)}" x2="{n(R)}" y2="{n(y)}" '
                   f'stroke="{grid_color}" stroke-width="{n(grid_w)}"/>')
    if val_line:
        out.append(f'<line x1="{n(L)}" y1="{n(T)}" x2="{n(L)}" y2="{n(B)}" '
                   f'stroke="{val_line[0]}" stroke-width="{n(val_line[1])}"/>')
    if cat_color:
        out.append(f'<line x1="{n(L)}" y1="{n(B)}" x2="{n(R)}" y2="{n(B)}" '
                   f'stroke="{cat_color}" stroke-width="{n(cat_w)}"/>')
    for tv in ticks:
        out.append(f'<text x="{n(L - 8)}" y="{n(y_of(tv) + ylab_bold * 0 + 4.6)}" '
                   f'text-anchor="end" font-size="{n(ylab_size)}" font-weight="{700 if ylab_bold else 400}" '
                   f'fill="{ylab_color}">{esc(fmt_num(tv, vfmt))}</text>')

    # x 刻度标签
    for i, c in enumerate(cats):
        out.append(f'<text x="{n(cx_of(i))}" y="{n(B + 18.5)}" text-anchor="middle" '
                   f'font-size="{n(xlab_size)}" font-weight="{700 if xlab_bold else 400}" '
                   f'fill="{xlab_color}">{esc(c)}</text>')

    # ---- 柱 ----
    if not is_line:
        gap = 78.0
        gw = node.find(f"{C}gapWidth")
        if gw is not None and gw.get("val"):
            gap = float(gw.get("val"))
        ns = max(len(ser_data), 1)
        if ns == 1:
            bar_w = slot / (1 + gap / 100.0)
        else:
            bar_w = slot / (ns + gap / 100.0)
        for i in range(ncat):
            c0 = cx_of(i) - bar_w * ns / 2.0
            for si, s in enumerate(ser_data):
                v = s["vals"][i] if i < len(s["vals"]) else None
                if v is None:
                    continue
                x = c0 + si * bar_w
                y = y_of(v)
                col = s["dpts"].get(i, s["color"])
                out.append(f'<rect x="{n(x)}" y="{n(y)}" width="{n(bar_w)}" '
                           f'height="{n(max(B - y, 0))}" fill="#{col}"/>')
        # 数据标签
        for i in range(ncat):
            c0 = cx_of(i) - bar_w * ns / 2.0
            for si, s in enumerate(ser_data):
                if not s["show_val"]:
                    continue
                v = s["vals"][i] if i < len(s["vals"]) else None
                if v is None:
                    continue
                x = c0 + si * bar_w + bar_w / 2.0
                y = y_of(v) - 12.0
                fs = s["dl_size"] or 17.33
                out.append(f'<text x="{n(x)}" y="{n(y)}" text-anchor="middle" '
                           f'font-size="{n(fs)}" font-weight="{700 if s["dl_bold"] else 400}" '
                           f'fill="#{s["dl_color"] or "302838"}">{esc(fmt_num(v, s["fmt"]))}</text>')
    else:
        # ---- 折线 ----
        for s in ser_data:
            pts = [(cx_of(i), y_of(v)) for i, v in enumerate(s["vals"]) if v is not None]
            if not pts:
                continue
            d = smooth_path(pts) if s["smooth"] else poly_path(pts)
            out.append(f'<path d="{d}" fill="none" stroke="#{s["color"]}" '
                       f'stroke-width="{n(s["lw"])}" stroke-linecap="{s["cap"]}" '
                       f'stroke-linejoin="round"/>')
        for s in ser_data:
            if not s["marker"]:
                continue
            r = s["msize"] * 4.0 / 3.0 / 2.0
            for i, v in enumerate(s["vals"]):
                if v is None:
                    continue
                out.append(f'<circle cx="{n(cx_of(i))}" cy="{n(y_of(v))}" r="{n(r)}" '
                           f'fill="#{s["mcolor"]}"/>')

    # ---- 图例 ----
    if has_legend and leg_size:
        out.append(legend_svg([(s["name"], "#" + s["color"], is_line) for s in ser_data],
                              W, leg_size, leg_color))
    svg = (f'<svg viewBox="0 0 {n(W)} {n(H)}" width="{n(W)}" height="{n(H)}" '
           f'xmlns="http://www.w3.org/2000/svg" role="img">' + "".join(out) + "</svg>")
    return svg


def poly_path(pts) -> str:
    return "M" + " L".join(f"{n(x)} {n(y)}" for x, y in pts)


def smooth_path(pts) -> str:
    """Catmull-Rom → 三次贝塞尔（张力 1/6，与 PowerPoint 平滑线接近）。"""
    if len(pts) < 2:
        return poly_path(pts)
    d = [f"M{n(pts[0][0])} {n(pts[0][1])}"]
    for i in range(len(pts) - 1):
        p0 = pts[i - 1] if i > 0 else pts[i]
        p1 = pts[i]
        p2 = pts[i + 1]
        p3 = pts[i + 2] if i + 2 < len(pts) else pts[i + 1]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6.0, p1[1] + (p2[1] - p0[1]) / 6.0)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6.0, p2[1] - (p3[1] - p1[1]) / 6.0)
        d.append(f"C{n(c1[0])} {n(c1[1])} {n(c2[0])} {n(c2[1])} {n(p2[0])} {n(p2[1])}")
    return " ".join(d)


def est_w(s: str, fs: float) -> float:
    w = 0.0
    for ch in s:
        o = ord(ch)
        if ch == " ":
            w += fs * 0.3
        elif o >= 0x2E80:
            w += fs * 1.0
        elif ch in ".,:;'|!":
            w += fs * 0.3
        else:
            w += fs * 0.56
    return w


def legend_svg(items, W: float, fs: float, color: str) -> str:
    """顶部居中图例。items: [(label, '#rrggbb', is_line)]"""
    is_line = any(it[2] for it in items)
    if is_line:
        sw, gap1, gap2, r = 23.0, 10.0, 19.0, 5.6
    else:
        sw, gap1, gap2, r = 10.0, 6.0, 14.0, 0.0
    widths = [sw + gap1 + est_w(lb, fs) for lb, _, _ in items]
    total = sum(widths) + gap2 * (len(items) - 1)
    x = (W - total) / 2.0
    cy = 20.0
    out = []
    for lb, col, ln in items:
        if ln:
            out.append(f'<line x1="{n(x)}" y1="{n(cy)}" x2="{n(x + sw)}" y2="{n(cy)}" '
                       f'stroke="{col}" stroke-width="3.5" stroke-linecap="round"/>')
            out.append(f'<circle cx="{n(x + sw / 2)}" cy="{n(cy)}" r="{n(r)}" fill="{col}"/>')
        else:
            out.append(f'<rect x="{n(x)}" y="{n(cy - sw / 2)}" width="{n(sw)}" height="{n(sw)}" fill="{col}"/>')
        tx = x + sw + gap1
        out.append(f'<text x="{n(tx)}" y="{n(cy + fs * 0.34)}" font-size="{n(fs)}" '
                   f'fill="{color}">{esc(lb)}</text>')
        x += sw + gap1 + est_w(lb, fs) + gap2
    return "".join(out)


# --------------------------------------------------------------------------
# 讲者备注
# --------------------------------------------------------------------------

def render_notes(notes_xml: bytes | None) -> str:
    if not notes_xml:
        return ""
    root = ET.fromstring(notes_xml)
    paras = []
    for sp in root.iter(f"{P}sp"):
        ph = sp.find(f".//{P}ph")
        if ph is None or (ph.get("type") or "") != "body":
            continue
        tx = sp.find(f"{P}txBody")
        for p in tx.findall(f"{A}p"):
            paras.append("".join(t.text or "" for t in p.iter(f"{A}t")).strip())
        break
    # 去掉开头的 "Notes" 标签
    while paras and paras[0] in ("Notes", ""):
        paras.pop(0)
    src_at = None
    for i, t in enumerate(paras):
        if t == "Sources":
            src_at = i
            break
    cue = paras if src_at is None else paras[:src_at]
    src = [] if src_at is None else [t for t in paras[src_at + 1:] if t]
    out = ["<aside class=\"notes\">"]
    for t in cue:
        if t:
            out.append(f"<p>{esc(t)}</p>")
    for t in src:
        out.append(f'<p class="src">{esc(t)}</p>')
    out.append("</aside>")
    return "".join(out)


# --------------------------------------------------------------------------
# Deck 渲染
# --------------------------------------------------------------------------

class Deck:
    def __init__(self, pptx: Path):
        self.pptx = pptx
        self.z = zipfile.ZipFile(pptx)
        self.names = set(self.z.namelist())
        pres = ET.fromstring(self.z.read("ppt/presentation.xml"))
        self.pres_rels = read_rels(self.z, "ppt/presentation.xml")
        sz = pres.find(f"{P}sldSz")
        self.slide_w = px(sz.get("cx")) if sz is not None else 1280.0
        self.slide_h = px(sz.get("cy")) if sz is not None else 720.0
        self.slides = []
        sld_ids = pres.find(f"{P}sldIdLst")
        for sid in sld_ids.findall(f"{P}sldId"):
            rid = sid.get(f"{R}id")
            rel = self.pres_rels.get(rid)
            if rel and rel["target"] in self.names:
                self.slides.append(rel["target"])
        self.layouts = {}
        self.assets = {}     # zip 内 part → 输出文件名（放 assets/）

    def layout(self, path: str) -> Layout:
        if path not in self.layouts:
            self.layouts[path] = Layout(ET.fromstring(self.z.read(path)))
        return self.layouts[path]

    def asset_name(self, part: str) -> str:
        if part not in self.assets:
            self.assets[part] = posixpath.basename(part)
        return self.assets[part]

    def render_slide(self, index: int) -> tuple:
        """一页 → (stage_html, notes_html, title_text)。index 从 0 开始，页码 = index+1。"""
        part = self.slides[index]
        root = ET.fromstring(self.z.read(part))
        rels = read_rels(self.z, part)
        lay_part = next((r["target"] for r in rels.values() if r["type"] == "slideLayout"), None)
        lay = self.layout(lay_part) if lay_part else None
        page_no = str(index + 1)
        title_text = ""
        body = []

        # 1) 版式静态装饰（页眉带 / 底栏 / 校徽 / 校名 / 页码）
        if lay is not None:
            lay_rels = read_rels(self.z, lay_part) if lay_part else {}
            for c in lay.chrome:
                html = self._chrome_html(c, lay_rels, lay_part, page_no)
                if html:
                    body.append(html)
        # 2) 幻灯片元素，按 pptx 里的 z 序
        sp_tree = root.find(f".//{P}spTree")
        for ch in list(sp_tree):
            tag = ch.tag.split("}")[-1]
            if tag == "sp":
                html, tt = self._sp(ch, lay, rels, part, page_no, None)
                if tt and not title_text:
                    title_text = tt
            elif tag == "graphicFrame":
                html = self._graphic_frame(ch, rels, part)[1]
            elif tag == "pic":
                html = self._pic(ch, rels, part, None)[1]
            elif tag == "grpSp":
                html = self._group(ch, lay, rels, part, page_no, None)[1]
            else:
                continue
            if html:
                body.append(html)
        notes = self.notes_html(index)
        stage = (f'<div class="stage-frame" data-stage-w="{n(self.slide_w)}" data-stage-h="{n(self.slide_h)}">\n'
                 f'  <div class="stage-canvas thu-stage">\n    ' + "\n    ".join(body) + "\n  </div>\n</div>")
        return stage, notes, title_text

    def _chrome_html(self, c, rels, lay_part, page_no) -> str:
        if c["kind"] == "rect":
            return (f'<div class="thu-fill" style="{box_css(c["box"])};'
                    f'background:#{c["fill"].upper()}"></div>')
        if c["kind"] == "pic":
            rid = c.get("rid")
            rel = rels.get(rid) if rid else None
            if not rel:
                return ""
            name = self.asset_name(rel["target"])
            return (f'<img class="thu-pic" src="assets/{name}" alt="" '
                    f'style="{box_css(c["box"])}">')
        if c["kind"] == "text":
            paras = c["paras"]
            first_st = {}
            for pr in paras:
                if pr["segs"]:
                    first_st = pr["segs"][0][1]
                    break
            algn = paras[0]["algn"] if paras else "l"
            is_page = any(p.get("has_fld") == "slidenum" for p in paras)
            classes = ["thu-t"] + (["thu-pagenum"] if is_page else [])
            css = box_css(c["box"])
            bcss = base_css(first_st)
            if bcss:
                css += ";" + bcss
            if algn != "l":
                css += f";text-align:{ALGN.get(algn, 'left')}"
            if c.get("anchor", "ctr") != "ctr":
                css += f";justify-content:{ANCHOR.get(c.get('anchor'), 'center')}"
            inner = render_paras(paras, first_st, algn, page_no if is_page else None)
            return f'<div class="{" ".join(classes)}" style="{css}">{inner}</div>'
        return ""

    def _slide_el(self, ch, lay, rels, part, page_no):
        tag = ch.tag.split("}")[-1]
        if tag in ("nvGrpSpPr", "grpSpPr"):
            return ("skip", "")
        if tag == "sp":
            return self._sp(ch, lay, rels, part, page_no, None)
        if tag == "graphicFrame":
            return self._graphic_frame(ch, rels, part)
        if tag == "pic":
            return self._pic(ch, rels, part, None)
        if tag == "grpSp":
            return self._group(ch, lay, rels, part, page_no, None)
        return ("skip", "")

    def _group(self, grp, lay, rels, part, page_no, tr):
        # 组变换
        xf = grp.find(f"{P}grpSpPr/{A}xfrm")
        if xf is not None:
            off, ext = xf.find(f"{A}off"), xf.find(f"{A}ext")
            cho, che = xf.find(f"{A}chOff"), xf.find(f"{A}chExt")
            if None not in (off, ext, cho, che):
                sx = px(ext.get("cx")) / max(px(che.get("cx")), 1e-6)
                sy = px(ext.get("cy")) / max(px(che.get("cy")), 1e-6)
                dx = px(off.get("x")) - px(cho.get("x")) * sx
                dy = px(off.get("y")) - px(cho.get("y")) * sy
                tr = (sx, sy, dx, dy) if tr is None else (sx * tr[0], sy * tr[1], dx + tr[2], dy + tr[3])
        parts = []
        for c in list(grp):
            t = c.tag.split("}")[-1]
            if t == "sp":
                r = self._sp(c, lay, rels, part, page_no, tr)
            elif t == "pic":
                r = self._pic(c, rels, part, tr)
            elif t == "graphicFrame":
                r = self._graphic_frame(c, rels, part, tr)
            elif t == "grpSp":
                r = self._group(c, lay, rels, part, page_no, tr)
            else:
                continue
            if len(r) == 2 and r[0]:
                parts.append(r[0])
            elif r and r[0]:
                parts.append(r[1])
        return ("html", "".join(parts)) if parts else ("skip", "")

    def _resolve_ph(self, ph, lay):
        """按 (type, idx) → idx → type 的顺序在版式里找占位符定义。"""
        if lay is None:
            return None
        ptype = ph.get("type") or "obj"
        idx = ph.get("idx")
        for d in lay.ph:
            if d["type"] == ptype and d["idx"] == idx:
                return d
        if idx is not None:
            for d in lay.ph:
                if d["idx"] == idx:
                    return d
        for d in lay.ph:
            if d["type"] == ptype:
                return d
        # title 常被写成 ctrTitle 等
        if ptype in ("title", "ctrTitle"):
            for d in lay.ph:
                if d["type"] in ("title", "ctrTitle"):
                    return d
        return None

    def _sp(self, sp, lay, rels, part, page_no, tr):
        ph = sp.find(f".//{P}ph")
        name = ""
        cnv = sp.find(f"{P}nvSpPr/{P}cNvPr")
        if cnv is not None:
            name = cnv.get("name") or ""
        tx = sp.find(f"{P}txBody")
        body_pr = tx.find(f"{A}bodyPr") if tx is not None else None
        box = xfrm_apply(tr, xfrm_box(sp.find(f"{P}spPr/{A}xfrm")))
        anchor = "ctr"
        algn = "l"
        style = {}
        ptype, pidx = None, None
        if ph is not None:
            ptype = ph.get("type") or "obj"
            pidx = ph.get("idx")
            d = self._resolve_ph(ph, lay)
            if d is not None:
                if box is None:
                    box = d["box"]
                anchor = d["anchor"]
                algn = d["algn"]
                style = dict(d["style"])
        if body_pr is not None and body_pr.get("anchor"):
            anchor = body_pr.get("anchor")
        if tx is not None:
            # 幻灯片自身 lstStyle 也可能带字号
            lst = tx.find(f"{A}lstStyle")
            if lst is not None:
                lvl = lst.find(f"{A}lvl1pPr")
                if lvl is None:
                    lvl = lst.find(f"{A}defPPr")
                if lvl is not None:
                    if lvl.get("algn"):
                        algn = lvl.get("algn")
                    style.update(style_from_rpr(lvl.find(f"{A}defRPr")))
        if box is None:
            return "", ""
        paras = paras_from_txbody(tx, style, algn) if tx is not None else []
        # 文本合并样式：盒子级 = 第一段第一段的样式（缺省继承版式）
        first_st = dict(style)
        for pr in paras:
            if pr["segs"]:
                first_st.update(pr["segs"][0][1])
                break
        # 页码 / 空文本 / 普通文本
        has_text = any(s[0] for p in paras for s in p["segs"])
        is_page = any(p.get("has_fld") == "slidenum" for p in paras)
        if not has_text and not is_page:
            return "", ""
        # 标签：标题 → h2；出处（body idx2）→ cite
        tag = "div"
        classes = ["thu-t"]
        if ptype in ("title", "ctrTitle"):
            tag = "h2"
            classes.append("thu-title")
        elif ptype == "subTitle":
            classes.append("thu-sub")
        elif ptype == "body" and pidx == "2":
            classes.insert(0, "cite")
            classes.append("thu-src")
        elif ptype == "sldNum" or is_page:
            classes.append("thu-pagenum")
        css = box_css(box) + ";" + base_css(first_st)
        if algn != "l":
            css += f";text-align:{ALGN.get(algn, 'left')}"
        if anchor != "ctr":
            css += f";justify-content:{ANCHOR.get(anchor, 'center')}"
        inner = render_paras(paras, first_st, algn, page_no if is_page else None)
        html = f'<{tag} class="{" ".join(classes)}" style="{css}">{inner}</{tag}>'
        title_from_ph = ""
        if tag == "h2":
            title_from_ph = "".join(s[0] for p in paras for s in p["segs"]).strip()
        return html, title_from_ph

    def _graphic_frame(self, gf, rels, part, tr=None):
        xf = gf.find(f"{P}xfrm")
        if xf is None:
            xf = gf.find(f"{A}xfrm")
        box = xfrm_apply(tr, xfrm_box(xf))
        if box is None:
            return ("skip", "")
        gd = gf.find(f".//{A}graphicData")
        uri = gd.get("uri") if gd is not None else ""
        if uri.endswith("/table"):
            tbl = gd.find(f"{A}tbl")
            if tbl is None:
                return ("skip", "")
            return ("html", render_table(tbl, box))
        if uri.endswith("/chart"):
            ref = gd.find(f".//{C}chart")
            rid = ref.get(f"{R}id") if ref is not None else None
            rel = rels.get(rid) if rid else None
            if not rel or rel["target"] not in self.names:
                return ("skip", "")
            svg = render_chart(self.z.read(rel["target"]), box)
            x, y, w, h = box
            html = (f'<div class="thu-chartbox" style="{box_css(box)}">' + svg + "</div>")
            return ("html", html)
        return ("skip", "")

    def _pic(self, pic, rels, part, tr):
        box = xfrm_apply(tr, xfrm_box(pic.find(f"{P}spPr/{A}xfrm")))
        blip = pic.find(f".//{A}blip")
        rid = blip.get(f"{R}embed") if blip is not None else None
        rel = rels.get(rid) if rid else None
        if box is None or not rel:
            return ("skip", "")
        name = self.asset_name(rel["target"])
        x, y, w, h = box
        prst = _prst(pic)
        extra = ""
        if prst and prst.get("prst") == "roundRect":
            adj = prst.get("adj", 0.16667)
            extra = f";border-radius:{n(min(w, h) * adj)}px"
        elif prst and prst.get("prst") == "ellipse":
            extra = ";border-radius:50%"
        return ("html", f'<img class="thu-pic" src="assets/{name}" alt="" '
                        f'style="{box_css(box)}{extra}">')

    def notes_html(self, index: int) -> str:
        part = self.slides[index]
        rels = read_rels(self.z, part)
        npart = next((r["target"] for r in rels.values() if r["type"] == "notesSlide"), None)
        if not npart or npart not in self.names:
            return ""
        return render_notes(self.z.read(npart))

    def copy_assets(self, out_dir: Path):
        assets = out_dir / "assets"
        assets.mkdir(parents=True, exist_ok=True)
        for part, name in self.assets.items():
            data = self.z.read(part)
            (assets / name).write_bytes(data)


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------

def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "deck"


def build_deck(pptx: Path, out_dir: Path, deck_id: str | None, title: str | None, clean: bool = True):
    deck = Deck(pptx)
    out_dir.mkdir(parents=True, exist_ok=True)
    sections = out_dir / "sections"
    if sections.exists() and clean:
        for f in sections.glob("*.html"):
            f.unlink()
    sections.mkdir(exist_ok=True)
    assets = out_dir / "assets"
    if assets.exists():
        for f in assets.iterdir():
            if f.is_file():
                f.unlink()

    n_slides = len(deck.slides)
    pages = []
    for i in range(n_slides):
        stage, notes, title_text = deck.render_slide(i)
        sec_cls = "slide thu-slide" + (" title active thu-cover" if i == 0 else "")
        sec = (f'<section class="{sec_cls}" data-title="{attr(title_text)}">\n'
               f'{stage}\n{notes}\n</section>\n')
        pages.append((sec, title_text))

    # 第 1 页 → cover.html（deck.title_section）；其余 → sections/NN-标题.html
    (out_dir / "cover.html").write_text(pages[0][0], encoding="utf-8")
    used = set()
    for i in range(1, n_slides):
        sec, tt = pages[i]
        base = f"{i+1:02d}-" + (slug_label(tt) or "slide")
        name = base + ".html"
        k = 2
        while name in used:
            name = f"{base}-{k}.html"
            k += 1
        used.add(name)
        (sections / name).write_text(sec, encoding="utf-8")

    first_title = pages[0][1] if pages else ""
    deck_title = title or first_title or pptx.stem
    did = deck_id or slug(pptx.stem)[:40]
    toml = (
        "[deck]\n"
        f'id = "{did}"\n'
        f'title = "{toml_escape(deck_title)}"\n'
        f'# 由 tools/pptx_to_thu_ppt.py 从 {toml_escape(pptx.name)} 逐页复刻；页面是固定 1280×720 的绝对定位舞台。\n'
        'theme = "thu-ppt"\n'
        'title_section = "cover.html"\n'
        'inline_assets = true\n'
        f'notes = "共 {n_slides} 页，由 pptx 转换生成；每页的讲者备注见页面内 aside.notes。"\n'
    )
    (out_dir / "deck.toml").write_text(toml, encoding="utf-8")
    deck.copy_assets(out_dir)
    print(f"deck: {out_dir}  slides={n_slides}  assets={len(deck.assets)}")


def slug_label(tt: str, maxlen: int = 18) -> str:
    """取标题前若干字符做文件名（保留中文，去标点）。"""
    s = re.sub(r"[\s\u3000]+", "", tt or "")
    s = re.sub(r"[，。、：；？！,.:;?!\"“”'‘’（）()《》〈〉…—–\-/\\|]+", "", s)
    return s[:maxlen]


def toml_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace('"', '\\"')


def main(argv=None):
    ap = argparse.ArgumentParser(description="pptx → longcarve-deck (theme thu-ppt) 固定舞台复刻")
    ap.add_argument("pptx", help="源 pptx 路径")
    ap.add_argument("--out", required=True, help="输出 deck 目录")
    ap.add_argument("--id", default=None, help="deck.toml 的 id（默认由文件名生成）")
    ap.add_argument("--title", default=None, help="deck.toml 的 title（默认取封面标题）")
    ap.add_argument("--no-clean", action="store_true", help="保留 sections/ 旧文件")
    args = ap.parse_args(argv)
    pptx = Path(args.pptx).expanduser()
    if not pptx.is_file():
        ap.error(f"找不到 pptx: {pptx}")
    build_deck(pptx, Path(args.out).expanduser(), args.id, args.title, clean=not args.no_clean)


if __name__ == "__main__":
    main()