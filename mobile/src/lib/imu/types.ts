import { BoardEvent, DeviceInfo } from '../protocol';
import { EventKind } from './synthetic';
import { ImuStream } from './stream';

export type FoundDevice = { id: string; name: string; rssi: number | null };

export type ConnectionHandlers = {
  stream: ImuStream;
  onEvent: (event: BoardEvent) => void;
  onDisconnect: (reason?: string) => void;
  onDropped: (total: number) => void;
};

export type Connection = {
  info: DeviceInfo;
  disconnect: () => Promise<void>;
  /** Turns the 50 Hz live trace on or off. Events arrive either way. */
  setLive: (on: boolean) => Promise<void>;
  /** Writes a model to the board and confirms the board switched to it. */
  uploadModel: (
    serverVersion: number,
    weights: Float32Array,
    alertThreshold: number,
    onProgress: (fraction: number) => void,
  ) => Promise<void>;
  /** Demo board only: pretend an impact happened. */
  simulate?: (kind: EventKind) => void;
};

/** A way of reaching a board: real Bluetooth, or the built-in demo. */
export type ImuTransport = {
  available: boolean;
  /** Scans until the returned function is called. */
  scan: (onFound: (device: FoundDevice) => void, onError: (message: string) => void) => () => void;
  /**
   * `wait` keeps trying until the board is back in range (used to reconnect);
   * otherwise the attempt fails after ten seconds.
   */
  connect: (deviceId: string, handlers: ConnectionHandlers, options?: { wait?: boolean }) => Promise<Connection>;
  /** Abandons a connection attempt that is still waiting. */
  cancel: (deviceId: string) => Promise<void>;
};
