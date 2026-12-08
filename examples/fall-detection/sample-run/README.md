# Sample run: 8 simulated phones, 8 rounds

A synthetic run of the fall-detection example, made with the simulation in
`mobile/scripts/simulate.ts` against a fresh server:

```bash
FED_MIN_CLIENTS=8 flask --app wsgi run --port 5078          # in ../server
npx tsx scripts/simulate.ts http://127.0.0.1:5078 8 8       # in ../mobile
```

- `results.txt`: what the simulation printed. Each round is 96 generated impacts
  (12 per phone); the model is scored on 200 impacts from wearers no phone has seen.
- `sim-8-phones-8-rounds.json`: the server's database after the run: the starting
  model and the 8 trained versions (weights as base64 float32), the 8 simulated
  phones and their 64 updates.

All of it is generated data. No real movement or real falls are in it.
