---
title: Training with TensorFlow.js
description: A ready-made train function for classifiers described by a layer spec.
---

`train` can be any function. If your model is a classifier over a window of sensor samples, built from 1-D convolutions and dense layers, `@fedtiny/phone/tfjs` gives you one that is already written.

## Install

Add TensorFlow.js to your app. The trainer uses the pure-JavaScript CPU backend, which needs no native module and trains a model of a thousand or so weights in seconds.

```bash
npm install @tensorflow/tfjs-core @tensorflow/tfjs-layers @tensorflow/tfjs-backend-cpu
```

## Use it

Describe the model with a [layer spec](/docs/models#layer-specs) on the server. On the phone, collect labelled windows and hand them to `classifierTrainer`:

```ts
import { FedServer } from '@fedtiny/phone';
import { classifierTrainer, type LabelledWindow, type ModelSpec } from '@fedtiny/phone/tfjs';

const samples: LabelledWindow[] = answered.map((event) => ({
  label: event.fell ? 'fall' : 'not_fall',        // one of spec.labels
  data: decodeWindow(event.payload),              // Float32Array, window * channels, raw units
}));

const server = new FedServer<ModelSpec>(url, token);
const result = await server.round(classifierTrainer(samples));
```

`data` is `window × channels` values in time order: all channels of the first sample, then the second, and so on. Give it in raw units. Each channel is divided by its entry in `spec.input.channel_scale` before it reaches the network.

## What it does

For each round, `trainClassifier`:

1. Builds the network from `spec.layers` and loads the global weights.
2. Measures loss and accuracy on this phone's samples **before** training.
3. Trains for `spec.training.epochs` epochs with the given optimizer, learning rate and batch size. Optimizer state is reset every round.
4. Measures loss and accuracy **after** training.
5. Returns the weights, the sample count and four metrics: `loss_before`, `accuracy_before`, `loss_after`, `accuracy_after`.

It throws without sending anything if the phone has fewer than `spec.training.min_samples` usable samples, or if training produced a NaN.

!!! note "Accuracy here is training accuracy"
    Both measurements use the samples the phone just trained on. They show whether a round helped this phone fit its own data, which is useful for a dashboard. They are not a held-out evaluation.

## Training settings

| Key in `spec.training` | Meaning |
| ---------------------- | ------- |
| `optimizer` | `"sgd"` or `"adam"` |
| `learning_rate` | Step size |
| `epochs` | Passes over the phone's samples per round |
| `batch_size` | Samples per gradient step |
| `min_samples` | Labelled samples a phone needs before it trains |
| `balance_classes` | If true, every class present on the phone counts equally, so a rare class is not drowned out |

## Progress

Pass a second argument to show progress while training runs:

```ts
classifierTrainer(samples, ({ epoch, epochs, loss, accuracy }) => setProgress(epoch / epochs));
```

## Running the model on the phone

`Classifier` runs the same network for inference. It is useful for a simulated device, and for checking that a device's own forward pass agrees with TensorFlow.js.

```ts
import { Classifier } from '@fedtiny/phone/tfjs';

const classifier = new Classifier(spec, weights);
const probabilities = classifier.predict(window);   // one per label, in spec.labels order
const score = classifier.score(window);             // probability of the last label
classifier.dispose();
```

## Other exports

| Export | Description |
| ------ | ----------- |
| `buildModel(spec)` | The `tf.Sequential` for a spec |
| `getFlatWeights(model)` / `setFlatWeights(model, flat)` | Convert between a model and TinyFed's flat vector |
| `toInputTensor(spec, windows)` | Scales and shapes windows into a tensor |
| `tfReady()` | Initialises TensorFlow.js, including on React Native where it needs a platform shim |
| `tf` | The `@tensorflow/tfjs-core` module the trainer uses |
