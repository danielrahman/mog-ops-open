// Small shared helpers: ids, API errors, Czech number formatting.
import type { ApiError } from "../../spec/api";

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_found"
  | "conflict"
  | "too_large"
  | "rate_limited"
  | "model_error"
  | "internal";

export const ERROR_STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  too_large: 413,
  rate_limited: 429,
  model_error: 502,
  internal: 500,
};

/** A route result that crosses the Worker -> Durable Object RPC boundary as plain data. */
export type RouteResult<T> =
  | { ok: true; status: number; body: T; contentType?: string }
  | { ok: false; status: number; body: ApiError };

export function ok<T>(body: T, status = 200): RouteResult<T> {
  return { ok: true, status, body };
}

export function fail<T = never>(code: ErrorCode, message: string): RouteResult<T> {
  return { ok: false, status: ERROR_STATUS[code], body: { error: { code, message } } };
}

export function errorResponse(code: ErrorCode, message: string, headers?: HeadersInit): Response {
  const body: ApiError = { error: { code, message } };
  return Response.json(body, { status: ERROR_STATUS[code], headers });
}

/** Czech text uses the short hyphen only. */
export function plainDashes(text: string): string {
  return text.replace(/[‒–—―−]/g, "-");
}

export function round(n: number, decimals = 0): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/** 1557 -> "1 557", 47.5 -> "47,5" (no-break space, decimal comma). */
export function czNum(n: number, decimals = 0): string {
  const value = round(n, decimals);
  const [int, frac] = Math.abs(value).toFixed(decimals).split(".");
  const grouped = int.length > 4 ? int.replace(/\B(?=(\d{3})+(?!\d))/g, " ") : int.length === 4 ? `${int[0]} ${int.slice(1)}` : int;
  const trimmedFrac = frac ? frac.replace(/0+$/, "") : "";
  return `${value < 0 ? "-" : ""}${grouped}${trimmedFrac ? `,${trimmedFrac}` : ""}`;
}

/** Czech plural: 1 den, 2 dny, 5 dní */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n >= 2 && n <= 4) return few;
  return many;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** R2 key of a media id; ids are case-insensitive (iOS sends uppercase UUIDs). */
export function mediaKey(id: string): string {
  return `media/${id.toLowerCase()}`;
}
