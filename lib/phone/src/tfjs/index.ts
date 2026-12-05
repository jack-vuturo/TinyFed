/**
 * Optional: build and train layer-spec models (the format of the server's
 * `fedtiny.layers`) with TensorFlow.js on the phone. Needs @tensorflow/tfjs-core,
 * -layers and -backend-cpu in the app. Bring your own `Trainer` instead if the
 * model does not fit a layer spec.
 */
export * from './model';
export * from './tf';
export * from './train';
