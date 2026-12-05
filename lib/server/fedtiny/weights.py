"""Wire format for weights: a flat little-endian float32 vector, base64 encoded."""
from __future__ import annotations

import base64
import hashlib

import numpy as np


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
