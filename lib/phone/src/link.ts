import {
  CMD_FORGET,
  CMD_RESEND,
  CONTROL_CHAR_UUID,
  DeviceEvent,
  DeviceInfo,
  EVENT_CHAR_UUID,
  EventAssembler,
  INFO_CHAR_UUID,
  NotOwnerError,
  STATE_PAIRED,
  STATE_UNLOCKED,
  STREAM_CHAR_UUID,
  decodeInfo,
  deviceVersion,
  encodeModelUpload,
  pairCommand,
} from './protocol';

/**
 * The four GATT operations FedTiny needs, on the FedTiny service of one
 * connected device. Implement this for any BLE stack (`@fedtiny/phone/ble-plx`
 * does it for react-native-ble-plx) or in memory for tests and simulators.
 */
export interface Gatt {
  read(characteristic: string): Promise<Uint8Array>;
  /** A write with response: resolves once the device has acknowledged it. */
  write(characteristic: string, value: Uint8Array): Promise<void>;
  /** Subscribes to notifications. Returns a function that unsubscribes. */
  monitor(characteristic: string, onValue: (value: Uint8Array) => void): () => void;
}

export type UploadOptions = {
  /** Up to 15 application bytes that take effect together with the weights. */
  config?: Uint8Array;
  /** Called with 0..1 as the upload proceeds. */
  onProgress?: (fraction: number) => void;
};

/** An open FedTiny session with one device. */
export type DeviceLink = {
  /** What the device reported on connect. `modelVersion` is kept up to date. */
  info: DeviceInfo;
  /**
   * Turns the device's live stream on (pass a listener) or off (pass null).
   * Events arrive either way; the stream is for showing live data on screen.
   */
  setStream: (onData: ((bytes: Uint8Array) => void) | null) => void;
  /** Writes a model to the device and confirms the device switched to it. */
  uploadModel: (serverVersion: number, weights: Float32Array, options?: UploadOptions) => Promise<void>;
  /** Asks the device to send its last event again, for example after the app was closed. */
  resend: () => Promise<void>;
  /**
   * Makes a paired device forget this phone and go back to pairing mode. The
   * device then drops the connection.
   */
  forget: () => Promise<void>;
  /** Stops listening. Does not disconnect; that is the transport's job. */
  close: () => void;
};

export type LinkOptions = {
  /** Ask for an event again if it stalls partway for this long. Default 1500 ms. */
  resendAfterMs?: number;
  /** Give up asking after this many tries per event. Default 3. */
  maxResends?: number;
  /**
   * This phone's pairing key (`makePairingKey`). A device that uses pairing
   * serves only the phone that owns it: in pairing mode this key claims it,
   * otherwise it must match its owner's or `openLink` throws `NotOwnerError`.
   */
  key?: Uint8Array;
};

/**
 * Starts a FedTiny session over an established connection: reads the device's
 * info, then delivers each complete event to `onEvent`.
 */
export async function openLink(
  gatt: Gatt,
  onEvent: (event: DeviceEvent) => void,
  { resendAfterMs = 1500, maxResends = 3, key }: LinkOptions = {},
): Promise<DeviceLink> {
  let info = decodeInfo(await gatt.read(INFO_CHAR_UUID));
  // Pair first: such a device sends nothing to a phone that has not shown its key.
  if (info.pairing & STATE_PAIRED && !(info.pairing & STATE_UNLOCKED)) {
    if (!key) throw new Error('This device needs a pairing key. Pass `key` when connecting.');
    await gatt.write(CONTROL_CHAR_UUID, pairCommand(key));
    info = decodeInfo(await gatt.read(INFO_CHAR_UUID));
    if (!(info.pairing & STATE_UNLOCKED)) throw new NotOwnerError();
  }

  // Notifications are not acknowledged end to end, so if an event stalls
  // partway the device is asked to send it again.
  const assembler = new EventAssembler();
  let stall: ReturnType<typeof setTimeout> | null = null;
  let resends = 0;
  const stopEvents = gatt.monitor(EVENT_CHAR_UUID, (packet) => {
    const event = assembler.accept(packet);
    if (stall) clearTimeout(stall);
    stall = null;
    if (event) {
      resends = 0;
      onEvent(event);
    } else if (assembler.pending && resends < maxResends) {
      stall = setTimeout(() => {
        resends++;
        gatt.write(CONTROL_CHAR_UUID, CMD_RESEND).catch(() => {});
      }, resendAfterMs);
    }
  });

  let stopStream: (() => void) | null = null;
  const setStream: DeviceLink['setStream'] = (onData) => {
    stopStream?.();
    stopStream = onData ? gatt.monitor(STREAM_CHAR_UUID, onData) : null;
  };

  return {
    info,
    setStream,
    uploadModel: async (serverVersion, weights, { config, onProgress } = {}) => {
      if (weights.length !== info.numParams) {
        throw new Error(
          `This model has ${weights.length} weights but the device's firmware is built for ${info.numParams}.`,
        );
      }
      const commands = encodeModelUpload(serverVersion, weights, config);
      for (let i = 0; i < commands.length; i++) {
        await gatt.write(CONTROL_CHAR_UUID, commands[i]);
        if (i % 10 === 0) onProgress?.(i / commands.length);
      }
      const installed = decodeInfo(await gatt.read(INFO_CHAR_UUID)).modelVersion;
      if (installed !== deviceVersion(serverVersion)) {
        throw new Error('The device did not accept the new model. It keeps using its previous one.');
      }
      info.modelVersion = installed;
      onProgress?.(1);
    },
    resend: () => gatt.write(CONTROL_CHAR_UUID, CMD_RESEND),
    forget: () => gatt.write(CONTROL_CHAR_UUID, CMD_FORGET),
    close: () => {
      if (stall) clearTimeout(stall);
      stall = null;
      stopEvents();
      setStream(null);
    },
  };
}
