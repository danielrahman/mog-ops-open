// The stored profile: reading it, and checking what the setup sends.
import { DEFAULT_PROFILE, LETTERS, proteinRange, type Activity, type Body, type Gear, type Goal, type PlanDay, type PlanExercise, type Profile, type Sex, type Targets } from "../../spec/profile";
import { canonicalExercise } from "./plan";
import { getKv, setKv } from "./store";
import { isRecord, plainDashes } from "./util";

export const PROFILE_KEY = "profile";
const GOALS: Goal[] = ["cut", "keep", "gain"];
export const NOTE_MAX = 1500;
const GEARS: Gear[] = ["gym", "dumbbells", "bodyweight"];
const LIFT = /^[\p{L}][\p{L}0-9 °()'’./+&–-]{1,99}$/u;

export const setupDone = (sql: SqlStorage): boolean => getKv(sql, PROFILE_KEY) !== undefined;

export function profileOf(sql: SqlStorage): Profile {
  return getKv<Profile>(sql, PROFILE_KEY) ?? DEFAULT_PROFILE;
}

export const saveProfile = (sql: SqlStorage, profile: Profile): void => setKv(sql, PROFILE_KEY, profile);

export const saveTargets = (sql: SqlStorage, goal: Goal, targets: Targets): void => setKv(sql, PROFILE_KEY, { ...profileOf(sql), goal, targets });

const int = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const line = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length <= max ? plainDashes(v).replace(/[\u0000-\u001f\u007f\[\]]+/g, " ").replace(/\s+/g, " ").trim() : null;

const LIMITS: [Exclude<keyof Targets, "proteinRange">, string, number, number][] = [
  ["kcal", "Kalorie", 1200, 6000],
  ["p", "Bílkoviny", 40, 350],
  ["c", "Sacharidy", 0, 900],
  ["f", "Tuky", 20, 300],
  ["fiber", "Vláknina", 10, 80],
];

function targetsFromBody(value: unknown): Targets | string {
  if (!isRecord(value)) return "Chybí denní cíle.";
  const out: Record<string, number> = {};
  for (const [key, label, lo, hi] of LIMITS) {
    if (!int(value[key], lo, hi)) return `${label}: zadej celé číslo ${lo}-${hi}.`;
    out[key] = value[key];
  }
  return { ...(out as Omit<Targets, "proteinRange">), proteinRange: proteinRange(out.p) };
}

function bodyFromBody(value: unknown): Body | string {
  if (!isRecord(value)) return "Neplatné údaje o těle.";
  const { kg, cm, birthYear, sex, activity } = value;
  if (typeof kg !== "number" || !(kg >= 35 && kg <= 300)) return "Váha musí být 35-300 kg.";
  if (!int(cm, 120, 230)) return "Výška musí být 120-230 cm.";
  if (!int(birthYear, 1920, new Date().getUTCFullYear() - 13)) return "Zkontroluj rok narození.";
  if (!["m", "f", "x"].includes(sex as string) || !["low", "mid", "high"].includes(activity as string)) return "Neplatné údaje o těle.";
  return { kg, cm, birthYear, sex: sex as Sex, activity: activity as Activity };
}

export function planFromBody(value: unknown): PlanDay[] | string {
  if (!Array.isArray(value) || value.length < 1 || value.length > LETTERS.length) return `Plán musí mít 1-${LETTERS.length} tréninků.`;
  const plan: PlanDay[] = [];
  for (const [i, raw] of value.entries()) {
    const title = `Trénink ${LETTERS[i]}`;
    if (!isRecord(raw) || !int(raw.weekday, 0, 6)) return `${title}: chybí den v týdnu.`;
    if (plan.some((d) => d.weekday === raw.weekday)) return "Dva tréninky nemůžou být ve stejný den.";
    if (!Array.isArray(raw.exercises) || raw.exercises.length < 1 || raw.exercises.length > 12) return `${title}: vyber 1-12 cviků.`;
    const exercises: PlanExercise[] = [];
    for (const x of raw.exercises) {
      if (!isRecord(x) || typeof x.name !== "string" || !LIFT.test(x.name)) return `${title}: neplatný název cviku.`;
      const name = canonicalExercise(x.name);
      if (exercises.some((e) => e.name === name)) return `${title}: ${name} je tam dvakrát.`;
      if (!int(x.sets, 1, 8) || !int(x.lo, 1, 100) || !int(x.hi, x.lo, 100)) return `${title}: ${name} má neplatné série nebo opakování.`;
      exercises.push({ name, sets: x.sets, lo: x.lo, hi: x.hi });
    }
    plan.push({ letter: LETTERS[i], title, weekday: raw.weekday, exercises });
  }
  return plan.sort((a, b) => a.weekday - b.weekday).map((d, i) => ({ ...d, letter: LETTERS[i], title: `Trénink ${LETTERS[i]}` }));
}

/** A whole profile, or what is wrong with it in Czech. */
export function profileFromBody(body: unknown): Profile | string {
  if (!isRecord(body)) return "Tělo požadavku musí být objekt.";
  const name = line(body.name, 40);
  if (name === null) return "Jméno může mít nejvýš 40 znaků.";
  const note = line(body.note ?? "", NOTE_MAX);
  if (note === null) return `Poznámka pro kouče může mít nejvýš ${NOTE_MAX} znaků.`;
  if (!GOALS.includes(body.goal as Goal)) return "Vyber cíl.";
  if (!GEARS.includes(body.gear as Gear)) return "Vyber vybavení.";
  const targets = targetsFromBody(body.targets);
  if (typeof targets === "string") return targets;
  const plan = planFromBody(body.plan);
  if (typeof plan === "string") return plan;
  const measures = body.body === undefined ? undefined : bodyFromBody(body.body);
  if (typeof measures === "string") return measures;
  return { name, note, goal: body.goal as Goal, gear: body.gear as Gear, targets, ...(measures ? { body: measures } : {}), plan };
}
