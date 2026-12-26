#!/usr/bin/env python3
"""Smoke-test the engine: build a deck, render it in headless Chromium, assert
that every inlined feature actually came out the other side.

    python3 qa_smoke.py                      # builds + checks example/
    python3 qa_smoke.py --deck talks/0818-x  # any deck

Why DOM-based: the failure mode we care about is "build.py forgot to inline X"
or "a runtime module threw at load and everything after it silently died". Both
are visible in the post-load DOM. This is NOT a layout check — overflow and
panel-overlap detection needs a real Playwright viewport and is still TODO.

Chromium comes from the Playwright cache; no npm/pip install needed.
"""
import argparse
import glob
import os
import re
import subprocess
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent

# Several caches can hold the browser: an explicit PLAYWRIGHT_BROWSERS_PATH (which
# may be set but EMPTY in some shells — treat that as unset), $HOME, and /root
# (this host's $HOME is a bind-mounted /yhome while playwright installed as root).
def cache_roots() -> list:
    roots = []
    env = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip()
    if env:
        roots.append(Path(env))
    roots += [Path.home() / ".cache" / "ms-playwright",
              Path("/root/.cache/ms-playwright")]
    seen, out = set(), []
    for r in roots:
        if str(r) not in seen:
            seen.add(str(r))
            out.append(r)
    return out


def find_chromium() -> Path:
    pats = ["chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
            "chromium-*/chrome-linux/chrome"]
    for root in cache_roots():
        for pat in pats:
            hits = sorted(glob.glob(str(root / pat)))
            if hits:
                return Path(hits[-1])
    print("ERROR: no Chromium under " + " / ".join(str(r) for r in cache_roots()) +
          ". Set PLAYWRIGHT_BROWSERS_PATH or install one (npx playwright install chromium).")
    raise SystemExit(3)


def checks(dom: str, src: str) -> list:
    """(name, ok) — feature checks are gated on the deck SOURCE actually using the
    feature, so this works as a per-talk gate too, not just on example/. A deck
    with no formulas should not fail "KaTeX rendered"; a deck WITH formulas that
    renders none is a genuine build/runtime failure."""
    out = []

    def gated(name, used, ok):
        if used:
            out.append((name, ok))
        else:
            out.append((name + " (skipped: unused)", True))

    gated("KaTeX rendered", re.search(r"\$\$?|\\\(|\\\[", src),
          'class="katex' in dom)
    gated("Mermaid -> svg", "mermaid" in src,
          bool(re.search(r'aria-roledescription="flowchart', dom))
          or bool(re.search(r'class="[^"]*mermaid[^"]*"[^>]*>\s*<svg', dom)))
    gated("highlight.js tokenized code", "<code" in src, "hljs-" in dom)
    gated("code line-stepping wired", "data-line-steps" in src,
          "cs-line" in dom or "hl-dim" in dom or "is-active" in dom)
    gated("fragments present", 'class="fragment' in src, 'class="fragment' in dom)
    gated("named layout preserved", "layout-" in src, "layout-" in dom)
    # Knob console: a declared knob must reach the DOM as --k-<name> + data-k-<name>,
    # and a data-knob-count container must have hidden its tail children. Without
    # this, a knob silently does nothing and the page looks "just fine" but static.
    gated("knobs applied (--k-* + data-k-*)", "data-knobs=" in src,
          "--k-" in dom and "data-k-" in dom)
    gated("knob-count trimmed children", "data-knob-count=" in src, "knob-hidden" in dom)

    # Unconditional: these must hold for any deck the engine builds.
    # The citation floor is counted on the SOURCE, not the DOM: the inlined runtime
    # modules also contain 'class="slide' inside their templates, so a DOM count
    # would be silently wrong.
    n_slides = len(re.findall(r'<section[^>]*\bclass="[^"]*\bslide\b', src))
    n_cites = src.count('class="cite')
    out += [
        ("deck identity on <html>", 'data-deck-id="' in dom),
        ("present chrome built", "deck-progress" in dom or "deck-counter" in dom),
        ("help overlay built", "deck-help" in dom),
        ("title slide active", bool(re.search(r'class="slide title active"', dom))),
        (f"citation floor ({n_cites} cites / {n_slides} slides)", n_cites >= n_slides),
    ]
    return out


def read_verdict(dom: str, el_id: str):
    """Pull the text of a verdict <pre> out of the dumped DOM.

    Takes the LAST match on purpose: build.py inlines the runtime sources, so a
    comment that mentions the tag would otherwise be matched instead of the real
    element (which is appended at the end of <body>).
    """
    found = re.findall(r'<pre id="%s"[^>]*>(.*?)</pre>' % re.escape(el_id), dom, re.S)
    return found[-1] if found else None


def render(chrome: Path, index: Path, query: str = "", window: str = "",
           budget: int = 9000) -> tuple:
    # A fixed --window-size matters for the layout audit: headless defaults to
    # 800x600, which is smaller than any real projector and would report
    # clipping that nobody will ever see.
    # The budget must outlast whatever the page waits for. The audit pass waits
    # for fonts and then polls until layout settles (deck.js: 8s ceiling), so a
    # flat 9s was too tight for a heavy deck — chrome dumped the DOM before the
    # verdict existed and the gate reported "audit reported" instead of a result.
    cmd = [str(chrome), "--no-sandbox", "--disable-gpu",
           "--virtual-time-budget=%d" % budget, "--dump-dom"]
    if window:
        cmd.append("--window-size=" + window)
    cmd.append(index.as_uri() + query)
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    return r.stdout, r.stderr


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--deck", default=str(ENGINE / "example"))
    ap.add_argument("--skip-build", action="store_true")
    ap.add_argument("--viewport", default="1600,900",
                    help="W,H used for the rendered-state layout audit")
    a = ap.parse_args()
    deck = Path(a.deck).resolve()

    if not a.skip_build:
        r = subprocess.run([sys.executable, str(ENGINE / "build.py"), "--deck", str(deck)],
                           capture_output=True, text=True)
        if r.returncode:
            print(r.stdout + r.stderr)
            return r.returncode
        print(r.stdout.strip().splitlines()[-1])

    index = deck / "index.html"
    if not index.exists():
        print(f"ERROR: {index} missing")
        return 2

    src = "\n".join(f.read_text(encoding="utf-8")
                    for f in sorted((deck / "sections").glob("*.html")))
    if not src.strip():
        print(f"ERROR: {deck}/sections/*.html is empty — nothing to check")
        return 2

    chrome = find_chromium()
    dom, err = render(chrome, index)
    if len(dom) < 1000:
        print("ERROR: Chromium produced no DOM.\n" + err[-2000:])
        return 2

    # Console errors from the page. Chromium's stderr is noisy with GPU/font/dbus
    # complaints that say nothing about our code, so filter to real JS failures.
    js_err = [ln for ln in err.splitlines()
              if re.search(r"Uncaught|ReferenceError|TypeError|SyntaxError", ln)]

    result = checks(dom, src)

    # Second pass with ?selftest=1: editor.js runs its own in-page suite for the
    # interaction-only behaviour (snapping / align / nudge / lock / knob console)
    # that --dump-dom cannot reach, and prints the verdict into #lcdeck-selftest.
    # Use the projector viewport (not headless 800x600): some geometry assertions
    # compare text/resize behaviour that depends on the stage fitting the viewport.
    # Retry with a growing virtual-time budget so the dump never races the async suite.
    st_dom = st_err = ""
    body = None
    for budget in (12000, 30000, 60000):
        st_dom, st_err = render(chrome, index, "?selftest=1", window=a.viewport,
                                budget=budget)
        body = read_verdict(st_dom, "lcdeck-selftest")
        if body is not None:
            break
    if body is None:
        result.append(("editor selftest reported", False))
    else:
        result.append(("editor selftest", body.lstrip().startswith("SELFTEST OK")))
        for ln in body.strip().splitlines()[1:]:
            print("      " + ln.strip())
    # Studio shell is built by studio.js only in edit mode; the dump above is
    # the cheapest place to verify it really mounted and its rails agree with
    # the document (thumbnails are clones, so they must not inflate the count).
    # --dump-dom embeds the bundled <script> source, which contains the very
    # template strings we are counting; strip scripts/styles before counting.
    visible = re.sub(r'<(script|style)\b.*?</\1>', '', st_dom, flags=re.S)
    result.append(("studio shell mounted", 'id="lc-studio"' in visible))
    thumbs = len(re.findall(r'class="lcs-thumb(?:\s|")', visible))
    slides_total = len(re.findall(r'<section[^>]*class="slide(?:\s|")', visible))
    result.append(("studio thumbs == real slides", thumbs > 0 and thumbs == slides_total - thumbs))
    result.append(("studio page knobs in inspector", len(re.findall(r'class="lcs-knob-row"', st_dom)) > 0))
    storage_modes = set(re.findall(r'<option value="(file|plugin-data|board-card)"', st_dom))
    result.append(("studio storage selector", 'id="lcs-storage"' in visible and storage_modes == {"file", "plugin-data", "board-card"}))
    js_err += [ln for ln in st_err.splitlines()
               if re.search(r"Uncaught|ReferenceError|TypeError|SyntaxError", ln)]

    # Third pass with ?audit=1 at a fixed viewport: deck.js measures the RENDERED
    # layout of every slide (clipped content / boxes escaping the stage /
    # sub-11px type) and prints the verdict into #lcdeck-audit. This is the one
    # check that looks at what the audience will actually see.
    # The audit only judges once layout has settled, and chrome dumps the DOM the
    # moment its virtual-time budget runs out — on a 15MB deck those two race, so
    # a missing / still-PENDING verdict is a harness timeout, NOT a layout defect.
    # Retry with a growing budget instead of reporting a failure we cannot back up.
    au_dom = au_err = ""
    body = None
    for budget in (25000, 45000, 90000):
        au_dom, au_err = render(chrome, index, "?audit=1", window=a.viewport,
                                budget=budget)
        body = read_verdict(au_dom, "lcdeck-audit")
        if body is not None and not body.strip().startswith("AUDIT PENDING"):
            break
        body = None
    if body is None:
        result.append((f"layout audit inconclusive (no verdict in 90s) @{a.viewport}",
                       False))
    else:
        ok = body.lstrip().startswith("AUDIT OK")
        result.append((f"layout audit @{a.viewport}", ok))
        if not ok:
            for ln in body.strip().splitlines()[1:]:
                print("      " + ln.strip())
    js_err += [ln for ln in au_err.splitlines()
               if re.search(r"Uncaught|ReferenceError|TypeError|SyntaxError", ln)]

    failed = [n for n, ok in result if not ok]
    for n, ok in result:
        print(("PASS  " if ok else "FAIL  ") + n)
    for ln in js_err:
        print("FAIL  console: " + ln.strip())

    if failed or js_err:
        print(f"\n{len(failed) + len(js_err)} problem(s).")
        return 1
    print(f"\nAll {len(result)} checks passed, no JS errors.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
