import * as tfl from '@tensorflow/tfjs-layers';

import { tf } from './tf';

/** One layer of a layer-spec model. Mirrors lib/server/fedtiny/layers.py. */
export type LayerSpec =
  | { type: 'conv1d'; filters: number; kernel: number; stride: number; activation: string }
  | { type: 'global_avg_pool1d' }
  | { type: 'dense'; units: number | 'num_labels'; activation: string };

/**
 * A sequence classifier described by its layers. Applications extend this with
 * their own keys (thresholds, sample rates); the server passes them through.
 */
export type ModelSpec = {
  name: string;
  /** `window` time steps of `channels` values; each channel is divided by its `channel_scale`. */
  input: { window: number; channels: number; channel_scale?: number[] };
  labels: string[];
  layers: LayerSpec[];
  training: {
    optimizer: 'sgd' | 'adam';
    learning_rate: number;
    epochs: number;
    batch_size: number;
    min_samples: number;
    balance_classes?: boolean;
  };
};

export function buildModel(spec: ModelSpec): tfl.Sequential {
  const model = tfl.sequential();
  spec.layers.forEach((layer, i) => {
    const inputShape = i === 0 ? { inputShape: [spec.input.window, spec.input.channels] } : {};
    switch (layer.type) {
      case 'conv1d':
        model.add(
          tfl.layers.conv1d({
            ...inputShape,
            filters: layer.filters,
            kernelSize: layer.kernel,
            strides: layer.stride,
            padding: 'valid',
            activation: layer.activation as 'relu',
          }),
        );
        break;
      case 'global_avg_pool1d':
        model.add(tfl.layers.globalAveragePooling1d({ ...inputShape }));
        break;
      case 'dense':
        model.add(
          tfl.layers.dense({
            ...inputShape,
            units: layer.units === 'num_labels' ? spec.labels.length : layer.units,
            activation: layer.activation as 'relu',
          }),
        );
        break;
      default:
        throw new Error(`This app version cannot build layer type "${(layer as LayerSpec).type}".`);
    }
  });
  model.compile({
    // Optimizer state is rebuilt every round, so only weights are ever shared.
    optimizer:
      spec.training.optimizer === 'adam'
        ? tf.train.adam(spec.training.learning_rate)
        : tf.train.sgd(spec.training.learning_rate),
    loss: 'categoricalCrossentropy',
    metrics: ['accuracy'],
  });
  return model;
}

/** All weights as one flat vector, in the same order the server stores them. */
export function getFlatWeights(model: tfl.LayersModel): Float32Array {
  const tensors = model.getWeights();
  const out = new Float32Array(tensors.reduce((n, t) => n + t.size, 0));
  let offset = 0;
  for (const t of tensors) {
    out.set(t.dataSync() as Float32Array, offset);
    offset += t.size;
  }
  return out;
}

export function setFlatWeights(model: tfl.LayersModel, flat: Float32Array) {
  const current = model.getWeights();
  const expected = current.reduce((n, t) => n + t.size, 0);
  if (flat.length !== expected) {
    throw new Error(`Got ${flat.length} weights but this model has ${expected}.`);
  }
  let offset = 0;
  const next = current.map((t) => {
    const slice = flat.slice(offset, offset + t.size);
    offset += t.size;
    return tf.tensor(slice, t.shape);
  });
  model.setWeights(next);
  next.forEach((t) => t.dispose());
}

/** Divides each channel by its scale (so inputs sit in roughly [-1, 1]) and stacks the windows. */
export function toInputTensor(spec: ModelSpec, windows: Float32Array[]): tf.Tensor3D {
  const { window, channels, channel_scale } = spec.input;
  const data = new Float32Array(windows.length * window * channels);
  windows.forEach((w, n) => {
    if (w.length !== window * channels) throw new Error('A stored sample has the wrong length.');
    const base = n * window * channels;
    for (let i = 0; i < w.length; i++) data[base + i] = w[i] / (channel_scale?.[i % channels] ?? 1);
  });
  return tf.tensor3d(data, [windows.length, window, channels]);
}
