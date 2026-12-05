// The BLE contract with lib/device/src/fedtiny_core.h. Keep the two in sync.
//
// Nothing here knows what the model is or what an event contains: weights are a
// flat Float32Array and event payloads are bytes for the application to decode.
export const PROTOCOL_VERSION = 2;

export const SERVICE_UUID = 'fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Notify. Application-defined live data (a sensor trace, for example). */
export const STREAM_CHAR_UUID = 'fed10001-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Read. See `decodeInfo`. */
export const INFO_CHAR_UUID = 'fed10002-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Notify. One event split over several packets. See `EventAssembler`. */
export const EVENT_CHAR_UUID = 'fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Write. Model upload, "send the last event again", pair and forget. */
export const CONTROL_CHAR_UUID = 'fed10004-7a1c-4b6e-9d2f-1e5a3c0b8d41';

const INFO_HEADER = 8;
const EVENT_CHUNK = 18;
/** Application bytes that can travel with a model (a threshold, for example). */
export const MAX_CONFIG_BYTES = 15;
/** The device addresses weights with 16 bits. */
export const MAX_PARAMS = 65535;

export type DeviceInfo = {
  protocol: number;
  /** Version of the model the device is running; 0 means it has none yet. */
  modelVersion: number;
  /** How many float32 weights the device's model has. */
  numParams: number;
  /** Size of every event payload the device sends. */
  eventBytes: number;
  /** Pairing state bits (`STATE_*`); 0 means the device does not use pairing. */
  pairing: number;
  /** Up to 12 bytes the device's application put there, for the app to decode. */
  app: Uint8Array;
};

/**
 * u8 protocol, u8 pairing state, u16 model version, u16 parameter count, u16 event
 * payload bytes, then the application's bytes. Throws if the device speaks a
 * different protocol version, because nothing else it sends could be trusted.
 */
export function decodeInfo(bytes: Uint8Array): DeviceInfo {
  if (bytes.length < INFO_HEADER || bytes[0] !== PROTOCOL_VERSION) {
    throw new Error(
      `This device does not speak FedTiny protocol ${PROTOCOL_VERSION}. Update its firmware to match this app.`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    protocol: bytes[0],
    pairing: bytes[1],
    modelVersion: view.getUint16(2, true),
    numParams: view.getUint16(4, true),
    eventBytes: view.getUint16(6, true),
    app: bytes.slice(INFO_HEADER),
  };
}

// ---- Events (device -> phone) ------------------------------------------------

/** Something the device noticed and wants (or may want) a label for. */
export type DeviceEvent = {
  /** The device's 8-bit event counter. */
  eventId: number;
  /** Model version that produced the score; 0 = the device had no model. */
  modelVersion: number;
  /** The device's own verdict, scaled to 0..1. Its meaning is the application's. */
  score: number;
  /** True if the device wants this event labelled now (flag bit 0). */
  ask: boolean;
  /** All eight flag bits; bits 1-7 belong to the application. */
  flags: number;
  /** Seconds between the event and its delivery (events wait if the phone is away). */
  ageSeconds: number;
  /** The event's data exactly as the device stored it. */
  payload: Uint8Array;
};

/**
 * Rebuilds an event from its packets. Every packet is `u8 event id, u8 index`
 * then data. Packet 0 is a header (u16 model version, u8 score, u8 flags, u16
 * payload bytes, u16 age in seconds); the rest carry the payload 18 bytes at a
 * time. Resent packets are harmless: duplicates are ignored and a finished
 * event is emitted once.
 */
export class EventAssembler {
  private id = -1;
  private header: { modelVersion: number; score: number; flags: number; bytes: number; age: number } | null = null;
  private data = new Uint8Array(0);
  private got = new Set<number>();
  private done = false;

  /** True while an event has started arriving but is not complete. */
  get pending(): boolean {
    return this.id >= 0 && !this.done;
  }

  accept(packet: Uint8Array): DeviceEvent | null {
    if (packet.length < 3) return null;
    const [id, index] = packet;
    if (id !== this.id) {
      this.id = id;
      this.header = null;
      this.data = new Uint8Array(0);
      this.got = new Set();
      this.done = false;
    }
    if (this.done) return null;
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    if (index === 0) {
      if (packet.length < 10) return null;
      this.header = {
        modelVersion: view.getUint16(2, true),
        score: packet[4],
        flags: packet[5],
        bytes: view.getUint16(6, true),
        age: view.getUint16(8, true),
      };
    } else {
      // Data can arrive before a (lost) header; keep it for when the header is resent.
      const offset = (index - 1) * EVENT_CHUNK;
      if (this.data.length < offset + packet.length - 2) {
        const grown = new Uint8Array(offset + packet.length - 2);
        grown.set(this.data);
        this.data = grown;
      }
      this.data.set(packet.subarray(2), offset);
      this.got.add(index);
    }
    if (!this.header) return null;
    const needed = Math.ceil(this.header.bytes / EVENT_CHUNK);
    for (let i = 1; i <= needed; i++) if (!this.got.has(i)) return null;
    if (this.data.length < this.header.bytes) return null;

    this.done = true;
    return {
      eventId: id,
      modelVersion: this.header.modelVersion,
      score: this.header.score / 255,
      ask: (this.header.flags & 1) !== 0,
      flags: this.header.flags,
      ageSeconds: this.header.age,
      payload: this.data.slice(0, this.header.bytes),
    };
  }
}

// ---- Model upload (phone -> device) ------------------------------------------

export const CMD_RESEND = Uint8Array.of(0x04);

// ---- Pairing ------------------------------------------------------------------
// A device that uses pairing belongs to one phone. The phone proves itself with
// a key it made up once; a device with no owner (pairing mode) takes the first
// key it is given.

export const KEY_BYTES = 8;
/** No phone owns the device; any phone may claim it. */
export const STATE_PAIRING = 0x01;
/** The connected phone has proved it is the owner. */
export const STATE_UNLOCKED = 0x02;
/** The device uses pairing at all. Without this bit it serves any phone. */
export const STATE_PAIRED = 0x04;
export const CMD_FORGET = Uint8Array.of(0x06);

export function pairCommand(key: Uint8Array): Uint8Array {
  if (key.length !== KEY_BYTES) throw new Error(`A pairing key is ${KEY_BYTES} bytes.`);
  return Uint8Array.of(0x05, ...key);
}

/** A new random pairing key. Make one per phone and keep it. */
export function makePairingKey(): Uint8Array {
  const bytes = new Uint8Array(KEY_BYTES);
  const random = (globalThis as { crypto?: { getRandomValues?: (b: Uint8Array) => void } }).crypto;
  if (random?.getRandomValues) random.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

/**
 * Whether an advertisement says the device will accept this phone. The
 * manufacturer data is the test company id, "FT", then the state. A device
 * that does not use pairing sends none and takes any phone, so it counts as open.
 */
export function advertisedPairing(manufacturerData: Uint8Array | null): boolean {
  const d = manufacturerData;
  if (!d || d.length < 5 || d[0] !== 0xff || d[1] !== 0xff || d[2] !== 0x46 || d[3] !== 0x54) return true;
  return (d[4] & STATE_PAIRING) !== 0;
}

/** Thrown when a device is owned by a different phone. */
export class NotOwnerError extends Error {
  constructor() {
    super('That device is paired with another phone.');
    this.name = 'NotOwnerError';
  }
}

/** Device versions are 16-bit and 0 means "none", so fold the server version into 1..65535. */
export const deviceVersion = (serverVersion: number) => ((serverVersion - 1) % 65535) + 1;

/**
 * The writes that install a model on the device: begin, the weights four at a
 * time, then a checksum. The device swaps models only if everything arrived.
 * `config` is up to 15 application bytes that switch over together with the
 * weights (a decision threshold, for example).
 */
export function encodeModelUpload(
  serverVersion: number,
  weights: Float32Array,
  config: Uint8Array = new Uint8Array(0),
): Uint8Array[] {
  if (weights.length < 1 || weights.length > MAX_PARAMS) {
    throw new Error(`A model sent over Bluetooth must have 1 to ${MAX_PARAMS} weights; this one has ${weights.length}.`);
  }
  if (config.length > MAX_CONFIG_BYTES) {
    throw new Error(`Model config is limited to ${MAX_CONFIG_BYTES} bytes.`);
  }
  const begin = new Uint8Array(5 + config.length);
  const beginView = new DataView(begin.buffer);
  begin[0] = 0x01;
  beginView.setUint16(1, deviceVersion(serverVersion), true);
  beginView.setUint16(3, weights.length, true);
  begin.set(config, 5);

  const bytes = new Uint8Array(weights.buffer, weights.byteOffset, weights.byteLength);
  const commands = [begin];
  for (let first = 0; first < weights.length; first += 4) {
    const count = Math.min(4, weights.length - first);
    const data = new Uint8Array(3 + count * 4);
    data[0] = 0x02;
    new DataView(data.buffer).setUint16(1, first, true);
    data.set(bytes.subarray(first * 4, (first + count) * 4), 3);
    commands.push(data);
  }

  let sum = 0;
  for (const b of bytes) sum = (sum + b) >>> 0;
  const commit = new Uint8Array(5);
  commit[0] = 0x03;
  new DataView(commit.buffer).setUint32(1, sum, true);
  commands.push(commit);
  return commands;
}
