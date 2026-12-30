// Sets by a tap (app/lib/sets.ts) on an in-memory disk with a fake server.
import { test, expect, beforeEach } from 'bun:test';
import { flushSets, forgetSets, latestTraining, logicalDay, nextSet, tapLog, tapSet, undoSet } from './lib/sets.ts';

const files = new Map<string, Uint8Array>();
const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
let diskFull = false;
const storage: any = { fs: {
  mkdir: async () => undefined,
  stat: async () => ({ isDirectory: true }),
  readFile: async (p: string) => { const f = files.get(p); if (!f) throw enoent(); return f; },
  atomicWriteFile: async (p: string, d: Uint8Array) => { if (diskFull) throw new Error('ENOSPC'); files.set(p, d); },
  rm: async (p: string) => { files.delete(p); },
} };
const store: any = { get: () => 'test-token' };
const NOW = Date.UTC(2026, 11, 18, 17, 0, 0), OFF = 60, DAY = '2026-12-18';
const S = 'https://gym.test';

// A small server with the same contract as POST /v1/sets and GET /v1/training.
let online = true, loseAnswer = false, status = 200;
let posts: any[] = [];
let dayStarts: { from: string; hour: number }[] | undefined;
let sets: { id: string; name: string; kg: number; reps: number }[] = [];
const training = () => {
  const names = [...new Set(sets.map((s) => s.name))];
  return {
    next: { title: 'Trénink B', exercises: [{ name: 'Lat Pulldown', target: '2 × 8-12 @ 55 kg' }, { name: 'Shoulder Press', target: '2 × 8 @ 67,5 kg' }] },
    latest: null, history: [], coachNote: null, ...(dayStarts ? { dayStarts } : {}),
    log: { dayKey: DAY, today: names.map((name) => ({ name, sets: sets.filter((s) => s.name === name).map(({ id, kg, reps }) => ({ id, kg, reps })) })),
      recent: [{ name: 'Bench Press', dayKey: '2026-12-14', sets: [{ kg: 60, reps: 9 }, { kg: 60, reps: 10 }] }, { name: 'Shoulder Press', dayKey: '2026-12-15', sets: [{ kg: 45, reps: 10 }, { kg: 65, reps: 8 }] }] },
  };
};
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  if (!online) throw Object.assign(new Error('offline'), { code: 'offline' });
  if (url.endsWith('/v1/training')) return Response.json(training());
  const b = JSON.parse(init.body);
  posts.push(b);
  if (status !== 200) return Response.json({ error: { code: 'x', message: 'Ne.' } }, { status });
  if (b.undo) sets = sets.filter((s) => s.id !== b.undo);
  else if (!sets.some((s) => s.id === b.requestId)) sets.push({ id: b.requestId, name: b.exercise, kg: b.kg, reps: b.reps });
  if (loseAnswer) { loseAnswer = false; throw Object.assign(new Error('timeout'), { code: 'timeout' }); }
  return Response.json({ ok: true, workoutId: 'w' });
};
const view = () => tapLog(storage, S, NOW, OFF);
const lift = async (name: string) => (await view()).lifts.find((l) => l.name === name)!;
const values = async (name: string) => (await lift(name)).sets.map((s) => s.value);
const tap = (name: string, kg: number, reps: number) => tapSet(storage, S, name, kg, reps, '', NOW, OFF);
const flush = () => flushSets(store, storage, S);

beforeEach(async () => {
  diskFull = false; online = true; loseAnswer = false; status = 200; posts = []; sets = []; dayStarts = undefined;
  await forgetSets(storage, S);
  await latestTraining(store, storage, S);
});

test('a set shows at once, is sent in order and is never drawn twice', async () => {
  await tap('Bench Press', 62.5, 10);
  await tap('Bench Press', 62.5, 8);
  expect(await values('Bench Press')).toEqual(['62,5 kg × 10', '62,5 kg × 8']);
  expect((await flush()).waiting).toBe(0);
  expect(posts.map((p) => p.reps)).toEqual([10, 8]);
  expect(posts[0].at).toBe('2026-12-18T18:00:00+01:00');
  expect(await values('Bench Press')).toHaveLength(2); // before a new training answer
  await latestTraining(store, storage, S);
  expect(await values('Bench Press')).toHaveLength(2); // and after it
  expect(JSON.parse(new TextDecoder().decode(files.get('app:/data/sets.json')!))).toEqual([]);
});

test('without a signal sets wait, and a repeated request after a lost answer stays one set', async () => {
  online = false;
  await tap('Pull-up', 0, 11);
  expect(await flush()).toMatchObject({ ok: false, waiting: 1 });
  expect((await latestTraining(store, storage, S)).next?.title).toBe('Trénink B'); // the kept answer
  expect((await lift('Pull-up')).sets[0]).toMatchObject({ value: '11 opakování', status: 'Čeká na signál' });
  online = true; loseAnswer = true;
  expect((await flush()).waiting).toBe(1);
  expect((await flush()).waiting).toBe(0);
  expect(posts[0].requestId).toBe(posts[1].requestId);
  expect(sets).toHaveLength(1);
});

test('taking back: an unsent set just leaves, a possibly delivered one is undone on the server too', async () => {
  await tap('Dip', 0, 10);
  await undoSet(storage, S, (await lift('Dip')).sets[0].id, NOW, OFF);
  await flush();
  expect(posts).toEqual([]);
  await tap('Dip', 0, 12);
  loseAnswer = true;
  await flush();
  await undoSet(storage, S, (await lift('Dip')).sets[0].id, NOW, OFF);
  expect(await values('Dip')).toEqual([]);
  await flush();
  expect(posts.at(-1).undo).toBe(posts[0].requestId);
  expect(sets).toEqual([]);
  await latestTraining(store, storage, S);
  expect(await values('Dip')).toEqual([]);
});

test('a refused set stays visible with its reason, an older server keeps it waiting', async () => {
  await tap('Dip', 0, 10);
  status = 404;
  expect((await flush()).waiting).toBe(1);
  status = 400;
  await flush();
  expect((await lift('Dip')).sets[0].status).toBe('Ne.');
  await undoSet(storage, S, (await lift('Dip')).sets[0].id, NOW, OFF);
  expect(await values('Dip')).toEqual([]);
});

test('a set that did not reach the disk is not shown as saved', async () => {
  diskFull = true;
  expect(await tap('Dip', 0, 10)).toMatchObject({ ok: false });
  diskFull = false;
  expect(await values('Dip')).toEqual([]);
  expect((await tapSet(storage, S, 'Dip', 0, 8.5, '', NOW, OFF)).ok).toBe(false);
});

test('offers the next set from last time, from the plan, or from today once it went differently', async () => {
  const last = [{ kg: 25, reps: 12 }, { kg: 50, reps: 12 }, { kg: 45, reps: 12 }];
  expect(nextSet('x', [], last, null)).toEqual(last[0]);
  expect(nextSet('x', [{ kg: 25, reps: 11 }], last, null)).toEqual(last[1]);
  expect(nextSet('x', [{ kg: 30, reps: 11 }], last, null)).toEqual({ kg: 30, reps: 11 });
  expect(nextSet('x', [...last], last, null)).toEqual(last[2]);
  expect(nextSet('Pull-up', [], [], null).kg).toBe(0);
  const v = await view();
  expect(v.first).toBe('Lat Pulldown');
  expect(v.lifts.slice(0, 3).map((l) => [l.name, l.heading])).toEqual([['Lat Pulldown', 'Plán · Trénink B'], ['Shoulder Press', ''], ['Bench Press', 'Naposledy']]);
  expect(v.lifts[1]).toMatchObject({ kg: '67,5', reps: '8', title: 'Trénink B', last: 'Minule (15. 12.): 45 × 10, 65 × 8' });
  expect(v.lifts[2]).toMatchObject({ kg: '60', reps: '9', last: 'Minule (14. 12.): 60 kg × 9 / 10', title: '' });
  expect(new Set(v.lifts.map((l) => l.name)).size).toBe(v.lifts.length);
});

test('the day turns at midnight, and an answer kept from yesterday becomes last time', async () => {
  expect(logicalDay(Date.UTC(2026, 11, 18, 22, 59), 60)).toBe(DAY);
  expect(logicalDay(Date.UTC(2026, 11, 18, 23, 0), 60)).toBe('2026-12-19');
  await tap('Bench Press', 70, 10);
  await flush();
  await latestTraining(store, storage, S);
  const next = await tapLog(storage, S, NOW + 86_400_000, OFF);
  expect(next.lifts.find((l) => l.name === 'Bench Press')).toMatchObject({ sets: [], last: 'Minule (18. 12.): 70 kg × 10', kg: '70' });
});

test('a day that starts at another hour takes the set of that day', async () => {
  const starts = [{ from: '2026-01-01', hour: 9 }, { from: '2026-12-19', hour: 5 }];
  const at = (day: number, hour: number) => Date.UTC(2026, 11, day, hour - 1);
  expect(logicalDay(at(19, 4), OFF, starts)).toBe(DAY);
  expect(logicalDay(at(19, 6), OFF, starts)).toBe('2026-12-19');
  expect(logicalDay(at(18, 6), OFF, starts)).toBe('2026-12-17'); // an older day keeps its hour
  dayStarts = starts;
  await latestTraining(store, storage, S);
  online = false;
  await tapSet(storage, S, 'Bench Press', 70, 10, '', at(19, 6), OFF);
  const sets = async (hour: number) => (await tapLog(storage, S, at(19, hour), OFF)).lifts.find((l) => l.name === 'Bench Press')!.sets.length;
  expect([await sets(4), await sets(7)]).toEqual([0, 1]);
});
