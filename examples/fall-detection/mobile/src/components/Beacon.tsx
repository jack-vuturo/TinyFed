import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet, View } from 'react-native';

import { stream } from '../lib/core';
import { c } from '../lib/theme';
import { AwayIcon, SensorIcon } from './icons';
import { StickFigure } from './StickFigure';

export type BeaconState = 'covered' | 'asking' | 'away' | 'searching' | 'off';

const SIZE = 132;
const native = Platform.OS !== 'web';

const look: Record<BeaconState, { disc: string; ring: string | null; period: number }> = {
  covered: { disc: c.black, ring: c.black, period: 3200 },
  asking: { disc: c.red, ring: c.red, period: 1300 },
  searching: { disc: c.fog, ring: c.black, period: 1800 },
  away: { disc: c.fog, ring: null, period: 0 },
  off: { disc: c.fog, ring: null, period: 0 },
};

/** How much the wearer moved in the last fifth of a second, 0 (still) and up. */
function movementNow(): number {
  const data = stream.latest(10);
  if (!data) return 0;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const x = data[i * 6], y = data[i * 6 + 1], z = data[i * 6 + 2];
    sum += Math.abs(Math.sqrt(x * x + y * y + z * z) - 1);
  }
  return sum / 10;
}

/**
 * The app's one symbol. Rings travel outward while the sensor is listening,
 * quicken and turn red when it needs an answer, and stop when it is out of
 * reach. The figure inside walks as fast as the wearer is moving, and lies
 * down when the sensor asks about a fall.
 */
export function Beacon({ state, live = false, onMoving }: { state: BeaconState; live?: boolean; onMoving?: (moving: boolean) => void }) {
  const { disc, ring, period } = look[state];
  const [calm, setCalm] = useState(false); // reduced motion
  const [rings] = useState(() => [new Animated.Value(0), new Animated.Value(0), new Animated.Value(0)]);
  const [swell] = useState(() => new Animated.Value(1));
  const [pace, setPace] = useState(0);

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setCalm);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setCalm);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!ring || calm) return;
    const loops = rings.map((value, i) => {
      value.setValue(0);
      return Animated.loop(
        Animated.sequence([
          Animated.delay((period / 3) * i),
          Animated.timing(value, { toValue: 1, duration: period, easing: Easing.out(Easing.quad), useNativeDriver: native }),
        ]),
      );
    });
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [ring, period, calm, rings]);

  useEffect(() => {
    if (!live || state !== 'covered') {
      swell.setValue(1);
      return;
    }
    let wasMoving = false;
    let smooth = 0;
    const timer = setInterval(() => {
      const m = movementNow();
      if (!calm) Animated.spring(swell, { toValue: 1 + Math.min(0.12, m * 0.4), speed: 20, bounciness: 6, useNativeDriver: native }).start();
      // Ease towards the new reading so the figure speeds up and slows down, never jumps.
      smooth += (Math.min(1, m / 0.35) - smooth) * 0.3;
      setPace(Math.round(smooth * 20) / 20);
      const moving = m > 0.04;
      if (moving !== wasMoving) onMoving?.((wasMoving = moving));
    }, 120);
    return () => clearInterval(timer);
  }, [live, state, calm, swell, onMoving]);

  const glyph = state === 'covered' ? <StickFigure pace={live ? pace : 0} still={calm} />
    : state === 'asking' ? <StickFigure pace={0} fallen />
    : state === 'away' ? <AwayIcon size={60} color={c.mute} />
    : <SensorIcon size={60} color={state === 'searching' ? c.black : c.mute} />;

  return (
    <View style={styles.stage} accessible={false} importantForAccessibility="no-hide-descendants">
      {ring && !calm && rings.map((value, i) => (
        <Animated.View
          key={i}
          style={[styles.ring, {
            borderColor: ring,
            opacity: value.interpolate({ inputRange: [0, 0.1, 1], outputRange: [0, 0.4, 0] }),
            transform: [{ scale: value.interpolate({ inputRange: [0, 1], outputRange: [1, 1.9] }) }],
          }]}
        />
      ))}
      <Animated.View style={[styles.disc, { backgroundColor: disc, transform: [{ scale: swell }] }]}>{glyph}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { height: SIZE * 1.9, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 2 },
  disc: { width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: 'center', justifyContent: 'center' },
});
