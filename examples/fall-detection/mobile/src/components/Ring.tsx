import React, { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';

import { c } from '../lib/theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

/**
 * A progress ring. With `steps` it is cut into that many pieces and `value`
 * counts the filled ones; otherwise `value` is 0 to 1 and the arc sweeps to it.
 * `ghost` draws a thin inner arc to compare against (where things stood before).
 */
export function Ring({ value, steps, ghost, size = 132, children }: { value: number; steps?: number; ghost?: number; size?: number; children?: React.ReactNode }) {
  const SIZE = size;
  const STROKE = Math.round(size / 11);
  const R = (SIZE - STROKE) / 2;
  const LENGTH = 2 * Math.PI * R;
  const [sweep] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (steps) return;
    Animated.timing(sweep, { toValue: value, duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [value, steps, sweep]);

  const gap = STROKE / 2;
  const piece = steps ? LENGTH / steps : 0;
  const center = { cx: SIZE / 2, cy: SIZE / 2, r: R, fill: 'none', strokeWidth: STROKE } as const;

  return (
    <View style={{ width: SIZE, height: SIZE }}>
      <Svg width={SIZE} height={SIZE} style={{ transform: [{ rotate: '-90deg' }] }}>
        {steps ? (
          Array.from({ length: steps }, (_, i) => (
            <Circle
              key={i}
              {...center}
              stroke={i < value ? c.red : c.line}
              strokeLinecap="round"
              strokeDasharray={`${Math.max(1, piece - gap - STROKE)} ${LENGTH}`}
              strokeDashoffset={-(i * piece + (gap + STROKE) / 2)}
            />
          ))
        ) : (
          <>
            <Circle {...center} stroke={c.line} />
            <AnimatedCircle
              {...center}
              stroke={c.red}
              strokeLinecap="round"
              strokeDasharray={`${LENGTH} ${LENGTH}`}
              strokeDashoffset={sweep.interpolate({ inputRange: [0, 1], outputRange: [LENGTH, 0] })}
            />
            {ghost != null && (
              <Circle
                cx={SIZE / 2} cy={SIZE / 2} r={R - STROKE - 2} fill="none" stroke={c.black} strokeWidth={3} strokeLinecap="round"
                strokeDasharray={`${2 * Math.PI * (R - STROKE - 2) * ghost} ${LENGTH}`}
              />
            )}
          </>
        )}
      </Svg>
      <View style={styles.middle}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  middle: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
});
