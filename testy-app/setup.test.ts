// The plan being edited in the setup, the suggested targets and the illustrations behind them.
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { EXERCISES } from './spec/exercises.ts';
import { DEFAULT_PROFILE, planTemplate, type PlanDay } from './spec/profile.ts';
import { exerciseView, guideNames } from './lib/exercises.ts';
import { planDraft, suggest } from './lib/setup.ts';

const NOW = Date.UTC(2026, 11, 30);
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
  const byWeight = (kg: string, goal: string) => suggest(kg, '', '', 'x', 'low', goal, NOW);
  expect(byWeight('80,5', 'cut')).toMatchObject({ ok: true });
  for (const kg of ['', 'abc', '20', '500']) expect(byWeight(kg, 'cut').ok).toBe(false);
  expect(byWeight('80', 'bulk').ok).toBe(false);
});

test('height, birth year, sex and movement sharpen the estimate', () => {
  const kcal = (cm: string, born: string, sex: string, activity: string) => Number(suggest('80', cm, born, sex, activity, 'keep', NOW).kcal);
  expect(kcal('180', '1996', 'm', 'low')).toBe(2500); // (800 + 1125 - 150 + 5) * 1.4 = 2492
  expect(kcal('180', '1996', 'f', 'low')).toBeLessThan(kcal('180', '1996', 'm', 'low'));
  expect(kcal('180', '1966', 'm', 'low')).toBeLessThan(kcal('180', '1996', 'm', 'low'));
  expect(kcal('180', '1996', 'm', 'high')).toBeGreaterThan(kcal('180', '1996', 'm', 'mid'));
  const typo = suggest('80', '18', '1996', 'm', 'low', 'keep', NOW);
  expect(typo).toMatchObject({ ok: true, kcal: suggest('80', '', '', 'x', 'low', 'keep', NOW).kcal });
  expect(typo.note).toContain('Zkontroluj výšku');
});

test('no weight loss for somebody slim or under 18', () => {
  const same = (kg: string, born: string) => {
    const cut = suggest(kg, '180', born, 'm', 'low', 'cut', NOW);
    expect(cut.kcal).toBe(suggest(kg, '180', born, 'm', 'low', 'keep', NOW).kcal);
    return cut.note;
  };
  expect(same('60', '1996')).toContain('vážíš málo');
  expect(same('80', '2010')).toContain('Do 18 let');
});

test('every exercise has a cue and every illustration exists in both positions', () => {
  expect(guideNames()).toHaveLength(EXERCISES.length);
  const root = process.env.MOG_ROOT!;
  for (const { name } of EXERCISES) {
    const { preview, finish } = exerciseView(name);
    for (const file of [preview, finish]) if (file) expect(existsSync(`${root}/app/${file}`), file).toBe(true);
  }
});
