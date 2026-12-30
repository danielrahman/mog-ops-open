// The training plan from the profile (spec/profile.ts): which day comes next, sets by week, canonical exercise names.
import { EXERCISES, findExercise, type ExerciseDef } from "../../spec/exercises";
import { LETTERS, type PlanDay, type PlanLetter } from "../../spec/profile";
export { EXERCISES, type ExerciseDef, type PlanDay, type PlanLetter };

/** Big lifts worth watching in Progres. Which of them show is decided by what the person really trains. */
export const MAIN_LIFTS = new Set([
  "Bench Press", "Pull-up", "Chest Press", "Lat Pulldown", "Leg Press", "Shoulder Press", "Chest-Supported Row", "Lever Row", "Seated Cable Row",
  "Incline Dumbbell Press", "Incline Bench Press", "Dumbbell Bench Press", "Smith Machine Incline Bench Press", "Romanian Deadlift",
  "Barbell Romanian Deadlift", "Deadlift", "Hack Squat", "Dip", "Chin-up", "Dumbbell Shoulder Press", "Barbell Squat", "Hip Thrust", "Goblet Squat",
  "Dumbbell Floor Press", "One-Arm Dumbbell Row", "Bent-Over Dumbbell Row", "Push-up", "Inverted Row",
]);

/** Canonical short name for an exercise as said or written; unknown names stay as given. */
export function canonicalExercise(name: string): string {
  const hit = findExercise(name);
  if (hit) return hit.name;
  const trimmed = name.trim().replace(/\s+/g, " ");
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function exerciseDef(name: string): ExerciseDef | undefined {
  const hit = findExercise(name);
  return hit?.name === name ? hit : undefined;
}

export const trainingWeekdays = (plan: PlanDay[]): Set<number> => new Set(plan.map((d) => d.weekday));

export const planDay = (plan: PlanDay[], letter: PlanLetter): PlanDay | undefined => plan.find((d) => d.letter === letter);

/** The letter in a workout's title. A letter the current plan does not have still counts as "some earlier day". */
export function planLetterOf(title: string): PlanLetter | null {
  const m = /tr[eé]nink\s+([a-f])\b/i.exec(title) ?? /^\s*([a-f])\s*$/i.exec(title);
  return m ? (m[1].toUpperCase() as PlanLetter) : null;
}

/** The plan's days go round; after a letter the plan no longer has, it starts again. */
export function nextDay(plan: PlanDay[], last: PlanLetter | null): PlanDay {
  const i = last ? plan.findIndex((d) => d.letter === last) : -1;
  return plan[(i + 1) % plan.length];
}

/** Sets per exercise in plan week `week` (1-based): week 1 the first four x2 and the rest x1, week 2 all x2. */
export function setsForWeek(day: PlanDay, index: number, week: number): number {
  const full = day.exercises[index].sets;
  if (week <= 1) return index < 4 ? Math.min(2, full) : 1;
  if (week === 2) return Math.min(2, full);
  return full;
}

export function planText(plan: PlanDay[]): string {
  return plan
    .map(
      (d) =>
        `${d.title} (${["pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota", "neděle"][d.weekday]}): ` +
        d.exercises.map((x) => `${x.name} ${x.sets} × ${x.lo}-${x.hi}`).join(", "),
    )
    .join("\n");
}

export const planOrder = (plan: PlanDay[]): string => LETTERS.slice(0, plan.length).join(", ");
