/// <reference types="node" />
// Checks this app's decoders against bytes laid out the way the firmware packs them.
import assert from 'node:assert/strict';

import {
  DEFAULT_IMU,
  SequenceTracker,
  decodeImuInfo,
  decodeImuPacket,
  decodeWindow,
  encodeImuInfo,
  encodeImuPacket,
  encodeWindow,
  thresholdConfig,
} from '../src/lib/fall/codec';

const info = decodeImuInfo(Uint8Array.from([50, 0, 0x00, 0x20, 164, 0]));
assert.deepEqual(info, { sampleRateHz: 50, accelLsbPerG: 8192, gyroLsbPerDps: 16.4 });
assert.deepEqual(info, DEFAULT_IMU);
assert.deepEqual(decodeImuInfo(encodeImuInfo(info)), info);
assert.deepEqual(decodeImuInfo(new Uint8Array(0)), DEFAULT_IMU);

const packet = new Uint8Array(14);
const view = new DataView(packet.buffer);
view.setUint16(0, 65535, true);
[8192, -4096, 0, 164, -1640, 32767].forEach((v, i) => view.setInt16(2 + i * 2, v, true));
const decoded = decodeImuPacket(packet, info)!;
assert.equal(decoded.seq, 65535);
assert.deepEqual(Array.from(decoded.samples[0]).map((v) => +v.toFixed(2)), [1, -0.5, 0, 10, -100, 1997.99]);
assert.equal(decodeImuPacket(packet.subarray(0, 10), info), null);
assert.deepEqual(encodeImuPacket(65535, decoded.samples[0], info), packet);

const window = Float32Array.from([1, -0.5, 0, 10, -100, 90, 9, -9, 0.25, 5000, 0, -5000]);
const back = decodeWindow(encodeWindow(window, info), info);
assert.deepEqual(Array.from(back).map((v) => +v.toFixed(1)), [1, -0.5, 0, 10, -100, 90, 4, -4, 0.3, 1998, 0, -1998.0]);

const tracker = new SequenceTracker();
assert.equal(tracker.accept(65534, 1), 0);
assert.equal(tracker.accept(65535, 1), 0);
assert.equal(tracker.accept(2, 1), 2); // 0 and 1 were lost across the wrap
assert.equal(tracker.dropped, 2);

assert.deepEqual([...thresholdConfig(0.5)], [128]);
assert.deepEqual([...thresholdConfig(7)], [255]);
console.log('fall codec checks passed');
