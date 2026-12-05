---
title: Models and specs
description: To TinyFed a model is a flat array of float32 weights plus a JSON spec that only your code reads.
---

TinyFed does not know what your model is. It moves, checks and averages one flat vector of float32 values. Everything about what those values mean lives in three places you control: the device's forward pass, the phone's training function, and the **spec**.

## Weights

A model is a `Float32Array` on the phone, a `float[]` on the device and a NumPy array on the server. All three parts agree on its length, the **weight count**, and nothing else.

- The server fixes the count when it first starts, from `initial_weights`.
- The device's firmware is compiled for a fixed count (`FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS)`).
- The phone checks both before it writes a model to a device.

The count can be anything from 1 to 65,535. The upper bound comes from the Bluetooth protocol, which addresses weights with 16 bits. Remember that the device holds two copies in RAM, the running model and the one being staged, at four bytes per weight each.

The order of the values is up to you, as long as the device and the phone agree. If you train with TensorFlow.js, the order is the one `getWeights()` returns: kernel, then bias, layer by layer.

## The spec

The spec is a JSON object you give the server once. The server stores it and hands it to every phone unchanged with `GET /api/model`. It never reads it.

```python
create_app(ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),
    spec={"name": "quadratic", "learning_rate": 0.05, "steps": 200},
))
```

Put in it whatever your phones need to build and train the model: the architecture, label names, the learning rate, how many samples a phone needs before it trains, a decision threshold. Changing a hyperparameter then means changing the server, not shipping a new app.

!!! note "The spec is stored on first start"
    The model and spec go into the database the first time the server starts. After that the database is the source of truth. To apply a changed spec, start with a new database. Starting an existing database with a model of a different size is refused.

## Layer specs

If your model is a small stack of 1-D convolutions and dense layers, you do not have to write the plumbing. `fedtiny.layers` on the server and `@fedtiny/phone/tfjs` on the phone both understand this shape of spec:

```python
SPEC = {
    "name": "imu-fall-cnn",
    "input": {"window": 100, "channels": 6, "channel_scale": [4, 4, 4, 500, 500, 500]},
    "labels": ["not_fall", "fall"],
    "layers": [
        {"type": "conv1d", "filters": 8, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "conv1d", "filters": 16, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "global_avg_pool1d"},
        {"type": "dense", "units": 16, "activation": "relu"},
        {"type": "dense", "units": "num_labels", "activation": "softmax"},
    ],
    "output_bias_init": [0.0, 1.0],
    "training": {"optimizer": "adam", "learning_rate": 0.01, "epochs": 8,
                 "batch_size": 16, "min_samples": 4, "balance_classes": True},
}

app = create_app(layer_model(SPEC))
```

| Function | What it does |
| -------- | ------------ |
| `layer_model(spec, seed=None)` | A `ModelDef` with freshly initialised weights: Glorot-uniform kernels, zero biases |
| `num_params(spec)` | The weight count the layers add up to |
| `tensor_shapes(spec)` | The shape of every tensor, in TensorFlow.js `getWeights()` order |
| `init_weights(spec, seed=None)` | Just the flat initial vector |

Supported layers are `conv1d`, `global_avg_pool1d` and `dense`. `"units": "num_labels"` stands for the number of labels. `output_bias_init` sets the last layer's bias, which is a simple way to make version 1 lean towards one answer. Extra keys are passed through to the phones untouched.

On the phone, [`classifierTrainer`](/docs/training) builds the same network from the same spec. On the device you write the forward pass yourself; the fall-detection firmware's `fall_model.h` is a worked example in plain C.

## Sending settings with a model

Some settings have to change at the same instant as the weights: a decision threshold, for example. `uploadModel` takes up to 15 **config** bytes that are staged and switched over together with the weights:

```ts
await device.uploadModel(version, weights, { config: Uint8Array.of(threshold) });
```

On the device they arrive in `model.config` and `model.config_len`.

## Versions

The server numbers global models from 1. A device stores its version in 16 bits and uses 0 for "no model", so the phone folds the server's number into the range 1 to 65,535. Every event carries the version of the model that scored it, which lets your app tell old verdicts from new ones.
