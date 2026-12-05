import { unavailableTransport } from '@fedtiny/phone';

// Bluetooth goes through a native module, which does not exist in the browser.
export const bleTransport = unavailableTransport('Connecting a real sensor needs the phone app. Try it without a sensor here.');
