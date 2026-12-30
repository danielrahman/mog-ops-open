// MOG OPS mock server, for `exact test`, `verify web` and offline work only: it speaks the
// real API (spec/API.md) with the fixtures from spec/fixtures, applies PATCHes in memory and
// plays an input turn on the event stream the way the real server reports one. It holds no
// real data and keeps nothing between runs. Start: `bun mock/server.ts` (PORT, MOG_TOKEN).
import type {
  DayClose, Entry, InputAccepted, InputRequest, Meal, MealItem, MealPatch, Progress, Reminder, Report, Settings,
  SettingsPatch, StreamEvent, ThreadPage, Today, Training, Workout,
} from '../../spec/api.ts';
import { inLibrary } from '../../spec/exercises.ts';
import { DEFAULT_PROFILE, type Profile } from '../../spec/profile.ts';
import type { IconRequest, Setup } from '../../spec/setup.ts';
import { mealSugars, sumSugars } from '../../spec/sugars.ts';
import todayJson from '../../spec/fixtures/today.json';
import threadJson from '../../spec/fixtures/thread.json';
import mealJson from '../../spec/fixtures/meal.json';
import trainingJson from '../../spec/fixtures/training.json';
import progressJson from '../../spec/fixtures/progress.json';
import settingsJson from '../../spec/fixtures/settings.json';
import remindersJson from '../../spec/fixtures/reminders.json';
import dayCloseJson from '../../spec/fixtures/day-close.json';
import { deflateSync } from 'node:zlib';

const PORT = Number(process.env.PORT ?? 8787);
const TOKEN = process.env.MOG_TOKEN ?? 'mog-dev';
const MAX_MEDIA = 15 * 1024 * 1024;

const clone = <T>(v: unknown): T => structuredClone(v) as T;
const round = Math.round;
const QUARTER: Record<string, string> = { '0.25': '¼', '0.5': '½', '0.75': '¾' };

// ---------- state ----------

const today = clone<Today>(todayJson);
today.foodPlan = {
  title: "Na zbytek dne", reason: "V posledních jídlech ti chyběla vláknina.",
  meals: [
    { slot:"Večer", title:"Kuřecí tortilla s fazolemi", kcal:545, p:46, c:61, f:13, fiber:11, tip:"Na omáčku smíchej jogurt, limetku a chipotle." },
    { slot:"Na noc", title:"Skyr s malinami", kcal:190, p:23, c:21, f:1, fiber:6, tip:"Na 200 g skyru přidej hrst malin." },
  ],
};
const training = clone<Training>(trainingJson);
// The mock starts set up, as the other tests expect. The token "mog-new" plays a server nobody has set up yet.
const newSetup = (done: boolean): Setup => ({
  done,
  profile: { ...clone<Profile>(DEFAULT_PROFILE), name: done ? 'Alex' : '' },
  keys: [{ provider: 'anthropic', source: null, last4: '' }, { provider: 'openai', source: done ? 'server' : null, last4: '' }],
  icon: { state: 'none', mediaId: null, error: null, photos: false },
});
const setups: Record<string, Setup> = { ready: newSetup(true), fresh: newSetup(false) };
const progress = clone<Progress>(progressJson);
progress.targets = {
  goal: 'cut',
  now: { kcal: 2300, p: 150, c: 264, f: 72, fiber: 29 },
  advice: {
    state: 'change', kcal: 2150, used: { low: 2350, high: 2650 }, perWeek: -0.1,
    reason: 'Za 21 dní jíš průměrně 2 390 kcal a váha se mění o -0,1 kg týdně, takže vydáš asi 2 350-2 650 kcal denně. Na pomalé hubnutí navrhuju 2 150 místo 2 300 kcal.',
  },
};
if (progress.checkin) progress.checkin.days = [7, 8, 9, 10, 11, 12, 13].map(d => ({ dayKey: `2026-12-${String(d).padStart(2, '0')}`, logged: d !== 10 }));
if (progress.checkin.days) progress.checkin.detail = {
  todayOpen: true, targets: today.targets, workoutTarget: 3,
  days: progress.checkin.days.map(({dayKey,logged},i) => ({
    dayKey, status: logged ? 'closed' : 'missing', workouts: logged ? (i%2 === 0 ? 1 : 0) : null,
    totals: logged ? { kcal:2010+i*70, p:132+i, c:213, f:77, fiber:19+i } : null,
    kcalInRange: logged ? i > 0 : null,
  })),
};
if (training.next) training.currentPlan = training.next;
training.log = {
  dayKey: '2026-12-14',
  today: training.latest!.exercises.map((e) => ({ name: e.name, sets: e.sets.map(({ kg, reps }) => ({ kg, reps })) })),
  recent: [
    { name: 'Pull-up', dayKey: '2026-12-11', sets: [{ kg: 0, reps: 10 }, { kg: 0, reps: 10 }, { kg: 0, reps: 8 }] },
    { name: 'Bench Press', dayKey: '2026-12-11', sets: [{ kg: 70, reps: 10 }, { kg: 70, reps: 6 }] },
  ],
};
const settings = clone<Settings>(settingsJson);
const reminders = clone<Reminder[]>(remindersJson);
const dayClose = clone<DayClose>(dayCloseJson);

/** A meal with what its totals are computed from: the whole meal's fiber is not in its items. */
const meals = new Map<string, { meal: Meal; fiber: number }>();
const entries: Entry[] = [];
const log: { seq: number; ev: StreamEvent }[] = [];
let seq = 0;
let counter = 200;
let briefTurn = 0;
let sseEnabled = true;
const inputs = new Map<string, InputAccepted>();
const media = new Map<string, { type: string; bytes: Uint8Array }>();
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();

for (const e of clone<ThreadPage>(threadJson).entries) {
  entries.push(e);
  seq = Math.max(seq, e.seq);
}

// MOCK_HISTORY=<n>: that many older questions and answers, for tests that read far back in the thread.
for (let i = Number(process.env.MOCK_HISTORY ?? 0); i > 0; i--) {
  const at = new Date(Date.parse('2026-12-14T08:00:00+01:00') - i * 3600_000).toISOString();
  entries.unshift(
    { type: 'user', seq: 0, id: `u_h${i}`, at, requestId: `h${i}`, kind: 'text', text: `Dotaz číslo ${i}`, status: 'done' },
    { type: 'coach', seq: 0, id: `c_h${i}`, at, replyTo: `u_h${i}`, model: 'claude-opus-5-5', streaming: false, text: `Odpověď číslo ${i}. ${sentences(1 + (i % 5))}` },
  );
}

// The report is an earlier snapshot of a workout that is no longer the latest.
const olderWorkout: Workout = {
  id: 'w_0', title: 'Trénink A', dayKey: '2026-12-11', at: '2026-12-11T17:20:00+01:00', effort: 3,
  exercises: [
    { name: 'Bench Press', sets: [{ kg: 60, reps: 10 }, { kg: 60, reps: 8 }], prev: { kg: 55, reps: [10, 10] } },
    { name: 'Leg Press', sets: [{ kg: 100, reps: 14 }, { kg: 110, reps: 12 }, { kg: 110, reps: 12 }] },
  ],
};
entries.unshift({
  type: 'report', seq: 100, id: 'rep_old', replyTo: 'u_old', at: olderWorkout.at,
  report: {
    kind: 'workout', workoutId: olderWorkout.id, title: olderWorkout.title, exercises: olderWorkout.exercises.slice(0, 1),
    chips: [{ id: 'c_w_0_open', label: 'Detail tréninku', action: { type: 'open', route: '/fitko/w_0' } }],
  },
});

function item(id: string, name: string, kcal: number, low: number, high: number, p: number, c: number, f: number, portion: string, tag?: 'leftover' | 'drink'): MealItem {
  return { id, name, kcal, range: { low, high }, p, c, f, portion, ...(tag ? { tag } : {}) };
}

function addMeal(meal: Meal, fiber: number): Meal {
  meals.set(meal.id, { meal, fiber });
  recompute(meal.id);
  return meal;
}

addMeal(clone<Meal>(mealJson), 4);
addMeal({
  id: 'm_1', at: '2026-12-14T14:30:00+01:00', dayKey: '2026-12-14', title: 'Tvaroh s ovocem', source: 'photo',
  photoMediaId: 'm_img0', confidence: 'high', eatenFraction: 1,
  items: [{ ...item('i_11', 'Tvaroh polotučný 250 g', 300, 280, 320, 33, 9, 12, '250 g'), sugars: 8, freeSugars: 0 }, { ...item('i_12', 'Jahody a banán', 120, 100, 140, 5, 36, 0, 'hrnek'), sugars: 24, freeSugars: 0 }],
  totals: { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, range: { low: 0, high: 0 } }, drivers: [],
}, 4);
addMeal({
  id: 'm_2', at: '2026-12-14T18:10:00+01:00', dayKey: '2026-12-14', title: 'Kuřecí bowl', source: 'voice', confidence: 'mid',
  eatenFraction: 1,
  items: [{ ...item('i_21', 'Kuřecí prsa 150 g', 250, 220, 280, 33, 0, 5, '150 g'), sugars: 0, freeSugars: 0 }, { ...item('i_22', 'Rýže a zelenina', 550, 480, 650, 3, 86, 24, 'miska'), sugars: 8, freeSugars: 4 }],
  totals: { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, range: { low: 0, high: 0 } },
  drivers: [{ id: 'd_oil', label: 'olej', options: [
    { id: 'o_none', label: 'Bez oleje', kcalDelta: -90, sugarsDelta: 0, freeSugarsDelta: 0, selected: false },
    { id: 'o_std', label: 'Lžíce', kcalDelta: 0, selected: true },
    { id: 'o_more', label: 'Hodně', kcalDelta: 120, sugarsDelta: 0, freeSugarsDelta: 0, selected: false },
  ] }],
}, 7);
addMeal({
  id: 'm_3', at: '2026-12-14T21:41:00+01:00', dayKey: '2026-12-14', title: 'Kotleta a Birell', source: 'photo',
  photoMediaId: 'm_img1', confidence: 'mid', eatenFraction: 1,
  items: [
    item('i_1', 'Kotleta z přeštíka (bez přílohy)', 500, 380, 590, 42, 2, 36, 'celá porce'),
    item('i_2', 'Birell světlý 0,5 l', 105, 105, 105, 0, 25, 0, '0,5 l', 'drink'),
    item('i_3', 'Špagety s kuřetem', 0, 0, 0, 0, 0, 0, 'na noc', 'leftover'),
  ],
  totals: { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, range: { low: 0, high: 0 } },
  drivers: [
    { id: 'd_birell', label: 'Birell', options: [
      { id: 'o_05', label: 'Velký 0,5 l', kcalDelta: 0, selected: true },
      { id: 'o_03', label: 'Malý 0,3 l', kcalDelta: -42, selected: false },
    ] },
    { id: 'd_fat', label: 'tuk na kotletě', options: [
      { id: 'o_lean', label: 'Libová', kcalDelta: -80, selected: false },
      { id: 'o_std', label: 'Běžná', kcalDelta: 0, selected: true },
      { id: 'o_fat', label: 'Prorostlá', kcalDelta: 90, selected: false },
    ] },
  ],
}, 1);

/** The meals the day counts, in the order eaten. */
const dayMeals = ['m_1', 'm_2'];

function recompute(id: string): void {
  const m = meals.get(id);
  if (!m) return;
  const meal = m.meal;
  const f = meal.eatenFraction;
  const delta = meal.drivers.reduce((s, d) => s + (d.options.find((o) => o.selected)?.kcalDelta ?? 0), 0);
  const sum = (k: 'kcal' | 'p' | 'c' | 'f') => meal.items.reduce((s, i) => s + i[k], 0);
  const low = meal.items.reduce((s, i) => s + i.range.low, 0) + delta;
  const high = meal.items.reduce((s, i) => s + i.range.high, 0) + delta;
  const carbsDelta = meal.drivers.reduce((s, d) => s + (d.options.find(o => o.selected)?.carbsDelta ?? 0), 0);
  const c = Math.max(0, round((sum('c') + carbsDelta) * f * 10) / 10);
  meal.totals = {
    ...mealSugars(meal.items, f, meal.drivers, c),
    kcal: round((sum('kcal') + delta) * f), p: round(sum('p') * f), c, f: round(sum('f') * f),
    fiber: round(m.fiber * f), range: { low: round(low * f), high: round(high * f) },
  };
  if (f < 1) {
    const rest = round((1 - f) * 100) / 100;
    meal.leftover = { fraction: rest, label: `V lednici ${QUARTER[String(rest)] ?? `${round(rest * 100)} %`}`, offerTomorrow: meal.leftover?.offerTomorrow ?? true };
  } else if (meal.leftover) {
    delete meal.leftover;
  }
}

function refreshToday(): void {
  const list = dayMeals.map((id) => meals.get(id)?.meal).filter((m): m is Meal => !!m);
  const t = { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, low: 0, high: 0 };
  for (const m of list) {
    t.kcal += m.totals.kcal; t.p += m.totals.p; t.c += m.totals.c; t.f += m.totals.f; t.fiber += m.totals.fiber;
    t.low += m.totals.range.low; t.high += m.totals.range.high;
  }
  today.totals = { ...sumSugars(list.map(m => m.totals)), kcal: t.kcal, p: t.p, c: t.c, f: t.f, fiber: t.fiber, kcalRange: { low: t.low, high: t.high } };
  today.remaining = { kcal: today.targets.kcal - t.kcal, p: today.targets.p - t.p };
  today.meals = list.map((m) => ({ id: m.id, at: m.at, title: m.title, kcal: m.totals.kcal, p: m.totals.p, confidence: m.confidence }));
  today.timeline.events = today.timeline.events.filter((e) => e.kind !== 'meal' || (e.ref && dayMeals.includes(e.ref)));
  for (const m of list) {
    if (!today.timeline.events.some((e) => e.ref === m.id)) {
      today.timeline.events.push({ id: `e_${m.id}`, at: m.at, kind: 'meal', label: m.title, kcal: m.totals.kcal, ref: m.id });
    }
  }
  today.timeline.events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const q of today.quests) {
    if (q.id === 'q_meals') {
      q.progress = Math.min(1, list.length / 2);
      q.done = list.length >= 2;
    }
    if (q.id === 'q_protein') {
      q.progress = Math.min(1, round((t.p / 130) * 100) / 100);
      q.done = t.p >= 130;
    }
  }
}
refreshToday();

// ---------- the event log ----------

const encoder = new TextEncoder();

function frame(s: number, ev: StreamEvent): Uint8Array {
  return encoder.encode(`id: ${s}\ndata: ${JSON.stringify(ev)}\n\n`);
}

function emit(ev: StreamEvent): number {
  seq++;
  log.push({ seq, ev });
  for (const c of clients) {
    try {
      c.enqueue(frame(seq, ev));
    } catch {
      clients.delete(c);
    }
  }
  return seq;
}

/** A new entry takes the seq of the event that brings it; a replaced one keeps its own. */
function putEntry(e: Entry): void {
  const i = entries.findIndex((x) => x.id === e.id);
  const full = { ...e, seq: i < 0 ? seq + 1 : entries[i].seq } as Entry;
  if (i < 0) entries.push(full);
  else entries[i] = full;
  emit({ type: 'entry', entry: full });
}

const streaming = (id: string) => entries.some((e) => e.id === id && e.type === 'coach' && e.streaming);

/** Events after `after`; deltas of a finished reply are not replayed, its final entry carries the text. */
const since = (after: number) => log.filter((x) => x.seq > after && !(x.ev.type === 'delta' && !streaming(x.ev.entryId)));

setInterval(() => {
  for (const c of clients) {
    try {
      c.enqueue(encoder.encode('data: {"type":"ping"}\n\n'));
    } catch {
      clients.delete(c);
    }
  }
}, 15000);

// ---------- an input turn ----------

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Numbered sentences, so a test can tell which line it looks at. */
function sentences(n: number): string {
  return Array.from({ length: n }, (_, i) => `Bod ${i + 1}: rýže, kuře a zelenina ti dnes pokryjí většinu bílkovin i vlákniny.`).join('\n\n');
}

interface Canned { transcript: string; title: string; confidence: Meal['confidence']; items: MealItem[]; fiber: number }

function canned(kind: InputRequest['kind'], n: number): Canned {
  if (kind === 'photo') {
    return {
      transcript: '', title: 'Kuřecí řízek s bramborem', confidence: 'mid', fiber: 4,
      items: [item(`i_${n}a`, 'Kuřecí řízek 180 g', 430, 360, 520, 38, 18, 22, '180 g'), item(`i_${n}b`, 'Vařené brambory 200 g', 160, 140, 180, 4, 34, 0, '200 g')],
    };
  }
  if (kind === 'voice') {
    return {
      transcript: 'Dal jsem si tvaroh s banánem.', title: 'Tvaroh s banánem', confidence: 'high', fiber: 3,
      items: [item(`i_${n}a`, 'Tvaroh polotučný 250 g', 300, 280, 320, 33, 9, 12, '250 g'), item(`i_${n}b`, 'Banán', 107, 95, 120, 1, 27, 0, '1 kus')],
    };
  }
  return {
    transcript: '', title: 'Skyr s borůvkami', confidence: 'high', fiber: 2,
    items: [item(`i_${n}a`, 'Skyr natur 140 g', 92, 85, 100, 15, 6, 0, '140 g'), item(`i_${n}b`, 'Borůvky 80 g', 46, 40, 55, 1, 11, 0, '80 g')],
  };
}

async function runTurn(req: InputRequest, userId: string, n: number): Promise<void> {
  const base = entries.find((e) => e.id === userId);
  if (!base || base.type !== 'user') return;
  const c = canned(req.kind, n);
  const turn = (status: 'transcribing' | 'thinking' | 'done') => emit({ type: 'turn', requestId: req.requestId, status });
  await wait(60);
  // A voice message, or a photo with a voice note said over it (its last media id), is transcribed first.
  const note = req.kind === 'photo' && req.mediaIds?.some(id => media.get(id)?.type.startsWith('audio/'));
  if (req.kind === 'voice' || note) {
    turn('transcribing');
    await wait(240);
    putEntry({ ...base, transcript: note ? 'Řízek jsem snědl celý, brambory jen napůl.' : c.transcript, status: 'thinking' });
  }
  turn('thinking');
  await wait(150);

  // "Dlouze ..." is answered by 24 sentences and "Krátce ..." by one, with nothing logged.
  const plain = req.text?.startsWith('Dlouze') ? `Rozepíšu to.\n\n${sentences(24)}` : req.text?.startsWith('Krátce') ? 'Dneska stačí jedno jídlo.' : '';
  const fix = req.context?.mealId && meals.has(req.context.mealId) ? req.context.mealId : '';
  let report: Report | null = null;
  let words: string[];
  if (plain) {
    words = plain.match(/\S+\s*/g)?.reduce<string[]>((all, w, i) => (i % 6 ? (all[all.length - 1] += w) : all.push(w), all), []) ?? [];
  } else if (fix) {
    words = ['Opraveno. ', 'Nová čísla najdeš v detailu jídla, ', 'den jsem přepočítal.'];
  } else {
    const mealId = `m_${n}`;
    const meal = addMeal({
      id: mealId, at: req.createdAt, dayKey: today.dayKey, title: c.title, source: req.kind,
      ...(req.kind === 'photo' && req.mediaIds?.[0] ? { photoMediaId: req.mediaIds[0] } : {}),
      confidence: c.confidence, items: c.items, eatenFraction: 1,
      totals: { kcal: 0, p: 0, c: 0, f: 0, fiber: 0, range: { low: 0, high: 0 } }, drivers: [],
    }, c.fiber);
    dayMeals.push(mealId);
    refreshToday();
    // As on the server, a plain log leaves the coach's line on Dnes empty (gamelogic DNES_QUIET).
    today.mascot = { mood: 'chill', text: '' };
    report = {
      kind: 'meal', mealId, title: 'Jídlo', confidence: c.confidence, items: meal.items,
      eaten: { fraction: meal.eatenFraction, totals: meal.totals },
      dayTotals: { kcal: today.totals.kcal, kcalTarget: today.targets.kcal, p: today.totals.p, pTarget: today.targets.p },
      chips: [
        { id: `ch_${n}_1`, label: 'Byla to menší porce', action: { type: 'patchMeal', mealId, patch: { eatenFraction: 0.75 } } },
        { id: `ch_${n}_2`, label: 'Opravím hlasem', action: { type: 'open', route: `/kouc?opravit=${mealId}` } },
      ],
    };
    words = ['Zapsáno. ', `${c.title} dává ${meal.totals.p} g bílkovin, `, `do cíle ti zbývá ${Math.max(0, today.remaining.p)} g.`];
  }

  const coachId = `c_${n + 1}`;
  const model = settings.roles.chat.model;
  const coach = { seq: 0, id: coachId, at: req.createdAt, type: 'coach' as const, replyTo: userId, model, streaming: true, text: '' };
  putEntry(coach);
  for (const w of words) {
    await wait(plain ? 60 : 100);
    const cur = entries.find((e) => e.id === coachId);
    if (cur && cur.type === 'coach') cur.text += w;
    emit({ type: 'delta', entryId: coachId, text: w });
  }
  await wait(100);
  putEntry({ ...coach, text: words.join(''), streaming: false });
  if (report) {
    await wait(50);
    putEntry({ seq: 0, id: `rep_${n + 2}`, at: req.createdAt, type: 'report', replyTo: userId, report });
  }
  await wait(50);
  const latest = entries.find((e) => e.id === userId);
  if (latest && latest.type === 'user') putEntry({ ...latest, status: 'done' });
  turn('done');
  await wait(50);
  emit({ type: 'changed', what: ['today'] });
}

// ---------- HTTP ----------

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, last-event-id, cache-control',
  'access-control-expose-headers': 'content-type',
  'access-control-max-age': '600',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...CORS } });
const fail = (status: number, code: string, message: string) => json(status, { error: { code, message } });

// A placeholder photo (a warm gradient) and a second of quiet sound, for media the fixtures
// name but nobody uploaded.
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}
function png(width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = 200 - Math.round((y / height) * 60);
      raw[o + 1] = 150 - Math.round((x / width) * 40);
      raw[o + 2] = 110;
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const h = new DataView(ihdr.buffer);
  h.setUint32(0, width);
  h.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}
const PNG = png(160, 120);
function wav(): Uint8Array {
  const rate = 8000, n = rate;
  const buf = new DataView(new ArrayBuffer(44 + n * 2));
  const s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) buf.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt ');
  buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
  buf.setUint32(24, rate, true); buf.setUint32(28, rate * 2, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true);
  s(36, 'data'); buf.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) buf.setInt16(44 + i * 2, Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 600), true);
  return new Uint8Array(buf.buffer);
}

async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

function events(req: Request, url: URL): Response {
  if (!sseEnabled) return fail(404, 'not_found', 'Tenhle server stream nenabízí.');
  const after = Number(url.searchParams.get('after') ?? req.headers.get('last-event-id') ?? 0) || 0;
  let me: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      me = c;
      c.enqueue(encoder.encode(':\n\n')); // the head goes out now (Apple waits for body bytes)
      for (const x of since(after)) c.enqueue(frame(x.seq, x.ev));
      clients.add(c);
    },
    cancel() {
      if (me) clients.delete(me);
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...CORS } });
}

async function route(req: Request, url: URL): Promise<Response> {
  const path = url.pathname;
  const m = req.method;
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (path === '/v1/health') return json(200, { ok: true, version: 'mock' });
  if (path === '/__mock/sse' && m === 'POST') {
    const b = await body<{ enabled?: boolean }>(req);
    sseEnabled = b?.enabled !== false;
    if (!sseEnabled) for (const c of clients) { try { c.close(); } catch { /* gone */ } }
    if (!sseEnabled) clients.clear();
    return json(200, { ok: true, sse: sseEnabled });
  }
  const auth = req.headers.get('authorization');
  if (auth !== `Bearer ${TOKEN}` && auth !== 'Bearer mog-new') return fail(401, 'unauthorized', 'Neplatný token.');
  const setup = auth === 'Bearer mog-new' ? setups.fresh : setups.ready;
  const setupAnswer = () => {
    emit({ type: 'changed', what: ['settings', 'today', 'training'] });
    return json(200, setup);
  };
  if (path === '/v1/setup' && m === 'GET') return json(200, setup);
  if (path === '/v1/setup' && m === 'PUT') {
    const p = await body<Profile>(req);
    if (!p?.plan?.length || !p.targets?.kcal) return fail(400, 'bad_request', 'Profil nemá správný tvar.');
    setup.profile = p;
    setup.done = true;
    return setupAnswer();
  }
  const keyMatch = path.match(/^\/v1\/keys\/(anthropic|openai)$/);
  if (keyMatch) {
    const slot = setup.keys.find((k) => k.provider === keyMatch[1])!;
    if (m === 'DELETE') {
      slot.source = null;
      slot.last4 = '';
      return setupAnswer();
    }
    const key = (await body<{ key?: string }>(req))?.key ?? '';
    if (!key.startsWith(slot.provider === 'openai' ? 'sk-' : 'sk-ant-')) return fail(400, 'bad_request', `Tohle nevypadá jako klíč ${slot.provider === 'openai' ? 'OpenAI' : 'Anthropic'}.`);
    slot.source = 'app';
    slot.last4 = key.slice(-4);
    return setupAnswer();
  }
  if (path === '/v1/icon') {
    if (m === 'DELETE') {
      setup.icon = { state: 'none', mediaId: null, error: null, photos: false };
      return setupAnswer();
    }
    if (m === 'PATCH') {
      setup.icon.photos = (await body<{ photos?: boolean }>(req))?.photos === true;
      return setupAnswer();
    }
    const p = await body<IconRequest>(req);
    if (!p?.consent || !media.has(p.mediaId)) return fail(400, 'bad_request', 'Nejdřív nahraj fotku.');
    media.delete(p.mediaId);
    setup.icon = { state: 'ready', mediaId: 'm_img_icon', error: null, photos: false };
    return setupAnswer();
  }

  if (path === '/v1/events' && m === 'GET') return events(req, url);
  if (path === '/v1/events/poll' && m === 'GET') {
    const after = Number(url.searchParams.get('after') ?? 0) || 0;
    const waitS = Math.min(25, Number(url.searchParams.get('wait') ?? 0) || 0);
    const until = Date.now() + waitS * 1000;
    while (since(after).length === 0 && Date.now() < until) await wait(200);
    const list = since(after);
    return json(200, { events: list.map((x) => ({ ...x.ev, seq: x.seq })), last: list.length ? list[list.length - 1].seq : Math.max(after, seq) });
  }
  if (path === '/v1/thread' && m === 'GET') {
    const before = Number(url.searchParams.get('before') ?? 0) || Infinity;
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
    const older = entries.filter((e) => e.seq < before);
    return json(200, { entries: older.slice(-limit), hasMore: older.length > limit, last: seq } satisfies ThreadPage);
  }

  const mediaMatch = path.match(/^\/v1\/media\/([^/]+)$/);
  if (mediaMatch) {
    const id = decodeURIComponent(mediaMatch[1]);
    if (m === 'PUT') {
      const bytes = new Uint8Array(await req.arrayBuffer());
      if (bytes.length > MAX_MEDIA) return fail(413, 'too_large', 'Soubor je větší než 15 MB.');
      const type = req.headers.get('content-type') ?? 'application/octet-stream';
      media.set(id, { type, bytes });
      return json(200, { id, bytes: bytes.length, contentType: type });
    }
    if (m === 'GET') {
      const kept = media.get(id);
      if (kept) return new Response(kept.bytes, { headers: { 'content-type': kept.type, ...CORS } });
      if (id.startsWith('m_aud')) return new Response(wav(), { headers: { 'content-type': 'audio/wav', ...CORS } });
      if (id.startsWith('m_img') || id.startsWith('m_look')) return new Response(PNG, { headers: { 'content-type': 'image/png', ...CORS } });
      return fail(404, 'not_found', 'Soubor neexistuje.');
    }
  }

  // Dictation: any audio body comes back as the same sentence, nothing is stored.
  if (path === '/v1/transcribe' && m === 'POST') {
    const type = (req.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!type.startsWith('audio/')) return fail(400, 'bad_request', 'Přepis bere jen zvuk (m4a, mp4, wav, webm, ogg).');
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.length === 0) return fail(400, 'bad_request', 'Prázdná nahrávka.');
    return json(200, { text: 'Dal jsem si banán a skyr.' });
  }

  if (path === '/v1/inputs' && m === 'POST') {
    const r = await body<InputRequest>(req);
    if (!r || typeof r.requestId !== 'string' || r.requestId === '' || typeof r.createdAt !== 'string' || !['voice', 'photo', 'text'].includes(r.kind)) {
      return fail(400, 'bad_request', 'Zpráva nemá správný tvar.');
    }
    const seen = inputs.get(r.requestId);
    if (seen) return json(202, seen);
    if ((r.kind === 'voice' || r.kind === 'photo') && !(r.mediaIds ?? []).every((id) => media.has(id))) {
      return fail(400, 'bad_request', 'Soubor ke zprávě chybí. Pošli ho znovu.');
    }
    if (r.kind !== 'text' && (r.mediaIds ?? []).length === 0) return fail(400, 'bad_request', 'Zpráva nemá soubor.');
    if (r.kind === 'text' && !(r.text ?? '').trim()) return fail(400, 'bad_request', 'Prázdná zpráva.');
    if (r.text?.startsWith('Odmítni')) {
      await wait(400);
      return fail(422, 'refused', 'Tuhle zprávu server nepřijal.');
    }
    if (r.text?.includes('pomalý signál')) await wait(800);
    const n = counter;
    counter += 3;
    const userId = `u_${n}`;
    putEntry({
      seq: 0, id: userId, at: r.createdAt, type: 'user', requestId: r.requestId, kind: r.kind,
      voiceMediaId: r.kind === 'photo' ? r.mediaIds?.find(id => media.get(id)?.type.startsWith('audio/')) : undefined,
      ...(r.text ? { text: r.text } : {}), ...(r.mediaIds ? { mediaIds: r.mediaIds } : {}),
      ...(r.durationMs ? { durationMs: r.durationMs } : {}), status: 'queued',
    });
    emit({ type: 'turn', requestId: r.requestId, status: 'queued' });
    const accepted: InputAccepted = { requestId: r.requestId, entryId: userId, status: 'queued' };
    inputs.set(r.requestId, accepted);
    void runTurn(r, userId, n);
    return json(202, accepted);
  }

  if (path === '/v1/today' && m === 'GET') return json(200, today);
  const briefMatch = path.match(/^\/v1\/brief\/([^/]+)\/(accept|another)$/);
  if (briefMatch && m === 'POST') {
    if (!today.brief || today.brief.id !== briefMatch[1]) return fail(404, 'not_found', 'Tenhle návrh už neplatí.');
    if (briefMatch[2] === 'accept') {
      today.timeline.events.push({ id: `e_plan_${today.brief.id}`, at: '2026-12-14T22:30:00+01:00', kind: 'planned', label: today.brief.title });
      today.timeline.events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      today.brief = null;
    } else {
      briefTurn++;
      today.brief = briefTurn % 2 === 1
        ? { id: `b_${briefTurn + 1}`, title: 'Tvaroh s ovocem a hrst ořechů', body: 'Rychlé, 40 g bílkovin a žádné vaření.', actions: [{ id: 'accept', label: 'Beru' }, { id: 'another', label: 'Chci jiný návrh' }] }
        : { id: `b_${briefTurn + 1}`, title: 'Kotleta bez přílohy a velký Birell', body: 'Špagety si nech zabalit na 1:30.', actions: [{ id: 'accept', label: 'Beru' }, { id: 'another', label: 'Chci jiný návrh' }] };
    }
    emit({ type: 'changed', what: ['today'] });
    return json(200, today);
  }
  if (path === '/v1/day/close' && m === 'POST') {
    if (!today.closed) {
      today.closed = true;
      today.rank = dayClose.rankAfter;
      today.streak = dayClose.streak;
      today.mascot = dayClose.mascot;
      putEntry({ seq: 0, id: 'sys_close', at: today.now, type: 'system', text: 'Den uzavřen' });
      if (dayClose.promoted) putEntry({ seq: 0, id: 'sys_rank', at: today.now, type: 'system', text: `Postup na ${dayClose.rankAfter.name.toLowerCase()}` });
      emit({ type: 'changed', what: ['today', 'progress'] });
    }
    return json(200, dayClose);
  }

  const mealMatch = path.match(/^\/v1\/meals\/([^/]+)$/);
  if (mealMatch) {
    const id = decodeURIComponent(mealMatch[1]);
    const kept = meals.get(id);
    if (!kept) return fail(404, 'not_found', 'Jídlo neexistuje.');
    if (m === 'GET') return json(200, kept.meal);
    if (m === 'PATCH') {
      const p = await body<MealPatch>(req);
      if (!p) return fail(400, 'bad_request', 'Oprava nemá správný tvar.');
      const meal = kept.meal;
      if (p.eatenFraction !== undefined) {
        if (typeof p.eatenFraction !== 'number' || p.eatenFraction < 0 || p.eatenFraction > 1) return fail(400, 'bad_request', 'Porce musí být mezi 0 a 1.');
        meal.eatenFraction = p.eatenFraction;
      }
      for (const ch of p.driverChoices ?? []) {
        const d = meal.drivers.find((x) => x.id === ch.driverId);
        if (!d || !d.options.some((o) => o.id === ch.optionId)) return fail(400, 'bad_request', 'Tahle volba k jídlu nepatří.');
        for (const o of d.options) o.selected = o.id === ch.optionId;
      }
      recompute(id);
      if (p.leftoverOfferTomorrow !== undefined && meal.leftover) meal.leftover.offerTomorrow = p.leftoverOfferTomorrow;
      if (p.deleted) {
        meals.delete(id);
        const i = dayMeals.indexOf(id);
        if (i >= 0) dayMeals.splice(i, 1);
      }
      refreshToday();
      for (const e of entries) {
        if (e.type !== 'report' || e.report.kind !== 'meal' || e.report.mealId !== id) continue;
        const chips = e.report.chips.map(chip => {
          if (chip.id !== 'c_1') return chip;
          const small = meal.drivers[0].options[1].selected;
          return { ...chip, label: small ? '✓ Malý Birell · Vrátit' : 'Byl to malý Birell',
            action: { type: 'patchMeal' as const, mealId:id, patch:{driverChoices:[{driverId:'d_birell',optionId:small ? 'o_05' : 'o_03'}]} } };
        });
        putEntry({ ...e, report:{ ...e.report, chips, title:meal.title, items:meal.items,
          eaten:{ fraction:meal.eatenFraction, totals:meal.totals } } });
      }
      emit({ type: 'changed', what: ['today'] });
      return json(200, meal);
    }
  }

  if (path === '/v1/exercise-photos' && m === 'GET') return json(200, {photos: [], library: setup.profile.plan.flatMap((d) => d.exercises.map((x) => x.name)).filter((n) => inLibrary(n))});
  if (path.startsWith('/v1/exercise-art/') && m === 'GET') return new Response(PNG, { headers: { 'content-type': 'image/png', ...CORS } });
  if (path === '/v1/training' && m === 'GET') return json(200, training);
  if (path === '/v1/sets' && m === 'POST') {
    const b = await body<{ requestId?: string; exercise?: string; kg?: number; reps?: number; undo?: string }>(req);
    const log = training.log;
    if (!b?.requestId || !log) return fail(400, 'bad_request', 'Chybí requestId.');
    if (b.undo) {
      for (const e of log.today) e.sets = e.sets.filter((s) => s.id !== b.undo);
      log.today = log.today.filter((e) => e.sets.length);
    } else if (!log.today.some((e) => e.sets.some((s) => s.id === b.requestId))) {
      const set = { id: b.requestId, kg: b.kg ?? 0, reps: b.reps ?? 0 };
      const row = log.today.find((e) => e.name === b.exercise);
      if (row) row.sets.push(set);
      else log.today.push({ name: b.exercise ?? '', sets: [set] });
    }
    emit({ type: 'changed', what: ['training', 'today', 'progress'] });
    return json(200, { ok: true, workoutId: 'w_1' });
  }
  const workoutMatch = path.match(/^\/v1\/workouts\/([^/]+)$/);
  if (workoutMatch && (m === 'GET' || m === 'PATCH')) {
    const id = decodeURIComponent(workoutMatch[1]);
    const workout = [training.latest, olderWorkout].find(w => w?.id === id);
    if (!workout) return fail(404, 'not_found', 'Trénink neexistuje.');
    if (m === 'GET') return json(200, workout);
    const p = await body<{ effort?: number }>(req);
    if (!p || typeof p.effort !== 'number' || p.effort < 1 || p.effort > 5) return fail(400, 'bad_request', 'Námaha je číslo 1 až 5.');
    workout.effort = Math.round(p.effort);
    const h = training.history.find((x) => x.id === id);
    if (h) h.effort = workout.effort;
    emit({ type: 'changed', what: ['training'] });
    return json(200, workout);
  }

  if (path === '/v1/progress' && m === 'GET') return json(200, progress);
  if (path === '/v1/targets' && m === 'PATCH') {
    const { kcal } = await body<{ kcal?: number }>(req);
    if (typeof kcal !== 'number' || kcal < 1200 || kcal > 6000) return fail(400, 'bad_request', 'Cíl nemá správný tvar.');
    progress.targets = { goal: 'cut', now: { ...progress.targets!.now, kcal }, advice: { state: 'hold', reason: 'Cíl se měnil nebo potvrdil před pár dny, další úpravu navrhnu nejdřív po týdnu.', used: { low: 2350, high: 2650 }, perWeek: -0.1, kcal: null } };
    return json(200, progress);
  }
  if (path === '/v1/settings' && m === 'GET') return json(200, settings);
  if (path === '/v1/settings' && m === 'PATCH') {
    const p = await body<SettingsPatch>(req);
    if (!p) return fail(400, 'bad_request', 'Nastavení nemá správný tvar.');
    if (p.roles) {
      for (const role of ['chat', 'photo', 'weekly'] as const) {
        const c = p.roles[role];
        if (!c) continue;
        const offered = settings.available.find((x) => x.provider === c.provider)?.models.some((x) => x.id === c.model);
        if (!offered) return fail(400, 'bad_request', 'Tenhle model server nenabízí.');
      }
      settings.roles = { ...settings.roles, ...p.roles };
    }
    if (p.reminders) settings.reminders = { ...settings.reminders, ...p.reminders };
    emit({ type: 'changed', what: p.reminders ? ['settings', 'reminders'] : ['settings'] });
    return json(200, settings);
  }
  const memoryMatch = path.match(/^\/v1\/memory\/([^/]+)$/);
  if (memoryMatch && m === 'DELETE') {
    const id = decodeURIComponent(memoryMatch[1]);
    if (!settings.memory.some((x) => x.id === id)) return fail(404, 'not_found', 'Tohle si nepamatuju.');
    settings.memory = settings.memory.filter((x) => x.id !== id);
    emit({ type: 'changed', what: ['settings'] });
    return json(200, settings);
  }
  if (path === '/v1/reminders' && m === 'GET') return json(200, settings.reminders.enabled ? reminders : []);

  return fail(404, 'not_found', 'Tahle cesta neexistuje.');
}

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  idleTimeout: 0, // event streams stay open; pings come every 15 s
  async fetch(req) {
    try {
      return await route(req, new URL(req.url));
    } catch {
      return fail(500, 'internal', 'Mock serveru se něco nepovedlo.');
    }
  },
});
console.log(`MOG OPS mock na http://127.0.0.1:${PORT}`);
