import numpy as np
import pytest

from fedserver import create_app
from fedserver import model as M

METRICS = {"loss_before": 1.6, "accuracy_before": 0.2, "loss_after": 0.9, "accuracy_after": 0.7}


@pytest.fixture
def client(tmp_path):
    app = create_app({"DATABASE": str(tmp_path / "t.sqlite3"), "MIN_CLIENTS": 2,
                      "ADMIN_TOKEN": "admin", "CLIP_NORM": 0, "SEED": 0, "TESTING": True})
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
    assert info["num_params"] == M.num_params(info["spec"]) == 1210


def test_first_model_leans_towards_asking(client):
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
    app = create_app({"DATABASE": str(tmp_path / "c.sqlite3"), "MIN_CLIENTS": 1,
                      "CLIP_NORM": 1.0, "SEED": 0})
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
    app = create_app({"DATABASE": str(tmp_path / "e.sqlite3"), "ENROLL_KEY": "s3"})
    c = app.test_client()
    assert c.post("/api/clients/register", json={}).status_code == 403
    assert c.post("/api/clients/register", json={"enroll_key": "s3"}).status_code == 201
