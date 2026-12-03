// Declares the Android foreground service that keeps the Bluetooth link alive
// while the app is off screen. Android 14+ requires the service to state its
// type; "connectedDevice" is the one for talking to a Bluetooth peripheral.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const SERVICE = 'com.asterinet.react.bgactions.RNBackgroundActionsTask';

module.exports = function withFallMonitorService(config) {
  return withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== SERVICE);
    app.service.push({
      $: { 'android:name': SERVICE, 'android:foregroundServiceType': 'connectedDevice', 'android:exported': 'false' },
    });
    return mod;
  });
};
