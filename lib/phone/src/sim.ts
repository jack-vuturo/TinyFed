import { Gatt } from './link';
import {
  CONTROL_CHAR_UUID,
  EVENT_CHAR_UUID,
  INFO_CHAR_UUID,
  KEY_BYTES,
  PROTOCOL_VERSION,
  STATE_PAIRED,
  STATE_PAIRING,
  STATE_UNLOCKED,
  STREAM_CHAR_UUID,
} from './protocol';

const EVENT_CHUNK = 18;

export type SimulatedDeviceOptions = {
  numParams: number;
  eventBytes: number;
  /** Up to 12 application bytes for the info record. */
  appInfo?: Uint8Array;
  /** Use pairing: the device belongs to the first phone that shows it a key. */
  pairing?: boolean;
  /** Called after a complete, verified model upload has replaced the model. */
  onModel?: (device: SimulatedDevice) => void;
};

/**
 * A FedTiny device in memory: the same protocol as lib/device/src/fedtiny_core.h,
 * behind the `Gatt` interface, so `openLink` talks to it exactly as it would to
 * a board. Use it for demo modes, simulations and tests without hardware.
 */
export class SimulatedDevice implements Gatt {
  /** The model in use. All zeros until one is uploaded. */
  readonly weights: Float32Array;
  /** 0 = no model loaded yet. */
  modelVersion = 0;
  /** Application bytes that arrived with the current model. */
  config: Uint8Array = new Uint8Array(0);

  private staging: Float32Array;
  private received: Uint8Array;
  private staged: { version: number; config: Uint8Array } | null = null;
  private listeners = new Map<string, Set<(value: Uint8Array) => void>>();
  private lastEvent: Uint8Array[] | null = null;
  private eventId = 0;
  private owner: Uint8Array | null = null;
  private unlocked = false;

  constructor(private readonly options: SimulatedDeviceOptions) {
    this.weights = new Float32Array(options.numParams);
    this.staging = new Float32Array(options.numParams);
    this.received = new Uint8Array(options.numParams);
  }

  // ---- What a sketch would do ----

  /**
   * Reports an event. `score` is 0..1. `lose` drops those packet indexes, to
   * exercise the phone's resend handling.
   */
  emitEvent(payload: Uint8Array, score: number, flags: number, ageSeconds = 0, lose: number[] = []): void {
    if (payload.length !== this.options.eventBytes) {
      throw new Error(`Event payload must be ${this.options.eventBytes} bytes, got ${payload.length}.`);
    }
    const id = (this.eventId = (this.eventId + 1) & 255);
    const header = new Uint8Array(10);
    const view = new DataView(header.buffer);
    header[0] = id;
    view.setUint16(2, this.modelVersion, true);
    header[4] = Math.max(0, Math.min(255, Math.round(score * 255)));
    header[5] = flags & 255;
    view.setUint16(6, payload.length, true);
    view.setUint16(8, Math.min(65535, ageSeconds), true);
    const packets = [header];
    for (let offset = 0; offset < payload.length; offset += EVENT_CHUNK) {
      const chunk = payload.subarray(offset, offset + EVENT_CHUNK);
      const packet = new Uint8Array(2 + chunk.length);
      packet[0] = id;
      packet[1] = packets.length;
      packet.set(chunk, 2);
      packets.push(packet);
    }
    this.lastEvent = packets;
    packets.forEach((packet, index) => !lose.includes(index) && this.notify(EVENT_CHAR_UUID, packet));
  }

  /** Sends application-defined live data, if a phone is listening. */
  stream(bytes: Uint8Array): void {
    this.notify(STREAM_CHAR_UUID, bytes);
  }

  get streamWanted(): boolean {
    return (this.listeners.get(STREAM_CHAR_UUID)?.size ?? 0) > 0;
  }

  /** The phone went away: the next one has to show its key again. */
  disconnect(): void {
    this.unlocked = false;
    this.staged = null;
    this.listeners.clear();
  }

  /** What a board's reset button does: no owner and no model. */
  reset(): void {
    this.disconnect();
    this.owner = null;
    this.modelVersion = 0;
    this.weights.fill(0);
    this.config = new Uint8Array(0);
    this.lastEvent = null;
  }

  private get served(): boolean {
    return !this.options.pairing || this.unlocked;
  }

  // ---- Gatt ----

  async read(characteristic: string): Promise<Uint8Array> {
    if (characteristic !== INFO_CHAR_UUID) throw new Error('This characteristic cannot be read.');
    const app = this.options.appInfo ?? new Uint8Array(0);
    const info = new Uint8Array(8 + app.length);
    const view = new DataView(info.buffer);
    info[0] = PROTOCOL_VERSION;
    if (this.options.pairing) {
      info[1] = STATE_PAIRED | (this.owner ? 0 : STATE_PAIRING) | (this.unlocked ? STATE_UNLOCKED : 0);
    }
    view.setUint16(2, this.modelVersion, true);
    view.setUint16(4, this.options.numParams, true);
    view.setUint16(6, this.options.eventBytes, true);
    info.set(app, 8);
    return info;
  }

  async write(characteristic: string, value: Uint8Array): Promise<void> {
    if (characteristic !== CONTROL_CHAR_UUID) throw new Error('This characteristic cannot be written.');
    this.control(value);
  }

  monitor(characteristic: string, onValue: (value: Uint8Array) => void): () => void {
    const set = this.listeners.get(characteristic) ?? new Set();
    this.listeners.set(characteristic, set);
    set.add(onValue);
    return () => void set.delete(onValue);
  }

  private notify(characteristic: string, value: Uint8Array) {
    if (!this.served) return; // not this device's phone
    this.listeners.get(characteristic)?.forEach((listener) => listener(value.slice()));
  }

  /** Mirrors fedtiny_control(). Bad writes are ignored, as on the device. */
  private control(data: Uint8Array): void {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const n = this.options.numParams;
    if (this.options.pairing) {
      if (data[0] === 0x05) {
        if (data.length !== 1 + KEY_BYTES) return;
        const key = data.slice(1);
        if (!this.owner) this.owner = key;
        if (this.owner.every((b, i) => b === key[i])) this.unlocked = true;
        return;
      }
      if (data[0] === 0x06) {
        if (data.length === 1 && this.unlocked) {
          this.owner = null;
          this.unlocked = false;
        }
        return;
      }
      if (!this.unlocked) return;
    }
    switch (data[0]) {
      case 0x01: {
        if (data.length < 5 || data.length > 20 || view.getUint16(3, true) !== n || view.getUint16(1, true) === 0) return;
        this.received.fill(0);
        this.staged = { version: view.getUint16(1, true), config: data.slice(5) };
        return;
      }
      case 0x02: {
        if (!this.staged || data.length < 7 || (data.length - 3) % 4 !== 0) return;
        const first = view.getUint16(1, true);
        const count = (data.length - 3) / 4;
        if (first + count > n) return;
        for (let i = 0; i < count; i++) {
          this.staging[first + i] = view.getFloat32(3 + i * 4, true);
          this.received[first + i] = 1;
        }
        return;
      }
      case 0x03: {
        const staged = this.staged;
        if (!staged || data.length !== 5) return;
        this.staged = null;
        if (this.received.some((got) => !got) || !this.staging.every(Number.isFinite)) return;
        let sum = 0;
        for (const b of new Uint8Array(this.staging.buffer)) sum = (sum + b) >>> 0;
        if (sum !== view.getUint32(1, true)) return;
        this.weights.set(this.staging);
        this.modelVersion = staged.version;
        this.config = staged.config;
        this.options.onModel?.(this);
        return;
      }
      case 0x04:
        if (data.length === 1) this.lastEvent?.forEach((packet) => this.notify(EVENT_CHAR_UUID, packet));
        return;
    }
  }
}
