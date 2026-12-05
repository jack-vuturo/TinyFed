---
title: Minimal
description: The smallest possible use of all three libraries: a three-weight model in about 150 lines.
---

`examples/minimal` has no sensor and no machine-learning library. The model is `y = w0 + w1·x + w2·x²`: three weights. Two phones each see half of the curve `y = 1 + 2x − 3x²` and learn all of it together.

It shows the three things an application supplies and nothing else. To run it, follow the [quickstart](/docs/quickstart).

| File | Lines | What it is |
| ---- | ----- | ---------- |
| `server.py` | 21 | The server |
| `phone.ts` | 81 | Two phones with simulated devices, and a check of the result |
| `Minimal/Minimal.ino` | 51 | The same device as a real sketch |

## The server

The server knows there are three float32 weights. It does not know they are a polynomial.

```python examples/minimal/server.py
model = ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),
    # Anything the phones need. This server never reads it.
    spec={"name": "quadratic", "learning_rate": 0.05, "steps": 200},
)
app = create_app(model, {"MIN_CLIENTS": 2, "DATABASE": "minimal.sqlite3"})
```

## The phone

**What an event's bytes mean.** Here an event is one `x` and one `y`, as two float32 values. The phone collects them as training data.

```ts examples/minimal/phone.ts
const device = new SimulatedDevice({ numParams: 3, eventBytes: 8 });
const link = await openLink(device, (event: DeviceEvent) => {
  const [x, y] = new Float32Array(event.payload.buffer, event.payload.byteOffset, 2);
  data.push({ x, y });
});
```

**How to train.** Plain gradient descent, with the learning rate and step count taken from the server's spec.

```ts examples/minimal/phone.ts
const train: Trainer<Spec> = async ({ spec, weights }) => {
  const w = weights.slice();
  for (let step = 0; step < spec.steps; step++) {
    const grad = [0, 0, 0];
    for (const { x, y } of data) {
      const error = predict(w, x) - y;
      [1, x, x * x].forEach((feature, i) => (grad[i] += (2 * error * feature) / data.length));
    }
    grad.forEach((g, i) => (w[i] -= spec.learning_rate * g));
  }
  const mse = data.reduce((sum, { x, y }) => sum + (predict(w, x) - y) ** 2, 0) / data.length;
  return { weights: w, numSamples: data.length, metrics: { mse } };
};
```

**The round, and the relay.** One call trains and submits. Then each phone hands the new global model to its device.

```ts examples/minimal/phone.ts
for (const phone of phones) await phone.server.round(phone.train);
for (const phone of phones) {
  const { version, weights } = await phone.server.weights();
  await phone.link.uploadModel(version, weights);
}
```

## The device

`Minimal.ino` is the same device for a real board. Every five seconds it picks an `x`, "measures" `y`, and reports the pair. Its three marked parts are the ones you replace: the model, the trigger and the sample.

```cpp examples/minimal/Minimal/Minimal.ino
// (1) The model.
float predict(const float *w, float x) { return w[0] + w[1] * x + w[2] * x * x; }

void loop() {
  fed.poll();

  // (2) The trigger: when is something worth reporting?
  if (millis() - lastEventAt < 5000 || fed.eventBusy()) return;
  lastEventAt = millis();

  // (3) The sample.
  const float x = random(-100, 101) / 100.0f;
  const float y = 1.0f + 2.0f * x - 3.0f * x * x;
  event[0] = x;
  event[1] = y;

  // Score: how wrong the current model is. Ask for a label when it is far off.
  const float error = model.version ? fabsf(predict(model.weights, x) - y) : 10.0f;
  const uint8_t score = (uint8_t)constrain(error * 25.0f, 0.0f, 255.0f);
  fed.sendEvent(score, score > 25 ? FEDTINY_FLAG_ASK : 0);
}
```

Put it on a board with `./tinyfed flash minimal`.

## Why it works

The left phone only has points with `x` from −1 to 0, and the right phone only from 0 to 1. Each one alone fits its own half well and the other half badly. Averaging their weights each round pulls the shared model towards a curve that fits both halves. After thirty rounds the weights are within 0.15 of `1, 2, −3`, which the script asserts.

## Make it yours

1. Replace the event layout with your sensor's data, in the sketch and in `onEvent`.
2. Replace `predict` on the device with your model's forward pass.
3. Replace `train` with training for that model, or use the [TensorFlow.js trainer](/docs/training).
4. Change `initial_weights` to your model's size, and `NUM_PARAMS` in the sketch to match.

The [fall-detection example](/docs/examples/fall-detection) is what this looks like once all four are real.
