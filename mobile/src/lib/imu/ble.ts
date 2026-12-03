import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, State } from 'react-native-ble-plx';

import { base64ToBytes, bytesToBase64 } from '../base64';
import {
  CMD_RESEND,
  CONTROL_CHAR_UUID,
  DEFAULT_INFO,
  EVENT_CHAR_UUID,
  EventAssembler,
  IMU_CHAR_UUID,
  INFO_CHAR_UUID,
  SERVICE_UUID,
  SequenceTracker,
  boardVersion,
  decodeImuPacket,
  decodeInfo,
  encodeModelUpload,
} from '../protocol';
import { ImuTransport } from './types';

let manager: BleManager | null = null;
const ble = () => (manager ??= new BleManager());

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

export const bleTransport: ImuTransport = {
  available: true,

  scan(onFound, onError) {
    let stopped = false;
    (async () => {
      const problem = (await ensurePermissions()) ?? (await waitForPoweredOn());
      if (stopped) return;
      if (problem) return onError(problem);
      // Filtering by service UUID hides every device that is not running our firmware.
      ble().startDeviceScan([SERVICE_UUID], null, (error, device) => {
        if (error) return onError(error.message);
        if (device) {
          onFound({ id: device.id, name: device.localName ?? device.name ?? 'Unnamed board', rssi: device.rssi });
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

  async connect(deviceId, { stream, onEvent, onDisconnect, onDropped }, options) {
    await ble().stopDeviceScan();
    // Waiting mode has no timeout: the phone connects whenever the board is back in range.
    const device = await ble().connectToDevice(
      deviceId,
      options?.wait ? { autoConnect: Platform.OS === 'android' } : { timeout: 10000 },
    );
    try {
      await device.discoverAllServicesAndCharacteristics();
      const readInfo = async () => {
        const c = await device.readCharacteristicForService(SERVICE_UUID, INFO_CHAR_UUID);
        return c.value ? decodeInfo(base64ToBytes(c.value)) : DEFAULT_INFO;
      };
      const info = await readInfo();
      const control = (command: Uint8Array) =>
        device.writeCharacteristicWithResponseForService(SERVICE_UUID, CONTROL_CHAR_UUID, bytesToBase64(command));

      // Fall events. Notifications are not acknowledged end to end, so if an
      // event stalls partway the board is asked to send it again.
      const assembler = new EventAssembler();
      let stall: ReturnType<typeof setTimeout> | null = null;
      let resends = 0;
      const events = device.monitorCharacteristicForService(SERVICE_UUID, EVENT_CHAR_UUID, (error, c) => {
        if (error || !c?.value) return; // disconnects are reported by onDisconnected below
        const event = assembler.accept(base64ToBytes(c.value), info);
        if (stall) clearTimeout(stall);
        stall = null;
        if (event) {
          resends = 0;
          onEvent(event);
        } else if (assembler.pending && resends < 3) {
          stall = setTimeout(() => {
            resends++;
            control(CMD_RESEND).catch(() => {});
          }, 1500);
        }
      });

      // Live trace, only while a screen is showing it.
      const tracker = new SequenceTracker();
      let live: { remove: () => void } | null = null;
      const setLive = async (on: boolean) => {
        if (on === !!live) return;
        if (!on) {
          live?.remove();
          live = null;
          return;
        }
        tracker.reset();
        let last: Float32Array | null = null;
        live = device.monitorCharacteristicForService(SERVICE_UUID, IMU_CHAR_UUID, (error, c) => {
          if (error || !c?.value) return;
          const packet = decodeImuPacket(base64ToBytes(c.value), info);
          if (!packet) return;
          const missing = tracker.accept(packet.seq, packet.samples.length);
          if (missing > 0) {
            onDropped(tracker.dropped);
            // Hold the last value across short gaps so the trace keeps its time base.
            if (last && missing <= 10) for (let i = 0; i < missing; i++) stream.push(last);
          }
          for (const sample of packet.samples) stream.push(sample);
          last = packet.samples[packet.samples.length - 1];
        });
      };

      let closing = false;
      const cleanup = () => {
        if (stall) clearTimeout(stall);
        events.remove();
        live?.remove();
        live = null;
        lost.remove();
      };
      const lost = device.onDisconnected((error) => {
        cleanup();
        if (!closing) onDisconnect(error?.message ?? 'The board went out of range or lost power.');
      });

      return {
        info,
        setLive,
        uploadModel: async (serverVersion, weights, alertThreshold, onProgress) => {
          const commands = encodeModelUpload(serverVersion, weights, alertThreshold);
          for (let i = 0; i < commands.length; i++) {
            await control(commands[i]);
            if (i % 10 === 0) onProgress(i / commands.length);
          }
          const installed = (await readInfo()).modelVersion;
          if (installed !== boardVersion(serverVersion)) {
            throw new Error('The board did not accept the new model. It keeps using its previous one.');
          }
          info.modelVersion = installed;
          onProgress(1);
        },
        disconnect: async () => {
          closing = true;
          cleanup();
          await ble().cancelDeviceConnection(deviceId).catch(() => {});
        },
      };
    } catch (e) {
      await ble().cancelDeviceConnection(deviceId).catch(() => {});
      throw e;
    }
  },
};
