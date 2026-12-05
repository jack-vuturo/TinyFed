import { Poppins_400Regular, Poppins_500Medium, Poppins_600SemiBold, useFonts } from '@expo-google-fonts/poppins';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { init } from '../lib/core';
import { c } from '../lib/theme';

// Start outside React so a notification answer that wakes the app is handled
// even if no screen ever mounts.
void init();

export default function Layout() {
  const [fontsReady, fontError] = useFonts({ Poppins_400Regular, Poppins_500Medium, Poppins_600SemiBold });
  // A missing font must never keep someone from answering "Did you fall?".
  if (!fontsReady && !fontError) return null;
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      {/* One screen holds everything; Settings slides over it. */}
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.white } }} />
    </SafeAreaProvider>
  );
}
