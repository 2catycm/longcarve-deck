"""Tests for Deck's file / plugin-data / board-card storage adapters."""

import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from deck_store import (  # noqa: E402
    AssetError,
    DeckAssetStore,
    FileStore,
    load_storage_config,
    safe_asset_path,
    save_storage_config,
)


class SafePathTest(unittest.TestCase):
    def test_accepts_nested_assets(self):
        self.assertEqual(safe_asset_path("assets/cover.png"), "assets/cover.png")
        self.assertEqual(safe_asset_path("edits.json"), "edits.json")

    def test_rejects_escape_and_empty(self):
        for bad in ("", "/etc/passwd", "../x", "a/../../b", "a//b", "a/./b"):
            with self.subTest(bad=bad):
                with self.assertRaises(AssetError):
                    safe_asset_path(bad)


class FileStoreTest(unittest.TestCase):
    def test_put_get_delete_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = FileStore(pathlib.Path(tmp))
            result = store.put("edits.json", b'{"a":1}', "application/json")
            self.assertEqual(result["backend"], "file")
            self.assertEqual(result["sha256"], "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862")
            data, headers = store.get("edits.json")
            self.assertEqual(data, b'{"a":1}')
            self.assertEqual(headers["Content-Type"], "application/json")
            self.assertTrue(store.delete("edits.json")["deleted"])
            with self.assertRaises(AssetError) as ctx:
                store.get("edits.json")
            self.assertEqual(ctx.exception.status, 404)

    def test_symlink_cannot_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            outside = root / "outside"
            outside.mkdir()
            (outside / "secret").write_text("x")
            (root / "link").symlink_to(outside, target_is_directory=True)
            store = FileStore(root / "deck")
            (root / "deck").mkdir()
            with self.assertRaises(AssetError):
                store.get("link/secret")


class PluginDataStoreTest(unittest.TestCase):
    def test_put_get_delete_forward_token_and_path(self):
        calls = []

        def fake(url, method="GET", body=None, headers=None, timeout=8.0):
            calls.append((url, method, body, headers or {}))
            if method == "GET":
                return 200, {"Content-Type": "application/json", "ETag": '"abc"'}, b'{"ok":1}'
            if method == "PUT":
                return 200, {}, json.dumps({"ok": True, "bytes": len(body or b""), "sha256": "h"}).encode()
            return 200, {}, b'{"ok":true,"deleted":true}'

        with tempfile.TemporaryDirectory() as tmp, mock.patch("deck_store._board_http", side_effect=fake):
            store = DeckAssetStore(
                pathlib.Path(tmp),
                mode="plugin-data",
                board_api="http://board:8810/",
                board_token="secret",
            )
            result = store.put("edits.json", b'{"a":1}', "application/json")
            self.assertEqual(result["backend"], "plugin-data")
            self.assertEqual((pathlib.Path(tmp) / "edits.json").read_bytes(), b'{"a":1}')
            data, headers = store.get("edits.json")
            self.assertEqual(data, b'{"ok":1}')
            self.assertEqual(headers["ETag"], '"abc"')
            store.delete("edits.json")
            put = calls[0]
            self.assertEqual(put[0], "http://board:8810/api/plugins/deck/data/edits.json")
            self.assertEqual(put[1], "PUT")
            self.assertEqual(put[3]["x-longcarve-token"], "secret")
            self.assertEqual(calls[-1][1], "DELETE")

    def test_offline_put_falls_back_to_file(self):
        def fake(*args, **kwargs):
            raise AssetError(503, "Board is unreachable")

        with tempfile.TemporaryDirectory() as tmp, mock.patch("deck_store._board_http", side_effect=fake):
            store = DeckAssetStore(
                pathlib.Path(tmp),
                mode="plugin-data",
                board_api="http://board:8810",
            )
            result = store.put("edits.json", b'{"a":2}', "application/json")
            self.assertEqual(result["fallback"], "file")
            self.assertEqual((pathlib.Path(tmp) / "edits.json").read_bytes(), b'{"a":2}')


class BoardCardTest(unittest.TestCase):
    def test_one_hidden_doc_card_is_upserted(self):
        posted, patched = [], []

        def fake(url, method="GET", body=None, headers=None, timeout=8.0):
            if method == "PUT":
                return 200, {}, b'{"ok":true,"bytes":7,"sha256":"abc"}'
            if method == "POST":
                posted.append(json.loads(body))
                return 200, {}, b'{"id":77}'
            if method == "PATCH":
                patched.append((url, json.loads(body)))
                return 200, {}, b'{"ok":true}'
            raise AssertionError(method)

        with tempfile.TemporaryDirectory() as tmp, mock.patch("deck_store._board_http", side_effect=fake):
            store = DeckAssetStore(
                pathlib.Path(tmp),
                mode="board-card",
                board_api="http://board:8810",
                deck_id="demo-talk",
            )
            first = store.put("edits.json", b'{"a":1}', "application/json")
            second = store.put("edits.json", b'{"a":2}', "application/json")
            self.assertEqual(first["card_id"], 77)
            self.assertEqual(second["card_id"], 77)
            self.assertEqual(len(posted), 1)
            self.assertEqual(posted[0]["kind"], "doc")
            self.assertEqual(posted[0]["gtd"], "someday")
            self.assertEqual(posted[0]["status"], "todo")
            self.assertIn("deck_asset", posted[0]["body"])
            self.assertEqual(len(patched), 1)
            self.assertTrue(patched[0][0].endswith("/api/issues/77"))


class ConfigTest(unittest.TestCase):
    def test_round_trip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            self.assertEqual(load_storage_config(root), {})
            save_storage_config(root, "plugin-data")
            self.assertEqual(load_storage_config(root)["mode"], "plugin-data")


if __name__ == "__main__":
    unittest.main()
