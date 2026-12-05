/// <reference types="node" />
// FedServer against a scripted fetch: request shapes, and the retry when a
// round finishes on the server while this phone is still training.
import assert from 'node:assert/strict';

import { ApiError, FedServer, floatsToBase64, normalizeUrl } from '../src/index';

type Call = { url: string; method: string; auth: string | undefined; body: any };

async function main() {
  assert.equal(normalizeUrl(' 192.168.1.20:5000/ '), 'http://192.168.1.20:5000');
  assert.equal(normalizeUrl('https://fed.example/'), 'https://fed.example');

  const calls: Call[] = [];
  let version = 4;
  let rejectStale = true;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      auth: (init.headers as Record<string, string> | undefined)?.Authorization,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/api/clients/register')) return reply(201, { client_id: 'c1', token: 'tok' });
    if (url.endsWith('/api/model')) return reply(200, { version, spec: { lr: 0.5 }, num_params: 3 });
    if (url.endsWith('/api/model/weights')) {
      return reply(200, { version, weights_b64: floatsToBase64(Float32Array.of(version, 0, 0)) });
    }
    if (url.endsWith('/api/updates')) {
      if (rejectStale) {
        rejectStale = false;
        version = 5;
        return reply(409, { error: 'old model', current_version: 5 });
      }
      return reply(201, { accepted: true, aggregated: false, current_version: version, pending_updates: 1, min_clients: 2 });
    }
    return reply(404, { error: 'not found' });
  }) as typeof fetch;

  const server = new FedServer<{ lr: number }>('fed.local:5000');
  await server.register('test phone', 'node', 'key');
  assert.equal(server.token, 'tok');
  assert.deepEqual(calls[0].body, { name: 'test phone', platform: 'node', enroll_key: 'key' });

  const steps: string[] = [];
  const seen: number[] = [];
  const result = await server.round(
    async ({ version: v, spec, weights }) => {
      seen.push(v);
      return { weights: weights.map((w) => w + spec.lr), numSamples: 6, metrics: { mae: 0.25 } };
    },
    (step) => steps.push(step),
  );
  assert.deepEqual(seen, [4, 5], 'trained again on the newer model after the 409');
  assert.deepEqual(steps, ['download', 'train', 'upload', 'download', 'train', 'upload']);
  assert.deepEqual(
    { ...result, server: result.server.current_version },
    { baseVersion: 5, numSamples: 6, metrics: { mae: 0.25 }, server: 5 },
  );
  const sent = calls.filter((c) => c.url.endsWith('/api/updates')).at(-1)!;
  assert.equal(sent.auth, 'Bearer tok');
  assert.deepEqual(sent.body, {
    base_version: 5,
    num_samples: 6,
    weights_b64: floatsToBase64(Float32Array.of(5.5, 0.5, 0.5)),
    metrics: { mae: 0.25 },
  });

  await assert.rejects(
    server.round(async () => ({ weights: new Float32Array(2), numSamples: 1 })),
    /returned 2 weights/,
  );
  globalThis.fetch = (async () => {
    throw new Error('offline');
  }) as typeof fetch;
  await assert.rejects(server.modelInfo(), (e: unknown) => e instanceof ApiError && e.status === 0);
  console.log('server client checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
