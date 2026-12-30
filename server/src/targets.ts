// The daily target in the diary: what the coach and Progres are told about it, and every change of it.
import type { Progress } from "../../spec/api";
import { KCAL_MAX, KCAL_MIN, kcalFloor, safeGoal, targetAdvice, targetsFrom, type Goal, type TargetAdvice, type Targets } from "../../spec/targets";
import { mealTotals } from "./gamelogic";
import { profileOf, saveTargets, setupDone } from "./profile";
import { getKv, mealsBetween, setKv } from "./store";
import { addDays, dayKeyOf } from "./time";
import { isRecord } from "./util";
import { weightPoints } from "./views";

const DECIDED = "target_decided"; // the day the target was last set or confirmed
const OFFERED = "target_offered"; // so the coach offers a change once a week, not with every meal
const GOALS: Goal[] = ["cut", "keep", "gain"];
const macros = ({ kcal, p, c, f, fiber }: Targets) => ({ kcal, p, c, f, fiber });

const yearOf = (now: number) => Number(dayKeyOf(now).slice(0, 4));

/** The body with today's weight: the setup's number gets old. */
function bodyNow(sql: SqlStorage) {
  const { body } = profileOf(sql);
  return body && { ...body, kg: weightPoints(sql).at(-1)?.kg ?? body.kg };
}

export function adviceFor(sql: SqlStorage, now: number, goal = profileOf(sql).goal): TargetAdvice {
  const today = dayKeyOf(now);
  const from = addDays(today, -28);
  const closed = new Set(sql.exec<{ day_key: string }>("SELECT day_key FROM day_closes WHERE day_key BETWEEN ? AND ?", from, today).toArray().map((r) => r.day_key));
  const eaten = new Map<string, number>();
  for (const m of mealsBetween(sql, from, today)) if (closed.has(m.dayKey)) eaten.set(m.dayKey, (eaten.get(m.dayKey) ?? 0) + mealTotals(m).kcal);
  const body = bodyNow(sql);
  return targetAdvice({
    today,
    goal: safeGoal(goal, body, yearOf(now)).goal,
    kcal: profileOf(sql).targets.kcal,
    floor: kcalFloor(body, yearOf(now)),
    days: [...eaten].map(([dayKey, kcal]) => ({ dayKey, kcal })),
    weights: weightPoints(sql),
    decided: getKv<string>(sql, DECIDED) ?? null,
  });
}

export function targetsView(sql: SqlStorage, now: number): NonNullable<Progress["targets"]> {
  const { goal, targets } = profileOf(sql);
  return { goal, now: macros(targets), advice: adviceFor(sql, now) };
}

export interface TargetChange {
  kcal?: number | null;
  protein?: number | null;
  goal?: Goal | null;
}

/** A change from the app's request body, or what is wrong with it. */
export function changeFromBody(body: unknown): TargetChange | string {
  if (!isRecord(body)) return "Tělo požadavku musí být objekt.";
  const { kcal, p, goal } = body;
  if (kcal === undefined && p === undefined && goal === undefined) return "Chybí nový cíl.";
  if (goal !== undefined && !GOALS.includes(goal as Goal)) return "Neznámý cíl.";
  if ([kcal, p].some((v) => v !== undefined && typeof v !== "number")) return "Cíl musí být číslo.";
  return { kcal: kcal as number | undefined, protein: p as number | undefined, goal: goal as Goal | undefined };
}

/** Sets the target, or confirms it when nothing differs. Returns both states, or why it was refused. Call inside a write. */
export function applyChange(sql: SqlStorage, change: TargetChange, now: number): { before: Targets; after: Targets; goal: Goal } | string {
  if (!setupDone(sql)) return "Nejdřív dokonči první nastavení aplikace.";
  const profile = profileOf(sql);
  const goal = change.goal ?? profile.goal;
  const kcal = change.kcal ?? profile.targets.kcal;
  const p = change.protein ?? profile.targets.p;
  const floor = kcalFloor(bodyNow(sql), yearOf(now));
  if (!Number.isInteger(kcal) || kcal < KCAL_MIN || kcal > KCAL_MAX) return `Kalorie musí být celé číslo ${KCAL_MIN}-${KCAL_MAX}.`;
  if (!Number.isInteger(p) || p < 40 || p > 350) return "Bílkoviny musí být celé číslo 40-350 g.";
  if (kcal < floor && kcal < profile.targets.kcal) return `Pod ${floor} kcal denně tady cíl nejde nastavit.`;
  const same = kcal === profile.targets.kcal && p === profile.targets.p;
  const after = same ? profile.targets : targetsFrom(kcal, p);
  saveTargets(sql, goal, after);
  setKv(sql, DECIDED, dayKeyOf(now));
  return { before: profile.targets, after, goal };
}

/** For the coach: the current target, where it comes from and what to propose. */
export function targetsText(sql: SqlStorage, now: number): string {
  const { goal, targets } = profileOf(sql);
  const advice = adviceFor(sql, now);
  return JSON.stringify({ goal, targets: macros(targets), state: advice.state, reason: advice.reason, proposedKcal: advice.kcal, usedKcal: advice.used, kgPerWeek: advice.perWeek });
}

/** The line about a proposed change in a turn's context: once a week, and again when the same turn is retried. */
export function offerFor(sql: SqlStorage, now: number, requestId: string): string {
  const advice = adviceFor(sql, now);
  if (advice.state !== "change") return "";
  const today = dayKeyOf(now);
  const last = getKv<{ day: string; requestId: string }>(sql, OFFERED);
  if (last && last.requestId !== requestId && last.day > addDays(today, -7)) return "";
  if (last?.requestId !== requestId) setKv(sql, OFFERED, { day: today, requestId });
  return ` Návrh nového denního cíle: ${advice.reason} Na konci odpovědi ho jednou větou nabídni. Změň ho přes set_targets, až uživatel souhlasí.`;
}
