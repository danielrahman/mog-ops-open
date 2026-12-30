// Game and nutrition rules through the API: the 9:00 boundary, meal patches, XP caps, rank promotion, streak and
// freezes, missions, auto-close of past days, workout badges and estimated 1RM.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, DayClose, Meal, Progress, Settings, ThreadPage, Today, Training, Workout } from "../../spec/api";
import { TARGETS } from "../../spec/game";
import { fakeModels } from "../src/testing";
import { fakeTranscripts } from "../src/stt";
import { allEvents, api, call, drain, mediaId, reply, resetAll, setNow, textInput } from "./helpers";

beforeEach(() => resetAll());

type Item = { sugars?: number; freeSugars?: number; nutrients?: Meal["items"][number]["nutrients"]; name: string; portion: string; kcal: number; low: number; high: number; p: number; c: number; f: number; fiber: number; dbId?: string; tag?: string };

const item = (name: string, kcal: number, p: number, extra: Partial<Item> = {}): Item => ({
  name,
  portion: "porce",
  kcal,
  low: Math.round(kcal * 0.8),
  high: Math.round(kcal * 1.2),
  p,
  c: 10,
  f: 10,
  fiber: 2,
  ...extra,
});

async function say(at: string, text: string, responses: Parameters<typeof fakeModels.openai.setResponses>[0]) {
  setNow(at);
  fakeModels.openai.setResponses(responses);
  const res = await api("POST", "/v1/inputs", textInput(text));
  expect(res.status).toBe(202);
  await drain();
}

const logMeal = (at: string, title: string, items: Item[], extra: Record<string, unknown> = {}) =>
  say(at, title, [call("log_meal", { title, confidence: "mid", items, ...extra }), reply("Zapsáno.")]);

const logWorkout = (at: string, title: string, exercises: { name: string; sets: { kg: number; reps: number; toFailure?: boolean }[] }[]) =>
  say(at, "trénink", [call("log_workout", { title, exercises }), reply("Zapsáno.")]);

async function seedXp(xp: number) {
  await runInDurableObject(env.MOG.getByName("mog"), (_instance, state) => {
    state.storage.sql.exec("INSERT INTO xp (id, day_key, at, source, ref, label, xp) VALUES ('seed', '2026-11-01', 0, 'seed', NULL, 'Test', ?)", xp);
  });
}

describe("logical day boundary through the API", () => {
  it("puts a meal at 8:30 in the morning on the previous day, and 9:05 starts a new one", async () => {
    await logMeal("2026-12-15T08:30:00+01:00", "Noční tvaroh", [item("Tvaroh", 300, 30)]);
    const night = await api<Today>("GET", "/v1/today");
    expect(night.json.dayKey).toBe("2026-12-14");
    expect(night.json.now).toBe(night.json.now.replace(/Z$/, ""));
    expect(night.json.meals.map((m) => m.title)).toEqual(["Noční tvaroh"]);
    expect(night.json.mascot.mood).toBe("sleepy");
    setNow("2026-12-15T09:05:00+01:00");
    const morning = await api<Today>("GET", "/v1/today");
    expect(morning.json.dayKey).toBe("2026-12-15");
    expect(morning.json.meals).toEqual([]);
    // The agent may place a meal earlier: "včera v devět večer".
    await say("2026-12-15T12:00:00+01:00", "včera v devět večer jsem měl kotletu", [
      call("log_meal", { title: "Kotleta", confidence: "mid", at: "2026-12-14T21:00:00+01:00", items: [item("Kotleta", 500, 44)] }),
      reply("Zapsáno ke včerejšku."),
    ]);
    const meals = (await api<Today>("GET", "/v1/today")).json.meals;
    expect(meals).toEqual([]);
    const md = await api("GET", "/v1/export/2026-12-14");
    expect(md.text).toContain("21:00 Kotleta");
    expect(md.text).toContain("8:30 Noční tvaroh");
  });
});

describe("meal patches", () => {
  it("counts source values only for the eaten amount, including zero and partial coverage", async () => {
    const today = async () => (await api<Today>("GET", "/v1/today")).json;
    const nutrients = { source: "Kalorické tabulky", saltG: 0, sodiumMg: 0, waterG: 73.9, calciumMg: 12, pheMg: 60, monoFatG: 0.02 };
    await logMeal("2026-12-14T18:00:00+01:00", "Banán", [item("Banán", 94, 1, { c: 22, sugars: 19, freeSugars: 0, nutrients })]);
    const day = await today();
    expect(day.targets).toEqual({ kcal: 2300, p: 150, c: 260, f: 73, fiber: 30 });
    expect(day.remaining).toEqual({ kcal: 2206, p: 149 });
    expect(day.freeSugarLimits).toEqual({ ideal: 29, limit: 58 });
    expect(day.totals).toMatchObject({ kcal: 94, c: 22, sugars: 19, freeSugars: 0, nutrients: { calciumMg: 12, saltG: 0 } });
    const id = day.meals[0].id;
    const half = (await api<Meal>("PATCH", `/v1/meals/${id}`, { eatenFraction: 0.5 })).json;
    expect(half.items[0].nutrients).toEqual(nutrients);
    expect(half.totals).toMatchObject({ kcal: 47, c: 11, sugars: 9.5, freeSugars: 0, nutrients: { calciumMg: 6, waterG: 36.95, pheMg: 30, monoFatG: 0.01 } });
    await logMeal("2026-12-14T19:00:00+01:00", "Starý zápis", [item("Bez dat", 120, 10)]);
    expect((await today()).totals).toMatchObject({ sugars: 9.5, sugarsPartial: true, freeSugarsPartial: true, nutrientsPartial: expect.arrayContaining(["calciumMg"]) });
    await say("2026-12-14T19:30:00+01:00", "byl to džus", [
      call("correct_meal", { mealId: id, items: [item("Džus", 120, 0, { c: 30, sugars: 35, freeSugars: 40 })] }),
      reply("Opraveno."),
    ]);
    expect((await today()).totals).toMatchObject({ sugars: 15, freeSugars: 15 });
    expect((await today()).totals.nutrients).toBeUndefined();
    expect((await api("GET", "/v1/export/2026-12-14")).text).toContain("Cukry alespoň 15 g");
  });

  it("recalculates eaten fraction, driver choice, leftover offer and delete", async () => {
    await logMeal(
      "2026-12-14T21:00:00+01:00",
      "Kotleta a Birell",
      [
        { name: "Kotleta", dbId: "DM15", portion: "celá porce", kcal: 500, low: 380, high: 590, p: 44, c: 0, f: 36, fiber: 0 },
        { name: "Birell 0,5 l", dbId: "DM12", portion: "0,5 l", kcal: 105, low: 100, high: 110, p: 1, c: 22, f: 0, fiber: 0, tag: "drink" },
      ],
      { drivers: [{ label: "velikost Birellu", options: [{ label: "0,5 l", kcalDelta: 0, selected: true }, { label: "0,3 l", kcalDelta: -42, selected: false }] }] },
    );
    const id = (await api<Today>("GET", "/v1/today")).json.meals[0].id;
    const meal = (await api<Meal>("GET", `/v1/meals/${id}`)).json;
    expect(meal.totals).toEqual({ kcal: 605, p: 45, c: 22, f: 36, fiber: 0, range: { low: 480, high: 700 } });
    expect(meal.eatenFraction).toBe(1);
    expect(meal.leftover).toBeUndefined();
    const driver = meal.drivers[0];

    const half = await api<Meal>("PATCH", `/v1/meals/${id}`, { eatenFraction: 0.5 });
    expect(half.json.totals).toEqual({ kcal: 303, p: 23, c: 11, f: 18, fiber: 0, range: { low: 240, high: 350 } });
    expect(half.json.leftover).toEqual({ fraction: 0.5, label: "Zbytek ½", offerTomorrow: false });

    const small = await api<Meal>("PATCH", `/v1/meals/${id}`, { driverChoices: [{ driverId: driver.id, optionId: driver.options[1].id }] });
    expect(small.json.totals.kcal).toBe(282);
    expect(small.json.totals.range).toEqual({ low: 219, high: 329 });
    expect(small.json.drivers[0].options.map((o) => o.selected)).toEqual([false, true]);

    const offer = await api<Meal>("PATCH", `/v1/meals/${id}`, { leftoverOfferTomorrow: true });
    expect(offer.json.leftover?.offerTomorrow).toBe(true);

    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.totals.kcal).toBe(282);
    expect(today.json.remaining).toEqual({ kcal: TARGETS.kcal - 282, p: TARGETS.p - 23 });

    const whole = await api<Meal>("PATCH", `/v1/meals/${id}`, { eatenFraction: 1 });
    expect(whole.json.leftover).toBeUndefined();
    expect((await api<ApiError>("PATCH", `/v1/meals/${id}`, { leftoverOfferTomorrow: true })).status).toBe(409);
    expect((await api<ApiError>("PATCH", `/v1/meals/${id}`, { eatenFraction: 1.5 })).status).toBe(400);
    expect((await api<ApiError>("PATCH", `/v1/meals/${id}`, { driverChoices: [{ driverId: "d_x", optionId: "o_x" }] })).status).toBe(400);
    expect((await api<ApiError>("PATCH", `/v1/meals/${id}`, { title: "Jiné" })).status).toBe(400);
    expect((await api<ApiError>("PATCH", "/v1/meals/m_nope", { eatenFraction: 1 })).status).toBe(404);

    const deleted = await api<Meal>("PATCH", `/v1/meals/${id}`, { deleted: true });
    expect(deleted.status).toBe(200);
    expect((await api("GET", `/v1/meals/${id}`)).status).toBe(404);
    expect((await api<Today>("GET", "/v1/today")).json.meals).toEqual([]);
  });

  it("lets the agent correct and delete an earlier meal", async () => {
    await logMeal("2026-12-14T13:00:00+01:00", "Pizza", [item("Pizza", 900, 35)]);
    const id = (await api<Today>("GET", "/v1/today")).json.meals[0].id;
    await say("2026-12-14T13:30:00+01:00", "byla to jen půlka", [call("correct_meal", { mealId: id, eatenFraction: 0.5 }), reply("Opraveno.")]);
    expect((await api<Meal>("GET", `/v1/meals/${id}`)).json.totals.kcal).toBe(450);
    await say("2026-12-14T13:40:00+01:00", "smaž to", [call("correct_meal", { mealId: id, deleted: true }), reply("Smazáno.")]);
    expect((await api("GET", `/v1/meals/${id}`)).status).toBe(404);
  });
});

describe("XP, rank and promotion", () => {
  it("gives 10 XP per meal up to 4 a day", async () => {
    for (let i = 0; i < 5; i++) await logMeal(`2026-12-14T${12 + i}:00:00+01:00`, `Jídlo ${i}`, [item("Rýže", 300, 10)]);
    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.meals).toHaveLength(5);
    expect(today.json.rank.xp).toBe(40);
    expect(today.json.quests[0]).toMatchObject({ id: "q_meals", done: true, progress: 1 });
  });

  it("promotes on the meal that crosses 250 XP, with a system entry and the mascot", async () => {
    await seedXp(245);
    await logMeal("2026-12-14T13:00:00+01:00", "Kuře", [item("Kuře", 500, 45)]);
    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.rank).toMatchObject({ id: "level2", name: "Úroveň 2", xp: 255, floorXp: 250 });
    expect(today.json.mascot.mood).toBe("hyped");
    const thread = (await api<ThreadPage>("GET", "/v1/thread")).json.entries;
    expect(thread.filter((e) => e.type === "system").map((e) => (e.type === "system" ? e.text : ""))).toEqual(["Postup na úroveň 2"]);
  });

  it("promotes at day close and lists the close-time XP", async () => {
    await seedXp(200);
    // Monday 2026-12-14 is a training day (Trénink A).
    // 2 150 kcal: within 10 % of the 2 300 kcal target, so the close counts "Kalorie v cíli".
    await logMeal("2026-12-14T12:00:00+01:00", "Oběd", [item("Kuře s rýží", 1150, 80)]);
    await logMeal("2026-12-14T19:00:00+01:00", "Večeře", [item("Steak", 1000, 60)]);
    await logWorkout("2026-12-14T17:00:00+01:00", "Trénink A", [{ name: "Tlak na prsa", sets: [{ kg: 40, reps: 10 }] }]);
    setNow("2026-12-14T22:00:00+01:00");
    const before = await api<Today>("GET", "/v1/today");
    expect(before.json.rank.xp).toBe(200 + 20 + 50);
    expect(before.json.quests.map((q) => [q.id, q.done])).toEqual([
      ["q_meals", true],
      ["q_training", true],
      ["q_protein", true],
    ]);
    const close = await api<DayClose>("POST", "/v1/day/close", { requestId: "c1" });
    expect(close.json.xp).toEqual([
      { label: "Zapiš 2 jídla", xp: 20 },
      { label: "Trénink A", xp: 50 },
      { label: "Bílkoviny 130-150 g", xp: 30 },
      { label: "Kalorie v cíli", xp: 20 },
      { label: "Den uzavřen", xp: 10 },
      { label: "Řada 1 den", xp: 1 },
    ]);
    expect(close.json.xpTotal).toBe(131);
    expect(close.json.rankBefore.id).toBe("level2");
    expect(close.json.rankBefore.xp).toBe(270);
    expect(close.json.rankAfter.xp).toBe(401);
    expect(close.json.promoted).toBe(false);
    expect(close.json.streak.days).toBe(1);
    expect(close.json.order).toBe("Zítra volno od fitka.");
  });

  it("marks promoted at close when the close crosses a rank", async () => {
    // 235 + 10 for the meal = 245 before the close; the close adds 11 (day closed, streak 1).
    await seedXp(235);
    await logMeal("2026-12-15T12:00:00+01:00", "Oběd", [item("Kuře", 700, 50)]);
    setNow("2026-12-15T22:00:00+01:00");
    const close = await api<DayClose>("POST", "/v1/day/close", { requestId: "c2" });
    expect(close.json.rankBefore.id).toBe("level1");
    expect(close.json.rankAfter.id).toBe("level2");
    expect(close.json.promoted).toBe(true);
    expect(close.json.mascot.mood).toBe("hyped");
    expect(close.json.order).toContain("Zítra Trénink A.");
    expect(close.json.order).toContain("První jídlo s aspoň 40 g bílkovin.");
  });
});

describe("reopening a day through the coach", () => {
  const today = async () => (await api<Today>("GET", "/v1/today")).json;
  const close = (requestId: string) => api<DayClose>("POST", "/v1/day/close", { requestId });
  const reopen = (at: string, args: { dayKey?: string } = {}) =>
    say(at, "Otevři den, omylem sem ho zavřel", [call("reopen_day", args), reply("Hotovo.")]);

  it("undoes an empty day once, refreshes the app and rejects a delayed retry of the cancelled close", async () => {
    setNow("2026-12-21T13:12:07+01:00");
    expect((await api<Settings>("GET", "/v1/settings")).json.coachTools).toContain("reopen_day");
    const first = (await close("accident")).json;
    expect(first.xpTotal).toBe(10);
    expect((await today()).closed).toBe(true);
    const { last } = (await api<ThreadPage>("GET", "/v1/thread")).json;
    await reopen("2026-12-21T13:12:27+01:00");
    expect(await today()).toMatchObject({ dayKey: "2026-12-21", closed: false, rank: { xp: 0 } });
    expect((await today()).foodPlan).toBeDefined();
    expect((await api("GET", "/v1/export/2026-12-21")).text).toContain("**Rozepsáno.**");
    await reopen("2026-12-21T13:13:00+01:00");
    const events = await allEvents(last);
    expect(events.filter(e => e.type === "changed")).toMatchObject([{ what: ["today", "progress"] }]);
    expect(events.filter(e => e.type === "entry" && e.entry.type === "system")).toHaveLength(1);
    expect((await close("accident")).status).toBe(409);
    expect((await today()).closed).toBe(false);
    expect((await close("intentional")).json.rankAfter.xp).toBe(first.xpTotal);
  });

  it("reports the new state to the coach on a voice request and ignores its replay after a fresh close", async () => {
    setNow("2026-12-21T13:00:00+01:00");
    await close("early");
    setNow("2026-12-21T13:15:00+01:00");
    const note = mediaId();
    await api("PUT", `/v1/media/${note}`, undefined, { raw: new Uint8Array([0]), contentType: "audio/m4a" });
    fakeTranscripts.push("Otevři dnešek prosím.");
    let messages = "";
    fakeModels.openai.setResponses([
      call("reopen_day", {}),
      call("get_day", {}),
      context => {
        messages = JSON.stringify(context.messages.filter(m => m.role === "toolResult"));
        return reply("Den jsem znovu otevřel.");
      },
    ]);
    const input = textInput("", { kind: "voice", mediaIds: [note] });
    expect((await api("POST", "/v1/inputs", input)).status).toBe(202);
    await drain();
    expect(messages).toContain("Den 2026-12-21 je znovu otevřený.");
    expect(messages).toContain("Den je otevřený.");
    expect((await today()).closed).toBe(false);
    setNow("2026-12-21T16:30:00+01:00");
    await close("late");
    await api("POST", "/v1/inputs", input);
    await drain();
    expect(fakeModels.openai.state.callCount).toBe(3);
    expect((await today()).closed).toBe(true);
    fakeModels.openai.setResponses([call("reopen_day", {}), reply("Den zůstal zavřený.")]);
    await api("POST", "/v1/inputs", textInput("Otevři den", { createdAt: input.createdAt }));
    await drain();
    expect((await today()).closed).toBe(true);
  });

  it("preserves meals and workouts, rolls back a promotion and recalculates rewards after an extra meal", async () => {
    await seedXp(180);
    await logMeal("2026-12-14T12:00:00+01:00", "Kuře", [item("Kuře", 950, 75)]);
    await logWorkout("2026-12-14T17:00:00+01:00", "Trénink A", [{ name: "Bench Press", sets: [{ kg: 55, reps: 8 }] }]);
    const before = await today();
    expect((await close("early")).json.promoted).toBe(true);
    await reopen("2026-12-15T01:15:00+01:00", { dayKey: "2026-12-14" });
    const opened = await today();
    expect(opened).toMatchObject({ closed: false, meals: before.meals, totals: before.totals, workout: before.workout, rank: before.rank, streak: before.streak });
    const check = (await api<Progress>("GET", "/v1/progress")).json.checkin;
    expect(check?.detail?.todayOpen).toBe(true);
    expect(check?.daysLogged).toBe(0);
    await logMeal("2026-12-15T01:20:00+01:00", "Večeře", [item("Večeře", 1250, 65)]);
    const final = (await close("final")).json;
    expect(final.xpTotal).toBe(131);
    expect(final.streak.days).toBe(1);
    expect(final.rankAfter.xp).toBe(before.rank.xp + 10 + final.xpTotal);
    expect((await today()).meals).toHaveLength(2);
    expect((await close("same")).json).toEqual(final);
  });

  it("reopens an earlier day on request, leaves today alone and closes it again the next morning with new rewards", async () => {
    await logMeal("2026-12-14T23:00:00+01:00", "Večeře", [item("Kuře", 500, 35)]);
    setNow("2026-12-15T10:00:00+01:00");
    await today(); // closes the 14th by itself
    const status = async () => (await api("GET", "/v1/export/2026-12-14")).text;
    expect(await status()).toContain("**Uzavřeno.**");
    const { days } = (await today()).streak;
    await reopen("2026-12-15T10:06:00+01:00", { dayKey: "2026-12-14" });
    expect(await status()).toContain("**Neuzavřeno.**");
    expect(await today()).toMatchObject({ dayKey: "2026-12-15", closed: false, streak: { days } });
    await logMeal("2026-12-15T10:10:00+01:00", "Oběd", [item("Kuře", 1700, 100)], { at: "2026-12-14T14:00:00+01:00" });
    expect(await status()).toContain("**Neuzavřeno.**");
    setNow("2026-12-16T09:01:00+01:00");
    await today();
    expect(await status()).toContain("**Uzavřeno.**");
    expect(await status()).toContain("Kalorie v cíli");
    // Neither the future nor a day too far back.
    for (const dayKey of ["2026-12-17", "2026-09-01", "včera"]) {
      await reopen("2026-12-16T09:05:00+01:00", { dayKey });
      expect(await status()).toContain("**Uzavřeno.**");
    }
  });

  it("drops Sunday's summary on reopen and rebuilds it with the updated meals at the automatic close", async () => {
    const summary = async () => (await api<Progress>("GET", "/v1/progress")).json.checkin?.summary;
    await logMeal("2026-12-13T12:00:00+01:00", "Kuře", [item("Kuře", 500, 35)]);
    let updatedPrompt = "";
    fakeModels.anthropic.setResponses([
      reply("První souhrn."),
      context => {
        updatedPrompt = JSON.stringify(context.messages.at(-1)?.content);
        return reply("Nový souhrn.");
      },
    ]);
    await close("sunday-early");
    await vi.waitFor(async () => expect(await summary()).toBe("První souhrn."), { timeout: 5000 });
    await reopen("2026-12-13T14:00:00+01:00");
    expect(await summary()).toBe("");
    await logMeal("2026-12-13T20:00:00+01:00", "Večeře", [item("Rýže", 800, 30)]);
    setNow("2026-12-14T09:05:00+01:00");
    await vi.waitFor(async () => expect(await summary()).toBe("Nový souhrn."), { timeout: 5000 });
    expect(updatedPrompt).toContain("2026-12-13: 1300 kcal, 65 g bílkovin, 2 jídel.");
    expect(fakeModels.anthropic.state.callCount).toBe(2);
  });

  it("ignores an in-flight weekly answer when Sunday is reopened and closed again", async () => {
    await logMeal("2026-12-13T12:00:00+01:00", "Kuře", [item("Kuře", 500, 35)]);
    const first = Promise.withResolvers<void>();
    fakeModels.anthropic.setResponses([
      async () => {
        await first.promise;
        return reply("Zastaralý souhrn.");
      },
      reply("Aktuální souhrn."),
    ]);
    await close("sunday-first");
    try {
      await vi.waitFor(() => expect(fakeModels.anthropic.state.callCount).toBe(1), { timeout: 5000 });
      await reopen("2026-12-13T14:00:00+01:00");
      expect((await today()).closed).toBe(false);
      await close("sunday-final");
    } finally {
      first.resolve();
    }
    await vi.waitFor(async () => {
      expect((await api<Progress>("GET", "/v1/progress")).json.checkin?.summary).toBe("Aktuální souhrn.");
    }, { timeout: 5000 });
    expect(fakeModels.anthropic.state.callCount).toBe(2);
  });
});

describe("streak and freezes through the API", () => {
  it("earns a freeze in 7 days, spends it on a missed day, then breaks on a second miss", async () => {
    for (const day of ["01", "02", "03", "04", "05", "06", "07", "09"]) {
      await logMeal(`2026-12-${day}T13:00:00+01:00`, `Oběd ${day}`, [item("Kuře", 600, 40)]);
    }
    setNow("2026-12-10T12:00:00+01:00");
    const t1 = (await api<Today>("GET", "/v1/today")).json;
    expect(t1.streak.days).toBe(8);
    expect(t1.streak.freezesLeft).toBe(0);
    expect(t1.streak.week.map((d) => d.state)).toEqual(["done", "freeze", "done", "today", "future", "future", "future"]);
    // Past active days were closed automatically, so their XP is not lost.
    const auto = (await api<ThreadPage>("GET", "/v1/thread?limit=200")).json.entries.filter((e) => e.type === "system");
    expect(auto).toHaveLength(8);
    expect((await api("GET", "/v1/export/2026-12-09")).text).toContain("**Uzavřeno.**");

    await logMeal("2026-12-12T13:00:00+01:00", "Oběd 12", [item("Kuře", 600, 40)]);
    const t2 = (await api<Today>("GET", "/v1/today")).json;
    expect(t2.dayKey).toBe("2026-12-12");
    expect(t2.streak.days).toBe(0);
    expect(t2.streak.todayCounts).toBe(true);
    const close = await api<DayClose>("POST", "/v1/day/close", { requestId: "c3" });
    expect(close.json.streak.days).toBe(1);
  });
});

describe("missions on a rest day", () => {
  it("leaves the training mission out and offers nothing instead", async () => {
    // Tuesday 2026-12-15: no training in the plan.
    setNow("2026-12-15T12:00:00+01:00");
    const today = (await api<Today>("GET", "/v1/today")).json;
    expect(today.quests.map((q) => q.id)).toEqual(["q_meals", "q_protein"]);
    expect(today.workout).toBeNull();
  });

  it("shows the planned workout on a training day", async () => {
    setNow("2026-12-16T10:00:00+01:00");
    const today = (await api<Today>("GET", "/v1/today")).json;
    expect(today.workout).toEqual({ id: "plan_A", title: "Trénink A", at: "2026-12-16T16:30:00+01:00", status: "planned" });
    expect(today.quests[1]).toMatchObject({ id: "q_training", label: "Trénink A", done: false });
  });
});

describe("English exercise names", () => {
  it("reads Czech names stored before the switch in English and maps new Czech or ad-hoc names", async () => {
    // A workout stored on 7. 12. with the Czech names of that time; reading must not rewrite the row.
    const old = {
      id: "w_old",
      at: Date.parse("2026-12-07T17:00:00+01:00"),
      dayKey: "2026-12-07",
      title: "Trénink A",
      exercises: [{ name: "Horní kladka", sets: [{ kg: 45, reps: 10 }] }],
    };
    await runInDurableObject(env.MOG.getByName("mog"), (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO workouts (id, day_key, at, data, updated_at) VALUES (?, ?, ?, ?, ?)",
        old.id,
        old.dayKey,
        old.at,
        JSON.stringify(old),
        old.at,
      );
    });
    // The names the coach wrote on 14. 12.
    await logWorkout("2026-12-14T17:00:00+01:00", "Trénink A", [
      { name: "Shyby (pull-up)", sets: [{ kg: 0, reps: 9 }] },
      { name: "Horní kladka", sets: [{ kg: 47.5, reps: 10 }] },
      { name: "Bench press", sets: [{ kg: 60, reps: 9 }] },
      { name: "Břicho na GHD lavici", sets: [{ kg: 0, reps: 12 }] },
    ]);
    setNow("2026-12-14T18:00:00+01:00");
    const training = (await api<Training>("GET", "/v1/training")).json;
    expect(training.latest?.exercises.map((e) => e.name)).toEqual(["Pull-up", "Lat Pulldown", "Bench Press", "GHD Sit-up"]);
    expect(training.latest?.exercises[1].prev).toEqual({ kg: 45, reps: [10] });
    expect(training.next?.exercises.map((e) => e.name)).toEqual([
      "Lat Pulldown",
      "Incline Dumbbell Press",
      "Romanian Deadlift",
      "Shoulder Press",
      "Reverse Pec Deck",
      "Standing Calf Raise",
    ]);
    const stored = await runInDurableObject(env.MOG.getByName("mog"), (_instance, state) =>
      state.storage.sql.exec<{ data: string }>("SELECT data FROM workouts WHERE id = 'w_old'").one().data,
    );
    expect(JSON.parse(stored).exercises[0].name).toBe("Horní kladka");
  });
});

describe("the coach's line on Dnes", () => {
  it("stays empty after a plain log and speaks late at night", async () => {
    await logMeal("2026-12-14T12:00:00+01:00", "Oběd", [item("Kuře s rýží", 600, 40)]);
    const noon = (await api<Today>("GET", "/v1/today")).json;
    expect(noon.mascot.text).toBe("");
    setNow("2026-12-15T05:00:00+01:00");
    const late = (await api<Today>("GET", "/v1/today")).json;
    expect(late.dayKey).toBe("2026-12-14");
    expect(late.mascot.text).not.toBe("");
  });
});

describe("workout badges and estimated 1RM", () => {
  it("resolves the coach link to that workout with corrections, even after newer workouts", async () => {
    const log = (date: string, kg: number) => logWorkout(date + "T17:00:00+01:00", "Trénink A",
      [{ name: "Bench Press", sets: [{ kg, reps: 10 }] }]);
    await log("2026-12-07", 50);
    await log("2026-12-09", 55);
    const id = (await api<Training>("GET", "/v1/training")).json.latest!.id;
    const entries = (await api<ThreadPage>("GET", "/v1/thread")).json.entries;
    const match = entries.find(e => e.type === "report" && e.report.kind === "workout" && e.report.workoutId === id);
    expect(match).toMatchObject({ report: { chips: [{ action: { type: "open", route: `/fitko/${id}` } }] } });
    await log("2026-12-14", 60);
    await api("PATCH", `/v1/workouts/${id}`, { effort: 3 });
    const detail = await api<Workout>("GET", `/v1/workouts/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json).toMatchObject({
      id, dayKey: "2026-12-09", effort: 3,
      exercises: [{ name: "Bench Press", sets: [{ kg: 55, reps: 10 }], prev: { kg: 50, reps: [10] } }],
    });
    expect((await api("GET", "/v1/workouts/w_missing")).status).toBe(404);
  });

  it("keeps the active plan during logging and never suggests adding reps below range", async () => {
    await logWorkout("2026-12-14T17:00:00+01:00", "Trénink A", [
      { name: "Lat Pulldown", sets: [{ kg: 65, reps: 8 }, { kg: 65, reps: 6 }] },
    ]);
    const training = (await api<Training>("GET", "/v1/training")).json;
    expect(training.currentPlan?.title).toBe("Trénink A");
    expect(training.next?.exercises[0]).toMatchObject({ name: "Lat Pulldown", target: "2 × 8-12", note: expect.stringContaining("8 / 6") });
    setNow("2026-12-15T10:00:00+01:00");
    expect((await api<Training>("GET", "/v1/training")).json.currentPlan).toBeUndefined();
  });


  it("compares with the previous session and tracks e1RM", async () => {
    await logWorkout("2026-12-07T17:00:00+01:00", "Trénink A", [
      { name: "Horní kladka", sets: [{ kg: 45, reps: 10 }, { kg: 45, reps: 10 }, { kg: 45, reps: 9 }] },
      { name: "Tlak na prsa", sets: [{ kg: 30, reps: 10 }, { kg: 30, reps: 8 }] },
      { name: "Leg press", sets: [{ kg: 100, reps: 10 }, { kg: 100, reps: 10 }] },
      { name: "Upažování", sets: [{ kg: 6, reps: 12 }] },
    ]);
    await logWorkout("2026-12-14T17:00:00+01:00", "Trénink A", [
      { name: "Horní kladka", sets: [{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10 }, { kg: 47.5, reps: 9, toFailure: true }] },
      { name: "Tlak na prsa", sets: [{ kg: 30, reps: 10 }, { kg: 30, reps: 9 }] },
      { name: "Leg press", sets: [{ kg: 100, reps: 9 }, { kg: 100, reps: 10 }] },
      // Heavier, but 7 x 6 has the same estimated 1RM as 6 x 12, so this is "+1 kg", not a record.
      { name: "Upažování", sets: [{ kg: 7, reps: 6 }] },
    ]);
    setNow("2026-12-14T18:00:00+01:00");
    const training = (await api<Training>("GET", "/v1/training")).json;
    expect(training.latest?.exercises.map((e) => [e.name, e.badge?.label, e.prev])).toEqual([
      ["Lat Pulldown", "Rekord", { kg: 45, reps: [10, 10, 9] }],
      ["Chest Press", "+1 opak.", { kg: 30, reps: [10, 8] }],
      ["Leg Press", "Lehčí den", { kg: 100, reps: [10, 10] }],
      ["Lateral Raise", "+1 kg", { kg: 6, reps: [12] }],
    ]);
    expect(training.history.map((h) => h.volumeKg)).toEqual([47.5 * 30 + 30 * 19 + 100 * 19 + 42, 45 * 29 + 30 * 18 + 2000 + 72].map(Math.round));
    expect(training.next?.title).toBe("Trénink B");
    const today = (await api<Today>("GET", "/v1/today")).json;
    // Workout 50 XP twice and one record (25), plus the automatic close of 7. 12.: training mission 50, day closed 10, streak 1.
    expect(today.rank.xp).toBe(125 + 50 + 10 + 1);
    const progress = (await api<Progress>("GET", "/v1/progress")).json;
    const kladka = progress.strength.find((s) => s.name === "Lat Pulldown");
    expect(kladka).toEqual({ name: "Lat Pulldown", unit: "kg", e1rm: 65, changePct: 8, series: [60, 65] });
    expect(progress.strength.map((s) => s.name).slice(0, 3)).toEqual(["Lat Pulldown", "Chest Press", "Leg Press"]);
  });

  it("logs weight with a 7-day trend in the report", async () => {
    await say("2026-12-07T09:30:00+01:00", "80,4", [call("log_weight", { kg: 80.4 }), reply("Zapsáno.")]);
    await say("2026-12-14T09:30:00+01:00", "79,8", [call("log_weight", { kg: 79.8 }), reply("Zapsáno.")]);
    const thread = (await api<ThreadPage>("GET", "/v1/thread")).json.entries;
    const reports = thread.filter((e) => e.type === "report").map((e) => (e.type === "report" ? e.report : null));
    // The trend is a trailing 7-day average; a week apart each average holds one weigh-in.
    expect(reports.at(-1)).toEqual({ kind: "weight", kg: 79.8, trend7d: -0.6 });
    const progress = (await api<Progress>("GET", "/v1/progress")).json;
    expect(progress.weight.points).toEqual([
      { dayKey: "2026-12-07", kg: 80.4 },
      { dayKey: "2026-12-14", kg: 79.8 },
    ]);
    expect(progress.weight.latest).toBe(79.8);
  });
});

describe("weekly check-in", () => {
  it("shows logged dates, skips the unfinished day and does not echo the stats as advice", async () => {
    await logMeal("2026-12-14T18:00:00+01:00", "Test", [item("Jídlo", 500, 35)], { eatenFraction: 0.5 });
    const report = (await api<ThreadPage>("GET", "/v1/thread")).json.entries.find((e) => e.type === "report");
    expect(report).toMatchObject({ report: { eaten: { fraction: 0.5, totals: { kcal: 250, p: 18 } } } });
    const read = async () => (await api<Progress>("GET", "/v1/progress")).json.checkin;
    expect((await read())?.days?.at(-1)).toEqual({ dayKey: "2026-12-13", logged: false });
    expect((await api("POST", "/v1/day/close", { requestId: "rolling" })).status).toBe(200);
    const closed = await read();
    expect(closed).toMatchObject({ daysLogged: 1, avgKcal: 250, summary: "" });
    expect(closed?.days).toHaveLength(7);
    expect(closed?.days?.filter((d) => d.logged)).toEqual([{ dayKey: "2026-12-14", logged: true }]);
  });


  it("runs the weekly model after the Sunday close, on its own conversation, and shows the summary in progress", async () => {
    await logMeal("2026-12-12T13:00:00+01:00", "Oběd 12", [item("Kuře", 600, 40)]);
    await logMeal("2026-12-13T13:00:00+01:00", "Oběd 13", [item("Kuře", 700, 50)]);
    const summary = "Dva zapsané dny ze sedmi, bílkoviny pod cílem. Příští týden zapisuj každý den.";
    let prompt = "";
    let roles: string[] = [];
    let instructions = "";
    fakeModels.anthropic.setResponses([
      (context) => {
        const users = context.messages.filter((m) => m.role === "user");
        const content = users.at(-1)?.content;
        prompt = typeof content === "string" ? content : (content ?? []).map((c) => ("text" in c ? c.text : "")).join("");
        roles = context.messages.map((m) => m.role);
        instructions = (context.messages[0] as { sections?: Record<string, string> }).sections?.weekly ?? "";
        return reply(summary);
      },
    ]);
    setNow("2026-12-13T21:00:00+01:00");
    const close = await api<DayClose>("POST", "/v1/day/close", { requestId: "sunday" });
    expect(close.status).toBe(200);
    expect(close.json.dayKey).toBe("2026-12-13");

    let progress: Progress | undefined;
    for (let i = 0; i < 100 && progress?.checkin?.summary !== summary; i++) {
      if (i) await new Promise((r) => setTimeout(r, 50));
      progress = (await api<Progress>("GET", "/v1/progress")).json;
    }
    expect(progress?.checkin?.summary).toBe(summary);
    expect(progress?.checkin?.daysLogged).toBe(2);
    expect(fakeModels.anthropic.state.callCount).toBe(1);
    // The weekly run has its own conversation: its instructions and one prompt with the server's numbers, none of the coach chat.
    expect(roles).toEqual(["system", "user"]);
    expect(instructions).toContain("Píšeš týdenní kontrolu");
    expect(prompt).toContain("Týden 7. 12. 2026 až 13. 12. 2026.");
    expect(prompt).toContain("2026-12-12: 600 kcal, 40 g bílkovin, 1 jídel.");
    expect(prompt).toContain("Zapsané dny: 2 ze 7. Průměr 650 kcal a 45 g bílkovin");
    // Nothing from the weekly run lands in the coach thread.
    const thread = (await api<ThreadPage>("GET", "/v1/thread?limit=200")).json.entries;
    expect(thread.some((e) => e.type === "coach" && e.text === summary)).toBe(false);
  });
});
