import { useIsFocused } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Trace } from '../components/Trace';
import { Body, Button, Heading, Reading, Screen } from '../components/ui';
import { connectBoard, disconnectBoard, setLiveTrace, simulateImpact, useApp } from '../lib/core';
import { bleTransport } from '../lib/imu/ble';
import { DEMO_DEVICE_ID } from '../lib/imu/demo';
import { FoundDevice } from '../lib/imu/types';
import { c } from '../lib/theme';

export default function BoardScreen() {
  const { board, model } = useApp();
  const focused = useIsFocused();
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<FoundDevice[]>([]);
  const [scanError, setScanError] = useState<string | null>(null);
  const stopScan = useRef<(() => void) | null>(null);
  const connected = board.status === 'connected';

  // The 50 Hz trace is only streamed while this screen is showing it.
  useEffect(() => {
    setLiveTrace(focused && connected);
    return () => setLiveTrace(false);
  }, [focused, connected]);

  const endScan = () => {
    stopScan.current?.();
    stopScan.current = null;
    setScanning(false);
  };
  useEffect(() => endScan, []);

  const startScan = () => {
    setFound([]);
    setScanError(null);
    setScanning(true);
    stopScan.current = bleTransport.scan(
      (device) => setFound((list) => (list.some((d) => d.id === device.id) ? list : [...list, device])),
      (message) => {
        setScanError(message);
        endScan();
      },
    );
  };

  const connect = (id: string, name: string) => {
    endScan();
    void connectBoard(id, name);
  };

  const boardModel =
    board.status !== 'connected'
      ? ''
      : board.model.sending !== null
        ? `Sending v${model?.version}, ${Math.round(board.model.sending * 100)}%`
        : board.model.version === 0
          ? 'None yet'
          : `v${model?.version ?? board.model.version}`;

  return (
    <Screen title="Board">
      <Trace active={connected && focused} />

      {board.status === 'connected' ? (
        <>
          <Heading>{board.name} is watching for falls</Heading>
          <Reading label="Fall model on the board" value={boardModel} />
          <Reading label="Trace samples lost over Bluetooth" value={String(board.dropped)} />
          {board.model.version === 0 && board.model.sending === null && (
            <Body tone="soft">
              Until the board has a model it asks about every hard impact.
              {model ? '' : ' Connect to a training server on the Train tab to give it one.'}
            </Body>
          )}
          {board.model.error && <Body tone="danger">{board.model.error}</Body>}
          {board.demo && (
            <>
              <Heading>Try it</Heading>
              <Body tone="soft">The demo board has no sensor, so make the impacts here. Answers appear on the Events tab.</Body>
              <Button label="Simulate a fall" onPress={() => simulateImpact('fall')} />
              <Button label="Simulate a harmless bump" kind="quiet" onPress={() => simulateImpact('bump')} />
            </>
          )}
          <Button label="Disconnect" kind="quiet" onPress={() => void disconnectBoard()} />
        </>
      ) : board.status === 'connecting' ? (
        <Button label={`Connecting to ${board.name}`} busy onPress={() => {}} />
      ) : board.status === 'waiting' ? (
        <>
          <Heading>Looking for {board.name}</Heading>
          <Body tone="soft">
            It is out of range or switched off. The phone reconnects by itself when it is back. Falls that happen
            meanwhile are kept on the board and delivered then.
          </Body>
          <Button label="Stop looking" kind="quiet" onPress={() => void disconnectBoard()} />
        </>
      ) : (
        <>
          {board.notice && <View style={styles.notice}><Body tone="danger">{board.notice}</Body></View>}
          <Heading>Connect a board</Heading>
          <Body tone="soft">
            Power an Arduino Nano 33 BLE Sense running the FedTinyFall sketch and keep it within a few metres.
          </Body>
          {bleTransport.available &&
            (scanning ? (
              <Button label="Stop scanning" kind="quiet" onPress={endScan} />
            ) : (
              <Button label="Scan for boards" onPress={startScan} />
            ))}
          {scanError && <Body tone="danger">{scanError}</Body>}
          {scanning && found.length === 0 && <Body tone="soft">Scanning. Boards appear here as they are found.</Body>}
          {found.map((device) => (
            <Pressable
              key={device.id}
              accessibilityRole="button"
              accessibilityLabel={`Connect to ${device.name}`}
              onPress={() => connect(device.id, device.name)}
              style={({ pressed }) => [styles.device, pressed && { backgroundColor: c.tealSoft }]}>
              <Text style={styles.deviceName}>{device.name}</Text>
              <Text style={styles.deviceMeta}>{device.rssi != null ? `${device.rssi} dBm` : ''}</Text>
            </Pressable>
          ))}
          <Button label="Use the demo board" kind="quiet" onPress={() => connect(DEMO_DEVICE_ID, 'Demo board')} />
          {!bleTransport.available && (
            <Body tone="soft">Bluetooth needs the Android or iOS app. The demo board works everywhere.</Body>
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  notice: { marginTop: 14, padding: 12, borderRadius: 10, backgroundColor: '#FBEAE8' },
  device: {
    marginTop: 10, minHeight: 54, paddingHorizontal: 14, borderRadius: 10, backgroundColor: c.sheet,
    borderWidth: 1, borderColor: c.rule, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  deviceName: { fontSize: 17, fontWeight: '600', color: c.ink },
  deviceMeta: { fontSize: 14, color: c.soft, fontVariant: ['tabular-nums'] },
});
