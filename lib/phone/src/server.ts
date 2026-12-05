import { base64ToFloats, floatsToBase64 } from './base64';

/** Named numbers a client reports with an update; the server averages each one per round. */
export type Metrics = Record<string, number>;

export type ModelInfo<Spec = unknown> = {
  version: number;
  /** Whatever the server operator registered for clients: architecture, labels, hyperparameters. */
  spec: Spec;
  num_params: number;
  weights_sha256: string;
  pending_updates: number;
  min_clients: number;
};

export type SubmitResult = {
  aggregated: boolean;
  current_version: number;
  pending_updates: number;
  min_clients: number;
};

export type GlobalModel<Spec = unknown> = { version: number; spec: Spec; weights: Float32Array };

export type LocalUpdate = { weights: Float32Array; numSamples: number; metrics?: Metrics };

/**
 * The application's training step: given the current global model, train on
 * this phone's data and return the new weights. Raw data never passes through
 * the library, only what this returns.
 */
export type Trainer<Spec = unknown> = (model: GlobalModel<Spec>) => Promise<LocalUpdate>;

export type RoundResult = {
  baseVersion: number;
  numSamples: number;
  metrics: Metrics;
  server: SubmitResult;
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Client for one FedTiny server. `Spec` is the shape of the model spec that server hands out. */
export class FedServer<Spec = unknown> {
  readonly url: string;

  constructor(
    url: string,
    /** This phone's token from `register()`; needed only to submit updates. */
    public token: string | null = null,
    private readonly timeoutMs = 15000,
  ) {
    this.url = normalizeUrl(url);
  }

  private async call<T>(path: string, body?: unknown, auth = false): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const init: RequestInit =
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(auth && this.token ? { Authorization: `Bearer ${this.token}` } : {}),
            },
            body: JSON.stringify(body),
          };
    let response: Response;
    try {
      response = await fetch(this.url + path, { ...init, signal: controller.signal });
    } catch {
      throw new ApiError(
        `Cannot reach ${this.url}. Check the address and that the phone is on the same network as the server.`,
        0,
      );
    } finally {
      clearTimeout(timer);
    }
    const reply = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ApiError(String(reply.error ?? `The server answered ${response.status}.`), response.status, reply);
    }
    return reply as T;
  }

  /** Enrols this phone and remembers the token on this object. Store it; it is shown once. */
  async register(name: string, platform: string, enrollKey = ''): Promise<{ client_id: string; token: string }> {
    const result = await this.call<{ client_id: string; token: string }>('/api/clients/register', {
      name,
      platform,
      enroll_key: enrollKey,
    });
    this.token = result.token;
    return result;
  }

  modelInfo(): Promise<ModelInfo<Spec>> {
    return this.call<ModelInfo<Spec>>('/api/model');
  }

  async weights(): Promise<{ version: number; weights: Float32Array }> {
    const body = await this.call<{ version: number; weights_b64: string }>('/api/model/weights');
    return { version: body.version, weights: base64ToFloats(body.weights_b64) };
  }

  /** Rejects with `ApiError` status 409 if a newer global model exists than `baseVersion`. */
  submit(baseVersion: number, update: LocalUpdate): Promise<SubmitResult> {
    return this.call<SubmitResult>(
      '/api/updates',
      {
        base_version: baseVersion,
        num_samples: update.numSamples,
        weights_b64: floatsToBase64(update.weights),
        metrics: update.metrics ?? {},
      },
      true,
    );
  }

  /**
   * One federated round from this phone's side: download the global model,
   * train locally with `train`, upload the result. If another round finished
   * while this phone was training (409), it trains once more on the newer model.
   */
  async round(
    train: Trainer<Spec>,
    onStep?: (step: 'download' | 'train' | 'upload') => void,
  ): Promise<RoundResult> {
    const attempt = async (): Promise<RoundResult> => {
      onStep?.('download');
      const info = await this.modelInfo();
      const { version, weights } = await this.weights();
      onStep?.('train');
      const update = await train({ version, spec: info.spec, weights });
      if (update.weights.length !== weights.length) {
        throw new Error(`Training returned ${update.weights.length} weights; the model has ${weights.length}.`);
      }
      onStep?.('upload');
      const server = await this.submit(version, update);
      return { baseVersion: version, numSamples: update.numSamples, metrics: update.metrics ?? {}, server };
    };
    try {
      return await attempt();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
      return attempt();
    }
  }
}
