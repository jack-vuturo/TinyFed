"""Fall-detection server: the TinyFed server with the fall model plugged in.

    /example    this example's website (site.html): the live model and its admin control
    /api/...    the TinyFed API the phones use
    /           the TinyFed documentation site, when this runs from a checkout of the
                repository (it lives in /website); otherwise a redirect to /example
"""
import sys
from pathlib import Path

from flask import redirect

from fedtiny import create_app
from fedtiny.layers import layer_model

from fall_model import SPEC

HERE = Path(__file__).resolve().parent

app = create_app(layer_model(SPEC), home=str(HERE / "site.html"), home_path="/example")

def docs():
    """The documentation site's blueprint, or None when this server runs without
    the rest of the repository or without the packages that render it."""
    repo = HERE.parents[2]
    if not (repo / "website" / "__init__.py").exists():
        return None
    sys.path.insert(0, str(repo))
    try:
        from website import docs_site
    except ImportError:  # Markdown or Pygments is not installed
        return None
    return docs_site()


site = docs()
if site is not None:
    app.register_blueprint(site)
else:
    app.add_url_rule("/", "root", lambda: redirect("/example"))

if __name__ == "__main__":
    # 0.0.0.0 so phones on the same Wi-Fi can reach the server.
    app.run(host="0.0.0.0", port=5000)
