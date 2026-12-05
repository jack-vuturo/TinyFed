import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Polyline } from 'react-native-svg';

import { stream } from '../lib/core';
import { accelColors, c, font, gyroColors } from '../lib/theme';

const POINTS = 150; // 3 s at 50 Hz
const W = 300;
const ROW = 56;

function path(data: Float32Array, channel: number, range: number): string {
  let out = '';
  for (let i = 0; i < POINTS; i++) {
    const v = Math.max(-1, Math.min(1, data[i * 6 + channel] / range));
    out += `${((i / (POINTS - 1)) * W).toFixed(1)},${(ROW / 2 - v * (ROW / 2 - 2)).toFixed(1)} `;
  }
  return out;
}

function Row({ data, first, range, colors, label }: {
  data: Float32Array | null; first: number; range: number; colors: string[]; label: string;
}) {
  return (
    <View style={styles.row}>
      <Svg width="100%" height={ROW} viewBox={`0 0 ${W} ${ROW}`} preserveAspectRatio="none">
        <Line x1={0} x2={W} y1={ROW / 2} y2={ROW / 2} stroke={c.line} strokeWidth={1} />
        {data &&
          colors.map((color, i) => (
            <Polyline key={i} points={path(data, first + i, range)} fill="none" stroke={color} strokeWidth={1.5} />
          ))}
      </Svg>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

/** Live strip chart of the last three seconds from the board. */
export function Trace({ active }: { active: boolean }) {
  const [latest, setData] = useState<Float32Array | null>(null);
  const data = active ? latest : null;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setData(stream.latest(POINTS)), 80);
    return () => clearInterval(timer);
  }, [active]);

  return (
    <View style={styles.box} accessibilityLabel="Raw movement signal">
      <Row data={data} first={0} range={2.5} colors={accelColors} label="Acceleration, ±2.5 g" />
      <View style={styles.divider} />
      <Row data={data} first={3} range={350} colors={gyroColors} label="Rotation, ±350 °/s" />
      {!data && <Text style={styles.empty}>{active ? 'Waiting for the first samples' : 'No sensor connected'}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: c.white, marginTop: 12, borderRadius: 14, borderWidth: 1, borderColor: c.line, overflow: 'hidden' },
  row: { paddingTop: 6, paddingBottom: 4 },
  label: { fontFamily: font.regular, fontSize: 14, color: c.mute, paddingHorizontal: 10 },
  divider: { height: 1, backgroundColor: c.line },
  empty: {
    position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, textAlign: 'center', textAlignVertical: 'center',
    lineHeight: 150, color: c.mute, fontSize: 16, fontFamily: font.regular,
  },
});
