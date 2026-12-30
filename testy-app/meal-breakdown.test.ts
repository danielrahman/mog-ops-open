import { expect, test } from 'bun:test';
import { mealView, reportView } from './lib/map.ts';
import type { Meal, MealReport } from './spec/api.ts';

function meal(): Meal {
  const bowl = {
    id: 'a', name: 'Kaše', portion: '200 g', kcal: 301, range: { low: 240, high: 360 },
    p: 11, c: 42.6, f: 8, fiber: 5,
  };
  return {
    id: 'm', title: 'Snídaně', dayKey: '2026-01-01', at: '2026-01-01T10:00:00+01:00',
    source: 'text', confidence: 'mid', drivers: [], eatenFraction: 0.5,
    items: [
      bowl,
      { ...bowl, id: 'b', name: 'Mléko', portion: '100 ml', tag: 'drink',
        kcal: 51, range: { low: 51, high: 51 }, p: 3, c: 5, f: 2, fiber: 0 },
      { ...bowl, id: 'c', name: 'Druhá miska', tag: 'leftover' },
    ],
    totals: { kcal: 176, range: { low: 146, high: 206 }, p: 7, c: 23.8, f: 5, fiber: 3 },
  };
}

function report(m: Meal): MealReport {
  return {
    kind: 'meal', title: m.title, mealId: m.id, confidence: m.confidence, items: m.items,
    eaten: { fraction: m.eatenFraction, totals: m.totals },
    dayTotals: { kcal: 900, p: 45, kcalTarget: 2200, pTarget: 150 }, chips: [],
  };
}

test('both screens scale items and ranges, excluding leftovers and rounding the total only once', () => {
  const m = meal();
  const card = reportView(report(m));
  const detail = mealView('', m);
  expect(card.items).toEqual(detail.items);
  expect(card.items[0]).toMatchObject({
    nutrition: '150,5 kcal · B 5,5 g · S 21,3 g · T 4 g · vláknina 2,5 g',
    range: '120-180 kcal', portion: '½ z původní porce (200 g)',
  });
  expect(card.items[1].nutrition).toBe('25,5 kcal · B 1,5 g · S 2,5 g · T 1 g · vláknina 0 g');
  expect(card.items[2]).toMatchObject({ kcal: '', range: '', nutrition: '', tag: 'leftover' });
  expect(card.adjustment).toBe('');
  expect(card.totals).toBe('176 kcal · 7 g bílkovin');
  expect(card.macros).toBe('Sacharidy 23,8 g · tuky 5 g · vláknina 3 g');
  expect(detail).toMatchObject({ kcal: '176 kcal', protein: '7 g', carbs: '23,8 g', fat: '5 g', fiber: '3 g' });
});

test('a meal correction stays separate and uses the effective eaten delta, even at the carb floor', () => {
  const m = meal();
  const original = mealView('', m);
  m.totals = { ...m.totals, kcal: 156, c: 0 };
  const card = reportView(report(m));
  const detail = mealView('', m);
  expect(card.adjustment).toBe('Úprava celého jídla · -20 kcal · sacharidy -23,8 g');
  expect(detail.adjustment).toBe(card.adjustment);
  expect(card.items).toEqual(original.items);
  expect(card.totals).toBe('156 kcal · 7 g bílkovin');
  expect(detail.carbs).toBe('0 g');
});

test('missing item fiber is unknown, a measured zero is preserved, and an old report cannot invent a portion', () => {
  const m = meal();
  delete m.items[0].fiber;
  const r = report(m);
  expect(reportView(r).items[0].nutrition).toEndWith('vláknina —');
  expect(mealView('', m).items[1].nutrition).toEndWith('vláknina 0 g');
  delete r.eaten;
  const old = reportView(r);
  expect(old).toMatchObject({ totals: '', macros: '', adjustment: '' });
  expect(old.items.every(i => !i.kcal && !i.range && !i.nutrition)).toBe(true);
});

test('an entirely deferred meal has a true zero total and no rows counted as eaten', () => {
  const m = meal();
  m.eatenFraction = 0;
  m.totals = { kcal: 0, range: { low: 0, high: 0 }, p: 0, c: 0, f: 0, fiber: 0 };
  const card = reportView(report(m));
  expect(card.totals).toBe('0 kcal · 0 g bílkovin');
  expect(card.items.every(i => !i.nutrition && !i.kcal && !i.range)).toBe(true);
  expect(card.adjustment).toBe('');
});

test('compact card shows the eaten amounts, including fiber, in the same order as the detail', () => {
  const r = report(meal());
  r.title = 'Jídlo';
  const compact = reportView(r);
  expect(compact.title).toBe('Kaše a Mléko');
  expect(compact.stats.map(n => n.value)).toEqual(['176', '7 g', '23,8 g', '5 g', '3 g']);
  expect(compact.portionLabel).toBe('Snědeno ½ porce');
  expect(compact.items[0].amount).toBe('150,5 kcal');
  expect(compact.items[0].nutrients).toContain('vláknina 2,5 g');
  expect(compact.items[2].amount).toBe('');
  delete r.eaten;
  expect(reportView(r).stats).toEqual([]);
});
