/// <reference types="node" />
/**
 * Cross-checks the device's C core (lib/device) against this library, byte for
 * byte, using the PC build of lib/device/test/host.c. Runs with several model
 * and event sizes, because neither side is supposed to care what they are.
 *
 *   gcc -std=c99 -O2 -o /tmp/fedtiny_host ../device/test/host.c
 *   npx tsx scripts/device-check.ts /tmp/fedtiny_host
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventAssembler, SimulatedDevice, decodeInfo, deviceVersion, encodeModelUpload } from '../src/index';

const host = process.argv[2];
if (!host) throw new Error('usage: device-check.ts <path to compiled host binary>');
const dir = mkdtempSync(join(tmpdir(), 'fedtiny-'));
const file = (name: string) => join(dir, name);
const run = (...args: string[]) => execFileSync(host, args).toString().trim();
const framed = (packets: Uint8Array[]) => Buffer.concat(packets.map((p) => Buffer.concat([Buffer.of(p.length), p])));
const unframe = (buf: Buffer) => {
  const out: Uint8Array[] = [];
  for (let i = 0; i < buf.length; i += 1 + buf[i]) out.push(new Uint8Array(buf.subarray(i + 1, i + 1 + buf[i])));
  return out;
};
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);

async function main() {
  // 1. Model upload: phone encodes, device installs exactly those weights.
  for (const [n, config] of [[1, []], [7, [200]], [1210, [128]], [5000, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]]] as const) {
    const weights = Float32Array.from({ length: n }, () => (rand() - 0.5) * 3);
    const commands = encodeModelUpload(70000, weights, Uint8Array.from(config));
    assert.ok(commands.every((c) => c.length <= 20));
    writeFileSync(file('up.framed'), framed(commands));
    const [result, version, hex = ''] = run('upload', String(n), file('up.framed'), file('w.bin')).split(' ');
    assert.deepEqual([result, Number(version), hex], ['1', deviceVersion(70000), Buffer.from(config).toString('hex')]);
    assert.deepEqual(new Float32Array(new Uint8Array(readFileSync(file('w.bin'))).buffer), weights);

    // A corrupted, incomplete or wrong-sized upload must leave the device without the new model.
    const reject = (name: string, cmds: Uint8Array[], size: number = n) => {
      writeFileSync(file('bad.framed'), framed(cmds));
      assert.equal(run('upload', String(size), file('bad.framed'), file('w.bin')).split(' ')[1], '0', `${name} (${n})`);
    };
    const corrupt = commands.map((c) => c.slice());
    corrupt[1][4] ^= 0xff;
    reject('corrupted', corrupt);
    reject('wrong size', commands, n + 1);
    if (n > 4) reject('incomplete', [...commands.slice(0, 2), commands[commands.length - 1]]);
  }
  console.log('model upload: device installs what the phone sent for 1 to 5000 weights, and rejects damaged uploads');

  // 2. Events: device builds the packets, phone reassembles them.
  for (const bytes of [1, 18, 19, 1200, 4590]) {
    const payload = Uint8Array.from({ length: bytes }, () => Math.floor(rand() * 256));
    writeFileSync(file('p.bin'), payload);
    run('event', String(bytes), file('p.bin'), file('ev.framed'));
    const packets = unframe(readFileSync(file('ev.framed')));
    assert.equal(packets.length, 1 + Math.ceil(bytes / 18));
    const inOrder = new EventAssembler();
    const event = packets.map((p) => inOrder.accept(p)).find(Boolean)!;
    assert.deepEqual(
      { id: event.eventId, v: event.modelVersion, ask: event.ask, flags: event.flags, age: event.ageSeconds, score: Math.round(event.score * 255) },
      { id: 7, v: 42, ask: true, flags: 0x81, age: 3, score: 200 },
    );
    assert.deepEqual(event.payload, payload);
    // Lose the header and the last packet, then resend everything: one event, same content.
    const lossy = new EventAssembler();
    const first = packets.filter((_, i) => i !== 0 && i !== packets.length - 1).map((p) => lossy.accept(p));
    assert.ok(first.every((e) => e === null));
    const second = packets.map((p) => lossy.accept(p)).filter(Boolean);
    assert.equal(second.length, 1);
    assert.deepEqual(second[0]!.payload, payload);

    // The in-memory device produces the same bytes as the C core.
    const sim = new SimulatedDevice({ numParams: 1, eventBytes: bytes });
    const simPackets: Uint8Array[] = [];
    sim.monitor('fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41', (p) => simPackets.push(p));
    sim.emitEvent(payload, 200 / 255, 0x81, 3);
    const normalise = (p: Uint8Array) => [0, ...p.subarray(1, 2), ...(p[1] === 0 ? [0, 0, ...p.subarray(4)] : p.subarray(2))];
    assert.deepEqual(simPackets.map(normalise), packets.map(normalise));
  }
  console.log('events: payloads of 1 to 4590 bytes reassemble exactly, including after loss and resend');

  // 3. Info record.
  const app = Uint8Array.of(50, 0, 0, 0x20, 164, 0);
  writeFileSync(file('app.bin'), app);
  run('info', '1210', '1200', file('app.bin'), file('info.bin'), String(app.length));
  const fromDevice = new Uint8Array(readFileSync(file('info.bin')));
  const info = decodeInfo(fromDevice);
  assert.deepEqual({ ...info, app: [...info.app] }, { protocol: 2, pairing: 0, modelVersion: 9, numParams: 1210, eventBytes: 1200, app: [...app] });
  const sim = new SimulatedDevice({ numParams: 1210, eventBytes: 1200, appInfo: app });
  sim.modelVersion = 9;
  assert.deepEqual(await sim.read('fed10002-7a1c-4b6e-9d2f-1e5a3c0b8d41'), fromDevice);
  console.log('info: device record decodes on the phone, and the in-memory device matches it');

  // 4. Pairing: the C core's own walk through claim, lock-out, unlock and forget.
  assert.equal(run('pairing'), 'ok');
  console.log('pairing: the device serves its owner, refuses strangers, and forgets only when its owner says so');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
