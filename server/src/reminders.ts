// Reminders: single ones and ones that repeat on chosen weekdays. The phone turns the nearest of them into local notifications.
import type { Reminder } from "../../spec/api";
import { addDays, calendarDate, dayKeyOf, isoLocal, localToMs, WEEKDAY_SHORT, weekdayIndex } from "./time";

export const REMINDER_KINDS = ["meal", "gym", "sleep", "checkin"] as const;
type Kind = Reminder["kind"];
type Single = { id: string; at: number; kind: Kind; title: string; body: string };
type Row = { id: string; time: string; days: string; kind: Kind; title: string; body: string; skip: string };
export interface Repeating {
  id: string;
  time: string; // "7:30"
  days: number[]; // Monday = 0
  kind: Kind;
  title: string;
  body: string;
  skip: string[]; // calendar dates called off one by one
}

/** The phone keeps a week ahead, so a reminder comes even when the app is not opened for some days. */
const AHEAD_DAYS = 7;

export const repeatingReminders = (sql: SqlStorage): Repeating[] =>
  sql.exec<Row>("SELECT id, time, days, kind, title, body, skip FROM repeating ORDER BY time, created_at").toArray()
    .map((r) => ({ ...r, days: JSON.parse(r.days) as number[], skip: JSON.parse(r.skip) as string[] }));

export const singleReminders = (sql: SqlStorage, from: number): Single[] =>
  sql.exec<Single>("SELECT id, at, kind, title, body FROM reminders WHERE at >= ? ORDER BY at", from).toArray();

/** One day of a repeating reminder has the id "rem_x@2026-12-31". */
function occurrences(sql: SqlStorage, from: number, to: number): Single[] {
  const out: Single[] = [];
  for (const { id, time, days, kind, title, body, skip } of repeatingReminders(sql)) {
    const [hh, mm] = time.split(":").map(Number);
    for (let date = calendarDate(from); ; date = addDays(date, 1)) {
      const at = localToMs(date, hh, mm);
      if (at > to) break;
      if (at >= from && days.includes(weekdayIndex(date)) && !skip.includes(date)) out.push({ id: `${id}@${date}`, at, kind, title, body });
    }
  }
  return out;
}

const between = (sql: SqlStorage, from: number, to: number): Single[] =>
  [...singleReminders(sql, from).filter((r) => r.at <= to), ...occurrences(sql, from, to)].sort((a, b) => a.at - b.at);

/** How many reminders a day (from its start to the next one's) already has. */
export const countOn = (sql: SqlStorage, start: number, end: number): number => between(sql, start, end - 1).length;

export function upcomingReminders(sql: SqlStorage, now: number, maxPerDay: number): Reminder[] {
  const perDay = new Map<string, number>();
  const out: Reminder[] = [];
  for (const { at, ...r } of between(sql, now, now + AHEAD_DAYS * 86_400_000)) {
    const day = dayKeyOf(at);
    const n = perDay.get(day) ?? 0;
    if (n >= maxPerDay) continue;
    perDay.set(day, n + 1);
    out.push({ ...r, at: isoLocal(at) });
  }
  return out;
}

export const daysText = (days: number[]): string => (days.length === 7 ? "každý den" : days.map((d) => WEEKDAY_SHORT[d]).join(", "));
