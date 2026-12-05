---
title: HTTP API
description: The six endpoints a phone and an operator use. All requests and responses are JSON.
---

The [phone library](/docs/phone) wraps this API in `FedServer`, so most apps never call it directly. Use this page to write a client in another language, or to see exactly what crosses the network.

## Overview

| Method | Endpoint | Description |
| ------ | -------- | ----------- |
| `POST` | `/api/clients/register` | Enrol a phone and get its token |
| `GET` | `/api/model` | The current version, spec and round progress |
| `GET` | `/api/model/weights` | The current global weights |
| `POST` | `/api/updates` | Submit locally trained weights |
| `GET` | `/api/status` | Rounds and phones, for dashboards |
| `POST` | `/api/admin/aggregate` | Close the open round now |

`GET /api/health` answers `{"ok": true}` for uptime checks.

## Conventions

- **Authentication.** Submitting an update needs the phone's token as `Authorization: Bearer <token>`. Closing a round needs the admin token the same way. Reading the model and the status needs nothing.
- **Weights** are a flat little-endian float32 vector, base64 encoded: 1,210 weights are 4,840 bytes, or 6,456 base64 characters.
- **Errors** are `{"error": "<message for a person>"}` with a 4xx status.
- **Size.** Request bodies are limited to 2 MB.
- **Browsers.** Every `/api/` route allows cross-origin requests.

## Register a phone

`POST /api/clients/register`

Enrols a phone. Call it once per install and store the token: it is returned only here, and the server keeps only a hash of it.

| Body field | Type | Description |
| ---------- | ---- | ----------- |
| `name` | string | A display name, up to 64 characters. Shown on the status page. |
| `platform` | string | Free text such as `android`, up to 32 characters |
| `enroll_key` | string | Required only if the server sets `FED_ENROLL_KEY` |

```json 201 Created
{ "client_id": "9f2c41d07ab3e815", "token": "pZ3…" }
```

`403` means the enrolment key is missing or wrong.

## Model info

`GET /api/model`

Everything about the current model except its weights. Poll this to learn when a new version exists.

```json 200 OK
{
  "version": 4,
  "spec": { "name": "my-model", "learning_rate": 0.05 },
  "num_params": 1210,
  "weights_sha256": "5e1b…",
  "pending_updates": 1,
  "min_clients": 2,
  "updated_at": 1796461411.82
}
```

`pending_updates` counts the phones that have reported against this version, and the round closes when it reaches `min_clients`. `spec` is whatever the operator registered, unchanged.

## Model weights

`GET /api/model/weights`

```json 200 OK
{ "version": 4, "weights_b64": "AACAPwAAAEAAAEDA…", "weights_sha256": "5e1b…" }
```

## Submit an update

`POST /api/updates`

Submits one phone's locally trained weights. Needs the phone's token.

| Body field | Type | Description |
| ---------- | ---- | ----------- |
| `base_version` | integer | The global version this phone trained from |
| `num_samples` | integer | Labelled samples used, at least 1 |
| `weights_b64` | string | The full trained weight vector |
| `metrics` | object | Optional. Up to 32 named finite numbers; each is sample-weight averaged per round. |

```json 201 Created
{ "accepted": true, "aggregated": true, "current_version": 5, "pending_updates": 0, "min_clients": 2 }
```

`aggregated` is true when this update completed the round. `current_version` is then the new version.

A phone has one update per version. Submitting again before the round closes replaces the earlier one.

| Status | Meaning | What a client should do |
| ------ | ------- | ----------------------- |
| `400` | A field is missing or malformed, the weight count is wrong, or the weights contain NaN or infinity | Fix the request. Nothing was stored. |
| `401` | The token is unknown | Register again |
| `409` | A newer global model exists. The body includes `current_version`. | Download the latest model and train again |

## Status

`GET /api/status`

A public summary for dashboards. It never includes weights.

```json 200 OK
{
  "version": 5,
  "min_clients": 2,
  "pending_updates": 0,
  "labels": ["not_fall", "fall"],
  "rounds": [
    { "version": 5, "created_at": 1796461411.8, "num_clients": 2, "num_samples": 14,
      "metrics": { "accuracy_before": 0.57, "accuracy_after": 0.86 } }
  ],
  "clients": [
    { "name": "Sam's phone", "platform": "android", "last_seen": 1796461409.1, "updates": 3, "pending": false }
  ]
}
```

`rounds` lists the most recent 100 versions, newest first. Version 1 has `num_clients` 0. `labels` is `spec.labels` if the spec has it. A client's `pending` is true when it has reported in the open round.

## Close a round

`POST /api/admin/aggregate`

Averages whatever updates are pending, even if fewer than `min_clients` phones have reported. Needs `Authorization: Bearer <FED_ADMIN_TOKEN>`.

```json 200 OK
{ "aggregated": true, "current_version": 6 }
```

`aggregated` is false, and the version unchanged, when no updates were pending. `403` means the admin token is missing or wrong, or the server has none configured.

## A round with curl

```bash
URL=http://127.0.0.1:5001

# Register, and keep the token.
TOKEN=$(curl -s -X POST $URL/api/clients/register \
  -H 'Content-Type: application/json' \
  -d '{"name": "curl", "platform": "terminal"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')

# See what version to train from.
curl -s $URL/api/model

# Submit three float32 weights (1.0, 2.0, -3.0) trained from version 1.
curl -s -X POST $URL/api/updates \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"base_version": 1, "num_samples": 6, "weights_b64": "AACAPwAAAEAAAEDA"}'
```
