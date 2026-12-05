import { normalizeUrl } from '@fedtiny/phone';
import { useIsFocused, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';

import { BackIcon } from '../components/icons';
import { Trace } from '../components/Trace';
import { Body, Button, Details, Field, Heading, IconButton, Notice, Reading, Screen } from '../components/ui';
import { backToDefaultGroup, disconnectBoard, forgetBoard, isRegistered, registerWithServer, syncNow, updateSettings, useApp } from '../lib/core';
import { DEFAULT_SERVER_URL } from '../lib/config';

export default function SettingsScreen() {
  const router = useRouter();
  const focused = useIsFocused();
  const { board, model, settings, sync } = useApp();
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState<string | null>(null);

  const syncAndReport = async () => {
    setSyncing(true);
    setSynced(null);
    const had = model?.version ?? null;
    const { sent, version } = await syncNow();
    setSyncing(false);
    if (version === null) return; // the reason is shown as an error
    const got = version === had ? `You have the latest fall model, version ${version}.` : `Downloaded fall model version ${version}.`;
    setSynced(`${sent ? 'Sent what your sensor learned. ' : ''}${got}`);
  };

  const registered = isRegistered(settings);
  const onDefault = !!DEFAULT_SERVER_URL && normalizeUrl(settings.serverUrl) === normalizeUrl(DEFAULT_SERVER_URL);

  const join = async () => {
    setJoining(true);
    setJoinError(null);
    try {
      await registerWithServer();
    } catch (e) {
      setJoinError((e as Error).message);
    } finally {
      setJoining(false);
    }
  };

  const sensorModel =
    board.status !== 'connected'
      ? ''
      : board.model.sending !== null
        ? `Updating, ${Math.round(board.model.sending * 100)}%`
        : board.model.version === 0
          ? 'None yet'
          : `Version ${model?.version ?? board.model.version}`;

  return (
    <Screen
      title="Settings"
      leading={
        <IconButton label="Back to Home" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
          <BackIcon />
        </IconButton>
      }>
      <Heading>Sensor</Heading>
      {board.status === 'connected' ? (
        <>
          <Reading label="Connected to" value={board.name} />
          <Reading label="Fall model on the sensor" value={sensorModel} />
          <Reading label="Movement readings lost" value={String(board.dropped)} />
          <Details label="Raw movement signal">
            <Trace active={focused} />
          </Details>
          <Button label="Disconnect this sensor" kind="quiet" onPress={() => void disconnectBoard()} />
          {!board.demo && (
            <>
              <Button label="Forget this sensor" kind="link" onPress={() => void forgetBoard()} />
              <Body tone="mute">Forgetting puts the sensor in pairing mode. Its light blinks and any phone can pair with it.</Body>
            </>
          )}
        </>
      ) : (
        <Body tone="mute">{board.status === 'none' ? 'No sensor connected. Set one up on Home.' : `Looking for ${board.name}.`}</Body>
      )}

      <Heading>Learning group</Heading>
      <Body tone="mute">
        Your sensor improves by learning from your answers together with other wearers. Only what it learned is shared.
        Your movement recordings never leave this phone.
      </Body>
      <View style={{ marginTop: 8 }}>
        <Reading
          label="Group"
          value={registered ? (onDefault ? 'FedTiny community' : 'Your own group') : onDefault ? 'Connecting' : 'Not joined'}
        />
        <Reading label="Fall model version" value={model ? String(model.version) : 'None yet'} />
        <Reading label="Answers not sent yet" value={String(settings.unsentAnswers)} />
      </View>
      <Button label="Sync now" busy={syncing || sync.busy} disabled={!registered} onPress={() => void syncAndReport()} />
      <Body tone="mute">Sends what your sensor has learned and downloads the latest fall model.</Body>
      {sync.error && <Notice>{sync.error}</Notice>}
      {synced && !sync.error && <Body>{synced}</Body>}

      <Details label="Use a different group">
        <Field
          label="Group address"
          placeholder="192.168.1.20:5000"
          keyboardType="url"
          value={onDefault ? '' : settings.serverUrl}
          onChangeText={(serverUrl) => updateSettings({ serverUrl, token: null, registeredUrl: null })}
        />
        <Field
          label="Name for this phone"
          placeholder="Shown to whoever runs the group"
          value={settings.phoneName}
          onChangeText={(phoneName) => updateSettings({ phoneName })}
        />
        <Field
          label="Group key, if you were given one"
          secureTextEntry
          value={settings.enrollKey}
          onChangeText={(enrollKey) => updateSettings({ enrollKey })}
        />
        <Button label="Join this group" busy={joining} disabled={onDefault || !settings.serverUrl.trim() || sync.busy} onPress={join} />
        {joinError && <Notice>{joinError}</Notice>}
        {!onDefault && !!DEFAULT_SERVER_URL && (
          <Button label="Go back to the FedTiny community" kind="link" disabled={sync.busy} onPress={backToDefaultGroup} />
        )}
      </Details>
    </Screen>
  );
}
