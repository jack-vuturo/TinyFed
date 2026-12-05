import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { c } from '../lib/theme';

export function Screen({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Heading({ children }: { children: React.ReactNode }) {
  return <Text style={styles.heading} accessibilityRole="header">{children}</Text>;
}

export function Body({ children, tone }: { children: React.ReactNode; tone?: 'soft' | 'danger' }) {
  return <Text style={[styles.body, tone === 'soft' && { color: c.soft }, tone === 'danger' && { color: c.danger }]}>{children}</Text>;
}

export function Button({ label, onPress, kind = 'primary', busy, disabled }: {
  label: string; onPress: () => void; kind?: 'primary' | 'quiet' | 'record'; busy?: boolean; disabled?: boolean;
}) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === 'quiet' && styles.quiet,
        kind === 'record' && { backgroundColor: c.amber },
        off && { opacity: 0.45 },
        pressed && { opacity: 0.75 },
      ]}>
      {busy && <ActivityIndicator color={kind === 'quiet' ? c.ink : c.sheet} style={{ marginRight: 8 }} />}
      <Text style={[styles.buttonText, kind === 'quiet' && { color: c.ink }]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={{ marginTop: 12 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.soft}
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
      <Text style={[styles.body, { color: c.soft }]}>{label}</Text>
      <Text style={[styles.body, styles.value]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.paper },
  content: { padding: 16, paddingBottom: 40, maxWidth: 560, width: '100%', alignSelf: 'center' },
  title: { fontSize: 30, fontWeight: '700', color: c.ink, letterSpacing: -0.5, marginBottom: 14 },
  heading: { fontSize: 18, fontWeight: '600', color: c.ink, marginTop: 28, marginBottom: 6 },
  body: { fontSize: 16, lineHeight: 23, color: c.ink },
  button: {
    minHeight: 50, borderRadius: 10, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center',
    flexDirection: 'row', paddingHorizontal: 18, marginTop: 12,
  },
  quiet: { backgroundColor: 'transparent', borderWidth: 1.5, borderColor: c.ink },
  buttonText: { color: c.sheet, fontSize: 17, fontWeight: '600' },
  fieldLabel: { fontSize: 14, color: c.soft, marginBottom: 4 },
  input: {
    minHeight: 48, borderRadius: 10, borderWidth: 1, borderColor: c.rule, backgroundColor: c.sheet,
    paddingHorizontal: 12, fontSize: 16, color: c.ink,
  },
  reading: {
    flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.rule,
  },
  value: { fontWeight: '600', fontVariant: ['tabular-nums'] },
});
