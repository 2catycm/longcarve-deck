#!/usr/bin/env python3
"""pages.py — 把一个仓库里的 longcarve deck 集合构建成 GitHub Pages 站点。

由 `.github/workflows/deck-pages.yml` 调用（模板见 `templates/pages.yml`），
也可以本地手动跑：

    python3 tools/pages.py --root pages --out _site \
        --base-url https://<owner>.github.io/<repo> --site-title "我的演示"

做的事：
  1. 在 --root 下发现所有含 deck.toml 的目录（如 pages/midterm-10min），
     在临时副本里逐个调用 build.py 生成单文件 index.html —— 不弄脏仓库工作区
     （build.py 会往 deck 目录写 index.html，这里只把产物拷进 --out）。
     若该目录里已经提交了 index.html（单文件，随源文件一起 git 维护），则原样
     部署、不重跑 build.py —— 构建依赖本机论文库（cites.toml / [cite]）的 deck
     在 CI 上没有 PDF 也能带着引文证据上线。
  2. 每个 deck 输出到 _site/<相对路径>/：
       index.html    构建产物（已带 ?pages_url 指向自己的线上地址）
       latest.json   线上版本清单（deck.js §18 打开时拉它决定是否切到线上）
       assets/…      deck 目录里除源文件之外的静态资源（非 inline_assets 时需要）
  3. 站点根写 decks.json（全部 manifest）和 index.html（最简单的入口页）。

--release 缺省取当前 UTC 时间 YYYYMMDDTHHMMSSZ；build.py 与 latest.json 用同一个
戳，保证「本地打开的单文件 html」与「刚部署的线上版本」可以比较新旧。
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib

ENGINE = Path(__file__).resolve().parent.parent
BUILD = ENGINE / "build.py"
SKIP_NAMES = {"sections", "assets", "__pycache__", ".git", "node_modules", "media"}


def find_decks(root: Path) -> list[Path]:
    """root 下含 deck.toml 的目录（root 自身也算），跳过 _ 开头与隐藏目录。"""
    found: list[Path] = []

    def walk(d: Path, depth: int) -> None:
        if (d / "deck.toml").is_file() and d != root:
            found.append(d)
            return  # 不再往 deck 里面找
        if depth > 3:
            return
        for child in sorted(d.iterdir()):
            if not child.is_dir() or child.name.startswith((".", "_")):
                continue
            walk(child, depth + 1)

    if (root / "deck.toml").is_file():
        found.append(root)
    else:
        walk(root, 1)
    return found


def load_release_tag(html: str) -> dict:
    m = re.search(
        r'<script type="application/json" id="deck-release">(.*?)</script>', html, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return {}


def copy_assets(deck_dir: Path, dest: Path, extra_skip: set[str]) -> None:
    """把 deck 目录里给浏览器加载的静态资源拷进站点目录（源文件除外）。"""
    for child in deck_dir.iterdir():
        name = child.name
        if name in SKIP_NAMES or name in extra_skip or name.startswith("."):
            continue
        if child.is_dir():
            shutil.copytree(child, dest / name, dirs_exist_ok=True)
        elif child.suffix.lower() in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg",
                                     ".mp4", ".webm", ".mp3", ".wav", ".ogg", ".woff",
                                     ".woff2", ".ttf", ".json", ".css", ".js"}:
            shutil.copy2(child, dest / name)


def build_deck(deck_dir: Path, rel: str, base_url: str, release: str,
               out_root: Path) -> dict:
    cfg = tomllib.loads((deck_dir / "deck.toml").read_text(encoding="utf-8")).get("deck", {})
    deck_id = cfg.get("id") or deck_dir.name
    title_file = (cfg.get("title_section") or "").strip()
    default_pages_url = f"{base_url.rstrip('/')}/{rel}/"
    prebuilt = deck_dir / "index.html"
    with tempfile.TemporaryDirectory(prefix="lc-pages-") as tmp:
        work = Path(tmp) / "deck"
        shutil.copytree(deck_dir, work, ignore=shutil.ignore_patterns(
            "index.html", ".git", "__pycache__", "node_modules"))
        if prebuilt.is_file():
            # 已提交的单文件 index.html：原样部署。适合构建依赖本机资源
            # （例如 [cite] pdf_dir 指向本机论文库、CI 上没有 PDF）的 deck；
            # 源文件照样保留，改了内容就在本机重建 index.html 一起提交。
            built = prebuilt.read_text(encoding="utf-8")
            if not load_release_tag(built):
                print(f"WARNING: {rel}/index.html 没有 deck-release（不是新版 build.py 产物？）"
                      " —— 线上版本自检将不可用", flush=True)
            print(f"[pages] use prebuilt {rel}/index.html ({len(built.encode('utf-8')):,} bytes)",
                  flush=True)
        else:
            cmd = [sys.executable, str(BUILD), "--deck", str(work),
                   "--pages-url", default_pages_url, "--release", release]
            print(f"[pages] build {rel}  ({' '.join(cmd[2:])})", flush=True)
            subprocess.run(cmd, check=True, cwd=str(ENGINE))
            built = (work / "index.html").read_text(encoding="utf-8")
        dest = out_root / rel
        dest.mkdir(parents=True, exist_ok=True)
        (dest / "index.html").write_text(built, encoding="utf-8")
        skip = {title_file} if title_file else set()
        copy_assets(work, dest, skip)
    info = load_release_tag(built)
    pages_url = info.get("pages_url") or default_pages_url
    manifest = {
        "deck": info.get("deck") or deck_id,
        "title": info.get("title") or cfg.get("title") or deck_id,
        "release": info.get("release") or release,
        "slides": info.get("slides"),
        "pages_url": pages_url,
        "path": rel,
        "file": "index.html",
        "engine": os.environ.get("LONGCARVE_ENGINE_REF", ""),
    }
    (out_root / rel / "latest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


LANDING_CSS = """
:root{color-scheme:light dark;--fg:#1b1b1f;--bg:#f7f6fa;--card:#fff;--mut:#6b6875;--acc:#660874;--line:#e6e2ec}
@media (prefers-color-scheme:dark){:root{--fg:#eceaf2;--bg:#15131a;--card:#1e1b26;--mut:#a29db0;--acc:#c9a0d8;--line:#2d2938}}
*{box-sizing:border-box}body{margin:0;font:16px/1.6 "Microsoft YaHei","PingFang SC",system-ui,sans-serif;background:var(--bg);color:var(--fg)}
main{max-width:860px;margin:0 auto;padding:48px 20px 80px}
h1{font-size:28px;margin:0 0 6px}p.sub{color:var(--mut);margin:0 0 28px}
a.deck{display:block;text-decoration:none;color:inherit;background:var(--card);border:1px solid var(--line);
  border-radius:14px;padding:18px 22px;margin:14px 0;transition:border-color .15s,transform .15s}
a.deck:hover{border-color:var(--acc);transform:translateY(-1px)}
a.deck .t{font-size:19px;font-weight:700;margin-bottom:4px}
a.deck .m{color:var(--mut);font-size:13px}
footer{margin-top:40px;color:var(--mut);font-size:12px}
"""


def write_landing(out_root: Path, site_title: str, manifests: list[dict],
                  release: str) -> None:
    cards = []
    for m in manifests:
        slides = f"{m['slides']} 页 · " if m.get("slides") else ""
        cards.append(
            f'<a class="deck" href="{m["path"]}/index.html">'
            f'<div class="t">{m["title"]}</div>'
            f'<div class="m">{slides}release {m["release"]} · {m["path"]}/</div></a>')
    body = "\n".join(cards) or '<p class="sub">还没有 deck。</p>'
    html = f"""<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{site_title}</title>
<style>{LANDING_CSS}</style></head>
<body><main>
<h1>{site_title}</h1>
<p class="sub">由 longcarve-deck Pages 模板构建 · release {release}</p>
{body}
<footer>每个 deck 的 <code>latest.json</code> 记录线上最新 release；本地打开的单文件 HTML 会自动比对它并在有新版时切到线上副本。</footer>
</main></body></html>
"""
    (out_root / "index.html").write_text(html, encoding="utf-8")
    (out_root / "decks.json").write_text(json.dumps(
        {"release": release, "site_title": site_title, "decks": manifests},
        ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default="pages", metavar="DIR",
                    help="仓库里放 deck 的目录（默认 pages）")
    ap.add_argument("--out", default="_site", metavar="DIR", help="站点输出目录（默认 _site）")
    ap.add_argument("--base-url", default="", metavar="URL",
                    help="站点根 URL，如 https://<owner>.github.io/<repo>")
    ap.add_argument("--site-title", default="Longcarve Decks")
    ap.add_argument("--release", default=None, metavar="STAMP",
                    help="统一 release 戳（默认当前 UTC 时间 YYYYMMDDTHHMMSSZ）")
    ap.add_argument("--only", default=None, metavar="NAME[,NAME…]",
                    help="只构建这些 deck（目录相对路径或 id）")
    ap.add_argument("--clean", action="store_true", help="构建前清空 --out")
    a = ap.parse_args()

    root = Path(a.root).resolve()
    out_root = Path(a.out).resolve()
    if not root.is_dir():
        print(f"ERROR: --root {root} is not a directory", file=sys.stderr)
        return 2
    release = a.release or os.environ.get("DECK_RELEASE") or \
        datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    if a.clean and out_root.exists():
        shutil.rmtree(out_root)

    decks = find_decks(root)
    if a.only:
        wanted = {s.strip() for s in a.only.split(",") if s.strip()}
        decks = [d for d in decks
                 if str(d.relative_to(root)) in wanted or d.name in wanted]
    if not decks:
        print(f"ERROR: no deck.toml found under {root}", file=sys.stderr)
        return 2

    # 未给 --base-url 时推断 GitHub Pages 地址（CI 上 GITHUB_REPOSITORY=owner/repo）
    base_url = a.base_url.strip()
    if not base_url and os.environ.get("GITHUB_REPOSITORY"):
        owner, _, repo = os.environ["GITHUB_REPOSITORY"].partition("/")
        if repo.lower() == f"{owner.lower()}.github.io":
            base_url = f"https://{owner}.github.io"
        else:
            base_url = f"https://{owner}.github.io/{repo}"
    if not base_url:
        print("WARNING: --base-url 为空；latest.json/pages_url 将不可用（只适合本地预览）",
              file=sys.stderr)

    out_root.mkdir(parents=True, exist_ok=True)
    # 全量构建时清掉上次留下、这次已不存在的顶层 deck 目录，避免陈旧页面
    if not a.only:
        tops = {str(d.relative_to(root)).split(os.sep)[0] for d in decks}
        for old in list(out_root.iterdir()):
            if old.is_dir() and old.name not in tops and not old.name.startswith("."):
                shutil.rmtree(old, ignore_errors=True)

    manifests = []
    for d in decks:
        rel = str(d.relative_to(root))
        manifests.append(build_deck(d, rel, base_url, release, out_root))
    write_landing(out_root, a.site_title, manifests, release)
    print(f"[pages] built {len(manifests)} deck(s) → {out_root}  (release {release})")
    for m in manifests:
        print(f"  - {m['path']}/  {m['deck']}  {m['slides']} slides  {m['pages_url']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())