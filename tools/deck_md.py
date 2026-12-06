#!/usr/bin/env python3
"""deck_md.py — the lossy bridge between Markdown and a LongCarve deck.

The deck's authoritative form is semantic HTML: ``section.slide`` with real
headings, lists, code and notes.  That is what makes free blocks, named layouts
and per-slide knobs editable by both humans and agents.  Markdown is a useful
*ingress/egress* for talks whose animation budget is low, not a second document
model.

    python3 tools/deck_md.py from-md talk.md --out talks/my-talk
    python3 tools/deck_md.py from-md talk.md --out talks/my-talk --build
    python3 tools/deck_md.py to-md talks/my-talk --out talk.md

What survives a round trip:
  headings, paragraphs, bullet / numbered lists, quotes, fenced code, images,
  slide boundaries, per-slide layout hint, speaker notes, simple inline marks.

What is intentionally lossy:
  free-positioned HTML/JS blocks, custom event handlers, fragments/animations,
  knob state, per-element data-* hooks, embedded components.  ``to-md`` writes
  a comment at the top so nobody mistakes the result for the authored deck.
"""

from __future__ import annotations

import argparse
import html
import re
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path

try:  # Python 3.11+
    import tomllib
except Exception:  # pragma: no cover - older python
    tomllib = None


# ---------------------------------------------------------------------------
# Markdown -> deck
# ---------------------------------------------------------------------------
def parse_frontmatter(text: str) -> tuple[dict, str]:
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    meta = {}
    for i, line in enumerate(lines[1:], 1):
        if line.strip() == "---":
            return meta, "\n".join(lines[i + 1:])
        if ":" in line and not line.lstrip().startswith("#"):
            k, v = line.split(":", 1)
            v = v.strip().strip('"').strip("'")
            meta[k.strip()] = v
    return {}, text


def split_slides(text: str) -> list[str]:
    slides, buf, fence = [], [], False
    for line in text.splitlines():
        if line.strip().startswith("```"):
            fence = not fence
        if not fence and line.strip() == "---":
            slides.append("\n".join(buf).strip())
            buf = []
        else:
            buf.append(line)
    if "\n".join(buf).strip():
        slides.append("\n".join(buf).strip())
    return [s for s in slides if s]


def inline_md(s: str) -> str:
    s = html.escape(s, quote=False)
    s = re.sub(r"`([^`]+)`", r"<code>\1</code>", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", s)
    s = re.sub(r"!\[([^\]]*)\]\(([^)]+)\)", r'<img src="\2" alt="\1">', s)
    s = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', s)
    # The deck spec wants every page to carry a citation.  Markdown authors can
    # write {{cite: ...}} and get the engine's real .cite span.
    s = re.sub(r"\{\{cite:\s*([^}]+)\}\}", r'<span class="cite">[\1]</span>', s)
    return s


def md_slide_to_html(md: str, index: int) -> str:
    layout = ""
    notes = []
    lines = md.splitlines()
    body = []
    i = 0
    # leading HTML comment layout hint
    while i < len(lines) and not lines[i].strip():
        i += 1
    if i < len(lines):
        m = re.match(r"<!--\s*layout:\s*([A-Za-z0-9_-]+)\s*-->", lines[i].strip())
        if m:
            layout = m.group(1)
            i += 1
    title = ""
    heading = ""
    para, bullets, ordered, quote, code = [], [], [], [], []
    fence = False
    fence_lang = ""
    fence_buf = []

    def flush():
        nonlocal para, bullets, ordered, quote
        if para:
            body.append("<p>" + inline_md(" ".join(para).strip()) + "</p>")
            para = []
        if bullets:
            body.append("<ul>" + "".join(f'<li class="fragment">{inline_md(x)}</li>' for x in bullets) + "</ul>")
            bullets = []
        if ordered:
            body.append("<ol>" + "".join(f"<li>{inline_md(x)}</li>" for x in ordered) + "</ol>")
            ordered = []
        if quote:
            body.append("<blockquote>" + inline_md(" ".join(quote).strip()) + "</blockquote>")
            quote = []

    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if s.startswith("```"):
            if fence:
                lang = fence_lang
                cls = f' class="language-{lang}"' if lang else ""
                body.append(f"<pre><code{cls}>{html.escape(chr(10).join(fence_buf))}</code></pre>")
                fence = False
                fence_buf = []
            else:
                flush()
                fence = True
                fence_lang = s[3:].strip()
            i += 1
            continue
        if fence:
            fence_buf.append(line)
            i += 1
            continue
        if not s:
            flush()
        elif s.startswith("# "):
            flush()
            if not heading:
                heading = s[2:].strip()
                title = heading
            body.append("<h1>" + inline_md(s[2:].strip()) + "</h1>")
        elif s.startswith("## "):
            flush()
            if not title:
                title = s[3:].strip()
            body.append("<h2>" + inline_md(s[3:].strip()) + "</h2>")
        elif s.startswith("### "):
            flush()
            body.append("<h3>" + inline_md(s[4:].strip()) + "</h3>")
        elif re.match(r"^[-*]\s+", s):
            if para or quote or ordered:
                flush()
            bullets.append(re.sub(r"^[-*]\s+", "", s))
        elif re.match(r"^\d+\.\s+", s):
            if para or quote or bullets:
                flush()
            ordered.append(re.sub(r"^\d+\.\s+", "", s))
        elif s.startswith(">"):
            if para or bullets or ordered:
                flush()
            quote.append(s.lstrip("> ").strip())
        elif s.startswith("<!--") and s.endswith("-->"):
            m = re.match(r"<!--\s*notes?:\s*(.*?)\s*-->", s)
            if m:
                notes.append(m.group(1))
                i += 1
                continue
            flush()
        elif re.match(r"^!\[[^\]]*\]\([^)]+\)", s):
            flush()
            body.append('<p class="figure">' + inline_md(s) + "</p>")
        else:
            if bullets or ordered or quote:
                flush()
            para.append(s)
        i += 1
    flush()
    if fence and fence_buf:
        body.append("<pre><code>" + html.escape("\n".join(fence_buf)) + "</code></pre>")

    if not title:
        title = f"Slide {index}"
    cls = "slide" + (f" layout-{layout}" if layout else "")
    attrs = [f'class="{cls}"', f'data-title="{html.escape(title, quote=True)}"']
    if layout:
        attrs.append(f'data-layout="{html.escape(layout, quote=True)}"')
    # If the body already starts with an H1 for this slide, keep it as the
    # visible title instead of emitting both <h1> and <h2>.
    body = [x for x in body if x]
    first_is_heading = bool(body and (body[0].startswith("<h1>") or body[0].startswith("<h2>")))
    if first_is_heading:
        out = [f"<section {' '.join(attrs)}>"]
        body_html = "\n  ".join(body)
    else:
        out = [f"<section {' '.join(attrs)}>", f"  <h2>{inline_md(title)}</h2>"]
        body_html = "\n  ".join(body)
    if body_html:
        out.append("  " + body_html)
    if notes:
        out.append(f'  <aside class="notes">{html.escape(" ".join(notes))}</aside>')
    out.append("</section>")
    return "\n".join(out)


def from_md(md_path: Path, out_dir: Path, build: bool = False) -> int:
    text = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(text)
    slides = split_slides(body)
    if not slides:
        print("ERROR: no slides found (separate slides with a line containing ---)")
        return 2
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "sections").mkdir(exist_ok=True)
    deck_id = meta.get("id") or out_dir.name
    title = meta.get("title") or (slides[0].splitlines()[0].lstrip("# ").strip() if slides else deck_id)
    toml = ["[deck]", f'id = "{deck_id}"', f'title = "{title}"']
    if meta.get("subtitle"):
        toml.append(f'subtitle = "{meta["subtitle"]}"')
    if meta.get("kicker"):
        toml.append(f'kicker = "{meta["kicker"]}"')
    toml.append(f'theme = "{meta.get("theme", "atlas")}"')
    (out_dir / "deck.toml").write_text("\n".join(toml) + "\n", encoding="utf-8")
    for i, slide in enumerate(slides, 1):
        # a slide whose only heading is the deck title becomes the cover
        p = out_dir / "sections" / f"{i:02d}.html"
        p.write_text(md_slide_to_html(slide, i) + "\n", encoding="utf-8")
    print(f"wrote {len(slides)} section(s) -> {out_dir}  (theme={meta.get('theme', 'atlas')})")
    if build:
        build_py = Path(__file__).resolve().parent.parent / "build.py"
        cmd = [sys.executable, str(build_py), "--deck", str(out_dir)]
        print("+ " + " ".join(cmd))
        return subprocess.call(cmd)
    return 0


# ---------------------------------------------------------------------------
# deck -> Markdown
# ---------------------------------------------------------------------------
class Node:
    __slots__ = ("tag", "attrs", "children", "text")

    def __init__(self, tag="", attrs=None, text=""):
        self.tag = tag
        self.attrs = dict(attrs or [])
        self.children = []
        self.text = text


class TreeParser(HTMLParser):
    VOID = {"img", "br", "hr", "meta", "link", "input", "source", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in self.VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(Node(tag, attrs))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if data:
            self.stack[-1].children.append(Node(text=data))


def text_of(node: Node) -> str:
    if node.tag == "":
        return node.text
    return "".join(text_of(c) for c in node.children)


def inline(node: Node) -> str:
    if node.tag == "":
        return node.text
    if node.tag == "br":
        return "\n"
    if node.tag == "img":
        return f'![{node.attrs.get("alt", "")}]({node.attrs.get("src", "")})'
    if node.tag == "code":
        return "`" + text_of(node) + "`"
    if node.tag == "strong":
        return "**" + text_of(node) + "**"
    if node.tag == "em":
        return "*" + text_of(node) + "*"
    if node.tag == "a":
        return f"[{text_of(node)}]({node.attrs.get('href', '')})"
    if "cite" in (node.attrs.get("class") or "").split():
        return "{{cite: " + text_of(node).strip("[] ") + "}}"
    return "".join(inline(c) for c in node.children)


def block(node: Node) -> str:
    if node.tag == "":
        return ""
    cls = set((node.attrs.get("class") or "").split())
    if node.tag in ("script", "style"):
        return ""
    if node.tag == "aside" and "notes" in cls:
        return "<!-- notes: " + re.sub(r"\s+", " ", text_of(node)).strip() + " -->\n"
    if node.tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
        level = int(node.tag[1])
        return "#" * level + " " + inline(node).strip() + "\n\n"
    if node.tag == "p":
        return inline(node).strip() + "\n\n"
    if node.tag in ("ul", "ol"):
        out = []
        for li in [c for c in node.children if c.tag == "li"]:
            out.append(("- " if node.tag == "ul" else "1. ") + inline(li).strip())
        return "\n".join(out) + "\n\n"
    if node.tag == "blockquote":
        return "\n".join("> " + line for line in inline(node).strip().splitlines()) + "\n\n"
    if node.tag == "pre":
        code = next((c for c in node.children if c.tag == "code"), node)
        lang = ""
        m = re.search(r"language-([A-Za-z0-9_+-]+)", " ".join(code.attrs.get("class", "").split()))
        if m:
            lang = m.group(1)
        return "```" + lang + "\n" + text_of(code).rstrip("\n") + "\n```\n\n"
    if node.tag == "img":
        return inline(node) + "\n\n"
    if node.tag == "figure":
        return "".join(block(c) for c in node.children)
    if node.tag == "section":
        return "".join(block(c) for c in node.children)
    return "".join(block(c) if c.tag else c.text for c in node.children)


def section_nodes(root: Node) -> list[Node]:
    out = []

    def walk(n):
        if n.tag == "section" and "slide" in (n.attrs.get("class") or "").split():
            out.append(n)
            return
        for c in n.children:
            walk(c)

    walk(root)
    return out


def to_md(deck_dir: Path, out_path: Path | None = None) -> int:
    index = deck_dir / "index.html"
    if not index.is_file():
        print(f"ERROR: {index} not found (build the deck first)")
        return 2
    parser = TreeParser()
    parser.feed(index.read_text(encoding="utf-8"))
    slides = section_nodes(parser.root)
    meta = {}
    toml_path = deck_dir / "deck.toml"
    if toml_path.is_file():
        if tomllib:
            try:
                meta = tomllib.loads(toml_path.read_text(encoding="utf-8")).get("deck", {})
            except Exception:
                meta = {}
        if not meta:
            for line in toml_path.read_text(encoding="utf-8").splitlines():
                m = re.match(r'\s*(title|subtitle|theme|id)\s*=\s*"([^"]*)"', line)
                if m:
                    meta[m.group(1)] = m.group(2)
    lines = ["<!-- converted from a LongCarve deck; free-positioned HTML/JS,",
             "     fragments and knob state are intentionally dropped. -->"]
    if meta:
        lines.append("---")
        for k in ("id", "title", "subtitle", "theme"):
            if meta.get(k):
                lines.append(f"{k}: {meta[k]}")
        lines.append("---")
        lines.append("")
    for n in slides:
        cls = (n.attrs.get("class") or "").split()
        layout = next((c[7:] for c in cls if c.startswith("layout-")), "")
        if layout:
            lines.append(f"<!-- layout: {layout} -->")
        content = block(n).strip()
        if content:
            lines.append(content)
        lines.append("")
        lines.append("---")
        lines.append("")
    if lines and lines[-1] == "":
        lines.pop()
    text = "\n".join(lines) + "\n"
    if out_path:
        out_path.write_text(text, encoding="utf-8")
        print(f"wrote {len(slides)} slide(s) -> {out_path}")
    else:
        print(text, end="")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("from-md", help="Markdown -> deck source + optional build")
    a.add_argument("markdown", type=Path)
    a.add_argument("--out", type=Path, required=True)
    a.add_argument("--build", action="store_true")
    b = sub.add_parser("to-md", help="built deck -> Markdown (lossy)")
    b.add_argument("deck_dir", type=Path)
    b.add_argument("--out", type=Path)
    args = ap.parse_args()
    if args.cmd == "from-md":
        return from_md(args.markdown, args.out, args.build)
    return to_md(args.deck_dir, args.out)


if __name__ == "__main__":
    raise SystemExit(main())
