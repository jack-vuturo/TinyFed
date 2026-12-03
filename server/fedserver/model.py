"""Model spec shared by the server, the phone app and (by convention) the firmware.

The server never runs the network. It only needs to know the tensor shapes so it
can initialise, validate and average flat float32 weight vectors. The phone builds
the equivalent TensorFlow.js model from the same spec, and its `getWeights()`
order matches `tensor_shapes()` below (kernel, then bias, layer by layer).
"""
from __future__ import annotations

import base64
import hashlib

import numpy as np

DEFAULT_SPEC = {
    "name": "imu-fall-cnn",
    "input": {
        "window": 100,          # samples per event (2 s at 50 Hz), impact in the middle
        "channels": 6,          # ax, ay, az, gx, gy, gz
        "sample_rate_hz": 50,
        # Raw units are g and deg/s; phone and board divide by these before inference.
        "channel_scale": [4.0, 4.0, 4.0, 500.0, 500.0, 500.0],
    },
    # Order matters: the board reports the probability of the last label.
    "labels": ["not_fall", "fall"],
    # The firmware hard-codes this architecture (firmware/FedTinyFall/fedtiny_core.h).
    # Changing layers here means reflashing boards; weights alone update over BLE.
    "layers": [
        {"type": "conv1d", "filters": 8, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "conv1d", "filters": 16, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "global_avg_pool1d"},
        {"type": "dense", "units": 16, "activation": "relu"},
        {"type": "dense", "units": "num_labels", "activation": "softmax"},
    ],
    # Version 1 starts biased towards "fall" (about 73%), so a new deployment asks
    # about every hard impact and learns from the answers which ones to stop asking about.
    "output_bias_init": [0.0, 1.0],
    "detection": {
        # The board asks "Did you fall?" when P(fall) reaches this.
        "alert_threshold": 0.5,
    },
    "training": {
        "optimizer": "adam",     # "sgd" or "adam"; state is reset every round
        "learning_rate": 0.01,
        "epochs": 8,
        "batch_size": 16,
        "min_samples": 4,        # answered events a phone needs before it trains
        # Falls are rare, so weight the classes equally when a phone has both.
        "balance_classes": True,
    },
}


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


def encode_weights(weights: np.ndarray) -> str:
    return base64.b64encode(weights.astype("<f4").tobytes()).decode("ascii")


def decode_weights(b64: str, expected: int) -> np.ndarray:
    """Decode a client-supplied vector, rejecting anything malformed."""
    try:
        raw = base64.b64decode(b64, validate=True)
    except Exception as exc:  # binascii.Error, TypeError
        raise ValueError("weights_b64 is not valid base64") from exc
    if len(raw) != expected * 4:
        raise ValueError(f"expected {expected} float32 values, got {len(raw) / 4:g}")
    weights = np.frombuffer(raw, dtype="<f4").astype(np.float32)
    if not np.all(np.isfinite(weights)):
        raise ValueError("weights contain NaN or infinity")
    return weights


def weights_digest(weights: np.ndarray) -> str:
    return hashlib.sha256(weights.astype("<f4").tobytes()).hexdigest()
