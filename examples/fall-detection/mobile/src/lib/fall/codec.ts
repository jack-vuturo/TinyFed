/**
 * What the fall detector puts inside FedTiny's opaque fields: the app bytes of
 * the info record, the event payload, the live stream packet and the model
 * config. The board's side of each is in firmware/FedTinyFall/FedTinyFall.ino.
 */
import type { ModelSpec } from '@fedtiny/phone/tfjs';

export const CHANNELS = 6;
/** Weights in the fall model, as compiled into the firmware (FALL_NUM_PARAMS). */
export const FALL_NUM_PARAMS = 1210;
export const CHANNEL_NAMES = ['ax', 'ay', 'az', 'gx', 'gy', 'gz'] as const;
const SAMPLE_BYTES = CHANNELS * 2;

/** The layer spec, plus the keys this app adds (see server/fall_model.py). */
export type FallSpec = ModelSpec & {
  input: { sample_rate_hz: number };
  detection: { alert_threshold: number };
};

/** How the board scales its int16 samples. */
export type ImuInfo = { sampleRateHz: number; accelLsbPerG: number; gyroLsbPerDps: number };

export const DEFAULT_IMU: ImuInfo = { sampleRateHz: 50, accelLsbPerG: 8192, gyroLsbPerDps: 16.4 };

/** Info record app bytes. uint16 x3: sample rate (Hz), accel LSB per g, gyro LSB per 10 deg/s. */
export function decodeImuInfo(app: Uint8Array): ImuInfo {
  if (app.length < 6) return DEFAULT_IMU;
  const view = new DataView(app.buffer, app.byteOffset, app.byteLength);
  const info = {
    sampleRateHz: view.getUint16(0, true),
    accelLsbPerG: view.getUint16(2, true),
    gyroLsbPerDps: view.getUint16(4, true) / 10,
  };
  return info.sampleRateHz && info.accelLsbPerG && info.gyroLsbPerDps ? info : DEFAULT_IMU;
}

export function encodeImuInfo(info: ImuInfo): Uint8Array {
  const out = new Uint8Array(6);
  const view = new DataView(out.buffer);
  view.setUint16(0, info.sampleRateHz, true);
  view.setUint16(2, info.accelLsbPerG, true);
  view.setUint16(4, Math.round(info.gyroLsbPerDps * 10), true);
  return out;
}

const lsb = (info: ImuInfo, channel: number) => (channel < 3 ? info.accelLsbPerG : info.gyroLsbPerDps);

/** Event payload -> window x 6 values in g and deg/s, impact in the middle. */
export function decodeWindow(payload: Uint8Array, info: ImuInfo): Float32Array {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const window = new Float32Array(Math.floor(payload.length / 2));
  for (let i = 0; i < window.length; i++) window[i] = view.getInt16(i * 2, true) / lsb(info, i % CHANNELS);
  return window;
}

/** The int16 the board works in. Used by the demo board and the checks. */
export function encodeWindow(window: Float32Array, info: ImuInfo): Uint8Array {
  const out = new Uint8Array(window.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < window.length; i++) {
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(window[i] * lsb(info, i % CHANNELS)))), true);
  }
  return out;
}

/** One sample in physical units: acceleration in g, rotation in deg/s. */
export type Sample = Float32Array;

/** Live stream packet: uint16 sequence number, then one or more samples of 6 x int16. */
export function decodeImuPacket(bytes: Uint8Array, info: ImuInfo): { seq: number; samples: Sample[] } | null {
  if (bytes.length < 2 + SAMPLE_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor((bytes.length - 2) / SAMPLE_BYTES);
  const samples: Sample[] = [];
  for (let s = 0; s < count; s++) {
    samples.push(decodeWindow(bytes.subarray(2 + s * SAMPLE_BYTES, 2 + (s + 1) * SAMPLE_BYTES), info));
  }
  return { seq: view.getUint16(0, true), samples };
}

export function encodeImuPacket(seq: number, sample: Sample, info: ImuInfo): Uint8Array {
  const out = new Uint8Array(2 + SAMPLE_BYTES);
  new DataView(out.buffer).setUint16(0, seq & 0xffff, true);
  out.set(encodeWindow(sample, info), 2);
  return out;
}

/**
 * Tracks the firmware's sample counter so lost notifications are visible and
 * short gaps can be filled, keeping the trace on a steady time base.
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

/** Model config sent to the board with the weights: one byte, the alert threshold as 0-255. */
export const thresholdConfig = (alertThreshold: number) =>
  Uint8Array.of(Math.max(0, Math.min(255, Math.round(alertThreshold * 255))));
