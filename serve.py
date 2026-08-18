#!/usr/bin/env python3
"""Serve a deck directory over HTTP with automatic edit persistence.

Why: editor.js persists edits to localStorage, which the headless-Chrome
PDF/PNG export can never see. When the deck is served by THIS server, the
editor additionally PUTs its full edits store to /__save_edits__ on every
(debounced) change; we write it to <deck_dir>/edits.json. build.py then bakes
edits.json into index.html so any fresh browser profile shows the edits.

It also closes the 批注手指 (feedback finger) loop: the editor POSTs one remark
to /__feedback__, we append it to <deck_dir>/feedback.jsonl (the durable record)
and create a LongCarve board card carrying the component address, so the agent
that picks the card up knows which element on which page the human meant.

Usage:
    python3 serve.py [deck_dir] [--port 8420]
    # then open http://<host>:8420/index.html and press "e" to edit

    # board wiring (defaults shown; env vars win over flags' defaults)
    LC_BOARD_API=http://127.0.0.1:8787 LC_BOARD_GROUP=90_inbox python3 serve.py
"""
import argparse
import functools
import http.server
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request


BOARD_API = os.environ.get("LC_BOARD_API", "http://127.0.0.1:8787").rstrip("/")
BOARD_GROUP = os.environ.get("LC_BOARD_GROUP", "90_inbox")


def _card_body(fb: dict) -> str:
    """Everything an agent needs to find the exact component the human clicked."""
    path = ".".join(str(i) for i in (fb.get("path") or []))
    return f"""## 人类批注（deck 编辑器「批注手指」）

> {fb.get('note', '').strip()}

## 组件锚点（AI 按这个定位，不要靠猜）

- deck: `{fb.get('deck', '')}`（{fb.get('deckTitle', '')}）
- 页: 第 {fb.get('slide', '?')} / {fb.get('slides', '?')} 页 · `data-title`: {fb.get('title', '') or '(无)'}
- slide sid: `{fb.get('sid', '')}`
- 元素路径（自 slide 根起的 childIndex 链）: `{path or '(整页)'}`
- 组件类型: {fb.get('kind', '')} · `<{fb.get('tag', '')}{(' class="' + fb['cls'] + '"') if fb.get('cls') else ''}>`
- 块 id（自由块才有）: `{fb.get('bid', '') or '-'}`

定位方式：在该 deck 的 `index.html` 里取第 N 页 `section.slide`，按路径逐级
`children[i]` 下钻即得该元素（`window.__deckPathEl(slide, path)` 就是这个函数）。

## 当时的文本片段

```
{(fb.get('snippet') or '').strip()}
```

## 当时的 HTML

```html
{(fb.get('html') or '').strip()}
```

批注时间: {fb.get('ts', '')}
"""


def create_board_card(fb: dict):
    """POST the remark to the board API. Returns the new card id, or None."""
    title = f"讲稿批注: p{fb.get('slide', '?')} {fb.get('kind', '组件')} — {(fb.get('note') or '').strip()[:40]}"
    payload = {
        "title": title,
        "group": BOARD_GROUP,
        "body": _card_body(fb),
        "status": "todo",
        "priority": fb.get("priority") or "P1",
        "mode": "text_simple",
        "gtd": "next",
        "origin": "human_direct",
        "source": f"deck 批注手指 · {fb.get('deck', '')} p{fb.get('slide', '?')}",
    }
    req = urllib.request.Request(
        BOARD_API + "/api/issues",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=4) as r:
        return (json.load(r) or {}).get("id")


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

    def _save_feedback(self):
        """Append one 批注 to feedback.jsonl, then try to file it on the board.

        The append happens FIRST and unconditionally: a human remark must survive
        even when the board is down. A board failure returns 200 with id=null so
        the editor can say '已落盘（未建卡）' instead of losing the text.
        """
        try:
            n = int(self.headers.get("Content-Length") or 0)
            fb = json.loads(self.rfile.read(n).decode("utf-8"))
            if not isinstance(fb, dict) or not str(fb.get("note", "")).strip():
                raise ValueError("missing note")
        except Exception as e:
            self.send_error(400, f"invalid feedback JSON: {e}")
            return
        log = pathlib.Path(self.directory) / "feedback.jsonl"
        with log.open("a", encoding="utf-8") as f:
            f.write(json.dumps(fb, ensure_ascii=False) + "\n")
        card_id, err = None, None
        try:
            card_id = create_board_card(fb)
        except (urllib.error.URLError, OSError, ValueError, json.JSONDecodeError) as e:
            err = str(e)
        body = json.dumps({"ok": True, "id": card_id, "error": err}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        where = f"board #{card_id}" if card_id else f"NOT filed ({err})"
        print(f"[serve] feedback p{fb.get('slide')} {fb.get('kind')} -> feedback.jsonl + {where}")

    def do_PUT(self):
        path = self.path.split("?")[0].rstrip("/")
        if path.endswith("__save_edits__"):
            self._save_edits()
        elif path.endswith("__feedback__"):
            self._save_feedback()
        else:
            self.send_error(405, "PUT/POST only supported on /__save_edits__ and /__feedback__")

    do_POST = do_PUT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("deck_dir", nargs="?", default=".", help="directory containing index.html")
    ap.add_argument("--port", type=int, default=8420)
    # Bind 0.0.0.0 by default: a talk is usually opened from ANOTHER machine on the
    # LAN (projector laptop / phone), and a server only listening on 127.0.0.1 is
    # not actually up for that purpose. Ports stay in the 8000-9000 band.
    ap.add_argument("--host", default=os.environ.get("BIND_HOST", "0.0.0.0"))
    args = ap.parse_args()

    root = pathlib.Path(args.deck_dir).resolve()
    if not (root / "index.html").exists():
        sys.exit(f"ERROR: {root}/index.html not found - run build.py first")

    handler = functools.partial(DeckHandler, directory=str(root))
    srv = http.server.ThreadingHTTPServer((args.host, args.port), handler)
    print(f"[serve] deck: {root}")
    print(f'[serve] open http://{args.host}:{args.port}/index.html  (press "e" to edit)')
    print(f"[serve] edits auto-save to {root / 'edits.json'} - Ctrl-C to stop")
    print(f"[serve] 批注手指 -> {root / 'feedback.jsonl'} + board {BOARD_API} (group {BOARD_GROUP})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
