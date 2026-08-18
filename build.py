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
import json
import re
import sys
import tomllib

ENGINE = Path(__file__).resolve().parent
RUNTIME = ENGINE / "runtime"
VENDOR = ENGINE / "vendor"
NODE = ENGINE / "node_modules"
DIST = ENGINE / "dist"          # Vite output: dist/deps.js (see vite.config.js)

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
notes = ""                # opening speaker notes (audience never sees these)
theme = ""                # "" | thu | thu-dark | minimal
doc_title = ""            # browser tab title; defaults to a tag-stripped `title`
"""


def load_config(deck_dir: Path) -> dict:
    f = deck_dir / "deck.toml"
    if not f.exists():
        print(f"ERROR: {f} missing. Minimal template:\n\n{DECK_TOML_TEMPLATE}")
        raise SystemExit(2)
    cfg = tomllib.loads(f.read_text(encoding="utf-8")).get("deck", {})
    for key in ("id", "title"):
        if not str(cfg.get(key, "")).strip():
            print(f"ERROR: {f} is missing required key deck.{key}")
            raise SystemExit(2)
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cfg["id"]):
        print(f"ERROR: deck.id must match [A-Za-z0-9._-]+ (got {cfg['id']!r})")
        raise SystemExit(2)
    if cfg.get("theme") and cfg["theme"] not in ("thu", "thu-dark", "minimal"):
        print(f"WARNING: unknown deck.theme {cfg['theme']!r}; expect one of thu/thu-dark/minimal")
    return cfg


def title_slide(cfg: dict) -> str:
    out = ['<section class="slide title active" data-title="Title">']
    if cfg.get("kicker"):
        out.append(f'  <div class="kicker">{cfg["kicker"]}</div>')
    out.append(f'  <h1>{cfg["title"]}</h1>')
    if cfg.get("subtitle"):
        out.append(f'  <div class="subtitle">{cfg["subtitle"]}</div>')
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
        out.append('html[data-theme="thu"], html[data-theme="minimal"] {\n' + light + "\n}")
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
# build
# ---------------------------------------------------------------------------
def build(deck_dir: Path) -> int:
    cfg = load_config(deck_dir)
    deck_id = cfg["id"]

    css = read(RUNTIME / "theme.css")
    js = read(RUNTIME / "deck.js")
    editor = read(RUNTIME / "editor.js")
    for name, blob in (("theme.css", css), ("deck.js", js), ("editor.js", editor)):
        if not blob:
            print(f"WARNING: runtime/{name} missing")

    alt_themes = sorted(RUNTIME.glob("theme-*.css"))
    alt_css = "\n".join(f"/* ---- {p.name} ---- */\n" + read(p) for p in alt_themes)
    for p in alt_themes:
        print(f"inlined alt theme: {p.name}")
    if not alt_themes:
        print("note: no runtime/theme-*.css alt themes present")

    extra_sheets = sorted(RUNTIME.glob("x-*.css"))
    extra_css = "\n".join(f"/* ---- {p.name} ---- */\n" + read(p) for p in extra_sheets)
    for p in extra_sheets:
        print(f"inlined extra css: {p.name}")

    print_css = read(RUNTIME / "print.css")
    if not print_css:
        print("WARNING: runtime/print.css missing — File→Print will not paginate cleanly")

    body = [title_slide(cfg)]
    fragments = sorted((deck_dir / "sections").glob("*.html"))
    for f in fragments:
        body.append(f"<!-- {f.name} -->\n" + read(f))
        print(f"inlined section: sections/{f.name}")
    if not fragments:
        print(f"note: no sections/*.html under {deck_dir} — building the title slide only")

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
    baked_tag = (f'<script type="application/json" id="deck-baked-edits">{baked}</script>'
                 if baked else "")

    html = f"""<!DOCTYPE html>
<html lang="zh"{theme_attr} data-deck-id="{deck_id}">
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
{chr(10).join(body)}
{baked_tag}
{deps_block}
<script type="module" id="deck-editor">
{editor}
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
    print(f"third-party from npm: {', '.join(npm_used) or '(none)'}")
    print(f"third-party from vendor/: {', '.join(ven_used) or '(none)'}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--deck", default=None, metavar="DIR",
                    help="deck directory holding deck.toml + sections/ + assets/ "
                         "(default: ./example next to this script)")
    a = ap.parse_args()
    deck_dir = Path(a.deck).resolve() if a.deck else (ENGINE / "example")
    if not deck_dir.is_dir():
        print(f"ERROR: --deck {deck_dir} is not a directory")
        return 2
    return build(deck_dir)


if __name__ == "__main__":
    sys.exit(main())
