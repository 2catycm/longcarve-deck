"""Tests for the deliberately lossy Markdown <-> deck bridge."""

import pathlib
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tools import deck_md  # noqa: E402


class FromMarkdownTest(unittest.TestCase):
    def test_sections_keep_notes_cite_and_layout(self):
        src = """\
---
title: T
theme: atlas
id: t
---
<!-- layout: two-cols -->
## 主张

- 一
- 二

{{cite: SPEC.md}}

<!-- notes: 只给讲者 -->
"""
        with tempfile.TemporaryDirectory() as tmp:
            md = pathlib.Path(tmp) / "talk.md"
            md.write_text(src, encoding="utf-8")
            out = pathlib.Path(tmp) / "deck"
            rc = deck_md.from_md(md, out, build=False)
            self.assertEqual(rc, 0)
            self.assertIn('theme = "atlas"', (out / "deck.toml").read_text())
            sections = sorted((out / "sections").glob("*.html"))
            self.assertEqual(len(sections), 1)
            html = sections[0].read_text()
            self.assertIn('class="slide layout-two-cols"', html)
            self.assertIn('data-title="主张"', html)
            self.assertIn("<ul>", html)
            self.assertIn('class="cite"', html)
            self.assertIn('class="notes"', html)


class ToMarkdownTest(unittest.TestCase):
    def test_round_trip_drops_js_but_keeps_structure(self):
        with tempfile.TemporaryDirectory() as tmp:
            deck = pathlib.Path(tmp)
            (deck / "deck.toml").write_text(
                '[deck]\nid = "t"\ntitle = "T"\ntheme = "atlas"\n', encoding="utf-8"
            )
            (deck / "index.html").write_text(
                """<html><body>
<section class="slide layout-compare" data-title="A">
  <h2>A</h2>
  <ul><li>one</li><li>two</li></ul>
  <p><span class="cite">[x]</span></p>
  <aside class="notes">speaker only</aside>
  <script>alert(1)</script>
</section>
</body></html>""",
                encoding="utf-8",
            )
            out = deck / "back.md"
            rc = deck_md.to_md(deck, out)
            self.assertEqual(rc, 0)
            md = out.read_text()
            self.assertIn("<!-- layout: compare -->", md)
            self.assertIn("## A", md)
            self.assertIn("- one", md)
            self.assertIn("{{cite: x}}", md)
            self.assertIn("<!-- notes: speaker only -->", md)
            self.assertNotIn("alert(1)", md)


if __name__ == "__main__":
    unittest.main()
