import { Metrics, ModelInfo, SubmitResult, api } from './api';
import { ModelSpec, buildModel, getFlatWeights, setFlatWeights, toInputTensor } from './model';
import { tf, tfReady } from './tf';

export type LabelledWindow = { label: string; data: Float32Array };

export type Progress =
  | { step: 'download' }
  | { step: 'train'; epoch: number; epochs: number; loss: number; accuracy: number }
  | { step: 'upload' };

export type RoundResult = {
  baseVersion: number;
  numSamples: number;
  metrics: Metrics;
  server: SubmitResult;
};

/** Trains a copy of the global model on this phone's samples only. */
export async function trainLocally(
  spec: ModelSpec,
  globalWeights: Float32Array,
  samples: LabelledWindow[],
  onProgress?: (p: Progress) => void,
): Promise<{ weights: Float32Array; metrics: Metrics }> {
  await tfReady();
  const usable = samples.filter((s) => spec.labels.includes(s.label));
  if (usable.length < spec.training.min_samples) {
    throw new Error(
      `Answer at least ${spec.training.min_samples} "Did you fall?" prompts before training. This phone has ${usable.length}.`,
    );
  }
  const model = buildModel(spec);
  const xs = toInputTensor(spec, usable.map((s) => s.data));
  const ys = tf.tidy(() =>
    tf.cast(tf.oneHot(tf.tensor1d(usable.map((s) => spec.labels.indexOf(s.label)), 'int32'), spec.labels.length), 'float32'),
  );
  const evaluate = () => {
    const [loss, accuracy] = model.evaluate(xs, ys, { batchSize: 64, verbose: 0 }) as tf.Scalar[];
    const result = { loss: loss.dataSync()[0], accuracy: accuracy.dataSync()[0] };
    loss.dispose();
    accuracy.dispose();
    return result;
  };
  try {
    setFlatWeights(model, globalWeights);
    const before = evaluate();
    const { epochs, batch_size } = spec.training;
    // Falls are rare. Weight each class equally so the many "no" answers do not
    // simply teach the model to never alert.
    const counts = spec.labels.map((label) => usable.filter((s) => s.label === label).length);
    const present = counts.filter((n) => n > 0).length;
    const classWeight =
      spec.training.balance_classes && present > 1
        ? Object.fromEntries(counts.map((n, i) => [i, n > 0 ? usable.length / (present * n) : 0]))
        : undefined;
    await model.fit(xs, ys, {
      classWeight,
      epochs,
      batchSize: batch_size,
      shuffle: true,
      verbose: 0,
      yieldEvery: 50, // let the UI breathe between batches
      callbacks: {
        onEpochEnd: (epoch, logs) =>
          onProgress?.({ step: 'train', epoch: epoch + 1, epochs, loss: logs?.loss ?? 0, accuracy: logs?.acc ?? 0 }),
      },
    });
    const after = evaluate();
    const weights = getFlatWeights(model);
    if (!weights.every(Number.isFinite)) {
      throw new Error('Training diverged on this data. The update was not sent.');
    }
    return {
      weights,
      metrics: {
        loss_before: before.loss,
        accuracy_before: before.accuracy,
        loss_after: after.loss,
        accuracy_after: after.accuracy,
      },
    };
  } finally {
    xs.dispose();
    ys.dispose();
    model.optimizer?.dispose();
    model.dispose();
  }
}

/**
 * One federated round from this phone's side: download the global model, train
 * locally, upload the weights. Only weights and four summary numbers leave the
 * phone; sensor recordings never do.
 */
export async function runRound(
  serverUrl: string,
  token: string,
  samples: LabelledWindow[],
  onProgress?: (p: Progress) => void,
): Promise<RoundResult> {
  onProgress?.({ step: 'download' });
  const info: ModelInfo = await api.modelInfo(serverUrl);
  const { version, weights: globalWeights } = await api.weights(serverUrl);
  const { weights, metrics } = await trainLocally(info.spec, globalWeights, samples, onProgress);
  onProgress?.({ step: 'upload' });
  const numSamples = samples.filter((s) => info.spec.labels.includes(s.label)).length;
  const server = await api.submit(serverUrl, token, version, weights, numSamples, metrics);
  return { baseVersion: version, numSamples, metrics, server };
}

/** Runs the model on the phone. The demo board and the tests use it; real boards score events themselves. */
export class Classifier {
  private model;
  constructor(
    readonly spec: ModelSpec,
    weights: Float32Array,
  ) {
    this.model = buildModel(spec);
    setFlatWeights(this.model, weights);
  }

  /** Probability of the last label ("fall"), matching what the board reports. */
  score(window: Float32Array): number {
    return tf.tidy(() => {
      const out = this.model.predict(toInputTensor(this.spec, [window])) as tf.Tensor;
      const probs = out.dataSync();
      return probs[probs.length - 1];
    });
  }

  dispose() {
    this.model.optimizer?.dispose();
    this.model.dispose();
  }
}
