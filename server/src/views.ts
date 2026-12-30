// Read models: build the contract's response shapes from storage. Pure reads, no writes.
import type { Brief, Meal, MealReport, Progress, Quest, Timeline, TimelineEvent, Today, Training, Workout } from "../../spec/api";
import { nutrientText } from "./nutrients";
import { freeSugarLimits } from "../../spec/sugars";
import type { PlanDay, Targets } from "../../spec/profile";
import { profileOf } from "./profile";
import {
  bestE1rm,
  bestReps,
  compareExercise,
  computeStreak,
  fractionLabel,
  mealTotals,
  quests,
  rank,
  sumTotals,
  trendChange,
  verdict,
  volumeKg,
  weightTrend,
  type DayFacts,
  type ExerciseLog,
  type MealTotals,
  type StoredMeal,
} from "./gamelogic";
import { exerciseDef, MAIN_LIFTS, nextDay, planDay, planLetterOf, setsForWeek, trainingWeekdays, type PlanLetter } from "./plan";
import {
  activeDays,
  allWorkouts,
  isDayClosed,
  mealsBetween,
  mealsOfDay,
  totalXp,
  workoutsOfDay,
  type StoredWorkout,
} from "./store";
import { addDays, czechDate, dayKeyOf, dayStartHour, daysBetween, hhmm, isoLocal, localToMs, WEEKDAY_LONG, WEEKDAY_TITLE, weekdayIndex } from "./time";
import { mealPlan } from "./mealplan";
import { dayStartsOf, rulesOf } from "./rules";
import { targetsView } from "./targets";
import { pantryForPlan } from "./pantry";
import { czNum, plainDashes, round } from "./util";

// ---------- meals ----------

export function toMeal(m: StoredMeal): Meal {
  const meal: Meal = {
    id: m.id,
    at: isoLocal(m.at),
    dayKey: m.dayKey,
    title: m.title,
    source: m.source,
    confidence: m.confidence,
    items: m.items,
    eatenFraction: m.eatenFraction,
    totals: mealTotals(m),
    drivers: m.drivers,
  };
  if (m.photoMediaId) meal.photoMediaId = m.photoMediaId;
  if (m.leftover) meal.leftover = { fraction: m.leftover.fraction, label: m.leftover.label, offerTomorrow: m.leftover.offerTomorrow };
  return meal;
}

export function dayTotals(meals: StoredMeal[]): MealTotals {
  return sumTotals(meals.map(mealTotals));
}

export function mealReport(m: StoredMeal, day: MealTotals, targets: Targets): MealReport {
  const meal = toMeal(m);
  const chips: MealReport["chips"] = [];
  for (const [i, c] of m.chips.entries()) {
    const driver = m.drivers.find(d => d.id === c.driverId);
    const option = driver?.options.find(o => o.id === c.optionId);
    if (!driver || !option) continue;
    // Explicit destinations make duplicate taps/retries idempotent. Return to the
    // recorded base option only when it is unambiguous.
    const base = driver.options.filter(o => !o.kcalDelta && !o.carbsDelta && !o.fatDelta && !o.proteinDelta && !o.fiberDelta && !o.sugarsDelta && !o.freeSugarsDelta);
    const target = !option.selected ? option : base.length === 1 && base[0] !== option ? base[0] : null;
    chips.push({
      id: `c_${m.id}_${i}`,
      label: !option.selected ? c.label : `✓ ${c.label} · ${target ? "Vrátit" : "Upravit"}`,
      action: target
        ? { type: "patchMeal", mealId: m.id, patch: { driverChoices: [{ driverId: driver.id, optionId: target.id }] } }
        : { type: "open", route: `/jidlo/${m.id}` },
    });
  }
  chips.push({ id: `c_${m.id}_voice`, label: "Opravit", action: { type: "open", route: `/kouc?opravit=${m.id}` } });
  return {
    kind: "meal",
    mealId: m.id,
    title: meal.title || "Jídlo",
    confidence: m.confidence,
    items: meal.items,
    eaten: { fraction: meal.eatenFraction, totals: meal.totals },
    dayTotals: { kcal: day.kcal, kcalTarget: targets.kcal, p: day.p, pTarget: targets.p },
    chips,
  };
}

// ---------- day facts ----------

/** Where Dnes puts a workout that is only planned. */
function plannedAt(sql: SqlStorage, dayKey: string): number {
  const [hh, mm] = rulesOf(sql).trainingTime.split(":").map(Number);
  return localToMs(hh < dayStartHour(dayKey) ? addDays(dayKey, 1) : dayKey, hh, mm);
}

const macroTargets = ({ kcal, p, c, f, fiber }: Targets) => ({ kcal, p, c, f, fiber });

export interface DayView {
  dayKey: string;
  meals: StoredMeal[];
  totals: MealTotals;
  workouts: StoredWorkout[];
  closed: boolean;
  facts: DayFacts;
  quests: Quest[];
  planned: PlanDay | null; // today is a training day and nothing is logged yet
  targets: Targets;
}

export function lastPlanLetter(sql: SqlStorage, beforeMs?: number): PlanLetter | null {
  const list = allWorkouts(sql).filter((w) => beforeMs === undefined || w.at < beforeMs);
  for (let i = list.length - 1; i >= 0; i--) {
    const letter = planLetterOf(list[i].title);
    if (letter) return letter;
  }
  return null;
}

export function dayView(sql: SqlStorage, dayKey: string): DayView {
  const meals = mealsOfDay(sql, dayKey);
  const totals = dayTotals(meals);
  const workouts = workoutsOfDay(sql, dayKey);
  const closed = isDayClosed(sql, dayKey);
  const { plan, targets } = profileOf(sql);
  const planned = workouts.length === 0 && trainingWeekdays(plan).has(weekdayIndex(dayKey)) ? nextDay(plan, lastPlanLetter(sql)) : null;
  const facts: DayFacts = {
    mealsCount: meals.length,
    protein: totals.p,
    kcal: totals.kcal,
    workoutTitle: workouts[0]?.title ?? null,
    plannedTitle: planned?.title ?? null,
  };
  return { dayKey, meals, totals, workouts, closed, facts, quests: quests(facts, targets, rulesOf(sql)), planned, targets };
}

function sugarText(t: MealTotals): string {
  const amount = (v?: number, partial?: boolean) => v == null ? "nezjištěno" : `${partial ? "alespoň " : ""}${czNum(v, 1)} g`;
  return `Cukry ${amount(t.sugars, t.sugarsPartial)}, z toho volné ${amount(t.freeSugars, t.freeSugarsPartial)}.`;
}

/** Short text of a day for the agent: meals with ids, totals, remaining, training. */
export function dayDigest(sql: SqlStorage, dayKey: string, today: boolean): string {
  const v = dayView(sql, dayKey);
  const label = today ? `Dnes (${dayKey})` : `Den ${dayKey}`;
  const meals = v.meals.length
    ? v.meals
        .map((m) => {
          const t = mealTotals(m);
          const left = m.leftover ? `, zbytek ${fractionLabel(m.leftover.fraction)}` : "";
          return `${m.id} ${hhmm(m.at)} ${m.title} ${t.kcal} kcal (${t.range.low}-${t.range.high}), ${t.p} g B, snědeno ${fractionLabel(m.eatenFraction)}${left}. ${sugarText(t)}`;
        })
        .join("; ")
    : "zatím žádné jídlo";
  const t = v.totals;
  const training = v.workouts.length
    ? `Trénink zapsán: ${v.workouts.map((w) => `${w.id} ${w.title}`).join(", ")}.`
    : v.planned
      ? `Podle plánu dnes ${v.planned.title}.`
      : "Dnes volno od fitka.";
  return (
    `${label}: ${meals}. Součet ${t.kcal} kcal (${t.range.low}-${t.range.high}), B ${t.p} g, S ${t.c} g, T ${t.f} g, vláknina ${t.fiber} g. ${sugarText(t)}${nutrientText(t)} ` +
    `Zbývá ${v.targets.kcal - t.kcal} kcal a ${v.targets.p - t.p} g bílkovin. ${training} ${v.closed ? "Den je uzavřený." : "Den je otevřený."}`
  );
}

// ---------- today ----------

export type BriefRow = {
  id: string;
  day_key: string;
  at: number;
  status: string;
  title: string;
  body: string;
  planned_at: number | null;
};

export function briefsOfDay(sql: SqlStorage, dayKey: string): BriefRow[] {
  return sql.exec<BriefRow>("SELECT * FROM briefs WHERE day_key = ? ORDER BY at", dayKey).toArray();
}

export function timelineOf(sql: SqlStorage, v: DayView, briefs: BriefRow[]): Timeline {
  const events: TimelineEvent[] = [];
  for (const m of v.meals) {
    events.push({ id: `e_${m.id}`, at: isoLocal(m.at), kind: "meal", label: m.title, kcal: mealTotals(m).kcal, ref: m.id });
    if (m.leftover?.plannedAt) {
      events.push({ id: `e_lo_${m.id}`, at: isoLocal(m.leftover.plannedAt), kind: "leftover", label: m.leftover.label, ref: m.id });
    }
  }
  for (const w of v.workouts) events.push({ id: `e_${w.id}`, at: isoLocal(w.at), kind: "gym", label: w.title, ref: w.id });
  if (v.planned) {
    events.push({ id: "e_gym_plan", at: isoLocal(plannedAt(sql, v.dayKey)), kind: "planned", label: v.planned.title });
  }
  for (const b of briefs) {
    if (b.status === "accepted" && b.planned_at) events.push({ id: `e_${b.id}`, at: isoLocal(b.planned_at), kind: "planned", label: b.title });
  }
  const ms = (iso: string) => Date.parse(iso);
  events.sort((a, b) => ms(a.at) - ms(b.at));
  let start = localToMs(v.dayKey, 13, 0);
  let end = localToMs(addDays(v.dayKey, 1), 6, 0);
  if (events.length) {
    start = Math.min(start, ms(events[0].at));
    end = Math.max(end, ms(events[events.length - 1].at));
  }
  return { start: isoLocal(start), end: isoLocal(end), events };
}

export function activeBrief(briefs: BriefRow[]): Brief | null {
  const b = [...briefs].reverse().find((x) => x.status === "active");
  if (!b) return null;
  return {
    id: b.id,
    title: b.title,
    body: b.body,
    actions: [
      { id: "accept", label: "Beru" },
      { id: "another", label: "Chci jiný návrh" },
    ],
  };
}

export function buildToday(sql: SqlStorage, now: number, mascot: Today["mascot"]): Today {
  const dayKey = dayKeyOf(now);
  const v = dayView(sql, dayKey);
  const briefs = briefsOfDay(sql, dayKey);
  const { range: kcalRange, ...macros } = v.totals;
  const streak = computeStreak({ activeDays: activeDays(sql), today: dayKey, todayClosed: v.closed }).streak;
  const foodPlan = v.closed ? null : mealPlan(sql, dayKey, v.totals, v.targets, pantryForPlan(sql, now));
  let workout: Today["workout"] = null;
  if (v.workouts.length) {
    const w = v.workouts[v.workouts.length - 1];
    workout = { id: w.id, title: w.title, at: isoLocal(w.at), status: "done" };
  } else if (v.planned) {
    workout = { id: `plan_${v.planned.letter}`, title: v.planned.title, at: isoLocal(plannedAt(sql, dayKey)), status: "planned" };
  }
  return {
    dayKey,
    now: isoLocal(now),
    closed: v.closed,
    targets: macroTargets(v.targets),
    freeSugarLimits: freeSugarLimits(v.targets.kcal),
    totals: { ...macros, kcalRange },
    remaining: { kcal: v.targets.kcal - v.totals.kcal, p: v.targets.p - v.totals.p },
    timeline: timelineOf(sql, v, briefs),
    brief: activeBrief(briefs),
    ...(foodPlan?.meals.length ? { foodPlan } : {}),
    quests: v.quests,
    streak,
    rank: rank(totalXp(sql)),
    mascot,
    meals: v.meals.map((m) => {
      const t = mealTotals(m);
      return { id: m.id, at: isoLocal(m.at), title: m.title, kcal: t.kcal, p: t.p, confidence: m.confidence };
    }),
    workout,
  };
}

// ---------- training ----------

function sessionsOf(list: StoredWorkout[], name: string): ExerciseLog[] {
  const out: ExerciseLog[] = [];
  for (const w of list) {
    const ex = w.exercises.find((e) => e.name === name);
    if (ex && ex.sets.length) out.push(ex);
  }
  return out;
}

export function toWorkout(w: StoredWorkout, all: StoredWorkout[]): Workout {
  const index = all.findIndex((x) => x.id === w.id);
  const earlier = (index >= 0 ? all.slice(0, index) : all.filter((x) => x.at < w.at)).reverse();
  const out: Workout = {
    id: w.id,
    at: isoLocal(w.at),
    dayKey: w.dayKey,
    title: w.title,
    exercises: w.exercises.map((ex) => {
      const cmp = compareExercise(ex, sessionsOf(earlier, ex.name));
      const result: Workout["exercises"][number] = { name: ex.name, sets: ex.sets };
      if (cmp.prev) result.prev = cmp.prev;
      if (cmp.badge) result.badge = cmp.badge;
      return result;
    }),
  };
  if (w.durationMin !== undefined) out.durationMin = w.durationMin;
  if (w.effort !== undefined) out.effort = w.effort;
  if (w.transcriptEntryId) out.transcriptEntryId = w.transcriptEntryId;
  return out;
}

export function nextWorkout(sql: SqlStorage, now: number): NonNullable<Training["next"]> {
  const all = allWorkouts(sql);
  const today = dayKeyOf(now);
  const { plan } = profileOf(sql);
  const day = nextDay(plan, lastPlanLetter(sql));
  const weekdays = trainingWeekdays(plan);
  const week = all.length ? Math.floor(daysBetween(all[0].dayKey, today) / 7) + 1 : 1;
  let when: string | undefined;
  const trainedToday = all.some((w) => w.dayKey === today);
  if (!trainedToday && weekdays.has(weekdayIndex(today))) when = "dnes";
  else {
    for (let i = 1; i <= 7; i++) {
      const d = addDays(today, i);
      if (weekdays.has(weekdayIndex(d))) {
        when = i === 1 ? "zítra" : WEEKDAY_LONG[weekdayIndex(d)];
        break;
      }
    }
  }
  const exercises = planExercises(day, week, all);
  const next: NonNullable<Training["next"]> = { title: day.title, exercises };
  if (when) next.when = when;
  return next;
}

function planExercises(day: PlanDay, week: number, all: StoredWorkout[]) {
  return day.exercises.map((x, i) => {
    const sets = setsForWeek(day, i, week);
    const history = sessionsOf(all, x.name);
    const last = history[history.length - 1];
    if (!last) return { name: x.name, target: `${sets} × ${x.lo}-${x.hi}`, note: "první zápis: váha s rezervou 2-3 opakování" };
    const kg = Math.max(...last.sets.map((s) => s.kg));
    const atTop = last.sets.filter((s) => s.kg === kg);
    const def = exerciseDef(x.name);
    const step = def?.step ?? 2.5;
    if (atTop.length >= sets && atTop.every((s) => s.reps >= x.hi)) {
      if (def?.body && kg === 0) return { name: x.name, target: `${sets} × ${x.lo}-${x.hi} @ 0 kg`, note: "Horní hranice splněná. Zpomal pohyb dolů, nebo zkus těžší variantu." };
      return { name: x.name, target: `${sets} × ${x.lo} @ ${czNum(kg + step, 2)} kg`, note: `horní hranice splněná, přidej ${czNum(step, 2)} kg` };
    }
    const previous = `Minule ${atTop.map((s) => s.reps).join(" / ")} opak.`;
    if (atTop.some((s) => s.reps < x.lo)) {
      return {
        name: x.name,
        target: `${sets} × ${x.lo}-${x.hi}`,
        note: `${previous} při ${czNum(kg, 2)} kg. Zkus lehčí váhu, ať zvládneš aspoň ${x.lo} v každé sérii.`,
      };
    }
    return {
      name: x.name,
      target: `${sets} × ${x.lo}-${x.hi} @ ${czNum(kg, 2)} kg`,
      note: previous,
    };
  });
}

export function buildTraining(sql: SqlStorage, now: number): Training {
  const all = allWorkouts(sql);
  const latestStored = all[all.length - 1];
  const letter = latestStored?.dayKey === dayKeyOf(now) ? planLetterOf(latestStored.title) : null;
  const current = letter ? planDay(profileOf(sql).plan, letter) : undefined;
  const week = current ? Math.floor(daysBetween(all[0].dayKey, latestStored.dayKey) / 7) + 1 : 1;
  return {
    dayStarts: dayStartsOf(sql),
    ...(current ? { currentPlan: { title: current.title, exercises: planExercises(current, week, all.slice(0, -1)) } } : {}),
    next: nextWorkout(sql, now),
    latest: latestStored ? toWorkout(latestStored, all) : null,
    history: [...all]
      .reverse()
      .slice(0, 50)
      .map((w) => {
        const h: Training["history"][number] = { id: w.id, at: isoLocal(w.at), title: w.title, volumeKg: volumeKg(w.exercises) };
        if (w.effort !== undefined) h.effort = w.effort;
        return h;
      }),
    coachNote: latestStored?.coachNote ?? null,
    log: tapLog(all, dayKeyOf(now)),
  };
}

/** What a tap needs without asking anyone: today's sets, and the last earlier session of every lift. */
function tapLog(all: StoredWorkout[], today: string): NonNullable<Training["log"]> {
  const sets = new Map<string, NonNullable<Training["log"]>["today"][number]["sets"]>();
  const recent = new Map<string, NonNullable<Training["log"]>["recent"][number]>();
  for (const w of all) {
    for (const ex of w.exercises) {
      if (!ex.sets.length || exerciseDef(ex.name)?.step === 0) continue;
      if (w.dayKey === today) {
        sets.set(ex.name, [...(sets.get(ex.name) ?? []), ...ex.sets.map(({ kg, reps, id }) => (id ? { kg, reps, id } : { kg, reps }))]);
      } else {
        recent.delete(ex.name); // a later session replaces the earlier one and moves to the end
        recent.set(ex.name, { name: ex.name, dayKey: w.dayKey, sets: ex.sets.map(({ kg, reps }) => ({ kg, reps })) });
      }
    }
  }
  return { dayKey: today, today: [...sets].map(([name, list]) => ({ name, sets: list })), recent: [...recent.values()].reverse() };
}

// ---------- progress ----------

import type { ProgressDay } from "../../spec/api";
import { kcalInRange } from "./gamelogic";

export function weightPoints(sql: SqlStorage): { dayKey: string; kg: number }[] {
  const rows = sql.exec<{ day_key: string; kg: number }>("SELECT day_key, kg FROM weights ORDER BY at").toArray();
  const byDay = new Map<string, number>();
  for (const r of rows) byDay.set(r.day_key, r.kg);
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dayKey, kg]) => ({ dayKey, kg: round(kg, 1) }));
}

/** The waist by days, the last measure of a day counts. */
function waistOf(sql: SqlStorage): NonNullable<Progress["waist"]> {
  const byDay = new Map(sql.exec<{ day_key: string; cm: number }>("SELECT day_key, cm FROM waists ORDER BY at").toArray().map((r) => [r.day_key, r.cm]));
  const points = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([dayKey, cm]) => ({ dayKey, cm }));
  return { points, latest: points.at(-1)?.cm ?? null };
}

export function buildProgress(sql: SqlStorage, now: number, weeklySummary: string | null): Progress {
  const today = dayKeyOf(now);
  const active = activeDays(sql);
  const first = [...active].sort()[0] ?? null;
  // Include today in the lookup even when it subsequently falls outside the window.
  const closed = new Set(sql.exec<{ day_key: string }>(
    "SELECT day_key FROM day_closes WHERE day_key BETWEEN ? AND ?", addDays(today, -7), today,
  ).toArray().map((r) => r.day_key));
  const closedToday = closed.has(today);
  const windowEnd = closedToday ? today : addDays(today, -1);
  const windowStart = addDays(windowEnd, -6);
  const points = weightPoints(sql);
  const trend = weightTrend(points);
  const all = allWorkouts(sql);
  const profile = profileOf(sql);

  const target = targetsView(sql, now);

  let checkin: Progress["checkin"] = null;
  if (first) {
    const meals = mealsBetween(sql, windowStart, windowEnd);
    const byDay = new Map<string, StoredMeal[]>();
    for (const m of meals) byDay.set(m.dayKey, [...(byDay.get(m.dayKey) ?? []), m]);
    const sessions = new Map<string, number>();
    for (const w of all) {
      if (w.dayKey >= windowStart && w.dayKey <= windowEnd) sessions.set(w.dayKey, (sessions.get(w.dayKey) ?? 0) + 1);
    }
    const detailDays = Array.from({ length: 7 }, (_, i): ProgressDay => {
      const dayKey = addDays(windowStart, i);
      const list = byDay.get(dayKey);
      const status = closed.has(dayKey) ? "closed" : active.has(dayKey) ? "open" : "missing";
      const workouts = sessions.get(dayKey) ?? (status === "closed" ? 0 : null);
      if (!list) return { dayKey, status, workouts, totals: null, kcalInRange: null };
      const { range, nutrients, nutrientsPartial, ...totals } = dayTotals(list);
      return { dayKey, status, workouts, totals, kcalInRange: status === "closed" ? kcalInRange(totals.kcal, list.length, profile.targets.kcal) : null };
    });
    const totals = detailDays.flatMap((d) => d.status === "closed" && d.totals ? [d.totals] : []);
    const daysLogged = totals.length;
    const avgKcal = daysLogged ? Math.round(totals.reduce((s, t) => s + t.kcal, 0) / daysLogged) : 0;
    const avgP = daysLogged ? Math.round(totals.reduce((s, t) => s + t.p, 0) / daysLogged) : 0;
    const v = verdict({
      daysSinceStart: daysBetween(first, today),
      daysLogged,
      avgP,
      proposed: target.advice.kcal,
      proteinMin: profile.targets.proteinRange[0],
    });
    checkin = {
      week: Math.floor(daysBetween(first, today) / 7) + 1,
      weeksTotal: 12,
      daysLogged,
      avgKcal,
      avgP,
      verdict: v,
      days: detailDays.map((d) => ({ dayKey: d.dayKey, logged: d.status === "closed" && !!d.totals })),
      detail: {
        todayOpen: !closedToday,
        targets: macroTargets(profile.targets),
        workoutTarget: profile.plan.length,
        days: detailDays,
      },
      summary: weeklySummary ?? "",
    };
  }

  // The lifts trained most: repeated ones first, big lifts before isolation, then how often in the last four weeks.
  const recent = addDays(today, -27);
  const byLift = new Map<string, { log: ExerciseLog; dayKey: string }[]>();
  for (const w of all) {
    for (const log of w.exercises) {
      if (!log.sets.length || exerciseDef(log.name)?.step === 0) continue;
      byLift.set(log.name, [...(byLift.get(log.name) ?? []), { log, dayKey: w.dayKey }]);
    }
  }
  const strength: Progress["strength"] = [...byLift]
    .map(([name, sessions]) => {
      const shown = sessions.slice(-6);
      const unit = shown.some((x) => bestReps(x.log.sets) > 0) ? ("reps" as const) : ("kg" as const);
      const series = shown.map((x) => (unit === "reps" ? Math.max(...x.log.sets.map((set) => set.reps)) : Math.round(bestE1rm(x.log.sets))));
      return {
        name,
        unit,
        series,
        repeated: sessions.length > 1 ? 1 : 0,
        main: MAIN_LIFTS.has(name) ? 1 : 0,
        often: sessions.filter((x) => x.dayKey >= recent).length,
        last: sessions[sessions.length - 1].dayKey,
      };
    })
    .filter((x) => x.often > 0)
    .sort((a, b) => b.main * b.repeated - a.main * a.repeated || b.repeated - a.repeated || b.main - a.main || b.often - a.often || b.last.localeCompare(a.last))
    .slice(0, 4)
    .map(({ name, unit, series }) => {
      const e1rm = series[series.length - 1];
      return { name, unit, e1rm, series, changePct: series[0] ? Math.round(((e1rm - series[0]) / series[0]) * 100) : 0 };
    });

  return {
    targets: target,
    checkin,
    weight: { points, trend, latest: points.length ? points[points.length - 1].kg : null, change4w: trendChange(trend, 28) },
    waist: waistOf(sql),
    looks: { photos: [], routines: [] },
    strength,
  };
}

// ---------- export ----------

const CONFIDENCE_CZ = { low: "nízká", mid: "střední", high: "vysoká" } as const;
const cell = (s: string) => plainDashes(s).replace(/\|/g, "/").replace(/\s+/g, " ").trim();

export function exportMarkdown(sql: SqlStorage, dayKey: string, now: number): string {
  const v = dayView(sql, dayKey);
  const all = allWorkouts(sql);
  const lines: string[] = [];
  lines.push(`# ${WEEKDAY_TITLE[weekdayIndex(dayKey)]} ${czechDate(dayKey)}`);
  lines.push("");
  const status = v.closed ? "**Uzavřeno.**" : dayKey === dayKeyOf(now) ? "**Rozepsáno.**" : "**Neuzavřeno.**";
  lines.push(`${status} Export z MOG OPS, logický den od ${dayStartHour(dayKey)}:00 (Praha). Jen pro čtení.`);
  lines.push("");
  lines.push("## Jídla");
  lines.push("");
  if (v.meals.length === 0) {
    lines.push("Žádné zapsané jídlo.");
  } else {
    lines.push("| Čas | Položka | Porce | Odhad celé porce | B / S / T v g | Snědeno |");
    lines.push("|---|---|---|---:|---:|---|");
    for (const m of v.meals) {
      for (const it of m.items) {
        const name = it.dbId ? `${it.dbId} · ${cell(it.name)}` : cell(it.name);
        const eaten = it.tag === "leftover" ? "na potom" : fractionLabel(m.eatenFraction);
        lines.push(
          `| ${hhmm(m.at)} | ${name} | ${cell(it.portion)} | ${czNum(it.kcal)} (${czNum(it.range.low)}-${czNum(it.range.high)}) kcal | ${it.p} / ${it.c} / ${it.f} | ${eaten} |`,
        );
      }
    }
    lines.push("");
    for (const m of v.meals) {
      const t = mealTotals(m);
      const left = m.leftover ? ` Zbytek: ${cell(m.leftover.label)}.` : "";
      lines.push(`- ${hhmm(m.at)} ${cell(m.title)}: ${czNum(t.kcal)} kcal (${czNum(t.range.low)}-${czNum(t.range.high)}), ${t.p} g bílkovin, jistota ${CONFIDENCE_CZ[m.confidence]}. ${sugarText(t)}${nutrientText(t)}${left}`);
    }
    const t = v.totals;
    lines.push("");
    lines.push(
      `**Snědeno za den:** ${czNum(t.kcal)} kcal (${czNum(t.range.low)}-${czNum(t.range.high)}), ${t.p} g bílkovin, ${t.c} g sacharidů, ${t.f} g tuku, ${t.fiber} g vlákniny. ${sugarText(t)}${nutrientText(t)} Cíl ${czNum(v.targets.kcal)} kcal a ${v.targets.p} g bílkovin.`,
    );
  }
  lines.push("");
  lines.push("## Trénink");
  lines.push("");
  if (v.workouts.length === 0) lines.push(v.planned ? `Nezapsán. Podle plánu ${v.planned.title}.` : "Volno od fitka.");
  for (const w of v.workouts) {
    const wk = toWorkout(w, all);
    const meta = [w.durationMin ? `${w.durationMin} min` : "", w.effort ? `námaha ${w.effort}/5` : ""].filter(Boolean).join(", ");
    lines.push(`**${cell(w.title)}** ${hhmm(w.at)}${meta ? `, ${meta}` : ""}`);
    lines.push("");
    lines.push("| Cvik | Série | Oproti minule |");
    lines.push("|---|---|---|");
    for (const ex of wk.exercises) {
      const sets = ex.sets
        .map((s) => `${czNum(s.kg, 2)} kg × ${s.reps}${s.rir !== undefined ? ` (rezerva ${s.rir})` : ""}${s.toFailure ? " (na doraz)" : ""}`)
        .join(", ");
      const prev = ex.prev ? `${ex.badge?.label ?? ""} (minule ${czNum(ex.prev.kg, 2)} kg × ${ex.prev.reps.join("/")})` : "první zápis";
      lines.push(`| ${cell(ex.name)} | ${sets} | ${prev.trim()} |`);
    }
    if (w.coachNote) {
      lines.push("");
      lines.push(`Příště: ${cell(w.coachNote.title)}. ${cell(w.coachNote.body)}`);
    }
    lines.push("");
  }
  const weights = sql.exec<{ kg: number; at: number }>("SELECT kg, at FROM weights WHERE day_key = ? ORDER BY at", dayKey).toArray();
  const looks = sql.exec<{ kind: string; at: number }>("SELECT kind, at FROM looks WHERE day_key = ? ORDER BY at", dayKey).toArray();
  if (weights.length || looks.length) {
    lines.push("## Váha a vzhled");
    lines.push("");
    for (const w of weights) lines.push(`- Váha ${czNum(w.kg, 1)} kg v ${hhmm(w.at)}.`);
    const LOOKS: Record<string, string> = { skin_am: "Pleť ráno", skin_pm: "Pleť večer", haircut: "Střih", photo: "Fotka vzhledu" };
    for (const l of looks) lines.push(`- ${LOOKS[l.kind] ?? l.kind} v ${hhmm(l.at)}.`);
    lines.push("");
  }
  lines.push("## Mise");
  lines.push("");
  for (const q of v.quests) lines.push(`- ${cell(q.label)}: ${q.done ? "splněno" : `${Math.round(q.progress * 100)} %`} (${q.xp} XP)`);
  const xpRows = sql.exec<{ label: string; xp: number }>("SELECT label, xp FROM xp WHERE day_key = ? ORDER BY at", dayKey).toArray();
  if (xpRows.length) {
    lines.push("");
    lines.push(`XP za den: ${xpRows.reduce((s, r) => s + r.xp, 0)} (${xpRows.map((r) => `${cell(r.label)} +${r.xp}`).join(", ")}).`);
  }
  lines.push("");
  return lines.join("\n");
}
