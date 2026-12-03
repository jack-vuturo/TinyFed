import { ImuTransport } from './types';

// Bluetooth goes through a native module, which does not exist in the browser.
export const bleTransport: ImuTransport = {
  available: false,
  scan: (_onFound, onError) => {
    onError('Bluetooth needs the Android or iOS app. Use the demo board here.');
    return () => {};
  },
  connect: async () => {
    throw new Error('Bluetooth is not available in the browser.');
  },
  cancel: async () => {},
};
