import { CHANNELS, Sample } from '../protocol';

type Listener = (sample: Sample) => void;

/**
 * Holds the most recent IMU samples from whichever source is active. Samples
 * arrive at 50 Hz, so this lives outside React state; screens subscribe or poll.
 */
export class ImuStream {
  private readonly ring: Float32Array;
  private head = 0;
  private listeners = new Set<Listener>();
  total = 0;

  constructor(readonly capacity = 400) {
    this.ring = new Float32Array(capacity * CHANNELS);
  }

  push(sample: Sample) {
    this.ring.set(sample, this.head * CHANNELS);
    this.head = (this.head + 1) % this.capacity;
    this.total++;
    this.listeners.forEach((listener) => listener(sample));
  }

  /** The last `count` samples, oldest first, or null if fewer have arrived. */
  latest(count: number): Float32Array | null {
    if (count > this.capacity || this.total < count) return null;
    const out = new Float32Array(count * CHANNELS);
    const start = (this.head - count + this.capacity) % this.capacity;
    for (let i = 0; i < count; i++) {
      const from = ((start + i) % this.capacity) * CHANNELS;
      out.set(this.ring.subarray(from, from + CHANNELS), i * CHANNELS);
    }
    return out;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clear() {
    this.head = 0;
    this.total = 0;
  }
}
