// Deterministic game and nutrition math: meal totals, streak with freezes, missions, XP, rank, badges, 1RM, trends.
// The rules come from spec/game.ts; nothing here asks a model.
import type { Confidence, Driver, Macros, MealItem, NutrientTotals, SugarAmounts, SugarTotals, Quest, Range, RankState, Streak } from "../../spec/api";
import { sumNutrients } from "./nutrients";
import { mealSugars, sumSugars } from "../../spec/sugars";
import type { Goal, Targets } from "../../spec/profile";
import { MASCOT_LINES, MISSIONS, RANKS, STREAK, XP, rankState, type MascotMood } from "../../spec/game";
import { addDays, daysBetween, weekStart, WEEKDAY_SHORT } from "./time";
import { czNum, plural, round } from "./util";

// ---------- Meals ----------

export interface StoredItem extends SugarAmounts {
  nutrients?: MealItem["nutrients"];
  id: string;
  name: string;
  kcal: number;
  range: Range;
  p: number;
  c: number;
  f: number;
  fiber: number;
  portion: string;
  dbId?: string;
  tag?: "leftover" | "drink";
  note?: string;
}

export interface StoredMeal {
  id: string;
  at: number;
  dayKey: string;
  title: string;
  source: "voice" | "photo" | "text";
  photoMediaId?: string;
  confidence: Confidence;
  items: StoredItem[];
  eatenFraction: number;
  leftover?: { fraction: number; label: string; offerTomorrow: boolean; plannedAt?: number };
  drivers: Driver[];
  chips: { label: string; driverId: string; optionId: string }[];
  requestId?: string;
}

export type MealTotals = Macros & SugarTotals & NutrientTotals & { range: Range };

/** Totals of the eaten part: items (without `leftover` ones) and selected driver deltas, times `eatenFraction`. */
export function mealTotals(meal: StoredMeal): MealTotals {
  const k = meal.eatenFraction;
  let kcal = 0;
  let low = 0;
  let high = 0;
  let p = 0;
  let c = 0;
  let f = 0;
  let fiber = 0;
  for (const it of meal.items) {
    if (it.tag === "leftover") continue;
    kcal += it.kcal;
    low += it.range.low;
    high += it.range.high;
    p += it.p;
    c += it.c;
    f += it.f;
    fiber += it.fiber;
  }
  let delta = 0;
  let changed = false;
  for (const d of meal.drivers) {
    const sel = d.options.find((o) => o.selected);
    if (sel) {
      delta += sel.kcalDelta;
      if (sel.kcalDelta || sel.proteinDelta || sel.fatDelta || sel.fiberDelta || sel.carbsDelta || sel.sugarsDelta || sel.freeSugarsDelta) changed = true;
      p += sel.proteinDelta ?? 0;
      f += sel.fatDelta ?? 0;
      fiber += sel.fiberDelta ?? 0;
      c += sel.carbsDelta ?? 0;
    }
  }
  const eatenCarbs = Math.max(0, round(c * k, 1));
  return {
    kcal: Math.round((kcal + delta) * k),
    p: Math.max(0, Math.round(p * k)),
    c: eatenCarbs,
    ...mealSugars(meal.items, k, meal.drivers, eatenCarbs),
    // A changed recipe has no verified mineral or fat breakdown until the coach updates its items.
    ...(!changed && k > 0 ? sumNutrients(meal.items.filter(i => i.tag !== "leftover"), k) : {}),
    f: Math.max(0, Math.round(f * k)),
    fiber: Math.max(0, Math.round(fiber * k)),
    range: { low: Math.max(0, Math.round((low + delta) * k)), high: Math.max(0, Math.round((high + delta) * k)) },
  };
}

export function sumTotals(list: MealTotals[]): MealTotals {
  const t: MealTotals = { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, range: { low: 0, high: 0 } };
  for (const m of list) {
    t.kcal += m.kcal;
    t.p += m.p;
    t.c = round(t.c + m.c, 1);
    t.f += m.f;
    t.fiber += m.fiber;
    t.range.low += m.range.low;
    t.range.high += m.range.high;
  }
  return { ...t, ...sumSugars(list), ...sumNutrients(list) };
}

export function fractionLabel(fraction: number): string {
  const known: [number, string][] = [
    [0.25, "¼"],
    [1 / 3, "⅓"],
    [0.5, "½"],
    [2 / 3, "⅔"],
    [0.75, "¾"],
  ];
  for (const [v, s] of known) if (Math.abs(fraction - v) < 0.02) return s;
  return `${Math.round(fraction * 100)} %`;
}

// ---------- Rank ----------

export function rank(xp: number): RankState {
  const r = rankState(xp);
  return { ...r, progress: round(r.progress, 3) };
}

export const TOP_RANK = RANKS[RANKS.length - 1];

// ---------- Streak ----------

export type DayState = "done" | "freeze" | "missed";

export interface StreakInput {
  activeDays: ReadonlySet<string>; // days with at least one meal or a workout
  today: string;
  todayClosed: boolean;
}

export interface StreakResult {
  streak: Streak;
  states: Map<string, DayState>; // past days only
  firstDay: string | null;
}

/**
 * Past days are evaluated in order from the first active day: an active day adds one to the streak, every 7 such
 * days earn a freeze (max 2), a missed day uses a freeze or breaks the streak. Today adds to `days` only once closed.
 */
export function computeStreak({ activeDays, today, todayClosed }: StreakInput): StreakResult {
  const states = new Map<string, DayState>();
  const sorted = [...activeDays].filter((d) => d < today).sort();
  const firstDay = sorted[0] ?? (activeDays.has(today) ? today : null);
  let days = 0;
  let freezes = 0;
  let run = 0;
  if (firstDay && firstDay < today) {
    for (let d = firstDay; d < today; d = addDays(d, 1)) {
      if (activeDays.has(d)) {
        days++;
        run++;
        if (run >= STREAK.freezeEvery) {
          freezes = Math.min(STREAK.freezeMax, freezes + 1);
          run = 0;
        }
        states.set(d, "done");
      } else if (freezes > 0) {
        freezes--;
        states.set(d, "freeze");
      } else {
        days = 0;
        run = 0;
        states.set(d, "missed");
      }
    }
  }
  const todayCounts = activeDays.has(today);
  if (todayClosed && todayCounts) days++;
  const monday = weekStart(today);
  const week: Streak["week"] = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    let state: Streak["week"][number]["state"];
    if (d < today) state = states.get(d) ?? "missed";
    else if (d === today) state = todayClosed && todayCounts ? "done" : "today";
    else state = "future";
    week.push({ dayKey: d, label: WEEKDAY_SHORT[i], state });
  }
  return { streak: { days, freezesLeft: freezes, todayCounts, week }, states, firstDay };
}

// ---------- Missions ----------

export interface DayFacts {
  mealsCount: number;
  protein: number;
  kcal: number;
  workoutTitle: string | null; // logged today
  plannedTitle: string | null; // today is a training day in the plan
}

export function quests(day: DayFacts, targets: Targets): Quest[] {
  const [lo, hi] = targets.proteinRange;
  const meals: Quest = {
    id: "q_meals",
    label: MISSIONS.meals.label,
    xp: MISSIONS.meals.xp,
    progress: round(Math.min(1, day.mealsCount / MISSIONS.meals.target), 2),
    done: day.mealsCount >= MISSIONS.meals.target,
  };
  let second: Quest | null = null;
  if (day.workoutTitle) {
    second = { id: "q_training", label: MISSIONS.training.label(day.workoutTitle), xp: MISSIONS.training.xp, progress: 1, done: true };
  } else if (day.plannedTitle) {
    second = { id: "q_training", label: MISSIONS.training.label(day.plannedTitle), xp: MISSIONS.training.xp, progress: 0, done: false };
  }
  const proteinDone = day.protein >= lo;
  const protein: Quest = {
    id: "q_protein",
    label: MISSIONS.protein.label(lo, hi),
    xp: MISSIONS.protein.xp,
    progress: proteinDone ? 1 : round(Math.min(1, day.protein / lo), 2),
    done: proteinDone,
  };
  return second ? [meals, second, protein] : [meals, protein];
}

export function kcalInRange(kcal: number, mealsCount: number, target: number): boolean {
  return mealsCount > 0 && Math.abs(kcal - target) <= target * 0.1;
}

/** XP added when a day is closed: finished missions, kcal in range, the close itself and the streak bonus. */
export function closeXp(qs: Quest[], kcal: number, mealsCount: number, streakDays: number, kcalTarget: number): { label: string; xp: number }[] {
  const items: { label: string; xp: number }[] = [];
  for (const q of qs) if (q.done) items.push({ label: q.label, xp: q.xp });
  if (kcalInRange(kcal, mealsCount, kcalTarget)) items.push({ label: "Kalorie v cíli", xp: XP.kcalInRange });
  items.push({ label: "Den uzavřen", xp: XP.dayClosed });
  if (streakDays > 0) {
    items.push({ label: `Řada ${streakDays} ${plural(streakDays, "den", "dny", "dní")}`, xp: Math.min(streakDays, XP.streakBonusCap) });
  }
  return items;
}

// ---------- Mascot ----------

export type MascotKey = keyof typeof MASCOT_LINES;

export function mascotLine(key: MascotKey, counter: number): { mood: MascotMood; text: string } {
  const entry = MASCOT_LINES[key] ?? MASCOT_LINES.idle;
  return { mood: entry.mood, text: entry.lines[Math.abs(counter) % entry.lines.length] };
}

// On Dnes the coach speaks only with news or advice. Lines that confirm what the screen already shows ("Zapsáno."),
// repeat an instruction or a number from the budget card come back with an empty text, and the app leaves the line out
// (when the coach has nothing to recommend, it should not get in the way).
export const DNES_QUIET: ReadonlySet<MascotKey> = new Set<MascotKey>([
  "wake",
  "idle",
  "meal",
  "mealProtein",
  "leftover",
  "workout",
  "weight",
  "proteinHit",
  "proteinLow",
  "dayClosed",
]);

export function dnesLine(key: MascotKey, counter: number): { mood: MascotMood; text: string } {
  const line = mascotLine(key, counter);
  return DNES_QUIET.has(key) ? { ...line, text: "" } : line;
}

/** A closed day's stored line on Dnes: "Den je uzavřený." stays off, a promotion or a 7-day streak stays. */
export function dnesCloseLine(line: { mood: MascotMood; text: string }): { mood: MascotMood; text: string } {
  return MASCOT_LINES.dayClosed.lines.includes(line.text) ? { ...line, text: "" } : line;
}

// ---------- Strength ----------

export interface SetLog {
  kg: number;
  reps: number;
  rir?: number;
  toFailure?: boolean;
}

export interface ExerciseLog {
  name: string;
  sets: SetLog[];
}

/** Estimated one-rep max (Epley): kg * (1 + reps / 30). */
export function epley(kg: number, reps: number): number {
  if (kg <= 0 || reps <= 0) return 0;
  return kg * (1 + reps / 30);
}

export function bestE1rm(sets: SetLog[]): number {
  return sets.reduce((best, s) => Math.max(best, epley(s.kg, s.reps)), 0);
}

/** Best single set of a lift done without added weight; 0 when every set had some. */
export function bestReps(sets: SetLog[]): number {
  return sets.reduce((best, s) => (s.kg <= 0 ? Math.max(best, s.reps) : best), 0);
}

function topKg(sets: SetLog[]): number {
  return sets.reduce((m, s) => Math.max(m, s.kg), 0);
}

function repsAt(sets: SetLog[], kg: number): number[] {
  return sets.filter((s) => s.kg === kg).map((s) => s.reps);
}
const total = (reps: number[]) => reps.reduce((n, r) => n + r, 0);

export type Badge = { kind: "record" | "reps" | "weight" | "same" | "down"; label: string };

/** `history`: earlier sessions of the same exercise, newest first. */
export function compareExercise(current: ExerciseLog, history: ExerciseLog[]): { prev?: { kg: number; reps: number[] }; badge?: Badge } {
  const last = history[0];
  if (!last || current.sets.length === 0) return {};
  const prevTop = topKg(last.sets);
  const prev = { kg: prevTop, reps: last.sets.filter(s => s.kg === prevTop).map((s) => s.reps) };
  const bestBefore = Math.max(...history.map((h) => bestE1rm(h.sets)));
  const best = bestE1rm(current.sets);
  const top = topKg(current.sets);
  if (best > bestBefore + 0.05) return { prev, badge: { kind: "record", label: "Rekord" } };
  // Pull-ups and dips carry no weight, so their record is the most repetitions in one set.
  if (top === 0 && prevTop === 0 && bestReps(current.sets) > Math.max(...history.map((h) => bestReps(h.sets))))
    return { prev, badge: { kind: "record", label: "Rekord" } };
  if (top > prevTop) return { prev, badge: { kind: "weight", label: `+${czNum(top - prevTop, 2)} kg` } };
  if (top === prevTop) {
    // A lift still in progress is compared set by set: one set of three is not a lighter day.
    const now = repsAt(current.sets, top);
    const diff = total(now) - total(repsAt(last.sets, prevTop).slice(0, now.length));
    if (diff > 0) return { prev, badge: { kind: "reps", label: `+${diff} opak.` } };
    if (diff === 0) return { prev, badge: { kind: "same", label: "Stejně" } };
  }
  return { prev, badge: { kind: "down", label: "Lehčí den" } };
}

export function volumeKg(exercises: ExerciseLog[]): number {
  return Math.round(exercises.reduce((v, ex) => v + ex.sets.reduce((s, x) => s + x.kg * x.reps, 0), 0));
}

// ---------- Weight ----------

export function weightTrend(points: { dayKey: string; kg: number }[]): { dayKey: string; kg: number }[] {
  return points.map((pt) => {
    const window = points.filter((q) => q.dayKey <= pt.dayKey && daysBetween(q.dayKey, pt.dayKey) < 7);
    return { dayKey: pt.dayKey, kg: round(window.reduce((s, q) => s + q.kg, 0) / window.length, 1) };
  });
}

/** Change of the trend between its newest point and the newest point at least `days` older; null when none. */
export function trendChange(trend: { dayKey: string; kg: number }[], days: number): number | null {
  if (trend.length < 2) return null;
  const latest = trend[trend.length - 1];
  const older = [...trend].reverse().find((t) => daysBetween(t.dayKey, latest.dayKey) >= days);
  return older ? round(latest.kg - older.kg, 1) : null;
}

// ---------- Weekly check-in verdict (zdroje/vyziva.md) ----------

export function verdict(input: {
  daysSinceStart: number;
  daysLogged: number;
  avgP: number;
  weeklyChanges: (number | null)[]; // newest first: trend change over the last week, the week before
  goal: Goal;
  proteinMin: number;
}): { tone: "ok" | "adjust"; label: string } {
  if (input.daysSinceStart < 14) return { tone: "ok", label: "Sbíráme data, beze změny" };
  if (input.daysLogged < 4) return { tone: "ok", label: "Málo dat, beze změny" };
  const [w0, w1] = input.weeklyChanges;
  if (w0 !== null && w1 !== null && w0 !== undefined && w1 !== undefined) {
    // A cut expects 0.2-0.5 kg down a week, keeping weight nothing beyond 0.3 kg, a bulk 0.1-0.4 kg up. Two weeks in a
    // row outside the band change the food, a single one does not.
    const [least, most] = { cut: [-0.7, 0], keep: [-0.3, 0.3], gain: [0, 0.5] }[input.goal];
    if ((w0 < least && w1 < least) || (input.goal === "gain" && w0 <= least && w1 <= least)) return { tone: "adjust", label: "Přidat 150-200 kcal denně" };
    if ((w0 > most && w1 > most) || (input.goal === "cut" && w0 >= most && w1 >= most)) return { tone: "adjust", label: "Ubrat 150-200 kcal denně" };
  }
  if (input.avgP < input.proteinMin) return { tone: "adjust", label: "Přidat bílkoviny" };
  return { tone: "ok", label: "Příjem beze změny" };
}
