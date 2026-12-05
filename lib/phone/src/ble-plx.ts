/**
 * A FedTiny `Transport` over react-native-ble-plx: scanning, permissions,
 * connecting (and waiting to reconnect), and the GATT plumbing for `openLink`.
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { BleErrorCode, BleManager, State } from 'react-native-ble-plx';

import { base64ToBytes, bytesToBase64 } from './base64';
import { Gatt, LinkOptions, openLink } from './link';
import { SERVICE_UUID, advertisedPairing } from './protocol';
import { Transport } from './transport';

// iOS closes background apps when it needs memory. With a restore identifier it
// keeps the device connection alive on the app's behalf and starts the app
// again, in the background, when the device sends something. The devices it
// handed back are remembered here so connect() can pick the link up where it was.
const restored = new Set<string>();
let restoreIdentifier: string | undefined;
let manager: BleManager | null = null;
const ble = () =>
  (manager ??= new BleManager(
    restoreIdentifier
      ? {
          restoreStateIdentifier: restoreIdentifier,
          restoreStateFunction: (state) => state?.connectedPeripherals.forEach((device) => restored.add(device.id)),
        }
      : undefined,
  ));

export type BleTransportOptions = LinkOptions & {
  /**
   * iOS only: keep the connection when iOS closes the app in the background and
   * relaunch the app when the device sends something. Any stable string. Needs
   * the Bluetooth background mode.
   */
  restoreStateIdentifier?: string;
};

async function ensurePermissions(): Promise<string | null> {
  if (Platform.OS !== 'android') return null;
  const wanted =
    Number(Platform.Version) >= 31
      ? [
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        ]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
  const result = await PermissionsAndroid.requestMultiple(wanted);
  const granted = wanted.every((p) => result[p] === PermissionsAndroid.RESULTS.GRANTED);
  return granted ? null : 'Bluetooth permission was denied. Allow it in system settings, then scan again.';
}

function waitForPoweredOn(): Promise<string | null> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      subscription.remove();
      resolve('Bluetooth did not become ready. Check that it is turned on.');
    }, 5000);
    const subscription = ble().onStateChange((state) => {
      const problem =
        state === State.PoweredOff
          ? 'Bluetooth is off. Turn it on, then scan again.'
          : state === State.Unauthorized
            ? 'This app is not allowed to use Bluetooth. Allow it in system settings.'
            : state === State.Unsupported
              ? 'This phone does not support Bluetooth Low Energy.'
              : null;
      if (state !== State.PoweredOn && problem === null) return; // still starting up
      clearTimeout(timeout);
      subscription.remove();
      resolve(problem);
    }, true);
  });
}

export function createBleTransport({ restoreStateIdentifier, ...options }: BleTransportOptions = {}): Transport {
  restoreIdentifier ??= restoreStateIdentifier;
  return {
    available: true,

    scan(onFound, onError) {
      let stopped = false;
      (async () => {
        const problem = (await ensurePermissions()) ?? (await waitForPoweredOn());
        if (stopped) return;
        if (problem) return onError(problem);
        // Filtering by service UUID hides every device that is not running FedTiny firmware.
        ble().startDeviceScan([SERVICE_UUID], null, (error, device) => {
          if (error) return onError(error.message);
          if (device) {
            onFound({
              id: device.id,
              name: device.localName ?? device.name ?? 'Unnamed device',
              rssi: device.rssi,
              pairing: advertisedPairing(device.manufacturerData ? base64ToBytes(device.manufacturerData) : null),
            });
          }
        });
      })().catch((e) => onError(String(e?.message ?? e)));
      return () => {
        stopped = true;
        ble().stopDeviceScan();
      };
    },

    cancel: async (deviceId) => {
      await ble().cancelDeviceConnection(deviceId).catch(() => {});
    },

    async connect(deviceId, { onEvent, onDisconnect }, connectOptions) {
      await ble().stopDeviceScan();
      // A link that outlived the app (see `restored`) is still open. The packets
      // that woke the app arrived before anything was listening, so once we are
      // listening the device is asked to send its last event again.
      const resumed = restored.delete(deviceId) || (await ble().isDeviceConnected(deviceId).catch(() => false));
      // Waiting mode has no timeout: the phone connects whenever the device is back in range.
      const device = await ble()
        .connectToDevice(deviceId, connectOptions?.wait ? { autoConnect: Platform.OS === 'android' } : { timeout: 10000 })
        .catch(async (e) => {
          // Already connected is what we wanted; fetch the open link instead.
          const [open] = e?.errorCode === BleErrorCode.DeviceAlreadyConnected ? await ble().devices([deviceId]) : [];
          if (!open) throw e;
          return open;
        });
      try {
        await device.discoverAllServicesAndCharacteristics();
        const gatt: Gatt = {
          read: async (characteristic) => {
            const c = await device.readCharacteristicForService(SERVICE_UUID, characteristic);
            return c.value ? base64ToBytes(c.value) : new Uint8Array(0);
          },
          write: async (characteristic, value) => {
            await device.writeCharacteristicWithResponseForService(SERVICE_UUID, characteristic, bytesToBase64(value));
          },
          monitor: (characteristic, onValue) => {
            const subscription = device.monitorCharacteristicForService(SERVICE_UUID, characteristic, (error, c) => {
              // Disconnects are reported by onDisconnected below.
              if (!error && c?.value) onValue(base64ToBytes(c.value));
            });
            return () => subscription.remove();
          },
        };
        const link = await openLink(gatt, onEvent, { ...options, key: connectOptions?.key });
        if (resumed) link.resend().catch(() => {});

        let closing = false;
        const lost = device.onDisconnected((error) => {
          link.close();
          lost.remove();
          if (!closing) onDisconnect(error?.message ?? 'The device went out of range or lost power.');
        });

        return {
          info: link.info,
          setStream: link.setStream,
          uploadModel: link.uploadModel,
          resend: link.resend,
          forget: link.forget,
          disconnect: async () => {
            closing = true;
            link.close();
            lost.remove();
            await ble().cancelDeviceConnection(deviceId).catch(() => {});
          },
        };
      } catch (e) {
        await ble().cancelDeviceConnection(deviceId).catch(() => {});
        throw e;
      }
    },
  };
}
