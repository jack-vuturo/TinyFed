import AsyncStorage from '@react-native-async-storage/async-storage';

import { base64ToFloats, floatsToBase64 } from '@fedtiny/phone';

import { DEFAULT_SERVER_URL } from './config';
import { FallSpec } from './fall/codec';

export type Settings = {
  serverUrl: string;
  phoneName: string;
  enrollKey: string;
  token: string | null;
  /** The server the token belongs to; a different URL needs a new registration. */
  registeredUrl: string | null;
  /** The board to reconnect to when the app starts or the link drops. */
  lastBoard: { id: string; name: string } | null;
  /** This phone's pairing key, as hex. Made once; sensors it has paired with know it. */
  sensorKey: string;
  /** Answers given since the last update reached the server. */
  unsentAnswers: number;
};

export type CachedModel = { version: number; spec: FallSpec; weightsB64: string };

/** One impact reported by the board. `fell` is the wearer's answer, null until given. */
export type FallEvent = {
  id: string;
  at: number;
  /** The board's P(fall) when it happened. */
  score: number;
  /** Whether the board decided to ask. */
  asked: boolean;
  modelVersion: number;
  fell: boolean | null;
  /** Made by the practice sensor or the sensor's button. Shown like any other, but never learned from or sent. */
  practice?: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: DEFAULT_SERVER_URL,
  phoneName: '',
  enrollKey: '',
  token: null,
  registeredUrl: null,
  lastBoard: null,
  sensorKey: '',
  unsentAnswers: 0,
};

const MAX_UNANSWERED = 60;

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const storage = {
  loadSettings: async () => {
    const settings = { ...DEFAULT_SETTINGS, ...(await readJson<Partial<Settings>>('settings', {})) };
    // No group chosen means the default one.
    return settings.serverUrl.trim() ? settings : { ...settings, serverUrl: DEFAULT_SERVER_URL };
  },
  saveSettings: (s: Settings) => AsyncStorage.setItem('settings', JSON.stringify(s)),

  loadModel: () => readJson<CachedModel | null>('model', null),
  saveModel: (m: CachedModel) => AsyncStorage.setItem('model', JSON.stringify(m)),

  // Impact recordings stay on this phone. Each window is its own key so adding
  // one never rewrites the rest.
  loadEvents: () => readJson<FallEvent[]>('events', []),
  saveEvents: (events: FallEvent[]) => AsyncStorage.setItem('events', JSON.stringify(events)),

  /** Adds an event, dropping the oldest unanswered ones beyond a small backlog. */
  async addEvent(events: FallEvent[], event: FallEvent, window: Float32Array): Promise<FallEvent[]> {
    await AsyncStorage.setItem(`e:${event.id}`, floatsToBase64(window));
    let next = [event, ...events];
    const unanswered = next.filter((e) => e.fell === null);
    if (unanswered.length > MAX_UNANSWERED) {
      const drop = new Set(unanswered.slice(MAX_UNANSWERED).map((e) => e.id));
      next = next.filter((e) => !drop.has(e.id));
      await AsyncStorage.multiRemove([...drop].map((id) => `e:${id}`));
    }
    await storage.saveEvents(next);
    return next;
  },

  /** Windows of every answered event from a real sensor, for training. */
  async loadAnswered(events: FallEvent[]): Promise<{ fell: boolean; data: Float32Array }[]> {
    const answered = new Map(events.filter((e) => e.fell !== null && !e.practice).map((e) => [`e:${e.id}`, e.fell as boolean]));
    const out: { fell: boolean; data: Float32Array }[] = [];
    const keys = [...answered.keys()];
    for (let i = 0; i < keys.length; i += 100) {
      for (const [key, value] of await AsyncStorage.multiGet(keys.slice(i, i + 100))) {
        if (value) out.push({ fell: answered.get(key)!, data: base64ToFloats(value) });
      }
    }
    return out;
  },
};
