"""Writes the website as plain files, for any static host.

    python -m website.build out/
    python -m website.build out/ --base /my-repo     # published under a sub-path

The example server's live pages (/example and the API) are not part of this:
they need the server. See website/README.md.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from . import HERE, Site


def build(out: Path, base: str = "") -> int:
    built = Site(base)
    out.mkdir(parents=True, exist_ok=True)
    files = {"index.html": built.landing(), "404.html": built.not_found(),
             "search.json": json.dumps(built.search_index())}
    for slug in built.pages:
        files[f"docs/{slug}/index.html" if slug else "docs/index.html"] = built.page(slug)
    for name, text in files.items():
        target = out / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    shutil.copytree(HERE / "static", out / "assets", dirs_exist_ok=True)
    return len(files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("out", type=Path)
    parser.add_argument("--base", default="", help="path the site is published under, such as /my-repo")
    args = parser.parse_args()
    print(f"Wrote {build(args.out, args.base)} pages to {args.out}")
