// Sets logged by a tap. A tap writes to disk and shows at once; the server hears about it when it can, one set after
// another in the order they were done. Nothing here asks the coach. The last training answer is kept on disk too, so the
// plan, the last weights and today's sets are there without a signal, also after the app was closed.
//
// A set is known by its requestId, which the server keeps as the set's id. Until a training answer that was asked for
// after the set arrived is here, the set is drawn from this queue; the shared id keeps it from being drawn twice.
import type { Result, Storage, Store } from '../app.contract.d.ts';
import type { SetRequest, Training } from '../spec/api.ts';
import { EXERCISES, findExercise, inLibrary } from '../spec/exercises.ts';
import { startHour, type DayStart } from '../spec/rules.ts';
import { ApiFailure, OFFLINE, REFUSED_TOKEN, base, getJson, headers, token } from './http.ts';
import { dateShort, dec, isoWithOffset, plural } from './fmt.ts';
import { exerciseView } from './exercises.ts';

type TapLogView = Result<'loadTapLog'>;
type TapLift = TapLogView['lifts'][number];
type Tapped = Result<'tapSet'>;
type Log = NonNullable<Training['log']>;
type Kg = { kg: number; reps: number };

interface Op {
  server: string;
  id: string;
  at: string;
  dayKey: string;
  undo: string; // the id of the set this op takes back; empty for a set
  exercise: string;
  kg: number;
  reps: number;
  title: string;
  state: 'waiting' | 'sent' | 'failed';
  error: string;
  tries: number;
}

const QUEUE = 'app:/data/sets.json';
const CACHE = 'app:/data/training.json';
/** Lifts done without added weight: they start at 0 kg. */
const BODYWEIGHT = new Set(['Pull-up', 'Chin-up', 'Dip', 'Hanging Leg Raise', 'Hanging Knee Raise', 'GHD Sit-up', 'Reverse Hyperextension', 'Back Extension', 'Decline Crunch']);

const isBake = (e: unknown) => (e as { code?: string })?.code === 'bake';
const missing = (e: unknown) => (e as { code?: string })?.code === 'ENOENT';

let ops: Op[] | null = null;
let cache: { server: string; body: Training } | null = null;
let writing: Promise<unknown> = Promise.resolve();
let sending: Promise<Tapped> | null = null;
let seq = 0; // orders answers of the server; sentAt holds the moment a set was accepted
const sentAt = new Map<string, number>();

async function read<T>(storage: Storage, path: string): Promise<T | null> {
  try {
    return JSON.parse(new TextDecoder().decode(await storage.fs.readFile(path))) as T;
  } catch (e) {
    if (missing(e)) return null;
    throw e; // an unreadable queue is never overwritten by an empty one
  }
}

function write(storage: Storage, path: string, value: () => unknown): Promise<unknown> {
  const run = async () => {
    try {
      await storage.fs.mkdir('app:/data');
    } catch (e) {
      if (isBake(e)) throw e;
      if (!(await storage.fs.stat('app:/data').catch(() => null))?.isDirectory) throw e;
    }
    await storage.fs.atomicWriteFile(path, new TextEncoder().encode(JSON.stringify(value())));
  };
  writing = writing.then(run, run);
  return writing;
}

async function queue(storage: Storage): Promise<Op[]> {
  if (!ops) {
    const stored = (await read<Op[]>(storage, QUEUE)) ?? [];
    ops ??= stored;
  }
  return ops;
}
const save = (storage: Storage) => write(storage, QUEUE, () => ops ?? []);

/** The logical day of an instant in the phone's zone. It starts at midnight, or at the hour the person chose. */
export function logicalDay(now: number, offsetMin: number, starts?: readonly DayStart[]): string {
  const local = now + offsetMin * 60000;
  const key = new Date(local).toISOString().slice(0, 10);
  return new Date(local).getUTCHours() < startHour(starts, key) ? new Date(local - 86_400_000).toISOString().slice(0, 10) : key;
}

// ---------- the last training answer ----------

/** Training from the server, or the last one seen when there is no connection. */
export async function latestTraining(store: Store, storage: Storage, server: string): Promise<Training> {
  const asked = ++seq;
  try {
    const body = await getJson<Training>(store, server, '/v1/training');
    cache = { server, body };
    const all = await queue(storage);
    const settled = all.filter((o) => o.server === server && o.state === 'sent' && (sentAt.get(o.id) ?? 0) < asked);
    if (settled.length) {
      for (const o of settled) {
        all.splice(all.indexOf(o), 1);
        sentAt.delete(o.id);
      }
      await save(storage);
    }
    await write(storage, CACHE, () => cache).catch((e) => { if (isBake(e)) throw e; });
    return body;
  } catch (e) {
    if (isBake(e) || (e instanceof ApiFailure && e.status === 401)) throw e;
    const kept = await cached(storage, server);
    if (kept) return kept;
    throw e;
  }
}

async function cached(storage: Storage, server: string): Promise<Training | null> {
  if (cache?.server === server) return cache.body;
  const kept = await read<{ server: string; body: Training }>(storage, CACHE).catch((e) => { if (isBake(e)) throw e; return null; });
  if (kept?.server !== server) return null;
  cache ??= kept;
  return kept.body;
}

export async function forgetSets(storage: Storage, server: string): Promise<void> {
  ops = (await queue(storage)).filter((o) => o.server !== server);
  cache = null;
  await save(storage);
  await storage.fs.rm(CACHE).catch(() => undefined);
}

// ---------- what the screen shows ----------

const setText = (s: Kg) => (s.kg > 0 ? `${dec(s.kg, 2)} kg × ${s.reps}` : `${s.reps} opakování`);

function lastText(day: string, sets: Kg[]): string {
  const same = sets.every((s) => s.kg === sets[0].kg);
  const body = same
    ? `${sets[0].kg > 0 ? `${dec(sets[0].kg, 2)} kg × ` : ''}${sets.map((s) => s.reps).join(' / ')}${sets[0].kg > 0 ? '' : ' opak.'}`
    : sets.map((s) => `${dec(s.kg, 2)} × ${s.reps}`).join(', ');
  return `Minule (${dateShort(day)}): ${body}`;
}

interface Planned { sets: number; lo: number; kg: number | null; text: string }
function planned(target: string): Planned | null {
  const m = /^(\d+)\s*×\s*(\d+)(?:[-–](\d+))?(?:\s*@\s*(\d+(?:[,.]\d+)?)\s*kg)?$/.exec(target.trim());
  if (!m) return null;
  const kg = m[4] ? Number(m[4].replace(',', '.')) : null;
  const n = Number(m[1]);
  return { sets: n, lo: Number(m[2]), kg, text: `${n} ${plural(n, 'série', 'série', 'sérií')} × ${m[2]}${m[3] ? `–${m[3]}` : ''}${kg ? ` · ${dec(kg, 2)} kg` : ''}` };
}

/** The set to offer next: what was done last time in the same place, or today's last set once today went differently. */
export function nextSet(name: string, today: Kg[], last: Kg[], plan: Planned | null): Kg {
  const n = today.length;
  if (n === 0) {
    const top = Math.max(-1, ...last.map((s) => s.kg));
    if (plan?.kg != null && top >= 0 && plan.kg > top) return { kg: plan.kg, reps: plan.lo };
    return last[0] ?? { kg: BODYWEIGHT.has(name) || inLibrary(name)?.body ? 0 : 20, reps: plan?.lo ?? 10 };
  }
  const done = today[n - 1];
  return last[n] && last[n - 1].kg === done.kg ? last[n] : done;
}

/** Today's sets from the last answer with this phone's waiting changes on top. */
function mergedDay(log: Log | undefined, mine: Op[], day: string) {
  const taken = new Set(mine.filter((o) => o.undo).map((o) => o.undo));
  const lifts = new Map<string, (Kg & { id: string; status: string })[]>();
  const known = new Set<string>();
  for (const e of log?.dayKey === day ? log.today : []) {
    const sets = e.sets.filter((s) => !s.id || !taken.has(s.id)).map((s) => ({ kg: s.kg, reps: s.reps, id: s.id ?? '', status: '' }));
    for (const s of e.sets) if (s.id) known.add(s.id);
    if (sets.length) lifts.set(e.name, sets);
  }
  for (const o of mine) {
    if (o.undo || o.dayKey !== day || known.has(o.id) || taken.has(o.id)) continue;
    const status = o.state === 'waiting' ? 'Čeká na signál' : o.state === 'failed' ? o.error : '';
    lifts.set(o.exercise, [...(lifts.get(o.exercise) ?? []), { kg: o.kg, reps: o.reps, id: o.id, status: o.state === 'waiting' && o.tries === 0 ? '' : status }]);
  }
  return lifts;
}

/** `extra` is a lift picked from the whole library; it joins the list although nothing plans or remembers it. */
export async function tapLog(storage: Storage, server: string, now: number, offsetMin: number, extra = ''): Promise<TapLogView> {
  const body = await cached(storage, server);
  const mine = (await queue(storage)).filter((o) => o.server === server);
  const day = logicalDay(now, offsetMin, body?.dayStarts);
  const log = body?.log;
  const fresh = log?.dayKey === day;
  const today = mergedDay(log, mine, day);
  // An answer kept from an earlier day: what it calls today is already last time.
  const recent = new Map<string, { day: string; sets: Kg[] }>();
  if (log && !fresh) for (const e of [...log.today].reverse()) recent.set(e.name, { day: log.dayKey, sets: e.sets });
  for (const e of log?.recent ?? []) if (!recent.has(e.name)) recent.set(e.name, { day: e.dayKey, sets: e.sets });
  const plan = (fresh && body?.currentPlan) || body?.next || null;
  const targets = new Map((plan?.exercises ?? []).map((e) => [e.name, planned(e.target)]));

  const lifts: TapLift[] = [];
  const seen = new Set<string>();
  const group = (label: string, names: Iterable<string>) => {
    let heading = label;
    for (const name of names) {
      if (seen.has(name)) continue;
      seen.add(name);
      const view = exerciseView(name);
      const def = findExercise(name);
      const sets = today.get(name) ?? [];
      const last = recent.get(name);
      const target = targets.get(name) ?? null;
      const next = nextSet(name, sets, last?.sets ?? [], target);
      lifts.push({
        name, cs: view.cs, photoKey: view.photoKey, preview: view.preview, heading,
        search: [name, view.cs, ...(def?.aliases ?? [])].join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(),
        step: def?.step || 2.5,
        title: targets.has(name) ? plan?.title ?? '' : '',
        target: target ? `Plán: ${target.text}` : '',
        last: last?.sets.length ? lastText(last.day, last.sets) : 'První zápis tohohle cviku',
        kg: dec(next.kg, 2), reps: String(next.reps),
        sets: sets.map((s, i) => ({ id: s.id || `${i}`, label: `${i + 1}. série`, value: setText(s), status: s.status, undo: s.id !== '' && i === sets.length - 1 })),
      });
      heading = '';
    }
  };
  group('Dnes zapsané', today.keys());
  group(plan ? `Plán · ${plan.title}` : '', targets.keys());
  group('Naposledy', recent.keys());
  if ((findExercise(extra)?.step ?? 0) > 0) group('Z knihovny', [extra]);
  group('Všechny cviky', EXERCISES.filter((e) => e.step > 0).map((e) => e.name));
  // Stay with the lift in progress; otherwise start with the plan's first one.
  const latest = [...mine].reverse().find((o) => !o.undo && o.dayKey === day && today.has(o.exercise))?.exercise ?? [...today.keys()].at(-1);
  return {
    server, loaded: true, dayKey: day, lifts,
    first: latest ?? plan?.exercises[0]?.name ?? lifts[0].name,
    waiting: mine.filter((o) => o.state === 'waiting').length,
  };
}

// ---------- writing ----------

const answer = (server: string, ok: boolean, error = ''): Tapped => ({
  ok, error, waiting: (ops ?? []).filter((o) => o.server === server && o.state === 'waiting').length,
});

export async function tapSet(storage: Storage, server: string, exercise: string, kg: number, reps: number, title: string, at: number, offsetMin: number): Promise<Tapped> {
  if (!exercise || !(kg >= 0 && kg <= 500) || !Number.isInteger(reps) || reps < 1 || reps > 200) return answer(server, false, 'Zkontroluj váhu a opakování.');
  const dayKey = logicalDay(at, offsetMin, (await cached(storage, server))?.dayStarts);
  try {
    (await queue(storage)).push({
      server, id: crypto.randomUUID(), at: isoWithOffset(at, offsetMin), dayKey, undo: '',
      exercise, kg: Math.round(kg * 100) / 100, reps, title, state: 'waiting', error: '', tries: 0,
    });
    await save(storage);
  } catch (e) {
    if (isBake(e)) throw e;
    ops?.pop();
    return answer(server, false, 'Sérii se nepodařilo uložit do telefonu.');
  }
  return answer(server, true);
}

export async function undoSet(storage: Storage, server: string, id: string, at: number, offsetMin: number): Promise<Tapped> {
  const all = await queue(storage);
  const own = all.find((o) => o.server === server && o.id === id);
  // A set the server cannot know leaves the queue. Once a request went out, only the server can say, so it gets the undo too.
  if (own && (own.state === 'failed' || (own.state === 'waiting' && own.tries === 0))) all.splice(all.indexOf(own), 1);
  else if (!all.some((o) => o.undo === id)) {
    const dayKey = logicalDay(at, offsetMin, (await cached(storage, server))?.dayStarts);
    all.push({ server, id: crypto.randomUUID(), at: isoWithOffset(at, offsetMin), dayKey, undo: id, exercise: '', kg: 0, reps: 0, title: '', state: 'waiting', error: '', tries: 0 });
  }
  await save(storage);
  return answer(server, true);
}

/** Sends what waits, oldest first. No signal stops the round; the screen's timer starts the next one. */
export function flushSets(store: Store, storage: Storage, server: string): Promise<Tapped> {
  sending ??= flush(store, storage, server).finally(() => { sending = null; });
  return sending;
}

async function flush(store: Store, storage: Storage, server: string): Promise<Tapped> {
  const all = await queue(storage);
  if (!token(store)) return answer(server, false, REFUSED_TOKEN);
  for (;;) {
    const op = all.find((o) => o.server === server && o.state === 'waiting');
    if (!op) return answer(server, true);
    op.tries++;
    await save(storage); // from here on the server may know the set, even if its answer gets lost
    const body: SetRequest = op.undo
      ? { requestId: op.id, at: op.at, undo: op.undo }
      : { requestId: op.id, at: op.at, exercise: op.exercise, kg: op.kg, reps: op.reps, ...(op.title ? { title: op.title } : {}) };
    let res: Response;
    try {
      res = await fetch(`${base(server)}/v1/sets`, { method: 'POST', headers: headers(store), body: JSON.stringify(body), exactTimeout: 15000 });
    } catch (e) {
      if (isBake(e)) throw e;
      return answer(server, false, OFFLINE);
    }
    if (res.status === 401) return answer(server, false, REFUSED_TOKEN);
    if (res.ok) {
      op.state = 'sent';
      sentAt.set(op.id, ++seq);
    } else if (res.status === 400) {
      const refused = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      op.state = 'failed';
      op.error = refused?.error?.message ?? 'Server sérii odmítl.';
    } else {
      return answer(server, false, OFFLINE); // an older or busy server: the set keeps waiting
    }
    await save(storage);
  }
}
