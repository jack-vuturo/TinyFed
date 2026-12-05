import numpy as np
from fedtiny import ModelDef, create_app

# Any flat float32 array.
first = np.zeros(1210, dtype=np.float32)
# ---
# Handed to every phone unchanged.
spec = {"name": "my-model", "learning_rate": 0.01}
# ---
model = ModelDef(initial_weights=first, spec=spec)
app = create_app(model, {
    "MIN_CLIENTS": 3,    # phones per round
    "CLIP_NORM": 10.0,   # cap on one phone's pull
})
