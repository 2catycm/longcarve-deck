"""Tests for the low-burden cite-evidence pipeline.

Covers: quote search (exact / punctuation-insensitive / page hint),
cites.toml resolution, data-cite-q inline resolution, label auto-binding,
verify counting, and build.py end-to-end embedding. A tiny multi-page PDF is
generated on the fly so the tests need no fixture binaries; poppler-dependent
tests skip cleanly when pdftotext/pdftoppm are absent.
"""
import io
import contextlib
import pathlib
import shutil
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

import cite_find  # noqa: E402

HAVE_POPPLER = bool(shutil.which("pdftotext") and shutil.which("pdfinfo"))
HAVE_RENDER = HAVE_POPPLER and bool(shutil.which("pdftoppm"))


def _write_pdf(path: pathlib.Path, pages):
    """Write a minimal valid PDF (Helvetica text lines per page)."""
    out = bytearray()
    offsets = {}

    def obj(num, body: bytes):
        offsets[num] = len(out)
        out.extend(f"{num} 0 obj\n".encode())
        out.extend(body)
        out.extend(b"\nendobj\n")

    page_ids = list(range(4, 4 + len(pages)))
    cont_ids = list(range(4 + len(pages), 4 + 2 * len(pages)))
    out.extend(b"%PDF-1.4\n")
    obj(1, b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{i} 0 R" for i in page_ids)
    obj(2, f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode())
    obj(3, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    for pid, cid, lines in zip(page_ids, cont_ids, pages):
        obj(pid, (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
                  f"/Resources << /Font << /F1 3 0 R >> >> /Contents {cid} 0 R >>").encode())
        cmds = ["BT /F1 12 Tf 72 720 Td 14 TL"]
        for i, ln in enumerate(lines):
            esc = ln.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            cmds.append(f"({esc}) Tj" if i == 0 else f"T* ({esc}) Tj")
        cmds.append("ET")
        stream = "\n".join(cmds).encode("latin-1", "replace")
        obj(cid, f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
    xref_pos = len(out)
    max_obj = 4 + 2 * len(pages) - 1
    out.extend(f"xref\n0 {max_obj + 1}\n".encode())
    out.extend(b"0000000000 65535 f \n")
    for n in range(1, max_obj + 1):
        out.extend(f"{offsets[n]:010d} 00000 n \n".encode())
    out.extend((f"trailer << /Size {max_obj + 1} /Root 1 0 R >>\n"
                f"startxref\n{xref_pos}\n%%EOF\n").encode())
    path.write_bytes(bytes(out))


def _mini_pdf(path: pathlib.Path):
    _write_pdf(path, [
        ["Nothing to see here."],
        ["We only adapt the low-rank decom-", "position matrices of the weights."],
        ["Third page about other things."],
    ])


def _synthetic_lines():
    geo = (72.0, 100.0, 400.0, 112.0)
    return [
        (1, 612.0, 792.0, "Alpha beta gamma on page one", geo),
        (1, 612.0, 792.0, "A \ufb01ne-tuning run", geo),
        (2, 612.0, 792.0, "Alpha beta appears again on page two", geo),
        (2, 612.0, 792.0, "the low-rank decom-", geo),
        (2, 612.0, 792.0, "position matrices of the weights", geo),
    ]


class NormFindTest(unittest.TestCase):
    def test_norm_ligature_and_dashes(self):
        self.assertEqual(cite_find.norm("A \ufb01ne-tuning \u201cRun\u201d"), 'a fine-tuning "run"')

    def test_find_exact_and_page_hint(self):
        lines = _synthetic_lines()
        hits = cite_find.find(lines, "Alpha beta appears again on page two")
        self.assertTrue(hits)
        self.assertEqual(hits[0][1], 2)
        self.assertEqual(hits[0][0], 1.0)
        hits = cite_find.find(lines, "Alpha beta", page_hint=2)
        self.assertEqual(hits[0][1], 2)
        hits = cite_find.find(lines, "Alpha beta", page_hint=1)
        self.assertEqual(hits[0][1], 1)

    def test_find_punctuation_hyphen_break_and_ligature(self):
        lines = _synthetic_lines()
        hits = cite_find.find(lines, "the low-rank decomposition matrices")
        self.assertEqual(hits[0][1], 2)
        self.assertGreaterEqual(hits[0][0], 0.9)
        spans = set(hits[0][2])
        self.assertEqual(spans, {3, 4})
        hits = cite_find.find(lines, "fine-tuning")
        self.assertEqual(hits[0][1], 1)

    def test_clip_for_returns_percent_rect(self):
        lines = _synthetic_lines()
        hits = cite_find.find(lines, "Alpha beta appears again on page two")
        clip = cite_find.clip_for(lines, hits[0][2])
        l, t, w, h = clip
        self.assertEqual(l, 5.0)
        self.assertAlmostEqual(w, 90.0)
        self.assertGreaterEqual(h, 6.0)


@unittest.skipUnless(HAVE_POPPLER, "poppler pdftotext/pdfinfo not installed")
class ResolveQuoteTest(unittest.TestCase):
    def test_quote_found_on_second_page_with_clip(self):
        with tempfile.TemporaryDirectory() as td:
            pdf = pathlib.Path(td) / "mini.pdf"
            _mini_pdf(pdf)
            res = cite_find.resolve_quote(pdf, "low-rank decomposition matrices")
            self.assertIsNotNone(res)
            page, clip, score = res
            self.assertEqual(page, 2)
            self.assertEqual(len(clip), 4)
            self.assertGreaterEqual(score, 0.9)
            self.assertIsNone(cite_find.resolve_quote(pdf, "this sentence does not exist"))
            self.assertEqual(cite_find.pdf_pages(pdf), 3)


@unittest.skipUnless(HAVE_POPPLER, "poppler pdftotext/pdfinfo not installed")
class RegistryExpandTest(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.deck = pathlib.Path(self.td.name)
        (self.deck / "assets").mkdir()
        _mini_pdf(self.deck / "assets" / "mini.pdf")
        (self.deck / "cites.toml").write_text(
            '[paper-q]\nlabel = "[Mini p2]"\npdf = "mini.pdf"\n'
            'q = "low-rank decomposition matrices"\n'
            '[paper-page]\npdf = "mini.pdf"\npage = 3\n',
            encoding="utf-8")
        self.registry = cite_find.load_registry(self.deck)
        self.pdf_dirs = [self.deck / "assets"]

    def tearDown(self):
        self.td.cleanup()

    def _expand(self, html):
        return cite_find.expand_cites_html(html, self.registry, self.pdf_dirs, self.deck)

    def test_key_resolves_to_quote_spec_and_strips_key(self):
        html = '<span class="cite" data-cite-key="paper-q">[Mini §2]</span>'
        out, st = self._expand(html)
        self.assertEqual(st["resolved"], 1)
        self.assertIn('data-cite-src="mini.pdf#page=2&clip=', out)
        self.assertNotIn("data-cite-key", out)

    def test_page_entry_has_no_clip(self):
        out, st = self._expand('<span class="cite" data-cite-key="paper-page">[p3]</span>')
        self.assertIn('data-cite-src="mini.pdf#page=3"', out)

    def test_inline_q_without_registry(self):
        html = ('<span class="cite" data-cite-pdf="mini.pdf" '
                'data-cite-q="position matrices of the weights">[§2]</span>')
        out, st = self._expand(html)
        self.assertEqual(st["resolved"], 1)
        self.assertIn('data-cite-src="mini.pdf#page=2&clip=', out)
        self.assertNotIn("data-cite-q", out)

    def test_label_autobind(self):
        out, st = self._expand('<span class="cite">[Mini p2]</span>')
        self.assertEqual(st["labelled"], 1)
        self.assertIn('data-cite-src="mini.pdf#page=2&clip=', out)
        # a different label stays bare
        out, st = self._expand('<span class="cite">[Unknown §9]</span>')
        self.assertNotIn("data-cite-src", out)

    def test_lock_resolves_without_pdf_and_cache_build(self):
        import json
        from pathlib import Path
        with tempfile.TemporaryDirectory() as td:
            deck = Path(td)
            (deck / "cites.toml").write_text('[k]\npdf = "missing.pdf"\npage = 2\n', encoding="utf-8")
            (deck / "cites.lock.json").write_text(json.dumps(
                {"schema": 1, "entries": {"k": {"kind": "src", "spec": "missing.pdf#page=2&clip=1,2,3,4"}}}),
                encoding="utf-8")
            reg = cite_find.load_registry(deck)
            html, st = cite_find.expand_cites_html(
                '<p data-cite-key="k">x</p>', reg, [deck / "assets"], deck)
            self.assertEqual(st["resolved"], 1, st)
            self.assertIn('data-cite-src="missing.pdf#page=2&clip=1,2,3,4"', html)
            self.assertNotIn("data-cite-key", html)

    def test_missing_key_and_bad_quote_are_reported(self):
        out, st = self._expand('<span class="cite" data-cite-key="nope">[x]</span>')
        self.assertEqual(len(st["errors"]), 1)
        self.assertEqual(out.count("data-cite-src"), 0)
        out, st = self._expand('<span class="cite" data-cite-pdf="mini.pdf" '
                               'data-cite-q="no such sentence at all">[y]</span>')
        self.assertEqual(len(st["errors"]), 1)


@unittest.skipUnless(HAVE_POPPLER, "poppler pdftotext/pdfinfo not installed")
class VerifyTest(unittest.TestCase):
    def _deck(self, td, section_html, cites=""):
        deck = pathlib.Path(td)
        (deck / "assets").mkdir()
        (deck / "sections").mkdir()
        _mini_pdf(deck / "assets" / "mini.pdf")
        (deck / "deck.toml").write_text(
            '[deck]\nid = "t"\ntitle = "T"\ntheme = "atlas"\n', encoding="utf-8")
        if cites:
            (deck / "cites.toml").write_text(cites, encoding="utf-8")
        (deck / "sections" / "01.html").write_text(section_html, encoding="utf-8")
        return deck

    def _run(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = cite_find.verify(*args)
        return rc, buf.getvalue()

    def test_registry_cite_and_container_group_are_not_bare(self):
        with tempfile.TemporaryDirectory() as td:
            deck = self._deck(td, (
                '<div class="cite src-line">line '
                '<span class="cite" data-cite-key="pq">[A]</span> tail</div>'),
                '[pq]\npdf = "mini.pdf"\nq = "low-rank decomposition matrices"\n')
            rc, out = self._run(deck)
            self.assertEqual(rc, 0, out)
            self.assertIn("引文 1 条", out)
            self.assertIn("带 PDF 证据 1 条", out)

    def test_bare_cite_strict_fails_lenient_passes(self):
        with tempfile.TemporaryDirectory() as td:
            deck = self._deck(td, '<span class="cite">[bare]</span>')
            rc, out = self._run(deck)
            self.assertEqual(rc, 0, out)
            self.assertIn("裸引文", out)
            rc, out = self._run(deck, (), True)
            self.assertEqual(rc, 1, out)

    def test_bad_key_and_out_of_range_page_fail(self):
        with tempfile.TemporaryDirectory() as td:
            deck = self._deck(td, '<span class="cite" data-cite-key="missing">[x]</span>')
            rc, out = self._run(deck)
            self.assertEqual(rc, 1, out)
            self.assertIn("不在 cites.toml", out)
        with tempfile.TemporaryDirectory() as td:
            deck = self._deck(td, '<span class="cite" data-cite-key="far">[x]</span>',
                              '[far]\npdf = "mini.pdf"\npage = 99\n')
            rc, out = self._run(deck)
            self.assertEqual(rc, 1, out)
            self.assertIn("只有 3 页", out)


@unittest.skipUnless(HAVE_RENDER and HAVE_POPPLER, "poppler pdftoppm + pdfinfo not installed")
class BuildIntegrationTest(unittest.TestCase):
    def test_build_embeds_resolved_cite_and_paper_figure(self):
        try:
            import PIL  # noqa: F401
        except ImportError:
            self.skipTest("PIL not installed")
        import build as build_mod
        with tempfile.TemporaryDirectory() as td:
            deck = pathlib.Path(td)
            (deck / "assets").mkdir()
            (deck / "sections").mkdir()
            _mini_pdf(deck / "assets" / "mini.pdf")
            (deck / "deck.toml").write_text(
                '[deck]\nid = "itest"\ntitle = "IT"\ntheme = "atlas"\n'
                '[cite]\npdf_dir = "assets"\n', encoding="utf-8")
            (deck / "cites.toml").write_text(
                '[pq]\npdf = "mini.pdf"\nq = "low-rank decomposition matrices"\n',
                encoding="utf-8")
            (deck / "sections" / "01.html").write_text(
                '<section class="slide" data-title="S1">'
                '<p>Claim <span class="cite" data-cite-key="pq">[Mini §2]</span></p>'
                '<img data-paper-src="mini.pdf#page=3&clip=5,5,90,20" alt="fig">'
                '</section>', encoding="utf-8")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = build_mod.build(deck)
            self.assertEqual(rc, 0, buf.getvalue())
            html = (deck / "index.html").read_text(encoding="utf-8")
            self.assertIn('id="deck-cite-evidence"', html)
            self.assertRegex(html, r'data-cite-src="mini\.pdf#page=2&clip=[\d.,]+"')
            self.assertIn("data:image/jpeg;base64,", html)
            self.assertNotIn('data-paper-src="mini.pdf#page=3', html.split('src="data:image')[0][-200:] or "")


if __name__ == "__main__":
    unittest.main()
