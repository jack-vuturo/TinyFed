"""Flask app for the federated learning server."""
from __future__ import annotations

import hmac
import math
import os

from flask import Flask, jsonify, render_template, request
from flask_cors import CORS

from . import model as M
from .store import StaleUpdate, Store

METRIC_KEYS = ("loss_before", "accuracy_before", "loss_after", "accuracy_after")


def create_app(config: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config.update(
        DATABASE=os.environ.get("FED_DATABASE", "fed.sqlite3"),
        # Aggregate a round as soon as this many different phones have reported.
        MIN_CLIENTS=int(os.environ.get("FED_MIN_CLIENTS", "2")),
        MAX_SAMPLES_WEIGHT=int(os.environ.get("FED_MAX_SAMPLES_WEIGHT", "500")),
        CLIP_NORM=float(os.environ.get("FED_CLIP_NORM", "10")),
        ADMIN_TOKEN=os.environ.get("FED_ADMIN_TOKEN", ""),
        # If set, phones must send this shared key to register.
        ENROLL_KEY=os.environ.get("FED_ENROLL_KEY", ""),
        SEED=None,
        MAX_CONTENT_LENGTH=2 * 1024 * 1024,
    )
    app.config.update(config or {})
    CORS(app, resources={r"/api/*": {"origins": "*"}})

    store = Store(
        app.config["DATABASE"],
        min_clients=app.config["MIN_CLIENTS"],
        max_samples_weight=app.config["MAX_SAMPLES_WEIGHT"],
        clip_norm=app.config["CLIP_NORM"],
        seed=app.config["SEED"],
    )
    app.extensions["fed_store"] = store

    def bad(message: str, status: int = 400, **extra):
        return jsonify(error=message, **extra), status

    def bearer() -> str:
        header = request.headers.get("Authorization", "")
        return header[7:] if header.startswith("Bearer ") else ""

    @app.get("/")
    def dashboard():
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
        name = str(body.get("name") or "phone")[:64]
        platform = str(body.get("platform") or "unknown")[:32]
        client_id, token = store.register(name, platform)
        return jsonify(client_id=client_id, token=token), 201

    @app.get("/api/model")
    def model_info():
        return jsonify(store.model_info())

    @app.get("/api/model/weights")
    def model_weights():
        version, weights = store.current()
        return jsonify(version=version, weights_b64=M.encode_weights(weights),
                       weights_sha256=M.weights_digest(weights))

    @app.post("/api/updates")
    def submit_update():
        client_id = store.authenticate(bearer())
        if client_id is None:
            return bad("unknown client token; register this phone again", 401)
        body = request.get_json(silent=True) or {}
        try:
            base_version = int(body["base_version"])
            num_samples = int(body["num_samples"])
            metrics = {k: float(body["metrics"][k]) for k in METRIC_KEYS}
            weights = M.decode_weights(body["weights_b64"], M.num_params(store.spec()))
        except (KeyError, TypeError) as exc:
            return bad(f"missing or malformed field: {exc}")
        except ValueError as exc:
            return bad(str(exc))
        if num_samples < 1:
            return bad("num_samples must be at least 1")
        if not all(math.isfinite(v) for v in metrics.values()):
            return bad("metrics must be finite numbers")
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
