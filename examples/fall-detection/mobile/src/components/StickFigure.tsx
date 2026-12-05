import React, { useEffect, useState } from 'react';
import Svg, { Circle, G, Path } from 'react-native-svg';

type Point = { x: number; y: number };
const HIP: Point = { x: 24, y: 27 };
const SHOULDER: Point = { x: 24, y: 17 };
const TICK_MS = 40;

/** Angles are from straight down; positive swings toward the direction of travel. */
const end = (from: Point, angle: number, length: number): Point => ({
  x: from.x + Math.sin(angle) * length,
  y: from.y + Math.cos(angle) * length,
});
/** A limb in two parts, so knees and elbows can bend. */
const limb = (from: Point, upper: number, lower: number, upperLength: number, lowerLength: number) => {
  const joint = end(from, upper, upperLength);
  const tip = end(joint, lower, lowerLength);
  return `M${from.x} ${from.y}L${joint.x.toFixed(1)} ${joint.y.toFixed(1)}L${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`;
};
const mix = (standing: number, walking: number, w: number) => standing + (walking - standing) * w;

/**
 * A stick figure that acts out what the sensor feels. With no movement it simply
 * stands. With movement it walks, seen from the side: legs stride and bend at
 * the knee, arms swing against them, and it steps faster the more the wearer
 * moves. When the sensor thinks there may have been a fall it is on the ground.
 * It is a picture of how much movement there is, not of the wearer's posture.
 */
export function StickFigure({ pace, fallen = false, still = false, color = '#FFFFFF', size = 104 }: {
  /** 0 = at rest, 1 = moving a lot. */
  pace: number; fallen?: boolean; still?: boolean; color?: string; size?: number;
}) {
  // `walk` eases between standing (0) and walking (1) so the figure settles into
  // each pose instead of snapping; `phase` is where it is in its stride.
  const [{ phase, walk }, setPose] = useState({ phase: 0, walk: 0 });
  const moving = !still && !fallen && pace > 0.08;
  const speed = 0.2 + Math.min(1, pace) * 0.22;
  useEffect(() => {
    if (still || fallen) return;
    const timer = setInterval(() => {
      setPose((pose) => {
        const next = pose.walk + ((moving ? 1 : 0) - pose.walk) * 0.18;
        // Standing: nothing left to animate, so stop redrawing.
        if (!moving && next < 0.01) return pose.walk === 0 ? pose : { phase: 0, walk: 0 };
        return { phase: pose.phase + speed, walk: next };
      });
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [still, fallen, moving, speed]);

  const w = still || fallen ? 0 : walk;
  const line = { stroke: color, strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;

  // One leg and the opposite arm lead together; the other pair is half a stride behind.
  const leg = (offset: number, standing: number) => {
    const p = phase + offset;
    const thigh = mix(standing, Math.sin(p) * 0.55, w);
    // The knee folds while the leg swings forward and straightens to land.
    const fold = Math.max(0, Math.cos(p)) * 0.9 + 0.08;
    return limb(HIP, thigh, mix(standing, thigh - fold, w), 7, 7.5);
  };
  const arm = (offset: number, standing: number) => {
    const upper = mix(standing, Math.sin(phase + offset) * 0.6, w);
    return limb(SHOULDER, upper, mix(standing, upper + 0.55, w), 5.5, 5.5);
  };
  const bob = Math.abs(Math.cos(phase)) * 1.1 * w;

  if (fallen) {
    return (
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <G transform="rotate(80 24 26) translate(2 4)">
          <Circle cx={24} cy={9} r={4.2} fill={color} />
          <Path d={`M24 13.5L${HIP.x} ${HIP.y}`} {...line} />
          <Path d={limb(SHOULDER, 1.9, 1.9, 5.5, 5.5)} {...line} />
          <Path d={limb(SHOULDER, -1.5, -1.5, 5.5, 5.5)} {...line} />
          <Path d={limb(HIP, 0.6, 0.6, 7, 7.5)} {...line} />
          <Path d={limb(HIP, -0.3, -0.3, 7, 7.5)} {...line} />
        </G>
      </Svg>
    );
  }
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      {/* Leans into the walk a little, and rises and falls with each step. */}
      <G transform={`translate(0 ${(-bob).toFixed(2)}) rotate(${(w * 5).toFixed(1)} 24 27)`}>
        <Circle cx={24} cy={9} r={4.2} fill={color} />
        <Path d={`M24 13.5L${HIP.x} ${HIP.y}`} {...line} />
        <Path d={arm(Math.PI, 1.05)} {...line} />
        <Path d={arm(0, -1.05)} {...line} />
        <Path d={leg(0, 0.5)} {...line} />
        <Path d={leg(Math.PI, -0.5)} {...line} />
      </G>
    </Svg>
  );
}
