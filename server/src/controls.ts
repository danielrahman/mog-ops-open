// What the coach may set up or repair on the person's wish: the training plan, reminders, food tastes, notes about the
// person, measures, whole workouts, the game's rules and app settings. mog.ts runs every change here once per tool call
// and only in a turn the person wrote or dictated.
import { defineTool, type Extension } from "@earendil-works/pi-durable";
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { DEFAULT_XP, type XpKey } from "../../spec/rules";
import type { ToolOutcome } from "./agent";
import { foodPrefsOf, mentions, saveFoodPrefs, wordsFound, type OwnDish } from "./foodprefs";
import { mealTotals } from "./gamelogic";
import { planText } from "./plan";
import { NOTE_MAX, planFromBody, profileOf, saveProfile, setupDone } from "./profile";
import { countOn, daysText, REMINDER_KINDS, repeatingReminders, singleReminders } from "./reminders";
import { dayStartsOf, rulesOf, saveDayStart, saveRules } from "./rules";
import { AVAILABLE, MODEL_ROLES, type StoredSettings } from "./settings";
import { getKv, getWorkout, mealsBetween, putWorkout, setKv, type StoredWorkout } from "./store";
import { addDays, calendarDate, czechDate, dayEndMs, dayKeyOf, dayStartHour, dayStartMs, hhmm, localToMs, resolveTime, weekdayIndex } from "./time";
import { clamp, czNum, newId, normalizeText, plainDashes, round } from "./util";

const STRICT = { type: "json_schema", strict: "prefer" } as const;

export type Part = "today" | "training" | "progress" | "settings" | "reminders";
/** What a change did: the text for the coach, what the app reloads and an optional line in the conversation. */
export type Control = { text: string; changed: Part[]; line?: string; workoutId?: string } | { error: string };
export interface Ctx {
  sql: SqlStorage;
  now: number;
  refMs: number; // when the person sent the message
  settings: StoredSettings;
  /** Applies a settings patch; the Czech reason when it is refused. */
  patchSettings(patch: unknown): string | null;
}

export interface ControlHost {
  control(key: string, run: (c: Ctx) => Control): Promise<ToolOutcome>;
  look(run: (c: Ctx) => string): Promise<ToolOutcome>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === "string" && DATE.test(v) && addDays(v, 0) === v;
const clean = (v: unknown, max: number): string => plainDashes(String(v ?? "")).replace(/\s+/g, " ").trim().slice(0, max);

// ---------- the training plan ----------

type PlanArgs = {
  days?: { letter?: string | null; weekday: (typeof DAYS)[number]; exercises: { name: string; sets: number; lo: number; hi: number }[] }[] | null;
  whole?: boolean | null;
  undo?: boolean | null;
};
const DAYS = ["po", "út", "st", "čt", "pá", "so", "ne"] as const;
const PLAN_BEFORE = "plan_before";

const NO_SETUP = { error: "Nejdřív je potřeba dokončit první nastavení aplikace." };

export function setPlan({ sql }: Ctx, args: PlanArgs): Control {
  if (!setupDone(sql)) return NO_SETUP;
  const profile = profileOf(sql);
  const now = profile.plan;
  let wanted: unknown[];
  if (args.undo) {
    const before = getKv<unknown[]>(sql, PLAN_BEFORE);
    if (!before) return { error: "Žádný dřívější plán uložený není." };
    wanted = before;
  } else {
    if (!args.days?.length) return { error: "Chybí dny plánu." };
    const days = args.days.map((d) => ({ letter: d.letter?.toUpperCase(), weekday: DAYS.indexOf(d.weekday), exercises: d.exercises }));
    const known = new Set<string>(now.map((d) => d.letter));
    const odd = days.find((d) => d.letter && !known.has(d.letter));
    if (!args.whole && odd) return { error: `Trénink ${odd.letter} v plánu není. Nový den pošli bez letter.` };
    if (!args.whole && new Set(days.flatMap((d) => d.letter ?? [])).size !== days.filter((d) => d.letter).length) return { error: "Stejný den je v požadavku dvakrát." };
    wanted = args.whole ? days : [...now.map((d) => days.find((x) => x.letter === d.letter) ?? d), ...days.filter((d) => !d.letter)];
  }
  const plan = planFromBody(wanted);
  if (typeof plan === "string") return { error: plan };
  setKv(sql, PLAN_BEFORE, now);
  saveProfile(sql, { ...profile, plan });
  return {
    text: `Plán je uložený. Dny jsou seřazené podle týdne, písmena se tím mohla posunout:\n${planText(plan)}`,
    changed: ["training", "today", "progress", "settings"],
    line: args.undo ? "Tréninkový plán vrácený na předchozí" : "Tréninkový plán změněný",
  };
}

// ---------- the person: a note, tastes, own meals ----------

export function setAbout({ sql }: Ctx, { text }: { text: string }): Control {
  if (!setupDone(sql)) return NO_SETUP;
  const note = clean(text.replace(/[[\]]/g, " "), NOTE_MAX + 1);
  if (note.length > NOTE_MAX) return { error: `Text může mít nejvýš ${NOTE_MAX} znaků. Zkrať ho.` };
  saveProfile(sql, { ...profileOf(sql), note });
  return { text: note ? `Uloženo: „${note}“` : "Poznámka je prázdná.", changed: ["settings"] };
}

type TasteArgs = {
  avoid?: string[] | null;
  prefer?: string[] | null;
  addDish?: OwnDish | null;
  removeDish?: string | null;
};

export function setTastes({ sql }: Ctx, args: TasteArgs): Control {
  const prefs = foodPrefsOf(sql);
  const list = (v: string[]) => [...new Set(v.map((x) => clean(x, 40)).filter((x) => normalizeText(x).length > 1))];
  if (args.avoid) prefs.avoid = list(args.avoid);
  if (args.prefer) prefs.prefer = list(args.prefer);
  if (prefs.avoid.length > 40 || prefs.prefer.length > 40) return { error: "Nejvýš 40 položek v seznamu." };
  const without = (title: string) => prefs.dishes.filter((d) => normalizeText(d.title) !== normalizeText(title));
  if (args.removeDish) {
    const left = without(args.removeDish);
    if (left.length === prefs.dishes.length) return { error: `Vlastní jídlo „${clean(args.removeDish, 80)}“ v seznamu není.` };
    prefs.dishes = left;
  }
  if (args.addDish) {
    const d = args.addDish;
    const dish: OwnDish = { title: clean(d.title, 80), tip: clean(d.tip, 300), when: d.when, kcal: Math.round(d.kcal), p: Math.round(d.p), c: Math.round(d.c), f: Math.round(d.f), fiber: Math.round(d.fiber) };
    if (!dish.title || !dish.tip) return { error: "Jídlo potřebuje název a složení." };
    if ([dish.p, dish.c, dish.f, dish.fiber].some((n) => !(n >= 0 && n <= 400)) || !(dish.kcal >= 20 && dish.kcal <= 2500)) return { error: "Hodnoty jídla nevypadají správně." };
    if (Math.abs(4 * dish.p + 4 * dish.c + 9 * dish.f - dish.kcal) > Math.max(60, dish.kcal * 0.2)) return { error: "Kalorie nesedí s bílkovinami, sacharidy a tuky." };
    prefs.dishes = [...without(dish.title), dish];
    if (prefs.dishes.length > 60) return { error: "Vlastních jídel může být nejvýš 60." };
  }
  saveFoodPrefs(sql, prefs);
  const clash = prefs.dishes.filter((d) => mentions(`${d.title} ${d.tip}`, prefs.avoid)).map((d) => d.title);
  return {
    text: `Uloženo. Nenabízet: ${prefs.avoid.join(", ") || "nic"}. Přednost: ${prefs.prefer.join(", ") || "nic"}. Vlastní jídla: ${prefs.dishes.map((d) => d.title).join(", ") || "žádná"}.${clash.length ? ` Kvůli seznamu nenabízet se neukáže: ${clash.join(", ")}.` : ""}`,
    changed: ["today"],
  };
}

// ---------- the diary: search, measures, workouts ----------

export function searchDiary({ sql, now }: Ctx, args: { query?: string | null; from?: string | null; to?: string | null }): string {
  const to = isDate(args.to) ? args.to : dayKeyOf(now);
  const query = (args.query ?? "").trim();
  if (!query) {
    const from = isDate(args.from) ? args.from : addDays(to, -13);
    const days = new Map<string, { kcal: number; p: number; meals: string[] }>();
    for (const m of mealsBetween(sql, from, to)) {
      const d = days.get(m.dayKey) ?? { kcal: 0, p: 0, meals: [] };
      const t = mealTotals(m);
      days.set(m.dayKey, { kcal: d.kcal + t.kcal, p: round(d.p + t.p, 0), meals: [...d.meals, m.title] });
    }
    const rows = [...days].sort(([a], [b]) => b.localeCompare(a));
    return JSON.stringify({ from, to, days: rows.slice(0, 60).map(([dayKey, d]) => ({ dayKey, ...d })), notShown: Math.max(0, rows.length - 60) });
  }
  const from = isDate(args.from) ? args.from : "2000-01-01";
  const hits = mealsBetween(sql, from, to)
    .map((m) => ({ m, ...wordsFound([m.title, ...m.items.flatMap((i) => [i.name, i.note ?? ""])].join(" "), query) }))
    .filter((h) => h.found > 0)
    .sort((a, b) => b.found - a.found || b.m.at - a.m.at);
  return JSON.stringify({
    query,
    total: hits.length,
    meals: hits.slice(0, 15).map(({ m, found, of }) => ({
      id: m.id, dayKey: m.dayKey, at: hhmm(m.at), title: m.title, wordsFound: `${found} z ${of}`, kcal: mealTotals(m).kcal, p: mealTotals(m).p,
      items: m.items.map((i) => `${i.name} (${i.portion})`),
    })),
  });
}

const MEASURE = {
  weight: { table: "weights", column: "kg", unit: "kg", name: "Váha", lo: 30, hi: 250 },
  waist: { table: "waists", column: "cm", unit: "cm", name: "Pas", lo: 40, hi: 200 },
} as const;
type Kind = keyof typeof MEASURE;

export function logWaist({ sql, refMs }: Ctx, args: { cm: number; at?: string | null }): Control {
  if (!(args.cm >= MEASURE.waist.lo && args.cm <= MEASURE.waist.hi)) return { error: "Pas musí být v cm mezi 40 a 200." };
  const at = resolveTime(args.at, refMs, "past") ?? refMs;
  const before = sql.exec<{ cm: number; day_key: string }>("SELECT cm, day_key FROM waists WHERE at < ? ORDER BY at DESC LIMIT 1", at).toArray()[0];
  sql.exec("INSERT INTO waists (id, day_key, at, cm) VALUES (?, ?, ?, ?)", newId("ws"), dayKeyOf(at), at, round(args.cm, 1));
  return { text: `Pas ${czNum(args.cm, 1)} cm zapsaný (${dayKeyOf(at)}).${before ? ` Předtím ${czNum(before.cm, 1)} cm (${before.day_key}).` : ""}`, changed: ["progress"], line: `Pas ${czNum(args.cm, 1)} cm` };
}

export function correctMeasure({ sql, now }: Ctx, args: { kind: Kind; dayKey: string; value?: number | null; newDayKey?: string | null; remove?: boolean | null }): Control {
  const m = MEASURE[args.kind];
  if (!isDate(args.dayKey)) return { error: "dayKey musí být YYYY-MM-DD." };
  const rows = sql.exec<{ id: string; at: number; v: number }>(`SELECT id, at, ${m.column} AS v FROM ${m.table} WHERE day_key = ? ORDER BY at`, args.dayKey).toArray();
  const last = rows.at(-1);
  if (!last) return { error: `${m.name} ze dne ${args.dayKey} zapsaná není.` };
  const day = args.newDayKey ?? args.dayKey;
  const value = args.value ?? last.v;
  if (!args.remove) {
    if (args.value == null && !args.newDayKey) return { error: "Chybí nová hodnota, nový den nebo remove." };
    if (!isDate(day) || day > dayKeyOf(now)) return { error: "Nový den musí být YYYY-MM-DD a ne v budoucnosti." };
    if (!(value >= m.lo && value <= m.hi)) return { error: `${m.name} musí být mezi ${m.lo} a ${m.hi} ${m.unit}.` };
    if (day !== args.dayKey && sql.exec(`SELECT 1 FROM ${m.table} WHERE day_key = ?`, day).toArray().length) return { error: `Na den ${day} už zápis je. Oprav nebo smaž nejdřív ten.` };
  }
  sql.exec(`DELETE FROM ${m.table} WHERE day_key = ?`, args.dayKey);
  if (args.kind === "weight" && (args.remove || day !== args.dayKey)) sql.exec("DELETE FROM xp WHERE id = ?", `xp_weight_${args.dayKey}`);
  if (!args.remove) {
    const at = Math.min(now, last.at + dayStartMs(day) - dayStartMs(args.dayKey));
    sql.exec(`INSERT INTO ${m.table} (id, day_key, at, ${m.column}) VALUES (?, ?, ?, ?)`, last.id, day, at, round(value, 2));
  }
  const old = `${czNum(last.v, 1)} ${m.unit} (${args.dayKey})`;
  return { text: args.remove ? `${m.name} ${old} smazaná.` : `${m.name}: ${old} opraveno na ${czNum(value, 1)} ${m.unit} (${day}).`, changed: ["today", "progress"] };
}

type WorkoutArgs = { workoutId: string; title?: string | null; dayKey?: string | null; time?: string | null; durationMin?: number | null; effort?: number | null; remove?: boolean | null };

export function editWorkout({ sql, now }: Ctx, args: WorkoutArgs): Control {
  const w = getWorkout(sql, args.workoutId);
  if (!w) return { error: `Trénink ${clean(args.workoutId, 40)} neexistuje. Najdi ho přes get_training.` };
  const before: StoredWorkout = structuredClone(w);
  const done = { changed: ["today", "training", "progress"] as Part[], workoutId: w.id };
  if (args.remove) {
    setKv(sql, `before-workout-edit:${w.id}`, before);
    sql.exec("DELETE FROM workouts WHERE id = ?", w.id);
    sql.exec("DELETE FROM xp WHERE (source = 'workout' AND ref = ?) OR (source = 'record' AND ref LIKE ?)", w.id, `${w.id}:%`);
    return { ...done, text: `Trénink ${w.title} (${w.dayKey}) je smazaný.` };
  }
  if (args.title) w.title = clean(args.title, 60) || w.title;
  if (args.durationMin != null) w.durationMin = clamp(Math.round(args.durationMin), 1, 600);
  if (args.effort != null) w.effort = clamp(Math.round(args.effort), 1, 5);
  if (args.dayKey || args.time) {
    const day = args.dayKey ?? w.dayKey;
    if (!isDate(day)) return { error: "dayKey musí být YYYY-MM-DD." };
    const [hh, mm] = (args.time ?? hhmm(w.at)).split(":").map(Number);
    if (!(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) return { error: "Čas musí být HH:MM." };
    // A time before the day starts belongs to the night at its end.
    const at = localToMs(hh < dayStartHour(day) ? addDays(day, 1) : day, hh, mm);
    if (at > now) return { error: "Trénink nejde přesunout do budoucnosti." };
    w.at = at;
    w.dayKey = dayKeyOf(at);
  }
  if (JSON.stringify(w) === JSON.stringify(before)) return { error: "Nic se nemění. Napiš, co opravit." };
  setKv(sql, `before-workout-edit:${w.id}`, before);
  putWorkout(sql, w, now);
  if (w.dayKey !== before.dayKey) sql.exec("UPDATE xp SET day_key = ? WHERE (source = 'workout' AND ref = ?) OR (source = 'record' AND ref LIKE ?)", w.dayKey, w.id, `${w.id}:%`);
  return { ...done, text: `Trénink ${w.id}: ${w.title}, ${w.dayKey} v ${hhmm(w.at)}${w.durationMin ? `, ${w.durationMin} min` : ""}${w.effort ? `, námaha ${w.effort}/5` : ""}. Série zůstaly.` };
}

// ---------- reminders ----------

type ReminderArgs = { at: string; kind: (typeof REMINDER_KINDS)[number]; title: string; body: string; days?: (typeof DAYS)[number][] | null };
const CLOCK = /^(\d{1,2})[:.](\d{2})$/;
const YEAR = 366 * 86_400_000;

function clock(value: string): string | null {
  const m = CLOCK.exec(value.trim());
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${Number(m[1])}:${m[2]}` : null;
}
const weekdays = (days: readonly string[]) => [...new Set(days.map((d) => (DAYS as readonly string[]).indexOf(d)))].filter((d) => d >= 0).sort();

/** The Czech reason when the day of `at` is full. */
function full({ sql, settings }: Ctx, at: number): string | null {
  const day = dayKeyOf(at);
  const cap = settings.reminders.maxPerDay;
  return countOn(sql, dayStartMs(day), dayEndMs(day)) >= cap ? `Na den ${day} už je připomínek ${cap}, víc dovolené není. Limit jde na přání zvednout přes change_settings.` : null;
}

export function addReminder(c: Ctx, args: ReminderArgs): Control {
  const { sql, now } = c;
  if (!c.settings.reminders.enabled) return { error: "Připomínky jsou vypnuté. Na přání je zapni přes change_settings." };
  const title = clean(args.title, 80), body = clean(args.body, 200);
  if (!title) return { error: "Chybí titulek." };
  const id = newId("rem");
  if (args.days?.length) {
    const time = clock(args.at);
    const days = weekdays(args.days);
    if (!time || !days.length) return { error: "Opakovaná připomínka potřebuje čas HH:MM a dny." };
    if (repeatingReminders(sql).length >= 20) return { error: "Opakovaných připomínek může být nejvýš 20." };
    const [hh, mm] = time.split(":").map(Number);
    for (let i = 0, date = calendarDate(now); i < 7; i++, date = addDays(date, 1)) {
      const at = localToMs(date, hh, mm);
      const why = days.includes(weekdayIndex(date)) ? full(c, at) : null;
      if (why) return { error: why };
    }
    sql.exec("INSERT INTO repeating (id, time, days, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, time, JSON.stringify(days), args.kind, title, body, now);
    return { text: `Připomínka ${id} v ${time}, ${daysText(days)}.`, changed: ["reminders"] };
  }
  const at = resolveTime(args.at, now, "future");
  if (at === null || at <= now) return { error: "Čas připomínky musí být v budoucnosti ('HH:MM' nebo ISO)." };
  if (at > now + YEAR) return { error: "Připomínka může být nejvýš rok dopředu." };
  const why = full(c, at);
  if (why) return { error: why };
  sql.exec("INSERT INTO reminders (id, at, day_key, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, at, dayKeyOf(at), args.kind, title, body, now);
  return { text: `Připomínka ${id} na ${hhmm(at)} (${dayKeyOf(at)}).`, changed: ["reminders"] };
}

type ReminderEdit = { id: string; remove?: boolean | null; at?: string | null; days?: (typeof DAYS)[number][] | null; title?: string | null; body?: string | null };

export function editReminder(c: Ctx, args: ReminderEdit): Control {
  const { sql, now } = c;
  const [id, date] = args.id.split("@");
  const rep = repeatingReminders(sql).find((r) => r.id === id);
  const one = singleReminders(sql, now).find((r) => r.id === id);
  if (!rep && !one) return { error: `Budoucí připomínka ${clean(args.id, 40)} neexistuje. Seznam je v get_settings.` };
  const title = args.title ? clean(args.title, 80) : (rep ?? one)!.title;
  const body = args.body ? clean(args.body, 200) : (rep ?? one)!.body;
  const changed: Part[] = ["reminders"];
  if (rep) {
    if (args.remove && date) {
      if (!isDate(date)) return { error: "Datum za @ musí být YYYY-MM-DD." };
      sql.exec("UPDATE repeating SET skip = ? WHERE id = ?", JSON.stringify([...new Set([...rep.skip.filter((d) => d >= calendarDate(now)), date])]), id);
      return { text: `Připomínka „${rep.title}“ ${date} odpadá, ostatní dny zůstaly.`, changed };
    }
    if (args.remove) {
      sql.exec("DELETE FROM repeating WHERE id = ?", id);
      return { text: `Opakovaná připomínka „${rep.title}“ je zrušená.`, changed };
    }
    if (date) return { error: "Jeden den opakované připomínky jde jen zrušit. Pro jiný čas ho zruš a přidej jednorázovou." };
    const time = args.at ? clock(args.at) : rep.time;
    const days = args.days?.length ? weekdays(args.days) : rep.days;
    if (!time || !days.length) return { error: "Opakovaná připomínka potřebuje čas HH:MM a dny." };
    sql.exec("UPDATE repeating SET time = ?, days = ?, title = ?, body = ? WHERE id = ?", time, JSON.stringify(days), title, body, id);
    return { text: `Připomínka „${title}“ je teď v ${time}, ${daysText(days)}.`, changed };
  }
  if (args.remove) {
    sql.exec("DELETE FROM reminders WHERE id = ?", id);
    return { text: `Připomínka „${one!.title}“ je zrušená.`, changed };
  }
  if (args.days?.length) return { error: "Z jednorázové připomínky opakovaná neuděláš. Zruš ji a přidej novou s dny." };
  const at = args.at ? resolveTime(args.at, now, "future") : one!.at;
  if (at === null || at <= now || at > now + YEAR) return { error: "Čas připomínky musí být v budoucnosti, nejvýš rok dopředu." };
  const why = dayKeyOf(at) !== dayKeyOf(one!.at) ? full(c, at) : null;
  if (why) return { error: why };
  sql.exec("UPDATE reminders SET at = ?, day_key = ?, title = ?, body = ? WHERE id = ?", at, dayKeyOf(at), title, body, id);
  return { text: `Připomínka „${title}“ je teď na ${hhmm(at)} (${dayKeyOf(at)}).`, changed };
}

// ---------- rules and settings ----------

type SettingsArgs = {
  dayStartHour?: number | null;
  mealsMission?: number | null;
  trainingMission?: boolean | null;
  proteinMission?: boolean | null;
  trainingTime?: string | null;
  xp?: { what: XpKey; xp: number }[] | null;
  reminders?: boolean | null;
  remindersPerDay?: number | null;
  models?: { role: (typeof MODEL_ROLES)[number]; model: string; effort?: "low" | "medium" | "high" | null }[] | null;
};
const XP_KEYS = Object.keys(DEFAULT_XP) as XpKey[];

export function changeSettings(c: Ctx, args: SettingsArgs): Control {
  const { sql, now } = c;
  const rules = structuredClone(rulesOf(sql));
  const said: string[] = [];
  // Everything is checked before the first write.
  if (args.dayStartHour != null && !(Number.isInteger(args.dayStartHour) && args.dayStartHour >= 0 && args.dayStartHour <= 12)) return { error: "Den může začínat v celou hodinu od 0 do 12." };
  if (args.mealsMission != null) {
    if (!(Number.isInteger(args.mealsMission) && args.mealsMission >= 0 && args.mealsMission <= 8)) return { error: "Mise jídel může chtít 0-8 jídel, 0 ji vypne." };
    rules.mealsMission = args.mealsMission;
    said.push(args.mealsMission ? `mise jídel: ${args.mealsMission}` : "mise jídel vypnutá");
  }
  if (args.trainingMission != null) said.push(`mise tréninku ${(rules.trainingMission = args.trainingMission) ? "zapnutá" : "vypnutá"}`);
  if (args.proteinMission != null) said.push(`mise bílkovin ${(rules.proteinMission = args.proteinMission) ? "zapnutá" : "vypnutá"}`);
  if (args.trainingTime) {
    const time = clock(args.trainingTime);
    if (!time) return { error: "Čas tréninku musí být HH:MM." };
    rules.trainingTime = time;
    said.push(`plánovaný trénink v ${time}`);
  }
  for (const { what, xp } of args.xp ?? []) {
    if (!XP_KEYS.includes(what) || !(Number.isInteger(xp) && xp >= 0 && xp <= 200)) return { error: "XP musí být celé číslo 0-200." };
    rules.xp[what] = xp;
    said.push(`XP ${what} ${xp}`);
  }
  const patch: { roles?: Record<string, unknown>; reminders?: Record<string, unknown> } = {};
  for (const { role, model, effort } of args.models ?? []) {
    const provider = AVAILABLE.find((a) => a.models.some((m) => m.id === model))?.provider;
    if (!provider) return { error: `Model ${clean(model, 60)} není v nabídce. Nabídka je v get_settings.` };
    patch.roles = { ...patch.roles, [role]: { provider, model, ...(effort ? { effort } : {}) } };
    said.push(`${role} jede na ${model}${effort ? ` (${effort})` : ""}`);
  }
  if (args.reminders != null || args.remindersPerDay != null) {
    patch.reminders = { ...(args.reminders != null ? { enabled: args.reminders } : {}), ...(args.remindersPerDay != null ? { maxPerDay: args.remindersPerDay } : {}) };
    if (args.reminders != null) said.push(`připomínky ${args.reminders ? "zapnuté" : "vypnuté"}`);
    if (args.remindersPerDay != null) said.push(`nejvýš ${args.remindersPerDay} připomínek denně`);
  }
  if (!said.length && args.dayStartHour == null) return { error: "Chybí, co změnit." };
  if (patch.roles || patch.reminders) {
    const why = c.patchSettings(patch);
    if (why) return { error: why };
  }
  saveRules(sql, rules);
  if (args.dayStartHour != null) said.push(`den začíná v ${args.dayStartHour}:00 od ${czechDate(saveDayStart(sql, args.dayStartHour, now))}, do té doby platí dosavadní hodina`);
  return { text: `Uloženo: ${said.join("; ")}.${args.models?.length ? " Jiný model odpoví od příští zprávy." : ""}`, changed: ["today", "training", "progress", "settings", "reminders"], line: `Nastavení změněné: ${said.join(", ")}` };
}

export function settingsText({ sql, now, settings }: Ctx): string {
  const { note, plan } = profileOf(sql);
  const rules = rulesOf(sql);
  const starts = dayStartsOf(sql);
  const today = dayKeyOf(now);
  return JSON.stringify({
    about: note,
    plan: planText(plan),
    tastes: foodPrefsOf(sql),
    reminders: {
      enabled: settings.reminders.enabled,
      maxPerDay: settings.reminders.maxPerDay,
      single: singleReminders(sql, now).slice(0, 30).map((r) => ({ id: r.id, at: `${calendarDate(r.at)} ${hhmm(r.at)}`, title: r.title, body: r.body })),
      repeating: repeatingReminders(sql).map((r) => ({ id: r.id, time: r.time, days: daysText(r.days), title: r.title, body: r.body, calledOff: r.skip.filter((d) => d >= calendarDate(now)) })),
    },
    dayStartHour: dayStartHour(today),
    dayStartLater: starts.filter((s) => s.from > today),
    ...rules,
    models: settings.roles,
    offeredModels: AVAILABLE.map((a) => ({ provider: a.provider, models: a.models.map((m) => m.id) })),
  });
}

// ---------- the tools ----------

const day = oneOf(DAYS);
const exercise = obj({
  name: str({ description: "Anglické jméno cviku jako v historii." }),
  sets: int({ description: "Počet sérií 1-8." }),
  lo: int({ description: "Nejmíň opakování." }),
  hi: int({ description: "Nejvíc opakování." }),
});

export function controlTools(host: ControlHost): NonNullable<Extension["tools"]> {
  const change = (api: { taskId: unknown }, run: (c: Ctx) => Control) => host.control(`t:${String(api.taskId)}`, run).then(output);
  const output = (o: ToolOutcome) => ({ output: [{ type: "text" as const, text: o.text }], isError: o.isError === true });
  return [
    defineTool({
      name: "set_plan",
      description: "Změní tréninkový plán. Bez whole přepíše jen dny s daným letter a dny bez letter přidá. S whole=true pošli celý nový plán. U měněného dne pošli všechny cviky, i ty beze změny. undo vrátí plán před poslední změnou.",
      parameters: obj({
        days: opt(arr(obj({ letter: opt(str({ description: "A-F podle současného plánu." })), weekday: day, exercises: arr(exercise, { minItems: 1 }) }))),
        whole: opt(bool()),
        undo: opt(bool()),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => setPlan(c, args as PlanArgs)),
    }),
    defineTool({
      name: "set_about",
      description: "Přepíše text o uživateli, kterým se řídíš: směr a termín, kroky, jak často cvičí, chutě, omezení, zranění. Pošli celý nový text v první osobě, zachovej z něj vše, co se nemění.",
      parameters: obj({ text: str({ description: `Nejvýš ${NOTE_MAX} znaků.` }) }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => setAbout(c, args)),
    }),
    defineTool({
      name: "set_food_tastes",
      description: "Řídí jídelní plán na Dnes: co nenabízet, co upřednostnit a vlastní jídla. avoid a prefer jsou celé nové seznamy, současné jsou v get_settings.",
      parameters: obj({
        avoid: opt(arr(str({ description: "Surovina nebo jídlo, třeba 'vločky'." }))),
        prefer: opt(arr(str())),
        addDish: opt(obj({
          title: str(),
          tip: str({ description: "Složení s gramážemi a postup, jedna až dvě věty." }),
          when: oneOf(["first", "main", "snack"] as const, { description: "first první jídlo dne, main hlavní, snack na noc." }),
          kcal: num(), p: num(), c: num(), f: num(), fiber: num(),
        })),
        removeDish: opt(str({ description: "Název vlastního jídla." })),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => setTastes(c, args as TasteArgs)),
    }),
    defineTool({
      name: "search_diary",
      description: "Hledá ve všech zapsaných jídlech podle slov v názvu, položkách a poznámkách. Bez query vrátí přehled dnů s kcal, bílkovinami a názvy jídel (výchozí posledních 14 dní). Jen čtení.",
      parameters: obj({ query: opt(str({ description: "Třeba 'skyr chia'." })), from: opt(str({ description: "YYYY-MM-DD" })), to: opt(str({ description: "YYYY-MM-DD" })) }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args) => host.look((c) => searchDiary(c, args)).then(output),
    }),
    defineTool({
      name: "log_waist",
      description: "Zapíše obvod pasu v cm (ideálně jednou týdně po probuzení).",
      parameters: obj({ cm: num(), at: opt(str({ description: "'HH:MM' nebo ISO; vynech = čas zprávy." })) }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => logWaist(c, args)),
    }),
    defineTool({
      name: "correct_measure",
      description: "Opraví, přesune na jiný den nebo smaže zapsanou váhu či pas.",
      parameters: obj({
        kind: oneOf(["weight", "waist"] as const),
        dayKey: str({ description: "Den zápisu YYYY-MM-DD." }),
        value: opt(num({ description: "Správná hodnota v kg nebo cm." })),
        newDayKey: opt(str({ description: "Správný den." })),
        remove: opt(bool()),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => correctMeasure(c, args)),
    }),
    defineTool({
      name: "edit_workout",
      description: "Přejmenuje trénink, přesune ho na jiný den nebo čas, opraví délku a námahu, nebo ho celý smaže. Cviky a série opravuje correct_workout a log_workout.",
      parameters: obj({
        workoutId: str({ description: "id z get_training" }),
        title: opt(str()),
        dayKey: opt(str({ description: "Nový den YYYY-MM-DD." })),
        time: opt(str({ description: "Nový čas HH:MM." })),
        durationMin: opt(int()),
        effort: opt(int({ description: "1-5" })),
        remove: opt(bool({ description: "Smaže celý trénink. Nejdřív si vyžádej potvrzení." })),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => editWorkout(c, args)),
    }),
    defineTool({
      name: "schedule_reminder",
      description: "Naplánuje připomínku (notifikace v telefonu), jednorázovou až rok dopředu, nebo s days opakovanou každý týden.",
      parameters: obj({
        at: str({ description: "'HH:MM' (nejbližší budoucí) nebo ISO s offsetem. U opakované jen 'HH:MM'." }),
        days: opt(arr(day, { description: "Dny opakování. Každý den = všech sedm." })),
        kind: oneOf(REMINDER_KINDS),
        title: str({ description: "Krátký titulek." }),
        body: str({ description: "Jedna věta." }),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => addReminder(c, args as ReminderArgs)),
    }),
    defineTool({
      name: "change_reminder",
      description: "Zruší, přesune nebo přepíše připomínku. Id najdeš v get_settings. Jeden den opakované zrušíš přes id@YYYY-MM-DD a remove.",
      parameters: obj({ id: str(), remove: opt(bool()), at: opt(str({ description: "Nový čas 'HH:MM' nebo ISO." })), days: opt(arr(day)), title: opt(str()), body: opt(str()) }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => editReminder(c, args as ReminderEdit)),
    }),
    defineTool({
      name: "get_settings",
      description: "Vše, co jde nastavit: text o uživateli, plán, chutě a vlastní jídla, připomínky s id, začátek dne, mise, XP a modely. Jen čtení.",
      parameters: obj({}),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: () => host.look(settingsText).then(output),
    }),
    defineTool({
      name: "change_settings",
      description: "Změní nastavení aplikace: hodinu začátku dne (platí od zítřka), mise, XP, čas plánovaného tréninku, připomínky a jejich denní limit, modely kouče. Pošli jen to, co se mění.",
      parameters: obj({
        dayStartHour: opt(int({ description: "0-12" })),
        mealsMission: opt(int({ description: "Kolik jídel chce mise, 0 ji vypne." })),
        trainingMission: opt(bool()),
        proteinMission: opt(bool()),
        trainingTime: opt(str({ description: "HH:MM" })),
        xp: opt(arr(obj({ what: oneOf(XP_KEYS as [XpKey, ...XpKey[]]), xp: int({ description: "0-200" }) }))),
        reminders: opt(bool()),
        remindersPerDay: opt(int({ description: "0-10" })),
        models: opt(arr(obj({ role: oneOf(MODEL_ROLES, { description: "chat konverzace, photo fotky, weekly týdenní kontrola" }), model: str({ description: "id z get_settings" }), effort: opt(oneOf(["low", "medium", "high"] as const)) }))),
      }),
      constrainedSampling: STRICT,
      replay: "safe",
      execute: (args, api) => change(api, (c) => changeSettings(c, args as SettingsArgs)),
    }),
  ];
}
