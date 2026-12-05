import { FoundDevice } from '@fedtiny/phone';
import { useIsFocused, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Activity } from '../components/Activity';
import { Beacon, BeaconState } from '../components/Beacon';
import { BarsIcon, PairIcon, SensorIcon, SettingsIcon } from '../components/icons';
import { Learning } from '../components/Learning';
import { Body, Button, FallPrompt, Heading, IconButton, Notice, Screen, dayOf } from '../components/ui';
import { connectBoard, disconnectBoard, setLiveTrace, simulateImpact, useApp } from '../lib/core';
import { bleTransport } from '../lib/fall/ble';
import { DEMO_DEVICE_ID } from '../lib/fall/demo';
import { FallEvent } from '../lib/storage';
import { c, font } from '../lib/theme';

const nearness = (rssi: number | null | undefined): { level: 1 | 2 | 3; word: string } =>
  rssi == null || rssi < -80 ? { level: 1, word: 'Far away' } : rssi < -60 ? { level: 2, word: 'Nearby' } : { level: 3, word: 'Very close' };

/** Today as a line from midnight to midnight, with a mark for every hard bump. */
function DayStrip({ events }: { events: FallEvent[] }) {
  // The clock moves the filled part of the line along, a minute at a time.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const start = new Date(now).setHours(0, 0, 0, 0);
  const at = (t: number) => `${Math.max(0, Math.min(100, ((t - start) / 864e5) * 100))}%` as const;
  const falls = events.filter((e) => e.fell === true).length;
  const summary =
    events.length === 0
      ? 'No hard bumps today'
      : `${events.length} hard ${events.length === 1 ? 'bump' : 'bumps'} today, ${falls === 0 ? 'no falls' : falls === 1 ? '1 fall' : `${falls} falls`}`;
  return (
    <View accessible accessibilityLabel={summary} style={styles.strip}>
      <Text style={styles.stripSummary}>{summary}</Text>
      <View style={styles.track}>
        <View style={styles.trackLine} />
        <View style={[styles.trackDone, { width: at(now) }]} />
        {events.map((e) => (
          <View
            key={e.id}
            style={[
              styles.mark,
              { left: at(e.at) },
              e.fell === true ? { backgroundColor: c.red, borderColor: c.red } : e.fell === false ? { backgroundColor: c.white } : { backgroundColor: c.mute, borderColor: c.mute },
            ]}
          />
        ))}
      </View>
      <View style={styles.hours}>
        {['12 am', '6 am', 'Noon', '6 pm', '12 am'].map((label, i) => <Text key={i} style={styles.hour}>{label}</Text>)}
      </View>
    </View>
  );
}

export default function HomeScreen() {
  const { board, events } = useApp();
  const focused = useIsFocused();
  const router = useRouter();
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<FoundDevice[]>([]);
  const [scanError, setScanError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const stopScan = useRef<(() => void) | null>(null);
  const connected = board.status === 'connected';

  // Movement is only streamed from the sensor while this screen is showing it.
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
      // A sensor can enter pairing mode while we are looking, so keep its latest state.
      (device) => setFound((list) => (list.some((d) => d.id === device.id) ? list.map((d) => (d.id === device.id ? device : d)) : [...list, device])),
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

  // Only sensors in pairing mode can be set up; the rest belong to a phone already.
  const ready = found.filter((d) => d.pairing);
  const taken = found.length - ready.length;

  const asking = events.find((e) => e.asked && e.fell === null);
  const today = events.filter((e) => dayOf(e.at) === 'Today');

  const state: BeaconState =
    asking ? 'asking'
    : board.status === 'connected' ? 'covered'
    : board.status === 'connecting' || scanning ? 'searching'
    : board.status === 'waiting' ? 'away'
    : 'off';

  const headline =
    asking ? null
    : board.status === 'connected' ? "You're covered"
    : board.status === 'connecting' ? 'Connecting'
    : board.status === 'waiting' ? 'Sensor out of reach'
    : scanning ? 'Looking for your sensor'
    : 'Set up your sensor';

  const line =
    board.status === 'connected'
      ? board.model.sending !== null
        ? `Updating your sensor, ${Math.round(board.model.sending * 100)}%`
        : moving ? 'Watching. You are moving.' : 'Watching. You are still.'
      : board.status === 'connecting' ? `Reaching ${board.name}. Keep it close.`
      : board.status === 'waiting' ? `${board.name} is off or too far away, so you are not covered. Bring it near this phone.`
      : scanning ? (ready.length ? 'Tap the sensor with the blinking light.' : 'A sensor that is ready to pair blinks its light.')
      : 'Switch the sensor on and keep it within a few steps of this phone.';

  return (
    <Screen
      action={
        <IconButton label="Settings" onPress={() => router.navigate('/settings')}>
          <SettingsIcon />
        </IconButton>
      }>
      <Beacon state={state} live={focused && connected && !asking} onMoving={setMoving} />

      {asking ? (
        <FallPrompt event={asking} />
      ) : (
        <>
          <Text style={styles.headline} accessibilityRole="header">{headline}</Text>
          <Body tone="mute" center>{line}</Body>
        </>
      )}

      {board.status === 'connected' ? (
        <>
          {board.model.error && <Notice>{board.model.error}</Notice>}
          <DayStrip events={today} />
          {board.demo && (
            <View style={styles.practice}>
              <Body tone="mute" center>Practice sensor. Make a bump and see what happens. Practice answers stay on this phone and are not learned from.</Body>
              <Button label="Pretend to fall" onPress={() => simulateImpact('fall')} />
              <Button label="Pretend to bump into something" kind="quiet" onPress={() => simulateImpact('bump')} />
            </View>
          )}
        </>
      ) : board.status === 'waiting' ? (
        <Button label="Stop looking for it" kind="quiet" onPress={() => void disconnectBoard()} />
      ) : board.status === 'none' ? (
        <View style={{ marginTop: 16 }}>
          {board.notice && <Notice>{board.notice}</Notice>}
          {scanError && <Notice>{scanError}</Notice>}
          {scanning && ready.length === 0 && (
            <View style={styles.pairHint}>
              <PairIcon />
              <View style={{ flex: 1 }}><Body>
                {taken > 0
                  ? `Found ${taken === 1 ? 'a sensor that is' : `${taken} sensors that are`} already paired with a phone. To pair it with this one, press the button on the sensor twice, about a second apart.`
                  : 'Light not blinking? Press the button on the sensor twice, about a second apart.'}
              </Body></View>
            </View>
          )}
          {ready.map((device) => {
            const near = nearness(device.rssi);
            return (
              <Pressable
                key={device.id}
                accessibilityRole="button"
                accessibilityLabel={`Pair with ${device.name}, ${near.word}`}
                onPress={() => connect(device.id, device.name)}
                style={({ pressed }) => [styles.device, pressed && { backgroundColor: c.line }]}>
                <SensorIcon size={28} />
                <Text style={styles.deviceName}>{device.name}</Text>
                <BarsIcon level={near.level} />
              </Pressable>
            );
          })}
          {bleTransport.available &&
            (scanning ? (
              <Button label="Stop looking" kind="quiet" onPress={endScan} />
            ) : (
              <Button label="Find my sensor" onPress={startScan} />
            ))}
          <Button
            label="Try it without a sensor"
            kind={bleTransport.available ? 'link' : 'primary'}
            onPress={() => connect(DEMO_DEVICE_ID, 'Practice sensor')}
          />
        </View>
      ) : null}

      {(connected || events.length > 0) && (
        <>
          <Heading>Learning</Heading>
          <Learning />
          <Heading>Activity</Heading>
          <Activity events={events.filter((e) => e.id !== asking?.id)} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  headline: { fontFamily: font.bold, fontSize: 32, lineHeight: 40, letterSpacing: -0.5, color: c.black, textAlign: 'center', marginBottom: 4 },
  strip: { marginTop: 32, paddingTop: 20, borderTopWidth: 1, borderTopColor: c.line },
  stripSummary: { fontFamily: font.medium, fontSize: 16, color: c.black },
  track: { height: 28, justifyContent: 'center', marginTop: 10, marginHorizontal: 9 },
  trackLine: { position: 'absolute', left: 0, right: 0, height: 4, borderRadius: 2, backgroundColor: c.line },
  trackDone: { position: 'absolute', left: 0, height: 4, borderRadius: 2, backgroundColor: c.black },
  mark: { position: 'absolute', width: 18, height: 18, borderRadius: 9, marginLeft: -9, borderWidth: 3, borderColor: c.black },
  hours: { flexDirection: 'row', justifyContent: 'space-between' },
  hour: { fontFamily: font.regular, fontSize: 12, color: c.mute },
  practice: { marginTop: 28 },
  pairHint: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 12, backgroundColor: c.fog, marginBottom: 8 },
  device: {
    minHeight: 64, paddingHorizontal: 16, borderRadius: 12, backgroundColor: c.fog, marginBottom: 8,
    flexDirection: 'row', alignItems: 'center', gap: 12,
  },
  deviceName: { flex: 1, fontFamily: font.medium, fontSize: 18, color: c.black },
});
