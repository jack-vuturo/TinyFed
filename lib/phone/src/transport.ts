import { DeviceLink } from './link';
import { DeviceEvent } from './protocol';

/** `pairing` is true while the device will accept this phone: it has no owner, or does not use pairing. */
export type FoundDevice = { id: string; name: string; rssi: number | null; pairing: boolean };

export type ConnectionHandlers = {
  onEvent: (event: DeviceEvent) => void;
  /** The link dropped without `disconnect()` being called. */
  onDisconnect: (reason?: string) => void;
};

/** A `DeviceLink` that also owns the connection. */
export type Connection = Omit<DeviceLink, 'close'> & { disconnect: () => Promise<void> };

/** A way of reaching devices: real Bluetooth, or a simulator. */
export type Transport = {
  available: boolean;
  /** Scans for FedTiny devices until the returned function is called. */
  scan: (onFound: (device: FoundDevice) => void, onError: (message: string) => void) => () => void;
  /**
   * `wait` keeps trying until the device is back in range (used to reconnect);
   * otherwise the attempt fails after ten seconds. `key` is this phone's
   * pairing key; a device owned by another phone rejects with `NotOwnerError`.
   */
  connect: (
    deviceId: string,
    handlers: ConnectionHandlers,
    options?: { wait?: boolean; key?: Uint8Array },
  ) => Promise<Connection>;
  /** Abandons a connection attempt that is still waiting. */
  cancel: (deviceId: string) => Promise<void>;
};

/** A transport for platforms with no Bluetooth, such as a browser build. */
export function unavailableTransport(message: string): Transport {
  return {
    available: false,
    scan: (_onFound, onError) => {
      onError(message);
      return () => {};
    },
    connect: async () => {
      throw new Error(message);
    },
    cancel: async () => {},
  };
}
