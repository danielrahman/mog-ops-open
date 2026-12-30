// Device-only, replaceable daily totals. No raw HealthKit samples or source IDs.
import { int, dec, dateShort, isoWithOffset, kcal } from './fmt.ts';
import type { Result, Storage } from '../app.contract.d.ts';

type Metric = 'steps' | 'distance' | 'activeEnergy';
type Day = Partial<Record<Metric, number>>;
type Archive = { zone: string; synced: string; days: Record<string, Day> };
type Read = (type: Metric, start: number, end: number) => Promise<{
  buckets: { start: number; value?: number | null }[];
}>;
const DAY = 86400000;
const path = 'app:/cache/health-days-v1.json';
const metrics: Metric[] = ['steps', 'distance', 'activeEnergy'];

// Use the phone's calendar rather than the coach's late-night food cutoff. HealthKit
// advances a P1D bucket in local time, including the 23/25-hour days.
function localMidnight(key: string, zone: string, offset: number) {
  const utc = Date.parse(key + 'T00:00:00Z');
  let at = utc - offset * 60000;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  for (let i = 0; i < 2; i++) {
    const parts: Record<string, string> = {};
    for (const p of formatter.formatToParts(new Date(at))) parts[p.type] = p.value;
    const local = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
    if (!Number.isFinite(local)) throw new Error('zone');
    if (local === utc) break;
    at += utc - local;
  }
  return at;
}

const extra = (d: Day) => [
  d.distance == null ? '' : dec(d.distance / 1000, 2) + ' km',
  d.activeEnergy == null ? '' : kcal(d.activeEnergy),
].filter(Boolean).join(' · ');

// Serialize refresh and opt-out so that a late read cannot restore a deleted cache.
let tail: Promise<unknown> = Promise.resolve();
function run<T>(job: () => Promise<T>): Promise<T> {
  const next = tail.then(job, job);
  tail = next.then(() => undefined, () => undefined);
  return next;
}
export function clearActivity(storage: Storage) {
  return run(async () => {
    try { await storage.fs.rm(path); }
    catch (e) { if ((e as {code?: string}).code !== 'ENOENT') throw e; }
    return { ok: true, error: '' };
  });
}

export function activity(storage: Storage, read: Read, now: number, offset: number, zone: string, full: boolean) {
  return run(async (): Promise<Result<'readActivity'>> => {
    const today = isoWithOffset(now, offset).slice(0, 10);
    const midnight = Date.parse(today + 'T00:00:00Z');
    const key = (ago: number) => new Date(midnight - ago * DAY).toISOString().slice(0, 10);
    let known: Archive | undefined;
    try {
      const file: Archive = JSON.parse(new TextDecoder().decode(await storage.fs.readFile(path)));
      if (file.zone === zone && file.days) known = file;
    } catch { /* iOS may evict this cache. Rebuild it directly from Health. */ }
    const back = full || known?.synced !== today ? 365 : 7;
    const start = localMidnight(key(back), zone, offset);
    const days: Record<string, Day> = {};
    for (let i = 0; i <= 365; i++) days[key(i)] = known?.days[key(i)] ?? {};
    let failed = false;
    for (const type of metrics) {
      try {
        const { buckets } = await read(type, start, now);
        // Missing samples can also mean revoked access. Replace rather than add.
        for (let i = 0; i <= back; i++) delete days[key(i)][type];
        for (const b of buckets) {
          const ago = back - Math.round((b.start - start) / DAY);
          if (ago < 0 || ago > back || b.value == null || !Number.isFinite(b.value) || b.value < 0) continue;
          days[key(ago)][type] = Math.round(b.value);
        }
      } catch (e) {
        if ((e as {code?: string}).code === 'bake') throw e;
        failed = true;
      }
    }
    const archive: Archive = { zone, synced: failed ? '' : today, days };
    let note = failed ? 'Obnova se nezdařila. Některé hodnoty mohou být starší.' : '';
    try {
      await storage.fs.atomicWriteFile(path, new TextEncoder().encode(JSON.stringify(archive)));
    } catch { note = 'Historii se nepodařilo uložit do telefonu.'; }
    const stats = (n: number) => {
      const values: number[] = [];
      for (let i = 1; i <= n; i++) {
        const v = days[key(i)].steps;
        if (v != null) values.push(v);
      }
      const avg = values.length ? int(values.reduce((a,b) => a+b, 0) / values.length) : '';
      return { avg, basis: `${values.length} z ${n} dní` };
    };
    const recent = stats(7);
    // Compare only complete adjacent weeks. Missing days cannot be counted
    // as sedentary days, and today's partial total is never a full day.
    const last = Array.from({length: 14}, (_, i) => days[key(i + 1)].steps);
    const week = last.slice(0, 7).filter((v): v is number => v != null);
    const prior = last.slice(7).filter((v): v is number => v != null);
    const hits = week.filter(v => v >= 8000).length;
    const lines = week.length ? [`8 000+ kroků · ${hits}/${week.length} dní s měřením`] : [];
    if (week.length === 7 && prior.length === 7) {
      const sum = (values: number[]) => values.reduce((a,b) => a+b, 0);
      const change = Math.round((sum(week) - sum(prior)) / 7);
      lines.push(change === 0 ? 'Stejný průměr jako minulý týden.'
        : `O ${int(Math.abs(change))} kroků denně ${change > 0 ? 'víc' : 'míň'} než předchozích 7 dní.`);
    }
    const summary = (n: number) => {
      const s = stats(n);
      return s.avg ? `${s.avg} kroků/den · ${s.basis}` : '';
    };
    const dates = Array.from({length: 7}, (_, i) => {
      const k = key(i + 1), d = days[k];
      return { key: k, label: dateShort(k), steps: d.steps == null ? '—' : int(d.steps),
        fill: Math.min(100, (d.steps ?? 0) / 80), extras: extra(d) };
    });
    const current = days[today];
    if (!note && !Object.values(days).some(d => d.steps != null))
      note = 'Kroky nejsou dostupné. Zkontroluj sdílení v aplikaci Zdraví pod profilem → Aplikace → MOG OPS.';
    return { today: current.steps == null ? '' : int(current.steps), extras: extra(current),
      week: recent.avg, consistency: lines.join('\n'), basis: recent.basis, month: summary(30), year: summary(365), dates, note };
  });
}
