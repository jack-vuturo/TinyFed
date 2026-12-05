import { unavailableTransport } from '@fedtiny/phone';

// Bluetooth goes through a native module, which does not exist in the browser.
export const bleTransport = unavailableTransport('Bluetooth needs the Android or iOS app. Use the demo board here.');
