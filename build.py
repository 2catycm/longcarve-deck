#!/usr/bin/env python3
"""Build a single self-contained index.html for ONE deck.

The ENGINE (runtime/ + vendor/) lives next to this script and is SHARED by every
deck. The CONTENT (deck.toml + sections/ + assets/ + edits.json) lives in the
deck directory passed with --deck. Nothing about a specific talk belongs here.

    python3 longcarve/deck/build.py --deck talks/0818-progedit
    python3 longcarve/deck/build.py --deck example        # smoke test

Output opens on file:// with no fetch/CORS. Images stay relative
(<img src="assets/...">), so index.html ships together with its deck directory.
"""
from pathlib import Path
import argparse
import base64
from datetime import datetime, timezone
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib

ENGINE = Path(__file__).resolve().parent
RUNTIME = ENGINE / "runtime"
VENDOR = ENGINE / "vendor"
NODE = ENGINE / "node_modules"
DIST = ENGINE / "dist"          # Vite output: dist/deps.js (see vite.config.js)

sys.path.insert(0, str(ENGINE / "tools"))
import cite_find  # noqa: E402  (shared citator: cites.toml / data-cite-q -> data-cite-src)

# Where each third-party asset comes from. npm是首选（版本写在 package.json,
# 跟着上游生态走）；vendor/ 只是离线归档的兜底,让一台没有 node_modules 的机器
# 仍然构建得出同一份 HTML。
#
# 注意哪些能直接从 npm 拿、哪些不能——这是 build.py 这种「拼字符串式构建」的硬边界：
#   katex        UMD + 独立 fonts/  → npm 可直接内联 ✅
#   highlight.js npm 包里只有 CJS/ESM(lib/index.js)，浏览器 IIFE 版只在 CDN 上 ❌
#   mermaid 11   dist/mermaid.min.js 是 esbuild ESM/IIFE，不再挂全局 `mermaid` ❌
# 后两个的解法就是 Vite：`npm run deps` 把三个库一起打成 dist/deps.js（一个 IIFE，
# 在里面挂 window.katex/hljs/mermaid），本文件优先内联它。dist/deps.js 不存在时
# 退回三个 vendor/ blob，保证一台只有 python 的机器仍然构建得出同一份 HTML。
ASSETS = {
    "katex.css":   (NODE / "katex/dist/katex.min.css", VENDOR / "katex/katex.min.css"),
    "katex.js":    (NODE / "katex/dist/katex.min.js",  VENDOR / "katex/katex.min.js"),
    "katex.fonts": (NODE / "katex/dist/fonts",         VENDOR / "katex/fonts"),
    "hljs.dark":   (NODE / "highlight.js/styles/github-dark.min.css", VENDOR / "hljs/github-dark.min.css"),
    "hljs.light":  (NODE / "highlight.js/styles/github.min.css",      VENDOR / "hljs/github.min.css"),
    "hljs.js":     (None, VENDOR / "hljs/highlight.min.js"),
    "mermaid.js":  (None, VENDOR / "mermaid/mermaid.min.js"),
    "deps.js":     (DIST / "deps.js", None),
}
_asset_src = {}          # name -> "npm" | "vendor", for the build banner


def asset(name: str) -> Path:
    """Resolve a third-party asset, preferring node_modules over vendor/.

    A `None` npm candidate means "this package has no usable browser bundle on
    npm" — see the ASSETS comment. Do not silently point it at vendor/ and call
    it npm; the banner is supposed to tell the truth about provenance.
    """
    npm, ven = ASSETS[name]
    if npm is not None and npm.exists():
        _asset_src[name] = "npm"
        return npm
    if ven is None:
        _asset_src[name] = "missing"
        return npm            # caller checks .exists() / empty read
    _asset_src[name] = "vendor"
    return ven


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


# ---------------------------------------------------------------------------
# deck.toml — the ONLY place a talk names itself
# ---------------------------------------------------------------------------
DECK_TOML_TEMPLATE = """\
[deck]
id = "my-talk"            # storage namespace (localStorage / BroadcastChannel); keep stable
title = "My Talk Title"   # title-slide <h1>; inline HTML allowed
kicker = ""               # small line above the title
subtitle = ""             # line under the title
author = ""               # optional smaller line under subtitle (speaker · affiliation · email)
notes = ""                # opening speaker notes (audience never sees these)
theme = "atlas"           # 新讲稿默认 Atlas 纸本; 其他: longcarve | longcarve2 | thu | thu-dark | minimal | thu-ppt
                          # 整行删掉 = 雕龍 longcarve（兼容旧稿）; 写 "" = Dark-Tech 基础主题
title_section = ""        # optional path (relative to deck dir) to a hand-authored cover
                          # section that replaces the generated title slide
doc_title = ""            # browser tab title; defaults to a tag-stripped `title`
"""


def load_config(deck_dir: Path) -> dict:
    f = deck_dir / "deck.toml"
    if not f.exists():
        print(f"ERROR: {f} missing. Minimal template:\n\n{DECK_TOML_TEMPLATE}")
        raise SystemExit(2)
    doc = tomllib.loads(f.read_text(encoding="utf-8"))
    cfg = doc.get("deck", {})
    for key in ("id", "title"):
        if not str(cfg.get(key, "")).strip():
            print(f"ERROR: {f} is missing required key deck.{key}")
            raise SystemExit(2)
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cfg["id"]):
        print(f"ERROR: deck.id must match [A-Za-z0-9._-]+ (got {cfg['id']!r})")
        raise SystemExit(2)
    themes = ("atlas", "thu", "thu-dark", "minimal", "thu-ppt", "longcarve", "longcarve2")
    if cfg.get("theme") and cfg["theme"] not in themes:
        print(f"WARNING: unknown deck.theme {cfg['theme']!r}; expect one of " + "/".join(themes))
    # House default: 雕龍 longcarve (best-practices/README.md §0). A deck that never
    # mentions a theme should look like the house style, not like the bare base
    # stylesheet. But `theme = ""` written OUT LOUD is a choice — Dark-Tech — and
    # existing decks made it, so absence and explicit-empty must not be conflated.
    if "theme" not in cfg:
        cfg["theme"] = "atlas"
        print("deck.theme absent — using authoring default Atlas 纸本"
              " (write theme = \"longcarve\" for the old dark house style;"
              " write theme = \"\" for Dark-Tech)")
    # [behavior] fragments = "steps" (default, incremental reveal) | "spotlight"
    # (all fragments visible on slide entry; click one to highlight it).
    frag_mode = str(doc.get("behavior", {}).get("fragments", "steps") or "steps")
    if frag_mode not in ("steps", "spotlight"):
        print(f"WARNING: unknown behavior.fragments {frag_mode!r}; expect steps/spotlight — using steps")
        frag_mode = "steps"
    cfg["_fragments"] = frag_mode
    # [cite] pdf_dir = "…" — where data-cite-src PDFs are looked up (after assets/).
    cfg["_cite_pdf_dir"] = str(doc.get("cite", {}).get("pdf_dir", "") or "")
    return cfg


def title_deco(cfg: dict) -> str:
    """标题页左下的等宽装饰块，内容由 deck.toml 的 `deco` 给。

    这里原来硬编码着一段 `@@ -1,3 +1,3 @@ / - noisy boilerplate / + refined text`
    —— 那是 UltraX 那场讲稿的构思(用 diff 表达「改写」), 被写进了引擎, 于是每一份
    deck 的封面都替 UltraX 讲了一遍它的故事。引擎不该有内容主张: 缺省不画,
    要画由 deck 自己写。`white-space: pre` 已经在主题里, 所以原样插入即可
    (与 title / kicker 一致, 不转义, 允许作者放 span)。
    """
    text = str(cfg.get("deco", "") or "").strip("\n")
    if not text:
        return ""
    return '  <div class="title-deco" aria-hidden="true">' + text + "</div>"


def title_slide(cfg: dict) -> str:
    out = ['<section class="slide title active" data-title="Title">']
    deco = title_deco(cfg)
    if deco:
        out.append(deco)
    if cfg.get("kicker"):
        out.append(f'  <div class="kicker">{cfg["kicker"]}</div>')
    out.append(f'  <h1>{cfg["title"]}</h1>')
    if cfg.get("subtitle"):
        out.append(f'  <div class="subtitle">{cfg["subtitle"]}</div>')
    if cfg.get("author"):
        out.append(f'  <div class="author">{cfg["author"]}</div>')
    if cfg.get("notes"):
        out.append(f'  <aside class="notes">{cfg["notes"]}</aside>')
    out.append("</section>")
    return "\n".join(out)


# ---------------------------------------------------------------------------
# vendored assets — inlined so the single file renders offline
# ---------------------------------------------------------------------------
def inline_katex_css() -> str:
    """KaTeX CSS with every .woff2 face embedded as a base64 data: URL.

    Keeps the exported single .html fully offline: no relative font fetches.
    We drop the .woff / .ttf fallback sources (every target browser supports
    woff2) so the payload is only the ~20 woff2 faces (~460KB base64).
    """
    css = read(asset("katex.css"))
    if not css:
        print("WARNING: katex.min.css missing (neither node_modules nor vendor/)"
              " — math will not render")
        return ""
    fonts_dir = asset("katex.fonts")

    def embed(m):
        fp = fonts_dir / f"{m.group(1)}.woff2"
        if not fp.exists():
            return m.group(0)
        b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
        return f"url(data:font/woff2;base64,{b64})"

    css = re.sub(r"url\(fonts/([A-Za-z0-9_.-]+)\.woff2\)", embed, css)
    css = re.sub(r",\s*url\(fonts/[^)]+\.(?:woff|ttf)\)\s*format\(\"[^\"]+\"\)", "", css)
    return css


def inline_hljs_css() -> str:
    """github-dark as the global default; github (light) scoped to the light
    themes via native CSS nesting so code reads on every theme."""
    dark = read(asset("hljs.dark"))
    light = read(asset("hljs.light"))
    if not dark:
        print("WARNING: highlight.js github-dark.min.css missing — code theme absent")
    out = ["/* ---- highlight.js: github-dark (default) ---- */", dark]
    if light:
        out.append("/* ---- highlight.js: github (light themes override) ---- */")
        out.append('html[data-theme="thu"], html[data-theme="thu-ppt"], html[data-theme="minimal"] {\n' + light + "\n}")
    return "\n".join(out)


def vendor_js() -> str:
    """The third-party JS block, emitted as classic (non-module) script tags so
    the globals exist before the deck.js ES module runs its render pass.

    Preferred shape: ONE Vite bundle (dist/deps.js) that imports katex /
    highlight.js / mermaid from npm and assigns the three globals itself.
    Fallback shape: the three vendor/ blobs, for a python-only machine.
    """
    bundle = read(asset("deps.js"))
    if bundle:
        # Label it honestly: it came from Vite bundling npm packages, which is a
        # third provenance, not the same as "a file copied out of node_modules".
        _asset_src["deps.js"] = "vite(npm)"
        return f'<script id="deck-deps">\n{bundle}\n</script>'

    katex = read(asset("katex.js"))
    hljs = read(asset("hljs.js"))
    mermaid = read(asset("mermaid.js"))
    for name, blob in (("katex.min.js", katex), ("highlight.min.js", hljs),
                       ("mermaid.min.js", mermaid)):
        if not blob:
            print(f"WARNING: {name} missing (no dist/deps.js, no node_modules, no vendor/)")
    return "\n".join([
        f'<script id="deck-vendor-katex">\n{katex}\n</script>',
        f'<script id="deck-vendor-hljs">\n{hljs}\n</script>',
        f'<script id="deck-vendor-mermaid">\n{mermaid}\n</script>',
    ])


# ---------------------------------------------------------------------------
# CITE EVIDENCE — in-text citations backed by the actual PDF page
# ---------------------------------------------------------------------------
# Authoring, on any element (typically <span class="cite">):
#   data-cite-src="zhaoUltraX2026.pdf#page=9"                whole page
#   data-cite-src="zhaoUltraX2026.pdf#page=9&clip=5,62,90,24" region (% of page:
#                                                             left,top,width,height)
#   data-cite-img="notes/shots/table2.png"                    pre-made screenshot
# At build time each unique spec is rendered with pdftoppm (or the image file is
# read) and embedded as a data: URI in a JSON map; runtime/deck.js pops an
# evidence card on click. Renders are cached in <deck>/assets/cite-cache/ keyed
# by the spec, so unchanged citations never touch the PDF again.
CITE_DPI = 130          # text papers read fine at 130; keeps the payload sane
CITE_JPEG_Q = 72        # JPEG for PDF page renders: ~3-4x smaller than PNG, and
                        # scholarly pages (text on white) survive q72 untouched
_CITE_SPEC = re.compile(r'data-cite-(src|img)="([^"]+)"')


def _cite_cache_key(kind: str, spec: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", f"{kind}__{spec}")[:150] + ".jpg"


def _render_pdf_page(pdf: Path, page: int, clip, out_png: Path) -> bool:
    """pdftoppm one page to JPEG; clip = (l,t,w,h) in % of the page or None."""
    if not shutil.which("pdftoppm"):
        print("WARNING: pdftoppm not found — data-cite-src evidence skipped")
        return False
    with tempfile.TemporaryDirectory() as td:
        prefix = Path(td) / "pg"
        # Always render the full page, then crop in PIL when a clip is given —
        # pdftoppm -x/-y need pixel coords which would require a pdfinfo round
        # trip; PIL-crop is simpler and degrades to the full page when absent.
        cmd = ["pdftoppm", "-jpeg", "-jpegopt", f"quality={CITE_JPEG_Q}",
               "-r", str(CITE_DPI), "-f", str(page), "-l", str(page),
               str(pdf), str(prefix)]
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=120)
        except Exception as e:
            print(f"WARNING: pdftoppm failed on {pdf.name} p{page}: {e}")
            return False
        outs = sorted(Path(td).glob("pg*.jpg"))
        if not outs:
            print(f"WARNING: pdftoppm produced no output for {pdf.name} p{page}")
            return False
        img_path = outs[0]
        if clip:
            try:
                from PIL import Image  # optional; graceful fallback to full page
                im = Image.open(img_path)
                l, t, w, h = clip
                px = (round(im.width * l / 100), round(im.height * t / 100),
                      round(im.width * (l + w) / 100), round(im.height * (t + h) / 100))
                im.crop(px).save(img_path, quality=CITE_JPEG_Q)
            except ImportError:
                print(f"note: PIL absent — {pdf.name} p{page} embedded uncropped")
            except Exception as e:
                print(f"WARNING: clip failed on {pdf.name} p{page}: {e} — full page used")
        out_png.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(img_path, out_png)
    return True


def _parse_cite_src(spec: str):
    """'file.pdf#page=9&clip=5,62,90,24' -> (file, page, clip|None) or None."""
    m = re.match(r"^([^#]+\.pdf)#page=(\d+)(?:&clip=([\d.]+,[\d.]+,[\d.]+,[\d.]+))?$",
                 spec.strip())
    if not m:
        return None
    clip = tuple(float(x) for x in m.group(3).split(",")) if m.group(3) else None
    return m.group(1), int(m.group(2)), clip


def cite_evidence_map(deck_dir: Path, cfg: dict, body_html: str) -> str:
    """Scan the assembled body for cite specs; return a JSON map spec->dataURI.

    Empty string when the deck uses no cite evidence (keeps legacy builds
    byte-identical). Missing PDFs/images warn and are skipped — a broken spec
    must never fail the whole build the night before a talk.
    """
    specs = set(_CITE_SPEC.findall(body_html))
    if not specs:
        return ""
    pdf_dirs = [deck_dir / "assets"]
    if cfg.get("_cite_pdf_dir"):
        pdf_dirs.append((deck_dir / cfg["_cite_pdf_dir"]).resolve())
    cache = deck_dir / "assets" / "cite-cache"
    out = {}
    for kind, spec in sorted(specs):
        key = f"{kind}:{spec}"
        if kind == "img":
            f = deck_dir / spec
            if not f.exists():
                print(f"WARNING: data-cite-img {spec} not found — skipped")
                continue
            mime = "image/jpeg" if f.suffix.lower() in (".jpg", ".jpeg") else "image/png"
            out[key] = (f"data:{mime};base64,"
                        + base64.b64encode(f.read_bytes()).decode("ascii"))
            print(f"cite evidence (img): {spec}")
            continue
        parsed = _parse_cite_src(spec)
        if not parsed:
            print(f"WARNING: malformed data-cite-src {spec!r} "
                  "(want file.pdf#page=N[&clip=l,t,w,h]) — skipped")
            continue
        name, page, clip = parsed
        pdf = next((d / name for d in pdf_dirs if (d / name).exists()), None)
        img = cache / _cite_cache_key(kind, spec)
        if pdf is None:
            # 没有原 PDF（CI / 另一台机器）但 cite-cache 里有本机渲染好的截图
            # → 照样内嵌；cites.lock.json 负责在无 PDF 时给出 spec。
            if img.exists():
                out[key] = ("data:image/jpeg;base64,"
                            + base64.b64encode(img.read_bytes()).decode("ascii"))
                print(f"cite evidence (cache): {name} p{page}"
                      + (f" clip={clip}" if clip else "")
                      + f"  [{img.stat().st_size // 1024}KB]")
                continue
            print(f"WARNING: {name} not in {[str(d) for d in pdf_dirs]} (no cite-cache either) — skipped")
            continue
        if not img.exists() and not _render_pdf_page(pdf, page, clip, img):
            continue
        out[key] = ("data:image/jpeg;base64,"
                    + base64.b64encode(img.read_bytes()).decode("ascii"))
        print(f"cite evidence (pdf): {name} p{page}"
              + (f" clip={clip}" if clip else "")
              + f"  [{img.stat().st_size // 1024}KB]")
    if not out:
        return ""
    print(f"cite evidence: {len(out)}/{len(specs)} spec(s) embedded")
    return json.dumps(out, ensure_ascii=False)


# ---------------------------------------------------------------------------
# PAPER FIGURES — crop a region of a PDF straight into an <img> at build time
# ---------------------------------------------------------------------------
# Authoring:  <img data-paper-src="paper.pdf#page=3&clip=5,30,90,40" alt="…">
# (clip optional = whole page; the PDF is looked up like data-cite-src: assets/
# first, then deck.toml [cite] pdf_dir). build.py renders/crops with the same
# pdftoppm+PIL path and cache as cite evidence and writes the data: URI into
# src=; runtime image-card / laser zoom work on it like on any other <img>.
# This is what "把论文原图裁进页面" means in best-practices — no external
# screenshot tooling, no manual crop rectangles.
_PAPER_IMG = re.compile(r'<img\b[^>]*?\bdata-paper-src="([^"]+)"[^>]*>', re.S)


def paper_figures(deck_dir: Path, cfg: dict, body_list):
    pdf_dirs = [deck_dir / "assets"]
    if cfg.get("_cite_pdf_dir"):
        pdf_dirs.append((deck_dir / cfg["_cite_pdf_dir"]).resolve())
    cache = deck_dir / "assets" / "cite-cache"
    done = {}

    def repl_tag(m):
        tag, spec = m.group(0), m.group(1)
        parsed = _parse_cite_src(spec)
        if not parsed:
            print(f"WARNING: malformed data-paper-src {spec!r} "
                  "(want file.pdf#page=N[&clip=l,t,w,h]) — skipped")
            return tag
        name, page, clip = parsed
        pdf = next((d / name for d in pdf_dirs if (d / name).exists()), None)
        if pdf is None:
            print(f"WARNING: data-paper-src {name} not in {[str(d) for d in pdf_dirs]} — skipped")
            return tag
        if spec not in done:
            img = cache / _cite_cache_key("paper", spec)
            if not img.exists() and not _render_pdf_page(pdf, page, clip, img):
                done[spec] = None
            else:
                done[spec] = ("data:image/jpeg;base64,"
                              + base64.b64encode(img.read_bytes()).decode("ascii"))
                print(f"paper figure (pdf): {name} p{page}"
                      + (f" clip={clip}" if clip else "")
                      + f"  [{img.stat().st_size // 1024}KB]")
        uri = done[spec]
        if not uri:
            return tag
        if re.search(r'\bsrc\s*=\s*"[^"]*"', tag):
            return re.sub(r'(\bsrc\s*=\s*")[^"]*(")',
                          lambda mm: mm.group(1) + uri + mm.group(2), tag, count=1)
        return tag.replace("<img", '<img src="' + uri + '"', 1)

    out = [_PAPER_IMG.sub(repl_tag, b) for b in body_list]
    return out


# ---------------------------------------------------------------------------
# DECK PLUGIN REGISTRY — one catalog, two hosts
# ---------------------------------------------------------------------------
# Deck does NOT own a second store. It reads the same project `plugins/catalog.json`
# that Board's Plugins page installs and updates, then consumes only the surfaces
# a plugin explicitly declares under `provides.deck`:
#
#   "provides": { "deck": {
#       "themes":    [{"id","title","summary","css"}],
#       "templates": [{"id","title","description","html"}],
#       "blocks":    [{"id","title","description","html"}],
#       "storage":   {...}, "events": {...}
#   }}
#
# Paths are relative to that plugin's manifest directory. Themes are inlined at
# build time; templates/blocks are passed to the Studio as HTML strings, so the
# output stays one offline file. Network discovery/installation belongs to the
# Board store; build.py never fetches a URL.
PLUGIN_SCHEMA = 1


def _read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"WARNING: cannot read plugin manifest {path}: {exc}")
        return None


def _manifest_base(manifest_path: Path) -> Path:
    return manifest_path.parent


def _collect_manifest(manifest_path: Path, source: str):
    data = _read_json(manifest_path)
    if not isinstance(data, dict):
        return None
    if data.get("schema_version") != PLUGIN_SCHEMA:
        print(f"WARNING: {manifest_path} schema_version != {PLUGIN_SCHEMA}; skipped")
        return None
    deck = (data.get("provides") or {}).get("deck")
    if not isinstance(deck, dict):
        return None
    return {
        "id": data.get("id") or manifest_path.parent.name,
        "title": data.get("title") or data.get("id") or manifest_path.parent.name,
        "kind": data.get("kind") or "tool",
        "source": source,
        "base": _manifest_base(manifest_path),
        "deck": deck,
    }


def _find_project_root(deck_dir: Path):
    for root in (deck_dir, *deck_dir.parents):
        if (root / "plugins" / "catalog.json").is_file():
            return root
    return None


def discover_deck_plugins(deck_dir: Path) -> dict:
    """Return the installed deck surfaces, deduplicated by plugin id.

    The engine's own manifest is always first, so a project catalog entry for
    `deck` does not hide the built-in themes/templates. A catalog plugin that is
    not installed (path missing) is reported but does not fail the build: a deck
    must still build on a machine that has only the engine.
    """
    manifests = []
    engine_manifest = _collect_manifest(ENGINE / "longcarve-plugin.json", "builtin")
    if engine_manifest:
        manifests.append(engine_manifest)
    project_root = _find_project_root(deck_dir)
    if project_root:
        catalog_path = project_root / "plugins" / "catalog.json"
        catalog = _read_json(catalog_path) or {}
        for entry in catalog.get("plugins", []):
            if not isinstance(entry, dict):
                continue
            rel = str(entry.get("path") or "").strip()
            if not rel:
                continue
            plugin_dir = (project_root / rel).resolve()
            if not plugin_dir.is_dir():
                continue
            manifest_path = plugin_dir / "longcarve-plugin.json"
            if not manifest_path.is_file():
                continue
            item = _collect_manifest(manifest_path, "catalog")
            if item:
                # carry provenance from the catalog, not from the manifest (one identity)
                item["repository"] = entry.get("repository") or ""
                item["revision"] = entry.get("revision") or ""
                manifests.append(item)
    # dedupe by id, first wins (builtin before catalog)
    seen_plugins = set()
    uniq = []
    for m in manifests:
        if m["id"] in seen_plugins:
            continue
        seen_plugins.add(m["id"])
        uniq.append(m)

    out = {"schema": PLUGIN_SCHEMA, "root": str(project_root or ""),
           "plugins": [], "themes": [], "templates": [], "blocks": [],
           "css": [], "warnings": []}
    seen_themes, seen_templates, seen_blocks = set(), set(), set()
    for m in uniq:
        deck = m["deck"]
        entry = {"id": m["id"], "title": m["title"], "kind": m["kind"],
                 "source": m["source"]}
        if m.get("repository"):
            entry["repository"] = m["repository"]
        if m.get("revision"):
            entry["revision"] = m["revision"]
        out["plugins"].append(entry)
        for theme in deck.get("themes", []) or []:
            if not isinstance(theme, dict):
                continue
            tid = str(theme.get("id") or "").strip()
            rel = str(theme.get("css") or "").strip()
            if not tid or tid in seen_themes:
                continue
            css_path = (m["base"] / rel).resolve()
            if not rel or not css_path.is_file():
                out["warnings"].append(f"{m['id']}: theme {tid} css missing: {rel}")
                continue
            seen_themes.add(tid)
            out["themes"].append({
                "id": tid,
                "title": theme.get("title") or tid,
                "summary": theme.get("summary") or "",
                "plugin": m["id"],
                "css_path": str(css_path),
            })
            # Built-in runtime themes are already in alt_css; only plugin-owned
            # stylesheets need an extra inline block.
            if not css_path.is_relative_to(RUNTIME):
                out["css"].append(f"/* ---- plugin {m['id']} · theme {tid} ---- */\n"
                                  + read(css_path))
        for key, bucket, seen in (("templates", out["templates"], seen_templates),
                                  ("blocks", out["blocks"], seen_blocks)):
            for item in deck.get(key, []) or []:
                if not isinstance(item, dict):
                    continue
                iid = str(item.get("id") or "").strip()
                rel = str(item.get("html") or "").strip()
                if not iid or iid in seen:
                    continue
                html_path = (m["base"] / rel).resolve()
                if not rel or not html_path.is_file():
                    out["warnings"].append(f"{m['id']}: {key} {iid} html missing: {rel}")
                    continue
                seen.add(iid)
                bucket.append({
                    "id": iid,
                    "title": item.get("title") or iid,
                    "description": item.get("description") or "",
                    "plugin": m["id"],
                    "html": read(html_path),
                })
    for w in out["warnings"]:
        print("WARNING: deck plugin: " + w)
    return out


# ---------------------------------------------------------------------------
# build
# ---------------------------------------------------------------------------
def build(deck_dir: Path, *, pages_url: str | None = None, release: str | None = None) -> int:
    cfg = load_config(deck_dir)
    deck_id = cfg["id"]

    css = read(RUNTIME / "theme.css")
    # A literal "</script" anywhere in an inlined module would close its
    # <script> element early and spill the rest of the JS into the DOM as
    # body text.  "<\/script" is the same token inside JS strings/regexes.
    def inline_js(text: str) -> str:
        return text.replace("</script", "<\\/script").replace("<script", "\\x3cscript")
    js = inline_js(read(RUNTIME / "deck.js"))
    editor = inline_js(read(RUNTIME / "editor.js"))
    studio = inline_js(read(RUNTIME / "studio.js"))
    # LCDemo must be a CLASSIC script inlined BEFORE the sections: slide-local
    # <script> blocks run at parse time, long before the deferred runtime modules,
    # so a demo's LCDemo(...) call has to find the component already defined.
    demo = read(RUNTIME / "demo.js")
    for name, blob in (("theme.css", css), ("deck.js", js), ("editor.js", editor),
                       ("studio.js", studio), ("demo.js", demo)):
        if not blob:
            print(f"WARNING: runtime/{name} missing")

    alt_themes = sorted(RUNTIME.glob("theme-*.css"))
    alt_css = "\n".join(f"/* ---- {p.name} ---- */\n" + read(p) for p in alt_themes)
    for p in alt_themes:
        print(f"inlined alt theme: {p.name}")
    if not alt_themes:
        print("note: no runtime/theme-*.css alt themes present")

    # Deck surfaces published by installed plugins in the SAME catalog Board uses.
    # This is the only plugin discovery path; there is no second store.
    deck_plugins = discover_deck_plugins(deck_dir)
    plugin_css = "\n".join(deck_plugins["css"])
    plugin_registry = json.dumps(deck_plugins, ensure_ascii=False).replace("</", "<\\/")
    if deck_plugins["plugins"]:
        print("deck plugins: " + ", ".join(
            f"{p['id']}({p['source']})" for p in deck_plugins["plugins"]))
        print(f"  {len(deck_plugins['themes'])} theme(s), "
              f"{len(deck_plugins['templates'])} template(s), "
              f"{len(deck_plugins['blocks'])} block(s)")

    extra_sheets = sorted(RUNTIME.glob("x-*.css"))
    extra_css = "\n".join(f"/* ---- {p.name} ---- */\n" + read(p) for p in extra_sheets)
    for p in extra_sheets:
        print(f"inlined extra css: {p.name}")

    print_css = read(RUNTIME / "print.css")
    if not print_css:
        print("WARNING: runtime/print.css missing — File→Print will not paginate cleanly")

    # deck.title_section = "cover.html" — optional hand-authored title slide
    # (used by fixed-stage replica themes: the auto-generated title slide has a
    # fixed shape, while a stage cover needs the same .stage-frame wrapper as
    # every other slide). The named file replaces the generated title slide and
    # is skipped by the sections/*.html glob if it happens to live there.
    title_file = None
    if cfg.get("title_section"):
        cand = (deck_dir / cfg["title_section"]).resolve()
        if cand.is_file() and deck_dir in cand.parents:
            title_file = cand
        else:
            print(f"WARNING: deck.title_section {cfg['title_section']!r} not found — using generated title slide")
    if title_file:
        body = [f"<!-- {title_file.name} (title section) -->\n" + read(title_file)]
        print(f"inlined title section: {title_file.relative_to(deck_dir)}")
    else:
        body = [title_slide(cfg)]
    fragments = sorted((deck_dir / "sections").glob("*.html"))
    if title_file:
        fragments = [f for f in fragments if f.resolve() != title_file]
    for f in fragments:
        body.append(f"<!-- {f.name} -->\n" + read(f))
        print(f"inlined section: sections/{f.name}")
    if not fragments:
        print(f"note: no sections/*.html under {deck_dir} — building the title slide only")

    # Cite evidence 2.0 — resolve authors' low-burden写法 into canonical specs:
    #   data-cite-key="k"    → cites.toml [k] (pdf+q / pdf+page / img)
    #   data-cite-q="…" data-cite-pdf="x.pdf"  → search the sentence now
    #   class="cite" whose text equals a registry label → auto-bound
    # Resolution happens here so the deck source stays clean and the built file
    # only carries ready-to-render data-cite-src/img specs.
    registry = cite_find.load_registry(deck_dir)
    pdf_dirs = [deck_dir / "assets"]
    if cfg.get("_cite_pdf_dir"):
        pdf_dirs.append((deck_dir / cfg["_cite_pdf_dir"]).resolve())
    if registry or any(("data-cite-key=" in b or "data-cite-q=" in b) for b in body):
        agg = {"resolved": 0, "labelled": 0, "errors": []}
        new_body = []
        for b in body:
            nb, st = cite_find.expand_cites_html(b, registry, pdf_dirs, deck_dir)
            new_body.append(nb)
            agg["resolved"] += st["resolved"]
            agg["labelled"] += st["labelled"]
            agg["errors"] += st["errors"]
        body = new_body
        if agg["resolved"]:
            print(f"cites: resolved {agg['resolved']} cite(s) from cites.toml / data-cite-q"
                  + (f" ({agg['labelled']} auto-bound by label)" if agg["labelled"] else ""))
        for err in agg["errors"]:
            print(f"WARNING: cite: {err}")

    body = paper_figures(deck_dir, cfg, body)

    # deck.inline_assets = true — embed local <img src="assets/..."> references as
    # data: URIs so the built index.html is one portable file (double-click,
    # email, upload). Off by default: a longcarve deck is normally a folder
    # (index.html + assets/, see top of this file), and a logo shown on every
    # slide would be duplicated on every slide when inlined.
    if cfg.get("inline_assets"):
        blob_cache: dict[str, str] = {}
        ref_count = 0

        def _data_uri(rel: str) -> str:
            nonlocal ref_count
            p = (deck_dir / rel).resolve()
            if deck_dir not in p.parents or not p.is_file():
                print(f"WARNING: inline_assets: {rel} not found — left as-is")
                return rel
            if rel not in blob_cache:
                mime = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
                blob_cache[rel] = ("data:" + mime + ";base64,"
                                   + base64.b64encode(p.read_bytes()).decode("ascii"))
            ref_count += 1
            return blob_cache[rel]

        img_re = re.compile(r'(<img\b[^>]*?\bsrc=)(["\'])(assets/[^"\']+)\2')
        body = [img_re.sub(lambda m: m.group(1) + m.group(2) + _data_uri(m.group(3)) + m.group(2), b)
                for b in body]
        print(f"inlined {ref_count} asset reference(s) from {len(blob_cache)} file(s)")

    # Bake serve.py's edits.json so a fresh browser profile (and the headless
    # PDF/PNG export, which can never see localStorage) shows the same edits.
    baked = ""
    ef = deck_dir / "edits.json"
    if ef.exists():
        try:
            baked = json.dumps(json.loads(ef.read_text(encoding="utf-8")), ensure_ascii=False)
            print(f"baked edits.json ({len(baked):,} chars)")
        except Exception as e:
            print(f"WARNING: {ef} is not valid JSON, not baked: {e}")

    katex_css, hljs_css = inline_katex_css(), inline_hljs_css()
    deps_block = vendor_js()
    doc_title = cfg.get("doc_title") or re.sub(r"<[^>]+>", "", cfg["title"]).strip()
    theme_attr = f' data-theme="{cfg["theme"]}"' if cfg.get("theme") else ""
    # non-default fragment behavior only: keeps legacy builds byte-identical
    frag_attr = (f' data-fragments="{cfg["_fragments"]}"'
                 if cfg.get("_fragments", "steps") != "steps" else "")
    baked_tag = (f'<script type="application/json" id="deck-baked-edits">{baked}</script>'
                 if baked else "")
    cite_json = cite_evidence_map(deck_dir, cfg, "\n".join(body))
    cite_tag = (f'<script type="application/json" id="deck-cite-evidence">{cite_json}</script>'
                if cite_json else "")

    # release metadata: stamped on every build so a single-file index.html knows
    # who it is and when it was made. With deck.pages_url (or --pages-url) set,
    # deck.js checks <pages_url>latest.json on open and switches to the online
    # copy when that copy is newer than this file (see runtime/deck.js §18).
    rel_url = (pages_url or cfg.get("pages_url") or "").strip()
    rel_stamp = (release or os.environ.get("DECK_RELEASE")
                 or datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    release_info = {
        "deck": deck_id,
        "title": doc_title,
        "release": rel_stamp,
        "slides": sum(b.count("<section") for b in body),
        "pages_url": rel_url,
    }
    release_tag = ('<script type="application/json" id="deck-release">'
                   + json.dumps(release_info, ensure_ascii=False) + "</script>")
    print(f"release: {rel_stamp}" + (f"  pages_url: {rel_url}" if rel_url else ""))

    html = f"""<!DOCTYPE html>
<html lang="zh"{theme_attr}{frag_attr} data-deck-id="{deck_id}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{doc_title}</title>
<style>
{css}
</style>
<style id="deck-alt-themes">
{alt_css}
</style>
<style id="deck-extra-css">
{extra_css}
</style>
<style id="deck-plugin-themes">
{plugin_css}
</style>
<style id="deck-katex-css">
{katex_css}
</style>
<style id="deck-hljs-css">
{hljs_css}
</style>
<style id="deck-print-css">
{print_css}
</style>
</head>
<body>
<script id="deck-demo-state">
{demo}
</script>
{chr(10).join(body)}
{baked_tag}
{cite_tag}
{release_tag}
<script type="application/json" id="deck-plugin-registry">{plugin_registry}</script>
{deps_block}
<script type="module" id="deck-editor">
{editor}
{studio}
</script>
<script type="module" id="deck-runtime">
{js}
</script>
</body>
</html>
"""
    out = deck_dir / "index.html"
    out.write_text(html, encoding="utf-8")
    # Count the real <section class="slide …"> elements, not the section files:
    # one file usually holds several slides, and an off-by-N here has previously
    # made a truncated build look complete. Count over `body` only — the inlined
    # runtime JS also contains "<section class=\"slide\"" inside its templates.
    n_slides = len(re.findall(r'<section[^>]*\bclass="[^"]*\bslide\b',
                              "\n".join(body)))
    print(f"\nBuilt {out}  ({len(html):,} bytes, {n_slides} slides from "
          f"{len(body) - 1} section file(s) + title, deck.id={deck_id})")
    npm_used = sorted(k for k, v in _asset_src.items() if v == "npm")
    vite_used = sorted(k for k, v in _asset_src.items() if v == "vite(npm)")
    ven_used = sorted(k for k, v in _asset_src.items() if v == "vendor")
    if vite_used:
        print(f"third-party from vite bundle: {', '.join(vite_used)}")
    if deck_plugins["plugins"]:
        print("deck plugin surfaces: "
              + ", ".join(p["id"] for p in deck_plugins["plugins"]))
    print(f"third-party from npm: {', '.join(npm_used) or '(none)'}")
    print(f"third-party from vendor/: {', '.join(ven_used) or '(none)'}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--deck", default=None, metavar="DIR",
                    help="deck directory holding deck.toml + sections/ + assets/ "
                         "(default: ./example next to this script)")
    ap.add_argument("--pages-url", default=None, metavar="URL",
                    help="base URL of this deck's GitHub Pages copy (overrides deck.pages_url); "
                         "enables the online-newer-release check in the built HTML")
    ap.add_argument("--release", default=None, metavar="STAMP",
                    help="release stamp (default: $DECK_RELEASE or current UTC time, YYYYMMDDTHHMMSSZ)")
    a = ap.parse_args()
    deck_dir = Path(a.deck).resolve() if a.deck else (ENGINE / "example")
    if not deck_dir.is_dir():
        print(f"ERROR: --deck {deck_dir} is not a directory")
        return 2
    return build(deck_dir, pages_url=a.pages_url, release=a.release)


if __name__ == "__main__":
    sys.exit(main())
