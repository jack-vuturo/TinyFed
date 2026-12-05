import numpy as np

from fedtiny.layers import layer_model, num_params

from fall_model import SPEC


def test_matches_the_firmware():
    # FALL_NUM_PARAMS in ../firmware/FedTinyFall/fall_model.h
    assert num_params(SPEC) == 1210


def test_first_model_leans_towards_asking():
    # Version 1 is biased towards "fall" so a new deployment asks about every impact.
    assert list(layer_model(SPEC, seed=0).initial_weights[-2:]) == [0.0, 1.0]


def test_site_layout(tmp_path, monkeypatch):
    """The example lives at /example; the docs (or a redirect to the example) at /."""
    monkeypatch.setenv("FED_DATABASE", str(tmp_path / "t.sqlite3"))
    import importlib
    import wsgi
    client = importlib.reload(wsgi).app.test_client()
    example = client.get("/example")
    assert example.status_code == 200 and "a TinyFed example" in example.text
    assert client.get("/api/status").get_json()["version"] == 1
    root = client.get("/")
    if wsgi.site is not None:
        assert root.status_code == 200 and 'href="/docs/quickstart"' in root.text
        assert client.get("/docs/quickstart").status_code == 200
        assert client.get("/docs/nope").status_code == 404
        assert client.get("/api/nope").get_json() == {"error": "not found"}
    else:
        assert root.status_code == 302 and root.headers["Location"] == "/example"
