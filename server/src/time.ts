// Time in Europe/Prague and the logical day (DayKey), which starts at midnight unless the person chose another hour.
import { startHour, type DayStart } from "../../spec/rules";

// One Durable Object serves one person. It sets this when it wakes and when the hour changes (rules.ts).
let dayStarts: readonly DayStart[] = [];
export const setDayStarts = (starts: readonly DayStart[]): void => void (dayStarts = starts);
export const dayStartHour = (key: string): number => startHour(dayStarts, key);

export const TIME_ZONE = "Europe/Prague";
export const WEEKDAY_SHORT = ["Po", "Út", "St", "Čt", "Pá", "So", "Ne"] as const;
export const WEEKDAY_LONG = ["pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota", "neděle"] as const;
export const WEEKDAY_TITLE = ["Pondělí", "Úterý", "Středa", "Čtvrtek", "Pátek", "Sobota", "Neděle"] as const;

const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export interface LocalParts {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
  ss: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

export function localParts(ms: number): LocalParts {
  const parts = formatter.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day"), hh: get("hour") % 24, mm: get("minute"), ss: get("second") };
}

/** Offset of Prague local time from UTC at `ms`, in minutes (60 in winter, 120 in summer). */
export function offsetMinutes(ms: number): number {
  const p = localParts(ms);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** "2026-12-14T21:04:00+01:00" */
export function isoLocal(ms: number): string {
  const p = localParts(ms);
  const off = offsetMinutes(ms);
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${ymd(p.y, p.m, p.d)}T${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export function calendarDate(ms: number): string {
  const p = localParts(ms);
  return ymd(p.y, p.m, p.d);
}

export function dayKeyOf(ms: number): string {
  const p = localParts(ms);
  const key = ymd(p.y, p.m, p.d);
  return p.hh < dayStartHour(key) ? addDays(key, -1) : key;
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function daysBetween(fromKey: string, toKey: string): number {
  const [y1, m1, d1] = fromKey.split("-").map(Number);
  const [y2, m2, d2] = toKey.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** The instant of local wall time hh:mm on calendar date `key` in Prague. */
export function localToMs(key: string, hh: number, mm = 0): number {
  const [y, m, d] = key.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall - offsetMinutes(wall) * 60_000;
  for (let i = 0; i < 3; i++) {
    const next = wall - offsetMinutes(guess) * 60_000;
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

export function dayStartMs(key: string): number {
  return localToMs(key, dayStartHour(key));
}

export function dayEndMs(key: string): number {
  return dayStartMs(addDays(key, 1));
}

/** Monday = 0 ... Sunday = 6 */
export function weekdayIndex(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export function weekStart(key: string): string {
  return addDays(key, -weekdayIndex(key));
}

/** "21:04", "1:30" */
export function hhmm(ms: number): string {
  const p = localParts(ms);
  return `${p.hh}:${pad(p.mm)}`;
}

/** "14. 12. 2026" for a DayKey */
export function czechDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${d}. ${m}. ${y}`;
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds of an ISO timestamp that carries an offset or Z; null otherwise. */
export function parseIsoWithOffset(value: unknown): number | null {
  if (typeof value !== "string" || !ISO_WITH_OFFSET.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const CLOCK = /^(\d{1,2})[:.](\d{2})$/;

/**
 * A time the agent gave: an ISO timestamp with offset, or "HH:MM" in Prague. "HH:MM" resolves to its latest
 * occurrence at or before `refMs` plus 15 minutes (`past`, for things that happened), or to its next occurrence
 * after `refMs` (`future`, for plans and reminders).
 */
export function resolveTime(value: string | undefined | null, refMs: number, direction: "past" | "future"): number | null {
  if (value === undefined || value === null || value === "") return null;
  const iso = parseIsoWithOffset(value);
  if (iso !== null) return iso;
  const match = CLOCK.exec(value.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh > 23 || mm > 59) return null;
  const today = calendarDate(refMs);
  const candidates = [-1, 0, 1].map((n) => localToMs(addDays(today, n), hh, mm));
  if (direction === "past") {
    const limit = refMs + 15 * 60_000;
    const past = candidates.filter((t) => t <= limit);
    return past.length ? Math.max(...past) : candidates[0];
  }
  const future = candidates.filter((t) => t > refMs);
  return future.length ? Math.min(...future) : candidates[2];
}
