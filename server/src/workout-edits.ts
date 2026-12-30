import { canonicalExercise } from "./plan";
import { allWorkouts, getWorkout, putWorkout, setKv, type StoredWorkout } from "./store";
import { isRecord, normalizeText } from "./util";

export type Lookup = { exercise?: string | null; dayKey?: string | null; workoutId?: string | null; offset?: number | null };
export type Edit = { workoutId: string; position: number; name: string; sets: number; action: "remove" | "rename" | "remove_set"; newName?: string | null; setNumber?: number | null };

export function history(sql: SqlStorage, q: Lookup) {
  const match = normalizeText(canonicalExercise(q.exercise ?? ""));
  const sessions = allWorkouts(sql).reverse().filter(w =>
    (!q.dayKey || w.dayKey === q.dayKey) && (!q.workoutId || w.id === q.workoutId) &&
    (!match || w.exercises.some(e => normalizeText(e.name) === match)));
  const start = Math.max(0, Math.floor(q.offset || 0));
  const rows = sessions.slice(start, start + 8).map(w => ({
    workoutId: w.id, dayKey: w.dayKey, title: w.title, effort: w.effort, durationMin: w.durationMin,
    exercises: w.exercises.map((e,i) => ({ position: i+1, ...e })),
  }));
  return JSON.stringify({ total: sessions.length, nextOffset: start + rows.length < sessions.length ? start + rows.length : null, sessions: rows });
}

// The position + name + set count also distinguish two rows that now share a canonical alias.
// Never infer that two sets are duplicates merely because their weight and reps match.
export function editExercise(sql: SqlStorage, id: string, args: unknown, now: number) {
  if (!isRecord(args) || !Number.isInteger(args.position) || typeof args.name !== "string" || !Number.isInteger(args.sets))
    return { error: "Vyber cvik podle position, name a počtu sérií z get_training." } as const;
  const w = getWorkout(sql, id);
  const index = Number(args.position)-1;
  const row = w?.exercises[index];
  if (!w || !row || row.name !== args.name || row.sets.length !== args.sets)
    return { error: "Cvik nebo série už nesedí. Načti znovu get_training." } as const;
  const previous = JSON.stringify(w);
  if (args.action === "rename") {
    const name = typeof args.newName === "string" ? canonicalExercise(args.newName) : "";
    if (!name || name.length > 100) return { error: "Chybí platné nové jméno cviku." } as const;
    if (w.exercises.some((e,i) => i !== index && normalizeText(e.name) === normalizeText(name)))
      return { error: "Cílový cvik už existuje. Ověř série, nic se nesloučilo." } as const;
    row.name = name;
  } else if (args.action === "remove_set") {
    const n = Number(args.setNumber)-1;
    if (!Number.isInteger(args.setNumber) || !row.sets[n] || row.sets.length === 1)
      return { error: "Zkontroluj číslo série. Poslední sérii odeber s celým cvikem." } as const;
    row.sets.splice(n,1);
  } else if (args.action === "remove") {
    w.exercises.splice(index,1);
  } else return { error: "Neznámá oprava cviku." } as const;

  // Keep the most recent pre-edit state for recovery, including a removed last exercise.
  setKv(sql, "before-workout-edit:" + id, JSON.parse(previous) as StoredWorkout);
  delete w.coachNote;
  if (w.exercises.length) putWorkout(sql, w, now);
  else {
    sql.exec("DELETE FROM workouts WHERE id = ?", id);
    sql.exec("DELETE FROM xp WHERE source = 'workout' AND ref = ?", id);
  }
  if (!w.exercises.some(e => e.name === args.name) || args.action === "remove_set")
    sql.exec("DELETE FROM xp WHERE source = 'record' AND ref = ?", id + ":" + args.name);
  return { workout: w } as const;
}
