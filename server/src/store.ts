// Durable Object SQLite schema and data access for MOG OPS's own tables. Pi Durable keeps its tables under `pi_`.
// Functions here are synchronous; the Durable Object wraps every write in its serialized transaction.
import type { Entry, StreamEvent } from "../../spec/api";
import type { StoredMeal } from "./gamelogic";
import { canonicalExercise } from "./plan";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, request_id TEXT, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_at ON events(at);
CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS inputs (
  request_id TEXT PRIMARY KEY, entry_id TEXT, created_at INTEGER NOT NULL, accepted_at INTEGER NOT NULL,
  purpose TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, transcript TEXT, submission_id INTEGER,
  coach_entry_id TEXT, model TEXT, changed TEXT NOT NULL DEFAULT '[]', error TEXT, finished_at INTEGER);
CREATE INDEX IF NOT EXISTS inputs_pending ON inputs(status, created_at, accepted_at);
CREATE TABLE IF NOT EXISTS meals (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS meals_day ON meals(day_key, at);
CREATE TABLE IF NOT EXISTS grocery_lots (
  id TEXT PRIMARY KEY, delivery TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL,
  sku INTEGER NOT NULL, data TEXT NOT NULL, corrections TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS groceries_by_delivery ON grocery_lots(delivery);
CREATE INDEX IF NOT EXISTS groceries_by_day ON grocery_lots(day, at);
CREATE INDEX IF NOT EXISTS groceries_by_product ON grocery_lots(sku, at);
CREATE TABLE IF NOT EXISTS exercise_photos (k TEXT PRIMARY KEY, name TEXT NOT NULL, id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, at INTEGER NOT NULL, attempts INTEGER NOT NULL, explicit INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS workouts (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS workouts_at ON workouts(at);
CREATE TABLE IF NOT EXISTS weights (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, kg REAL NOT NULL);
CREATE TABLE IF NOT EXISTS waists (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, cm REAL NOT NULL);
CREATE TABLE IF NOT EXISTS looks (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, media_id TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, at INTEGER NOT NULL, day_key TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS repeating (id TEXT PRIMARY KEY, time TEXT NOT NULL, days TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, skip TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS xp (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, source TEXT NOT NULL, ref TEXT, label TEXT NOT NULL, xp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS day_closes (day_key TEXT PRIMARY KEY, request_id TEXT NOT NULL, at INTEGER NOT NULL, auto INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tool_calls (key TEXT PRIMARY KEY, result TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS turn_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, report TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS usage_extra (provider TEXT PRIMARY KEY, messages INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS briefs (id TEXT PRIMARY KEY, day_key TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, planned_at INTEGER);
CREATE TABLE IF NOT EXISTS weekly (week_start TEXT PRIMARY KEY, status TEXT NOT NULL, summary TEXT, submission_id INTEGER, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kt_foods (id TEXT PRIMARY KEY, title TEXT NOT NULL, kcal REAL NOT NULL, p REAL, c REAL, f REAL, fiber REAL, unit TEXT, portions TEXT, at INTEGER NOT NULL, units_at INTEGER);
CREATE TABLE IF NOT EXISTS kt_details (id TEXT PRIMARY KEY, slug TEXT, nutrients TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kt_searches (query TEXT PRIMARY KEY, ids TEXT NOT NULL, total INTEGER NOT NULL, at INTEGER NOT NULL);
`;

export function migrate(sql: SqlStorage): void {
  for (const statement of SCHEMA.split(";")) {
    if (statement.trim()) sql.exec(statement);
  }
}

// ---------- kv ----------

export function getKv<T>(sql: SqlStorage, key: string): T | undefined {
  const row = sql.exec<{ v: string }>("SELECT v FROM kv WHERE k = ?", key).toArray()[0];
  return row ? (JSON.parse(row.v) as T) : undefined;
}

export function setKv(sql: SqlStorage, key: string, value: unknown): void {
  sql.exec("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", key, JSON.stringify(value));
}

// ---------- events and thread entries ----------

export type StoredEvent = StreamEvent & { seq: number };

export function appendEvent(sql: SqlStorage, event: StreamEvent, at: number, requestId?: string): number {
  const row = sql
    .exec<{ seq: number }>("INSERT INTO events (at, type, request_id, data) VALUES (?, ?, ?, ?) RETURNING seq", at, event.type, requestId ?? null, JSON.stringify(event))
    .one();
  return row.seq;
}

function rewriteEvent(sql: SqlStorage, seq: number, event: StreamEvent): void {
  sql.exec("UPDATE events SET data = ? WHERE seq = ?", JSON.stringify(event), seq);
}

/** Writes an entry and its `entry` event; a new entry takes the event's seq, a replaced one keeps its own. */
export function putEntry(sql: SqlStorage, entry: Entry, at: number, requestId?: string): { entry: Entry; eventSeq: number } {
  const existing = getEntry(sql, entry.id);
  const eventSeq = appendEvent(sql, { type: "entry", entry }, at, requestId);
  const stored = { ...entry, seq: existing ? existing.seq : eventSeq } as Entry;
  rewriteEvent(sql, eventSeq, { type: "entry", entry: stored });
  if (existing) sql.exec("UPDATE entries SET data = ? WHERE id = ?", JSON.stringify(stored), stored.id);
  else sql.exec("INSERT INTO entries (id, seq, data) VALUES (?, ?, ?)", stored.id, stored.seq, JSON.stringify(stored));
  return { entry: stored, eventSeq };
}

export function getEntry(sql: SqlStorage, id: string): Entry | undefined {
  const row = sql.exec<{ data: string }>("SELECT data FROM entries WHERE id = ?", id).toArray()[0];
  return row ? (JSON.parse(row.data) as Entry) : undefined;
}

export function threadPage(sql: SqlStorage, before: number | null, limit: number): { entries: Entry[]; hasMore: boolean; last: number } {
  const rows =
    before === null
      ? sql.exec<{ data: string }>("SELECT data FROM entries ORDER BY seq DESC LIMIT ?", limit + 1).toArray()
      : sql.exec<{ data: string }>("SELECT data FROM entries WHERE seq < ? ORDER BY seq DESC LIMIT ?", before, limit + 1).toArray();
  const hasMore = rows.length > limit;
  const entries = rows.slice(0, limit).map((r) => JSON.parse(r.data) as Entry).reverse();
  // The stream position when the page was read: a client opens /v1/events?after=last and misses nothing.
  return { entries, hasMore, last: maxSeq(sql) };
}

export function eventsAfter(sql: SqlStorage, after: number, limit = 500): StoredEvent[] {
  return sql
    .exec<{ seq: number; data: string }>("SELECT seq, data FROM events WHERE seq > ? ORDER BY seq LIMIT ?", after, limit)
    .toArray()
    .map((r) => ({ ...(JSON.parse(r.data) as StreamEvent), seq: r.seq }));
}

export function maxSeq(sql: SqlStorage): number {
  const row = sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM events").one();
  const fromEvents = row.seq ?? 0;
  const counter = sql.exec<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'events'").toArray()[0]?.seq ?? 0;
  return Math.max(fromEvents, counter);
}

/** Deltas are kept only while their turn runs; other events for 30 days (the contract asks for at least 7). */
export function pruneEvents(sql: SqlStorage, requestId: string | null, now: number): void {
  if (requestId) sql.exec("DELETE FROM events WHERE type = 'delta' AND request_id = ?", requestId);
  sql.exec("DELETE FROM events WHERE at < ?", now - 30 * 86_400_000);
}

// ---------- meals ----------

export function putMeal(sql: SqlStorage, meal: StoredMeal, now: number, deleted = false): void {
  sql.exec(
    `INSERT INTO meals (id, day_key, at, deleted, data, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET day_key = excluded.day_key, at = excluded.at, deleted = excluded.deleted, data = excluded.data, updated_at = excluded.updated_at`,
    meal.id,
    meal.dayKey,
    meal.at,
    deleted ? 1 : 0,
    JSON.stringify(meal),
    now,
  );
}

export function getMeal(sql: SqlStorage, id: string, includeDeleted = false): StoredMeal | undefined {
  const row = sql.exec<{ data: string; deleted: number }>("SELECT data, deleted FROM meals WHERE id = ?", id).toArray()[0];
  if (!row || (row.deleted && !includeDeleted)) return undefined;
  return JSON.parse(row.data) as StoredMeal;
}

export function mealsOfDay(sql: SqlStorage, dayKey: string): StoredMeal[] {
  return sql
    .exec<{ data: string }>("SELECT data FROM meals WHERE day_key = ? AND deleted = 0 ORDER BY at", dayKey)
    .toArray()
    .map((r) => JSON.parse(r.data) as StoredMeal);
}

export function mealsBetween(sql: SqlStorage, fromKey: string, toKey: string): StoredMeal[] {
  return sql
    .exec<{ data: string }>("SELECT data FROM meals WHERE day_key >= ? AND day_key <= ? AND deleted = 0 ORDER BY at", fromKey, toKey)
    .toArray()
    .map((r) => JSON.parse(r.data) as StoredMeal);
}

// ---------- workouts ----------

export interface StoredWorkout {
  id: string;
  at: number;
  dayKey: string;
  title: string;
  durationMin?: number;
  effort?: number;
  transcriptEntryId?: string;
  exercises: { name: string; sets: { kg: number; reps: number; rir?: number; toFailure?: boolean; id?: string }[] }[];
  coachNote?: { title: string; body: string };
}

export function putWorkout(sql: SqlStorage, w: StoredWorkout, now: number): void {
  sql.exec(
    `INSERT INTO workouts (id, day_key, at, data, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET day_key = excluded.day_key, at = excluded.at, data = excluded.data, updated_at = excluded.updated_at`,
    w.id,
    w.dayKey,
    w.at,
    JSON.stringify(w),
    now,
  );
}

// Workouts logged before 15. 12. 2026 carry Czech exercise names; reading maps every name to its English canonical one,
// so history, progression and the app see one name per exercise. The stored rows stay as they were.
function readWorkout(data: string): StoredWorkout {
  const w = JSON.parse(data) as StoredWorkout;
  return { ...w, exercises: w.exercises.map((x) => ({ ...x, name: canonicalExercise(x.name) })) };
}

export function getWorkout(sql: SqlStorage, id: string): StoredWorkout | undefined {
  const row = sql.exec<{ data: string }>("SELECT data FROM workouts WHERE id = ?", id).toArray()[0];
  return row ? readWorkout(row.data) : undefined;
}

export function allWorkouts(sql: SqlStorage): StoredWorkout[] {
  return sql
    .exec<{ data: string }>("SELECT data FROM workouts ORDER BY at")
    .toArray()
    .map((r) => readWorkout(r.data));
}

export function workoutsOfDay(sql: SqlStorage, dayKey: string): StoredWorkout[] {
  return sql
    .exec<{ data: string }>("SELECT data FROM workouts WHERE day_key = ? ORDER BY at", dayKey)
    .toArray()
    .map((r) => readWorkout(r.data));
}

// ---------- activity ----------

export function activeDays(sql: SqlStorage): Set<string> {
  const rows = sql
    .exec<{ d: string }>("SELECT DISTINCT day_key AS d FROM meals WHERE deleted = 0 UNION SELECT DISTINCT day_key AS d FROM workouts")
    .toArray();
  return new Set(rows.map((r) => r.d));
}

export function totalXp(sql: SqlStorage): number {
  return sql.exec<{ total: number | null }>("SELECT SUM(xp) AS total FROM xp").one().total ?? 0;
}

export function addXp(sql: SqlStorage, row: { id: string; dayKey: string; at: number; source: string; ref?: string; label: string; xp: number }): void {
  sql.exec(
    "INSERT OR IGNORE INTO xp (id, day_key, at, source, ref, label, xp) VALUES (?, ?, ?, ?, ?, ?, ?)",
    row.id,
    row.dayKey,
    row.at,
    row.source,
    row.ref ?? null,
    row.label,
    row.xp,
  );
}

export function countXp(sql: SqlStorage, dayKey: string, source: string): number {
  return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM xp WHERE day_key = ? AND source = ?", dayKey, source).one().n;
}

export function isDayClosed(sql: SqlStorage, dayKey: string): boolean {
  return sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM day_closes WHERE day_key = ?", dayKey).one().n > 0;
}

// ---------- tool idempotency ----------

export function toolResult<T>(sql: SqlStorage, key: string): T | undefined {
  const row = sql.exec<{ result: string }>("SELECT result FROM tool_calls WHERE key = ?", key).toArray()[0];
  return row ? (JSON.parse(row.result) as T) : undefined;
}

export function saveToolResult(sql: SqlStorage, key: string, result: unknown, now: number): void {
  sql.exec("INSERT OR REPLACE INTO tool_calls (key, result, at) VALUES (?, ?, ?)", key, JSON.stringify(result), now);
}
