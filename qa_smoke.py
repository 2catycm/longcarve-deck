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


def checks(dom: str) -> list:
    """(name, ok) — each one maps to a specific thing build.py must have inlined."""
    return [
        ("KaTeX rendered (>=2 formulas)", dom.count('class="katex') >= 2),
        ("Mermaid -> svg", bool(re.search(r'aria-roledescription="flowchart', dom))
                           or bool(re.search(r'class="[^"]*mermaid[^"]*"[^>]*>\s*<svg', dom))),
        ("highlight.js tokenized code", "hljs-" in dom),
        ("code line-stepping wired", "data-line-steps" in dom
                                     and ("cs-line" in dom or "hl-dim" in dom or "is-active" in dom)),
        ("fragments present", 'class="fragment' in dom),
        ("named layout preserved", "layout-" in dom),
        ("deck identity on <html>", 'data-deck-id="' in dom),
        ("present chrome built", "deck-progress" in dom or "deck-counter" in dom),
        ("help overlay built", "deck-help" in dom),
        ("title slide active", bool(re.search(r'class="slide title active"', dom))),
    ]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--deck", default=str(ENGINE / "example"))
    ap.add_argument("--skip-build", action="store_true")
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

    chrome = find_chromium()
    r = subprocess.run([str(chrome), "--no-sandbox", "--disable-gpu",
                        "--virtual-time-budget=8000", "--dump-dom", index.as_uri()],
                       capture_output=True, text=True, timeout=180)
    dom = r.stdout
    if len(dom) < 1000:
        print("ERROR: Chromium produced no DOM.\n" + r.stderr[-2000:])
        return 2

    # Console errors from the page. Chromium's stderr is noisy with GPU/font/dbus
    # complaints that say nothing about our code, so filter to real JS failures.
    js_err = [ln for ln in r.stderr.splitlines()
              if re.search(r"Uncaught|ReferenceError|TypeError|SyntaxError", ln)]

    failed = [n for n, ok in checks(dom) if not ok]
    for n, ok in checks(dom):
        print(("PASS  " if ok else "FAIL  ") + n)
    for ln in js_err:
        print("FAIL  console: " + ln.strip())

    if failed or js_err:
        print(f"\n{len(failed) + len(js_err)} problem(s).")
        return 1
    print(f"\nAll {len(checks(dom))} checks passed, no JS errors.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
