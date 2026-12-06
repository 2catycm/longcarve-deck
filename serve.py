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

    # board wiring: --board-api wins over LC_BOARD_API, then the project's
    # revision_plan/.board_runtime.json, then BOARD_PORT, then 8787.
    python3 serve.py talks/0818-progedit --board-api http://127.0.0.1:8810
    LC_BOARD_API=http://127.0.0.1:8810 LC_BOARD_GROUP=90_inbox python3 serve.py
"""
import argparse
import functools
import http.server
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

from deck_store import AssetError, DeckAssetStore, load_storage_config, save_storage_config


def _project_board_api() -> str:
    """Read revision_plan/.board_runtime.json from the enclosing paper project.

    This is the same file board.sh writes when it starts a non-default port
    (e.g. this report's 8810). Walk up from cwd and from serve.py's own
    directory; the nearest project wins. A malformed file is ignored — the
    env/port fallback still works.
    """
    starts = (pathlib.Path.cwd(), pathlib.Path(__file__).resolve().parent)
    seen = set()
    for start in starts:
        for root in (start, *start.parents):
            if root in seen:
                continue
            seen.add(root)
            runtime = root / "revision_plan" / ".board_runtime.json"
            if not runtime.is_file():
                continue
            try:
                data = json.loads(runtime.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            api = str(data.get("api_base") or "").strip()
            if api:
                return api.rstrip("/")
            port = str(data.get("port") or "").strip()
            if port:
                return f"http://127.0.0.1:{port}"
    return ""


def default_board_api() -> str:
    """Board API for the project this deck belongs to.

    A deck is often served inside a paper repo whose board is not on 8787
    (this report's board is 8810 because 8787 belongs to another project).
    Prefer the explicit LC_BOARD_API, then the project's board runtime file,
    then BOARD_PORT — the same env board.sh reads — then 8787.
    """
    explicit = os.environ.get("LC_BOARD_API", "").strip()
    if explicit:
        return explicit.rstrip("/")
    project = _project_board_api()
    if project:
        return project
    port = os.environ.get("BOARD_PORT", "").strip() or "8787"
    return f"http://127.0.0.1:{port}"


BOARD_API = default_board_api()
BOARD_GROUP = os.environ.get("LC_BOARD_GROUP", "90_inbox")
ASSET_PREFIX = "/api/deck/assets/"


def _deck_link(fb: dict) -> str:
    """Deep link back to the annotated slide, when the browser sent a URL.

    file:// has no usable origin; in that case the card still carries the
    component address, it just cannot offer a clickable "open the deck" link.
    """
    base = str(fb.get("deckUrl") or "").strip().split("#", 1)[0]
    if not base:
        return ""
    slide = fb.get("slide")
    return f"{base}#{slide}" if slide not in (None, "") else base


def _card_body(fb: dict) -> str:
    """Everything an agent needs to find the exact component the human clicked."""
    path = ".".join(str(i) for i in (fb.get("path") or []))
    deck_link = _deck_link(fb)
    open_line = (
        f"- 打开讲稿: [p{fb.get('slide', '?')}]({deck_link})"
        if deck_link
        else "- 打开讲稿: （未提供 URL；从 `serve.py` 打开 deck 时才会自动带上）"
    )
    return f"""## 人类批注（deck 编辑器「批注手指」）

> {fb.get('note', '').strip()}

## 组件锚点（AI 按这个定位，不要靠猜）

- deck: `{fb.get('deck', '')}`（{fb.get('deckTitle', '')}）
- 产物: `artifact:deck:{fb.get('deck', '')}`（一个 deck 是一整个产物目录：index.html + assets/）
{open_line}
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


def create_board_card(fb: dict, board_api: str = "", board_group: str = ""):
    """POST the remark to the board API. Returns the new card id, or None."""
    title = f"讲稿批注: p{fb.get('slide', '?')} {fb.get('kind', '组件')} — {(fb.get('note') or '').strip()[:40]}"
    payload = {
        "title": title,
        "group": board_group or BOARD_GROUP,
        "body": _card_body(fb),
        "status": "todo",
        "priority": fb.get("priority") or "P1",
        "mode": "text_simple",
        "gtd": "next",
        "origin": "human_direct",
        "source": f"deck 批注手指 · artifact:deck:{fb.get('deck', '')} p{fb.get('slide', '?')}",
    }
    req = urllib.request.Request(
        (board_api or BOARD_API).rstrip("/") + "/api/issues",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=4) as r:
        return (json.load(r) or {}).get("id")


class DeckHandler(http.server.SimpleHTTPRequestHandler):
    board_api = BOARD_API
    board_group = BOARD_GROUP
    asset_store = None
    storage_config_path = None

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self, limit=8 * 1024 * 1024):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise AssetError(413, "asset exceeds the 8 MiB limit")
        return self.rfile.read(n)

    def _get_asset(self, rel):
        try:
            data, headers = self.asset_store.get(rel)
        except AssetError as exc:
            self._send_json(exc.status, {"ok": False, "error": exc.message})
            return
        self.send_response(200)
        for key, value in headers.items():
            if value:
                self.send_header(key, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _put_asset(self, rel):
        try:
            body = self._read_body()
            result = self.asset_store.put(rel, body, self.headers.get("Content-Type", ""))
        except AssetError as exc:
            self._send_json(exc.status, {"ok": False, "error": exc.message})
            return
        self._send_json(200, result)

    def _delete_asset(self, rel):
        try:
            result = self.asset_store.delete(rel)
        except AssetError as exc:
            self._send_json(exc.status, {"ok": False, "error": exc.message})
            return
        self._send_json(200, result)

    def _storage_info(self):
        self._send_json(200, self.asset_store.storage_info())

    def _set_storage(self):
        try:
            payload = json.loads(self._read_body(64 * 1024).decode("utf-8") or "{}")
            mode = str(payload.get("mode") or "").strip()
            self.asset_store.set_mode(mode)
            if self.storage_config_path:
                save_storage_config(pathlib.Path(self.storage_config_path), mode)
        except (AssetError, ValueError) as exc:
            message = exc.message if isinstance(exc, AssetError) else f"invalid JSON: {exc}"
            status = exc.status if isinstance(exc, AssetError) else 400
            self._send_json(status, {"ok": False, "error": message})
            return
        print(f"[serve] storage mode -> {mode}")
        self._send_json(200, self.asset_store.storage_info())

    def _save_edits(self):
        try:
            body = self._read_body()
            json.loads(body.decode("utf-8"))          # validate before writing
        except AssetError as exc:
            self._send_json(exc.status, {"ok": False, "error": exc.message})
            return
        except Exception as e:
            self._send_json(400, {"ok": False, "error": f"invalid JSON: {e}"})
            return
        try:
            result = self.asset_store.put("edits.json", body, "application/json")
        except AssetError as exc:
            self._send_json(exc.status, {"ok": False, "error": exc.message})
            return
        result["ok"] = True
        print(f"[serve] edits.json updated ({len(body):,} bytes, {result.get('backend')})")
        self._send_json(200, result)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/deck/storage":
            self._storage_info()
        elif path.startswith(ASSET_PREFIX):
            self._get_asset(path[len(ASSET_PREFIX):])
        else:
            super().do_GET()

    def do_DELETE(self):
        path = urllib.parse.urlparse(self.path).path
        if path.startswith(ASSET_PREFIX):
            self._delete_asset(path[len(ASSET_PREFIX):])
        else:
            self.send_error(405, "DELETE only supported on /api/deck/assets/")

    def do_PUT(self):
        path = urllib.parse.urlparse(self.path).path.rstrip("/")
        if path.startswith(ASSET_PREFIX.rstrip("/") + "/"):
            self._put_asset(path[len(ASSET_PREFIX.rstrip("/") + "/"):])
        elif path == "/api/deck/storage":
            self._set_storage()
        elif path.endswith("__save_edits__"):
            self._save_edits()
        elif path.endswith("__feedback__"):
            self._save_feedback()
        else:
            self.send_error(405, "PUT/POST only supported on deck storage, assets, edits and feedback")

    do_POST = do_PUT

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
            card_id = create_board_card(fb, self.board_api, self.board_group)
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



def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("deck_dir", nargs="?", default=".", help="directory containing index.html")
    ap.add_argument("--port", type=int, default=8420)
    # Bind 0.0.0.0 by default: a talk is usually opened from ANOTHER machine on the
    # LAN (projector laptop / phone), and a server only listening on 127.0.0.1 is
    # not actually up for that purpose. Ports stay in the 8000-9000 band.
    ap.add_argument("--host", default=os.environ.get("BIND_HOST", "0.0.0.0"))
    ap.add_argument(
        "--board-api",
        default=default_board_api(),
        help="LongCarve Board API base (default: $LC_BOARD_API, project .board_runtime.json, $BOARD_PORT, else 8787)",
    )
    ap.add_argument(
        "--board-group",
        default=BOARD_GROUP,
        help="card group for 批注 cards (default: $LC_BOARD_GROUP, else 90_inbox)",
    )
    ap.add_argument(
        "--board-token",
        default=os.environ.get("LC_BOARD_TOKEN", ""),
        help="optional x-longcarve-token for Board writes (default: $LC_BOARD_TOKEN)",
    )
    ap.add_argument(
        "--storage",
        default=os.environ.get("LC_DECK_STORAGE", ""),
        help="file | plugin-data | board-card (default: .deck-storage.json, then file)",
    )
    args = ap.parse_args()

    root = pathlib.Path(args.deck_dir).resolve()
    if not (root / "index.html").exists():
        sys.exit(f"ERROR: {root}/index.html not found - run build.py first")

    config = load_storage_config(root)
    storage = (args.storage or "").strip() or str(config.get("mode") or "file")
    try:
        store = DeckAssetStore(
            root,
            mode=storage,
            board_api=args.board_api.rstrip("/"),
            board_token=args.board_token,
            board_group=args.board_group,
            deck_id=str(config.get("deck_id") or root.name),
        )
    except AssetError as exc:
        sys.exit(f"ERROR: storage: {exc.message}")

    class ConfiguredDeckHandler(DeckHandler):
        board_api = args.board_api.rstrip("/")
        board_group = args.board_group
        asset_store = store
        storage_config_path = root

    handler = functools.partial(ConfiguredDeckHandler, directory=str(root))
    srv = http.server.ThreadingHTTPServer((args.host, args.port), handler)
    print(f"[serve] deck: {root}")
    print(f'[serve] open http://{args.host}:{args.port}/index.html  (press "e" to edit)')
    print(f"[serve] edits auto-save to {root / 'edits.json'} (storage={store.mode}) - Ctrl-C to stop")
    if store.mode != "file":
        print(f"[serve] asset storage -> {store.mode} via {args.board_api.rstrip('/')} (local cache kept)")
    print(
        f"[serve] 批注手指 -> {root / 'feedback.jsonl'} + board "
        f"{args.board_api.rstrip('/')} (group {args.board_group})"
    )
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
