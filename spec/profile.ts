// Who the app is for: targets, the goal and the training plan. The setup writes it, the server keeps it and everything
// else (the coach's prompt, the missions, the meal plan, Fitko) reads it. Pure data and pure functions.
import { findExercise, inLibrary } from './exercises.ts';
import { GROUPS, type Group } from './library.ts';
import { TARGETS } from './game.ts';

export type Goal = 'cut' | 'keep' | 'gain';
export type Gear = 'gym' | 'dumbbells' | 'bodyweight';
export type PlanLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export const LETTERS: PlanLetter[] = ['A', 'B', 'C', 'D', 'E', 'F'];

export interface Targets {
  kcal: number;
  p: number;
  c: number;
  f: number;
  fiber: number;
  proteinRange: readonly [number, number]; // the mission counts from the first number
}

export interface PlanExercise {
  name: string;
  sets: number;
  lo: number;
  hi: number;
}

export interface PlanDay {
  letter: PlanLetter;
  title: string;
  weekday: number; // Monday = 0
  exercises: PlanExercise[];
}

export interface Profile {
  name: string; // what the coach calls the person; may be empty
  goal: Goal;
  note: string; // free text for the coach: tastes, limits, injuries
  targets: Targets;
  gear: Gear;
  plan: PlanDay[];
}

// ---------- exercises by muscle, for the plan and its swaps ----------

export type Muscle = 'chest' | 'back' | 'legs' | 'hams' | 'shoulders' | 'rear' | 'biceps' | 'triceps' | 'calves' | 'core';
export const MUSCLES: Record<Muscle, string> = {
  chest: 'Prsa', back: 'Záda', legs: 'Stehna', hams: 'Zadní stehna a zadek', shoulders: 'Ramena', rear: 'Zadní ramena',
  biceps: 'Biceps', triceps: 'Triceps', calves: 'Lýtka', core: 'Břicho',
};

// Best first. What a lift needs: a gym has everything, dumbbells include a bench-free floor, bodyweight at most a bar.
const BY_MUSCLE: Record<Muscle, Record<Gear, string[]>> = {
  chest: {
    gym: ['Chest Press', 'Bench Press', 'Incline Dumbbell Press', 'Dumbbell Bench Press', 'Incline Bench Press', 'Incline Chest Press', 'Smith Machine Incline Bench Press', 'Dip'],
    dumbbells: ['Dumbbell Floor Press', 'Dumbbell Bench Press', 'Incline Dumbbell Press'],
    bodyweight: ['Push-up', 'Incline Push-up'],
  },
  back: {
    gym: ['Lat Pulldown', 'Chest-Supported Row', 'Seated Cable Row', 'Lever Row', 'Assisted Pull-up'],
    dumbbells: ['One-Arm Dumbbell Row', 'Bent-Over Dumbbell Row'],
    bodyweight: ['Inverted Row', 'Pull-up', 'Chin-up', 'Superman'],
  },
  legs: {
    gym: ['Leg Press', 'Barbell Squat', 'Hack Squat'],
    dumbbells: ['Goblet Squat', 'Dumbbell Lunge'],
    bodyweight: ['Bodyweight Squat', 'Split Squat'],
  },
  hams: {
    gym: ['Seated Leg Curl', 'Lying Leg Curl', 'Hip Thrust', 'Barbell Romanian Deadlift', 'Deadlift', 'Back Extension', 'Reverse Hyperextension'],
    dumbbells: ['Romanian Deadlift'],
    bodyweight: ['Glute Bridge', 'Single-Leg Glute Bridge'],
  },
  shoulders: {
    gym: ['Shoulder Press', 'Machine Lateral Raise', 'Cable Lateral Raise'],
    dumbbells: ['Dumbbell Shoulder Press', 'Lateral Raise', 'Neutral-Grip Dumbbell Press'],
    bodyweight: [],
  },
  rear: { gym: ['Reverse Pec Deck'], dumbbells: ['Chest-Supported Reverse Fly'], bodyweight: [] },
  biceps: {
    gym: ['Cable Curl', 'EZ-Bar Curl', 'Machine Biceps Curl', 'Barbell Curl', 'Cable Hammer Curl'],
    dumbbells: ['Biceps Curl', 'Hammer Curl', 'Incline Dumbbell Curl'],
    bodyweight: [],
  },
  triceps: {
    gym: ['Triceps Pushdown', 'Machine Dip', 'Skull Crusher'],
    dumbbells: ['Dumbbell Triceps Extension'],
    bodyweight: ['Close-Grip Push-up', 'Bench Dip'],
  },
  calves: {
    gym: ['Standing Calf Raise', 'Seated Calf Raise', 'Leg Press Calf Raise'],
    dumbbells: ['Dumbbell Calf Raise'],
    bodyweight: [],
  },
  core: {
    gym: ['Cable Crunch', 'Machine Crunch', 'Decline Crunch', 'GHD Sit-up'],
    dumbbells: [],
    bodyweight: ['Crunch', 'Reverse Crunch', 'Dead Bug', 'Hanging Knee Raise', 'Hanging Leg Raise'],
  },
};

const MUSCLE_OF = new Map<string, Muscle>();
for (const [muscle, sets] of Object.entries(BY_MUSCLE) as [Muscle, Record<Gear, string[]>][]) {
  for (const names of Object.values(sets)) for (const name of names) MUSCLE_OF.set(name, muscle);
}

export const muscleOf = (name: string): Muscle | null => {
  const group = groupOf(name);
  return group && group in MUSCLES ? (group as Muscle) : null;
};

/** What an exercise trains, also for the library's groups that are not a plan's muscle. */
export const groupOf = (name: string): Group | null => MUSCLE_OF.get(findExercise(name)?.name ?? name) ?? inLibrary(name)?.group ?? null;
export const groupLabel = (name: string): string => {
  const group = groupOf(name);
  return group ? GROUPS[group] : 'Vlastní cvik';
};

/** The least equipment one of the 75 or a library exercise needs. */
export function gearOf(name: string): Gear {
  const own = inLibrary(name);
  if (own) return own.tool === 'body' ? 'bodyweight' : own.tool === 'dumbbell' ? 'dumbbells' : 'gym';
  const canonical = findExercise(name)?.name ?? name;
  return (['bodyweight', 'dumbbells'] as const).find((g) => Object.values(BY_MUSCLE).some((sets) => sets[g].includes(canonical))) ?? 'gym';
}
export const fitsGear = (name: string, gear: Gear): boolean => WITH[gear].includes(gearOf(name));

const WITH: Record<Gear, Gear[]> = { gym: ['gym', 'dumbbells', 'bodyweight'], dumbbells: ['dumbbells', 'bodyweight'], bodyweight: ['bodyweight'] };

/** Every lift the equipment allows for a muscle, the ones made for that equipment first. */
export const liftsFor = (muscle: Muscle, gear: Gear): string[] => WITH[gear].flatMap((g) => BY_MUSCLE[muscle][g]);

// ---------- plans ----------

const RANGE: Partial<Record<Group, [number, number]>> = {
  shoulders: [8, 12], rear: [12, 20], biceps: [10, 15], triceps: [10, 15], calves: [10, 15], core: [10, 15], forearms: [10, 15], neck: [10, 15],
};
const RAISE = new Set(['Lateral Raise', 'Machine Lateral Raise', 'Cable Lateral Raise']);

/** Sets and repetitions a lift starts with. */
export function dose(name: string, sets = 2): PlanExercise {
  const def = findExercise(name);
  const muscle = groupOf(name);
  const [lo, hi] = RAISE.has(name) ? [12, 20] : def?.body && muscle !== 'back' ? [8, 20] : def?.body ? [5, 12] : (muscle && RANGE[muscle]) ?? [8, 12];
  return { name: def?.name ?? name, sets, lo, hi };
}

const big = (name: string) => dose(name, 3);
const TEMPLATES: Record<Gear, Record<2 | 3 | 4, PlanExercise[][]>> = {
  gym: {
    2: [
      [big('Chest Press'), big('Chest-Supported Row'), big('Leg Press'), dose('Seated Leg Curl'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Triceps Pushdown')],
      [big('Lat Pulldown'), big('Incline Dumbbell Press'), { ...dose('Romanian Deadlift'), sets: 3, hi: 10 }, dose('Shoulder Press'), dose('Standing Calf Raise'), dose('Cable Crunch')],
    ],
    3: [
      [big('Chest Press'), big('Chest-Supported Row'), dose('Leg Press'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Triceps Pushdown'), dose('Cable Crunch')],
      [big('Lat Pulldown'), big('Incline Dumbbell Press'), { ...dose('Romanian Deadlift'), hi: 10 }, dose('Shoulder Press'), dose('Reverse Pec Deck'), dose('Standing Calf Raise')],
      [big('Chest Press'), big('Chest-Supported Row'), dose('Leg Press'), { ...dose('Seated Leg Curl'), lo: 10, hi: 15 }, dose('Lat Pulldown'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Triceps Pushdown')],
    ],
    4: [
      [big('Chest Press'), big('Chest-Supported Row'), dose('Shoulder Press'), dose('Lat Pulldown'), dose('Biceps Curl'), dose('Triceps Pushdown')],
      [big('Leg Press'), big('Seated Leg Curl'), dose('Standing Calf Raise'), dose('Cable Crunch')],
      [big('Lat Pulldown'), big('Incline Dumbbell Press'), dose('Seated Cable Row'), dose('Lateral Raise'), dose('Reverse Pec Deck'), dose('Triceps Pushdown')],
      [{ ...big('Romanian Deadlift'), hi: 10 }, big('Hack Squat'), dose('Seated Calf Raise'), dose('Decline Crunch')],
    ],
  },
  dumbbells: {
    2: [
      [big('Goblet Squat'), big('Dumbbell Floor Press'), big('One-Arm Dumbbell Row'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Crunch')],
      [big('Romanian Deadlift'), big('Dumbbell Shoulder Press'), big('Bent-Over Dumbbell Row'), dose('Dumbbell Lunge'), dose('Dumbbell Triceps Extension'), dose('Dumbbell Calf Raise')],
    ],
    3: [
      [big('Goblet Squat'), big('Dumbbell Floor Press'), big('One-Arm Dumbbell Row'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Crunch')],
      [big('Romanian Deadlift'), big('Dumbbell Shoulder Press'), big('Bent-Over Dumbbell Row'), dose('Dumbbell Triceps Extension'), dose('Dumbbell Calf Raise'), dose('Dead Bug')],
      [big('Dumbbell Lunge'), big('Push-up'), big('One-Arm Dumbbell Row'), dose('Lateral Raise'), dose('Hammer Curl'), dose('Dumbbell Triceps Extension')],
    ],
    4: [
      [big('Dumbbell Floor Press'), big('One-Arm Dumbbell Row'), dose('Lateral Raise'), dose('Biceps Curl'), dose('Dumbbell Triceps Extension')],
      [big('Goblet Squat'), big('Romanian Deadlift'), dose('Dumbbell Calf Raise'), dose('Crunch')],
      [big('Dumbbell Shoulder Press'), big('Bent-Over Dumbbell Row'), dose('Push-up'), dose('Hammer Curl'), dose('Dumbbell Triceps Extension')],
      [big('Dumbbell Lunge'), big('Glute Bridge'), dose('Dumbbell Calf Raise'), dose('Dead Bug')],
    ],
  },
  bodyweight: {
    2: [
      [big('Push-up'), big('Inverted Row'), big('Bodyweight Squat'), dose('Glute Bridge'), dose('Crunch')],
      [big('Split Squat'), big('Pull-up'), dose('Close-Grip Push-up'), dose('Single-Leg Glute Bridge'), dose('Superman'), dose('Dead Bug')],
    ],
    3: [
      [big('Push-up'), big('Inverted Row'), big('Bodyweight Squat'), dose('Glute Bridge'), dose('Crunch')],
      [big('Split Squat'), big('Pull-up'), dose('Bench Dip'), dose('Superman'), dose('Reverse Crunch')],
      [big('Close-Grip Push-up'), big('Inverted Row'), big('Split Squat'), dose('Single-Leg Glute Bridge'), dose('Dead Bug')],
    ],
    4: [
      [big('Push-up'), big('Inverted Row'), dose('Bench Dip'), dose('Crunch')],
      [big('Bodyweight Squat'), big('Glute Bridge'), dose('Superman'), dose('Dead Bug')],
      [big('Pull-up'), big('Close-Grip Push-up'), dose('Inverted Row'), dose('Reverse Crunch')],
      [big('Split Squat'), big('Single-Leg Glute Bridge'), dose('Superman'), dose('Crunch')],
    ],
  },
};
const WEEKDAYS: Record<2 | 3 | 4, number[]> = { 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4] };

export function planTemplate(gear: Gear, days: 2 | 3 | 4): PlanDay[] {
  return TEMPLATES[gear][days].map((exercises, i) => ({
    letter: LETTERS[i],
    title: `Trénink ${LETTERS[i]}`,
    weekday: WEEKDAYS[days][i],
    exercises: exercises.map((x) => ({ ...x })),
  }));
}

// ---------- targets ----------

const KCAL_PER_KG: Record<Goal, number> = { cut: 26, keep: 31, gain: 35 };

/** The mission starts a little below the target, on a round number: 150 g gives 130-150 g. */
export const proteinRange = (p: number): [number, number] => [Math.round((p * 0.87) / 5) * 5, p];

/** Fat about 28 % of energy, the rest of it carbs. */
export function targetsFrom(kcal: number, p: number): Targets {
  const f = Math.round((kcal * 0.28) / 9);
  return { kcal, p, f, c: Math.max(50, Math.round((kcal - 4 * p - 9 * f) / 4)), fiber: Math.max(20, Math.min(40, Math.round(kcal / 80))), proteinRange: proteinRange(p) };
}

/** A rough start from body weight alone. The weight trend corrects it later. */
export function suggestTargets(kg: number, goal: Goal): Targets {
  const kcal = Math.max(1500, Math.min(4500, Math.round((kg * KCAL_PER_KG[goal]) / 50) * 50));
  return targetsFrom(kcal, Math.max(70, Math.min(220, Math.round((kg * 1.8) / 5) * 5)));
}

export const DEFAULT_PROFILE: Profile = {
  name: '',
  goal: 'cut',
  note: '',
  targets: TARGETS,
  gear: 'gym',
  plan: planTemplate('gym', 3),
};
