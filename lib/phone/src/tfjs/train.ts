import { LocalUpdate, Trainer } from '../server';
import { ModelSpec, buildModel, getFlatWeights, setFlatWeights, toInputTensor } from './model';
import { tf, tfReady } from './tf';

/** One training example: a `window * channels` array in raw units and its label. */
export type LabelledWindow = { label: string; data: Float32Array };

export type EpochProgress = { epoch: number; epochs: number; loss: number; accuracy: number };

/** Trains a copy of the global model on this phone's samples only. */
export async function trainClassifier(
  spec: ModelSpec,
  globalWeights: Float32Array,
  samples: LabelledWindow[],
  onEpoch?: (p: EpochProgress) => void,
): Promise<Required<LocalUpdate>> {
  await tfReady();
  const usable = samples.filter((s) => spec.labels.includes(s.label));
  if (usable.length < spec.training.min_samples) {
    throw new Error(
      `Training needs at least ${spec.training.min_samples} labelled samples. This phone has ${usable.length}.`,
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
    // With balance_classes, each class present counts equally, so a rare class
    // is not drowned out by a common one.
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
          onEpoch?.({ epoch: epoch + 1, epochs, loss: logs?.loss ?? 0, accuracy: logs?.acc ?? 0 }),
      },
    });
    const after = evaluate();
    const weights = getFlatWeights(model);
    if (!weights.every(Number.isFinite)) {
      throw new Error('Training diverged on this data. The update was not sent.');
    }
    return {
      weights,
      numSamples: usable.length,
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

/** `trainClassifier` as a `Trainer` for `FedServer.round()`. */
export function classifierTrainer<Spec extends ModelSpec>(
  samples: LabelledWindow[],
  onEpoch?: (p: EpochProgress) => void,
): Trainer<Spec> {
  return ({ spec, weights }) => trainClassifier(spec, weights, samples, onEpoch);
}

/** Runs the model on the phone, for simulators and for checking a device's own inference. */
export class Classifier {
  private model;
  constructor(
    readonly spec: ModelSpec,
    weights: Float32Array,
  ) {
    this.model = buildModel(spec);
    setFlatWeights(this.model, weights);
  }

  /** Probability of each label, in `spec.labels` order. */
  predict(window: Float32Array): Float32Array {
    return tf.tidy(() => {
      const out = this.model.predict(toInputTensor(this.spec, [window])) as tf.Tensor;
      return out.dataSync().slice() as Float32Array;
    });
  }

  /** Probability of the last label, the usual "positive" class of a detector. */
  score(window: Float32Array): number {
    const probs = this.predict(window);
    return probs[probs.length - 1];
  }

  dispose() {
    this.model.optimizer?.dispose();
    this.model.dispose();
  }
}
