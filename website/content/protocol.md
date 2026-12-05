---
title: Bluetooth protocol
description: The service, its four characteristics and every packet format, for writing another device or phone implementation.
---

This is protocol version 2. All multi-byte values are little-endian. Every packet is at most 20 bytes, so the protocol works at Bluetooth LE's default 23-byte MTU with no negotiation.

Service UUID: `fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41`

## Characteristics

| UUID | Name | Properties | Carries |
| ---- | ---- | ---------- | ------- |
| `fed10001-…` | Stream | notify | Application-defined live data, up to 20 bytes per packet |
| `fed10002-…` | Info | read | The device's description of itself |
| `fed10003-…` | Event | notify | Event packets |
| `fed10004-…` | Control | write | Model uploads and commands from the phone |

The last four groups of every UUID are the same as the service's.

## Info record

Read by the phone on connect. 8 header bytes, then up to 12 application bytes.

| Offset | Type | Field |
| ------ | ---- | ----- |
| 0 | `u8` | Protocol version (2) |
| 1 | `u8` | Pairing state. 0 means the device does not use pairing. |
| 2 | `u16` | Model version in use. 0 means none. |
| 4 | `u16` | Weight count |
| 6 | `u16` | Event payload size in bytes |
| 8 | up to 12 bytes | Application info |

A phone that reads a different protocol version stops there: nothing else the device sends could be trusted.

## Event packets

An event is sent as one header packet and then its payload, 18 bytes per packet. Every packet starts with the event's id and its own index.

**Packet 0, the header (10 bytes):**

| Offset | Type | Field |
| ------ | ---- | ----- |
| 0 | `u8` | Event id, an 8-bit counter |
| 1 | `u8` | Packet index: 0 |
| 2 | `u16` | Version of the model that scored the event |
| 4 | `u8` | Score, 0 to 255 |
| 5 | `u8` | Flags. Bit 0: the device asks for a label. Bits 1 to 7: application. |
| 6 | `u16` | Payload size in bytes |
| 8 | `u16` | Age: seconds between the event and this delivery, capped at 65,535 |

**Packets 1 to N:**

| Offset | Type | Field |
| ------ | ---- | ----- |
| 0 | `u8` | Event id |
| 1 | `u8` | Packet index, from 1 |
| 2 | up to 18 bytes | Payload bytes `(index - 1) × 18` onward |

The index is one byte, so a payload is at most `255 × 18 = 4,590` bytes.

Notifications are not acknowledged end to end. If an event stalls partway, the phone writes the resend command and the device sends the whole event again. Duplicate packets are ignored, and a completed event is delivered once.

## Control commands

Written by the phone with response. The first byte is the command.

| Byte | Command | Payload |
| ---- | ------- | ------- |
| `0x01` | Begin upload | `u16` version, `u16` weight count, then 0 to 15 application config bytes |
| `0x02` | Upload data | `u16` index of the first weight, then 1 to 4 `float32` |
| `0x03` | Commit | `u32` sum of all weight bytes |
| `0x04` | Resend | None. Send the last event again. |
| `0x05` | Pair | The phone's 8-byte key |
| `0x06` | Forget | None. Owner only. |

## Model upload

1. **Begin** names the version and the weight count. A count that differs from the firmware's is an error and nothing is staged.
2. **Data** packets fill a staging buffer, four weights at a time. The device records which weights have arrived.
3. **Commit** carries the sum, modulo 2³², of every byte of the weight vector. The device replaces its running model only if every weight has arrived, every value is finite and the sum matches.

After a successful commit the info record reports the new version, and the phone reads it to confirm. A disconnect abandons the staged upload. The running model is never touched until the commit succeeds.

A model of `n` weights takes `ceil(n / 4) + 2` writes: 305 for 1,210 weights.

The device's version is 16 bits and 0 means "none", so the phone sends `((serverVersion - 1) mod 65535) + 1`.

## Pairing

Pairing is optional. A device that uses it sets bits in byte 1 of the info record:

| Bit | Value | Meaning |
| --- | ----- | ------- |
| 0 | `0x01` | Pairing mode: no phone owns the device and any phone may claim it |
| 1 | `0x02` | Unlocked: the connected phone has shown the owner's key |
| 2 | `0x04` | The device uses pairing. Set together with either bit above, or alone when locked. |

- In pairing mode, the first **pair** command makes its key the owner and unlocks the connection.
- When owned, a **pair** command with the owner's key unlocks the connection. Any other key is ignored.
- While locked, the device sends no events or stream data and ignores uploads and resend. It drops the connection after 5 seconds.
- **Forget** from the unlocked owner clears the owner. The device disconnects and returns to pairing mode.

While pairing is in use the device also advertises manufacturer data, so a scanning phone can tell which devices are available without connecting: company id `0xFFFF` (the id reserved for testing), then the ASCII bytes `FT`, then the state byte.

The key is sent in the clear and the link is not encrypted. See [Pairing](/docs/pairing) for what this is for.

## Live stream

The stream characteristic carries whatever the application wants, up to 20 bytes per notification, with no framing and no delivery guarantee. The device should send only while a phone is subscribed.

## Reference implementations

| Side | File |
| ---- | ---- |
| Device | `lib/device/src/fedtiny_core.h` |
| Phone | `lib/phone/src/protocol.ts` and `lib/phone/src/link.ts` |
| Simulator | `lib/phone/src/sim.ts` |

`lib/phone/scripts/device-check.ts` runs the first against the second, byte for byte.
