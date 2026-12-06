"""Deck asset storage adapters.

The deck stays a directory of plain files.  This module only moves the
*editable state* (edits.json, exported snapshots, thumbnails) through one of
three explicitly selected backends:

    file         <deck>/<path>                         (default, authoritative)
    plugin-data  Board /api/plugins/deck/data/<path>   (local cache kept)
    board-card   plugin-data + one hidden Board doc    (index card only)

Board's data plane is a byte store, not a card database.  The index card uses
`kind: doc` with `deck_asset: true` metadata until Board has a real
`deck_asset` kind; this module never invents a card enum.

All writes keep a local cache so `build.py` (which bakes edits.json before the
server starts) and offline use keep working.  The remote copy is a sync target,
not a replacement for the file the paper build reads.
"""

from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import pathlib
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

STORAGE_MODES = ("file", "plugin-data", "board-card")
CONFIG_NAME = ".deck-storage.json"
CARD_INDEX_NAME = ".deck-cards.json"


class AssetError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def safe_asset_path(path: str) -> str:
    """Return a normalized relative asset path, or raise AssetError(400)."""
    raw = urllib.parse.unquote(str(path or "")).strip()
    if not raw or raw.startswith("/") or "\x00" in raw:
        raise AssetError(400, "empty or absolute asset path")
    parts = raw.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise AssetError(400, "asset path must be a confined relative path")
    if raw.startswith("/") or "\\" in raw:
        raise AssetError(400, "asset path must use forward slashes")
    return "/".join(parts)


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _content_type(path: str, fallback: str = "application/octet-stream") -> str:
    guessed, _ = mimetypes.guess_type(path)
    return guessed or fallback


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _board_http(
    url: str,
    method: str = "GET",
    body: bytes | None = None,
    headers: dict | None = None,
    timeout: float = 8.0,
) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        try:
            parsed = json.loads(detail)
            detail = parsed.get("error") or parsed.get("message") or detail
        except (ValueError, AttributeError):
            pass
        raise AssetError(exc.code, detail or f"Board returned HTTP {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise AssetError(503, f"Board is unreachable: {exc}") from exc


class FileStore:
    """Plain directory storage; the only backend that can run on file://."""

    def __init__(self, root: pathlib.Path):
        self.root = pathlib.Path(root).resolve()

    def _target(self, path: str) -> pathlib.Path:
        rel = safe_asset_path(path)
        target = (self.root / rel).resolve(strict=False)
        if target != self.root and self.root not in target.parents:
            raise AssetError(400, "asset path escapes the deck directory")
        return target

    def get(self, path: str) -> tuple[bytes, dict]:
        target = self._target(path)
        try:
            data = target.read_bytes()
        except FileNotFoundError as exc:
            raise AssetError(404, "asset not found") from exc
        except IsADirectoryError as exc:
            raise AssetError(400, "asset path is a directory") from exc
        return data, {
            "Content-Type": _content_type(path),
            "ETag": f'"{_sha256(data)}"',
            "Cache-Control": "no-store",
        }

    def put(self, path: str, data: bytes, content_type: str = "") -> dict:
        target = self._target(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
        try:
            temp.write_bytes(data)
            os.replace(temp, target)
        finally:
            try:
                temp.unlink()
            except FileNotFoundError:
                pass
        return {
            "ok": True,
            "backend": "file",
            "path": safe_asset_path(path),
            "bytes": len(data),
            "sha256": _sha256(data),
        }

    def delete(self, path: str) -> dict:
        target = self._target(path)
        try:
            target.unlink()
        except FileNotFoundError as exc:
            raise AssetError(404, "asset not found") from exc
        except IsADirectoryError as exc:
            raise AssetError(400, "asset path is a directory") from exc
        return {"ok": True, "backend": "file", "path": safe_asset_path(path), "deleted": True}


class PluginDataStore:
    """Board's generic per-plugin byte store."""

    def __init__(self, board_api: str, token: str = "", plugin_id: str = "deck"):
        self.board_api = (board_api or "").rstrip("/")
        self.token = (token or "").strip()
        self.plugin_id = plugin_id
        if not self.board_api:
            raise AssetError(503, "Board API is not configured")

    def _url(self, path: str) -> str:
        rel = safe_asset_path(path)
        return f"{self.board_api}/api/plugins/{self.plugin_id}/data/{urllib.parse.quote(rel, safe='/')}"

    def _headers(self, content_type: str = "") -> dict:
        headers = {}
        if self.token:
            headers["x-longcarve-token"] = self.token
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def get(self, path: str) -> tuple[bytes, dict]:
        _, headers, data = _board_http(self._url(path), headers=self._headers())
        normalized = {key.title(): value for key, value in headers.items()}
        return data, {
            "Content-Type": normalized.get("Content-Type") or _content_type(path),
            "ETag": normalized.get("Etag") or f'"{_sha256(data)}"',
            "Cache-Control": "no-store",
        }

    def put(self, path: str, data: bytes, content_type: str = "") -> dict:
        ctype = content_type or _content_type(path)
        _, _, payload = _board_http(
            self._url(path),
            method="PUT",
            body=data,
            headers=self._headers(ctype),
        )
        result = json.loads(payload.decode("utf-8") or "{}")
        result.setdefault("backend", "plugin-data")
        return result

    def delete(self, path: str) -> dict:
        _, _, payload = _board_http(
            self._url(path),
            method="DELETE",
            headers=self._headers(),
        )
        result = json.loads(payload.decode("utf-8") or "{}")
        result.setdefault("backend", "plugin-data")
        return result


class DeckAssetStore:
    """Selectable storage with a local cache and an optional Board index card."""

    def __init__(
        self,
        root: pathlib.Path,
        mode: str = "file",
        board_api: str = "",
        board_token: str = "",
        board_group: str = "90_inbox",
        deck_id: str = "",
    ):
        self.root = pathlib.Path(root).resolve()
        self.local = FileStore(self.root)
        self.board_api = (board_api or "").rstrip("/")
        self.board_token = (board_token or "").strip()
        self.board_group = board_group or "90_inbox"
        self.deck_id = deck_id or self.root.name
        self._lock = threading.Lock()
        self._mode = "file"
        self.remote = None
        self.set_mode(mode or "file")

    @property
    def mode(self) -> str:
        return self._mode

    def set_mode(self, mode: str) -> None:
        if mode not in STORAGE_MODES:
            raise AssetError(400, f"unknown storage mode: {mode}")
        with self._lock:
            self._mode = mode
            self.remote = (
                PluginDataStore(self.board_api, self.board_token)
                if mode != "file" and self.board_api
                else None
            )

    def storage_info(self) -> dict:
        return {
            "ok": True,
            "mode": self.mode,
            "default": "file",
            "board_api": self.board_api,
            "board_group": self.board_group,
            "local_cache": True,
            "modes": list(STORAGE_MODES),
        }

    def _cache_put(self, rel: str, data: bytes, content_type: str) -> None:
        try:
            self.local.put(rel, data, content_type)
        except AssetError:
            # The cache must never turn a successful remote write into a 500.
            pass

    def put(self, path: str, data: bytes, content_type: str = "") -> dict:
        rel = safe_asset_path(path)
        ctype = content_type or _content_type(rel)
        if self.mode == "file" or not self.remote:
            return self.local.put(rel, data, ctype)

        try:
            result = self.remote.put(rel, data, ctype)
            self._cache_put(rel, data, ctype)
            if self.mode == "board-card":
                card = self._upsert_card(rel, result)
                if card:
                    result["card_id"] = card
            return result
        except AssetError as exc:
            if exc.status < 500:
                raise
            # Board down: keep the edit.  build.py reads the local cache, and the
            # next save will retry the remote copy.
            result = self.local.put(rel, data, ctype)
            result.update({"fallback": "file", "warning": exc.message})
            return result

    def get(self, path: str) -> tuple[bytes, dict]:
        rel = safe_asset_path(path)
        if self.mode == "file" or not self.remote:
            return self.local.get(rel)
        try:
            return self.remote.get(rel)
        except AssetError as exc:
            if exc.status == 404 or exc.status >= 500:
                try:
                    data, headers = self.local.get(rel)
                    headers = dict(headers)
                    headers["X-Deck-Cache"] = "local"
                    return data, headers
                except AssetError:
                    pass
            raise

    def delete(self, path: str) -> dict:
        rel = safe_asset_path(path)
        if self.mode == "file" or not self.remote:
            return self.local.delete(rel)

        result = None
        try:
            result = self.remote.delete(rel)
        except AssetError as exc:
            if exc.status != 404:
                if exc.status < 500:
                    raise
                result = {"ok": True, "fallback": "file", "warning": exc.message}
        try:
            local = self.local.delete(rel)
        except AssetError:
            local = None
        if result is None:
            result = local or {"ok": True, "deleted": True}
        if self.mode == "board-card":
            self._mark_card_deleted(rel)
        return result

    # ---- optional Board index card -------------------------------------
    def _card_map_path(self) -> pathlib.Path:
        return self.root / CARD_INDEX_NAME

    def _load_cards(self) -> dict:
        try:
            data = json.loads(self._card_map_path().read_text(encoding="utf-8"))
            cards = data.get("cards")
            return cards if isinstance(cards, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save_cards(self, cards: dict) -> None:
        path = self._card_map_path()
        temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        temp.write_text(json.dumps({"cards": cards}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, path)

    def _card_body(self, rel: str, result: dict) -> str:
        return f"""## Deck asset index

- deck: `{self.deck_id}`
- asset: `{rel}`
- backend: `{result.get('backend', self.mode)}`
- bytes: {result.get('bytes', '?')}
- sha256: `{result.get('sha256', '?')}`
- updated_at: {_utc_now()}
- local_cache: `{self.root / rel}`

This is an index card (`kind: doc`, `deck_asset: true` metadata), not a new
Board card kind. The bytes live in Board's plugin data plane; the local file is
the cache the paper build reads. Delete the asset with
`DELETE /api/deck/assets/{rel}` in the Deck server.
"""

    def _upsert_card(self, rel: str, result: dict) -> int | None:
        if not self.board_api:
            return None
        cards = self._load_cards()
        card_id = cards.get(rel)
        title = f"Deck 资产: {self.deck_id} / {rel}"
        body = self._card_body(rel, result)
        payload = {
            "title": title,
            "body": body,
            "kind": "doc",
            "status": "todo",
            "priority": "P2",
            "gtd": "someday",
            "mode": "text_simple",
            "origin": "human_agent_dialog",
            "source": f"deck storage adapter · {self.deck_id} · {rel}",
        }
        headers = {"Content-Type": "application/json"}
        if self.board_token:
            headers["x-longcarve-token"] = self.board_token
        if card_id:
            try:
                _board_http(
                    f"{self.board_api}/api/issues/{card_id}",
                    method="PATCH",
                    body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    headers=headers,
                )
                return int(card_id)
            except AssetError as exc:
                if exc.status != 404:
                    print(f"[deck-store] board-card PATCH failed: {exc.status} {exc.message}")
                    return None
        try:
            _, _, data = _board_http(
                f"{self.board_api}/api/issues",
                method="POST",
                body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers=headers,
            )
            new_id = int(json.loads(data.decode("utf-8")).get("id"))
        except (AssetError, ValueError, TypeError) as exc:
            print(f"[deck-store] board-card POST failed: {exc}")
            return None
        cards[rel] = new_id
        try:
            self._save_cards(cards)
        except OSError:
            pass
        return new_id

    def _mark_card_deleted(self, rel: str) -> None:
        cards = self._load_cards()
        card_id = cards.get(rel)
        if not card_id or not self.board_api:
            return
        payload = {
            "body": f"## Deck asset deleted\n\n- deck: `{self.deck_id}`\n- asset: `{rel}`\n- deleted_at: {_utc_now()}\n\nThe index card is kept for audit; the bytes were removed from the plugin data plane.",
            "gtd": "someday",
        }
        headers = {"Content-Type": "application/json"}
        if self.board_token:
            headers["x-longcarve-token"] = self.board_token
        try:
            _board_http(
                f"{self.board_api}/api/issues/{card_id}",
                method="PATCH",
                body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers=headers,
            )
        except AssetError:
            pass


def load_storage_config(root: pathlib.Path) -> dict:
    try:
        data = json.loads((pathlib.Path(root) / CONFIG_NAME).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_storage_config(root: pathlib.Path, mode: str) -> None:
    path = pathlib.Path(root) / CONFIG_NAME
    temp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temp.write_text(
        json.dumps({"mode": mode, "updated_at": _utc_now()}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(temp, path)
