"""The Deck must consume the project's single plugin catalog, not own a store."""

import json
import pathlib
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import build  # noqa: E402


class DeckPluginDiscoveryTest(unittest.TestCase):
    def test_catalog_plugins_are_inlined_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = pathlib.Path(tmp)
            talk = project / "talks" / "demo"
            (talk / "sections").mkdir(parents=True)
            (talk / "deck.toml").write_text(
                '[deck]\nid = "demo"\ntitle = "Demo"\n', encoding="utf-8"
            )
            (talk / "sections" / "01.html").write_text(
                '<section class="slide"><h2>x</h2></section>\n', encoding="utf-8"
            )
            plugin = project / "plugins" / "hello"
            (plugin / "themes").mkdir(parents=True)
            (plugin / "templates").mkdir()
            (plugin / "themes" / "hello.css").write_text(":root{--hello:1}\n", encoding="utf-8")
            (plugin / "templates" / "hello.html").write_text(
                '<section class="slide"><h2>Hello</h2></section>\n', encoding="utf-8"
            )
            (plugin / "longcarve-plugin.json").write_text(
                json.dumps(
                    {
                        "schema_version": 1,
                        "id": "hello",
                        "title": "Hello",
                        "provides": {
                            "deck": {
                                "schema": 1,
                                "themes": [
                                    {"id": "hello", "title": "Hello", "css": "themes/hello.css"}
                                ],
                                "templates": [
                                    {
                                        "id": "hello",
                                        "title": "Hello",
                                        "html": "templates/hello.html",
                                    }
                                ],
                            }
                        },
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (project / "plugins" / "catalog.json").write_text(
                json.dumps(
                    {
                        "schema_version": 1,
                        "plugins": [
                            {
                                "id": "hello",
                                "title": "Hello",
                                "repository": "example/hello",
                                "revision": "abc123",
                                "path": "plugins/hello",
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            found = build.discover_deck_plugins(talk)
            ids = [p["id"] for p in found["plugins"]]
            self.assertEqual(ids, ["deck", "hello"])
            hello = next(p for p in found["plugins"] if p["id"] == "hello")
            self.assertEqual(hello["source"], "catalog")
            self.assertEqual(hello["repository"], "example/hello")
            self.assertEqual(hello["revision"], "abc123")
            self.assertEqual([t["id"] for t in found["themes"]], ["atlas", "longcarve", "minimal", "longcarve2", "thu", "thu-dark", "hello"])
            self.assertIn("--hello", "\n".join(found["css"]))
            self.assertEqual([t["id"] for t in found["templates"]][-1], "hello")
            self.assertEqual(found["warnings"], [])

    def test_missing_catalog_path_is_skipped_not_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = pathlib.Path(tmp)
            talk = project / "talk"
            (talk / "sections").mkdir(parents=True)
            (talk / "deck.toml").write_text('[deck]\nid = "x"\ntitle = "x"\n')
            (project / "plugins").mkdir()
            (project / "plugins" / "catalog.json").write_text(
                json.dumps({"plugins": [{"id": "ghost", "path": "plugins/ghost"}]})
            )
            found = build.discover_deck_plugins(talk)
            self.assertEqual([p["id"] for p in found["plugins"]], ["deck"])
            self.assertEqual(found["warnings"], [])


if __name__ == "__main__":
    unittest.main()
