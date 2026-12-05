import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { answerEvent } from '../lib/core';
import { FallEvent } from '../lib/storage';
import { c, font } from '../lib/theme';
import { CheckIcon, FallIcon, QuestionIcon } from './icons';
import { Body, SymbolButton, dayOf, timeOf } from './ui';

const answerOf = (e: FallEvent) => (e.fell === true ? 'You fell' : e.fell === false ? 'Not a fall' : 'Was this a fall?');

/** One bump on the day's line: a symbol for what it was, and two symbols to say otherwise. */
function Moment({ event, last }: { event: FallEvent; last: boolean }) {
  const { fell } = event;
  return (
    <View style={styles.moment}>
      <View style={styles.rail}>
        <View style={[styles.node, fell === true && { backgroundColor: c.red, borderColor: c.red }, fell === null && { borderColor: c.mute, borderStyle: 'dashed' }]}>
          {fell === true ? <FallIcon size={22} color={c.white} /> : fell === false ? <CheckIcon size={22} /> : <QuestionIcon size={22} color={c.mute} />}
        </View>
        {!last && <View style={styles.thread} />}
      </View>
      <View style={styles.what}>
        <Text style={styles.time}>{timeOf(event.at)}</Text>
        <Text style={[styles.answer, fell === true && { color: c.red }]}>{answerOf(event)}{event.practice ? ', practice' : ''}</Text>
      </View>
      <View style={styles.choices} accessibilityRole="radiogroup">
        <SymbolButton label="Fell" size={48} tone="red" selected={fell === true} onPress={() => void answerEvent(event.id, true)}>
          <FallIcon size={24} color={fell === true ? c.white : c.black} />
        </SymbolButton>
        <SymbolButton label="Fine" size={48} selected={fell === false} onPress={() => void answerEvent(event.id, false)}>
          <CheckIcon size={24} color={fell === false ? c.white : c.black} />
        </SymbolButton>
      </View>
    </View>
  );
}

/** Every hard bump as a timeline, newest first, grouped by day. */
export function Activity({ events }: { events: FallEvent[] }) {
  const days: { day: string; items: FallEvent[] }[] = [];
  for (const e of events) {
    const day = dayOf(e.at);
    const last = days[days.length - 1];
    if (last?.day === day) last.items.push(e);
    else days.push({ day, items: [e] });
  }
  if (events.length === 0) return <Body tone="mute">Nothing yet. Every hard bump your sensor feels lands here.</Body>;
  return (
    <View>
      {days.map(({ day, items }) => (
        <View key={day}>
          <Text style={styles.day}>{day}</Text>
          {items.map((e, i) => <Moment key={e.id} event={e} last={i === items.length - 1} />)}
        </View>
      ))}
      <Body tone="mute">Tap a symbol to correct any bump. Marking a fall your sensor missed is how it learns.</Body>
    </View>
  );
}

const styles = StyleSheet.create({
  day: { fontFamily: font.regular, fontSize: 15, color: c.mute, marginTop: 4, marginBottom: 12 },
  moment: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, minHeight: 92 },
  rail: { alignItems: 'center', alignSelf: 'stretch' },
  node: {
    width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: c.black, backgroundColor: c.white,
    alignItems: 'center', justifyContent: 'center',
  },
  thread: { flex: 1, width: 2, backgroundColor: c.line, marginVertical: 4 },
  what: { flex: 1, paddingTop: 2 },
  time: { fontFamily: font.bold, fontSize: 20, color: c.black, fontVariant: ['tabular-nums'] },
  answer: { fontFamily: font.regular, fontSize: 15, color: c.mute },
  choices: { flexDirection: 'row', gap: 14 },
});
