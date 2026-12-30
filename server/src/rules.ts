// The stored rules of the game and the hour a day starts at.
import { DEFAULT_RULES, OLD_DAY_START, type DayStart, type Rules } from "../../spec/rules";
import { getKv, setKv } from "./store";
import { addDays, dayKeyOf, setDayStarts } from "./time";

const RULES = "rules";
const STARTS = "day_starts";

export function rulesOf(sql: SqlStorage): Rules {
  const saved = getKv<Partial<Rules>>(sql, RULES);
  return { ...DEFAULT_RULES, ...saved, xp: { ...DEFAULT_RULES.xp, ...saved?.xp } };
}
export const saveRules = (sql: SqlStorage, rules: Rules): void => setKv(sql, RULES, rules);

export const dayStartsOf = (sql: SqlStorage): DayStart[] => getKv<DayStart[]>(sql, STARTS) ?? [];

/** Once per storage, when it wakes: a diary already in use keeps its 9:00, a new one starts at midnight. */
export function openDayStarts(sql: SqlStorage, inUse: boolean): void {
  if (getKv(sql, STARTS) === undefined) setKv(sql, STARTS, inUse ? [OLD_DAY_START] : []);
  setDayStarts(dayStartsOf(sql));
}

/** From the next day on. The running day and the past keep their hour, so nothing already logged changes its day. */
export function saveDayStart(sql: SqlStorage, hour: number, now: number): string {
  const from = addDays(dayKeyOf(now), 1);
  const starts = [...dayStartsOf(sql).filter((s) => s.from < from), { from, hour }];
  setKv(sql, STARTS, starts);
  setDayStarts(starts);
  return from;
}
