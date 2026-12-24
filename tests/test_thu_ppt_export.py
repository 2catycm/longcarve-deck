"""thu-ppt → pptx 导出器 + Pages 站点生成器的回归测试（不需要 Chrome/浏览器）。"""

import base64
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tools import thu_ppt_to_pptx as exporter  # noqa: E402

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

# 1×1 透明 PNG
TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")

SLIDE = """<section class="slide thu-slide" data-title="测试页">
<div class="stage-frame" data-stage-w="1280" data-stage-h="720">
  <div class="stage-canvas thu-stage">
    <div class="thu-fill" style="left:0px;top:0px;width:1280px;height:100px;background:#660874"></div>
    <img class="thu-pic" src="assets/logo.png" alt="logo" style="left:1000px;top:10px;width:100px;height:50px">
    <h2 class="thu-t thu-title" style="left:48px;top:200px;width:900px;height:60px;font-size:32px;font-weight:700;color:#FFFFFF;text-align:center">页标题示例</h2>
    <div class="thu-t" style="left:100px;top:300px;width:300px;height:120px;font-size:20px;color:#302838"><p style="line-height:0.98">第一行</p><p>第二行</p></div>
    <table class="thu-table" style="left:60px;top:450px;width:400px;height:80px">
      <colgroup><col style="width:200px"><col style="width:200px"></colgroup>
      <tbody>
        <tr style="height:40px"><td style="background:#EEE5F2;border-left:none;border-right:none;border-top:1px solid #DFD8E2;border-bottom:1px solid #DFD8E2;padding:3px 14px 3px 14px;vertical-align:middle;text-align:left;font-size:16px;font-weight:700;color:#660874">指标</td>
        <td style="background:#FFFFFF;border-left:none;border-right:none;border-top:1px solid #DFD8E2;border-bottom:1px solid #DFD8E2;padding:3px 14px 3px 14px;vertical-align:middle;text-align:right;font-size:16px;color:#37313D">1.0</td></tr>
        <tr style="height:40px"><td style="background:#FFFFFF;border-left:none;border-right:none;border-top:none;border-bottom:1px solid #DFD8E2;padding:3px 14px 3px 14px;vertical-align:middle;text-align:left;font-size:16px;color:#37313D"></td>
        <td style="background:#FFFFFF;border-left:none;border-right:none;border-top:none;border-bottom:1px solid #DFD8E2;padding:3px 14px 3px 14px;vertical-align:middle;text-align:right;font-size:16px;color:#37313D">2.0</td></tr>
      </tbody>
    </table>
    <div class="thu-t thu-pagenum" style="left:1200px;top:680px;width:40px;height:24px;font-size:12px;color:#595565;text-align:right">2</div>
  </div>
</div>
<aside class="notes"><p>这是讲稿第一段。</p><p class="src">来源：某文献。</p></aside>
</section>
"""


def make_deck(root: pathlib.Path, deck_id: str, with_cover: bool = False) -> pathlib.Path:
    d = root / deck_id
    (d / "sections").mkdir(parents=True)
    (d / "assets").mkdir()
    (d / "assets" / "logo.png").write_bytes(TINY_PNG)
    (d / "deck.toml").write_text(
        f'[deck]\nid = "{deck_id}"\ntitle = "测试 {deck_id}"\ntheme = "thu-ppt"\n'
        f'inline_assets = true\n', encoding="utf-8")
    (d / "sections" / "02-test.html").write_text(SLIDE, encoding="utf-8")
    if with_cover:
        (d / "deck.toml").write_text(
            (d / "deck.toml").read_text(encoding="utf-8").replace(
                'theme = "thu-ppt"\n', 'theme = "thu-ppt"\ntitle_section = "cover.html"\n'),
            encoding="utf-8")
        (d / "cover.html").write_text(SLIDE.replace("页标题示例", "封面标题").replace(">2<", ">1<"),
                                      encoding="utf-8")
    return d


class ExportPptxTest(unittest.TestCase):
    def test_export_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            deck = make_deck(root, "demo")
            out = deck / "demo.pptx"
            info = exporter.export_deck(deck, out, charts="none", notes=True)
            self.assertEqual(info["slides"], 1)
            self.assertEqual(info["notes"], 1)
            z = zipfile.ZipFile(out)
            names = set(z.namelist())
            # 全部 XML 部件格式良好
            for n in names:
                if n.endswith((".xml", ".rels")):
                    ET.fromstring(z.read(n))
            # 关系目标都存在
            self.assertIn("ppt/media/image1.png", names)
            self.assertIn("ppt/notesSlides/notesSlide1.xml", names)
            self.assertIn("ppt/slides/slide1.xml", names)
            # 幻灯片内容：填充矩形 / 图片 / 文本 / 表格 / 页码域
            s = ET.fromstring(z.read("ppt/slides/slide1.xml"))
            fills = [e.get("val") for e in s.iter(A + "srgbClr")]
            self.assertIn("660874", fills)
            texts = [t.text for t in s.iter(A + "t") if t.text]
            for want in ("页标题示例", "第一行", "第二行", "指标", "1.0", "2.0"):
                self.assertIn(want, texts)
            self.assertIsNotNone(s.find(".//" + A + "tbl"))
            self.assertIsNotNone(s.find(".//" + P + "pic"))
            fld = s.find(".//" + A + "fld")
            self.assertIsNotNone(fld)
            self.assertEqual(fld.get("type"), "slidenum")
            # 行距 0.98 → 82000（和 pptxgenjs 的 spcPct 对齐）
            pct = [e.get("val") for e in s.iter(A + "spcPct")]
            self.assertIn("82000", pct)
            # 表格列宽 / 行高按 9525 EMU/px 换算
            grid = [int(g.get("w")) for g in s.iter(A + "gridCol")]
            self.assertEqual(grid, [200 * 9525, 200 * 9525])
            # 备注页：Notes / 正文 / Sources
            nt = z.read("ppt/notesSlides/notesSlide1.xml").decode("utf-8")
            for want in ("Notes", "这是讲稿第一段。", "Sources", "来源：某文献。"):
                self.assertIn(want, nt)

    def test_title_section_order_and_cover_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            deck = make_deck(root, "coverdeck", with_cover=True)
            out = deck / "out.pptx"
            info = exporter.export_deck(deck, out, charts="none")
            self.assertEqual(info["slides"], 2)
            z = zipfile.ZipFile(out)
            s1 = ET.fromstring(z.read("ppt/slides/slide1.xml"))
            s2 = ET.fromstring(z.read("ppt/slides/slide2.xml"))
            self.assertIn("封面标题", "".join(t.text or "" for t in s1.iter(A + "t")))
            self.assertIn("页标题示例", "".join(t.text or "" for t in s2.iter(A + "t")))


class PagesSiteTest(unittest.TestCase):
    def test_pages_py_builds_site_with_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            pages_root = root / "pages"
            pages_root.mkdir()
            make_deck(pages_root, "alpha")
            make_deck(pages_root, "beta", with_cover=True)
            out = root / "_site"
            r = subprocess.run(
                [sys.executable, str(ROOT / "tools" / "pages.py"),
                 "--root", str(pages_root), "--out", str(out),
                 "--base-url", "https://example.github.io/repo",
                 "--site-title", "测试站", "--release", "20260102T030405Z",
                 "--clean"],
                capture_output=True, text=True, cwd=str(ROOT))
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            for d in ("alpha", "beta"):
                index = (out / d / "index.html").read_text(encoding="utf-8")
                self.assertIn('id="deck-release"', index)
                self.assertIn(f"https://example.github.io/repo/{d}/", index)
                self.assertIn("20260102T030405Z", index)
                man = json.loads((out / d / "latest.json").read_text(encoding="utf-8"))
                self.assertEqual(man["release"], "20260102T030405Z")
                self.assertEqual(man["pages_url"], f"https://example.github.io/repo/{d}/")
                self.assertEqual(man["path"], d)
            decks = json.loads((out / "decks.json").read_text(encoding="utf-8"))
            self.assertEqual(sorted(x["path"] for x in decks["decks"]), ["alpha", "beta"])
            self.assertTrue((out / "index.html").is_file())

    def test_pages_py_deploys_prebuilt_index_as_is(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            pages_root = root / "pages"
            pages_root.mkdir()
            make_deck(pages_root, "gamma")
            prebuilt = ('<!doctype html><html><body>PREBUILT-GAMMA'
                        '<script type="application/json" id="deck-release">'
                        '{"deck": "gamma", "title": "预构建", "release": "20260101T000000Z",'
                        ' "slides": 3, "pages_url": "https://example.github.io/repo/gamma/"}</script>'
                        '</body></html>')
            (pages_root / "gamma" / "index.html").write_text(prebuilt, encoding="utf-8")
            out = root / "_site"
            r = subprocess.run(
                [sys.executable, str(ROOT / "tools" / "pages.py"),
                 "--root", str(pages_root), "--out", str(out),
                 "--base-url", "https://example.github.io/repo",
                 "--release", "20260102T030405Z", "--clean"],
                capture_output=True, text=True, cwd=str(ROOT))
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            deployed = (out / "gamma" / "index.html").read_text(encoding="utf-8")
            self.assertEqual(deployed, prebuilt)          # 原样部署，不重跑 build.py
            self.assertNotIn("deck-release", r.stdout.replace("gamma/index.html", ""))  # 无告警
            man = json.loads((out / "gamma" / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(man["release"], "20260101T000000Z")  # 用 html 自己的戳
            self.assertEqual(man["slides"], 3)
            self.assertEqual(man["pages_url"], "https://example.github.io/repo/gamma/")


if __name__ == "__main__":
    unittest.main()