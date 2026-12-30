import { runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import type { Progress } from "../../spec/api";
import { TARGETS } from "../../spec/game";
import { putMeal, putWorkout } from "../src/store";
import { api, resetAll, setNow, stub } from "./helpers";

beforeEach(() => resetAll());

async function read() {
  const res = await api<Progress>("GET", "/v1/progress");
  expect(res.status).toBe(200);
  return res.json.checkin;
}

function meal(sql: SqlStorage, dayKey: string, id: string, fraction = 1, deleted = false) {
  const at = Date.parse(`${dayKey}T12:00:00+01:00`);
  putMeal(sql, {
    id, dayKey, at, title: "Test", source: "text", confidence: "mid", eatenFraction: fraction, drivers: [], chips: [],
    items: [{ id, name: "Test", portion: "1", kcal: 2200, range: { low: 2100, high: 2300 },
      p: 150, c: 233, f: 80, fiber: 20, sugars: 8, freeSugars: 0 }],
  }, at, deleted);
}

function workout(sql: SqlStorage, dayKey: string, id: string) {
  const at = Date.parse(`${dayKey}T17:00:00+01:00`);
  putWorkout(sql, { id, dayKey, at, title: "Test", exercises: [] }, at);
}

it("keeps seven logical dates through the 9:00 boundary and counts eaten portions and individual sessions", async () => {
  setNow("2026-12-17T08:30:00+01:00");
  await runInDurableObject(stub(), (_, state) => {
    const sql = state.storage.sql;
    meal(sql, "2026-12-08", "outside");
    meal(sql, "2026-12-09", "half", 0.5);
    meal(sql, "2026-12-09", "deleted", 1, true);
    workout(sql, "2026-12-15", "w1");
    workout(sql, "2026-12-15", "w2");
    meal(sql, "2026-12-16", "today");
  });
  const before = await read();
  expect(before).toMatchObject({ daysLogged: 1, avgKcal: 1100, avgP: 75 });
  expect(before?.detail).toMatchObject({ todayOpen: true, workoutTarget: 3, targets: { p: TARGETS.p } });
  const days = before!.detail!.days;
  expect(days).toHaveLength(7);
  expect(days[0]).toMatchObject({
    dayKey: "2026-12-09", status: "closed", workouts: 0, kcalInRange: false,
    totals: { kcal: 1100, p: 75, c: 116.5, f: 40, fiber: 10, sugars: 4, freeSugars: 0 },
  });
  expect(days[1]).toMatchObject({ status: "missing", totals: null, workouts: null, kcalInRange: null });
  expect(days[6]).toMatchObject({ dayKey: "2026-12-15", status: "closed", totals: null, workouts: 2 });
  setNow("2026-12-17T09:05:00+01:00");
  const after = await read();
  expect(after).toMatchObject({ daysLogged: 1, avgKcal: 2200, avgP: 150 });
  expect(after?.detail?.days.at(-1)).toMatchObject({ dayKey: "2026-12-16", status: "closed", kcalInRange: true });
});

it("shows a late open record without including it in closed-day results and includes today once closed", async () => {
  setNow("2026-12-16T18:00:00+01:00");
  expect(await read()).toBeNull(); // auto-close already checked today
  await runInDurableObject(stub(), (_, state) => {
    meal(state.storage.sql, "2026-12-15", "late");
    workout(state.storage.sql, "2026-12-15", "late-workout");
    meal(state.storage.sql, "2026-12-16", "today", 0.5);
  });
  const open = await read();
  expect(open?.daysLogged).toBe(0);
  expect(open?.detail?.days.at(-1)).toMatchObject({ status: "open", workouts: 1, totals: { kcal: 2200 } });
  expect((await api("POST", "/v1/day/close", { requestId: "test-close" })).status).toBe(200);
  const after = await read();
  expect(after).toMatchObject({ daysLogged: 1, avgKcal: 1100, avgP: 75, detail: { todayOpen: false } });
  expect(after?.days?.filter(d => d.logged)).toEqual([{ dayKey: "2026-12-16", logged: true }]);
});
