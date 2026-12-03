// BLE contract with firmware/FedTinyFall/fedtiny_core.h. Keep the two in sync.
export const SERVICE_UUID = 'fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Notify. uint16 sequence number, then one or more samples of 6 x int16 (LE). */
export const IMU_CHAR_UUID = 'fed10001-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Read. uint16 x6: sample rate (Hz), accel LSB per g, gyro LSB per 10 deg/s, model version, parameter count, window. */
export const INFO_CHAR_UUID = 'fed10002-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Notify. An impact window and the board's own fall score, split over 68 packets. */
export const EVENT_CHAR_UUID = 'fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41';
/** Write. Model upload and "send the last event again". */
export const CONTROL_CHAR_UUID = 'fed10004-7a1c-4b6e-9d2f-1e5a3c0b8d41';

export const CHANNELS = 6;
export const CHANNEL_NAMES = ['ax', 'ay', 'az', 'gx', 'gy', 'gz'] as const;
const SAMPLE_BYTES = CHANNELS * 2;

export type DeviceInfo = {
  sampleRateHz: number;
  accelLsbPerG: number;
  gyroLsbPerDps: number;
  /** Version of the model the board is running; 0 means it has none yet. */
  modelVersion: number;
};

export const DEFAULT_INFO: DeviceInfo = { sampleRateHz: 50, accelLsbPerG: 8192, gyroLsbPerDps: 16.4, modelVersion: 0 };

export function decodeInfo(bytes: Uint8Array): DeviceInfo {
  if (bytes.length < 6) return DEFAULT_INFO;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = {
    sampleRateHz: view.getUint16(0, true),
    accelLsbPerG: view.getUint16(2, true),
    gyroLsbPerDps: view.getUint16(4, true) / 10,
    modelVersion: bytes.length >= 8 ? view.getUint16(6, true) : 0,
  };
  return info.sampleRateHz && info.accelLsbPerG && info.gyroLsbPerDps ? info : DEFAULT_INFO;
}

/** One sample in physical units: acceleration in g, rotation in deg/s. */
export type Sample = Float32Array;

export function decodeImuPacket(
  bytes: Uint8Array,
  info: DeviceInfo,
): { seq: number; samples: Sample[] } | null {
  if (bytes.length < 2 + SAMPLE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor((bytes.length - 2) / SAMPLE_BYTES);
  const samples: Sample[] = [];
  for (let s = 0; s < count; s++) {
    const sample = new Float32Array(CHANNELS);
    for (let c = 0; c < CHANNELS; c++) {
      const raw = view.getInt16(2 + s * SAMPLE_BYTES + c * 2, true);
      sample[c] = raw / (c < 3 ? info.accelLsbPerG : info.gyroLsbPerDps);
    }
    samples.push(sample);
  }
  return { seq: view.getUint16(0, true), samples };
}

/**
 * Tracks the firmware's sample counter so lost notifications are visible and
 * short gaps can be filled, keeping recorded windows on a steady time base.
 */
export class SequenceTracker {
  private next: number | null = null;
  dropped = 0;

  /** Returns how many samples went missing before this packet. */
  accept(seq: number, count: number): number {
    const missing = this.next === null ? 0 : (seq - this.next) & 0xffff;
    this.next = (seq + count) & 0xffff;
    // A huge "gap" is a device restart or reordering, not real loss.
    if (missing > 1000) return 0;
    this.dropped += missing;
    return missing;
  }

  reset() {
    this.next = null;
    this.dropped = 0;
  }
}

// ---- Fall events (board -> phone) -------------------------------------------

const EVENT_PAYLOAD = 18;

/** One impact the board noticed, with the board's own verdict. */
export type BoardEvent = {
  boardEventId: number;
  /** Model version that produced the score; 0 = the board had no model. */
  modelVersion: number;
  /** The board's P(fall), 0 to 1. */
  score: number;
  /** True if the board decided this warrants asking the wearer. */
  alert: boolean;
  /** Seconds between the impact and delivery (events wait if the phone is away). */
  ageSeconds: number;
  /** window x 6 values in g and deg/s, impact in the middle. */
  window: Float32Array;
};

/**
 * Rebuilds an event from its packets. Packet 0 is a header; the rest carry the
 * window. Resent packets are harmless: duplicates are ignored and a finished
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

  accept(packet: Uint8Array, info: DeviceInfo): BoardEvent | null {
    if (packet.length < 3) return null;
    const [id, index] = packet;
    if (id !== this.id) {
      this.id = id;
      this.header = null;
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
      if (this.data.length !== this.header.bytes) this.data = new Uint8Array(this.header.bytes);
    } else {
      // Data can arrive before a (lost) header; keep it for when the header is resent.
      const offset = (index - 1) * EVENT_PAYLOAD;
      if (this.data.length < offset + packet.length - 2) {
        const grown = new Uint8Array(offset + packet.length - 2);
        grown.set(this.data);
        this.data = grown;
      }
      this.data.set(packet.subarray(2), offset);
      this.got.add(index);
    }
    if (!this.header) return null;
    const needed = Math.ceil(this.header.bytes / EVENT_PAYLOAD);
    for (let i = 1; i <= needed; i++) if (!this.got.has(i)) return null;

    this.done = true;
    const raw = new DataView(this.data.buffer, 0, this.header.bytes);
    const window = new Float32Array(this.header.bytes / 2);
    for (let i = 0; i < window.length; i++) {
      window[i] = raw.getInt16(i * 2, true) / (i % CHANNELS < 3 ? info.accelLsbPerG : info.gyroLsbPerDps);
    }
    return {
      boardEventId: id,
      modelVersion: this.header.modelVersion,
      score: this.header.score / 255,
      alert: (this.header.flags & 1) !== 0,
      ageSeconds: this.header.age,
      window,
    };
  }
}

// ---- Model upload (phone -> board) ------------------------------------------

export const CMD_RESEND = Uint8Array.of(0x04);

/** Board versions are 16-bit and 0 means "none", so fold the server version into 1..65535. */
export const boardVersion = (serverVersion: number) => ((serverVersion - 1) % 65535) + 1;

/**
 * The writes that install a model on the board: begin, the weights four at a
 * time, then a checksum. The board swaps models only if everything arrived.
 */
export function encodeModelUpload(serverVersion: number, weights: Float32Array, alertThreshold: number): Uint8Array[] {
  const begin = new Uint8Array(6);
  const beginView = new DataView(begin.buffer);
  begin[0] = 0x01;
  beginView.setUint16(1, boardVersion(serverVersion), true);
  beginView.setUint16(3, weights.length, true);
  begin[5] = Math.max(0, Math.min(255, Math.round(alertThreshold * 255)));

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
