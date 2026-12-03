import { CHANNELS, Sample } from '../protocol';

/**
 * Synthetic wrist-motion signals for the demo board and the simulation script.
 * Each "wearer" gets its own strength, tempo and noise so simulated phones hold
 * different (non-IID) data, like real people.
 */
export type Wearer = { amplitude: number; tempo: number; noise: number; tilt: number };
export type EventKind = 'fall' | 'bump';

export function makeRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export function makeWearer(rng: () => number): Wearer {
  return {
    amplitude: 0.7 + rng() * 0.6,
    tempo: 0.8 + rng() * 0.4,
    noise: 0.02 + rng() * 0.04,
    tilt: (rng() - 0.5) * 0.3,
  };
}

function gauss(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

/** Everyday movement: gravity plus a gentle arm swing. Used for the live trace. */
export function synthSample(t: number, w: Wearer, rng: () => number): Sample {
  const s = new Float32Array(CHANNELS);
  const phase = 2 * Math.PI * w.tempo * t;
  s[0] = w.tilt + 0.15 * w.amplitude * Math.sin(phase);
  s[2] = 1 + 0.1 * w.amplitude * Math.sin(phase * 2);
  s[4] = 40 * w.amplitude * Math.cos(phase);
  for (let c = 0; c < CHANNELS; c++) s[c] += gauss(rng) * w.noise * (c < 3 ? 1 : 60);
  return s;
}

/**
 * A 2-second window with a hard impact in the middle, as the board would capture it.
 *
 * fall: a moment of near weightlessness, the impact, then lying still in a new
 *       orientation.
 * bump: an impact with no fall around it. Half are plain knocks (a clap, setting
 *       the arm down hard); half are jumps or hard sits, which also dip before the
 *       impact but end upright and still moving. Those are the hard negatives.
 */
export function synthEventWindow(
  kind: EventKind,
  window: number,
  rateHz: number,
  w: Wearer,
  rng: () => number,
): Float32Array {
  const out = new Float32Array(window * CHANNELS);
  const mid = Math.floor(window / 2);
  const t0 = rng() * 10;
  const peak = (kind === 'fall' ? 2.6 + rng() * 3 : 2.2 + rng() * 2) * Math.min(1.2, w.amplitude + 0.3);
  const dip = kind === 'fall' || rng() < 0.5;
  const dipLength = Math.floor((kind === 'fall' ? 0.25 + rng() * 0.25 : 0.1 + rng() * 0.12) * rateHz);
  const hit = [gauss(rng), gauss(rng), gauss(rng)];
  const hitNorm = Math.hypot(hit[0], hit[1], hit[2]) || 1;
  // After a fall the arm rests in a different orientation.
  const restAxis = rng() < 0.5 ? 0 : 1;
  const restSign = rng() < 0.5 ? -1 : 1;

  for (let i = 0; i < window; i++) {
    const s = synthSample(t0 + i / rateHz, w, rng);
    const sinceHit = i - mid;
    if (dip && sinceHit < 0 && sinceHit >= -dipLength) {
      const depth = kind === 'fall' ? 0.25 : 0.55;
      for (let c = 0; c < 3; c++) s[c] *= depth;
      if (kind === 'fall') for (let c = 3; c < 6; c++) s[c] += 180 * w.amplitude * gauss(rng);
    }
    if (sinceHit >= 0 && sinceHit <= 2) {
      const strength = peak * [1, 0.45, 0.15][sinceHit];
      for (let c = 0; c < 3; c++) s[c] += (strength * hit[c]) / hitNorm;
      for (let c = 3; c < 6; c++) s[c] += (kind === 'fall' ? 250 : 60) * gauss(rng) * [1, 0.5, 0.2][sinceHit];
    }
    if (kind === 'fall' && sinceHit > 2) {
      // Settle into lying still.
      const settle = Math.min(1, (sinceHit - 2) / 8);
      const rest = [0, 0, 0];
      rest[restAxis] = restSign;
      for (let c = 0; c < 3; c++) s[c] = s[c] * (1 - settle) + (rest[c] + gauss(rng) * w.noise) * settle;
      for (let c = 3; c < 6; c++) s[c] *= 1 - settle * 0.9;
    }
    out.set(s, i * CHANNELS);
  }
  return out;
}
