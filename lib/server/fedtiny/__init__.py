"""FedTiny server: a model registry and FedAvg rounds for any flat-weight model.

    from fedtiny import ModelDef, create_app
    app = create_app(ModelDef(initial_weights=my_weights, spec={"name": "my-model"}))
"""
from .app import create_app
from .modeldef import ModelDef
from .store import StaleUpdate, Store
from .weights import decode_weights, encode_weights, weights_digest

__all__ = ["ModelDef", "StaleUpdate", "Store", "create_app", "decode_weights",
           "encode_weights", "weights_digest"]
