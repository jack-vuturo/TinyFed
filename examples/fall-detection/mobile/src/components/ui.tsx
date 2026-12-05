import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { answerEvent } from '../lib/core';
import { FallEvent } from '../lib/storage';
import { c, font } from '../lib/theme';
import { CheckIcon, FallIcon } from './icons';

/** `leading` sits left of the title (a back button); `action` sits at the right edge. */
export function Screen({ title, leading, action, children }: {
  title?: string; leading?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {(title || leading || action) && (
          <View style={styles.bar}>
            {leading}
            <Text style={[styles.title, { flex: 1 }]} accessibilityRole="header">{title}</Text>
            {action}
          </View>
        )}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Heading({ children }: { children: React.ReactNode }) {
  return <Text style={styles.heading} accessibilityRole="header">{children}</Text>;
}

export function Body({ children, tone, center }: { children: React.ReactNode; tone?: 'mute' | 'red'; center?: boolean }) {
  return (
    <Text style={[styles.body, tone === 'mute' && { color: c.mute }, tone === 'red' && { color: c.red }, center && { textAlign: 'center' }]}>
      {children}
    </Text>
  );
}

/** A problem and what to do about it. */
export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.notice} accessibilityRole="alert">
      <Body tone="red">{children}</Body>
    </View>
  );
}

export function Button({ label, onPress, kind = 'primary', busy, disabled }: {
  label: string; onPress: () => void; kind?: 'primary' | 'quiet' | 'link'; busy?: boolean; disabled?: boolean;
}) {
  const off = disabled || busy;
  const dark = kind === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === 'quiet' && { backgroundColor: c.fog },
        kind === 'link' && { backgroundColor: 'transparent', minHeight: 48 },
        off && { opacity: 0.4 },
        pressed && { opacity: 0.7 },
      ]}>
      {busy && <ActivityIndicator color={dark ? c.white : c.black} style={{ marginRight: 10 }} />}
      <Text style={[styles.buttonText, !dark && { color: c.black }, kind === 'link' && { textDecorationLine: 'underline', fontFamily: font.regular }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A round button that is mostly its symbol, with a word underneath. */
export function SymbolButton({ label, onPress, selected, tone = 'black', size = 84, children }: {
  label: string; onPress: () => void; selected?: boolean; tone?: 'black' | 'red' | 'white'; size?: number; children: React.ReactNode;
}) {
  const fill = tone === 'white' ? c.white : selected === false ? c.fog : tone === 'red' ? c.red : c.black;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected == null ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [{ alignItems: 'center' }, pressed && { opacity: 0.7 }]}>
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: fill, alignItems: 'center', justifyContent: 'center' }}>
        {children}
      </View>
      <Text style={[styles.symbolLabel, tone === 'white' && { color: c.white }, size < 60 && { fontSize: 13, marginTop: 4 }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({ label, onPress, children }: { label: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}>
      {children}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={{ marginTop: 16 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.mute}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
        {...props}
      />
    </View>
  );
}

/** A label and value on one line, for readings. */
export function Reading({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.reading}>
      <Text style={[styles.body, { color: c.mute, flex: 1 }]}>{label}</Text>
      <Text style={[styles.body, { fontFamily: font.medium, fontVariant: ['tabular-nums'] }]}>{value}</Text>
    </View>
  );
}

/** Things most people never need, one tap away. */
export function Details({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.detailsHead, pressed && { opacity: 0.6 }]}>
        <Text style={[styles.body, { fontFamily: font.medium }]}>{label}</Text>
        <Text style={[styles.body, { color: c.mute }]}>{open ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {open && <View style={{ paddingBottom: 12 }}>{children}</View>}
    </View>
  );
}

export function timeOf(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function dayOf(at: number): string {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

/** The one question the app exists to ask: two symbols, one tap. */
export function FallPrompt({ event }: { event: FallEvent }) {
  const day = dayOf(event.at);
  return (
    <View style={styles.prompt} accessibilityRole="alert">
      <Text style={styles.promptTitle}>Did you fall?</Text>
      <Text style={styles.promptMeta}>
        Hard bump {day === 'Today' ? 'at' : `${day.toLowerCase()} at`} {timeOf(event.at)}
      </Text>
      <View style={styles.promptChoices}>
        <SymbolButton label="I fell" tone="white" onPress={() => void answerEvent(event.id, true)}>
          <FallIcon size={42} color={c.red} weight={2.2} />
        </SymbolButton>
        <SymbolButton label="I'm fine" tone="white" onPress={() => void answerEvent(event.id, false)}>
          <CheckIcon size={42} color={c.black} weight={2.4} />
        </SymbolButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.white },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 48, maxWidth: 560, width: '100%', alignSelf: 'center' },
  bar: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
  title: { fontFamily: font.bold, fontSize: 32, lineHeight: 40, color: c.black, letterSpacing: -0.5 },
  heading: { fontFamily: font.bold, fontSize: 24, lineHeight: 32, letterSpacing: -0.3, color: c.black, marginTop: 40, marginBottom: 12 },
  body: { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: c.black },
  notice: { marginTop: 16, padding: 14, borderRadius: 12, backgroundColor: c.redSoft },
  button: {
    minHeight: 56, borderRadius: 12, backgroundColor: c.black, alignItems: 'center', justifyContent: 'center',
    flexDirection: 'row', paddingHorizontal: 20, marginTop: 12,
  },
  buttonText: { fontFamily: font.medium, color: c.white, fontSize: 18 },
  symbolLabel: { fontFamily: font.medium, fontSize: 16, color: c.black, marginTop: 8 },
  iconButton: { width: 48, height: 48, borderRadius: 24, backgroundColor: c.fog, alignItems: 'center', justifyContent: 'center' },
  fieldLabel: { fontFamily: font.medium, fontSize: 15, color: c.black, marginBottom: 6 },
  input: {
    fontFamily: font.regular, minHeight: 56, borderRadius: 12, backgroundColor: c.fog,
    paddingHorizontal: 16, fontSize: 16, color: c.black,
  },
  reading: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.fog },
  detailsHead: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  prompt: { backgroundColor: c.red, borderRadius: 20, paddingVertical: 24, paddingHorizontal: 20, marginBottom: 12 },
  promptTitle: { fontFamily: font.bold, fontSize: 36, lineHeight: 42, color: c.white, letterSpacing: -0.5, textAlign: 'center' },
  promptMeta: { fontFamily: font.regular, fontSize: 16, color: c.white, textAlign: 'center', marginTop: 2 },
  promptChoices: { flexDirection: 'row', justifyContent: 'space-evenly', marginTop: 20 },
});
