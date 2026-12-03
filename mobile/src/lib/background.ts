import { Platform } from 'react-native';
import BackgroundService from 'react-native-background-actions';

/**
 * Android stops Bluetooth callbacks soon after an app leaves the screen unless
 * it runs a foreground service, which shows a permanent notification. iOS keeps
 * delivering board events through its Bluetooth background mode (app.json), so
 * nothing is needed there.
 */
let release: (() => void) | null = null;

export async function startMonitoring(boardName: string) {
  if (Platform.OS !== 'android' || BackgroundService.isRunning()) return;
  try {
    await BackgroundService.start(() => new Promise<void>((resolve) => (release = resolve)), {
      taskName: 'FallMonitor',
      taskTitle: 'Watching for falls',
      taskDesc: `Connected to ${boardName}`,
      taskIcon: { name: 'ic_launcher', type: 'mipmap' },
      linkingURI: 'fedtiny://',
      foregroundServiceType: ['connectedDevice'],
    });
  } catch {
    // Monitoring still works while the app is on screen.
  }
}

export async function stopMonitoring() {
  if (Platform.OS !== 'android') return;
  release?.();
  release = null;
  await BackgroundService.stop().catch(() => {});
}
