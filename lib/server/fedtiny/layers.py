"""Optional helper for models described as a list of layers.

The server itself never needs to know a model's architecture: it stores,
validates and averages flat float32 vectors (see `ModelDef`). This module is a
convenience for the common case where the model is a small stack of conv1d and
dense layers. It works out the tensor shapes from a JSON spec and builds the
first version's weights. The phone library's `@fedtiny/phone/tfjs` builds the
equivalent TensorFlow.js model from the same spec, and its `getWeights()` order
matches `tensor_shapes()` below (kernel, then bias, layer by layer).

A layer spec looks like this (extra keys are passed through to clients untouched):

    {
      "name": "my-model",
      "input": {"window": 100, "channels": 6, "channel_scale": [...]},
      "labels": ["a", "b"],
      "layers": [
        {"type": "conv1d", "filters": 8, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "global_avg_pool1d"},
        {"type": "dense", "units": "num_labels", "activation": "softmax"},
      ],
      "output_bias_init": [0.0, 1.0],          # optional
      "training": {"optimizer": "adam", "learning_rate": 0.01, "epochs": 8,
                   "batch_size": 16, "min_samples": 4},
    }
"""
from __future__ import annotations

import numpy as np

from .modeldef import ModelDef


def tensor_shapes(spec: dict) -> list[tuple[int, ...]]:
    """Shapes of every trainable tensor, in TensorFlow.js `getWeights()` order."""
    shapes: list[tuple[int, ...]] = []
    channels = spec["input"]["channels"]
    features = None  # set once the sequence has been pooled/flattened
    for layer in spec["layers"]:
        kind = layer["type"]
        if kind == "conv1d":
            if features is not None:
                raise ValueError("conv1d cannot follow a pooling layer")
            shapes.append((layer["kernel"], channels, layer["filters"]))
            shapes.append((layer["filters"],))
            channels = layer["filters"]
        elif kind == "global_avg_pool1d":
            features = channels
        elif kind == "dense":
            if features is None:
                raise ValueError("dense needs a global_avg_pool1d before it")
            units = layer["units"]
            if units == "num_labels":
                units = len(spec["labels"])
            shapes.append((features, units))
            shapes.append((units,))
            features = units
        else:
            raise ValueError(f"unknown layer type: {kind}")
    return shapes


def num_params(spec: dict) -> int:
    return int(sum(np.prod(s) for s in tensor_shapes(spec)))


def init_weights(spec: dict, seed: int | None = None) -> np.ndarray:
    """Glorot-uniform kernels and zero biases, as one flat float32 vector."""
    rng = np.random.default_rng(seed)
    parts = []
    for shape in tensor_shapes(spec):
        if len(shape) == 1:
            parts.append(np.zeros(shape, dtype=np.float32))
            continue
        receptive = int(np.prod(shape[:-2])) if len(shape) > 2 else 1
        fan_in, fan_out = shape[-2] * receptive, shape[-1] * receptive
        limit = np.sqrt(6.0 / (fan_in + fan_out))
        parts.append(rng.uniform(-limit, limit, size=shape).astype(np.float32))
    bias = spec.get("output_bias_init")
    if bias is not None:
        parts[-1] = np.asarray(bias, dtype=np.float32).reshape(parts[-1].shape)
    return np.concatenate([p.ravel() for p in parts])


def layer_model(spec: dict, seed: int | None = None) -> ModelDef:
    """A `ModelDef` for a layer spec, with freshly initialised weights."""
    return ModelDef(spec=spec, initial_weights=init_weights(spec, seed))
