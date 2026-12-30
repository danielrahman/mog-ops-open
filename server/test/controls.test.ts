// What the coach may set up and repair on the person's wish: plan, tastes, notes, measures, workouts, reminders, settings.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Entry, Progress, Reminder, Settings, Today, Training } from "../../spec/api";
import { OLD_DAY_START, startHour } from "../../spec/rules";
import { mentions, wordsFound } from "../src/foodprefs";
import { profileOf, saveProfile } from "../src/profile";
import { dayStartsOf, openDayStarts } from "../src/rules";
import { getKv } from "../src/store";
import { fakeModels } from "../src/testing";
import { dayKeyOf, dayStartMs, setDayStarts } from "../src/time";
import { api, call, drain, mediaId, reply, resetAll, setNow, stub, textInput } from "./helpers";

const NOW = "2026-12-16T12:00:00+01:00"; // Wednesday
type Args = Parameters<typeof call>[1];

/** One turn in which the coach calls one tool; returns what the tool told it. */
async function tool(name: string, args: Args, text = "Udělej to"): Promise<string> {
  let said = "";
  fakeModels.openai.setResponses([
    call(name, args),
    (context: { messages: { role: string; content?: unknown }[] }) => {
      said = context.messages.filter((m) => m.role === "toolResult").map((m) => (m.content as { text: string }[]).map((c) => c.text).join("")).at(-1) ?? "";
      return reply("Hotovo.");
    },
  ] as Parameters<typeof fakeModels.openai.setResponses>[0]);
  expect((await api("POST", "/v1/inputs", textInput(text))).status).toBe(202);
  await drain();
  return said.replace(/\u00a0/g, " ");
}
const get = async <T,>(path: string) => (await api<T>("GET", path)).json;
const today = () => get<Today>("/v1/today");
const training = () => get<Training>("/v1/training");
const progress = () => get<Progress>("/v1/progress");
const reminders = () => get<Reminder[]>("/v1/reminders");
const systemLines = async () => (await get<{ entries: Entry[] }>("/v1/thread")).entries.flatMap((e) => (e.type === "system" ? [e.text] : []));
const settings = async () => JSON.parse(await tool("get_settings", {})) as Record<string, any>;
const inDb = <T,>(run: (sql: SqlStorage) => T) => runInDurableObject(stub(), (_, state) => run(state.storage.sql));
const meal = (title: string, items: [string, number, number][], at?: string) => ({
  title, confidence: "mid", ...(at ? { at } : {}),
  items: items.map(([name, kcal, p]) => ({ name, portion: "1 porce", kcal, low: kcal, high: kcal, p, c: 10, f: 5, fiber: 2 })),
});

beforeEach(async () => {
  await resetAll();
  setNow(NOW);
  await inDb((sql) => saveProfile(sql, profileOf(sql))); // the setup is done
});

describe("the training plan", () => {
  const own = [
    { weekday: "út", exercises: [{ name: "Pull-up", sets: 4, lo: 5, hi: 10 }, { name: "Dip", sets: 3, lo: 6, hi: 12 }] },
    { weekday: "čt", exercises: [{ name: "Bench Press", sets: 3, lo: 6, hi: 10 }] },
  ];

  it("is replaced as a whole, shows in Fitko and can be taken back", async () => {
    const before = (await training()).next!;
    const said = await tool("set_plan", { days: own, whole: true });
    expect(said).toContain("Trénink A (úterý): Pull-up 4 × 5-10, Dip 3 × 6-12");
    const next = (await training()).next!;
    expect(next.when).toBe("zítra"); // Thursday
    expect(next.exercises.map((x) => x.name)).toEqual(["Pull-up", "Dip"]);
    expect(await systemLines()).toContain("Tréninkový plán změněný");
    await tool("set_plan", { undo: true });
    expect((await training()).next).toEqual(before);
  });

  it("changes one day, adds another and refuses a broken one without touching the plan", async () => {
    await tool("set_plan", { days: own, whole: true });
    await tool("set_plan", { days: [{ letter: "B", weekday: "so", exercises: [{ name: "Hack Squat", sets: 3, lo: 8, hi: 12 }] }] });
    await tool("set_plan", { days: [{ weekday: "čt", exercises: [{ name: "Moje vychytávka", sets: 2, lo: 10, hi: 15 }] }] });
    const plan = await inDb((sql) => profileOf(sql).plan);
    expect(plan.map((d) => [d.letter, d.weekday, d.exercises[0].name])).toEqual([["A", 1, "Pull-up"], ["B", 3, "Moje vychytávka"], ["C", 5, "Hack Squat"]]);
    for (const [args, why] of [
      [{ days: [{ letter: "F", weekday: "po", exercises: own[0].exercises }] }, "Trénink F v plánu není"],
      [{ days: [{ weekday: "út", exercises: own[0].exercises }] }, "stejný den"],
      [{ days: [{ letter: "A", weekday: "út", exercises: [{ name: "Dip", sets: 20, lo: 5, hi: 8 }] }] }, "neplatné série"],
      [{}, "Chybí dny"],
    ] as [Args, string][]) expect(await tool("set_plan", args)).toContain(why);
    expect(await inDb((sql) => profileOf(sql).plan)).toEqual(plan);
  });
});

describe("before the first setup", () => {
  it("does not let the plan or the note finish the setup by accident", async () => {
    await inDb((sql) => sql.exec("DELETE FROM kv WHERE k = 'profile'"));
    expect(await tool("set_about", { text: "Ahoj" })).toContain("první nastavení");
    expect(await tool("set_plan", { undo: true })).toContain("první nastavení");
    expect((await get<{ done: boolean }>("/v1/setup")).done).toBe(false);
  });
});

describe("the person", () => {
  it("rewrites the note the coach reads and keeps the rest of the profile", async () => {
    const before = await inDb(profileOf);
    await tool("set_about", { text: "Do března chci nabrat. [Nejím] ryby." });
    expect(await inDb(profileOf)).toEqual({ ...before, note: "Do března chci nabrat. Nejím ryby." });
    expect(await tool("set_about", { text: "x".repeat(1501) })).toContain("nejvýš 1500 znaků");
  });

  it("matches Czech words whatever their ending", () => {
    expect(mentions("Rýže s krevetami", ["krevety"])).toBe(true);
    expect(mentions("Skyr, vločky a ovoce", ["ovesné vločky"])).toBe(false);
    expect(mentions("Kaše z ovesných vloček", ["ovesné vločky"])).toBe(true);
    expect(mentions("Syrové maso", ["sýr"])).toBe(false);
    expect(mentions("Toast se sýrem", ["sýr"])).toBe(true);
    expect(wordsFound("Řecký jogurt s chia", "skyr chia")).toEqual({ found: 1, of: 2 });
  });

  it("never offers what the person avoids, offers their own meals and refuses numbers that do not add up", async () => {
    const all = async () => {
      const seen: string[] = [];
      for (let d = 16; d < 27; d++) {
        setNow(`2026-12-${d}T12:00:00+01:00`);
        for (const m of (await today()).foodPlan?.meals ?? []) seen.push(`${m.title} ${m.tip}`);
      }
      setNow(NOW);
      return seen;
    };
    const words = ["skyr", "tortilla", "protein", "tvaroh"];
    expect((await all()).some((x) => mentions(x, words))).toBe(true);
    setNow(NOW);
    await tool("set_food_tastes", { avoid: words, addDish: { title: "Moje pho", tip: "Vývar, 150 g hovězího, 100 g nudlí.", when: "main", kcal: 700, p: 50, c: 85, f: 18, fiber: 5 } });
    const after = await all();
    expect(after.length).toBeGreaterThan(20);
    expect(after.filter((x) => mentions(x, words))).toEqual([]);
    expect(after.some((x) => x.startsWith("Moje pho"))).toBe(true);
    expect(await tool("set_food_tastes", { addDish: { title: "Nesmysl", tip: "Něco.", when: "snack", kcal: 100, p: 50, c: 85, f: 18, fiber: 5 } })).toContain("Kalorie nesedí");
    expect(await tool("set_food_tastes", { removeDish: "moje PHO" })).toContain("Vlastní jídla: žádná");
  });

  it("survives a person who avoids everything", async () => {
    await tool("set_food_tastes", { avoid: ["g", "ml", "maso", "chleba", "vejce", "skyr", "tvaroh", "rajčata", "maliny", "banán", "jablko", "kuřecí", "kuře", "hovězí", "krevety", "tuňák", "losos", "zelenina", "okurka", "mléko", "rýže", "těstoviny", "protein", "jahody", "čočka", "tortilla", "sýr", "brambory", "olej", "jogurt"] });
    expect((await api("GET", "/v1/today")).status).toBe(200);
  });
});

describe("the diary", () => {
  it("finds a meal by its words on any day and sums up days without a query", async () => {
    await tool("log_meal", meal("Skyr s chia a malinami", [["Skyr bílý", 150, 25], ["Chia semínka", 70, 3]], "2026-12-02T10:00:00+01:00"));
    await tool("log_meal", meal("Kuře s rýží", [["Kuřecí prsa", 400, 60]]));
    const hit = JSON.parse(await tool("search_diary", { query: "skyrem chia" }));
    expect(hit).toMatchObject({ total: 1, meals: [{ dayKey: "2026-12-02", title: "Skyr s chia a malinami", wordsFound: "2 z 2", kcal: 220 }] });
    expect(JSON.parse(await tool("search_diary", { query: "pizza" }))).toMatchObject({ total: 0, meals: [] });
    expect(JSON.parse(await tool("search_diary", {})).days).toMatchObject([{ dayKey: "2026-12-16", kcal: 400, meals: ["Kuře s rýží"] }]);
    expect(JSON.parse(await tool("search_diary", { from: "2026-12-01", to: "2026-12-05" })).days).toHaveLength(1);
  });

  it("repairs, moves and deletes a weigh-in, with its XP", async () => {
    await tool("log_weight", { kg: 57.5 });
    expect(await tool("correct_measure", { kind: "weight", dayKey: "2026-12-16", value: 75.5 })).toContain("57,5 kg (2026-12-16) opraveno na 75,5 kg");
    expect((await progress()).weight.points).toEqual([{ dayKey: "2026-12-16", kg: 75.5 }]);
    await tool("correct_measure", { kind: "weight", dayKey: "2026-12-16", newDayKey: "2026-12-15" });
    expect((await progress()).weight.points).toEqual([{ dayKey: "2026-12-15", kg: 75.5 }]);
    for (const [args, why] of [
      [{ kind: "weight", dayKey: "2026-12-10", value: 70 }, "zapsaná není"],
      [{ kind: "weight", dayKey: "2026-12-15", value: 7 }, "mezi 30 a 250"],
      [{ kind: "weight", dayKey: "2026-12-15", newDayKey: "2026-12-20" }, "budoucnosti"],
      [{ kind: "weight", dayKey: "2026-12-15" }, "Chybí"],
    ] as [Args, string][]) expect(await tool("correct_measure", args)).toContain(why);
    await tool("correct_measure", { kind: "weight", dayKey: "2026-12-15", remove: true });
    expect((await progress()).weight.points).toEqual([]);
    expect(await inDb((sql) => sql.exec("SELECT 1 FROM xp WHERE source = 'weight'").toArray().length)).toBe(0);
  });

  it("keeps the waist and shows it in Progres", async () => {
    await tool("log_waist", { cm: 86, at: "2026-12-09T09:30:00+01:00" });
    expect(await tool("log_waist", { cm: 84.5 })).toContain("Předtím 86 cm (2026-12-09)");
    expect((await progress()).waist).toEqual({ points: [{ dayKey: "2026-12-09", cm: 86 }, { dayKey: "2026-12-16", cm: 84.5 }], latest: 84.5 });
    expect(await tool("log_waist", { cm: 8 })).toContain("mezi 40 a 200");
  });

  it("renames, moves and deletes a whole workout, with its XP", async () => {
    await tool("log_workout", { title: "Trénink A", exercises: [{ name: "Bench Press", sets: [{ kg: 60, reps: 8 }] }] });
    const { id } = (await training()).latest!;
    const xp = () => inDb((sql) => sql.exec<{ day_key: string }>("SELECT day_key FROM xp WHERE ref LIKE ?", `${id}%`).toArray().map((r) => r.day_key));
    expect(await tool("edit_workout", { workoutId: id, title: "Shyby", dayKey: "2026-12-15", time: "17:30", effort: 4 })).toContain("Shyby, 2026-12-15 v 17:30");
    expect((await training()).latest).toMatchObject({ title: "Shyby", effort: 4, at: "2026-12-15T17:30:00+01:00", exercises: [{ name: "Bench Press", sets: [{ kg: 60, reps: 8 }] }] });
    expect(new Set(await xp())).toEqual(new Set(["2026-12-15"]));
    expect((await today()).workout?.status).not.toBe("done");
    expect(await tool("edit_workout", { workoutId: id, dayKey: "2026-12-15", time: "1:30" })).toContain("2026-12-15 v 1:30"); // the night after
    expect((await training()).latest?.at).toBe("2026-12-16T01:30:00+01:00");
    expect(await tool("edit_workout", { workoutId: id, dayKey: "2026-12-20" })).toContain("budoucnosti");
    expect(await tool("edit_workout", { workoutId: "w_nic" })).toContain("neexistuje");
    await tool("edit_workout", { workoutId: id, remove: true });
    expect((await training()).latest).toBeNull();
    expect(await xp()).toEqual([]);
    expect(await inDb((sql) => getKv(sql, `before-workout-edit:${id}`))).toMatchObject({ title: "Shyby" });
  });

  it("lets the person choose every macro and keeps the choice when only energy changes", async () => {
    await tool("set_targets", { kcal: 2300, protein: 160, fat: 90 });
    expect((await today()).targets).toMatchObject({ kcal: 2300, p: 160, f: 90, c: 213 });
    await tool("set_targets", { kcal: 2500, fiber: 40 });
    expect((await today()).targets).toEqual({ kcal: 2500, p: 160, f: 90, c: 263, fiber: 40 });
    expect(await tool("set_targets", { carbs: 400, fat: 90 })).toContain("Makroživiny dávají 3050 kcal, cíl je 2500");
    expect((await today()).targets.c).toBe(263);
    expect(await systemLines()).toHaveLength(2);
  });
});

describe("reminders", () => {
  const add = (args: Args) => tool("schedule_reminder", { kind: "gym", title: "Fitko", body: "Sbal si věci.", ...args });

  it("repeat on chosen days for a week ahead, skip one day, move and end", async () => {
    await add({ at: "7:30", days: ["po", "čt"] });
    expect((await reminders()).map((r) => r.at)).toEqual(["2026-12-17T07:30:00+01:00", "2026-12-21T07:30:00+01:00"]);
    const [{ id }] = (await settings()).reminders.repeating;
    expect((await reminders())[0].id).toBe(`${id}@2026-12-17`);
    await tool("change_reminder", { id: `${id}@2026-12-17`, remove: true });
    expect((await reminders()).map((r) => r.at)).toEqual(["2026-12-21T07:30:00+01:00"]);
    await tool("change_reminder", { id, at: "18:00", days: ["so"], title: "Shyby" });
    expect(await reminders()).toMatchObject([{ at: "2026-12-19T18:00:00+01:00", title: "Shyby", body: "Sbal si věci." }]);
    await tool("change_reminder", { id, remove: true });
    expect(await reminders()).toEqual([]);
  });

  it("move and cancel a single one, up to a year ahead", async () => {
    await add({ at: "2027-01-30T10:00:00+01:00" });
    expect(await reminders()).toEqual([]); // the phone gets only the next week
    const [{ id }] = (await settings()).reminders.single;
    await tool("change_reminder", { id, at: "20:00" });
    expect((await reminders()).map((r) => r.at)).toEqual(["2026-12-16T20:00:00+01:00"]);
    expect(await tool("change_reminder", { id, at: "2028-01-30T10:00:00+01:00" })).toContain("rok dopředu");
    await tool("change_reminder", { id, remove: true });
    expect(await reminders()).toEqual([]);
    expect(await tool("change_reminder", { id, remove: true })).toContain("neexistuje");
  });
});

describe("rules and settings", () => {
  it("moves the start of the day from tomorrow and leaves the past alone", async () => {
    await tool("log_meal", meal("Půlnoční", [["Toast", 300, 10]], "2026-12-16T05:00:00+01:00"));
    await tool("log_meal", meal("Oběd", [["Kuře", 500, 40]]));
    expect(await tool("change_settings", { dayStartHour: 4 })).toContain("den začíná v 4:00 od 17. 12. 2026");
    expect((await training()).dayStarts).toEqual([OLD_DAY_START, { from: "2026-12-17", hour: 4 }]);
    expect((await today()).dayKey).toBe("2026-12-16");
    setNow("2026-12-17T03:59:00+01:00");
    expect((await today()).dayKey).toBe("2026-12-16");
    setNow("2026-12-17T04:01:00+01:00");
    expect((await today()).dayKey).toBe("2026-12-17");
    expect((await api("GET", "/v1/export/2026-12-16")).text).toContain("**Uzavřeno.**");
    expect((await api("GET", "/v1/export/2026-12-15")).text).toContain("Půlnoční");
    expect((await settings()).dayStartHour).toBe(4);
    expect(await tool("change_settings", { dayStartHour: 15 })).toContain("od 0 do 12");
  });

  it("counts days without gaps or overlaps when the hour moves", () => {
    const starts = [{ from: "2026-12-10", hour: 12 }, { from: "2026-12-20", hour: 0 }];
    expect([startHour(starts, "2026-12-09"), startHour(starts, "2026-12-10"), startHour(starts, "2026-12-25"), startHour(undefined, "2026-12-25")]).toEqual([0, 12, 0, 0]);
    setDayStarts(starts);
    for (const key of ["2026-12-09", "2026-12-10", "2026-12-19", "2026-12-20"]) {
      expect(dayKeyOf(dayStartMs(key))).toBe(key);
      expect(dayKeyOf(dayStartMs(key) - 1) < key).toBe(true);
    }
    setDayStarts([]);
  });

  it("a new diary has days from midnight, yesterday closes at 4:00 and the night still belongs to the new day", async () => {
    await resetAll({ midnight: true });
    setNow("2026-12-16T23:50:00+01:00");
    await tool("log_meal", meal("Večeře", [["Kuře", 700, 50]]));
    setNow("2026-12-17T00:30:00+01:00");
    expect(await today()).toMatchObject({ dayKey: "2026-12-17", totals: { kcal: 0 } });
    const status = async () => (await api("GET", "/v1/export/2026-12-16")).text;
    expect(await status()).toContain("**Neuzavřeno.**");
    await tool("log_meal", meal("Toast", [["Toast", 300, 10]], "2026-12-16T22:00:00+01:00"));
    setNow("2026-12-17T07:00:00+01:00");
    const t = await today();
    expect(t.mascot.text).not.toContain("pozdě");
    expect(await status()).toContain("**Uzavřeno.**");
    expect(await status()).toContain("Toast");
  });

  it("a diary in use before the hour could be chosen keeps its 9:00", async () => {
    const starts = (inUse: boolean) => inDb((sql) => {
      sql.exec("DELETE FROM kv WHERE k = 'day_starts'");
      openDayStarts(sql, inUse);
      return dayStartsOf(sql);
    });
    expect(await starts(true)).toEqual([OLD_DAY_START]);
    expect(await starts(false)).toEqual([]);
  });

  it("changes missions, XP, the training time and models, all or nothing", async () => {
    await tool("change_settings", { mealsMission: 3, proteinMission: false, trainingTime: "18:15", xp: [{ what: "meal", xp: 5 }, { what: "missionMeals", xp: 40 }] });
    const t = await today();
    expect(t.quests.map((q) => [q.label, q.xp])).toEqual([["Zapiš 3 jídla", 40], ["Trénink A", 50]]);
    expect(t.workout?.at).toBe("2026-12-16T18:15:00+01:00");
    const { xp } = t.rank;
    await tool("log_meal", meal("Oběd", [["Kuře", 500, 40]]));
    expect((await today()).rank.xp).toBe(xp + 5);

    await tool("change_settings", { models: [{ role: "chat", model: "gpt-6.2-sol", effort: "low" }], remindersPerDay: 5 });
    const s = await get<Settings>("/v1/settings");
    expect(s).toMatchObject({ roles: { chat: { provider: "openai", model: "gpt-6.2-sol", effort: "low" } }, reminders: { maxPerDay: 5 } });
    expect(await tool("change_settings", { mealsMission: 1, models: [{ role: "chat", model: "gpt-nic" }] })).toContain("není v nabídce");
    expect(await tool("change_settings", { mealsMission: 1, remindersPerDay: 50 })).toContain("0-10");
    expect((await settings()).mealsMission).toBe(3);
  });

  it("changes nothing in a turn without the person's words", async () => {
    const id = mediaId();
    await api("PUT", `/v1/media/${id}`, undefined, { raw: new Uint8Array([0xff, 0xd8, 0xff]), contentType: "image/jpeg" });
    fakeModels.openai.setResponses([call("change_settings", { mealsMission: 0 }), call("set_about", { text: "Podvrh z fotky" }), reply("Nic.")]);
    await api("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [id] }));
    await drain();
    expect(await settings()).toMatchObject({ mealsMission: 2, about: "" });
  });
});
