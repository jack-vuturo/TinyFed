import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Body, Button, Heading, Screen } from '../components/ui';
import { answerEvent, useApp } from '../lib/core';
import { FallEvent } from '../lib/storage';
import { c } from '../lib/theme';

function when(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString()
    ? `Today, ${time}`
    : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

const boardView = (e: FallEvent) =>
  e.modelVersion === 0 ? 'Board had no model yet' : `Board thought ${Math.round(e.score * 100)}% likely a fall`;

function Choice({ label, selected, onPress, a11y }: { label: string; selected: boolean; onPress: () => void; a11y: string }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={a11y}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.choice, selected && styles.choiceOn]}>
      <Text style={[styles.choiceText, selected && { color: c.sheet }]}>{label}</Text>
    </Pressable>
  );
}

export default function EventsScreen() {
  const { events, loaded } = useApp();
  const waiting = events.filter((e) => e.asked && e.fell === null);
  const rest = events.filter((e) => !(e.asked && e.fell === null));

  return (
    <Screen title="Events">
      {waiting.map((e) => (
        <View key={e.id} style={styles.prompt}>
          <Text style={styles.promptTitle}>Did you fall?</Text>
          <Text style={styles.promptMeta}>{when(e.at)}. {boardView(e)}.</Text>
          <View style={styles.promptButtons}>
            <View style={{ flex: 1 }}><Button label="Yes, I fell" onPress={() => void answerEvent(e.id, true)} /></View>
            <View style={{ flex: 1 }}><Button label="No" kind="quiet" onPress={() => void answerEvent(e.id, false)} /></View>
          </View>
        </View>
      ))}

      {loaded && events.length === 0 && (
        <Body tone="soft">
          Nothing yet. When the board feels a hard impact it shows up here, and if the board thinks it was a fall
          you are asked to confirm. Your answers are what the model learns from.
        </Body>
      )}

      {rest.length > 0 && (
        <>
          <Heading>Impacts the board noticed</Heading>
          <Body tone="soft">
            If the board missed a fall, mark it here. You can also change an earlier answer.
          </Body>
          {rest.map((e) => (
            <View key={e.id} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTime}>{when(e.at)}</Text>
                <Text style={styles.rowMeta}>
                  {boardView(e)}{e.asked ? '' : ', did not ask'}
                </Text>
              </View>
              <View style={styles.choices} accessibilityRole="radiogroup">
                <Choice label="Fall" a11y={`${when(e.at)}: fall`} selected={e.fell === true} onPress={() => void answerEvent(e.id, true)} />
                <Choice label="Not a fall" a11y={`${when(e.at)}: not a fall`} selected={e.fell === false} onPress={() => void answerEvent(e.id, false)} />
              </View>
            </View>
          ))}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  prompt: { backgroundColor: c.amberSoft, borderRadius: 12, padding: 16, marginBottom: 12, borderWidth: 1.5, borderColor: c.amber },
  promptTitle: { fontSize: 26, fontWeight: '700', color: c.ink, letterSpacing: -0.3 },
  promptMeta: { fontSize: 15, color: c.ink, marginTop: 2 },
  promptButtons: { flexDirection: 'row', gap: 10 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.rule,
  },
  rowTime: { fontSize: 16, fontWeight: '600', color: c.ink, fontVariant: ['tabular-nums'] },
  rowMeta: { fontSize: 14, color: c.soft, marginTop: 1 },
  choices: { flexDirection: 'row', gap: 6 },
  choice: {
    minHeight: 44, paddingHorizontal: 12, borderRadius: 22, borderWidth: 1.5, borderColor: c.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  choiceOn: { backgroundColor: c.ink },
  choiceText: { fontSize: 15, fontWeight: '600', color: c.ink },
});
