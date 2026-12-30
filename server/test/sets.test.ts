// Sets logged by a tap (POST /v1/sets): no model, idempotent, in order, and undoable.
import { beforeEach, describe, expect, it } from "vitest";
import type { Progress, Training } from "../../spec/api";
import { api, call, drain, reply, resetAll, setNow, textInput } from "./helpers";
import { fakeModels } from "../src/testing";

const DAY = "2026-12-14"; // Monday, a training day
const at = (time: string, day = DAY) => `${day}T${time}:00+01:00`;
let n = 0;
const id = () => `tap-${String(++n).padStart(6, "0")}`;
const tap = (exercise: string, kg: number, reps: number, over: Record<string, unknown> = {}) =>
  api<{ ok: boolean; workoutId: string | null }>("POST", "/v1/sets", { requestId: id(), at: at("17:00"), exercise, kg, reps, ...over });
const training = async () => (await api<Training>("GET", "/v1/training")).json;
const xp = async () => (await api<{ rank: { xp: number } }>("GET", "/v1/today")).json.rank.xp;

beforeEach(async () => {
  await resetAll();
  setNow(at("17:05"));
});

describe("tapped sets", () => {
  it("builds one workout from single sets, names it by the plan and never repeats a request", async () => {
    const first = await tap("shyby", 0, 10);
    expect(first.status).toBe(200);
    const again = { requestId: id(), title: "Trénink A" };
    const second = await tap("Chest Press", 70, 10, again);
    expect((await tap("Chest Press", 70, 10, again)).json).toEqual(second.json);
    await tap("Chest Press", 72.5, 8);
    const t = await training();
    expect(t.latest).toMatchObject({ id: first.json.workoutId, title: "Trénink A" });
    expect(t.latest!.exercises.map((e) => [e.name, e.sets.map((s) => [s.kg, s.reps])])).toEqual([
      ["Pull-up", [[0, 10]]],
      ["Chest Press", [[70, 10], [72.5, 8]]],
    ]);
    expect(t.log).toMatchObject({ dayKey: DAY, today: [{ name: "Pull-up" }, { name: "Chest Press", sets: [{ id: again.requestId }, { kg: 72.5 }] }], recent: [] });
    expect(await xp()).toBe(50); // one workout, however many sets
  });

  it("takes a set back, with its record, and removes an emptied workout", async () => {
    setNow(at("17:05", "2026-12-16"));
    await tap("Bench Press", 60, 10, { at: at("17:00") });
    const day = "2026-12-16";
    expect((await training()).log!.recent).toEqual([{ name: "Bench Press", dayKey: DAY, sets: [{ kg: 60, reps: 10 }] }]);
    const before = await xp(); // Monday was closed on its own by now
    await tap("Bench Press", 60, 10, { at: at("17:00", day) });
    const best = id();
    await tap("Bench Press", 70, 10, { at: at("17:03", day), requestId: best });
    expect(await xp()).toBe(before + 75);
    const undo = { requestId: id(), at: at("17:04", day), undo: best };
    expect((await api("POST", "/v1/sets", undo)).json).toMatchObject({ ok: true, workoutId: expect.any(String) });
    expect((await api("POST", "/v1/sets", undo)).status).toBe(200);
    expect(await xp()).toBe(before + 50);
    const left = (await training()).log!.today[0].sets;
    expect(left).toHaveLength(1);
    await api("POST", "/v1/sets", { requestId: id(), at: at("17:05", day), undo: left[0].id });
    expect((await training()).latest?.dayKey).toBe(DAY);
    expect(await xp()).toBe(before);
    expect((await api("POST", "/v1/sets", { requestId: id(), at: at("17:05", day), undo: "never-existed" })).json).toEqual({ ok: true, workoutId: null });
  });

  it("joins a dictated workout, leaves a walk alone and files a late set on its own day", async () => {
    fakeModels.openai.setResponses([
      call("log_workout", { title: "Kardio", exercises: [{ name: "Incline Treadmill Walk", sets: [{ kg: 0, reps: 1 }] }] }), reply("Zapsáno."),
      call("log_workout", { title: "Trénink A", exercises: [{ name: "Leg Press", sets: [{ kg: 100, reps: 10 }] }] }), reply("Zapsáno."),
    ]);
    await api("POST", "/v1/inputs", textInput("chůze"));
    await drain();
    await api("POST", "/v1/inputs", textInput("leg press 100 na 10"));
    await drain();
    await tap("Leg Press", 110, 10);
    await tap("Leg Press", 110, 8, { at: at("08:30") }); // 8:30 still belongs to Sunday
    const t = await training();
    expect(t.history.map((h) => h.title).sort()).toEqual(["Kardio", "Trénink", "Trénink A"]);
    expect(t.log!.today.find((e) => e.name === "Leg Press")!.sets).toMatchObject([{ kg: 100 }, { kg: 110, reps: 10 }]);
    expect(t.log!.recent).toMatchObject([{ name: "Leg Press", dayKey: "2026-12-13", sets: [{ kg: 110, reps: 8 }] }]);
  });

  it("refuses nonsense and a request without the token", async () => {
    for (const body of [
      {},
      { requestId: "short", at: at("17:00"), exercise: "Bench Press", kg: 60, reps: 10 },
      { requestId: id(), at: at("17:00"), exercise: "", kg: 60, reps: 10 },
      { requestId: id(), at: at("17:00"), exercise: "Bench Press", kg: -5, reps: 10 },
      { requestId: id(), at: at("17:00"), exercise: "Bench Press", kg: 60, reps: 0 },
      { requestId: id(), at: at("17:00"), exercise: "Bench Press", kg: 60, reps: 8.5 },
      { requestId: id(), at: at("17:00"), exercise: "Bench Press", kg: null, reps: 8 },
      { requestId: id(), at: at("19:00"), exercise: "Bench Press", kg: 60, reps: 8 },
      { requestId: id(), at: "včera", exercise: "Bench Press", kg: 60, reps: 8 },
    ]) expect((await api("POST", "/v1/sets", body)).status, JSON.stringify(body)).toBe(400);
    expect((await api("POST", "/v1/sets", {}, { token: null })).status).toBe(401);
    expect((await training()).latest).toBeNull();
  });

  it("shows in Progres what is really trained, pull-ups in repetitions", async () => {
    const days = ["2026-12-14", "2026-12-16", "2026-12-18"];
    setNow(at("20:00", days[2]));
    for (const [i, day] of days.entries()) {
      await tap("Pull-up", 0, 9 + i, { at: at("17:00", day) });
      await tap("Lateral Raise", 8, 12, { at: at("17:10", day) });
      if (i) await tap("Bench Press", 60 + i * 5, 10, { at: at("17:20", day) });
    }
    await tap("Leg Press", 100, 10, { at: at("17:30", days[2]) });
    const { strength, looks } = (await api<Progress>("GET", "/v1/progress")).json;
    expect(strength.map((s) => s.name)).toEqual(["Pull-up", "Bench Press", "Lateral Raise", "Leg Press"]);
    expect(strength[0]).toMatchObject({ unit: "reps", e1rm: 11, series: [9, 10, 11], changePct: 22 });
    expect(strength[1]).toMatchObject({ unit: "kg", series: [87, 93] });
    expect(looks).toEqual({ photos: [], routines: [] });
  });
});
