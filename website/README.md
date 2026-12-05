# The TinyFed website

The documentation site and landing page. Pages are Markdown files in
[`content`](content); a small Python package renders them once at startup.

| Path | What it is |
| ---- | ---------- |
| `content/*.md` | One file per docs page. The front matter holds the title and description. |
| `nav.py` | The sidebar: which pages exist and in what order |
| `templates/` | The page shells: landing page, docs page, 404 |
| `static/` | The stylesheet, the script for search and the sidebar, the landing page's 3D scene (`scene.js`), the favicon |
| `snippets/` | The code shown on the landing page |
| `icons.json` | The [Tabler icons](https://tabler.io/icons) the site uses, as SVG paths (MIT licence) |

## Run it

The fall-detection example's server serves the site, so one app has the docs at
`/` and `/docs`, the example's page at `/example` and its API under `/api`.
From the repository's root:

```bash
pip install -r requirements.txt
flask --app app run --port 5055 --debug
```

Restart the server after editing a page: pages are rendered once, at startup.

## Publish it without a server

```bash
python -m website.build out/
python -m website.build out/ --base /my-repo     # when it lives under a sub-path
```

This writes plain HTML for any static host. The `/example` page and the API are
not included, because they need the server.

## Writing a page

Add `content/my-page.md` with `title` and `description` front matter, then add
its slug to `nav.py`. Ordinary Markdown works, plus:

- A fenced code block can name its file after the language: ` ```python server.py `.
- `::: steps` to `:::` wraps a numbered walkthrough. Each `###` heading inside
  starts a step, with its text on the left and its code on the right.
- `!!! note "Title"` and `!!! warning "Title"` make callouts.
- A paragraph holding only `` `POST /api/something` `` becomes an endpoint bar.

Link to other pages as `/docs/<slug>`. The build rewrites them for a sub-path.
