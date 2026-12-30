// Grams of sugar are subsets of carbs. They never add energy to the meal.
import type { Driver, SugarAmounts, SugarTotals } from './api.ts';

export function freeSugarLimits(kcal: number) {
  // 5% and 10% of energy, rounded for display (4 kcal per gram).
  return { ideal: Math.round(kcal / 80), limit: Math.round(kcal / 40) };
}

const tenth = (v: number) => Math.round(v * 10) / 10;

/** An absent value means unknown. A mixed sum is a lower bound, even after aggregation. */
export function sumSugars(parts: SugarTotals[]): SugarTotals {
  const result: SugarTotals = {};
  for (const key of ['sugars', 'freeSugars'] as const) {
    const partial = key === 'sugars' ? 'sugarsPartial' : 'freeSugarsPartial';
    const known = parts.filter(p => p[key] != null);
    if (parts.length && !known.length) continue;
    result[key] = tenth(known.reduce((sum, p) => sum + (p[key] ?? 0), 0));
    if (known.length < parts.length || parts.some(p => p[partial])) result[partial] = true;
  }
  return result;
}

export function mealSugars(items: (SugarAmounts & { tag?: string })[], fraction: number, drivers: Driver[], eatenCarbs: number): SugarTotals {
  if (fraction === 0) return { sugars: 0, freeSugars: 0 };
  const totals = sumSugars(items.filter(i => i.tag !== 'leftover'));
  for (const d of drivers) {
    const option = d.options.find(o => o.selected);
    if (!option) continue;
    // A kcal correction alone cannot tell us how much sugar changed.
    for (const key of ['sugars', 'freeSugars'] as const) {
      const delta = key === 'sugars' ? option.sugarsDelta : option.freeSugarsDelta;
      if ((option.kcalDelta !== 0 || option.carbsDelta) && delta == null) {
        delete totals[key];
        delete totals[key === 'sugars' ? 'sugarsPartial' : 'freeSugarsPartial'];
      } else if (totals[key] != null) {
        totals[key] += delta ?? 0;
      }
    }
  }
  if (totals.sugars != null) totals.sugars = Math.min(eatenCarbs, tenth(Math.max(0, totals.sugars) * fraction));
  if (totals.freeSugars != null) {
    totals.freeSugars = Math.min(eatenCarbs, tenth(Math.max(0, totals.freeSugars) * fraction));
    if (!totals.sugarsPartial && totals.sugars != null) totals.freeSugars = Math.min(totals.freeSugars, totals.sugars);
  }
  return totals;
}
