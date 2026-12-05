import '@tensorflow/tfjs-backend-cpu';
import * as tf from '@tensorflow/tfjs-core';

/**
 * TensorFlow.js recognises browsers and Node but not React Native, where it
 * would be left without a clock or fetch and crash inside `model.fit`. Give it
 * a minimal platform there. The model is ~1.3k parameters, so the pure-JS CPU
 * backend trains it in seconds and no native ML module is needed.
 */
let ready: Promise<void> | null = null;

export function tfReady(): Promise<void> {
  return (ready ??= (async () => {
    const env = tf.env();
    if (!env.platform) {
      env.setPlatform('react-native', {
        fetch: (path: string, init?: RequestInit) => fetch(path, init),
        now: () => (globalThis.performance ? performance.now() : Date.now()),
        encode: (text: string) => new TextEncoder().encode(text),
        decode: (bytes: Uint8Array, encoding: string) => new TextDecoder(encoding).decode(bytes),
        setTimeoutCustom: (fn: () => void, ms: number) => void setTimeout(fn, ms),
        isTypedArray: (a: unknown): a is Float32Array | Int32Array | Uint8Array | Uint8ClampedArray =>
          a instanceof Float32Array ||
          a instanceof Int32Array ||
          a instanceof Uint8Array ||
          a instanceof Uint8ClampedArray,
      });
    }
    await tf.setBackend('cpu');
    await tf.ready();
  })());
}

export { tf };
