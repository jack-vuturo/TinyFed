"""The TinyFed website: a landing page at `/` and the documentation at `/docs`.

Pages are Markdown files in `content/`, listed in `nav.py`, and are rendered
once when the site is first used. There are two ways to serve it:

    from website import docs_site
    app.register_blueprint(docs_site())      # inside any Flask app

    python -m website.build out/             # or as plain files for a static host

Needs `markdown` and `pygments` (and Flask, for the blueprint).
"""
from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import markdown
from jinja2 import Environment, FileSystemLoader, select_autoescape
from markdown.extensions.toc import TocExtension
from markupsafe import Markup
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import TextLexer, get_lexer_by_name
from pygments.util import ClassNotFound

from .nav import NAV

HERE = Path(__file__).resolve().parent
REPO_URL = "https://github.com/jack-vuturo/TinyFed"
ICONS: dict[str, str] = json.loads((HERE / "icons.json").read_text(encoding="utf-8"))
LANGUAGE_NAMES = {"python": "Python", "ts": "TypeScript", "tsx": "TypeScript", "cpp": "C++", "c": "C",
                  "bash": "Terminal", "json": "JSON", "text": "", "http": "HTTP", "toml": "TOML"}


def icon(name: str, size: int = 20, cls: str = "") -> Markup:
    """An inline Tabler icon (https://tabler.io/icons, MIT)."""
    return Markup(
        f'<svg class="icon {cls}" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none" '
        f'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" '
        f'aria-hidden="true">{ICONS[name]}</svg>'
    )


def code_block(source: str, language: str = "text", title: str = "") -> str:
    """A highlighted code panel with a caption and a copy button."""
    try:
        lexer = get_lexer_by_name(language)
    except ClassNotFound:
        lexer = TextLexer()
    body = highlight(source.rstrip("\n") + "\n", lexer, HtmlFormatter(nowrap=True))
    label = title or LANGUAGE_NAMES.get(language, language)
    return (
        f'<figure class="code" data-lang="{html.escape(language)}">'
        f'<figcaption><span>{html.escape(label)}</span>'
        f'<button class="copy" type="button" aria-label="Copy code">{icon("copy", 16)}{icon("check", 16)}</button>'
        f'</figcaption><pre><code>{body}</code></pre></figure>'
    )


@dataclass
class Page:
    slug: str            # "" for the docs home, else e.g. "quickstart" or "examples/minimal"
    title: str
    description: str
    group: str
    html: str = ""
    toc: list = field(default_factory=list)
    prev: "Page | None" = None
    next: "Page | None" = None

    @property
    def url(self) -> str:
        return "/docs" + ("/" + self.slug if self.slug else "")

    @property
    def source(self) -> str:
        return f"{REPO_URL}/blob/main/website/content/{self.slug or 'index'}.md"


FENCE = re.compile(r"^```([\w+-]*)[ \t]*([^\n]*)\n(.*?)^```[ \t]*$", re.M | re.S)
STEPS = re.compile(r"^::: steps[ \t]*\n(.*?)^:::[ \t]*$", re.M | re.S)
TOKEN = re.compile(r"<p>(@@(?:CODE|STEPS)\d+@@)</p>")
FRONT = re.compile(r"\A---\n(.*?)\n---\n", re.S)
METHODS = "GET|POST|PUT|PATCH|DELETE"


def _markdown() -> markdown.Markdown:
    return markdown.Markdown(extensions=["tables", "admonition", "attr_list", "sane_lists",
                                         TocExtension(toc_depth="2-3")])


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def render_markdown(text: str) -> tuple[str, list]:
    """Markdown to HTML, plus the page's table of contents.

    Beyond plain Markdown: fenced code takes a caption after the language
    (```python server.py), and a `::: steps` block lays `###` steps out with
    their explanation on the left and their code on the right.
    """
    stash: dict[str, str] = {}

    def keep(rendered: str, kind: str) -> str:
        token = f"@@{kind}{len(stash)}@@"
        stash[token] = rendered
        return f"\n\n{token}\n\n"

    text = FENCE.sub(lambda m: keep(code_block(m.group(3), m.group(1) or "text", m.group(2).strip()), "CODE"), text)

    def steps(match: re.Match) -> str:
        out = ['<ol class="steps">']
        for number, part in enumerate(re.split(r"^### ", match.group(1), flags=re.M)[1:], 1):
            title, _, body = part.partition("\n")
            tokens = re.findall(r"@@CODE\d+@@", body)
            prose = _markdown().convert(re.sub(r"@@CODE\d+@@", "", body))
            out.append(
                f'<li class="step"><div class="step-text"><span class="step-number">{number:02d}</span>'
                f'<h3 id="{slugify(title)}">{html.escape(title.strip())}</h3>{prose}</div>'
                f'<div class="step-code">{"".join(stash[t] for t in tokens)}</div></li>'
            )
        out.append("</ol>")
        return keep("".join(out), "STEPS")

    text = STEPS.sub(steps, text)
    md = _markdown()
    out = md.convert(text)
    out = TOKEN.sub(lambda m: stash[m.group(1)], out)
    out = out.replace("<table>", '<div class="table-wrap"><table>').replace("</table>", "</table></div>")
    # `POST /api/x` alone in a paragraph is an endpoint line; a bare method in a table cell is a badge.
    out = re.sub(
        rf"<p><code>({METHODS}) (/[^<]*)</code></p>",
        lambda m: f'<p class="endpoint"><span class="method {m.group(1).lower()}">{m.group(1)}</span>'
                  f"<code>{m.group(2)}</code></p>", out)
    out = re.sub(rf"<td><code>({METHODS})</code></td>",
                 lambda m: f'<td><span class="method {m.group(1).lower()}">{m.group(1)}</span></td>', out)
    return out, md.toc_tokens


def _plain(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).strip()


class Site:
    def __init__(self, base: str = ""):
        self.base = base.rstrip("/")
        self.pages: dict[str, Page] = {}
        ordered: list[Page] = []
        for group in NAV:
            for entry in group["pages"]:
                slug = entry["slug"]
                raw = (HERE / "content" / f"{slug or 'index'}.md").read_text(encoding="utf-8")
                front = FRONT.match(raw)
                meta = dict(line.split(": ", 1) for line in front.group(1).splitlines()) if front else {}
                page = Page(slug=slug, title=meta.get("title", entry["title"]),
                            description=meta.get("description", ""), group=group["title"])
                page.html, page.toc = render_markdown(raw[front.end():] if front else raw)
                self.pages[slug] = page
                ordered.append(page)
        for before, after in zip(ordered, ordered[1:]):
            before.next, after.prev = after, before

        self.env = Environment(loader=FileSystemLoader(HERE / "templates"),
                               autoescape=select_autoescape(["html"]), trim_blocks=True, lstrip_blocks=True)
        self.env.globals.update(icon=icon, nav=NAV, repo=REPO_URL, url=self.url, pages=self.pages)

    def url(self, path: str) -> str:
        """A site path, under the base the site is published at."""
        return self.base + path if path.startswith("/") else path

    def _rebase(self, page_html: str) -> str:
        return re.sub(r'(href|src)="/(?!/)', rf'\1="{self.base}/', page_html) if self.base else page_html

    def landing(self) -> str:
        # Each snippet is one file, cut into the landing page's steps at lines holding only "// ---" or "# ---".
        snippets = {}
        for path in sorted(p for p in (HERE / "snippets").iterdir() if p.is_file()):  # a host may add __pycache__
            language = {"py": "python"}.get(path.suffix[1:], path.suffix[1:])
            parts = re.split(r"^(?://|#) ---[ \t]*\n", path.read_text(encoding="utf-8"), flags=re.M)
            snippets[path.stem] = [Markup(code_block(part, language, path.name)) for part in parts]
        return self._rebase(self.env.get_template("landing.html").render(snippets=snippets, base=self.base))

    def page(self, slug: str) -> str | None:
        page = self.pages.get(slug)
        if page is None:
            return None
        return self._rebase(self.env.get_template("docs.html").render(
            page=page, content=Markup(page.html), base=self.base))

    def not_found(self) -> str:
        return self._rebase(self.env.get_template("404.html").render(base=self.base))

    def search_index(self) -> list[dict]:
        """One entry per `##` section of every page, for the search box."""
        entries = []
        for page in self.pages.values():
            parts = re.split(r'<h2 id="([^"]+)">(.*?)</h2>', page.html)
            entries.append({"url": self.url(page.url), "page": page.title, "heading": "",
                            "group": page.group, "text": _plain(parts[0])[:600]})
            for anchor, heading, body in zip(parts[1::3], parts[2::3], parts[3::3]):
                entries.append({"url": self.url(page.url) + "#" + anchor, "page": page.title,
                                "heading": _plain(heading), "group": page.group, "text": _plain(body)[:600]})
        return entries


@lru_cache(maxsize=None)
def site(base: str = "") -> Site:
    return Site(base)


def docs_site(base: str = ""):
    """A Flask blueprint serving the landing page, the docs and their assets."""
    from flask import Blueprint, abort, jsonify

    blueprint = Blueprint("tinyfed_site", __name__, static_folder="static", static_url_path="/assets")
    built = site(base)

    @blueprint.get("/")
    def landing():
        return built.landing()

    @blueprint.get("/docs", strict_slashes=False)
    @blueprint.get("/docs/<path:slug>")
    def docs(slug: str = ""):
        page = built.page(slug.strip("/"))
        if page is None:
            abort(404)
        return page

    @blueprint.get("/search.json")
    def search():
        return jsonify(built.search_index())

    @blueprint.app_errorhandler(404)
    def not_found(error):
        from flask import request
        if request.path.startswith("/api/"):
            return jsonify(error="not found"), 404
        return built.not_found(), 404

    return blueprint
