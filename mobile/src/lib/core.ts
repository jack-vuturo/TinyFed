/**
 * The app's state and behaviour, kept outside React so it keeps working when no
 * screen is mounted: a board event can arrive, raise a notification, be answered
 * from the notification, and trigger training while the app is in the background.
 */
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { startMonitoring, stopMonitoring } from './background';
import { base64ToFloats, floatsToBase64 } from './base64';
import { ApiError, api, normalizeUrl } from './fed/api';
import { LabelledWindow, Progress, RoundResult, runRound } from './fed/round';
import { bleTransport } from './imu/ble';
import { DEMO_DEVICE_ID, demoTransport, setDemoSpec } from './imu/demo';
import { ImuStream } from './imu/stream';
import { EventKind } from './imu/synthetic';
import { Connection } from './imu/types';
import { askDidYouFall, dismissPrompt, initNotifications } from './notify';
import { BoardEvent, DeviceInfo, boardVersion } from './protocol';
import { CachedModel, DEFAULT_SETTINGS, FallEvent, Settings, storage } from './storage';

export const stream = new ImuStream();

export type Board =
  | { status: 'none'; notice?: string }
  | { status: 'connecting'; name: string }
  /** Lost the board (or just started the app) and waiting for it to come back in range. */
  | { status: 'waiting'; name: string }
  | {
      status: 'connected';
      name: string;
      info: DeviceInfo;
      dropped: number;
      demo: boolean;
      /** Model on the board: its version (0 = none) and upload progress while one is being sent. */
      model: { version: number; sending: number | null; error: string | null };
    };

export type Sync = {
  busy: boolean;
  progress: Progress | null;
  error: string | null;
  last: RoundResult | null;
  waiting: { pending: number; needed: number } | null;
};

export type State = {
  loaded: boolean;
  board: Board;
  settings: Settings;
  model: CachedModel | null;
  events: FallEvent[];
  sync: Sync;
};

let state: State = {
  loaded: false,
  board: { status: 'none' },
  settings: DEFAULT_SETTINGS,
  model: null,
  events: [],
  sync: { busy: false, progress: null, error: null, last: null, waiting: null },
};
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}
const setSync = (patch: Partial<Sync>) => set({ sync: { ...state.sync, ...patch } });

export const getState = () => state;
export function useApp(): State {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState,
    getState,
  );
}

export const isRegistered = (s: Settings) => !!s.token && !!s.serverUrl && s.registeredUrl === normalizeUrl(s.serverUrl);

// ---- Startup ------------------------------------------------------------------

let started: Promise<void> | null = null;
// Event writes run one at a time, and only after stored state has loaded.
let queue: Promise<unknown> = Promise.resolve();
const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(() => started).then(job);
  queue = run.catch(() => {});
  return run;
};

export function init(): Promise<void> {
  return (started ??= (async () => {
    // Register before anything else so an answer that launched the app is not missed.
    initNotifications((eventId, fell) => void answerEvent(eventId, fell));
    const [settings, model, events] = await Promise.all([storage.loadSettings(), storage.loadModel(), storage.loadEvents()]);
    setDemoSpec(model?.spec ?? null);
    set({ loaded: true, settings, model, events });

    AppState.addEventListener('change', (next) => {
      appActive = next === 'active';
      applyLive();
      if (appActive) void poll();
    });
    setInterval(() => void poll(), 30000);
    void poll();
    if (settings.unsentAnswers > 0) scheduleTraining();
    if (settings.lastBoard && bleTransport.available) void connectBoard(settings.lastBoard.id, settings.lastBoard.name, true);
  })());
}

export function updateSettings(patch: Partial<Settings>) {
  const settings = { ...state.settings, ...patch };
  set({ settings });
  storage.saveSettings(settings).catch(() => {});
}

// ---- Board --------------------------------------------------------------------

let connection: Connection | null = null;
let attempt = 0; // bumps whenever the user (or a newer attempt) supersedes a connection
let wantLive = false;
let appActive = AppState.currentState !== 'background';

function applyLive() {
  connection?.setLive(wantLive && appActive).catch(() => {});
}

/** Screens call this to say whether the live trace is visible. */
export function setLiveTrace(on: boolean) {
  wantLive = on;
  applyLive();
}

export async function connectBoard(id: string, name: string, wait = false): Promise<void> {
  const mine = ++attempt;
  const demo = id === DEMO_DEVICE_ID;
  await connection?.disconnect().catch(() => {});
  connection = null;
  stream.clear();
  set({ board: { status: wait ? 'waiting' : 'connecting', name } });
  try {
    const conn = await (demo ? demoTransport : bleTransport).connect(
      id,
      {
        stream,
        onEvent: onBoardEvent,
        onDropped: (dropped) => {
          if (state.board.status === 'connected') set({ board: { ...state.board, dropped } });
        },
        onDisconnect: () => {
          if (mine !== attempt) return;
          connection = null;
          // Keep watching: reconnect as soon as the board is reachable again.
          if (demo) set({ board: { status: 'none' } });
          else void connectBoard(id, name, true);
        },
      },
      { wait },
    );
    if (mine !== attempt) return void conn.disconnect();
    connection = conn;
    set({
      board: {
        status: 'connected', name, info: conn.info, dropped: 0, demo,
        model: { version: conn.info.modelVersion, sending: null, error: null },
      },
    });
    if (!demo) {
      updateSettings({ lastBoard: { id, name } });
      void startMonitoring(name);
    }
    applyLive();
    void pushModelToBoard();
  } catch (e) {
    if (mine !== attempt) return;
    if (wait) {
      setTimeout(() => mine === attempt && void connectBoard(id, name, true), 5000);
    } else {
      const reason = (e as Error)?.message ?? '';
      set({ board: { status: 'none', notice: `Could not connect to ${name}. ${reason} Move closer and try again.` } });
    }
  }
}

/** The user chose to stop: disconnect and do not reconnect. */
export async function disconnectBoard(): Promise<void> {
  attempt++;
  const last = state.settings.lastBoard;
  updateSettings({ lastBoard: null });
  set({ board: { status: 'none' } });
  await connection?.disconnect().catch(() => {});
  connection = null;
  if (last) await bleTransport.cancel(last.id);
  await stopMonitoring();
}

export function simulateImpact(kind: EventKind) {
  connection?.simulate?.(kind);
}

let pushing = false;
/** Makes the board run the phone's current global model, if it is not already. */
async function pushModelToBoard(): Promise<void> {
  const { board, model } = state;
  if (pushing || !connection || !model || board.status !== 'connected') return;
  const wanted = boardVersion(model.version);
  if (board.model.version === wanted) return;
  const conn = connection;
  const setModel = (patch: Partial<{ version: number; sending: number | null; error: string | null }>) => {
    if (connection === conn && state.board.status === 'connected') {
      set({ board: { ...state.board, model: { ...state.board.model, ...patch } } });
    }
  };
  pushing = true;
  setModel({ sending: 0, error: null });
  try {
    const threshold = model.spec.detection?.alert_threshold ?? 0.5;
    await conn.uploadModel(model.version, base64ToFloats(model.weightsB64), threshold, (sending) => setModel({ sending }));
    setModel({ version: wanted, sending: null });
  } catch (e) {
    setModel({ sending: null, error: (e as Error).message });
    return;
  } finally {
    pushing = false;
  }
  void pushModelToBoard(); // a newer model may have arrived meanwhile
}

// ---- Events and answers -------------------------------------------------------

function onBoardEvent(event: BoardEvent) {
  const at = Date.now() - event.ageSeconds * 1000;
  const entry: FallEvent = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    at,
    score: event.score,
    asked: event.alert,
    modelVersion: event.modelVersion,
    fell: null,
  };
  void enqueue(async () => {
    set({ events: await storage.addEvent(state.events, entry, event.window) });
    if (entry.asked) await askDidYouFall(entry.id, at);
  });
}

/** Records the wearer's answer. This is the label the model learns from. */
export function answerEvent(id: string, fell: boolean): Promise<void> {
  return enqueue(async () => {
    const current = state.events.find((e) => e.id === id);
    if (!current || current.fell === fell) return;
    const events = state.events.map((e) => (e.id === id ? { ...e, fell } : e));
    set({ events });
    await storage.saveEvents(events);
    void dismissPrompt(id);
    updateSettings({ unsentAnswers: state.settings.unsentAnswers + 1 });
    scheduleTraining();
  });
}

// ---- Federated rounds ---------------------------------------------------------

export async function registerWithServer(): Promise<void> {
  const url = normalizeUrl(state.settings.serverUrl);
  const name = state.settings.phoneName.trim() || `${Platform.OS} phone`;
  const { token } = await api.register(url, name, Platform.OS, state.settings.enrollKey);
  updateSettings({ serverUrl: url, token, registeredUrl: url });
  await refreshModel();
  scheduleTraining();
}

/** Downloads the global model if the server has a newer one, then sends it to the board. */
export async function refreshModel(): Promise<void> {
  const url = state.settings.serverUrl;
  const info = await api.modelInfo(url);
  setSync({ waiting: { pending: info.pending_updates, needed: info.min_clients } });
  if (state.model?.version !== info.version) {
    const { version, weights } = await api.weights(url);
    const model = { version, spec: info.spec, weightsB64: floatsToBase64(weights) };
    setDemoSpec(model.spec);
    set({ model });
    await storage.saveModel(model);
  }
  void pushModelToBoard();
}

async function poll() {
  if (!isRegistered(state.settings) || state.sync.busy) return;
  await refreshModel().catch(() => {}); // offline is fine; the board keeps its model
}

let trainTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleTraining() {
  if (trainTimer) clearTimeout(trainTimer);
  // A short pause lets several quick answers go into one update.
  trainTimer = setTimeout(() => void train(false), 2500);
}

/**
 * Trains on every answered event and sends the weights. Runs automatically after
 * answers; `manual` is the button on the Train tab, which also reports why
 * nothing could be sent.
 */
export async function train(manual: boolean): Promise<void> {
  if (state.sync.busy) return;
  const explain = (error: string) => manual && setSync({ error });
  if (!isRegistered(state.settings)) return void explain('Connect to a training server first.');
  const { serverUrl, token } = state.settings;
  const answersAtStart = state.settings.unsentAnswers;
  let sent = false;
  setSync({ busy: true, error: null, progress: null });
  try {
    if (!state.model) await refreshModel();
    const { labels, training } = state.model!.spec;
    const answered = await storage.loadAnswered(state.events);
    if (answered.length < training.min_samples) {
      const more = training.min_samples - answered.length;
      return void explain(`Answer ${more} more "Did you fall?" ${more === 1 ? 'prompt' : 'prompts'} before the first update.`);
    }
    const samples: LabelledWindow[] = answered.map((a) => ({
      label: a.fell ? labels[labels.length - 1] : labels[0],
      data: a.data,
    }));
    const attemptRound = () => runRound(serverUrl, token!, samples, (progress) => setSync({ progress }));
    let last: RoundResult;
    try {
      last = await attemptRound();
    } catch (e) {
      // 409: another round finished while we trained. Train again on the newer model.
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      last = await attemptRound();
    }
    setSync({ last });
    sent = true;
    updateSettings({ unsentAnswers: Math.max(0, state.settings.unsentAnswers - answersAtStart) });
    await refreshModel().catch(() => {});
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) updateSettings({ token: null, registeredUrl: null });
    setSync({ error: (e as Error).message });
  } finally {
    setSync({ busy: false, progress: null });
    // Answers that arrived while this round was training go into the next one.
    if (sent && state.settings.unsentAnswers > 0) scheduleTraining();
  }
}
