// The daily target: the first estimate, what the diary says about it, and who may change it.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Entry, Progress, Today } from "../../spec/api";
import { bmi, kcalFloor, restKcal, safeGoal, startTargets, targetAdvice, targetsFrom, type Body, type Goal } from "../../spec/targets";
import { putMeal, setKv } from "../src/store";
import { saveTargets } from "../src/profile";
import { fakeModels } from "../src/testing";
import { addDays } from "../src/time";
import { api, call, drain, reply, resetAll, setNow, stub, textInput } from "./helpers";

const TODAY = "2026-12-29";
const body: Body = { kg: 80, cm: 180, birthYear: 1996, sex: "m", activity: "mid" };

/** `n` days before today: eaten kcal every day, a weigh-in every `every` days along a line, with a little water noise. */
function diary({ eaten, perWeek, n = 21, every = 1, noise = 0.2 }: { eaten: number; perWeek: number; n?: number; every?: number; noise?: number }) {
  const keys = Array.from({ length: n + 1 }, (_, i) => addDays(TODAY, i - n));
  return {
    days: keys.slice(0, -1).map((dayKey) => ({ dayKey, kcal: eaten })),
    weights: keys.map((dayKey, i) => ({ dayKey, kg: 80 + (perWeek / 7) * i + (i % 2 ? noise : -noise) })).filter((_, i) => i % every === 0),
  };
}
const advise = (d: ReturnType<typeof diary>, over: Partial<{ goal: Goal; kcal: number; floor: number; decided: string | null }> = {}) =>
  targetAdvice({ today: TODAY, goal: "cut", kcal: 2300, floor: 1500, decided: null, ...d, ...over });

describe("the first estimate", () => {
  it("follows Mifflin and St Jeor, activity and the goal", () => {
    expect(restKcal(body, 2026)).toBe(10 * 80 + 6.25 * 180 - 150 + 5);
    expect(startTargets(body, "keep", 2026).kcal).toBe(2750); // 1780 * 1.55
    expect(startTargets(body, "cut", 2026).kcal).toBe(2350);
    expect(startTargets(body, "gain", 2026).kcal).toBe(2950);
    expect(startTargets({ ...body, sex: "f" }, "keep", 2026).kcal).toBeLessThan(startTargets({ ...body, sex: "x" }, "keep", 2026).kcal);
  });

  it("never goes under energy at rest and does not slim down somebody slim or young", () => {
    const small: Body = { kg: 62, cm: 160, birthYear: 1960, sex: "f", activity: "low" };
    expect(startTargets(small, "cut", 2026).kcal).toBeGreaterThanOrEqual(kcalFloor(small, 2026));
    expect(kcalFloor(small, 2026)).toBe(1200);
    const slim = { ...body, kg: 60 };
    expect(bmi(60, 180)).toBeLessThan(20);
    expect(safeGoal("cut", slim, 2026)).toEqual({ goal: "keep", why: "slim" });
    expect(startTargets(slim, "cut", 2026)).toEqual(startTargets(slim, "keep", 2026));
    expect(safeGoal("cut", { ...body, birthYear: 2010 }, 2026).why).toBe("young");
    expect(safeGoal("gain", slim, 2026).goal).toBe("gain");
    // Protein does not grow with body fat.
    expect(startTargets({ ...body, kg: 140 }, "cut", 2026).p).toBe(startTargets({ ...body, kg: 100 }, "cut", 2026).p);
  });
});

describe("the correction from the diary", () => {
  it("measures the energy used from food and the weight line", () => {
    const steady = advise(diary({ eaten: 2700, perWeek: 0 }), { goal: "keep", kcal: 2700 });
    expect(steady.state).toBe("hold");
    expect((steady.used!.low + steady.used!.high) / 2).toBeGreaterThan(2600);
    expect((steady.used!.low + steady.used!.high) / 2).toBeLessThan(2800);
    // Half a kilo a week is about 550 kcal a day.
    const losing = advise(diary({ eaten: 2200, perWeek: -0.5 }));
    expect((losing.used!.low + losing.used!.high) / 2).toBeGreaterThan(2650);
    expect(losing).toMatchObject({ state: "hold", perWeek: -0.5, kcal: null });
  });

  it("moves at most 200 kcal at once and says why", () => {
    const stuck = advise(diary({ eaten: 2300, perWeek: 0 }));
    expect(stuck).toMatchObject({ state: "change", kcal: 2100 });
    expect(stuck.reason).toContain("Na pomalé hubnutí navrhuju 2 100 místo 2 300 kcal.");
    expect(advise(diary({ eaten: 2300, perWeek: -1.2 }))).toMatchObject({ state: "change", kcal: 2500 });
    expect(advise(diary({ eaten: 2300, perWeek: 0 }), { floor: 2200 }).kcal).toBe(2200);
    expect(advise(diary({ eaten: 2300, perWeek: 0 }), { floor: 2300 }).state).toBe("hold");
  });

  it("blames the plate, not the target, when somebody eats over it", () => {
    const over = advise(diary({ eaten: 2700, perWeek: 0 }));
    expect(over).toMatchObject({ state: "hold", kcal: null });
    expect(over.reason).toContain("o 400 kcal víc");
  });

  it("waits for enough weigh-ins, food and time, and for the scales to calm down", () => {
    const d = diary({ eaten: 2300, perWeek: 0 });
    const waits = (x: Partial<typeof d>, text: string) => {
      const a = advise({ ...d, ...x });
      expect([a.state, a.kcal, a.used]).toEqual(["waiting", null, null]);
      expect(a.reason).toContain(text);
    };
    waits({ weights: [] }, "zatím 0");
    waits({ weights: d.weights.slice(-5) }, "zatím 5");
    waits({ weights: d.weights.slice(-10) }, "14 dní mezi prvním a posledním (zatím 9)");
    waits({ weights: d.weights.slice(0, -6) }, "čerstvé vážení");
    waits({ days: d.days.slice(0, 8) }, "zapsané jídlo aspoň v 15 dnech z 21 (zatím 8)");
    waits({ days: d.days.map((x, i) => (i % 2 ? { ...x, kcal: 400 } : x)) }, "zapsané jídlo");
    waits(diary({ eaten: 2300, perWeek: 0, noise: 2.5, every: 3 }), "skáče");
  });

  it("proposes at most once a week", () => {
    const d = diary({ eaten: 2300, perWeek: 0 });
    expect(advise(d, { decided: addDays(TODAY, -6) }).state).toBe("hold");
    expect(advise(d, { decided: addDays(TODAY, -7) }).state).toBe("change");
  });
});

describe("changing the target", () => {
  beforeEach(async () => {
    await resetAll();
    setNow(`${TODAY}T12:00:00+01:00`);
    await runInDurableObject(stub(), (_, { storage: { sql } }) => {
      saveTargets(sql, "cut", targetsFrom(2300, 150));
      const d = diary({ eaten: 2300, perWeek: 0 });
      for (const { dayKey, kcal } of d.days) {
        const at = Date.parse(`${dayKey}T12:00:00+01:00`);
        putMeal(sql, {
          id: `m_${dayKey}`, dayKey, at, title: "Test", source: "text", confidence: "mid", eatenFraction: 1, drivers: [], chips: [],
          items: [{ id: "i", name: "Test", portion: "1", kcal, range: { low: kcal, high: kcal }, p: 150, c: 233, f: 80, fiber: 20 }],
        }, at, false);
      }
      for (const { dayKey, kg } of d.weights) sql.exec("INSERT INTO weights (id, day_key, at, kg) VALUES (?, ?, ?, ?)", `wt_${dayKey}`, dayKey, Date.parse(`${dayKey}T10:00:00+01:00`), kg);
    });
    await api("GET", "/v1/today"); // closes the past days
  });
  const progress = async () => (await api<Progress>("GET", "/v1/progress")).json;
  const today = async () => (await api<Today>("GET", "/v1/today")).json;
  const lines = async () => (await api<{ entries: Entry[] }>("GET", "/v1/thread")).json.entries.flatMap((e) => (e.type === "system" ? [e.text.replace(/\u00a0/g, " ")] : []));
  const say = async (text: string, ...responses: Parameters<typeof fakeModels.openai.setResponses>[0]) => {
    fakeModels.openai.setResponses(responses);
    expect((await api("POST", "/v1/inputs", textInput(text))).status).toBe(202);
    await drain();
  };

  it("is proposed on Progres and taken or kept by a button", async () => {
    const before = await progress();
    expect(before.targets).toMatchObject({ goal: "cut", now: { kcal: 2300, p: 150 }, advice: { state: "change", kcal: 2100 } });
    expect(before.checkin?.verdict).toEqual({ tone: "adjust", label: "Navrhuju 2 100 kcal denně" });

    const kept = await api<Progress>("PATCH", "/v1/targets", { kcal: 2300 });
    expect(kept.json.targets).toMatchObject({ now: { kcal: 2300 }, advice: { state: "hold" } });
    expect((await lines()).join()).not.toContain("Denní cíl");

    const taken = await api<Progress>("PATCH", "/v1/targets", { kcal: 2100 });
    expect(taken.json.targets).toMatchObject({ now: { kcal: 2100, p: 150 }, advice: { state: "hold", kcal: null } });
    expect(await today()).toMatchObject({ targets: { kcal: 2100, p: 150 }, remaining: { kcal: 2100 } });
    expect(await lines()).toContain("Denní cíl 2 100 kcal a 150 g bílkovin (předtím 2 300 kcal a 150 g)");
  });

  it("refuses nonsense, too little food and a missing token", async () => {
    for (const bad of [{}, { kcal: "2100" }, { kcal: 900 }, { kcal: 1400 }, { kcal: 2100.5 }, { p: 5 }, { goal: "bulk" }]) {
      expect((await api("PATCH", "/v1/targets", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await api("PATCH", "/v1/targets", { kcal: 2100 }, { token: null })).status).toBe(401);
    expect((await today()).targets.kcal).toBe(2300);
  });

  it("is offered by the coach once a week and changed after the person agrees", async () => {
    const seen: string[] = [];
    const listen = (text: string) => (context: unknown) => {
      const { messages } = context as { messages: { role: string }[] };
      seen.push(JSON.stringify(messages.filter((m) => m.role === "user").at(-1)));
      return reply(text);
    };
    await say("Ahoj", listen("Ahoj. Dáme 2 100 kcal?"));
    expect(seen[0]).toContain("Návrh nového denního cíle");
    await say("Jo", call("set_targets", { kcal: 2100 }), listen("Od dneška 2 100 kcal."));
    expect(seen[1]).not.toContain("Návrh nového denního cíle");
    expect((await today()).targets.kcal).toBe(2100);
    expect(await lines()).toContain("Denní cíl 2 100 kcal a 150 g bílkovin (předtím 2 300 kcal a 150 g)");
  });

  it("lets the person dictate a target and reads the reasons without changing anything", async () => {
    let told = "";
    const last = (text: string) => (context: unknown) => {
      told = JSON.stringify((context as { messages: unknown[] }).messages.at(-1));
      return reply(text);
    };
    await say("Proč mám 2300?", call("get_targets", {}), last("Protože."));
    expect(told).toContain("Za 21 dní jíš průměrně 2 300 kcal");
    expect((await today()).targets.kcal).toBe(2300);
    await say("Dej mi 2500 a 160 bílkovin, chci držet.", call("set_targets", { kcal: 2500, protein: 160, goal: "keep" }), reply("Hotovo."));
    expect((await progress()).targets).toMatchObject({ goal: "keep", now: { kcal: 2500, p: 160 } });
    await say("Dej mi 1000.", call("set_targets", { kcal: 1000 }), last("To ne."));
    expect(told).toContain("Nic se nezměnilo");
    expect((await today()).targets.kcal).toBe(2500);
  });
});
