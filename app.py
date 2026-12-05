"""The TinyFed site as one Flask app, for hosts that look for `app` at the root
of a repository:

    /           the landing page and documentation (website/)
    /example    the fall-detection example's page
    /api/...    the fall-detection example's TinyFed server

    pip install -r requirements.txt
    gunicorn app:app

The app itself is examples/fall-detection/server/wsgi.py; this file only makes
it importable from here. To use the library you need none of this: see lib/.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "lib" / "server"))  # the fedtiny package, used from source
sys.path.insert(0, str(ROOT / "examples" / "fall-detection" / "server"))

from wsgi import app  # noqa: E402,F401
