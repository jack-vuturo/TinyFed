import { base64ToFloats, floatsToBase64 } from '../base64';
import { ModelSpec } from './model';

export type ModelInfo = {
  version: number;
  spec: ModelSpec;
  num_params: number;
  weights_sha256: string;
  pending_updates: number;
  min_clients: number;
};

export type Metrics = {
  loss_before: number;
  accuracy_before: number;
  loss_after: number;
  accuracy_after: number;
};

export type SubmitResult = {
  aggregated: boolean;
  current_version: number;
  pending_updates: number;
  min_clients: number;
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

async function call<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response: Response;
  try {
    response = await fetch(normalizeUrl(baseUrl) + path, { ...init, signal: controller.signal });
  } catch {
    throw new ApiError(
      `Cannot reach ${normalizeUrl(baseUrl)}. Check the address and that the phone is on the same network as the server.`,
      0,
    );
  } finally {
    clearTimeout(timer);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(String(body.error ?? `The server answered ${response.status}.`), response.status, body);
  }
  return body as T;
}

const json = (body: unknown, token?: string): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

export const api = {
  register: (url: string, name: string, platform: string, enrollKey: string) =>
    call<{ client_id: string; token: string }>(
      url,
      '/api/clients/register',
      json({ name, platform, enroll_key: enrollKey }),
    ),

  modelInfo: (url: string) => call<ModelInfo>(url, '/api/model'),

  weights: async (url: string) => {
    const body = await call<{ version: number; weights_b64: string }>(url, '/api/model/weights');
    return { version: body.version, weights: base64ToFloats(body.weights_b64) };
  },

  submit: (url: string, token: string, baseVersion: number, weights: Float32Array, numSamples: number, metrics: Metrics) =>
    call<SubmitResult>(
      url,
      '/api/updates',
      json({ base_version: baseVersion, num_samples: numSamples, weights_b64: floatsToBase64(weights), metrics }, token),
    ),
};
