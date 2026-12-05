import numpy as np
from fedtiny import ModelDef, create_app

app = create_app(ModelDef(
    # Version 1 of the global model: any flat float32 array.
    initial_weights=np.zeros(1210, dtype=np.float32),
    # Handed to every phone unchanged. Put in it whatever they need.
    spec={"name": "my-model", "learning_rate": 0.01},
))

# flask --app server run
# Registers phones, checks and stores their updates, averages a
# round when enough have reported, and serves each new version.
