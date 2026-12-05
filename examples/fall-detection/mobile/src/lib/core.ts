/**
 * The app's state and behaviour, kept outside React so it keeps working when no
 * screen is mounted: a board event can arrive, raise a notification, be answered
 * from the notification, and trigger training while the app is in the background.
 */
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { startMonitoring, stopMonitoring } from './background';
import {
  ApiError,
  DeviceEvent,
  FedServer,
  NotOwnerError,
  RoundResult,
  base64ToFloats,
  deviceVersion,
  floatsToBase64,
  makePairingKey,
  normalizeUrl,
} from '@fedtiny/phone';
import { EpochProgress, LabelledWindow, classifierTrainer } from '@fedtiny/phone/tfjs';

import { DEFAULT_SERVER_URL } from './config';
import { bleTransport } from './fall/ble';
import { FallSpec, ImuInfo, SequenceTracker, decodeImuInfo, decodeImuPacket, decodeWindow, thresholdConfig } from './fall/codec';
import { BoardConnection, DEMO_DEVICE_ID, demoTransport, setDemoSpec } from './fall/demo';
import { ImuStream } from './fall/stream';
import { EventKind } from './fall/synthetic';
import { askDidYouFall, dismissPrompt, initNotifications } from './notify';
import { CachedModel, DEFAULT_SETTINGS, FallEvent, Settings, storage } from './storage';

export const stream = new ImuStream();

export type Progress = { step: 'download' } | ({ step: 'train' } & EpochProgress) | { step: 'upload' };

export type Board =
  | { status: 'none'; notice?: string }
  | { status: 'connecting'; name: string }
  /** Lost the board (or just started the app) and waiting for it to come back in range. */
  | { status: 'waiting'; name: string }
  | {
      status: 'connected';
      name: string;
      info: ImuInfo;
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
    const [settings, model, stored] = await Promise.all([storage.loadSettings(), storage.loadModel(), storage.loadEvents()]);
    // Without Bluetooth (the browser) there is only the practice sensor, so
    // everything recorded here is practice, including events from before that was tracked.
    const events = bleTransport.available ? stored : stored.map((e) => ({ ...e, practice: true }));
    setDemoSpec(model?.spec ?? null);
    set({ loaded: true, settings, model, events });

    AppState.addEventListener('change', (next) => {
      appActive = next === 'active';
      applyLive();
      if (appActive) void poll();
    });
    setInterval(() => void poll(), 30000);
    void poll();
    if (settings.unsentAnswers > 0 && events.some((e) => e.fell !== null && !e.practice)) scheduleTraining();
    else if (settings.unsentAnswers > 0) updateSettings({ unsentAnswers: 0 }); // only practice answers were waiting
    if (settings.lastBoard && bleTransport.available) void connectBoard(settings.lastBoard.id, settings.lastBoard.name, true);
  })());
}

export function updateSettings(patch: Partial<Settings>) {
  const settings = { ...state.settings, ...patch };
  set({ settings });
  storage.saveSettings(settings).catch(() => {});
}

// ---- Board --------------------------------------------------------------------

let connection: BoardConnection | null = null;
let imu: ImuInfo | null = null; // how the connected board scales its samples
const tracker = new SequenceTracker();
let live = false; // whether the board is currently streaming the trace to us
let attempt = 0; // bumps whenever the user (or a newer attempt) supersedes a connection
let wantLive = false;
let appActive = AppState.currentState !== 'background';

/** The 50 Hz live trace is FedTiny's stream channel; this app puts IMU samples in it. */
function applyLive() {
  const conn = connection;
  const info = imu;
  if (!conn || !info) return;
  const on = wantLive && appActive;
  if (on === live) return;
  live = on;
  if (!on) return conn.setStream(null);
  tracker.reset();
  let last: Float32Array | null = null;
  conn.setStream((bytes) => {
    const packet = decodeImuPacket(bytes, info);
    if (!packet) return;
    const missing = tracker.accept(packet.seq, packet.samples.length);
    if (missing > 0) {
      if (state.board.status === 'connected') set({ board: { ...state.board, dropped: tracker.dropped } });
      // Hold the last value across short gaps so the trace keeps its time base.
      if (last && missing <= 10) for (let i = 0; i < missing; i++) stream.push(last);
    }
    for (const sample of packet.samples) stream.push(sample);
    last = packet.samples[packet.samples.length - 1];
  });
}

/** Screens call this to say whether the live trace is visible. */
export function setLiveTrace(on: boolean) {
  wantLive = on;
  applyLive();
}

/** This phone's pairing key, made the first time it is needed. */
function sensorKey(): Uint8Array {
  let hex = state.settings.sensorKey;
  if (!/^[0-9a-f]{16}$/.test(hex)) {
    hex = Array.from(makePairingKey(), (b) => b.toString(16).padStart(2, '0')).join('');
    updateSettings({ sensorKey: hex });
  }
  return Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
}

export async function connectBoard(id: string, name: string, wait = false): Promise<void> {
  const mine = ++attempt;
  const demo = id === DEMO_DEVICE_ID;
  await connection?.disconnect().catch(() => {});
  connection = null;
  live = false;
  stream.clear();
  set({ board: { status: wait ? 'waiting' : 'connecting', name } });
  try {
    const conn: BoardConnection = await (demo ? demoTransport : bleTransport).connect(
      id,
      {
        onEvent: (event) => onBoardEvent(event, demo),
        onDisconnect: () => {
          if (mine !== attempt) return;
          connection = null;
          live = false;
          // Keep watching: reconnect as soon as the board is reachable again.
          if (demo) set({ board: { status: 'none' } });
          else void connectBoard(id, name, true);
        },
      },
      { wait, key: sensorKey() },
    );
    if (mine !== attempt) return void conn.disconnect();
    connection = conn;
    imu = decodeImuInfo(conn.info.app);
    set({
      board: {
        status: 'connected', name, info: imu, dropped: 0, demo,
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
    if (e instanceof NotOwnerError) {
      // Someone reset the sensor and paired another phone. Waiting will not help.
      updateSettings({ lastBoard: null });
      void stopMonitoring();
      set({ board: { status: 'none', notice: `${name} is paired with another phone. Press the button on the sensor twice, about a second apart, so its light blinks slowly, then find it again.` } });
    } else if (wait) {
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
  live = false;
  if (last) await bleTransport.cancel(last.id);
  await stopMonitoring();
}

/** Unpairs: the sensor forgets this phone and blinks, ready for any phone. */
export async function forgetBoard(): Promise<void> {
  attempt++; // the sensor drops the link when it forgets; do not reconnect
  await connection?.forget().catch(() => {}); // out of reach: pressing its button twice does the same
  await disconnectBoard();
}

export function simulateImpact(kind: EventKind) {
  connection?.simulate?.(kind);
}

let pushing = false;
/** Makes the board run the phone's current global model, if it is not already. */
async function pushModelToBoard(): Promise<void> {
  const { board, model } = state;
  if (pushing || !connection || !model || board.status !== 'connected') return;
  const wanted = deviceVersion(model.version);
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
    // The alert threshold travels with the weights, so the two switch over together.
    await conn.uploadModel(model.version, base64ToFloats(model.weightsB64), {
      config: thresholdConfig(model.spec.detection?.alert_threshold ?? 0.5),
      onProgress: (sending) => setModel({ sending }),
    });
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

/** Event flag the firmware sets on events made with the sensor's button. */
const BUTTON_FLAG = 0x02;

function onBoardEvent(event: DeviceEvent, practice: boolean) {
  if (!imu) return;
  const window = decodeWindow(event.payload, imu);
  const at = Date.now() - event.ageSeconds * 1000;
  // The sensor repeats its last event when the app comes back from being closed
  // in the background. The age it reports is in whole seconds, so the same bump
  // lands within a second or so of where it was first recorded.
  if (state.events.some((e) => Math.abs(e.at - at) < 2000 && e.score === event.score && e.modelVersion === event.modelVersion)) return;
  const entry: FallEvent = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    at,
    score: event.score,
    asked: event.ask,
    modelVersion: event.modelVersion,
    fell: null,
    // The wearer pressed the sensor's button: asked about like any bump, but
    // the movement around a button press says nothing about falls.
    ...(practice || event.flags & BUTTON_FLAG ? { practice: true } : null),
  };
  void enqueue(async () => {
    set({ events: await storage.addEvent(state.events, entry, window) });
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
    if (current.practice) return; // practice answers stay on this phone
    updateSettings({ unsentAnswers: state.settings.unsentAnswers + 1 });
    scheduleTraining();
  });
}

// ---- Federated rounds ---------------------------------------------------------

export async function registerWithServer(): Promise<void> {
  const fed = new FedServer<FallSpec>(state.settings.serverUrl);
  const name = state.settings.phoneName.trim() || `${Platform.OS} phone`;
  const { token } = await fed.register(name, Platform.OS, state.settings.enrollKey);
  updateSettings({ serverUrl: fed.url, token, registeredUrl: fed.url });
  await refreshModel();
  scheduleTraining();
}

/** Downloads the global model if the server has a newer one, then sends it to the board. */
export async function refreshModel(): Promise<void> {
  const fed = new FedServer<FallSpec>(state.settings.serverUrl);
  const info = await fed.modelInfo();
  setSync({ waiting: { pending: info.pending_updates, needed: info.min_clients } });
  if (state.model?.version !== info.version) {
    const { version, weights } = await fed.weights();
    const model = { version, spec: info.spec, weightsB64: floatsToBase64(weights) };
    setDemoSpec(model.spec);
    set({ model });
    await storage.saveModel(model);
  }
  void pushModelToBoard();
}

let joining = false;
/** Joins the default learning group without being asked, and keeps trying while offline. */
async function joinDefaultGroup() {
  const { serverUrl } = state.settings;
  if (joining || !DEFAULT_SERVER_URL || isRegistered(state.settings)) return;
  if (normalizeUrl(serverUrl) !== normalizeUrl(DEFAULT_SERVER_URL)) return; // a group the wearer typed is joined from Settings
  joining = true;
  try {
    await registerWithServer();
  } catch {
    // Offline or the group is down. The next poll tries again.
  } finally {
    joining = false;
  }
}

/** Goes back to the default group after trying a different one. */
export function backToDefaultGroup() {
  updateSettings({ serverUrl: DEFAULT_SERVER_URL, enrollKey: '', token: null, registeredUrl: null });
  void joinDefaultGroup();
}

async function poll() {
  if (!isRegistered(state.settings)) return void joinDefaultGroup();
  if (state.sync.busy) return;
  await refreshModel().catch(() => {}); // offline is fine; the board keeps its model
}

/**
 * The "Sync now" button: sends what this phone has learned, if there is enough
 * to send, then fetches the group's latest model whether or not anything was sent.
 */
export async function syncNow(): Promise<{ sent: boolean; version: number | null }> {
  if (state.sync.busy) return { sent: false, version: state.model?.version ?? null };
  if (!isRegistered(state.settings)) {
    setSync({ error: 'Join a learning group first.' });
    return { sent: false, version: state.model?.version ?? null };
  }
  const before = state.sync.last;
  await train(true);
  const sent = state.sync.last !== before;
  const trainError = state.sync.error;
  try {
    await refreshModel();
    // Keep the reason nothing was sent on screen; the download still happened.
    if (trainError) setSync({ error: trainError });
  } catch (e) {
    setSync({ error: `Could not reach your learning group. ${(e as Error).message}` });
  }
  return { sent, version: state.model?.version ?? null };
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
  if (!isRegistered(state.settings)) return void explain('Join a learning group first.');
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
    // Only weights and four summary numbers leave the phone; recordings never do.
    // If another round finishes while this one trains, round() trains again on the newer model.
    const last = await new FedServer<FallSpec>(serverUrl, token).round(
      classifierTrainer(samples, (epoch) => setSync({ progress: { step: 'train', ...epoch } })),
      (step) => step !== 'train' && setSync({ progress: { step } }),
    );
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
