import { expect, test } from 'bun:test';
import { activity, clearActivity } from './lib/activity.ts';

function local() {
  let data: Uint8Array | undefined;
  const fs = {
    readFile: async () => { if (!data) throw Error(); return data; },
    atomicWriteFile: async (_: string, value: Uint8Array) => { data = value; },
    rm: async () => { data = undefined; },
  };
  return { storage: { fs } as unknown as Parameters<typeof activity>[0],
    saved: () => data && JSON.parse(new TextDecoder().decode(data)) };
}
const now = Date.parse('2026-12-21T02:25:00Z');
const startOfDay = Date.parse('2026-12-20T23:00:00Z');
const DAY = 86400000;

test('Czech midnight, separate metrics, zero is real but missing is not; average excludes today', async () => {
  const { storage, saved } = local();
  const view = await activity(storage, async (type,start,end) => {
    expect(start).toBe(startOfDay - 365 * DAY);
    expect(end).toBe(now);
    const values = type === 'steps' ? [1234, 0, null, 8000] : type === 'distance' ? [3100] : [220.7];
    return { buckets: values.map((value,i) => ({start:startOfDay - i * DAY, value})) };
  }, now, 60, 'Europe/Prague', true);
  expect(view.today).toBe('1 234');
  expect(view.extras).toBe('3,1 km · 221 kcal');
  expect(view.week).toBe('4 000');
  expect(view.basis).toBe('2 z 7 dní');
  expect(view.dates.slice(0,3).map(d => d.steps)).toEqual(['0','—','8 000']);
  expect(saved().days['2026-12-21'].steps).toBe(1234);
  await clearActivity(storage);
  expect(saved()).toBeUndefined();
});

test('same-day updates replace totals, keep older history, failed read keeps last data with warning, empty full read clears it', async () => {
  const { storage, saved } = local();
  const load = (read: Parameters<typeof activity>[1], full = false) => activity(storage, read, now, 60, 'Europe/Prague', full);
  await load(async () => ({buckets:[{start:startOfDay,value:413},{start:startOfDay-40*DAY,value:8000}]}));
  const next = await load(async (type,start) => {
    expect(start).toBe(startOfDay-7*DAY);
    return {buckets:[{start:startOfDay,value:type === 'steps' ? 333 : null}]};
  });
  expect(next.today).toBe('333');
  expect(next.extras).toBe('');
  expect(saved().days['2026-11-11'].steps).toBe(8000);
  const locked = await load(async () => {throw Error('locked');});
  expect(locked.note).toContain('starší');
  expect(locked.today).toBe('333');
  const empty = await load(async () => ({buckets:[]}), true);
  expect(empty.today).toBe('');
  expect(empty.year).toBe('');
  expect(empty.note).toContain('sdílení');
});

test('spring shift uses calendar midnight before the transition, neither merges nor skips a day', async () => {
  const { storage } = local();
  const at = Date.parse('2026-04-03T07:00:00Z');
  await activity(storage, async () => ({buckets:[]}), at,120,'Europe/Prague',true);
  const view = await activity(storage, async (_,start) => {
    expect(new Date(start).toISOString()).toBe('2026-03-26T23:00:00.000Z');
    return { buckets: [0,1,2,3].map(i => ({ start:start+i*DAY-(i===3?3600000:0), value: i+1 })) };
  }, at,120,'Europe/Prague',false);
  expect(view.dates.slice(-4).map(d=>d.steps)).toEqual(['4','3','2','1']);
});

test('step comparison needs two full weeks and ignores the open day', async () => {
  const { storage } = local();
  const read = (n: number) => activity(storage, async type => ({
    buckets: type === 'steps' ? Array.from({length:n+1}, (_,i) =>
      ({ start:startOfDay - i*DAY, value:i === 0 ? 51 : i > 7 ? 6000 : 8000 })) : [],
  }), now, 60, 'Europe/Prague', true);
  expect((await read(14)).consistency).toBe('8 000+ kroků · 7/7 dní s měřením\nO 2 000 kroků denně víc než předchozích 7 dní.');
  expect((await read(13)).consistency).toBe('8 000+ kroků · 7/7 dní s měřením');
  expect((await read(4)).consistency).toBe('8 000+ kroků · 4/4 dní s měřením');
  expect((await read(0)).consistency).toBe('');
});
