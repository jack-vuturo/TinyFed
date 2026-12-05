import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { isRegistered, train, useApp } from '../lib/core';
import { c, font } from '../lib/theme';
import { Ring } from './Ring';
import { Body, Button, Notice } from './ui';

/** One dot per phone the group is waiting for; filled ones have shared. */
function Phones({ shared, needed }: { shared: number; needed: number }) {
  return (
    <View style={styles.phones} accessibilityLabel={`${shared} of ${needed} phones have shared`}>
      {Array.from({ length: Math.min(needed, 10) }, (_, i) => (
        <View key={i} style={[styles.phone, i < shared && { backgroundColor: c.black, borderColor: c.black }]} />
      ))}
    </View>
  );
}

/** How far the sensor has come in learning this wearer: a ring, a sentence, and the group as dots. */
export function Learning() {
  const router = useRouter();
  const { settings, model, events, sync } = useApp();
  const registered = isRegistered(settings);
  const answered = events.filter((e) => e.fell !== null && !e.practice).length; // practice answers do not count
  const minSamples = model?.spec.training.min_samples ?? 4;
  const toGo = Math.max(0, minSamples - answered);
  const { last, progress } = sync;

  const progressText =
    progress?.step === 'train'
      ? `Learning, pass ${progress.epoch} of ${progress.epochs}`
      : progress?.step === 'upload'
        ? 'Sharing what it learned'
        : 'Getting the latest version';

  const published = last && (last.server.aggregated || (model && model.version > last.baseVersion));
  const shared = published ? last.server.min_clients : last ? last.server.pending_updates : sync.waiting?.pending ?? 0;
  const needed = last?.server.min_clients ?? sync.waiting?.needed ?? 0;
  const right = last ? Math.round(last.metrics.accuracy_after * 10) : 0;
  const before = last ? Math.round(last.metrics.accuracy_before * 10) : 0;

  return (
    <View>
      <View style={styles.row}>
        {toGo > 0 ? (
          <Ring value={answered} steps={minSamples}><Text style={styles.big}>{toGo}</Text></Ring>
        ) : last ? (
          <Ring value={last.metrics.accuracy_after} ghost={last.metrics.accuracy_before}>
            <Text style={styles.big}>{right}<Text style={styles.outOf}>/10</Text></Text>
          </Ring>
        ) : (
          <Ring value={sync.busy ? 0.5 : 0}><Text style={styles.big}>{answered}</Text></Ring>
        )}
        <View style={styles.words}>
          <Text style={styles.lead}>
            {toGo > 0
              ? `${toGo === 1 ? 'answer' : 'answers'} until your sensor starts learning`
              : last
                ? 'right about you'
                : 'answers ready to learn from'}
          </Text>
          <Body tone="mute">
            {toGo > 0
              ? 'Answer when it asks whether you fell.'
              : last
                ? right > before ? `Up from ${before} out of 10.` : `It was ${before} out of 10 before.`
                : registered ? 'It learns a few seconds after each answer.' : 'Paused until this phone reaches its learning group.'}
          </Body>
          {registered && needed > 0 && <Phones shared={shared} needed={needed} />}
        </View>
      </View>

      {registered && needed > 0 && (
        <Body tone="mute">
          {published
            ? `Combined with other wearers. You have version ${Math.max(last!.server.current_version, model?.version ?? 0)}.`
            : `${shared} of ${needed} phones have shared. Everyone improves once all have.`}
        </Body>
      )}
      {sync.error && <Notice>{sync.error}</Notice>}
      {registered
        ? toGo === 0 && <Button label={sync.busy ? progressText : 'Learn now'} kind="quiet" busy={sync.busy} onPress={() => void train(true)} />
        : <Button label="Open settings" kind="quiet" onPress={() => router.navigate('/settings')} />}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 20, marginBottom: 12 },
  words: { flex: 1, gap: 4 },
  big: { fontFamily: font.bold, fontSize: 44, lineHeight: 52, letterSpacing: -1, color: c.black, fontVariant: ['tabular-nums'] },
  outOf: { fontFamily: font.medium, fontSize: 18, letterSpacing: 0, color: c.mute },
  lead: { fontFamily: font.medium, fontSize: 18, lineHeight: 24, color: c.black },
  phones: { flexDirection: 'row', gap: 8, marginTop: 6 },
  phone: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: c.line },
});
