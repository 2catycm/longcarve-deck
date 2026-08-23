#!/usr/bin/env python3
"""cite_find.py — 把一句原文变成一条可粘贴的 data-cite-src。

引文最佳实践要求每条断言都能点开看到 PDF 原文那一块(见
best-practices/CITATION.md)。手工做这件事的代价是:翻 PDF 找页码, 再目测
clip 的百分比矩形 —— 累到没人愿意做, 于是引文退化成裸标签 [Foo §3]。

这个工具把那两步自动化:给一句原文, 它用 poppler 的 pdftotext -bbox-layout
拿到词级坐标, 定位到页与行, 算出 clip(左,上,宽,高, 都是页面百分比 —— 与
build.py 的约定一致), 直接打印可粘贴的 <span class="cite" …>。

    # 找一句话, 拿到可粘贴片段
    python3 tools/cite_find.py --pdf-dir ../../bibliographies/papers/pdfs \\
        --pdf zhaoUltraXRefiningPreTraining2026.pdf \\
        "over-zealous rejection of documents" --label "[UltraX §2]"

    # 顺手渲染出来自己看一眼裁得对不对
    ... --render /tmp/check.jpg

    # 体检整份讲稿的引文: PDF 在不在、页码越不越界、有没有裸引文
    python3 tools/cite_find.py --verify ../../talks/0818-progedit

只依赖 poppler(pdftotext / pdftoppm), 与 build.py 的依赖面一致;PIL 缺席时
--render 退化为整页。
"""
import argparse
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "{http://www.w3.org/1999/xhtml}"
CITE_TAG = re.compile(r'<(\w+)\b([^>]*class="[^"]*\bcite\b[^"]*"[^>]*)>')
CITE_SPEC = re.compile(r'data-cite-(src|img)="([^"]+)"')
SPEC_SRC = re.compile(r"^([^#]+\.pdf)#page=(\d+)(?:&clip=([\d.]+,[\d.]+,[\d.]+,[\d.]+))?$")


def norm(s: str) -> str:
    """比较用的归一化:小写 + 折叠空白 + 去掉连字符换行留下的痕迹。"""
    s = s.replace("\u00ad", "").replace("-\n", "").lower()
    return re.sub(r"\s+", " ", s).strip()


def pdf_lines(pdf: Path):
    """→ [(page_no, page_w, page_h, line_text, (xMin,yMin,xMax,yMax)), …]"""
    if not shutil.which("pdftotext"):
        sys.exit("ERROR: 需要 poppler 的 pdftotext(与 build.py 同一依赖面)")
    xml = subprocess.run(["pdftotext", "-bbox-layout", str(pdf), "-"],
                         capture_output=True, text=True, timeout=180).stdout
    root = ET.fromstring(xml)
    out = []
    for pno, page in enumerate(root.iter(NS + "page"), start=1):
        pw, ph = float(page.get("width")), float(page.get("height"))
        for line in page.iter(NS + "line"):
            words = [w.text or "" for w in line.iter(NS + "word")]
            if not words:
                continue
            out.append((pno, pw, ph, " ".join(words),
                        (float(line.get("xMin")), float(line.get("yMin")),
                         float(line.get("xMax")), float(line.get("yMax")))))
    return out


def find(lines, query, top=3):
    """在每页的行序列里找 query;返回按命中质量排序的 [(page, [line_idx…])]。"""
    q = norm(query)
    hits = []
    by_page = {}
    for i, rec in enumerate(lines):
        by_page.setdefault(rec[0], []).append(i)
    for pno, idxs in by_page.items():
        # 拼成整页一条串, 同时记住每个字符来自哪一行 —— 跨行的句子才找得到
        buf, owner = [], []
        for i in idxs:
            t = norm(lines[i][3])
            if not t:
                continue
            if buf:
                buf.append(" ")
                owner.append(i)
            buf.append(t)
            owner.extend([i] * len(t))
        page_text = "".join(buf)
        at = page_text.find(q)
        if at >= 0:
            span = sorted(set(owner[at:at + len(q)]))
            hits.append((1.0, pno, span))
            continue
        # 退一步:用前 6 个词做前缀匹配, 长句被排版打断时还能捞到
        head = " ".join(q.split()[:6])
        if len(head) >= 12:
            at = page_text.find(head)
            if at >= 0:
                span = sorted(set(owner[at:at + len(head)]))
                hits.append((0.6, pno, span))
    hits.sort(key=lambda h: (-h[0], h[1]))
    return hits[:top]


def clip_for(lines, span, band=True, pad=1.2, min_h=6.0):
    """行号集合 → (l, t, w, h) 百分比。band=True 时横向取整幅版心。"""
    recs = [lines[i] for i in span]
    pw, ph = recs[0][1], recs[0][2]
    x0 = min(r[4][0] for r in recs) / pw * 100
    y0 = min(r[4][1] for r in recs) / ph * 100
    x1 = max(r[4][2] for r in recs) / pw * 100
    y1 = max(r[4][3] for r in recs) / ph * 100
    if band:
        x0, x1 = 5.0, 95.0
    else:
        x0, x1 = max(0.0, x0 - pad), min(100.0, x1 + pad)
    y0, y1 = max(0.0, y0 - pad), min(100.0, y1 + pad)
    h = y1 - y0
    if h < min_h:                      # 太窄的裁剪读起来没有上下文
        grow = (min_h - h) / 2
        y0, y1 = max(0.0, y0 - grow), min(100.0, y1 + grow)
    return (round(x0, 1), round(y0, 1), round(x1 - x0, 1), round(y1 - y0, 1))


def render(pdf: Path, page: int, clip, out: Path, dpi=130, q=72) -> bool:
    """与 build.py 同法渲染一张预览, 方便作者自己看一眼裁得对不对。"""
    if not shutil.which("pdftoppm"):
        print("note: pdftoppm 缺席 — 跳过预览")
        return False
    with tempfile.TemporaryDirectory() as td:
        pre = Path(td) / "pg"
        subprocess.run(["pdftoppm", "-jpeg", "-jpegopt", f"quality={q}",
                        "-r", str(dpi), "-f", str(page), "-l", str(page),
                        str(pdf), str(pre)], check=True, capture_output=True, timeout=120)
        got = sorted(Path(td).glob("pg*.jpg"))
        if not got:
            return False
        try:
            from PIL import Image
            im = Image.open(got[0])
            l, t, w, h = clip
            im.crop((round(im.width * l / 100), round(im.height * t / 100),
                     round(im.width * (l + w) / 100),
                     round(im.height * (t + h) / 100))).save(out, quality=q)
        except ImportError:
            print("note: PIL 缺席 — 预览是整页未裁剪")
            shutil.copy(got[0], out)
    print(f"预览已写出: {out}")
    return True


def pdf_pages(pdf: Path) -> int:
    """页数 —— 越界的 #page=N 是最常见的引文腐坏, 光看 HTML 看不出来。"""
    if not shutil.which("pdfinfo"):
        return 0
    out = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True,
                         timeout=60).stdout
    m = re.search(r"^Pages:\s+(\d+)", out, re.M)
    return int(m.group(1)) if m else 0


def verify(deck_dir: Path, extra_pdf_dirs=()) -> int:
    """讲稿引文体检:裸引文比例 + PDF 在不在 + 页码越不越界。→ exit code。"""
    import tomllib
    deck_dir = deck_dir.resolve()
    cfg = {}
    toml = deck_dir / "deck.toml"
    if toml.exists():
        cfg = tomllib.loads(toml.read_text(encoding="utf-8"))
    pdf_dirs = [deck_dir / "assets"]
    d = str(cfg.get("cite", {}).get("pdf_dir", "") or "")
    if d:
        pdf_dirs.append((deck_dir / d).resolve())
    pdf_dirs += [Path(x).resolve() for x in extra_pdf_dirs]

    files = sorted((deck_dir / "sections").glob("*.html"))
    if not files:
        print(f"ERROR: {deck_dir}/sections/*.html 一个都没有 —— 这不是讲稿目录?")
        return 2

    total = evid = bad = 0
    bare_by_file = {}
    for f in files:
        html = f.read_text(encoding="utf-8")
        # 一条引文 = 一个 class 含 cite 的元素;证据 = 它带 data-cite-src/img
        for tag in re.finditer(CITE_TAG, html):
            total += 1
            attrs = tag.group(2)
            m = CITE_SPEC.search(attrs)
            if not m:
                bare_by_file.setdefault(f.name, 0)
                bare_by_file[f.name] += 1
                continue
            evid += 1
            kind, spec = m.group(1), m.group(2)
            if kind == "img":
                if not (deck_dir / spec).exists():
                    print(f"  BAD  {f.name}: data-cite-img {spec} 文件不存在")
                    bad += 1
                continue
            sm = SPEC_SRC.match(spec.strip())
            if not sm:
                print(f"  BAD  {f.name}: data-cite-src {spec!r} 形状不对 "
                      "(要 file.pdf#page=N[&clip=l,t,w,h])")
                bad += 1
                continue
            name, page = sm.group(1), int(sm.group(2))
            pdf = next((x / name for x in pdf_dirs if (x / name).exists()), None)
            if pdf is None:
                print(f"  BAD  {f.name}: {name} 不在 "
                      f"{[str(x) for x in pdf_dirs]} —— 构建时会静默跳过")
                bad += 1
                continue
            n = pdf_pages(pdf)
            if n and page > n:
                print(f"  BAD  {f.name}: {name} 只有 {n} 页, 引了 p{page}")
                bad += 1

    print(f"\n引文 {total} 条, 其中带 PDF 证据 {evid} 条 "
          f"({(evid / total * 100 if total else 0):.0f}%), 坏引文 {bad} 条")
    if bare_by_file:
        print("裸引文(点开看不到原文, 最佳实践要求补 data-cite-src):")
        for k in sorted(bare_by_file, key=lambda k: -bare_by_file[k]):
            print(f"  {bare_by_file[k]:3d}  {k}")
    return 1 if bad else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        description="把一句原文变成可粘贴的 data-cite-src;或体检整份讲稿的引文",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("\n\n", 1)[1])
    ap.add_argument("phrase", nargs="?", help="要引的原文(一句就够, 支持跨行)")
    ap.add_argument("--pdf", help="PDF 文件名或路径")
    ap.add_argument("--pdf-dir", action="append", default=[],
                    help="PDF 查找目录, 可多次给")
    ap.add_argument("--label", default="[来源 §?]", help="页面上显示的引文标签")
    ap.add_argument("--tight", action="store_true",
                    help="裁到词的外接框, 默认裁整幅版心(读起来有上下文)")
    ap.add_argument("--top", type=int, default=3, help="最多报几个候选")
    ap.add_argument("--render", metavar="OUT.jpg", help="顺手渲染预览自查")
    ap.add_argument("--verify", metavar="DECK_DIR",
                    help="体检整份讲稿的引文, 不找原文")
    a = ap.parse_args(argv)

    if a.verify:
        return verify(Path(a.verify), a.pdf_dir)

    if not a.pdf or not a.phrase:
        ap.error("要么给 --verify, 要么给 --pdf 和一句原文")
    pdf = Path(a.pdf)
    if not pdf.exists():
        pdf = next((Path(d) / a.pdf for d in a.pdf_dir if (Path(d) / a.pdf).exists()),
                   pdf)
    if not pdf.exists():
        print(f"ERROR: 找不到 {a.pdf}(试过 --pdf-dir {a.pdf_dir})")
        return 2

    lines = pdf_lines(pdf)
    hits = find(lines, a.phrase, top=a.top)
    if not hits:
        print("没找到。PDF 常见坑:连字符断行、ligature(fi/fl)、双栏跨栏。"
              "试着只给中间一小段确定连续的词。")
        return 1

    for rank, (score, page, span) in enumerate(hits, 1):
        clip = clip_for(lines, span, band=not a.tight)
        spec = f"{pdf.name}#page={page}&clip={','.join(str(x) for x in clip)}"
        tail = "" if score >= 1.0 else "   (前缀匹配, 自己确认一下范围)"
        print(f"\n候选 {rank}  p{page}  clip={clip}{tail}")
        print(f'<span class="cite" data-cite-src="{spec}">{a.label}</span>')
        if rank == 1 and a.render:
            render(pdf, page, clip, Path(a.render))
    print("\n提示:PDF 要放在 <deck>/assets/ 或 deck.toml 的 [cite] pdf_dir 下, "
          "构建期才裁得到。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
