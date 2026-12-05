---
title: Server library
description: The Python package that registers phones, checks their updates and averages each round into a new model version.
---

`fedtiny` is a small Flask application factory. You give it version 1 of the model and a spec. It gives you an app with the [HTTP API](/docs/http-api) the phones use, FedAvg rounds, a database and a dashboard.

The server never runs your model. It stores, validates and averages flat float32 vectors.

## Install

```bash
pip install -e lib/server                 # from a checkout of the repository
pip install -e 'lib/server[postgres]'     # with the Postgres driver
```

It needs Python 3.10 or newer and depends on Flask, flask-cors and NumPy.

## A complete server

```python server.py
import numpy as np
from fedtiny import ModelDef, create_app

app = create_app(ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),      # version 1, any length
    spec={"name": "my-model", "learning_rate": 0.05},   # handed to phones unchanged
))

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)                   # 0.0.0.0 so phones on the Wi-Fi can reach it
```

```bash
python server.py
```

Open `http://localhost:5000` for the dashboard: the current version, the progress of the open round, past rounds with their metrics, and the phones that have registered.

!!! note "Port 5000 on a Mac"
    macOS usually gives port 5000 to AirPlay Receiver. Use another port, for example `flask --app server run --host 0.0.0.0 --port 5055`.

## create_app

```python
create_app(model: ModelDef, config: dict | None = None, *,
           home: str | None = None, home_path: str = "/") -> Flask
```

| Argument | Meaning |
| -------- | ------- |
| `model` | Version 1 and the spec. Used on first start only; after that the database is the source of truth. |
| `config` | Settings, as the table below without the `FED_` prefix. Overrides the environment. |
| `home` | Path of an HTML file to serve in place of the built-in dashboard. It can read the same [`/api/status`](/docs/http-api#status) the dashboard does. |
| `home_path` | Where that front page is served. Anything but `/` leaves `/` free for a route of your own. |

`ModelDef(initial_weights, spec={})` checks that the weights are finite and flattens them to float32. For models described as layers, [`layer_model(spec)`](/docs/models#layer-specs) builds one.

## Settings

Set these as environment variables, or pass them in `config` without the prefix: `create_app(model, {"MIN_CLIENTS": 3})`.

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `FED_MIN_CLIENTS` | `2` | Different phones that must report before a round is averaged |
| `FED_ENROLL_KEY` | empty | If set, phones must send this key to register |
| `FED_ADMIN_TOKEN` | empty | Enables [`POST /api/admin/aggregate`](/docs/http-api#close-a-round) to close a round early |
| `FED_CLIP_NORM` | `10` | L2 clip on each phone's weight change. `0` turns it off. |
| `FED_MAX_SAMPLES_WEIGHT` | `500` | Cap on one phone's weight in the average |
| `FED_DATABASE` | `fed.sqlite3` | A SQLite file path, or a `postgresql://` URL |
| `DATABASE_URL` | none | Used when `FED_DATABASE` is not set, as many hosts provide it |
| `FED_DB_SCHEMA` | empty | Postgres only: keep the tables in this schema |

## The database

Four tables hold everything: the stored spec, every model version with its metrics, the registered phones (with a hash of each token, never the token), and the pending updates.

- **One database, one model.** The model and spec are stored on first start. Starting an existing database with a model of a different size is refused, so use a new database for a new model.
- **SQLite** is the default and needs nothing. Rounds are serialised across threads and processes, so several gunicorn workers on one machine are safe.
- **Postgres** is for hosts with no disk of their own. Install the `postgres` extra and set the URL.

## Your own front page

The fall-detection example replaces the dashboard with its own page and serves it away from the root:

```python
app = create_app(layer_model(SPEC), home="site.html", home_path="/example")
```

The file is served as it is, not as a template. The API routes are unaffected by `home_path`.

## Tests

```bash
cd lib/server
pip install -e '.[test]'
python -m pytest
```

Set `FED_TEST_DATABASE=postgresql://...` to run the same tests against Postgres.
