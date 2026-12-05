"""Flask app: client registration, the model registry and the update endpoint."""
from __future__ import annotations

import hmac
import math
import os

from flask import Flask, jsonify, render_template, request
from flask_cors import CORS

from .modeldef import ModelDef
from .store import StaleUpdate, Store
from .weights import decode_weights, encode_weights, weights_digest

MAX_METRICS = 32


def _parse_metrics(raw) -> dict[str, float]:
    """Clients may report any named numbers; each is sample-weight averaged per round."""
    if raw is None:
        return {}
    if not isinstance(raw, dict) or len(raw) > MAX_METRICS:
        raise ValueError(f"metrics must be an object with at most {MAX_METRICS} numbers")
    metrics = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not 0 < len(key) <= 64:
            raise ValueError("metric names must be 1 to 64 characters")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError("metrics must be finite numbers")
        metrics[key] = float(value)
    return metrics


def create_app(model: ModelDef, config: dict | None = None, *, home: str | None = None,
               home_path: str = "/") -> Flask:
    """Build the server for one model.

    `model` supplies version 1 and the spec on first start; after that the
    database is the source of truth. Settings come from `FED_*` environment
    variables, overridden by `config`. `home` is the path of an HTML file to
    serve at `/` in place of the built-in dashboard, for an application that
    wants its own front page; it can use the same `/api/status` the dashboard does.
    `home_path` is where that front page (or the dashboard) is served. Anywhere
    but `/` leaves `/` free for the application to add a route of its own.
    """
    if not home_path.startswith("/"):
        raise ValueError("home_path must start with /")
    home_html = None
    if home is not None:
        with open(home, encoding="utf-8") as f:
            home_html = f.read()

    app = Flask(__name__)
    app.config.update(
        # A file path uses SQLite; a postgres:// URL uses Postgres (needed on hosts
        # without a persistent disk, such as Vercel).
        DATABASE=os.environ.get("FED_DATABASE") or os.environ.get("DATABASE_URL") or "fed.sqlite3",
        DB_SCHEMA=os.environ.get("FED_DB_SCHEMA", ""),
        # Aggregate a round as soon as this many different clients have reported.
        MIN_CLIENTS=int(os.environ.get("FED_MIN_CLIENTS", "2")),
        MAX_SAMPLES_WEIGHT=int(os.environ.get("FED_MAX_SAMPLES_WEIGHT", "500")),
        CLIP_NORM=float(os.environ.get("FED_CLIP_NORM", "10")),
        ADMIN_TOKEN=os.environ.get("FED_ADMIN_TOKEN", ""),
        # If set, clients must send this shared key to register.
        ENROLL_KEY=os.environ.get("FED_ENROLL_KEY", ""),
        MAX_CONTENT_LENGTH=2 * 1024 * 1024,
    )
    app.config.update(config or {})
    CORS(app, resources={r"/api/*": {"origins": "*"}})

    store = Store(
        app.config["DATABASE"],
        model,
        min_clients=app.config["MIN_CLIENTS"],
        max_samples_weight=app.config["MAX_SAMPLES_WEIGHT"],
        clip_norm=app.config["CLIP_NORM"],
        schema=app.config["DB_SCHEMA"],
    )
    app.extensions["fed_store"] = store

    def bad(message: str, status: int = 400, **extra):
        return jsonify(error=message, **extra), status

    def bearer() -> str:
        header = request.headers.get("Authorization", "")
        return header[7:] if header.startswith("Bearer ") else ""

    @app.get(home_path)
    def dashboard():
        if home_html is not None:
            return home_html  # served as it is, not as a template
        return render_template("dashboard.html")

    @app.get("/api/health")
    def health():
        return jsonify(ok=True)

    @app.get("/api/status")
    def status():
        return jsonify(store.status())

    @app.post("/api/clients/register")
    def register():
        body = request.get_json(silent=True) or {}
        key = app.config["ENROLL_KEY"]
        if key and not hmac.compare_digest(str(body.get("enroll_key", "")), key):
            return bad("enrollment key is missing or wrong", 403)
        name = str(body.get("name") or "client")[:64]
        platform = str(body.get("platform") or "unknown")[:32]
        client_id, token = store.register(name, platform)
        return jsonify(client_id=client_id, token=token), 201

    @app.get("/api/model")
    def model_info():
        return jsonify(store.model_info())

    @app.get("/api/model/weights")
    def model_weights():
        version, weights = store.current()
        return jsonify(version=version, weights_b64=encode_weights(weights),
                       weights_sha256=weights_digest(weights))

    @app.post("/api/updates")
    def submit_update():
        client_id = store.authenticate(bearer())
        if client_id is None:
            return bad("unknown client token; register this client again", 401)
        body = request.get_json(silent=True) or {}
        try:
            base_version = int(body["base_version"])
            num_samples = int(body["num_samples"])
            metrics = _parse_metrics(body.get("metrics"))
            weights = decode_weights(body["weights_b64"], store.num_params)
        except (KeyError, TypeError) as exc:
            return bad(f"missing or malformed field: {exc}")
        except ValueError as exc:
            return bad(str(exc))
        if num_samples < 1:
            return bad("num_samples must be at least 1")
        try:
            result = store.submit(client_id, base_version, weights, num_samples, metrics)
        except StaleUpdate as exc:
            return bad("this update was trained on an old model; download the "
                       "latest model and train again", 409,
                       current_version=exc.current_version)
        return jsonify(accepted=True, **result), 201

    @app.post("/api/admin/aggregate")
    def admin_aggregate():
        admin = app.config["ADMIN_TOKEN"]
        if not admin or not hmac.compare_digest(bearer(), admin):
            return bad("admin token required", 403)
        return jsonify(store.force_aggregate())

    return app
