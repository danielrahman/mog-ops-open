// Live smoke test: real models (default settings) and real speech-to-text through the whole Worker and Durable Object.
// The pack photos are synthetic (test-live/labels.py); no real photo is sent.
// Opt-in and paid: `npm run test:live`. Every test starts from empty storage, so no real data is touched.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Entry, ExerciseResult, Meal, MealReport, MediaStored, Settings, ThreadPage, WorkoutReport } from "../../spec/api";
import { api, drain, mediaId, resetAll, textInput } from "../test/helpers";

const binding = (name: string): string => {
  const value: unknown = Reflect.get(env, name);
  return typeof value === "string" ? value : "";
};
const live = binding("MOG_LIVE") === "1";

beforeEach(resetAll);

async function thread(): Promise<Entry[]> {
  return (await api<ThreadPage>("GET", "/v1/thread?limit=200")).json.entries;
}

function describeTurn(label: string, entries: Entry[], ms: number): void {
  const lines = [`[live] ${label}: ${(ms / 1000).toFixed(1)} s`];
  for (const e of entries) {
    if (e.type === "user") lines.push(`  user ${e.kind} ${e.status}${e.transcript ? ` | přepis: ${e.transcript}` : ""}${e.error ? ` | chyba: ${e.error}` : ""}`);
    if (e.type === "coach") lines.push(`  kouč (${e.model}): ${e.text}`);
    if (e.type === "system") lines.push(`  systém: ${e.text}`);
    if (e.type === "report" && e.report.kind === "meal") {
      for (const i of e.report.items) lines.push(`  položka ${i.dbId ?? "-"} ${i.name} | ${i.portion} | ${i.kcal} kcal${i.tag ? ` | ${i.tag}` : ""}`);
      lines.push(`  den: ${e.report.dayTotals.kcal} kcal, B ${e.report.dayTotals.p} g, jistota ${e.report.confidence}`);
    }
    if (e.type === "report" && e.report.kind === "workout") {
      for (const ex of e.report.exercises) {
        lines.push(`  cvik ${ex.name}: ${ex.sets.map((s) => `${s.kg}×${s.reps}${s.toFailure ? " (na doraz)" : ""}${s.rir !== undefined ? ` RIR ${s.rir}` : ""}`).join(", ")}`);
      }
    }
    if (e.type === "report" && e.report.kind !== "meal" && e.report.kind !== "workout") lines.push(`  hlášení ${e.report.kind}`);
  }
  console.log(lines.join("\n"));
}

async function usage(): Promise<void> {
  const s = (await api<Settings>("GET", "/v1/settings")).json;
  console.log(`[live] odhad útraty: ${s.usage.usd.toFixed(4)} USD, ${s.usage.byProvider.map((p) => `${p.provider} ${p.messages} zpráv`).join(", ")}`);
}

function checkCoach(entries: Entry[]): void {
  const coach = entries.filter((e) => e.type === "coach");
  expect(coach.length).toBeGreaterThan(0);
  const last = coach.at(-1);
  if (last?.type !== "coach") throw new Error("Chybí odpověď kouče.");
  expect(last.streaming).toBe(false);
  expect(last.text.length).toBeGreaterThan(0);
  expect(last.text.length).toBeLessThan(700);
  expect(last.text).toMatch(/[áčďéěíňóřšťúůýž]/i);
  expect(last.text).not.toMatch(/[‒-―−]/);
}

async function putPhoto(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  const id = mediaId();
  const put = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: bytes, contentType: "image/jpeg" });
  expect(put.status).toBe(200);
  return id;
}

async function anthropicUsd(): Promise<number> {
  const settings = (await api<Settings>("GET", "/v1/settings")).json;
  return settings.usage.byProvider.find((p) => p.provider === "anthropic")?.usd ?? 0;
}

function exercise(report: WorkoutReport, name: string): ExerciseResult {
  const found = report.exercises.find((e) => e.name === name);
  if (!found) throw new Error(`Ve hlášení chybí cvik ${name}.`);
  return found;
}

function checkWorkout(entries: Entry[]): void {
  const report = entries.find((e) => e.type === "report" && e.report.kind === "workout");
  if (report?.type !== "report" || report.report.kind !== "workout") throw new Error("Chybí hlášení tréninku.");
  const kladka = exercise(report.report, "Lat Pulldown");
  expect(kladka.sets.map((s) => [s.kg, s.reps])).toEqual([
    [47.5, 11],
    [47.5, 10],
    [47.5, 9],
  ]);
  expect(kladka.sets.map((s) => s.toFailure === true)).toEqual([false, false, true]);
  const sikma = exercise(report.report, "Incline Dumbbell Press");
  expect(sikma.sets.map((s) => [s.kg, s.reps])).toEqual([
    [20, 10],
    [20, 9],
    [20, 8],
  ]);
  // Reps in reserve were not said, so none may be invented.
  expect(report.report.exercises.flatMap((e) => e.sets).every((s) => s.rir === undefined)).toBe(true);
}

describe.skipIf(!live)("live: real models", () => {
  it("logs kotleta and a large Birell from Czech text, the spaghetti stays for later", async () => {
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput("Kotleta bez přílohy a velkej Birell, špagety mám s sebou na potom"));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("jídlo textem", entries, Date.now() - started);
    await usage();

    const user = entries.find((e) => e.type === "user");
    expect(user?.type === "user" ? user.status : undefined).toBe("done");
    checkCoach(entries);
    const report = entries.find((e) => e.type === "report" && e.report.kind === "meal");
    if (report?.type !== "report" || report.report.kind !== "meal") throw new Error("Chybí hlášení jídla.");
    const meal: MealReport = report.report;
    expect(meal.items.some((i) => /kotlet/i.test(i.name))).toBe(true);
    expect(meal.items.some((i) => /birell/i.test(i.name))).toBe(true);
    // The spaghetti is for later: absent, or a zero leftover line.
    for (const item of meal.items) {
      if (/špaget/i.test(item.name)) expect(item.kcal).toBe(0);
    }
    const stored = (await api<Meal>("GET", `/v1/meals/${meal.mealId}`)).json;
    expect(stored.totals.kcal).toBeGreaterThanOrEqual(450);
    expect(stored.totals.kcal).toBeLessThanOrEqual(800);
  });

  it("looks a restaurant dish up on the web before it logs it", async () => {
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput("Byl jsem v Kolkovně a jako předkrm jsem si dal tatarák s topinkami"));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("jídlo z podniku s hledáním na webu", entries, Date.now() - started);
    await usage();
    checkCoach(entries);
    const report = entries.find((e) => e.type === "report" && e.report.kind === "meal");
    if (report?.type !== "report" || report.report.kind !== "meal") throw new Error("Chybí hlášení jídla.");
    for (const item of report.report.items) console.log(`[live] poznámka ${item.name}: ${item.note ?? "-"}`);
    const stored = (await api<Meal>("GET", `/v1/meals/${report.report.mealId}`)).json;
    expect(stored.totals.kcal).toBeGreaterThanOrEqual(250);
    expect(stored.totals.kcal).toBeLessThanOrEqual(1300);
    // The coach runs on OpenAI by default, so Anthropic spend here is the web lookup: at least one 0.01 USD search.
    const settings = (await api<Settings>("GET", "/v1/settings")).json;
    expect(settings.usage.byProvider.find((p) => p.provider === "anthropic")?.usd ?? 0).toBeGreaterThan(0.01);
  });

  it.skipIf(binding("LIVE_LABEL_SMALL_B64") === "")("reads a small nutrition table at full resolution before it logs the cup", async () => {
    const id = await putPhoto(binding("LIVE_LABEL_SMALL_B64"));
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput("Snědl jsem celý kelímek", { kind: "photo", mediaIds: [id] }));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("balený výrobek z fotky, drobná tabulka", entries, Date.now() - started);
    await usage();
    console.log(`[live] Anthropic (read_photo, search_web): ${(await anthropicUsd()).toFixed(4)} USD`);
    checkCoach(entries);
    const report = entries.find((e) => e.type === "report" && e.report.kind === "meal");
    if (report?.type !== "report" || report.report.kind !== "meal") throw new Error("Chybí hlášení jídla.");
    for (const item of report.report.items) console.log(`[live] poznámka ${item.name}: ${item.note ?? "-"}`);
    const stored = (await api<Meal>("GET", `/v1/meals/${report.report.mealId}`)).json;
    // The made-up cup: 140 g at 89 kcal and 10,1 g protein per 100 g, so 125 kcal and 14,1 g protein.
    expect(stored.totals.kcal).toBeGreaterThanOrEqual(118);
    expect(stored.totals.kcal).toBeLessThanOrEqual(132);
    expect(stored.totals.p).toBeGreaterThanOrEqual(13);
    expect(stored.totals.p).toBeLessThanOrEqual(15.5);
  });

  it.skipIf(binding("LIVE_LABEL_CUT_B64") === "")("finds a packaged product in Kalorické tabulky when its table is cut off", async () => {
    const id = await putPhoto(binding("LIVE_LABEL_CUT_B64"));
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput("Kupuju dva tyhle. Kolik mají kalorií a bílkovin?", { kind: "photo", mediaIds: [id] }));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("balený výrobek z fotky, useknutá tabulka", entries, Date.now() - started);
    await usage();
    const usd = await anthropicUsd();
    console.log(`[live] Anthropic (read_photo, search_web): ${usd.toFixed(4)} USD`);
    checkCoach(entries);
    const last = entries.filter((e) => e.type === "coach").at(-1);
    const said = last?.type === "coach" ? last.text : "";
    expect(said).toMatch(/\d+\s*kcal/);
    expect(said).not.toMatch(/pošli.{0,40}fotk/i);
    // Kalorické tabulky list the cup at 92,4 kcal and 9,6 g protein per 100 g (14. 12. 2026): 120 kcal a cup, 240 for two.
    const kcal = [...said.matchAll(/(\d+(?:,\d+)?)\s*kcal/g)].map((m) => Number(m[1].replace(",", ".")));
    expect(kcal.some((n) => (n >= 110 && n <= 130) || (n >= 220 && n <= 260))).toBe(true);
    // The database is free. A web lookup costs well over 0,1 USD; a full-resolution read about 0,03 USD.
    expect(usd).toBeLessThan(0.1);
  });

  it("logs the workout transcript with the right sets", async () => {
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput(binding("LIVE_WORKOUT_TEXT")));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("trénink textem", entries, Date.now() - started);
    await usage();
    checkCoach(entries);
    checkWorkout(entries);
  });

  it("keeps one conversation going on Opus 5.6 after a model switch and a new memory", async () => {
    const say = async (text: string): Promise<Entry[]> => {
      const before = (await thread()).length;
      const started = Date.now();
      expect((await api("POST", "/v1/inputs", textInput(text))).status).toBe(202);
      await drain();
      const added = (await thread()).slice(before);
      describeTurn(`„${text}“`, added, Date.now() - started);
      const user = added.find((e) => e.type === "user");
      expect(user?.type === "user" ? user.status : undefined).toBe("done");
      checkCoach(added);
      return added;
    };
    const by = (entries: Entry[]) => entries.filter((e) => e.type === "coach").map((e) => (e.type === "coach" ? e.model : ""));
    await say("Ahoj, dneska jdu do fitka až večer.");
    // Effort high, so the replayed history surely holds thinking blocks: Opus 5.6 rejects them after an edited history.
    const roles = { chat: { provider: "anthropic", model: "claude-opus-5-6", effort: "high" } };
    expect((await api("PATCH", "/v1/settings", { roles })).status).toBe(200);
    const remembered = await say("Zapamatuj si, že nejím houby.");
    expect(new Set(by(remembered))).toEqual(new Set(["claude-opus-5-6"]));
    expect((await api<Settings>("GET", "/v1/settings")).json.memory.some((m) => /hub|houb/i.test(m.text))).toBe(true);
    const logged = await say(binding("LIVE_WORKOUT_TEXT"));
    checkWorkout(logged);
    const asked = await say("Kdy jdu dneska do fitka a co nejím?");
    const last = asked.filter((e) => e.type === "coach").at(-1);
    expect(last?.type === "coach" ? last.text : "").toMatch(/hub|houb/i);
    // Back on the default model, over the history Opus wrote.
    expect((await api("PATCH", "/v1/settings", { roles: { chat: { provider: "openai", model: "gpt-6.1-terra", fast: true } } })).status).toBe(200);
    expect(new Set(by(await say("Díky, to je všechno.")))).toEqual(new Set(["gpt-6.1-terra"]));
    await usage();
  });

  it.skipIf(binding("LIVE_VOICE_M4A_B64") === "")("logs the same workout from a synthesized Czech voice message", async () => {
    const audio = Uint8Array.from(atob(binding("LIVE_VOICE_M4A_B64")), (ch) => ch.charCodeAt(0));
    const id = mediaId();
    const put = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: audio, contentType: "audio/m4a" });
    expect(put.status).toBe(200);
    const started = Date.now();
    const res = await api("POST", "/v1/inputs", textInput("", { kind: "voice", text: undefined, mediaIds: [id], durationMs: 7000 }));
    expect(res.status).toBe(202);
    await drain();
    const entries = await thread();
    describeTurn("trénink hlasovkou", entries, Date.now() - started);
    await usage();
    const user = entries.find((e) => e.type === "user");
    expect(user?.type === "user" ? user.transcript : undefined).toBeTruthy();
    checkCoach(entries);
    checkWorkout(entries);
  });
});
