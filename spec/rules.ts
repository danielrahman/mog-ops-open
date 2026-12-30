// What the person may change about the game and the day: when a day starts, the missions and the XP. Pure data and
// functions, shared by the server and the app. The defaults are in game.ts.
import { DAY_START_HOUR, MISSIONS, XP } from './game.ts';

export const DEFAULT_XP = {
  meal: XP.meal as number,
  workout: XP.workout as number,
  record: XP.record as number,
  weight: XP.weight as number,
  kcalInRange: XP.kcalInRange as number,
  dayClosed: XP.dayClosed as number,
  streakBonusCap: XP.streakBonusCap as number,
  missionMeals: MISSIONS.meals.xp as number,
  missionTraining: MISSIONS.training.xp as number,
  missionProtein: MISSIONS.protein.xp as number,
};
export type XpKey = keyof typeof DEFAULT_XP;

export interface Rules {
  mealsMission: number; // how many meals the mission asks for, 0 turns it off
  trainingMission: boolean;
  proteinMission: boolean;
  trainingTime: string; // "16:30", where Dnes puts a planned workout
  xp: Record<XpKey, number>;
}

export const DEFAULT_RULES: Rules = { mealsMission: MISSIONS.meals.target, trainingMission: true, proteinMission: true, trainingTime: '16:30', xp: DEFAULT_XP };

/** Storages from before the hour could be chosen were lived with days from 9:00. */
export const OLD_DAY_START: DayStart = { from: '2026-01-01', hour: 9 };

/** From this day on a day starts at this hour. Older days keep the hour they were lived with. */
export interface DayStart {
  from: string; // DayKey
  hour: number;
}

/** The hour the day `key` starts at. `starts` is in order. */
export const startHour = (starts: readonly DayStart[] | undefined, key: string): number => (starts ?? []).findLast((s) => s.from <= key)?.hour ?? DAY_START_HOUR;
