#!/usr/bin/env python3
"""Build a single self-contained deck/index.html from slide fragments.

Inlines theme.css + deck.js and each deck/sections/NN-*.html fragment in order,
prepends a generated title slide. Output opens on file:// with no fetch/CORS.
Images stay relative (<img src="assets/...">).
"""
from pathlib import Path
import sys
import base64
import re

DECK = Path(__file__).resolve().parent
RUNTIME = DECK / "runtime"
SECTIONS = DECK / "sections"
VENDOR = DECK / "vendor"
OUT = DECK / "index.html"

import glob
# Auto-discover fragments in sorted order so new sections (05-, 06-, …) are picked up.
FRAGMENTS = [Path(p).name for p in sorted(glob.glob(str(Path(__file__).resolve().parent / "sections" / "*.html")))]

TITLE_SLIDE = """<section class="slide title active" data-title="Title">
  <div class="kicker">An Introduction to Pretraining-Data Rephrasing</div>
  <h1>预训练数据改写 <span class="accent">·</span> 研究综览与 <span class="accent">RePro</span> 精读</h1>
  <div class="subtitle">Rephrasing &amp; Recycling the Web for LLM Pretraining — anchored on RePro (Yu &amp; Xiong, 2025 · CMU LTI · arXiv:2510.10681)</div>
  <aside class="notes">开场先用背景几页把"预训练数据改写"这一方向讲清楚；主线是把 RePro 一篇讲透，其余论文只在需要处引述。控制节奏，别在背景停留太久。</aside>
</section>"""


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8") if p.exists() else ""


def inline_katex_css() -> str:
    """KaTeX CSS with every .woff2 face embedded as a base64 data: URL.

    Keeps the exported single .html fully offline: no relative font fetches.
    We drop the .woff / .ttf fallback sources (every target browser supports
    woff2) so the payload is only the ~20 woff2 faces (~460KB base64).
    """
    css = read(VENDOR / "katex" / "katex.min.css")
    if not css:
        print("WARNING: vendor/katex/katex.min.css missing — math will not render")
        return ""
    fonts_dir = VENDOR / "katex" / "fonts"

    def embed(m):
        name = m.group(1)
        fp = fonts_dir / f"{name}.woff2"
        if not fp.exists():
            return m.group(0)
        b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
        return f"url(data:font/woff2;base64,{b64})"

    # 1) inline every woff2 reference as a data URL
    css = re.sub(r"url\(fonts/([A-Za-z0-9_.-]+)\.woff2\)", embed, css)
    # 2) strip the now-redundant woff / ttf fallbacks (avoid file:// 404s)
    css = re.sub(r",\s*url\(fonts/[^)]+\.(?:woff|ttf)\)\s*format\(\"[^\"]+\"\)", "", css)
    return css


def inline_hljs_css() -> str:
    """highlight.js themes: github-dark as the global default; github (light)
    scoped to the light themes ([data-theme=thu] / [data-theme=minimal]) via
    native CSS nesting so code blocks read on every theme."""
    dark = read(VENDOR / "hljs" / "github-dark.min.css")
    light = read(VENDOR / "hljs" / "github.min.css")
    if not dark:
        print("WARNING: vendor/hljs github-dark.min.css missing — code theme absent")
    out = ["/* ---- highlight.js: github-dark (default) ---- */", dark]
    if light:
        out.append("/* ---- highlight.js: github (light themes override) ---- */")
        out.append('html[data-theme="thu"], html[data-theme="minimal"] {\n'
                   + light + "\n}")
    return "\n".join(out)


def inline_print_css() -> str:
    """Print → PDF stylesheet (@media print): one slide per page, no chrome."""
    css = read(RUNTIME / "print.css")
    if not css:
        print("WARNING: runtime/print.css missing — File→Print will not paginate cleanly")
    return css


def vendor_js() -> str:
    """KaTeX + highlight.js as classic (non-module) scripts so they define the
    globals `katex` / `hljs` before the deck.js ES module runs its render pass."""
    katex = read(VENDOR / "katex" / "katex.min.js")
    hljs = read(VENDOR / "hljs" / "highlight.min.js")
    if not katex:
        print("WARNING: vendor/katex/katex.min.js missing")
    if not hljs:
        print("WARNING: vendor/hljs/highlight.min.js missing")
    return katex, hljs


def vendor_mermaid_js() -> str:
    """Mermaid (UMD, ~3.4MB) as a classic <script> so `window.mermaid` exists
    before the deck.js ES module runs its enhance pass. The build sets
    globalThis.mermaid, so a plain inline <script> is enough. Fully offline:
    no CDN fetch at runtime, so file:// and any exported standalone .html render
    diagrams without a network. Guard: empty string if the vendored file is
    absent (deck still builds; ```mermaid blocks just stay as text)."""
    js = read(VENDOR / "mermaid" / "mermaid.min.js")
    if not js:
        print("WARNING: vendor/mermaid/mermaid.min.js missing — diagrams will not render")
    return js


def main() -> int:
    css = read(RUNTIME / "theme.css")           # base theme (always present)
    js = read(RUNTIME / "deck.js")
    editor = read(RUNTIME / "editor.js")        # in-browser edit mode ('e' to toggle)
    if not css:
        print("WARNING: runtime/theme.css missing")
    if not js:
        print("WARNING: runtime/deck.js missing")
    if not editor:
        print("WARNING: runtime/editor.js missing")

    # Inline EVERY alternate theme-*.css fragment (theme-thu.css, theme-minimal.css, …).
    # Each may be owned by a different agent; we simply include whatever is present.
    alt_themes = sorted(p for p in RUNTIME.glob("theme-*.css"))
    alt_css_blocks = []
    for p in alt_themes:
        alt_css_blocks.append(f"/* ---- {p.name} ---- */\n" + read(p))
        print(f"inlined alt theme: {p.name}")
    if not alt_themes:
        print("note: no runtime/theme-*.css alt themes present")
    alt_css = "\n".join(alt_css_blocks)

    # Inline every extra feature stylesheet runtime/x-*.css (drawing, layouts,
    # code-stepping, …). Each is owned by a different agent; drop-in, no build edit.
    extra_sheets = sorted(p for p in RUNTIME.glob("x-*.css"))
    extra_css = "\n".join(f"/* ---- {p.name} ---- */\n" + read(p) for p in extra_sheets)
    for p in extra_sheets:
        print(f"inlined extra css: {p.name}")

    body = [TITLE_SLIDE]
    for name in FRAGMENTS:
        f = SECTIONS / name
        if f.exists():
            body.append(f"<!-- {name} -->\n" + read(f))
            print(f"inlined section: {name}")
        else:
            print(f"WARNING: missing fragment, skipped: sections/{name}")

    # Vendored math (KaTeX) + code highlighting (highlight.js), fully inlined so
    # the single index.html — and any exported standalone .html — render offline.
    katex_css = inline_katex_css()
    hljs_css = inline_hljs_css()
    print_css = inline_print_css()
    katex_js, hljs_js = vendor_js()
    mermaid_js = vendor_mermaid_js()
    print(f"inlined KaTeX css+fonts: {len(katex_css):,} chars; hljs css: {len(hljs_css):,} chars")
    print(f"inlined KaTeX js: {len(katex_js):,} chars; hljs js: {len(hljs_js):,} chars")
    print(f"inlined Mermaid js: {len(mermaid_js):,} chars")

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RePro Deck</title>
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
<script id="deck-vendor-katex">
{katex_js}
</script>
<script id="deck-vendor-hljs">
{hljs_js}
</script>
<script id="deck-vendor-mermaid">
{mermaid_js}
</script>
<script type="module" id="deck-editor">
{editor}
</script>
<script type="module" id="deck-runtime">
{js}
</script>
</body>
</html>
"""
    OUT.write_text(html, encoding="utf-8")
    print(f"\nBuilt {OUT}  ({len(html):,} bytes, {len(body)} slides+title)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
