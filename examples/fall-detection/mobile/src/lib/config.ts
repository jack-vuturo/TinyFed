import Constants from 'expo-constants';

/**
 * The learning group every new install joins by itself, set as
 * `expo.extra.serverUrl` in app.json. Empty means there is no default and
 * learning stays off until a group is entered in Settings.
 */
export const DEFAULT_SERVER_URL: string = String(Constants.expoConfig?.extra?.serverUrl ?? '').trim();
