import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

const CATEGORY = 'fall-check';
const CHANNEL = 'fall-checks';
const YES = 'fell';
const NO = 'did-not-fall';

// Show the prompt even while the app is open.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * Sets up the "Did you fall?" notification with Yes / No buttons. The buttons
 * answer without opening the app; tapping the notification itself opens the
 * Events tab, where the same question is waiting.
 */
export async function initNotifications(onAnswer: (eventId: string, fell: boolean) => void) {
  Notifications.addNotificationResponseReceivedListener((response) => {
    const eventId = response.notification.request.content.data?.eventId;
    if (typeof eventId !== 'string') return;
    if (response.actionIdentifier === YES) onAnswer(eventId, true);
    else if (response.actionIdentifier === NO) onAnswer(eventId, false);
  });
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Fall checks',
        // eslint-disable-next-line import/namespace -- re-exported with `export *`, which the rule cannot follow
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 400, 200, 400],
      });
    }
    await Notifications.setNotificationCategoryAsync(CATEGORY, [
      { identifier: YES, buttonTitle: 'Yes, I fell', options: { opensAppToForeground: false } },
      { identifier: NO, buttonTitle: 'No', options: { opensAppToForeground: false } },
    ]);
    await Notifications.requestPermissionsAsync();
  } catch {
    // Without permission the prompts still appear in the Events tab.
  }
}

export async function askDidYouFall(eventId: string, at: number) {
  const time = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  await Notifications.scheduleNotificationAsync({
    identifier: eventId,
    content: {
      title: 'Did you fall?',
      body: `Your board felt a hard impact at ${time}.`,
      categoryIdentifier: CATEGORY,
      data: { eventId },
      sound: true,
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
  }).catch(() => {});
}

export async function dismissPrompt(eventId: string) {
  await Notifications.dismissNotificationAsync(eventId).catch(() => {});
}
