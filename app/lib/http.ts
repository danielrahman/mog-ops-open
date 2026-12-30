// Requests to the MOG OPS server. The token lives in the secret store under TOKEN_KEY
// (Keychain on iOS, localStorage on the web) and is never logged, never put in a URL and
// never part of an error.
import type { Store } from '../app.contract.d.ts';
import type { ApiError } from '../spec/api.ts';

export const TOKEN_KEY = 'mog.token';

export const OFFLINE = 'Server je nedostupný. Zkontroluj připojení a zkus to znovu.';
export const REFUSED_TOKEN = 'Server odmítl token. Zkontroluj ho v Mozku.';

export function base(server: string): string {
  return server.trim().replace(/\/+$/, '');
}

export function token(store: Store): string {
  try {
    return store.get(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function headers(store: Store, json = true): Record<string, string> {
  const h: Record<string, string> = { authorization: `Bearer ${token(store)}` };
  if (json) h['content-type'] = 'application/json';
  return h;
}

/** A failed read: `reason` becomes the view's `failure(x).code`. */
export class ApiFailure extends Error {
  reason: string;
  status: number;
  constructor(message: string, reason: string, status: number) {
    super(message);
    this.reason = reason;
    this.status = status;
  }
}

export async function errorOf(res: Response): Promise<{ code: string; message: string }> {
  const body = (await res.json().catch(() => null)) as ApiError | null;
  const code = body?.error?.code ?? (res.status === 401 ? 'unauthorized' : 'http');
  const message = res.status === 401 ? REFUSED_TOKEN : body?.error?.message ?? `Server odpověděl chybou ${res.status}.`;
  return { code, message };
}

/** A read: the parsed body, or a thrown ApiFailure (the resource fails and keeps its last answer). */
export async function getJson<T>(store: Store, server: string, path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base(server)}${path}`, { headers: headers(store, false), exactTimeout: 15000, cache: 'no-store' });
  } catch (e) {
    if ((e as { code?: string }).code === 'bake') throw e;
    throw e; // the host's own FetchError: the view reads `offline` or `timeout`
  }
  if (!res.ok) {
    const { code, message } = await errorOf(res);
    throw new ApiFailure(message, code, res.status);
  }
  return (await res.json()) as T;
}

export type Called<T> = { ok: true; body: T } | { ok: false; error: string; status: number };

/** A write: never throws; a refusal is `{ ok: false, error }` in Czech, safe to show. */
export async function call<T>(store: Store, server: string, method: string, path: string, body?: unknown): Promise<Called<T>> {
  try {
    const res = await fetch(`${base(server)}${path}`, {
      method,
      headers: headers(store, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      exactTimeout: 20000,
    });
    if (!res.ok) {
      const { message } = await errorOf(res);
      return { ok: false, error: message, status: res.status };
    }
    const text = await res.text();
    return { ok: true, body: (text ? JSON.parse(text) : {}) as T };
  } catch (e) {
    if ((e as { code?: string }).code === 'bake') throw e;
    return { ok: false, error: OFFLINE, status: 0 };
  }
}

export const reply = (r: Called<unknown>) => (r.ok ? { ok: true, error: '' } : { ok: false, error: r.error });
