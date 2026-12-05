---
title: Deploying
description: Running a TinyFed server where phones can reach it, from a laptop on the Wi-Fi to a hosted service.
---

A TinyFed server is an ordinary Flask (WSGI) app. Anything that hosts one can host it.

## On your own network

For a bench test, run the server on a laptop and point phones at its address on the Wi-Fi:

```bash
flask --app server run --host 0.0.0.0 --port 5055
```

Phones then use `http://<laptop's address>:5055`. Plain HTTP to a local address has to be allowed in the app: Android needs cleartext traffic enabled and iOS needs local networking allowed. The fall-detection app's `app.json` shows both.

## Behind a real web server

Flask's built-in server is for development. For anything longer-lived, use gunicorn behind HTTPS:

```bash
pip install -e 'lib/server[serve]'
gunicorn -b 0.0.0.0:8000 -w 2 server:app
```

Put a reverse proxy with a certificate in front of it. Phone tokens and updates travel in request headers and bodies, so **use HTTPS for any server on the internet**.

## Checklist before real phones join

| Setting | Why |
| ------- | --- |
| `FED_ENROLL_KEY` | Without it, anyone who finds the address can register a phone and submit updates |
| `FED_ADMIN_TOKEN` | Lets you close a round by hand. Leave it empty to disable the endpoint. |
| `FED_MIN_CLIENTS` | The default of 2 suits a demo. More phones per round gives a steadier average. |
| `FED_DATABASE` | A path on a disk that survives restarts, or a Postgres URL |

## Hosts without a disk

Serverless hosts start from a clean filesystem, so SQLite's file would vanish. Use Postgres there:

```bash
pip install -e 'lib/server[postgres]'
export DATABASE_URL=postgresql://user:password@host/dbname
export FED_DB_SCHEMA=tinyfed          # optional: keep the tables in their own schema
```

The server creates its tables on first start. `FED_DATABASE` takes priority over `DATABASE_URL` when both are set.

## This site

The site you are reading and the fall-detection example are one Flask app, so they deploy together:

| Path | What serves it |
| ---- | -------------- |
| `/` and `/docs` | This documentation, rendered from `website/content` |
| `/example` | The fall-detection example's page, `examples/fall-detection/server/site.html` |
| `/api/...` | The fall-detection example's TinyFed server |

The repository's root holds an `app.py` that exposes that app and a `requirements.txt` for it, for hosts that look for a Flask app at the root of a repository:

```bash
pip install -r requirements.txt
gunicorn app:app
```

!!! note "Not yet verified on a host"
    This layout runs locally under gunicorn. It has not been deployed to a hosting provider since the documentation site was added.

The documentation can also be published without a server:

```bash
python -m website.build out/
```

That writes plain HTML for any static host. The `/example` page and the API are not included, because they need the server.

## Updating a running deployment

- **New app or firmware, same model size**: nothing to do on the server.
- **Changed spec** (a learning rate, a threshold): the spec is stored on first start, so point the server at a new database, or edit the stored spec in the `meta` table.
- **Changed model size**: use a new database and reflash the devices. The server refuses to start an existing database with a model of a different size.
