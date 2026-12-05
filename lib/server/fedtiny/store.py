"""SQLite persistence and the FedAvg round logic."""
from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import time
from contextlib import contextmanager

import numpy as np

from .modeldef import ModelDef
from .weights import weights_digest

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS models (
    version     INTEGER PRIMARY KEY,
    weights     BLOB NOT NULL,
    created_at  REAL NOT NULL,
    num_clients INTEGER NOT NULL DEFAULT 0,
    num_samples INTEGER NOT NULL DEFAULT 0,
    metrics     TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS clients (
    id          TEXT PRIMARY KEY,
    token_hash  TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    platform    TEXT NOT NULL,
    created_at  REAL NOT NULL,
    last_seen   REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS updates (
    client_id    TEXT NOT NULL REFERENCES clients(id),
    base_version INTEGER NOT NULL,
    weights      BLOB NOT NULL,
    num_samples  INTEGER NOT NULL,
    metrics      TEXT NOT NULL,
    created_at   REAL NOT NULL,
    PRIMARY KEY (client_id, base_version)
);
"""


class StaleUpdate(Exception):
    def __init__(self, current_version: int):
        super().__init__("update was trained on an old model version")
        self.current_version = current_version


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Store:
    def __init__(self, path: str, model: ModelDef, *, min_clients: int = 2,
                 max_samples_weight: int = 500, clip_norm: float = 10.0):
        self.path = path
        self.num_params = model.num_params
        self.min_clients = min_clients
        self.max_samples_weight = max_samples_weight
        self.clip_norm = clip_norm
        with self._tx() as db:
            for statement in SCHEMA.split(";"):
                if statement.strip():
                    db.execute(statement)
        with self._tx() as db:
            if db.execute("SELECT 1 FROM meta WHERE key='spec'").fetchone() is None:
                db.execute("INSERT INTO meta VALUES ('spec', ?)", (json.dumps(model.spec),))
                db.execute(
                    "INSERT INTO models (version, weights, created_at) VALUES (1, ?, ?)",
                    (model.initial_weights.astype("<f4").tobytes(), time.time()),
                )
            stored = len(self._latest(db)["weights"]) // 4
        if stored != model.num_params:
            raise RuntimeError(
                f"{path} holds a model with {stored} weights but this server was started "
                f"with one of {model.num_params}. Use a new database file for a new model."
            )

    @contextmanager
    def _tx(self):
        """One write transaction. BEGIN IMMEDIATE serialises writers across
        threads and processes, so a round can never be aggregated twice."""
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.execute("COMMIT")
        except BaseException:
            if db.in_transaction:
                db.execute("ROLLBACK")
            raise
        finally:
            db.close()

    # ---- reads -----------------------------------------------------------
    def spec(self, db=None) -> dict:
        if db is None:
            with self._tx() as db:
                return self.spec(db)
        return json.loads(db.execute("SELECT value FROM meta WHERE key='spec'").fetchone()[0])

    @staticmethod
    def _latest(db) -> sqlite3.Row:
        return db.execute("SELECT * FROM models ORDER BY version DESC LIMIT 1").fetchone()

    def current(self) -> tuple[int, np.ndarray]:
        with self._tx() as db:
            row = self._latest(db)
        return row["version"], np.frombuffer(row["weights"], dtype="<f4")

    def model_info(self) -> dict:
        with self._tx() as db:
            row = self._latest(db)
            spec = self.spec(db)
            pending = db.execute(
                "SELECT COUNT(*) FROM updates WHERE base_version=?", (row["version"],)
            ).fetchone()[0]
        weights = np.frombuffer(row["weights"], dtype="<f4")
        return {
            "version": row["version"],
            "spec": spec,
            "num_params": int(weights.size),
            "weights_sha256": weights_digest(weights),
            "pending_updates": pending,
            "min_clients": self.min_clients,
            "updated_at": row["created_at"],
        }

    def status(self) -> dict:
        with self._tx() as db:
            latest = self._latest(db)
            rounds = [
                {
                    "version": r["version"],
                    "created_at": r["created_at"],
                    "num_clients": r["num_clients"],
                    "num_samples": r["num_samples"],
                    "metrics": json.loads(r["metrics"]),
                }
                for r in db.execute(
                    "SELECT version, created_at, num_clients, num_samples, metrics "
                    "FROM models ORDER BY version DESC LIMIT 100"
                )
            ]
            clients = [
                {
                    "name": r["name"],
                    "platform": r["platform"],
                    "last_seen": r["last_seen"],
                    "updates": r["n"],
                    "pending": bool(r["pending"]),
                }
                for r in db.execute(
                    "SELECT c.name, c.platform, c.last_seen, COUNT(u.client_id) AS n, "
                    "SUM(u.base_version = ?) AS pending "
                    "FROM clients c LEFT JOIN updates u ON u.client_id = c.id "
                    "GROUP BY c.id ORDER BY c.last_seen DESC",
                    (latest["version"],),
                )
            ]
        return {
            "version": latest["version"],
            "min_clients": self.min_clients,
            "pending_updates": sum(c["pending"] for c in clients),
            "rounds": rounds,
            "clients": clients,
            "labels": self.spec().get("labels", []),
        }

    # ---- clients ---------------------------------------------------------
    def register(self, name: str, platform: str) -> tuple[str, str]:
        client_id, token = secrets.token_hex(8), secrets.token_urlsafe(32)
        now = time.time()
        with self._tx() as db:
            db.execute(
                "INSERT INTO clients VALUES (?, ?, ?, ?, ?, ?)",
                (client_id, _hash(token), name, platform, now, now),
            )
        return client_id, token

    def authenticate(self, token: str) -> str | None:
        with self._tx() as db:
            row = db.execute(
                "SELECT id FROM clients WHERE token_hash=?", (_hash(token),)
            ).fetchone()
            if row is None:
                return None
            db.execute("UPDATE clients SET last_seen=? WHERE id=?", (time.time(), row["id"]))
            return row["id"]

    # ---- federated averaging --------------------------------------------
    def submit(self, client_id: str, base_version: int, weights: np.ndarray,
               num_samples: int, metrics: dict) -> dict:
        """Store one client's locally trained weights; aggregate if the round is full."""
        with self._tx() as db:
            latest = self._latest(db)
            if base_version != latest["version"]:
                raise StaleUpdate(latest["version"])
            db.execute(
                "INSERT OR REPLACE INTO updates VALUES (?, ?, ?, ?, ?, ?)",
                (client_id, base_version, weights.astype("<f4").tobytes(), num_samples,
                 json.dumps(metrics), time.time()),
            )
            pending = db.execute(
                "SELECT COUNT(*) FROM updates WHERE base_version=?", (base_version,)
            ).fetchone()[0]
            aggregated = pending >= self.min_clients
            version = self._aggregate(db, latest) if aggregated else latest["version"]
        return {"aggregated": aggregated, "current_version": version,
                "pending_updates": 0 if aggregated else pending,
                "min_clients": self.min_clients}

    def force_aggregate(self) -> dict:
        with self._tx() as db:
            latest = self._latest(db)
            pending = db.execute(
                "SELECT COUNT(*) FROM updates WHERE base_version=?", (latest["version"],)
            ).fetchone()[0]
            if pending == 0:
                return {"aggregated": False, "current_version": latest["version"]}
            return {"aggregated": True, "current_version": self._aggregate(db, latest)}

    def _aggregate(self, db, latest: sqlite3.Row) -> int:
        """FedAvg: new = base + sum(n_k * clip(w_k - base)) / sum(n_k)."""
        base = np.frombuffer(latest["weights"], dtype="<f4").astype(np.float64)
        rows = db.execute(
            "SELECT weights, num_samples, metrics FROM updates WHERE base_version=?",
            (latest["version"],),
        ).fetchall()
        total_delta = np.zeros_like(base)
        total_weight = 0
        sums: dict[str, float] = {}
        seen: dict[str, float] = {}  # clients need not all report the same metrics
        for row in rows:
            delta = np.frombuffer(row["weights"], dtype="<f4").astype(np.float64) - base
            norm = float(np.linalg.norm(delta))
            if self.clip_norm > 0 and norm > self.clip_norm:
                delta *= self.clip_norm / norm
            # Cap a single client's influence so one large dataset cannot dominate.
            weight = min(row["num_samples"], self.max_samples_weight)
            total_delta += weight * delta
            total_weight += weight
            for key, value in json.loads(row["metrics"]).items():
                sums[key] = sums.get(key, 0.0) + weight * value
                seen[key] = seen.get(key, 0.0) + weight
        new = (base + total_delta / total_weight).astype("<f4")
        version = latest["version"] + 1
        db.execute(
            "INSERT INTO models VALUES (?, ?, ?, ?, ?, ?)",
            (version, new.tobytes(), time.time(), len(rows),
             sum(r["num_samples"] for r in rows),
             json.dumps({k: v / seen[k] for k, v in sums.items()})),
        )
        return version
