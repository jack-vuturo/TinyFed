---
title: API reference
description: Every export of @fedtiny/phone, grouped by what it is for.
---

All of these come from the main entry point, `@fedtiny/phone`, unless a section says otherwise.

## Transport

A `Transport` is a way of reaching devices: real Bluetooth, or a simulator.

```ts
type Transport = {
  available: boolean;
  scan(onFound: (device: FoundDevice) => void, onError: (message: string) => void): () => void;
  connect(deviceId: string, handlers: ConnectionHandlers,
          options?: { wait?: boolean; key?: Uint8Array }): Promise<Connection>;
  cancel(deviceId: string): Promise<void>;
};
```

| Member | Description |
| ------ | ----------- |
| `available` | `false` on platforms with no Bluetooth |
| `scan` | Scans for TinyFed devices until the returned function is called |
| `connect` | Connects and opens a session. Without `wait` the attempt fails after ten seconds. With `wait` it keeps trying until the device is in range. `key` is this phone's [pairing](/docs/pairing) key. |
| `cancel` | Abandons a connection attempt that is still waiting |

`FoundDevice` is `{ id, name, rssi, pairing }`. `ConnectionHandlers` is `{ onEvent, onDisconnect }`. A `Connection` is a `DeviceLink` whose `close` is replaced by `disconnect(): Promise<void>`.

### createBleTransport

From `@fedtiny/phone/ble-plx`.

```ts
createBleTransport(options?: LinkOptions & { restoreStateIdentifier?: string }): Transport
```

A `Transport` for react-native-ble-plx. It requests Android's Bluetooth permissions when scanning and reports a plain-language message through `onError` if Bluetooth is off, unsupported or not allowed.

### unavailableTransport

```ts
unavailableTransport(message: string): Transport
```

A transport for platforms with no Bluetooth, such as a browser build. Every operation reports `message`.

## Device link

### openLink

```ts
openLink(gatt: Gatt, onEvent: (event: DeviceEvent) => void, options?: LinkOptions): Promise<DeviceLink>
```

Starts a session over an established connection: reads the device's info, pairs if the device requires it, then delivers each complete event to `onEvent`.

| Option | Default | Meaning |
| ------ | ------- | ------- |
| `resendAfterMs` | `1500` | Ask for an event again if it stalls partway for this long |
| `maxResends` | `3` | Give up asking after this many tries per event |
| `key` | none | This phone's pairing key. Required for a device that uses pairing. |

Throws `NotOwnerError` if the device is owned by another phone, and an `Error` if the device speaks a different protocol version.

### DeviceLink

| Member | Description |
| ------ | ----------- |
| `info: DeviceInfo` | What the device reported on connect. `modelVersion` is kept up to date. |
| `setStream(onData \| null)` | Turns the device's live stream on or off |
| `uploadModel(serverVersion, weights, options?)` | Writes a model and confirms the device switched to it. `options` is `{ config?: Uint8Array; onProgress?: (fraction) => void }`. |
| `resend()` | Asks the device to send its last event again |
| `forget()` | Makes a paired device forget this phone |
| `close()` | Stops listening. Does not disconnect. |

### DeviceInfo

| Field | Meaning |
| ----- | ------- |
| `protocol` | Protocol version, currently 2 |
| `modelVersion` | Version the device is running; 0 means none |
| `numParams` | Weight count the firmware was built for |
| `eventBytes` | Size of every event payload |
| `pairing` | Pairing state bits; 0 means the device does not use pairing |
| `app` | Up to 12 bytes your firmware put there |

### Gatt

The interface `openLink` needs from a Bluetooth stack, scoped to the TinyFed service of one connected device.

```ts
interface Gatt {
  read(characteristic: string): Promise<Uint8Array>;
  write(characteristic: string, value: Uint8Array): Promise<void>;   // with response
  monitor(characteristic: string, onValue: (value: Uint8Array) => void): () => void;
}
```

## Server client

### FedServer

```ts
new FedServer<Spec>(url: string, token?: string | null, timeoutMs = 15000)
```

`Spec` is the shape of the [spec](/docs/models#the-spec) your server hands out. A URL without a scheme gets `http://`.

| Method | Returns | Description |
| ------ | ------- | ----------- |
| `register(name, platform, enrollKey?)` | `{ client_id, token }` | Enrols this phone and remembers the token on the object |
| `modelInfo()` | `ModelInfo<Spec>` | Version, spec, weight count and round progress |
| `weights()` | `{ version, weights }` | The current global weights as a `Float32Array` |
| `submit(baseVersion, update)` | `SubmitResult` | Submits a `LocalUpdate`. Rejects with status 409 if a newer version exists. |
| `round(train, onStep?)` | `RoundResult` | Download, train, upload, with one retry on 409. `onStep` is called with `'download'`, `'train'` and `'upload'`. |

### Types

```ts
type Trainer<Spec> = (model: GlobalModel<Spec>) => Promise<LocalUpdate>;
type GlobalModel<Spec> = { version: number; spec: Spec; weights: Float32Array };
type LocalUpdate = { weights: Float32Array; numSamples: number; metrics?: Record<string, number> };
type SubmitResult = { aggregated: boolean; current_version: number; pending_updates: number; min_clients: number };
type RoundResult = { baseVersion: number; numSamples: number; metrics: Metrics; server: SubmitResult };
```

### ApiError

Thrown by every `FedServer` method when a request fails. `status` is the HTTP status, or `0` if the server could not be reached. `body` is the server's JSON reply, and `message` is written for showing to a person.

## Pairing

| Export | Description |
| ------ | ----------- |
| `makePairingKey()` | A new random 8-byte key. Make one per phone and keep it. |
| `NotOwnerError` | Thrown when a device is owned by a different phone |
| `advertisedPairing(manufacturerData)` | Whether an advertisement says the device will accept this phone |
| `STATE_PAIRING`, `STATE_UNLOCKED`, `STATE_PAIRED` | Bits of `DeviceInfo.pairing` |

## Protocol helpers

For custom transports and tests. Most apps never call these.

| Export | Description |
| ------ | ----------- |
| `SERVICE_UUID`, `STREAM_CHAR_UUID`, `INFO_CHAR_UUID`, `EVENT_CHAR_UUID`, `CONTROL_CHAR_UUID` | The service and its four characteristics |
| `decodeInfo(bytes)` | Parses the info record |
| `EventAssembler` | Rebuilds an event from its packets. `accept(packet)` returns a `DeviceEvent` when one completes. |
| `encodeModelUpload(serverVersion, weights, config?)` | The list of writes that install a model |
| `deviceVersion(serverVersion)` | Folds a server version into the device's 1 to 65,535 range |
| `pairCommand(key)`, `CMD_RESEND`, `CMD_FORGET` | Control commands |
| `bytesToBase64`, `base64ToBytes`, `floatsToBase64`, `base64ToFloats` | The server's weight encoding |
| `normalizeUrl(url)` | Trims a server address and adds a scheme |

## Simulator

`SimulatedDevice` implements `Gatt` in memory. It has [its own page](/docs/simulation).
