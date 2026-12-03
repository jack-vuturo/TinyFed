/// <reference types="node" />
// Checks the BLE packet decoder against bytes laid out the way the firmware packs them.
import assert from 'node:assert/strict';

import { base64ToBytes, base64ToFloats, bytesToBase64, floatsToBase64 } from '../src/lib/base64';
import { SequenceTracker, decodeImuPacket, decodeInfo } from '../src/lib/protocol';

const info = decodeInfo(Uint8Array.from([50, 0, 0x00, 0x20, 164, 0]));
assert.deepEqual(info, { sampleRateHz: 50, accelLsbPerG: 8192, gyroLsbPerDps: 16.4, modelVersion: 0 });
assert.equal(decodeInfo(Uint8Array.from([50, 0, 0, 0x20, 164, 0, 9, 0, 0xba, 4, 100, 0])).modelVersion, 9);

const packet = new Uint8Array(14);
const view = new DataView(packet.buffer);
view.setUint16(0, 65535, true);
[8192, -4096, 0, 164, -1640, 32767].forEach((v, i) => view.setInt16(2 + i * 2, v, true));
const decoded = decodeImuPacket(packet, info)!;
assert.equal(decoded.seq, 65535);
assert.deepEqual(Array.from(decoded.samples[0]).map((v) => +v.toFixed(2)), [1, -0.5, 0, 10, -100, 1997.99]);
assert.equal(decodeImuPacket(packet.subarray(0, 10), info), null);

const tracker = new SequenceTracker();
assert.equal(tracker.accept(65534, 1), 0);
assert.equal(tracker.accept(65535, 1), 0);
assert.equal(tracker.accept(2, 1), 2); // 0 and 1 were lost across the wrap
assert.equal(tracker.dropped, 2);

for (const n of [0, 1, 2, 3, 4, 5, 255]) {
  const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
}
const floats = Float32Array.from([0, -1.5, 3.25e-7, 1e9]);
assert.deepEqual(base64ToFloats(floatsToBase64(floats)), floats);
console.log('protocol and base64 checks passed');
