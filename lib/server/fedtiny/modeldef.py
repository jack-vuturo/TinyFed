"""What the server needs to know about a model: nothing but its size."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass(frozen=True)
class ModelDef:
    """The model a server federates.

    `initial_weights` is version 1 of the global model as one flat vector. Its
    length is the only thing the server checks updates against, so any model
    whose trainable parameters can be flattened to float32 works.

    `spec` is JSON the server stores and hands to every client unchanged
    (`GET /api/model`). Put whatever the clients need to build and train the
    model in it: architecture, labels, hyperparameters, thresholds.
    """

    initial_weights: np.ndarray
    spec: dict = field(default_factory=dict)

    def __post_init__(self):
        weights = np.asarray(self.initial_weights, dtype=np.float32).ravel()
        if weights.size == 0:
            raise ValueError("a model needs at least one weight")
        if not np.all(np.isfinite(weights)):
            raise ValueError("initial weights contain NaN or infinity")
        object.__setattr__(self, "initial_weights", weights)

    @property
    def num_params(self) -> int:
        return int(self.initial_weights.size)
