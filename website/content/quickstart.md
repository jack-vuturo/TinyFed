---
title: Quickstart
description: Run a complete federated round on one machine, with a real server and two simulated phones and devices.
---

This runs the [minimal example](/docs/examples/minimal). Two simulated phones each see half of a curve, `y = 1 + 2x - 3x²`. Neither can fit it alone. After thirty rounds both of their devices hold a model close to the whole curve, and no data point ever left its phone.

You need Python 3.10 or newer, Node.js 22 and git. No board and no phone.

::: steps
### Get the code

Clone the repository. Everything in this guide runs from inside it.

```bash
git clone https://github.com/jack-vuturo/AI-Hardware-Final-Jack-and-Gail.git tinyfed
cd tinyfed
```

### Install the server library

`fedtiny` is the Python package in `lib/server`. Install it into a virtual environment.

```bash
python3 -m venv .venv
.venv/bin/pip install -e lib/server
```

### Start the server

The minimal server registers a three-weight model and waits for two phones per round. Leave it running.

```bash
cd examples/minimal
../../.venv/bin/python server.py
```

```python examples/minimal/server.py
model = ModelDef(
    initial_weights=np.zeros(3, dtype=np.float32),
    spec={"name": "quadratic", "learning_rate": 0.05, "steps": 200},
)
app = create_app(model, {"MIN_CLIENTS": 2, "DATABASE": "minimal.sqlite3"})
```

### Run the phones

In a second terminal, install the phone library and run the script. It creates two phones, gives each a simulated device, and runs thirty rounds.

```bash
cd lib/phone
npm install
npx tsx ../../examples/minimal/phone.ts http://127.0.0.1:5001
```

### Read the result

The script checks that the device ended up with weights close to `1, 2, -3` and that both devices hold the same model.

```text Output
device runs model v31: y = 1.00, 2.00, -3.00
both devices hold the federated model, close to y = 1 + 2x - 3x^2
```

### Look at the dashboard

Open the server in a browser to see the versions, how many phones reported in each round, and the metric the phones sent.

```text
http://127.0.0.1:5001
```
:::

## What just happened

Each simulated phone did what a real app does, through the same library code:

1. `SimulatedDevice` emitted events over the real packet protocol and `openLink` reassembled them.
2. `FedServer.round(train)` downloaded the global weights, ran the phone's own `train` function, and submitted the result.
3. When both phones had reported, the server averaged their weights and published the next version.
4. Each phone downloaded that version and wrote it to its device with `uploadModel`, which the device accepted only after its checksum matched.

## Next steps

- [Minimal example](/docs/examples/minimal) walks through the three files.
- Swap the simulated device for a board: [Flash a board](/docs/flash).
- Replace the toy model with your own: [Models and specs](/docs/models).
