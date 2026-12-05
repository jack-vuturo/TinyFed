"""The smallest FedTiny server: a three-weight model with no layers at all.

The model is y = w0 + w1*x + w2*x*x. The server does not know that; it only
knows there are three float32 weights. Run it with:

    pip install -e ../../lib/server
    python server.py
"""
import numpy as np

from fedtiny import ModelDef, create_app

model = ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),
    # Anything the phones need. This server never reads it.
    spec={"name": "quadratic", "learning_rate": 0.05, "steps": 200},
)
app = create_app(model, {"MIN_CLIENTS": 2, "DATABASE": "minimal.sqlite3"})

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5001)
