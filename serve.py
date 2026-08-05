#!/usr/bin/env python3
"""Serve a deck directory over HTTP with automatic edit persistence.

Why: editor.js persists edits to localStorage, which the headless-Chrome
PDF/PNG export can never see. When the deck is served by THIS server, the
editor additionally PUTs its full edits store to /__save_edits__ on every
(debounced) change; we write it to <deck_dir>/edits.json. build.py then bakes
edits.json into index.html so any fresh browser profile shows the edits.

Usage:
    python3 serve.py [deck_dir] [--port 8420]
    # then open http://localhost:8420/index.html and press "e" to edit
"""
import argparse
import functools
import http.server
import json
import pathlib
import sys


class DeckHandler(http.server.SimpleHTTPRequestHandler):
    def _save_edits(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(n)
            json.loads(body.decode("utf-8"))          # validate before writing
        except Exception as e:
            self.send_error(400, f"invalid JSON: {e}")
            return
        out = pathlib.Path(self.directory) / "edits.json"
        out.write_bytes(body)
        self.send_response(204)
        self.end_headers()
        print(f"[serve] edits.json updated ({len(body):,} bytes)")

    def do_PUT(self):
        if self.path.split("?")[0].rstrip("/").endswith("__save_edits__"):
            self._save_edits()
        else:
            self.send_error(405, "PUT only supported on /__save_edits__")

    do_POST = do_PUT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("deck_dir", nargs="?", default=".", help="directory containing index.html")
    ap.add_argument("--port", type=int, default=8420)
    args = ap.parse_args()

    root = pathlib.Path(args.deck_dir).resolve()
    if not (root / "index.html").exists():
        sys.exit(f"ERROR: {root}/index.html not found - run build.py first")

    handler = functools.partial(DeckHandler, directory=str(root))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    print(f"[serve] deck: {root}")
    print(f'[serve] open http://localhost:{args.port}/index.html  (press "e" to edit)')
    print(f"[serve] edits auto-save to {root / 'edits.json'} - Ctrl-C to stop")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
