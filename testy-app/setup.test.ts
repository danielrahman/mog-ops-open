// The plan being edited in the setup, the suggested targets and the illustrations behind them.
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { EXERCISES } from './spec/exercises.ts';
import { DEFAULT_PROFILE, planTemplate, type PlanDay } from './spec/profile.ts';
import { exerciseView, guideNames } from './lib/exercises.ts';
import { planDraft, suggest } from './lib/setup.ts';

const saved = JSON.stringify(DEFAULT_PROFILE.plan);
const planOf = (draft: { json: string }) => JSON.parse(draft.json) as PlanDay[];

test('the saved plan opens unchanged and a new choice starts from its template', () => {
  expect(planOf(planDraft(saved, 'gym', 0, []))).toEqual(DEFAULT_PROFILE.plan);
  for (const gear of ['gym', 'dumbbells', 'bodyweight'] as const)
    for (const days of [2, 3, 4] as const) expect(planOf(planDraft(saved, gear, days, []))).toEqual(planTemplate(gear, days));
});

test('edits swap, add, remove, change sets and move days without breaking the plan', () => {
  const first = DEFAULT_PROFILE.plan[0].exercises[0];
  const run = (...edits: string[]) => planOf(planDraft(saved, 'gym', 0, edits))[0].exercises;
  expect(run(`A|swap|${first.name}|Bench Press`)[0]).toMatchObject({ name: 'Bench Press', sets: first.sets });
  expect(run(`A|swap|${first.name}|Leg Press`)[0].name).toBe(first.name); // already in the workout
  expect(run(`A|remove|${first.name}`)).toHaveLength(DEFAULT_PROFILE.plan[0].exercises.length - 1);
  expect(run('A|add|Dead Bug').at(-1)).toMatchObject({ name: 'Dead Bug', sets: 2 });
  expect(run(...Array.from({ length: 20 }, () => `A|sets|${first.name}|1`))[0].sets).toBe(8);
  expect(run(...Array.from({ length: 20 }, () => `A|sets|${first.name}|-1`))[0].sets).toBe(1);
  const all = DEFAULT_PROFILE.plan[0].exercises.map((x) => `A|remove|${x.name}`);
  expect(run(...all)).toHaveLength(1);
  const moved = planOf(planDraft(saved, 'gym', 0, ['A|weekday|2']));
  expect(moved.map((d) => d.weekday)).toEqual([2, 0, 4]); // Wednesday was taken, so the two trade places
  expect(run('Z|remove|x', 'nonsense')).toEqual(DEFAULT_PROFILE.plan[0].exercises);
});

test('a lift from the big library joins the plan with its own sets, muscle and cue', () => {
  const draft = planDraft(saved, 'gym', 0, ['A|add|Bent Over Barbell Row', 'B|add|Wrist Roller']);
  const row = draft.days[0].lifts.at(-1)!;
  expect(row).toMatchObject({ name: 'Bent Over Barbell Row', group: 'back', muscle: 'Záda', dose: '2 × 8-12', preview: '' });
  expect(row.technique).not.toBe('');
  expect(row.options.length).toBeGreaterThan(0);
  expect(draft.days[1].lifts.at(-1)).toMatchObject({ group: 'forearms', muscle: 'Předloktí', dose: '2 × 10-15', options: [] });
  expect(draft.library).toEqual(['Bent Over Barbell Row', 'Wrist Roller']);
});

test('an alternative is never a lift the workout already has', () => {
  for (const day of planDraft(saved, 'gym', 0, []).days) {
    const names = day.lifts.map((l) => l.name);
    for (const o of [...day.lifts.flatMap((l) => l.options), ...day.groups.flatMap((g) => g.options)]) expect(names).not.toContain(o.name);
  }
});

test('targets are suggested only for a weight that makes sense', () => {
  expect(suggest('80,5', 'cut')).toMatchObject({ ok: true });
  for (const kg of ['', 'abc', '20', '500']) expect(suggest(kg, 'cut').ok).toBe(false);
  expect(suggest('80', 'bulk').ok).toBe(false);
});

test('every exercise has a cue and every illustration exists in both positions', () => {
  expect(guideNames()).toHaveLength(EXERCISES.length);
  const root = process.env.MOG_ROOT!;
  for (const { name } of EXERCISES) {
    const { preview, finish } = exerciseView(name);
    for (const file of [preview, finish]) if (file) expect(existsSync(`${root}/app/${file}`), file).toBe(true);
  }
});
