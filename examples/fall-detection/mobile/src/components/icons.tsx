import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { c } from '../lib/theme';

type Props = { size?: number; color?: string; weight?: number };

const frame = (draw: (line: object, color: string) => React.ReactNode) =>
  function Icon({ size = 24, color = c.black, weight = 2 }: Props) {
    const line = { stroke: color, strokeWidth: weight, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' } as const;
    return <Svg width={size} height={size} viewBox="0 0 24 24">{draw(line, color)}</Svg>;
  };

export const CheckIcon = frame((line) => <Path d="M5 12.5l4.5 4.5L19 7.5" {...line} />);

export const QuestionIcon = frame((line, color) => (
  <>
    <Path d="M8.8 9a3.2 3.2 0 1 1 4.6 2.9c-.9.5-1.4 1.1-1.4 2.3" {...line} />
    <Circle cx={12} cy={18} r={1.2} fill={color} />
  </>
));

/** A person going down onto the ground. */
export const FallIcon = frame((line) => (
  <>
    <Circle cx={7} cy={6.5} r={2} {...line} />
    <Path d="M9 9.5l5 4.5M14 14l5.5 1M14 14l-1.5 4.5M11.5 11.8L8 14" {...line} />
    <Path d="M3 21h18" {...line} />
  </>
));

export const AwayIcon = frame((line) => (
  <>
    <Circle cx={12} cy={12} r={8.5} {...line} />
    <Path d="M6 6l12 12" {...line} />
  </>
));

export const SensorIcon = frame((line) => (
  <>
    <Rect x={7} y={7} width={10} height={10} rx={2.5} {...line} />
    <Path d="M10 3.5V7M14 3.5V7M10 17v3.5M14 17v3.5M3.5 10H7M3.5 14H7M17 10h3.5M17 14h3.5" {...line} />
  </>
));

/** A sensor with its light on: ready to pair. */
export const PairIcon = frame((line) => (
  <>
    <Rect x={4} y={10} width={10} height={10} rx={2.5} {...line} />
    <Circle cx={17.5} cy={6.5} r={1.6} fill={c.red} />
    <Path d="M17.5 2v.6M22 6.5h-.6M20.7 3.3l-.4.4" {...line} stroke={c.red} />
  </>
));

export const SettingsIcon = frame((line) => (
  <>
    <Path d="M4 7h8M18 7h2M4 17h2M12 17h8" {...line} />
    <Circle cx={15} cy={7} r={2.5} {...line} />
    <Circle cx={9} cy={17} r={2.5} {...line} />
  </>
));

export const BackIcon = frame((line) => <Path d="M15 5l-7 7 7 7" {...line} />);

export const HomeIcon = frame((line) => <Path d="M3.5 11l8.5-7.5 8.5 7.5v8.5a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1z" {...line} />);

export const ActivityIcon = frame((line) => <Path d="M2.5 13h4.5l2-7 4 13 3-9 1 3h4.5" {...line} />);

export const LearningIcon = frame((line) => (
  <>
    <Circle cx={12} cy={12} r={8.5} {...line} />
    <Path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" {...line} strokeWidth={4} />
  </>
));

/** How close a sensor is: one to three bars. */
export function BarsIcon({ level, size = 24 }: { level: 1 | 2 | 3; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {[0, 1, 2].map((i) => (
        <Rect key={i} x={4 + i * 6} y={15 - i * 5} width={4} height={5 + i * 5} rx={1.5} fill={i < level ? c.black : c.line} />
      ))}
    </Svg>
  );
}
