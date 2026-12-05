import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Body, Button, Field, Heading, Reading, Screen } from '../components/ui';
import { isRegistered, registerWithServer, train, updateSettings, useApp } from '../lib/core';
import { c } from '../lib/theme';

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

export default function TrainScreen() {
  const { loaded, settings, model, events, sync } = useApp();
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const registered = isRegistered(settings);
  const falls = events.filter((e) => e.fell === true).length;
  const notFalls = events.filter((e) => e.fell === false).length;
  const minSamples = model?.spec.training.min_samples ?? 4;
  const { last, progress } = sync;

  const connect = async () => {
    setConnecting(true);
    setConnectError(null);
    try {
      await registerWithServer();
    } catch (e) {
      setConnectError((e as Error).message);
    } finally {
      setConnecting(false);
    }
  };

  const progressText =
    progress?.step === 'train'
      ? `Training, pass ${progress.epoch} of ${progress.epochs}`
      : progress?.step === 'upload'
        ? 'Sending the update'
        : 'Downloading the global model';

  if (!loaded) return <Screen title="Train">{null}</Screen>;

  if (!registered) {
    return (
      <Screen title="Train">
        <Body tone="soft">
          Enter the address of the training server. This phone learns from your answers and sends the server model
          updates, never your movement recordings.
        </Body>
        <Field
          label="Server address"
          placeholder="192.168.1.20:5000"
          keyboardType="url"
          value={settings.serverUrl}
          onChangeText={(serverUrl) => updateSettings({ serverUrl })}
        />
        <Field
          label="Name for this phone"
          placeholder="Shown on the server dashboard"
          value={settings.phoneName}
          onChangeText={(phoneName) => updateSettings({ phoneName })}
        />
        <Field
          label="Enrollment key (if the server uses one)"
          secureTextEntry
          value={settings.enrollKey}
          onChangeText={(enrollKey) => updateSettings({ enrollKey })}
        />
        <Button label="Connect to server" busy={connecting} disabled={!settings.serverUrl.trim()} onPress={connect} />
        {connectError && <View style={styles.error}><Body tone="danger">{connectError}</Body></View>}
      </Screen>
    );
  }

  const stillNeeded = last ? last.server.min_clients - last.server.pending_updates : 0;
  const published = last && (last.server.aggregated || (model && model.version > last.baseVersion));

  return (
    <Screen title="Train">
      <View style={styles.hero}>
        <Text style={styles.heroLabel}>Global fall model</Text>
        <Text style={styles.heroValue}>{model ? `v${model.version}` : 'None yet'}</Text>
        {sync.waiting && (
          <Text style={styles.heroNote}>
            {sync.waiting.pending} of {sync.waiting.needed} phones have reported for the next version
          </Text>
        )}
      </View>

      <Heading>Your answers</Heading>
      <Reading label="Falls confirmed" value={String(falls)} />
      <Reading label="Not falls" value={String(notFalls)} />
      <Body tone="soft">
        {falls + notFalls < minSamples
          ? `The first update is sent after ${minSamples} answers.`
          : 'An update is sent automatically a few seconds after each answer.'}
      </Body>
      <Button
        label={sync.busy ? progressText : 'Send an update now'}
        busy={sync.busy}
        disabled={falls + notFalls < minSamples}
        onPress={() => void train(true)}
      />
      {sync.error && <View style={styles.error}><Body tone="danger">{sync.error}</Body></View>}

      {last && (
        <View style={styles.result}>
          <Body>
            {published
              ? `Update sent. The server averaged the round and published v${Math.max(last.server.current_version, model?.version ?? 0)}.`
              : `Update sent. The server publishes the next version after ${stillNeeded} more ${stillNeeded === 1 ? 'phone reports' : 'phones report'}.`}
          </Body>
          <Reading label={`v${last.baseVersion} agreed with your answers`} value={pct(last.metrics.accuracy_before)} />
          <Reading label="After training on them" value={pct(last.metrics.accuracy_after)} />
          <Reading label="Answers used" value={String(last.numSamples)} />
        </View>
      )}

      <Heading>Server</Heading>
      <Body tone="soft">{settings.serverUrl}</Body>
      <Button
        label="Use a different server"
        kind="quiet"
        disabled={sync.busy}
        onPress={() => updateSettings({ token: null, registeredUrl: null })}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: c.ink, borderRadius: 12, padding: 18 },
  heroLabel: { color: '#B7C4D1', fontSize: 15 },
  heroValue: { color: c.sheet, fontSize: 56, fontWeight: '700', letterSpacing: -1.5, fontVariant: ['tabular-nums'] },
  heroNote: { color: '#B7C4D1', fontSize: 15, marginTop: 2 },
  result: { marginTop: 16, padding: 14, borderRadius: 10, backgroundColor: c.tealSoft },
  error: { marginTop: 16, padding: 12, borderRadius: 10, backgroundColor: '#FBEAE8' },
});
