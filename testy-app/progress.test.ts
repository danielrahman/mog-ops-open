import { expect, test } from 'bun:test';
import { progressView } from './lib/map.ts';
import type { Progress, ProgressDay } from './spec/api.ts';
import { TARGETS } from './spec/game.ts';

function sample(): Progress {
  const days: ProgressDay[] = Array.from({ length: 7 }, (_, i) => ({
    dayKey: `2026-12-${i + 10}`, status: 'missing', workouts: null, totals: null, kcalInRange: null,
  }));
  return {
    checkin: {
      week: 1, weeksTotal: 12, daysLogged: 0, avgKcal: 0, avgP: 0,
      verdict: { tone: 'ok', label: 'Sbíráme data' }, summary: '',
      days: days.map(d => ({ dayKey: d.dayKey, logged: false })),
      detail: { days, targets: TARGETS, workoutTarget: 3, todayOpen: true },
    },
    weight: { points: [], trend: [], latest: null, change4w: null },
    strength: [],
  };
}

test('no averages before closing, no invented zeros on missing dates or on old servers', () => {
  const p = sample();
  const empty = progressView('', p);
  expect(empty).toMatchObject({ workouts: '—', averages: [], verdict: '', goalHits: '' });
  expect(empty.basis).toContain('Dnešek');
  expect(empty.dates[0]).toMatchObject({ status: 'Bez záznamu', energy: '', macros: '', training: '' });
  const last = p.checkin!.detail!.days[6];
  last.status = 'closed';
  last.workouts = 2;
  const training = progressView('', p);
  expect(training).toMatchObject({ workouts: '2 z 3', averages: [] });
  expect(training.dates[0]).toMatchObject({ energy: 'Jídlo nezapsáno', training: '2 tréninky' });
  delete p.checkin!.detail;
  expect(progressView('', p)).toMatchObject({ workouts: '', dates: [], averages: [] });
});

test('averages and goal counts use only closed food logs, separate from the protein quest and training', () => {
  const p = sample();
  const c = p.checkin!;
  Object.assign(c, { daysLogged: 2, avgKcal: 1900, avgP: 140 });
  const days = c.detail!.days;
  days[2] = { ...days[2], status: 'closed', workouts: 0, kcalInRange: false,
    totals: { kcal: 1600, p: 130, c: 120.2, f: 46, fiber: 20, sugars: 5, sugarsPartial: true } };
  days[3] = { ...days[3], status: 'closed', workouts: 1, kcalInRange: true,
    totals: { kcal: 2200, p: 150, c: 250, f: 70, fiber: 30, sugars: 0, freeSugars: 0 } };
  days[4] = { ...days[4], status: 'closed', workouts: 2 };
  days[6] = { ...days[6], status: 'open', workouts: 1, totals: TARGETS };
  const v = progressView('', p);
  expect(v.workouts).toBe('3 z 3');
  expect(v.dates[0]).toMatchObject({ status: 'Neuzavřeno', training: '1 trénink', sugars: '' });
  expect(v.dates[3].sugars).toContain('volné 0 g');
  expect(v.dates[4].sugars).toContain('≥ 5 g');
  expect(v.averages.map(a => a.amount)).toEqual([
    '1 900 / 2 300 kcal', '140 / 150 g', '185,1 / 260 g', '58 / 73 g', '25 / 30 g',
  ]);
  expect(v.goalHits.match(/1\/2/g)).toHaveLength(2);
});

test('a proposed target replaces the verdict; older servers show no target', () => {
  const p = sample();
  p.checkin!.verdict = { tone: 'adjust', label: 'Navrhuju 2 150 kcal denně' };
  expect(progressView('', p)).toMatchObject({ target: '', proposedKcal: 0, verdict: 'Navrhuju 2 150 kcal denně' });
  p.targets = { goal: 'cut', now: { kcal: 2300, p: 150, c: 264, f: 72, fiber: 29 }, advice: { state: 'change', reason: 'Vydáš asi 2 300-2 600 kcal.', used: { low: 2300, high: 2600 }, perWeek: 0, kcal: 2150 } };
  const v = progressView('', p);
  expect(v).toMatchObject({ verdict: '', targetWhy: 'Vydáš asi 2\u00a0300-2\u00a0600 kcal.', targetKcal: 2300, proposedKcal: 2150 });
  expect(v.target.replace(/\u00a0/g, ' ')).toBe('2 300 kcal · 150 g bílkovin');
  expect(v.proposed.replace(/\u00a0/g, ' ')).toBe('2 150');
});

test('the waist has its own line; older servers show none', () => {
  const p = sample();
  expect(progressView('', p).hasWaist).toBe(false);
  p.waist = { points: [], latest: null };
  expect(progressView('', p)).toMatchObject({ hasWaist: true, waistLatest: '', waistSpark: '' });
  expect(progressView('', p).waistChange).toContain('Napiš kouči');
  p.waist = { points: [{ dayKey: '2026-12-10', cm: 86.5 }], latest: 86.5 };
  expect(progressView('', p)).toMatchObject({ waistLatest: '86,5 cm', waistChange: 'První měření 10. 12.' });
  p.waist = { points: [{ dayKey: '2026-12-10', cm: 86.5 }, { dayKey: '2026-12-20', cm: 85 }], latest: 85 };
  const v = progressView('', p);
  expect(v.waistChange).toMatch(/^[-−]1,5 cm od 10\. 12\.$/);
  expect(v.waistSpark).not.toBe('');
});
