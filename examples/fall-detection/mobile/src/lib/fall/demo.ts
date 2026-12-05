import { Connection, SimulatedDevice, Transport, openLink } from '@fedtiny/phone';
import { Classifier, tfReady } from '@fedtiny/phone/tfjs';

import { CHANNELS, DEFAULT_IMU, FALL_NUM_PARAMS, FallSpec, decodeWindow, encodeImuInfo, encodeImuPacket, encodeWindow } from './codec';
import { EventKind, makeRng, makeWearer, synthEventWindow, synthSample } from './synthetic';

export const DEMO_DEVICE_ID = 'demo';

/** The demo board can also pretend an impact happened. */
export type BoardConnection = Connection & { simulate?: (kind: EventKind) => void };

// A real board has the architecture compiled in; the demo borrows the spec.
let spec: FallSpec | null = null;
export function setDemoSpec(next: FallSpec | null) {
  spec = next;
}

/**
 * A simulated board, so the app can be tried without hardware. It is FedTiny's
 * in-memory device with this app's sensor and model on top, so everything the
 * app receives has been through the same protocol a real board uses.
 */
export const demoTransport: Transport & {
  connect: (...args: Parameters<Transport['connect']>) => Promise<BoardConnection>;
} = {
  available: true,
  scan: () => () => {},
  cancel: async () => {},
  connect: async (_id, { onEvent }) => {
    await tfReady();
    const rng = makeRng(Date.now());
    const wearer = makeWearer(rng);
    const imu = DEFAULT_IMU;
    const window = spec?.input.window ?? 100;
    let classifier: Classifier | null = null;

    const device = new SimulatedDevice({
      numParams: FALL_NUM_PARAMS,
      eventBytes: window * CHANNELS * 2,
      appInfo: encodeImuInfo(imu),
      onModel: (d) => {
        classifier?.dispose();
        classifier = spec ? new Classifier(spec, d.weights.slice()) : null;
      },
    });
    const link = await openLink(device, onEvent);

    let timer: ReturnType<typeof setInterval> | null = null;
    const stopTimer = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };

    return {
      info: link.info,
      uploadModel: link.uploadModel,
      resend: link.resend,
      forget: link.forget,
      setStream: (onData) => {
        stopTimer();
        link.setStream(onData);
        if (!onData) return;
        const started = Date.now();
        let sent = 0;
        timer = setInterval(() => {
          // Timers are coarse, so emit however many samples are due.
          const due = Math.min(Math.floor(((Date.now() - started) * imu.sampleRateHz) / 1000), sent + 25);
          for (; sent < due; sent++) {
            device.stream(encodeImuPacket(sent, synthSample(sent / imu.sampleRateHz, wearer, rng), imu));
          }
        }, 1000 / imu.sampleRateHz);
      },
      disconnect: async () => {
        stopTimer();
        link.close();
        classifier?.dispose();
        classifier = null;
      },
      simulate: (kind) => {
        const payload = encodeWindow(synthEventWindow(kind, window, imu.sampleRateHz, wearer, rng), imu);
        // Like the firmware: with no model, every impact is treated as a possible fall.
        const score = classifier ? classifier.score(decodeWindow(payload, imu)) : 1;
        const threshold = device.config.length ? device.config[0] / 255 : 0.5;
        device.emitEvent(payload, score, !classifier || score >= threshold ? 1 : 0);
      },
    };
  },
};
