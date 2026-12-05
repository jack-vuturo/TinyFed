import os
import uuid

import numpy as np
import pytest

import fedtiny as M
from fedtiny import ModelDef, create_app
from fedtiny.layers import layer_model, num_params

# A small conv net described by layers, as the fall-detection example uses.
SPEC = {
    "name": "test-cnn",
    "input": {"window": 100, "channels": 6},
    "labels": ["no", "yes"],
    "layers": [
        {"type": "conv1d", "filters": 8, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "conv1d", "filters": 16, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "global_avg_pool1d"},
        {"type": "dense", "units": 16, "activation": "relu"},
        {"type": "dense", "units": "num_labels", "activation": "softmax"},
    ],
    "output_bias_init": [0.0, 1.0],
}
MODEL = layer_model(SPEC, seed=0)

METRICS = {"loss_before": 1.6, "accuracy_before": 0.2, "loss_after": 0.9, "accuracy_after": 0.7}


@pytest.fixture
def client(tmp_path):
    # FED_TEST_DATABASE=postgresql://... runs the same tests against Postgres.
    database = os.environ.get("FED_TEST_DATABASE") or str(tmp_path / "t.sqlite3")
    schema = f"t_{uuid.uuid4().hex}" if database.startswith("postgres") else ""
    if schema:
        import psycopg
        with psycopg.connect(database, autocommit=True) as conn:
            conn.execute(f'CREATE SCHEMA "{schema}"')
    app = create_app(MODEL, {"DATABASE": database, "DB_SCHEMA": schema, "MIN_CLIENTS": 2,
                      "ADMIN_TOKEN": "admin", "CLIP_NORM": 0, "TESTING": True})
    return app.test_client()


def register(client, name="p"):
    return client.post("/api/clients/register", json={"name": name}).get_json()["token"]


def weights(client):
    body = client.get("/api/model/weights").get_json()
    n = client.get("/api/model").get_json()["num_params"]
    return body["version"], M.decode_weights(body["weights_b64"], n)


def submit(client, token, version, w, n=10):
    return client.post("/api/updates", headers={"Authorization": f"Bearer {token}"},
                       json={"base_version": version, "num_samples": n,
                             "weights_b64": M.encode_weights(w), "metrics": METRICS})


def test_spec_matches_param_count(client):
    info = client.get("/api/model").get_json()
    assert info["version"] == 1
    assert info["num_params"] == num_params(info["spec"]) == 1210


def test_output_bias_init_is_applied(client):
    _, w = weights(client)
    assert list(w[-2:]) == [0.0, 1.0]


def test_fedavg_is_sample_weighted(client):
    a, b = register(client, "a"), register(client, "b")
    version, base = weights(client)
    first = submit(client, a, version, base + 1.0, n=10).get_json()
    assert first == {"accepted": True, "aggregated": False, "current_version": 1,
                     "pending_updates": 1, "min_clients": 2}
    second = submit(client, b, version, base + 4.0, n=30).get_json()
    assert second["aggregated"] and second["current_version"] == 2
    _, new = weights(client)
    np.testing.assert_allclose(new, base + (10 * 1 + 30 * 4) / 40, rtol=1e-5)
    rounds = client.get("/api/status").get_json()["rounds"]
    assert rounds[0]["num_clients"] == 2 and rounds[0]["num_samples"] == 40
    assert rounds[0]["metrics"]["accuracy_after"] == pytest.approx(0.7)


def test_same_client_twice_does_not_fill_a_round(client):
    a = register(client)
    version, base = weights(client)
    submit(client, a, version, base + 1)
    again = submit(client, a, version, base + 2).get_json()
    assert not again["aggregated"] and again["pending_updates"] == 1


def test_stale_update_is_rejected(client):
    a, b = register(client), register(client)
    version, base = weights(client)
    submit(client, a, version, base)
    submit(client, b, version, base)
    res = submit(client, a, version, base)
    assert res.status_code == 409 and res.get_json()["current_version"] == 2


def test_rejects_bad_input(client):
    a = register(client)
    version, base = weights(client)
    assert submit(client, "nope", version, base).status_code == 401
    assert submit(client, a, version, base[:-1]).status_code == 400
    bad = base.copy()
    bad[0] = np.nan
    assert submit(client, a, version, bad).status_code == 400
    assert submit(client, a, version, base, n=0).status_code == 400


def test_clipping_limits_an_outlier(tmp_path):
    app = create_app(MODEL, {"DATABASE": str(tmp_path / "c.sqlite3"), "MIN_CLIENTS": 1,
                             "CLIP_NORM": 1.0})
    c = app.test_client()
    version, base = weights(c)
    submit(c, register(c), version, base + 100.0)
    _, new = weights(c)
    assert np.linalg.norm(new - base) == pytest.approx(1.0, rel=1e-4)


def test_admin_aggregate(client):
    a = register(client)
    version, base = weights(client)
    submit(client, a, version, base + 1)
    assert client.post("/api/admin/aggregate").status_code == 403
    res = client.post("/api/admin/aggregate", headers={"Authorization": "Bearer admin"})
    assert res.get_json() == {"aggregated": True, "current_version": 2}


def test_enroll_key(tmp_path):
    app = create_app(MODEL, {"DATABASE": str(tmp_path / "e.sqlite3"), "ENROLL_KEY": "s3"})
    c = app.test_client()
    assert c.post("/api/clients/register", json={}).status_code == 403
    assert c.post("/api/clients/register", json={"enroll_key": "s3"}).status_code == 201


# ---- Any model: the server only sees a flat vector -----------------------------

def test_any_flat_model_with_its_own_spec_and_metrics(tmp_path):
    model = ModelDef(initial_weights=np.arange(7, dtype=np.float32),
                     spec={"name": "keyword-spotter", "anything": {"the": "clients need"}})
    c = create_app(model, {"DATABASE": str(tmp_path / "m.sqlite3"), "MIN_CLIENTS": 2,
                           "CLIP_NORM": 0}).test_client()
    info = c.get("/api/model").get_json()
    assert info["num_params"] == 7 and info["spec"] == model.spec
    version, base = weights(c)
    np.testing.assert_array_equal(base, np.arange(7))

    def send(token, w, n, metrics):
        return c.post("/api/updates", headers={"Authorization": f"Bearer {token}"},
                      json={"base_version": version, "num_samples": n,
                            "weights_b64": M.encode_weights(w), "metrics": metrics})

    a, b = register(c), register(c)
    assert send(a, base + 2, 10, {"f1": 0.5, "only_a": 1.0}).status_code == 201
    assert send(b, base, 30, {"f1": 0.9}).status_code == 201
    _, new = weights(c)
    np.testing.assert_allclose(new, base + 0.5, rtol=1e-6)
    metrics = c.get("/api/status").get_json()["rounds"][0]["metrics"]
    assert metrics["f1"] == pytest.approx(0.8) and metrics["only_a"] == pytest.approx(1.0)


def test_metrics_are_optional_but_must_be_numbers(client):
    a = register(client)
    version, base = weights(client)
    post = lambda body: client.post("/api/updates", headers={"Authorization": f"Bearer {a}"},
                                    json={"base_version": version, "num_samples": 5,
                                          "weights_b64": M.encode_weights(base), **body})
    assert post({}).status_code == 201
    assert post({"metrics": {"loss": "low"}}).status_code == 400
    assert post({"metrics": [1, 2]}).status_code == 400


def test_database_of_a_different_model_is_refused(tmp_path):
    path = str(tmp_path / "d.sqlite3")
    create_app(MODEL, {"DATABASE": path})
    with pytest.raises(RuntimeError, match="new database"):
        create_app(ModelDef(initial_weights=np.zeros(3, dtype=np.float32)), {"DATABASE": path})


def test_front_page_can_move_off_the_root(tmp_path):
    page = tmp_path / "home.html"
    page.write_text("<h1>mine</h1>")

    def make(name):
        return create_app(MODEL, {"DATABASE": str(tmp_path / name), "TESTING": True},
                          home=str(page), home_path="/example")

    client = make("a.sqlite3").test_client()
    assert client.get("/example").get_data(as_text=True) == "<h1>mine</h1>"
    assert client.get("/").status_code == 404
    assert client.get("/api/model").status_code == 200
    # `/` is left for the application.
    app = make("b.sqlite3")
    app.add_url_rule("/", "root", lambda: "docs")
    assert app.test_client().get("/").get_data(as_text=True) == "docs"
