#!/usr/bin/env python3
"""cite_find.py — 引文证据三件事: 找原文、体检讲稿、给 build.py 当解析器。

引文最佳实践要求每条断言都能点开看到 PDF 原文那一块(见
best-practices/CITATION.md)。作者侧最省事的流程不是手算 clip, 而是在
`cites.toml` 里登记 (pdf + 原文句子 q, 或 page), 正文只写
`data-cite-key` / `data-cite-q` —— build.py 会在构建时调用本模块, 自动定位
页与行、算出裁剪矩形并落成 `data-cite-src`, 渲染内嵌。本文件同时提供人工
查询与体检:

    # 找一句话, 拿到可粘贴片段 (手工路线; 日常用 cites.toml 就不必跑)
    python3 tools/cite_find.py --pdf-dir ../../bibliographies/papers/pdfs \\
        --pdf zhaoUltraXRefiningPreTraining2026.pdf \\
        "over-zealous rejection of documents" --label "[UltraX §2]"

    # 顺手渲染出来自己看一眼裁得对不对
    ... --render /tmp/check.jpg

    # 体检整份讲稿: 裸引文 / 未知 key / 找不到原文 / 页码越界
    python3 tools/cite_find.py --verify ../../talks/0818-progedit
    # 加 --strict 时, 裸引文也算失败 (适合交给 CI)

只依赖 poppler(pdftotext / pdftoppm), 与 build.py 的依赖面一致;PIL 缺席时
--render 退化为整页。
"""
import argparse
import html as _html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path

NS = "{http://www.w3.org/1999/xhtml}"
CITE_TAG = re.compile(r'<(\w+)\b([^>]*class="[^"]*\bcite\b[^"]*"[^>]*)>')
CITE_SPEC = re.compile(r'data-cite-(src|img)="([^"]+)"')
SPEC_SRC = re.compile(r"^([^#]+\.pdf)#page=(\d+)(?:&clip=([\d.]+,[\d.]+,[\d.]+,[\d.]+))?$")


# ---------------------------------------------------------------------------
# 文本归一化与 PDF 行检索
# ---------------------------------------------------------------------------
_DROP_AS_PUNCT = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"',
                               "\u2013": "-", "\u2014": "-", "\u2212": "-", "\u00ad": ""})


def norm(s: str) -> str:
    """比较用的归一化: NFKC(ligature ﬁ→fi、全角→半角)、弯引号/破折号归一、小写、
    折叠空白、去连字符换行。"""
    s = unicodedata.normalize("NFKC", s).translate(_DROP_AS_PUNCT).replace("-\n", "")
    return re.sub(r"\s+", " ", s).strip().lower()


def _compact(s: str) -> str:
    """只留字母数字(CJK 也算 alnum)的紧凑串 —— 标点/连字符/换行都不同也能比。"""
    return "".join(ch for ch in norm(s) if ch.isalnum())


_PDF_LINES_CACHE = {}
_QUOTE_MEMO = {}


def pdf_lines(pdf: Path, use_cache: bool = True):
    """→ [(page_no, page_w, page_h, line_text, (xMin,yMin,xMax,yMax)), …]"""
    if not shutil.which("pdftotext"):
        sys.exit("ERROR: 需要 poppler 的 pdftotext(与 build.py 同一依赖面)")
    pdf = Path(pdf)
    key = None
    if use_cache:
        try:
            st = pdf.stat()
            key = (str(pdf), st.st_mtime_ns, st.st_size)
            if key in _PDF_LINES_CACHE:
                return _PDF_LINES_CACHE[key]
        except OSError:
            pass
    xml = subprocess.run(["pdftotext", "-bbox-layout", str(pdf), "-"],
                         capture_output=True, text=True, timeout=180).stdout
    # pdftotext 的 XML 偶尔把 PDF 里的控制字符原样吐出来 (0x1c 之类), XML 1.0
    # 不允许 —— 直接 ET.fromstring 会整本 PDF 报废, 先剔掉这些字符。
    xml = re.sub("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]", "", xml)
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
    if key is not None:
        _PDF_LINES_CACHE[key] = out
    return out


def find(lines, query, top=3, page_hint=None):
    """在每页的行序列里找 query; 返回按命中质量排序的 [(score, page, [line_idx…])]。

    三档: 1.0 归一化后原样命中; 0.95 标点/连字符不敏感的紧凑命中;
    0.6 前 6 词前缀命中(长句被排版打断时兜底)。给了 page_hint 时先只搜那页。
    """
    q = norm(query)
    qc = _compact(query)
    if not q:
        return []
    by_page = {}
    for i, rec in enumerate(lines):
        by_page.setdefault(rec[0], []).append(i)

    def scan(pno, idxs):
        found = []
        # 1) 归一化整页串, 同时记住每个字符来自哪一行 —— 跨行句子才找得到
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
        text = "".join(buf)
        at = text.find(q)
        if at >= 0:
            found.append((1.0, pno, sorted(set(owner[at:at + len(q)]))))
            return found
        # 2) 紧凑串: 去掉所有非字母数字, 跨行连字符/逗号/引号差异都抹平
        if qc:
            cbuf, cowner = [], []
            for i in idxs:
                for ch in norm(lines[i][3]):
                    if ch.isalnum():
                        cbuf.append(ch)
                        cowner.append(i)
            ctext = "".join(cbuf)
            at = ctext.find(qc)
            if at >= 0:
                found.append((0.95, pno, sorted(set(cowner[at:at + len(qc)]))))
                return found
        # 3) 前缀兜底
        head = " ".join(q.split()[:6])
        if len(head) >= 12:
            at = text.find(head)
            if at >= 0:
                found.append((0.6, pno, sorted(set(owner[at:at + len(head)]))))
        return found

    hits = []
    if page_hint and page_hint in by_page:
        hits = scan(page_hint, by_page[page_hint])
        if hits:
            return hits[:top]
    for pno, idxs in by_page.items():
        if page_hint and pno == page_hint:
            continue
        hits.extend(scan(pno, idxs))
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


def resolve_quote(pdf: Path, quote: str, page_hint=None):
    """原文句子 → (page, clip, score) | None。同 (pdf, quote, hint) 有进程内缓存。"""
    pdf = Path(pdf)
    try:
        st = pdf.stat()
        sig = (str(pdf), st.st_mtime_ns, st.st_size)
    except OSError:
        sig = (str(pdf), 0, 0)
    key = (sig, quote.strip(), page_hint)
    if key in _QUOTE_MEMO:
        return _QUOTE_MEMO[key]
    lines = pdf_lines(pdf)
    hits = find(lines, quote, top=1, page_hint=page_hint)
    if not hits:
        res = None
    else:
        score, page, span = hits[0]
        res = (page, clip_for(lines, span, band=True), score)
    _QUOTE_MEMO[key] = res
    return res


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


# ---------------------------------------------------------------------------
# cites.toml —— 讲稿级引文登记表 (作者唯一的维护点)
# ---------------------------------------------------------------------------
#   [hu2022lora-s4]
#   label = "[LoRA §4.1]"                 # 可选: 正文里同文字的 .cite 自动接上
#   pdf   = "hu2022lora.pdf"              # assets/ 或 deck.toml [cite] pdf_dir 下
#   q     = "We only adapt the low-rank decomposition matrices of the weights"
#   # 或: page = 11  (可再给 clip = "5,62,90,24", 不给 = 整页)
#   # 或: img = "notes/shots/table2.png"  (现成截图)
class CiteError(Exception):
    """登记项 / 行内写法解析失败 —— 消息直接给作者看。"""


def load_registry(deck_dir) -> dict:
    """读 <deck>/cites.toml; 每个顶层 [table] 是一条登记项。文件缺席 = 空表。"""
    f = Path(deck_dir) / "cites.toml"
    if not f.exists():
        return {}
    try:
        import tomllib
        doc = tomllib.loads(f.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"WARNING: cites.toml 读不了, 引文登记表本次被忽略: {e}")
        return {}
    reg = {}
    for k, v in doc.items():
        if isinstance(v, dict):
            reg[k] = v
        else:
            print(f"WARNING: cites.toml 顶层 [{k}] 不是表 — 忽略")
    return reg


def _lock_file(deck_dir):
    return Path(deck_dir) / "cites.lock.json"


def load_lock(deck_dir) -> dict:
    """读 <deck>/cites.lock.json —— 本机定位好的 {key: {kind, spec}}。

    给没有论文 PDF 的构建环境（CI / 另一台机器）用：有 lock 时登记项直接
    展开成 spec，再由 build.py 从 assets/cite-cache/ 取已渲染好的截图。
    """
    f = _lock_file(deck_dir)
    if not f.exists():
        return {}
    try:
        doc = json.loads(f.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"WARNING: cites.lock.json 读不了, 本次忽略: {e}")
        return {}
    ent = doc.get("entries") if isinstance(doc, dict) else None
    return ent if isinstance(ent, dict) else {}


def write_lock(deck_dir, extra_pdf_dirs=()) -> dict:
    """在本机解析 cites.toml 的每一条（可读 PDF），把结果写进 cites.lock.json。"""
    import tomllib
    deck_dir = Path(deck_dir)
    reg = load_registry(deck_dir)
    cfg, cite_cfg = {}, {}
    deck_toml = deck_dir / "deck.toml"
    if deck_toml.exists():
        try:
            doc = tomllib.loads(deck_toml.read_text(encoding="utf-8"))
            cfg = doc.get("deck", {}) or {}
            cite_cfg = doc.get("cite", {}) or {}
        except Exception as e:
            print(f"WARNING: deck.toml 读不了 ({e})")
    pdf_dirs = [deck_dir / "assets"]
    pdf_dir = cfg.get("_cite_pdf_dir") or cite_cfg.get("pdf_dir")
    if pdf_dir:
        pdf_dirs.append((deck_dir / str(pdf_dir)).resolve())
    for d in extra_pdf_dirs or ():
        pdf_dirs.append(Path(d))
    entries = {}
    for key, ent in reg.items():
        try:
            r = resolve_entry(key, ent, pdf_dirs, deck_dir, use_lock=False)
        except CiteError as e:
            print(f"WARNING: {e}")
            continue
        entries[key] = {"kind": r["kind"], "spec": r["spec"]}
    out = {"schema": 1, "deck": cfg.get("id", ""), "entries": entries}
    f = _lock_file(deck_dir)
    f.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"cites.lock.json: {len(entries)}/{len(reg)} 条 → {f}")
    return entries


def locate_pdf(name: str, pdf_dirs, deck_dir=None):
    p = Path(str(name))
    if p.is_absolute() and p.exists():
        return p
    for d in pdf_dirs:
        c = Path(d) / name
        if c.exists():
            return c
    if deck_dir is not None:
        c = Path(deck_dir) / name
        if c.exists():
            return c
    return None


def _clip_str(clip) -> str:
    if clip is None:
        return ""
    if isinstance(clip, str):
        m = re.fullmatch(r"\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*", clip)
        if not m:
            raise CiteError(f"clip {clip!r} 形状不对(要 'l,t,w,h' 四个百分比)")
        return ",".join(m.groups())
    if isinstance(clip, (list, tuple)) and len(clip) == 4:
        return ",".join(str(x) for x in clip)
    raise CiteError(f"clip {clip!r} 形状不对(要 'l,t,w,h' 四个百分比)")


def resolve_entry(key: str, entry: dict, pdf_dirs, deck_dir, use_lock: bool = True):
    """一条 cites.toml 登记项 → {'kind': 'src'|'img', 'spec': str, …}。失败抛 CiteError。"""
    if not isinstance(entry, dict):
        raise CiteError(f"cites.toml [{key}]: 不是表")
    le = load_lock(deck_dir).get(key) if use_lock else None
    if (isinstance(le, dict) and le.get("kind") in ("src", "img")
            and le.get("spec")):
        return {"kind": le["kind"], "spec": str(le["spec"]), "locked": True}
    img = entry.get("img")
    if img:
        spec = str(img)
        if not ((Path(deck_dir) / spec).exists() or Path(spec).exists()):
            raise CiteError(f"cites.toml [{key}]: img {spec} 不存在")
        return {"kind": "img", "spec": spec}
    pdf_name = str(entry.get("pdf", "") or "")
    if not pdf_name:
        raise CiteError(f"cites.toml [{key}]: 需要 pdf 或 img")
    pdf = locate_pdf(pdf_name, pdf_dirs, deck_dir)
    if pdf is None:
        raise CiteError(f"cites.toml [{key}]: 找不到 PDF {pdf_name} (查过 {[str(d) for d in pdf_dirs]})")
    hint_raw = entry.get("page", entry.get("anchor"))
    page_hint = int(hint_raw) if str(hint_raw or "").strip().isdigit() else None
    quote = str(entry.get("q", entry.get("quote", "")) or "").strip()
    if quote:
        res = resolve_quote(pdf, quote, page_hint=page_hint)
        if res is None:
            raise CiteError(f"cites.toml [{key}]: 在 {pdf.name} 里找不到原文 {quote[:44]!r}")
        page, clip_t, score = res
        spec = f"{pdf.name}#page={page}&clip={','.join(str(x) for x in clip_t)}"
        return {"kind": "src", "spec": spec, "pdf": pdf, "page": page,
                "clip": clip_t, "score": score}
    if page_hint is not None:
        clip_s = _clip_str(entry.get("clip"))
        spec = f"{pdf.name}#page={page_hint}" + (f"&clip={clip_s}" if clip_s else "")
        return {"kind": "src", "spec": spec, "pdf": pdf, "page": page_hint}
    raise CiteError(f"cites.toml [{key}]: 需要 q(原文句子) 或 page(页码)")


def _label_key(text: str) -> str:
    return re.sub(r"\s+", " ", _html.unescape(text or "")).strip()


def _build_label_map(registry: dict, warn: bool = True) -> dict:
    m = {}
    for k, ent in registry.items():
        if not isinstance(ent, dict):
            continue
        lab = ent.get("label")
        if not lab:
            continue
        lk = _label_key(str(lab))
        if lk in m and m[lk] != k:
            if warn:
                print(f"WARNING: cites.toml label {lk!r} 同时属于 [{m[lk]}] 和 [{k}] — 不做自动绑定")
            m[lk] = None
        else:
            m[lk] = k
    return {k: v for k, v in m.items() if v is not None}


# ---------------------------------------------------------------------------
# HTML 展开: data-cite-key / data-cite-q / 按 label 自动绑定 → data-cite-src
# ---------------------------------------------------------------------------
_OPEN_TAG = re.compile(r'<([A-Za-z][\w:-]*)((?:\s[^<>]*?)?)(/?)>', re.S)
_SIMPLE_CITE = re.compile(
    r'<([A-Za-z][\w:-]*)(\s[^<>]*\bclass\s*=\s*"[^"]*\bcite\b[^"]*"[^<>]*)>([^<>]+)</\1>', re.S)


def _get_attr(attrs: str, name: str):
    m = re.search(r'(?<![\w:-])' + re.escape(name) + r'\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', attrs)
    if not m:
        return None
    return _html.unescape(m.group(1) if m.group(1) is not None else m.group(2))


def _has_attr(attrs: str, name: str) -> bool:
    return re.search(r'(?<![\w:-])' + re.escape(name) + r'\s*=', attrs) is not None


def _del_attr(attrs: str, name: str) -> str:
    return re.sub(r'\s+(?<![\w:-])' + re.escape(name) + r'\s*=\s*(?:"[^"]*"|\'[^\']*\')', '', attrs)


def expand_cites_html(html_text: str, registry: dict, pdf_dirs, deck_dir):
    """把作者写法展开成运行时就绪的 data-cite-src / data-cite-img。

    三种作者写法, 均在构建期解析:
      1. data-cite-key="k"                 → cites.toml 的 [k]
      2. data-cite-pdf="x.pdf" data-cite-q="原文句子"  → 现场搜原文定页/裁剪
         (可选 data-cite-page="N" 先搜那一页)
      3. 只写 class="cite" 且文字与某条 cite 的 label 相同 → 自动绑定
    返回 (new_html, {'resolved', 'labelled', 'errors': [...]})。
    """
    stats = {"resolved": 0, "labelled": 0, "errors": []}

    def resolve(key, entry):
        try:
            return resolve_entry(key, entry, pdf_dirs, deck_dir)
        except CiteError as e:
            stats["errors"].append(str(e))
            return None

    def expand_tag(m):
        tag, attrs, slash = m.group(1), m.group(2), m.group(3)
        if "data-cite-" not in attrs:
            return m.group(0)
        if _has_attr(attrs, "data-cite-src") or _has_attr(attrs, "data-cite-img"):
            return m.group(0)
        key = _get_attr(attrs, "data-cite-key")
        kind = spec = None
        if key:
            entry = registry.get(key)
            if entry is None:
                stats["errors"].append(f"data-cite-key={key!r} 不在 cites.toml")
                return m.group(0)
            r = resolve(key, entry)
            if r is None:
                return m.group(0)
            kind, spec = r["kind"], r["spec"]
            attrs = _del_attr(attrs, "data-cite-key")
        else:
            quote = _get_attr(attrs, "data-cite-q")
            pdf_name = _get_attr(attrs, "data-cite-pdf")
            if quote and pdf_name:
                pdf = locate_pdf(pdf_name, pdf_dirs, deck_dir)
                if pdf is None:
                    stats["errors"].append(f"data-cite-pdf {pdf_name!r} 找不到")
                    return m.group(0)
                ph = _get_attr(attrs, "data-cite-page")
                res = resolve_quote(pdf, quote, page_hint=int(ph) if (ph or "").strip().isdigit() else None)
                if res is None:
                    stats["errors"].append(f"找不到原文 {quote[:40]!r} ({pdf.name})")
                    return m.group(0)
                page, clip_t, _score = res
                kind = "src"
                spec = f"{pdf.name}#page={page}&clip={','.join(str(x) for x in clip_t)}"
            else:
                return m.group(0)
            attrs = _del_attr(_del_attr(_del_attr(attrs, "data-cite-q"), "data-cite-pdf"), "data-cite-page")
        attr = "data-cite-img" if kind == "img" else "data-cite-src"
        stats["resolved"] += 1
        tail = " /" if slash else ""
        return f'<{tag}{attrs} {attr}="{spec}"{tail}>'

    html_text = _OPEN_TAG.sub(expand_tag, html_text)

    label_map = _build_label_map(registry, warn=False)
    if label_map:
        def bind_label(m):
            tag, attrs, text = m.group(1), m.group(2), m.group(3)
            if (_has_attr(attrs, "data-cite-src") or _has_attr(attrs, "data-cite-img")
                    or _has_attr(attrs, "data-cite-key")):
                return m.group(0)
            key = label_map.get(_label_key(text))
            if not key:
                return m.group(0)
            r = resolve(key, registry[key])
            if r is None:
                return m.group(0)
            attr = "data-cite-img" if r["kind"] == "img" else "data-cite-src"
            stats["labelled"] += 1
            stats["resolved"] += 1
            return f'<{tag}{attrs} {attr}="{r["spec"]}">{text}</{tag}>'
        html_text = _SIMPLE_CITE.sub(bind_label, html_text)
    return html_text, stats


# ---------------------------------------------------------------------------
# 体检
# ---------------------------------------------------------------------------
def _is_cite_node(attrs: dict) -> bool:
    cls = attrs.get("class") or ""
    return ("cite" in cls.split()) or any(k.startswith("data-cite-") for k in attrs)


class _CiteCollector(HTMLParser):
    """收集"引文单元": 带 class=cite 或 data-cite-* 的元素里, 最内层的那一层。

    像 <div class="cite …">正文…<span class="cite" data-cite-key="x">…</span>…</div>
    这样的"来源行容器"不算一条裸引文 —— 它的子 span 才是引文单元。
    """

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.units = []

    def _push(self, tag, attrs):
        ad = {k: (v if v is not None else "") for k, v in attrs}
        self.stack.append({"tag": tag, "attrs": ad, "text": [], "child_cite": False,
                           "candidate": _is_cite_node(ad)})

    def handle_starttag(self, tag, attrs):
        self._push(tag, attrs)

    def handle_startendtag(self, tag, attrs):
        self._push(tag, attrs)
        self._pop_to(len(self.stack) - 1)

    def handle_data(self, data):
        if self.stack:
            self.stack[-1]["text"].append(data)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                self._pop_to(i)
                return

    def _pop_to(self, i):
        while len(self.stack) > i:
            node = self.stack.pop()
            has_attr = any(k.startswith("data-cite-") for k in node["attrs"])
            if node["candidate"] and (has_attr or not node["child_cite"]):
                self.units.append({"attrs": node["attrs"], "text": "".join(node["text"])})
            inside = node["candidate"] or node["child_cite"]
            if inside and self.stack:
                self.stack[-1]["child_cite"] = True


def _validate_spec(kind, spec, pdf_dirs, deck_dir, page_cache):
    """返回 None(OK) 或错误字符串。"""
    spec = str(spec).strip()
    if kind == "img":
        if not ((Path(deck_dir) / spec).exists() or Path(spec).exists()):
            return f"data-cite-img {spec} 文件不存在"
        return None
    sm = SPEC_SRC.match(spec)
    if not sm:
        return (f"data-cite-src {spec!r} 形状不对 "
                "(要 file.pdf#page=N[&clip=l,t,w,h])")
    name, page = sm.group(1), int(sm.group(2))
    pdf = locate_pdf(name, pdf_dirs)
    if pdf is None:
        return f"{name} 不在 {[str(x) for x in pdf_dirs]} —— 构建时会静默跳过"
    if pdf not in page_cache:
        page_cache[pdf] = pdf_pages(pdf)
    n = page_cache[pdf]
    if n and page > n:
        return f"{name} 只有 {n} 页, 引了 p{page}"
    return None


def verify(deck_dir: Path, extra_pdf_dirs=(), strict: bool = False) -> int:
    """讲稿引文体检: 裸引文比例 + PDF 在不在 + 页码越不越界 + key/q 能否解析。

    支持全部三种作者写法: data-cite-src/img、data-cite-key、data-cite-q(+pdf)。
    strict=True 时裸引文也判失败(exit 1)。
    """
    import tomllib
    deck_dir = Path(deck_dir).resolve()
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

    registry = load_registry(deck_dir)
    label_map = _build_label_map(registry)
    resolved_cache = {}
    page_cache = {}

    def entry_result(key):
        if key not in resolved_cache:
            try:
                resolved_cache[key] = resolve_entry(key, registry[key], pdf_dirs, deck_dir)
            except CiteError as e:
                resolved_cache[key] = str(e)
        return resolved_cache[key]

    total = evid = bad = 0
    bare_by_file = {}
    for f in files:
        html = f.read_text(encoding="utf-8")
        parser = _CiteCollector()
        parser.feed(html)
        parser.close()
        for unit in parser.units:
            total += 1
            attrs = unit["attrs"]
            text = unit["text"]
            err = None
            kind = spec = None
            if attrs.get("data-cite-src") is not None:
                kind, spec = "src", attrs.get("data-cite-src", "")
            elif attrs.get("data-cite-img") is not None:
                kind, spec = "img", attrs.get("data-cite-img", "")
            elif "data-cite-key" in attrs:
                key = attrs.get("data-cite-key", "")
                if key not in registry:
                    err = f"data-cite-key {key!r} 不在 cites.toml"
                else:
                    r = entry_result(key)
                    if isinstance(r, str):
                        err = r
                    else:
                        kind, spec = r["kind"], r["spec"]
            elif "data-cite-q" in attrs:
                quote = attrs.get("data-cite-q", "")
                pdf_name = attrs.get("data-cite-pdf", "")
                pdf = locate_pdf(pdf_name, pdf_dirs, deck_dir) if pdf_name else None
                if pdf is None:
                    err = f"data-cite-pdf {pdf_name!r} 找不到"
                else:
                    ph = attrs.get("data-cite-page", "")
                    res = resolve_quote(pdf, quote, page_hint=int(ph) if ph.isdigit() else None)
                    if res is None:
                        err = f"找不到原文 {quote[:40]!r} ({pdf.name})"
                    else:
                        page, clip_t, _ = res
                        kind = "src"
                        spec = f"{pdf.name}#page={page}&clip={','.join(str(x) for x in clip_t)}"
            else:
                key = label_map.get(_label_key(text))
                if key:
                    r = entry_result(key)
                    if isinstance(r, str):
                        err = r
                    else:
                        kind, spec = r["kind"], r["spec"]
            if err:
                print(f"  BAD  {f.name}: {err}")
                bad += 1
                continue
            if kind is None:
                bare_by_file[f.name] = bare_by_file.get(f.name, 0) + 1
                continue
            evid += 1
            problem = _validate_spec(kind, spec, pdf_dirs, deck_dir, page_cache)
            if problem:
                print(f"  BAD  {f.name}: {problem}")
                bad += 1

    print(f"\n引文 {total} 条, 其中带 PDF 证据 {evid} 条 "
          f"({(evid / total * 100 if total else 0):.0f}%), 坏引文 {bad} 条")
    if bare_by_file:
        print("裸引文(点开看不到原文, 最佳实践要求补证据):")
        for k in sorted(bare_by_file, key=lambda k: -bare_by_file[k]):
            print(f"  {bare_by_file[k]:3d}  {k}")
    if bad:
        return 1
    if strict and (bare_by_file or total == 0):
        return 1
    return 0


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
    ap.add_argument("--strict", action="store_true",
                    help="与 --verify 连用: 有裸引文也判失败 (CI 用)")
    ap.add_argument("--write-lock", metavar="DECK_DIR",
                    help="在本机解析 cites.toml 并写 <deck>/cites.lock.json（给 CI/无 PDF 环境用）")
    a = ap.parse_args(argv)

    if a.write_lock:
        write_lock(Path(a.write_lock), a.pdf_dir)
        return 0

    if a.verify:
        return verify(Path(a.verify), a.pdf_dir, strict=a.strict)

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
        tail = "" if score >= 1.0 else ("   (紧凑匹配)" if score >= 0.9 else "   (前缀匹配, 自己确认一下范围)")
        print(f"\n候选 {rank}  p{page}  clip={clip}{tail}")
        print(f'<span class="cite" data-cite-src="{spec}">{a.label}</span>')
        if rank == 1 and a.render:
            render(pdf, page, clip, Path(a.render))
    print("\n提示: 懒得手贴 clip? 把 pdf+原文写进 <deck>/cites.toml, 正文只写 "
          "data-cite-key —— build.py 会自动定位。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
