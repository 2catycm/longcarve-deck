"""Regression tests for serve.py's board wiring (no real board needed)."""

import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import serve  # noqa: E402


class BoardApiResolutionTest(unittest.TestCase):
    def test_explicit_env_wins(self):
        with mock.patch.dict(
            os.environ,
            {"LC_BOARD_API": "http://127.0.0.1:9999", "BOARD_PORT": "8810"},
            clear=True,
        ):
            self.assertEqual(serve.default_board_api(), "http://127.0.0.1:9999")

    def test_board_port_is_shared_with_board_sh(self):
        with mock.patch.dict(os.environ, {"BOARD_PORT": "8810"}, clear=True):
            with mock.patch.object(serve, "_project_board_api", return_value=""):
                self.assertEqual(serve.default_board_api(), "http://127.0.0.1:8810")

    def test_legacy_default_is_8787(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with mock.patch.object(serve, "_project_board_api", return_value=""):
                self.assertEqual(serve.default_board_api(), "http://127.0.0.1:8787")

    def test_project_runtime_file_wins_over_board_port(self):
        with tempfile.TemporaryDirectory() as tmp:
            runtime = pathlib.Path(tmp) / "revision_plan"
            runtime.mkdir()
            (runtime / ".board_runtime.json").write_text(
                json.dumps({"api_base": "http://127.0.0.1:8810"}), encoding="utf-8"
            )
            old_cwd = os.getcwd()
            try:
                os.chdir(tmp)
                with mock.patch.dict(os.environ, {"BOARD_PORT": "9999"}, clear=True):
                    self.assertEqual(serve.default_board_api(), "http://127.0.0.1:8810")
            finally:
                os.chdir(old_cwd)


class CardBodyTest(unittest.TestCase):
    def test_deck_url_becomes_slide_deep_link(self):
        fb = {"deckUrl": "http://10.103.10.88:8420/index.html#7", "slide": 3}
        self.assertEqual(serve._deck_link(fb), "http://10.103.10.88:8420/index.html#3")

    def test_missing_url_keeps_anchor_only(self):
        self.assertEqual(serve._deck_link({"slide": 3}), "")

    def test_card_body_names_artifact_and_backlink(self):
        fb = {
            "note": "这里要改",
            "deck": "example",
            "deckTitle": "Example",
            "slide": 3,
            "slides": 9,
            "sid": "s3",
            "title": "T",
            "path": [1, 0],
            "kind": "段落 p",
            "tag": "p",
            "cls": "takeaway",
            "deckUrl": "http://10.103.10.88:8420/index.html",
        }
        body = serve._card_body(fb)
        self.assertIn("`artifact:deck:example`", body)
        self.assertIn(
            "[p3](http://10.103.10.88:8420/index.html#3)", body
        )


class CardPayloadTest(unittest.TestCase):
    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps({"id": 146}).encode()

    def test_payload_targets_configured_board_and_group(self):
        fb = {
            "note": "这里要改",
            "deck": "example",
            "deckTitle": "Example",
            "slide": 3,
            "slides": 9,
            "path": [1, 0],
            "kind": "段落 p",
            "tag": "p",
        }
        with mock.patch(
            "serve.urllib.request.urlopen", return_value=self.Response()
        ) as opened:
            card_id = serve.create_board_card(fb, "http://127.0.0.1:8810/", "12_dev")

        self.assertEqual(card_id, 146)
        request = opened.call_args[0][0]
        self.assertEqual(request.full_url, "http://127.0.0.1:8810/api/issues")
        payload = json.loads(request.data)
        self.assertEqual(payload["group"], "12_dev")
        self.assertEqual(
            payload["source"], "deck 批注手指 · artifact:deck:example p3"
        )


if __name__ == "__main__":
    unittest.main()
