/// <reference types="node" />
// The phone library on its own: wire formats, and a whole device session
// against the in-memory device. No hardware, server or native modules.
import assert from 'node:assert/strict';

import {
  DeviceEvent,
  EventAssembler,
  NotOwnerError,
  STATE_PAIRED,
  STATE_PAIRING,
  STATE_UNLOCKED,
  SimulatedDevice,
  advertisedPairing,
  base64ToBytes,
  base64ToFloats,
  bytesToBase64,
  decodeInfo,
  deviceVersion,
  encodeModelUpload,
  floatsToBase64,
  makePairingKey,
  openLink,
  pairCommand,
} from '../src/index';

async function main() {
  // Info record, laid out the way the device packs it.
  const info = decodeInfo(Uint8Array.from([2, 0, 9, 0, 0xba, 4, 0xb0, 4, 50, 0, 0xaa]));
  assert.deepEqual(
    { ...info, app: [...info.app] },
    { protocol: 2, pairing: 0, modelVersion: 9, numParams: 1210, eventBytes: 1200, app: [50, 0, 0xaa] },
  );
  // Firmware from before the protocol was versioned starts with its sample rate.
  assert.throws(() => decodeInfo(Uint8Array.from([50, 0, 0, 0x20, 164, 0, 0, 0, 0xba, 4, 100, 0])), /protocol 2/);

  // Model upload encoding for an awkward size (not a multiple of four).
  const weights = Float32Array.from({ length: 10 }, (_, i) => i * 1.5 - 3);
  const commands = encodeModelUpload(70000, weights, Uint8Array.of(7, 8, 9));
  assert.deepEqual([...commands[0]], [1, deviceVersion(70000) & 255, deviceVersion(70000) >> 8, 10, 0, 7, 8, 9]);
  assert.deepEqual(commands.map((c) => c.length), [8, 19, 19, 11, 5]);
  assert.ok(commands.every((c) => c.length <= 20), 'a command exceeds the default BLE payload');
  assert.throws(() => encodeModelUpload(1, weights, new Uint8Array(16)), /15 bytes/);
  assert.throws(() => encodeModelUpload(1, new Float32Array(70000)), /65535/);
  assert.equal(deviceVersion(1), 1);
  assert.equal(deviceVersion(65536), 1);

  // A whole session with a device whose model and events are nothing like the example's.
  const events: DeviceEvent[] = [];
  const device = new SimulatedDevice({ numParams: 10, eventBytes: 50, appInfo: Uint8Array.of(1, 2, 3) });
  const link = await openLink(device, (e) => events.push(e), { resendAfterMs: 20 });
  assert.deepEqual([link.info.numParams, link.info.eventBytes, [...link.info.app]], [10, 50, [1, 2, 3]]);

  const payload = Uint8Array.from({ length: 50 }, (_, i) => (i * 7) & 255);
  device.emitEvent(payload, 200 / 255, 0x81, 12);
  assert.equal(events.length, 1);
  assert.deepEqual(
    { ...events[0], payload: [...events[0].payload], score: Math.round(events[0].score * 255) },
    { eventId: 1, modelVersion: 0, score: 200, ask: true, flags: 0x81, ageSeconds: 12, payload: [...payload] },
  );

  // Lose the header and a data packet: nothing is delivered until the link asks again.
  device.emitEvent(payload, 0.1, 0, 0, [0, 2]);
  assert.equal(events.length, 1);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(events.length, 2);
  assert.deepEqual([...events[1].payload], [...payload]);
  assert.equal(events[1].ask, false);

  // Upload: installed only when complete and intact.
  let progress = 0;
  await link.uploadModel(3, weights, { config: Uint8Array.of(128), onProgress: (f) => (progress = f) });
  assert.equal(progress, 1);
  assert.deepEqual([...device.weights], [...weights]);
  assert.deepEqual([device.modelVersion, link.info.modelVersion, [...device.config]], [3, 3, [128]]);
  await assert.rejects(link.uploadModel(4, new Float32Array(11)), /11 weights/);
  const bad = weights.slice();
  bad[4] = NaN;
  await assert.rejects(link.uploadModel(4, bad), /did not accept/);
  assert.equal(device.modelVersion, 3);

  // Events now carry the model version; the stream only flows while wanted.
  device.emitEvent(payload, 1, 1);
  assert.equal(events[2].modelVersion, 3);
  const live: number[] = [];
  assert.equal(device.streamWanted, false);
  link.setStream((bytes) => live.push(bytes[0]));
  device.stream(Uint8Array.of(42));
  link.setStream(null);
  device.stream(Uint8Array.of(43));
  assert.deepEqual(live, [42]);
  link.close();
  device.emitEvent(payload, 1, 1);
  assert.equal(events.length, 3);

  // An assembler survives packets arriving in any order.
  const shuffled = new EventAssembler();
  const packets: Uint8Array[] = [];
  const tap = new SimulatedDevice({ numParams: 1, eventBytes: 50 });
  tap.monitor('fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41', (p) => packets.push(p));
  tap.emitEvent(payload, 0.5, 0);
  const out = [...packets].reverse().map((p) => shuffled.accept(p)).filter(Boolean);
  assert.equal(out.length, 1);
  assert.deepEqual([...out[0]!.payload], [...payload]);

  for (const n of [0, 1, 2, 3, 4, 5, 255]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
    assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  }
  const floats = Float32Array.from([0, -1.5, 3.25e-7, 1e9]);
  assert.deepEqual(base64ToFloats(floatsToBase64(floats)), floats);
  // Pairing: the first phone claims the device, others are refused, forget frees it.
  assert.equal(advertisedPairing(Uint8Array.from([0xff, 0xff, 0x46, 0x54, STATE_PAIRED | STATE_PAIRING])), true);
  assert.equal(advertisedPairing(Uint8Array.from([0xff, 0xff, 0x46, 0x54, STATE_PAIRED])), false);
  assert.equal(advertisedPairing(null), true); // a device without pairing takes any phone
  assert.deepEqual([...pairCommand(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))], [5, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.throws(() => pairCommand(new Uint8Array(7)));
  const mine = makePairingKey();
  const theirs = makePairingKey();
  assert.equal(mine.length, 8);
  const owned = new SimulatedDevice({ numParams: 10, eventBytes: 50, pairing: true });
  const got: number[] = [];
  await assert.rejects(openLink(owned, () => {}), /pairing key/);
  const first = await openLink(owned, (e) => got.push(e.eventId), { key: mine });
  assert.equal(first.info.pairing, STATE_PAIRED | STATE_UNLOCKED);
  owned.emitEvent(payload, 1, 1);
  assert.equal(got.length, 1);
  owned.disconnect();
  await assert.rejects(openLink(owned, () => {}, { key: theirs }), NotOwnerError);
  owned.emitEvent(payload, 1, 1); // nobody it serves is listening
  assert.equal(got.length, 1);
  const again = await openLink(owned, (e) => got.push(e.eventId), { key: mine });
  await again.resend(); // the event it kept while its phone was away
  assert.equal(got.length, 2);
  await again.forget();
  owned.disconnect();
  const next = await openLink(owned, () => {}, { key: theirs });
  assert.equal(next.info.pairing, STATE_PAIRED | STATE_UNLOCKED);
  // A device without pairing ignores keys altogether.
  assert.equal((await openLink(new SimulatedDevice({ numParams: 1, eventBytes: 50 }), () => {}, { key: mine })).info.pairing, 0);

  console.log('protocol, link, pairing and base64 checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
