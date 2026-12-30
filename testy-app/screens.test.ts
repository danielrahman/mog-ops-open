import { expect, test } from 'bun:test';
import { todayView, progressView, trainingView, reportView } from './lib/map.ts';
import { TARGETS } from './spec/game.ts';
import type { Today, Training, Progress, MealReport } from './spec/api.ts';
import todayJson from './spec/fixtures/today.json';
import progressJson from './spec/fixtures/progress.json';
import trainingJson from './spec/fixtures/training.json';
import thread from './spec/fixtures/thread.json';

test('daily target, quest threshold and closed day have different meanings', () => {
  const t = structuredClone(todayJson) as Today;
  t.targets = TARGETS;
  Object.assign(t.totals, { kcal: 1890, p: 116, f: 74 });
  t.remaining = { kcal: 410, p: 34 };
  const open = todayView('', t);
  expect(open.remainingKcal).toBe('410 kcal');
  expect(open.kcalDetail).toBe('Snědeno 1 890 z 2 300 kcal');
  expect(open.nutrients[0]).toMatchObject({ amount: '116 / 150 g', status: 'zbývá 34 g' });
  expect(open.nutrients[2].status).toBe('+1 g');
  expect(open.quests.find(q => q.id === 'q_protein')?.progress).toBeCloseTo(116 / 130);
  const closed = todayView('', { ...t, closed: true });
  expect(closed.remainingKcal).toBe('1 890 kcal');
  expect(closed.balance).toBe('410 kcal pod cílem');
  expect(closed.nutrients.every(n => !n.status)).toBe(true);
  expect(closed.upcoming).toEqual([]);
  expect(closed.briefs).toEqual([]);
  expect(closed.mascot.text).toBe('');
});

test('sugar limits apply only to free sugars and do not turn missing data into zero', () => {
  const t = structuredClone(todayJson) as Today;
  t.targets = TARGETS;
  expect(todayView('', t).sugar).toEqual({
    line: '', hint: '', limits: 'Volné cukry denně pod 58 g, ideálně do 29 g.',
  });
  Object.assign(t.totals, { sugars: 19, freeSugars: 0 });
  expect(todayView('', { ...t, closed: true }).sugar).toMatchObject({ line: 'Z toho cukry 19 g · volné 0 g', hint: '' });
  Object.assign(t.totals, { sugars: 9.5, sugarsPartial: true, freeSugarsPartial: true });
  expect(todayView('', t).sugar).toMatchObject({ line: 'Z toho cukry ≥ 9,5 g', hint: 'U části položek chybí údaje.' });
});

test('a report uses the eaten portion, never the day total or the full item list', () => {
  const meal = structuredClone(thread.entries.find(e => e.type === 'report')!.report) as MealReport;
  expect(reportView(meal).totals).toBe('');
  meal.eaten = { fraction: 0.5, totals: { kcal: 303, p: 21, f: 18, fiber: 1, c: 13, range: { low: 240, high: 350 } } };
  const card = reportView(meal);
  expect(card.totals).toBe('303 kcal · 21 g bílkovin');
  expect(card.items[0].kcal).toBe('');
  expect(card.items.at(-1)?.tag).toBe('leftover');
});

test('one data point is a baseline, missing weigh-ins and meals are not zeros', () => {
  const p = structuredClone(progressJson) as Progress;
  p.strength = [{ name: 'Bench Press', series: [80], e1rm: 80, changePct: 0 }];
  p.weight = { points: [], trend: [], latest: null, change4w: null };
  p.checkin!.daysLogged = 0;
  const first = progressView('', p);
  expect(first.strength[0]).toMatchObject({ spark: '', change: '' });
  expect(first.weightLatest).toBe('');
  expect(first.avgKcal).toBe('');
  p.strength[0].series.push(80);
  expect(progressView('', p).strength[0].change).toBe('0 %');
});

test('bodyweight sets and the current workout survive a switch to the next plan', () => {
  const t = structuredClone(trainingJson) as Training;
  t.latest!.exercises = [{ name: 'GHD Sit-up', sets: [{kg: 0, reps: 12}, {kg: 0, reps: 10}] }];
  t.currentPlan = { title: 'Trénink A', exercises: [{ name: 'Chest Press', target: '2 × 8-12' }] };
  const v = trainingView('', t);
  expect(v.lifts[0]).toMatchObject({ thumb: '', sets: 'Vlastní váha · 12 / 10 opak.' });
  expect(v.currentPlan[0].name).toBe('Chest Press');
  expect(v.plan[0].name).toBe('Lat Pulldown');
});
