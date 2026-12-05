import { createBleTransport } from '@fedtiny/phone/ble-plx';

/**
 * Real sensors, over Bluetooth. The restore identifier lets iOS keep the sensor
 * connection when it closes the app, and start the app again when the sensor
 * sends something.
 */
export const bleTransport = createBleTransport({ restoreStateIdentifier: 'fedtiny-sensor' });
