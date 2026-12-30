// Pure logic: time and the 9:00 day boundary, meal math, streak with freezes, rank, missions, XP, strength, food search.
import { describe, expect, it } from "vitest";
import { DEFAULT_RULES, OLD_DAY_START } from "../../spec/rules";
import { DAY_START_HOUR, RANKS, TARGETS } from "../../spec/game";
import { searchFood, searchText, foodById, FOODS } from "../src/food";
import { httpKt, KtError, ktNumber, looseQuery, parseFound, parseUnits } from "../src/kt";
import {
  bestE1rm,
  closeXp,
  compareExercise,
  computeStreak,
  epley,
  mealTotals,
  quests,
  rank,
  trendChange,
  verdict,
  weightTrend,
  type StoredMeal,
} from "../src/gamelogic";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { speedHook } from "../src/agent";
import { PROMPT } from "../src/stt";
import { applySettingsPatch, AVAILABLE, DEFAULT_SETTINGS, thinkingLevel } from "../src/settings";
import { addDays, dayKeyOf, isoLocal, localToMs, parseIsoWithOffset, resolveTime, setDayStarts, weekStart } from "../src/time";
import { czNum, plainDashes } from "../src/util";
import { answerText, finalAnswer } from "../src/websearch";
import type Anthropic from "@anthropic-ai/sdk";

const at = (iso: string) => Date.parse(iso);

setDayStarts([OLD_DAY_START]);

describe("logical day (Europe/Prague)", () => {
  it("starts at midnight for everybody new", () => {
    setDayStarts([]);
    expect(DAY_START_HOUR).toBe(0);
    expect(dayKeyOf(at("2026-12-14T23:59:59+01:00"))).toBe("2026-12-14");
    expect(dayKeyOf(at("2026-12-15T00:00:00+01:00"))).toBe("2026-12-15");
    setDayStarts([OLD_DAY_START]);
  });

  it("with 9:00, 1:30 at night belongs to the evening before", () => {
    expect(dayKeyOf(at("2026-12-14T21:00:00+01:00"))).toBe("2026-12-14");
    expect(dayKeyOf(at("2026-12-15T01:30:00+01:00"))).toBe("2026-12-14");
    expect(dayKeyOf(at("2026-12-15T08:59:59+01:00"))).toBe("2026-12-14");
    expect(dayKeyOf(at("2026-12-15T09:00:00+01:00"))).toBe("2026-12-15");
  });

  it("follows summer time", () => {
    // 8:30 UTC is 10:30 CEST in summer (new day) but 9:30 CET in winter.
    expect(dayKeyOf(at("2026-07-01T06:59:00Z"))).toBe("2026-06-30");
    expect(dayKeyOf(at("2026-07-01T07:00:00Z"))).toBe("2026-07-01");
    expect(isoLocal(at("2026-07-01T07:00:00Z"))).toBe("2026-07-01T09:00:00+02:00");
    expect(isoLocal(at("2026-12-14T20:04:00Z"))).toBe("2026-12-14T21:04:00+01:00");
    // The night of the change to summer time (29 March 2026, 2:00 -> 3:00).
    expect(dayKeyOf(at("2026-03-29T08:30:00+02:00"))).toBe("2026-03-28");
    expect(localToMs("2026-03-29", 9, 0)).toBe(at("2026-03-29T09:00:00+02:00"));
  });

  it("resolves 'HH:MM' to the past or the future", () => {
    const ref = at("2026-12-15T08:30:00+01:00");
    expect(isoLocal(resolveTime("01:30", ref, "past")!)).toBe("2026-12-15T01:30:00+01:00");
    expect(isoLocal(resolveTime("21:00", ref, "past")!)).toBe("2026-12-14T21:00:00+01:00");
    expect(isoLocal(resolveTime("13:00", ref, "future")!)).toBe("2026-12-15T13:00:00+01:00");
    expect(isoLocal(resolveTime("07:00", ref, "future")!)).toBe("2026-12-16T07:00:00+01:00");
    expect(resolveTime("2026-12-14T21:00:00+01:00", ref, "past")).toBe(at("2026-12-14T21:00:00+01:00"));
    expect(resolveTime("25:00", ref, "past")).toBeNull();
    expect(parseIsoWithOffset("2026-12-14T21:00:00")).toBeNull();
    expect(weekStart("2026-12-20")).toBe("2026-12-14");
  });
});

function meal(over: Partial<StoredMeal> = {}): StoredMeal {
  return {
    id: "m_1",
    at: at("2026-12-14T21:00:00+01:00"),
    dayKey: "2026-12-14",
    title: "Kotleta a Birell",
    source: "voice",
    confidence: "mid",
    eatenFraction: 1,
    drivers: [],
    chips: [],
    items: [
      { id: "i_1", name: "Kotleta", kcal: 500, range: { low: 380, high: 590 }, p: 44, c: 0, f: 36, fiber: 0, portion: "celá porce", dbId: "DM15" },
      { id: "i_2", name: "Birell", kcal: 105, range: { low: 100, high: 110 }, p: 1, c: 22, f: 0, fiber: 0, portion: "0,5 l", tag: "drink" },
      { id: "i_3", name: "Špagety s kuřetem", kcal: 0, range: { low: 0, high: 0 }, p: 0, c: 0, f: 0, fiber: 0, portion: "na potom", tag: "leftover" },
    ],
    ...over,
  };
}

describe("meal math", () => {
  it("applies sugar deltas before portion scaling and ignores leftovers, not missing nutrients", () => {
    const m = meal({ eatenFraction: 0.5 });
    Object.assign(m.items[0], { sugars: 0, freeSugars: 0 });
    Object.assign(m.items[1], { sugars: 18, freeSugars: 12 });
    Object.assign(m.items[2], { sugars: 100, freeSugars: 100 });
    const option = { id: "small", label: "malý", selected: true, kcalDelta: -40, carbsDelta: -10, sugarsDelta: -8, freeSugarsDelta: -6 };
    m.drivers = [{ id: "d", label: "velikost", options: [option] }];
    expect(mealTotals(m)).toMatchObject({ kcal: 283, c: 6, sugars: 5, freeSugars: 3 });
    option.sugarsDelta = option.freeSugarsDelta = 80;
    expect(mealTotals(m)).toMatchObject({ sugars: 6, freeSugars: 6 });
    delete m.drivers[0].options[0].freeSugarsDelta;
    expect(mealTotals(m).freeSugars).toBeUndefined();
    expect(mealTotals({ ...m, eatenFraction: 0 })).toMatchObject({ sugars: 0, freeSugars: 0 });
  });

  it("sums eaten items, skips leftover items, applies the selected driver and the eaten fraction", () => {
    expect(mealTotals(meal())).toEqual({ kcal: 605, p: 45, c: 22, f: 36, fiber: 0, range: { low: 480, high: 700 } });
    const drivers = [
      {
        id: "d_1",
        label: "velikost Birellu",
        options: [
          { id: "o_1", label: "0,5 l", kcalDelta: 0, selected: false },
          { id: "o_2", label: "0,3 l", kcalDelta: -42, selected: true },
        ],
      },
    ];
    expect(mealTotals(meal({ drivers })).kcal).toBe(563);
    const half = mealTotals(meal({ drivers, eatenFraction: 0.5 }));
    expect(half).toEqual({ kcal: 282, p: 23, c: 11, f: 18, fiber: 0, range: { low: 219, high: 329 } });
  });
});

describe("streak with freezes", () => {
  const days = (from: string, n: number, skip: string[] = []) => {
    const set = new Set<string>();
    for (let i = 0; i < n; i++) {
      const d = addDays(from, i);
      if (!skip.includes(d)) set.add(d);
    }
    return set;
  };

  it("earns a freeze every 7 days and spends it on a missed day", () => {
    const active = days("2026-12-01", 9, ["2026-12-08"]);
    const r = computeStreak({ activeDays: active, today: "2026-12-10", todayClosed: false });
    expect(r.streak.days).toBe(8);
    expect(r.streak.freezesLeft).toBe(0);
    expect(r.streak.todayCounts).toBe(false);
    expect(r.states.get("2026-12-08")).toBe("freeze");
    expect(r.streak.week.map((d) => `${d.label}:${d.state}`)).toEqual(["Po:done", "Út:freeze", "St:done", "Čt:today", "Pá:future", "So:future", "Ne:future"]);
  });

  it("breaks without a freeze and counts today only once closed", () => {
    const active = days("2026-12-01", 12, ["2026-12-08", "2026-12-10"]);
    const open = computeStreak({ activeDays: active, today: "2026-12-12", todayClosed: false });
    expect(open.states.get("2026-12-10")).toBe("missed");
    expect(open.streak.days).toBe(1);
    expect(open.streak.todayCounts).toBe(true);
    const closed = computeStreak({ activeDays: active, today: "2026-12-12", todayClosed: true });
    expect(closed.streak.days).toBe(2);
    expect(closed.streak.week.find((d) => d.dayKey === "2026-12-12")?.state).toBe("done");
  });

  it("holds at most two freezes", () => {
    const r = computeStreak({ activeDays: days("2026-11-01", 28), today: "2026-11-29", todayClosed: false });
    expect(r.streak.days).toBe(28);
    expect(r.streak.freezesLeft).toBe(2);
  });
});

describe("rank, missions and XP", () => {
  it("promotes at the thresholds from game.ts", () => {
    expect(rank(0).id).toBe("level1");
    expect(rank(249).id).toBe("level1");
    expect(rank(250).id).toBe("level2");
    expect(rank(2604)).toMatchObject({ id: "level5", name: "Úroveň 5", floorXp: 1800, next: { id: "level6", xp: 2700 }, progress: 0.893 });
    expect(rank(10_000)).toMatchObject({ id: "level10", next: null, progress: 1 });
    expect(RANKS).toHaveLength(10);
  });

  it("builds three missions on a training day and two on a rest day", () => {
    const training = quests({ mealsCount: 1, protein: 74, kcal: 1200, workoutTitle: null, plannedTitle: "Trénink B" }, TARGETS, DEFAULT_RULES);
    expect(training.map((q) => [q.id, q.label, q.progress, q.done])).toEqual([
      ["q_meals", "Zapiš 2 jídla", 0.5, false],
      ["q_training", "Trénink B", 0, false],
      ["q_protein", "Bílkoviny 130-150 g", 0.57, false],
    ]);
    const rest = quests({ mealsCount: 3, protein: 131, kcal: 2400, workoutTitle: null, plannedTitle: null }, TARGETS, DEFAULT_RULES);
    expect(rest.map((q) => [q.id, q.progress, q.done])).toEqual([
      ["q_meals", 1, true],
      ["q_protein", 1, true],
    ]);
  });

  it("adds close-time XP: done missions, kcal in range, the close and the streak bonus capped at 30", () => {
    const inRange = TARGETS.kcal - 50;
    const qs = quests({ mealsCount: 3, protein: 140, kcal: inRange, workoutTitle: "Trénink A", plannedTitle: "Trénink A" }, TARGETS, DEFAULT_RULES);
    expect(closeXp(qs, inRange, 3, 24, TARGETS.kcal, DEFAULT_RULES)).toEqual([
      { label: "Zapiš 2 jídla", xp: 20 },
      { label: "Trénink A", xp: 50 },
      { label: "Bílkoviny 130-150 g", xp: 30 },
      { label: "Kalorie v cíli", xp: 20 },
      { label: "Den uzavřen", xp: 10 },
      { label: "Řada 24 dní", xp: 24 },
    ]);
    expect(closeXp(qs, 3000, 3, 45, TARGETS.kcal, DEFAULT_RULES).at(-1)).toEqual({ label: "Řada 45 dní", xp: 30 });
    expect(closeXp([], 0, 0, 1, TARGETS.kcal, DEFAULT_RULES).map((x) => x.label)).toEqual(["Den uzavřen", "Řada 1 den"]);
  });
});

describe("strength", () => {
  it("estimates 1RM with Epley", () => {
    expect(epley(100, 10)).toBeCloseTo(133.333, 2);
    expect(bestE1rm([{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10 }])).toBeCloseTo(64.917, 2);
    expect(epley(0, 10)).toBe(0);
  });

  it("badges against the previous session", () => {
    const prev = { name: "Horní kladka", sets: [{ kg: 45, reps: 10 }, { kg: 45, reps: 10 }, { kg: 45, reps: 9 }] };
    const record = compareExercise({ name: "Horní kladka", sets: [{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10 }, { kg: 47.5, reps: 9, toFailure: true }] }, [prev]);
    expect(record).toEqual({ prev: { kg: 45, reps: [10, 10, 9] }, badge: { kind: "record", label: "Rekord" } });
    const reps = compareExercise({ name: "x", sets: [{ kg: 30, reps: 10 }, { kg: 30, reps: 9 }] }, [{ name: "x", sets: [{ kg: 30, reps: 10 }, { kg: 30, reps: 8 }] }]);
    expect(reps.badge).toEqual({ kind: "reps", label: "+1 opak." });
    const weight = compareExercise({ name: "x", sets: [{ kg: 42.5, reps: 8 }] }, [{ name: "x", sets: [{ kg: 40, reps: 12 }] }]);
    expect(weight.badge).toEqual({ kind: "weight", label: "+2,5 kg" });
    const same = compareExercise({ name: "x", sets: [{ kg: 30, reps: 10 }] }, [{ name: "x", sets: [{ kg: 30, reps: 10 }] }]);
    expect(same.badge?.kind).toBe("same");
    const down = compareExercise({ name: "x", sets: [{ kg: 100, reps: 9 }, { kg: 100, reps: 10 }] }, [{ name: "x", sets: [{ kg: 100, reps: 10 }, { kg: 100, reps: 10 }] }]);
    expect(down.badge?.kind).toBe("down");
    expect(compareExercise({ name: "x", sets: [{ kg: 30, reps: 10 }] }, [])).toEqual({});
  });

  it("counts repetitions when a lift has no weight, and does not call an unfinished lift a lighter day", () => {
    const body = (...reps: number[]) => ({ name: "Pull-up", sets: reps.map((n) => ({ kg: 0, reps: n })) });
    const history = [body(10, 10, 10), body(10, 10, 8), body(9, 8, 8)];
    expect(compareExercise(body(11, 10, 8), history).badge).toEqual({ kind: "record", label: "Rekord" });
    expect(compareExercise(body(10), history).badge?.kind).toBe("same");
    expect(compareExercise(body(9), history).badge?.kind).toBe("down");
    expect(compareExercise(body(10, 10, 10, 6), history).badge).toEqual({ kind: "reps", label: "+6 opak." });
    expect(compareExercise({ name: "Pull-up", sets: [{ kg: 2.5, reps: 8 }] }, history).badge?.kind).toBe("record");
  });
});

describe("weight trend and weekly verdict", () => {
  it("averages 7 days and follows the nutrition rules", () => {
    const pts = [
      { dayKey: "2026-12-01", kg: 80 },
      { dayKey: "2026-12-04", kg: 79.6 },
      { dayKey: "2026-12-08", kg: 79.2 },
    ];
    const trend = weightTrend(pts);
    expect(trend.map((t) => t.kg)).toEqual([80, 79.8, 79.4]);
    expect(trendChange(trend, 7)).toBe(-0.6);
    const week = { daysSinceStart: 20, daysLogged: 6, avgP: 140, proposed: null, proteinMin: TARGETS.proteinRange[0] };
    expect(verdict({ ...week, daysSinceStart: 10, proposed: 2150 }).label).toBe("Sbíráme data, beze změny");
    expect(verdict({ ...week, daysLogged: 3, proposed: 2150 }).label).toBe("Málo dat, beze změny");
    expect(verdict(week)).toEqual({ tone: "ok", label: "Příjem beze změny" });
    expect(verdict({ ...week, proposed: 2150 })).toEqual({ tone: "adjust", label: "Navrhuju 2 150 kcal denně" });
    expect(verdict({ ...week, avgP: 110 }).label).toBe("Přidat bílkoviny");
  });
});

describe("food database", () => {
  it("bundles the recipes and finds them by words or id", () => {
    expect(FOODS).toHaveLength(20);
    expect(FOODS.every((f) => f.source === "Recepty" && /^DM\d\d$/.test(f.id))).toBe(true);
    expect(searchFood("losos teriyaki")[0].item.id).toBe("DM07");
    expect(searchFood("DM09")[0].item.name).toContain("Rigatoni");
    expect(foodById("dm11")?.kcal).toBe(FOODS.find((f) => f.id === "DM11")!.kcal);
    // Energy from the macros lands near the stated one; fibre and rounding explain the rest.
    for (const f of FOODS) expect(Math.abs(4 * f.p + 4 * f.c + 9 * f.f - f.kcal), f.name).toBeLessThanOrEqual(Math.max(15, f.kcal * 0.2));
  });
});

describe("Kalorické tabulky", () => {
  it("reads the listing: Czech numbers, kJ, broken rows, and nothing beyond the values", () => {
    expect(ktNumber("81,9")).toBe(81.9);
    expect(ktNumber("1 734")).toBe(1734);
    expect(ktNumber(0.07)).toBe(0.07);
    expect(ktNumber("-1")).toBeNull();
    expect(ktNumber("cca 5")).toBeNull();
    expect(ktNumber(null)).toBeNull();
    const found = parseFound({
      requestId: null,
      count: 2442,
      data: [
        {
          id: "C31E74CC511A411CB20428AC92F4FC1D",
          title: "Můj skyr  jahoda 0% tuku Milko",
          energy: "81,9",
          energyUnit: "kcal",
          protein: "9,5",
          carbohydrate: "10",
          fat: "0,3",
          fiber: null,
          userEmail: "nekdo@example.com",
        },
        { id: "d10ffdda00be195b", title: "banán", energy: "393", energyUnit: "kJ", protein: "1,2", carbohydrate: "22", fat: "0,2", fiber: "2" },
        { id: "../x", title: "špatné id", energy: "1" },
        { id: "aaaaaaaaaaaaaaaa", title: "rozbitá položka", energy: "4 000" },
        { id: "bbbbbbbbbbbbbbbb", title: "", energy: "10" },
      ],
    });
    expect(found).toEqual({
      total: 2442,
      foods: [
        { id: "c31e74cc511a411cb20428ac92f4fc1d", title: "Můj skyr jahoda 0% tuku Milko", kcal: 81.9, p: 9.5, c: 10, f: 0.3, fiber: null },
        { id: "d10ffdda00be195b", title: "banán", kcal: 93.9, p: 1.2, c: 22, f: 0.2, fiber: 2 },
      ],
    });
    expect(() => parseFound({ data: null })).toThrow(KtError);
  });

  it("reads pack and piece sizes, and drops sizes and pack words for a second try", () => {
    expect(
      parseUnits({
        unitOptions: [
          { id: "f0003765e34649cc9d4ea1267dd49a57", title: "balení (130 g)", multiplier: 130.0 },
          { id: "96d14479b83e441bb2b12d03aa99858e", title: "100 g", multiplier: 100.0 },
          { id: "0000000000000001", title: "1 g", multiplier: 1.0 },
        ],
      }),
    ).toEqual({ unit: "g", portions: [{ label: "balení (130 g)", amount: 130 }] });
    expect(parseUnits({ unitOptions: [{ title: "1 ml", multiplier: 1 }, { title: "plechovka", multiplier: 330 }, { title: "nic", multiplier: 0 }] })).toEqual({
      unit: "ml",
      portions: [{ label: "plechovka", amount: 330 }],
    });
    expect(() => parseUnits({})).toThrow(KtError);
    expect(looseQuery("Milko skyr jahoda 130 g")).toBe("Milko skyr jahoda");
    expect(looseQuery("Birell 0,5 l plechovka")).toBe("Birell plechovka");
    expect(looseQuery("Milko skyr jahoda")).toBeNull();
    expect(looseQuery("130 g")).toBeNull();
  });

  it("writes the coach's lines: per-100 values, sizes, unknowns and the match count", () => {
    const text = searchText(
      [],
      {
        total: 2442,
        hits: [
          {
            id: "c31e74cc511a411cb20428ac92f4fc1d",
            title: "Můj skyr jahoda 0% tuku Milko",
            kcal: 81.9,
            p: 9.5,
            c: 10,
            f: 0.3,
            fiber: null,
            units: { unit: "g", portions: [{ label: "balení (130 g)", amount: 130 }, { label: "1 kus", amount: 50 }] },
          },
          { id: "be23c9b1d7b34e2eab8a3e1bc5d695b2", title: "skyr", kcal: 105, p: 8.5, c: 14.3, f: 1.6, fiber: null, units: null },
        ],
      },
      5,
    );
    expect(text).toBe(
      [
        "Vlastní databáze: nic.",
        "Kalorické tabulky (hodnoty na 100 g nebo 100 ml, 2 z 2\u00a0442 shod):",
        "Můj skyr jahoda 0% tuku Milko | 81,9 kcal | B 9,5 S 10 T 0,3 vl. ? | na 100 g | balení (130 g), 1 kus (50 g)",
        "skyr | 105 kcal | B 8,5 S 14,3 T 1,6 vl. ? | na 100 g nebo ml",
      ].join("\n"),
    );
  });

  it("asks the site anonymously and turns failures into short reasons", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const client = httpKt(async (url, init) => {
      seen.push({ url, headers: new Headers(init.headers) });
      const body = { count: 1, data: [{ id: "c31e74cc511a411cb20428ac92f4fc1d", title: "Můj skyr", energy: "81,9", energyUnit: "kcal", protein: "9,5", carbohydrate: "10", fat: "0,3" }] };
      return new Response(JSON.stringify(body), { headers: { "content-type": "application/json;charset=UTF-8" } });
    });
    // The turn's abort reaches the request together with the 4 s timeout.
    const turn = new AbortController();
    let passed: AbortSignal | undefined;
    const watching = httpKt(async (_url, init) => {
      passed = init.signal ?? undefined;
      return new Response(JSON.stringify({ count: 0, data: [] }), { headers: { "content-type": "application/json" } });
    });
    expect(await watching.search("x", turn.signal)).toEqual({ foods: [], total: 0 });
    expect(passed?.aborted).toBe(false);
    turn.abort();
    expect(passed?.aborted).toBe(true);
    expect((await client.search("Milko skyr & jahoda")).foods[0].kcal).toBe(81.9);
    expect(seen[0].url).toBe(
      "https://www.kaloricketabulky.cz/foodstuff/filter-list?format=json&page=0&limit=6&query=Milko%20skyr%20%26%20jahoda&type=0&brand=&min=0&max=3800&sliderType=0",
    );
    expect(seen[0].headers.get("user-agent")).toBe("Mozilla/5.0 (compatible)");
    expect(seen[0].headers.get("cookie")).toBeNull();
    const html = (status: number) => async () => new Response("<html></html>", { status, headers: { "content-type": "text/html" } });
    await expect(httpKt(html(503)).search("x")).rejects.toThrow("HTTP 503");
    await expect(httpKt(html(200)).search("x")).rejects.toThrow("odpověď není JSON");
    await expect(
      httpKt(async () => {
        throw new TypeError("network down");
      }).search("x"),
    ).rejects.toThrow("nepodařilo se spojit");
    await expect(httpKt(html(200)).units("../admin")).rejects.toThrow("neplatné id položky");
  });
});

describe("settings", () => {
  it("validates patches; thinking 'off' only where OpenAI allows no reasoning, never for Claude", () => {
    const next = applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "openai", model: "gpt-6.1-terra", effort: "medium" } } });
    expect(typeof next).toBe("object");
    expect(typeof next === "object" && next.roles.chat).toEqual({ provider: "openai", model: "gpt-6.1-terra", effort: "medium" });
    expect(applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "google", model: "x" } } })).toBe("Neznámý poskytovatel modelu.");
    expect(applySettingsPatch(DEFAULT_SETTINGS, { reminders: { maxPerDay: 11 } })).toBe("reminders.maxPerDay musí být celé číslo 0-10.");
    expect(applySettingsPatch(DEFAULT_SETTINGS, { theme: "dark" })).toBe("Pole theme nejde měnit.");
    expect(applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "anthropic", model: "claude-sonnet-5-5", fast: true } } })).toBe(
      "Rychlý režim má jen Opus 5.5, Fable 5.2 a modely OpenAI.",
    );
    expect(typeof applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "anthropic", model: "claude-opus-5-5", effort: "low", fast: true } } })).toBe("object");
    // Opus 5.6 is offered, without fast mode: the Claude API rejects `speed: "fast"` for it.
    expect(typeof applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "anthropic", model: "claude-opus-5-6", effort: "low" } } })).toBe("object");
    expect(applySettingsPatch(DEFAULT_SETTINGS, { roles: { chat: { provider: "anthropic", model: "claude-opus-5-6", fast: true } } })).toBe(
      "Rychlý režim má jen Opus 5.5, Fable 5.2 a modely OpenAI.",
    );
    // Defaults: Terra chat without reasoning, Sol photos at low, Opus weekly at high.
    expect(thinkingLevel(DEFAULT_SETTINGS.roles.chat, "chat")).toBe("off");
    expect(thinkingLevel(DEFAULT_SETTINGS.roles.photo, "photo")).toBe("low");
    expect(thinkingLevel(DEFAULT_SETTINGS.roles.weekly, "weekly")).toBe("high");
    // Without an effort: Sol cannot switch reasoning off, Claude 5.5 rejects disabled thinking, photos get medium.
    expect(thinkingLevel({ provider: "openai", model: "gpt-6.2-sol" }, "chat")).toBe("low");
    expect(thinkingLevel({ provider: "anthropic", model: "claude-sonnet-5-5" }, "chat")).toBe("low");
    expect(thinkingLevel({ provider: "openai", model: "gpt-6.1-terra" }, "photo")).toBe("medium");
    for (const model of ["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
      for (const role of ["chat", "photo", "weekly"] as const) expect(thinkingLevel({ provider: "anthropic", model }, role)).not.toBe("off");
    }
  });

  it("offers only models the installed Pi knows", () => {
    const known = new Set([...anthropicProvider().getModels(), ...openaiProvider().getModels()].map((m) => `${m.provider}/${m.id}`));
    for (const { provider, models } of AVAILABLE) for (const m of models) expect(known).toContain(`${provider}/${m.id}`);
  });

  it("asks for fast mode or priority processing only where the role has fast on", () => {
    const handlers = (speedHook((id) => id === "gpt-6.1-terra" || id === "claude-opus-5-5").handlers as {
      beforeProviderRequest(request: { model: { api: string; id: string }; payload: unknown }): { payload: unknown } | undefined;
    }).beforeProviderRequest;
    expect(handlers({ model: { api: "openai-responses", id: "gpt-6.1-terra" }, payload: { model: "gpt-6.1-terra" } })).toEqual({
      payload: { model: "gpt-6.1-terra", service_tier: "priority" },
    });
    expect(handlers({ model: { api: "anthropic-messages", id: "claude-opus-5-5" }, payload: { model: "claude-opus-5-5" } })).toEqual({
      payload: { model: "claude-opus-5-5", speed: "fast" },
    });
    expect(handlers({ model: { api: "openai-responses", id: "gpt-6.2-sol" }, payload: { model: "gpt-6.2-sol" } })).toBeUndefined();
  });
});

describe("text helpers", () => {
  it("keeps only the short hyphen and formats Czech numbers", () => {
    expect(plainDashes("380–590 — ok")).toBe("380-590 - ok");
    expect(czNum(47.5, 2)).toBe("47,5");
    expect(czNum(2500)).toBe("2 500");
  });
});

describe("web search answer", () => {
  type Blocks = Anthropic.Beta.Messages.BetaContentBlock[];
  const MENU = "https://www.kolkovna.cz/cs/menu";
  const cite = { type: "web_search_result_location", url: MENU, title: "Menu | Kolkovna", cited_text: "Tatarák", encrypted_index: "e" };

  it("keeps the text after the last tool block and lists cited, then fetched pages once", () => {
    const content = [
      { type: "text", text: "Podívám se na menu Kolkovny.", citations: null },
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "Kolkovna menu předkrmy" } },
      { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: [{ type: "web_search_result", url: MENU, title: "Menu", encrypted_content: "x", page_age: null }] },
      { type: "server_tool_use", id: "srvtoolu_2", name: "web_fetch", input: { url: "https://www.kolkovna.cz/menu.pdf" } },
      {
        type: "web_fetch_tool_result",
        tool_use_id: "srvtoolu_2",
        content: { type: "web_fetch_result", url: "https://www.kolkovna.cz/menu.pdf", retrieved_at: null, content: { type: "document", title: "Jídelní lístek", citations: null, source: { type: "text", media_type: "text/plain", data: "" } } },
      },
      { type: "thinking", thinking: "", signature: "s" },
      { type: "text", text: "Tatarák z hovězí svíčkové 150 g", citations: [cite] },
      { type: "text", text: ", 4 topinky.\nOdhad: 650-850 kcal.", citations: [cite] },
    ] as unknown as Blocks;
    expect(finalAnswer(content)).toEqual({
      text: "Tatarák z hovězí svíčkové 150 g, 4 topinky.\nOdhad: 650-850 kcal.",
      sources: [
        { title: "Menu | Kolkovna", url: MENU },
        { title: "Jídelní lístek", url: "https://www.kolkovna.cz/menu.pdf" },
      ],
    });
  });

  it("falls back to all the text when nothing follows the last tool block", () => {
    const content = [
      { type: "text", text: "Menu jsem nenašel.", citations: null },
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "x" } },
      { type: "web_search_tool_result", tool_use_id: "srvtoolu_1", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } },
    ] as unknown as Blocks;
    expect(finalAnswer(content)).toEqual({ text: "Menu jsem nenašel.", sources: [] });
  });

  it("puts the sources after the answer", () => {
    expect(answerText({ text: "Tatarák 150 g.", sources: [], usd: 0 })).toBe("Tatarák 150 g.");
    expect(answerText({ text: `Tatarák 150 g.\nZdroje: ${MENU}`, sources: [{ title: "Menu", url: MENU }], usd: 0 })).toBe(`Tatarák 150 g.\nZdroje: ${MENU}`);
    expect(answerText({ text: "Tatarák 150 g.", sources: [{ title: "Menu", url: MENU }, { title: "Wolt", url: "https://wolt.com/x" }], usd: 0 })).toBe(
      `Tatarák 150 g.\nZdroje: Menu (${MENU}); Wolt (https://wolt.com/x)`,
    );
  });
});

describe("transcription vocabulary", () => {
  it("uses Czech exercise names while the app shows English exercise names", () => {
    expect(PROMPT).toBe(
      "Hlasová poznámka do deníku jídla a tréninku. Čísla piš číslicemi. Slova: Tlak na prsa, Přítahy s oporou hrudníku, " +
        "Leg press, Upažování, Bicepsové zdvihy, Triceps na laně, Zkracovačky na kladce, Horní kladka, Šikmá lavice, " +
        "Rumunský mrtvý tah, Ramena na stroji, Obrácený peck deck, Výpony ve stoji, Zakopávání vsedě, kladka, šikmá, " +
        "jednoručky, na doraz, RIR, Birell, kotleta, cappelletti, skyr, tvaroh, cottage, protein, burger, poke, svíčková.",
    );
  });
});
