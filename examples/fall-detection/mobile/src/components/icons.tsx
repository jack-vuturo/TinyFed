/**
 * The app's icons. Every one is a Tabler icon (https://tabler.io/icons, MIT),
 * given the name of the job it does here so screens do not depend on which
 * drawing was picked.
 */
import React from 'react';
import {
  type Icon,
  IconAccessPoint,
  IconActivity,
  IconAdjustmentsHorizontal,
  IconAntennaBars2,
  IconAntennaBars4,
  IconAntennaBars5,
  IconChartDonut,
  IconCheck,
  IconChevronLeft,
  IconCircleOff,
  IconCpu,
  IconFall,
  IconHome,
  IconQuestionMark,
} from '@tabler/icons-react-native';

import { c } from '../lib/theme';

type Props = { size?: number; color?: string; weight?: number };

const tabler = (Tabler: Icon, fixedColor?: string) =>
  function AppIcon({ size = 24, color = c.black, weight = 2 }: Props) {
    return <Tabler size={size} color={fixedColor ?? color} strokeWidth={weight} />;
  };

export const CheckIcon = tabler(IconCheck);
export const QuestionIcon = tabler(IconQuestionMark);
/** A person going down. */
export const FallIcon = tabler(IconFall);
export const AwayIcon = tabler(IconCircleOff);
export const SensorIcon = tabler(IconCpu);
/** A sensor announcing itself: ready to pair. Always red, the app's "look here" colour. */
export const PairIcon = tabler(IconAccessPoint, c.red);
export const SettingsIcon = tabler(IconAdjustmentsHorizontal);
export const BackIcon = tabler(IconChevronLeft);
export const HomeIcon = tabler(IconHome);
export const ActivityIcon = tabler(IconActivity);
export const LearningIcon = tabler(IconChartDonut);

const BARS = { 1: IconAntennaBars2, 2: IconAntennaBars4, 3: IconAntennaBars5 } as const;

/** How close a sensor is: weak, fair or strong signal. */
export function BarsIcon({ level, size = 24 }: { level: 1 | 2 | 3; size?: number }) {
  const Bars = BARS[level];
  return <Bars size={size} color={c.black} strokeWidth={2} />;
}
