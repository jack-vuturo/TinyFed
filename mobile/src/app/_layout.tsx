import { Tabs } from 'expo-router/js-tabs';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Svg, { Path, Rect } from 'react-native-svg';

import { init, useApp } from '../lib/core';
import { c } from '../lib/theme';

// Start outside React so a notification answer that wakes the app is handled
// even if no screen ever mounts.
void init();

const icon = (draw: (color: string) => React.ReactNode) =>
  function TabIcon({ color }: { color: unknown }) {
    return <Svg width={24} height={24} viewBox="0 0 24 24">{draw(typeof color === 'string' ? color : c.soft)}</Svg>;
  };

const BoardIcon = icon((color) => (
  <>
    <Rect x={6} y={6} width={12} height={12} rx={2} fill="none" stroke={color} strokeWidth={2} />
    <Path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" stroke={color} strokeWidth={2} />
  </>
));
const EventsIcon = icon((color) => (
  <>
    <Path d="M2 13h5l2-7 4 13 3-9 1 3h5" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
  </>
));
const TrainIcon = icon((color) => (
  <Path d="M12 3v12M7 8l5-5 5 5M4 15v4h16v-4" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
));

export default function Layout() {
  const { events } = useApp();
  const waiting = events.filter((e) => e.asked && e.fell === null).length;
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: c.teal,
          tabBarInactiveTintColor: c.soft,
          tabBarStyle: { backgroundColor: c.sheet, borderTopColor: c.rule },
          tabBarLabelStyle: { fontWeight: '600' },
        }}>
        <Tabs.Screen name="index" options={{ title: 'Board', tabBarIcon: BoardIcon }} />
        <Tabs.Screen
          name="events"
          options={{
            title: 'Events',
            tabBarIcon: EventsIcon,
            tabBarBadge: waiting || undefined,
            tabBarBadgeStyle: { backgroundColor: c.amber, color: c.sheet },
          }}
        />
        <Tabs.Screen name="train" options={{ title: 'Train', tabBarIcon: TrainIcon }} />
      </Tabs>
    </SafeAreaProvider>
  );
}
