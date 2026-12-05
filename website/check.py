"""Checks that every link inside the website leads somewhere.

    python -m website.check

Renders every page and follows each internal link and anchor. Exits with an
error naming each broken one.
"""
from __future__ import annotations

import re
import sys

from . import HERE, Site

# Served by the example's server, not by this package.
SERVED_ELSEWHERE = ("/example", "/api/")


def broken_links() -> list[str]:
    built = Site()
    pages = {"/": built.landing()}
    for slug in built.pages:
        pages[f"/docs/{slug}" if slug else "/docs"] = built.page(slug)

    ids = {path: set(re.findall(r'\bid="([^"]+)"', html)) for path, html in pages.items()}
    problems = []
    for path, html in pages.items():
        for href in sorted(set(re.findall(r'href="([^"]+)"', html))):
            if re.match(r"[a-z]+:", href):
                continue
            target, _, anchor = href.partition("#")
            target = target.rstrip("/") or ("/" if target else path)
            if target.startswith(SERVED_ELSEWHERE) or target == "/search.json":
                continue
            if target.startswith("/assets/"):
                if not (HERE / "static" / target[len("/assets/"):]).is_file():
                    problems.append(f"{path}: missing file {href}")
            elif target not in pages:
                problems.append(f"{path}: no page at {href}")
            elif anchor and anchor not in ids[target]:
                problems.append(f"{path}: no heading #{anchor} on {target}")
    return problems


if __name__ == "__main__":
    found = broken_links()
    for line in found:
        print(line, file=sys.stderr)
    print(f"{len(found)} broken links" if found else "Every internal link leads somewhere.")
    sys.exit(1 if found else 0)
