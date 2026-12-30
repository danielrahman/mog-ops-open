// The setup: the profile with its targets, the person's API keys, the mog icon and the training plan. The plan being
// edited is pure data: a starting plan plus a list of edits, so the view can always ask for the same result again.
import type { Result, Storage, Store } from '../app.contract.d.ts';
import type { Setup } from '../spec/setup.ts';
import {
  LETTERS, MUSCLES, dose, groupLabel, groupOf, liftsFor, muscleOf, planTemplate, suggestTargets, targetsFrom,
  type Gear, type Goal, type Muscle, type PlanDay, type Profile, type Targets,
} from '../spec/profile.ts';
import { safeGoal, startTargets, type Activity, type Body, type Sex } from '../spec/targets.ts';
import { inLibrary } from '../spec/exercises.ts';
import { exerciseView } from './exercises.ts';
import { call, getJson, reply } from './http.ts';
import { uploadPhoto } from './outbox.ts';

type SetupView = Result<'loadSetup'>;
type Draft = Result<'planDraft'>;
type Reply = Result<'saveSetup'>;

const NAMES: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };
export const WEEKDAYS = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];
const isGear = (v: string): v is Gear => v === 'gym' || v === 'dumbbells' || v === 'bodyweight';
const isGoal = (v: string): v is Goal => v === 'cut' || v === 'keep' || v === 'gain';

export async function loadSetup(store: Store, server: string): Promise<SetupView> {
  const s = await getJson<Setup>(store, server, '/v1/setup');
  const { profile: p, icon } = s;
  return {
    server,
    loaded: true,
    done: s.done,
    name: p.name,
    goal: p.goal,
    note: p.note,
    kcal: String(p.targets.kcal),
    protein: String(p.targets.p),
    kg: p.body ? String(p.body.kg).replace('.', ',') : '',
    cm: p.body ? String(p.body.cm) : '',
    born: p.body ? String(p.body.birthYear) : '',
    sex: p.body?.sex ?? 'x',
    activity: p.body?.activity ?? 'low',
    gear: p.gear,
    planJson: JSON.stringify(p.plan),
    targetsJson: JSON.stringify(p.targets),
    planDays: p.plan.length,
    keys: s.keys.map((k) => ({
      provider: k.provider,
      label: NAMES[k.provider] ?? k.provider,
      connected: k.source !== null,
      own: k.source === 'app',
      status: k.source === 'app' ? `Připojeno, končí na ${k.last4}` : k.source === 'server' ? 'Nastaveno přímo na serveru' : 'Není připojeno',
    })),
    hasOpenai: s.keys.some((k) => k.provider === 'openai' && k.source !== null),
    hasAnthropic: s.keys.some((k) => k.provider === 'anthropic' && k.source !== null),
    icon: icon.state,
    iconWorking: icon.state === 'queued' || icon.state === 'running',
    iconId: icon.mediaId ?? '',
    iconError: icon.error ?? '',
    iconPhotos: icon.photos,
  };
}

const number = (v: string) => Number(v.trim().replace(',', '.'));

/** The measures when all of them make sense, null when height or year is still empty, 'wrong' when one is a typo. */
function measures(kg: string, cm: string, born: string, sex: string, activity: string, year: number): Body | null | 'wrong' {
  if (cm.trim() === '' || born.trim() === '') return null;
  const body = { kg: number(kg), cm: number(cm), birthYear: number(born), sex: sex as Sex, activity: activity as Activity };
  const age = year - body.birthYear;
  const fits = body.kg >= 35 && body.kg <= 300 && body.cm >= 120 && body.cm <= 230 && age >= 13 && age <= 100;
  return fits && Number.isInteger(body.cm) && Number.isInteger(body.birthYear) ? body : 'wrong';
}

const yearOf = (now: number) => new Date(now).getUTCFullYear();
const LATER = 'Po dvou až třech týdnech vážení a zapisování ho kouč porovná se skutečností a navrhne úpravu.';

/** A starting target; empty while the weight makes no sense. */
export function suggest(kg: string, cm: string, born: string, sex: string, activity: string, goal: string, now: number): Result<'suggestTargets'> {
  const n = number(kg);
  if (!Number.isFinite(n) || n < 35 || n > 300 || !isGoal(goal)) return { ok: false, kcal: '', protein: '', note: 'Zadej váhu a čísla navrhnu, nebo si napiš vlastní.' };
  const body = measures(kg, cm, born, sex, activity, yearOf(now));
  const full = body !== null && body !== 'wrong';
  const t = full ? startTargets(body, goal, yearOf(now)) : suggestTargets(n, goal);
  const why = full ? safeGoal(goal, body, yearOf(now)).why : '';
  const note = body === 'wrong' ? 'Zkontroluj výšku a rok narození. Zatím počítám jen s váhou.'
    : why === 'slim' ? 'Na svou výšku vážíš málo, hubnutí ti proto nenavrhuju. Tohle je příjem na držení váhy.'
    : why === 'young' ? 'Do 18 let hubnutí nenavrhuju. Tohle je příjem na držení váhy.'
    : full ? `Odhad podle těla, pohybu a cíle. ${LATER}` : `Hrubý odhad podle váhy a cíle. S výškou a rokem narození bude přesnější. ${LATER}`;
  return { ok: true, kcal: String(t.kcal), protein: String(t.p), note };
}

// ---------- the plan ----------

function readPlan(json: string): PlanDay[] {
  try {
    const plan = JSON.parse(json) as PlanDay[];
    return Array.isArray(plan) ? plan : [];
  } catch {
    return [];
  }
}

/** One edit: "day|swap|from|to", "day|remove|name", "day|add|name", "day|sets|name|1" or "day|weekday|3". */
function applyEdit(plan: PlanDay[], edit: string): void {
  const [letter, kind, a = '', b = ''] = edit.split('|');
  const day = plan.find((d) => d.letter === letter);
  if (!day) return;
  const at = day.exercises.findIndex((x) => x.name === a);
  const has = (name: string) => day.exercises.some((x) => x.name === name);
  if (kind === 'swap' && at >= 0 && !has(b)) day.exercises[at] = dose(b, day.exercises[at].sets);
  if (kind === 'remove' && at >= 0 && day.exercises.length > 1) day.exercises.splice(at, 1);
  if (kind === 'add' && !has(a) && day.exercises.length < 12) day.exercises.push(dose(a));
  if (kind === 'sets' && at >= 0) day.exercises[at] = { ...day.exercises[at], sets: Math.max(1, Math.min(8, day.exercises[at].sets + Number(b))) };
  if (kind === 'weekday') {
    const next = Number(a);
    const taken = plan.find((d) => d.weekday === next);
    if (taken) taken.weekday = day.weekday; // two workouts never share a day: they trade places
    day.weekday = next;
  }
}

const option = (name: string) => {
  const v = exerciseView(name);
  return { name: v.name, cs: v.cs || v.name, preview: v.preview, finish: v.finish };
};

/** `days` 0 keeps the saved plan; otherwise the template for that many days. */
export function planDraft(saved: string, gear: string, days: number, edits: readonly string[]): Draft {
  const kit: Gear = isGear(gear) ? gear : 'gym';
  const plan = days === 2 || days === 3 || days === 4 ? planTemplate(kit, days) : readPlan(saved);
  for (const edit of edits) applyEdit(plan, edit);
  const sets = plan.reduce((n, d) => n + d.exercises.reduce((m, x) => m + x.sets, 0), 0);
  return {
    json: JSON.stringify(plan),
    count: plan.length,
    library: plan.flatMap((d) => d.exercises.map((x) => x.name)).filter((name) => inLibrary(name)),
    summary: `${plan.length}× týdně · ${sets} sérií`,
    days: plan.map((d) => ({
      letter: d.letter,
      title: d.title,
      weekday: String(d.weekday),
      weekdayLabel: WEEKDAYS[d.weekday],
      weekdayShort: WEEKDAYS[d.weekday].slice(0, 2),
      meta: `${d.exercises.length} cviků · ${d.exercises.reduce((n, x) => n + x.sets, 0)} sérií`,
      lifts: d.exercises.map((x) => {
        const v = exerciseView(x.name);
        const muscle = muscleOf(x.name);
        return {
          name: v.name,
          photoKey: v.photoKey,
          cs: v.cs || v.name,
          group: groupOf(x.name) ?? '',
          muscle: groupLabel(x.name),
          dose: `${x.sets} × ${x.lo}-${x.hi}`,
          sets: x.sets,
          preview: v.preview,
          finish: v.finish,
          technique: v.technique,
          options: muscle ? liftsFor(muscle, kit).filter((n) => !d.exercises.some((y) => y.name === n)).map(option) : [],
        };
      }),
      groups: (Object.keys(MUSCLES) as Muscle[]).map((m) => ({
        id: m,
        label: MUSCLES[m],
        options: liftsFor(m, kit).filter((n) => !d.exercises.some((y) => y.name === n)).map(option),
      })).filter((g) => g.options.length > 0),
    })),
  };
}

/** Targets with the new energy and protein; the other numbers stay when nothing changed. */
function targets(kcal: string, protein: string, saved: string): Targets | string {
  const k = Number(kcal.trim());
  const p = Number(protein.trim());
  if (!Number.isInteger(k) || k < 1200 || k > 6000) return 'Kalorie zadej jako celé číslo 1200-6000.';
  if (!Number.isInteger(p) || p < 40 || p > 350) return 'Bílkoviny zadej jako celé číslo 40-350 g.';
  try {
    const old = JSON.parse(saved) as Targets;
    if (old.kcal === k && old.p === p) return old;
  } catch {
    // No saved targets to keep.
  }
  return targetsFrom(k, p);
}

export async function saveSetup(
  store: Store, server: string,
  name: string, goal: string, note: string, kcal: string, protein: string, gear: string, planJson: string, savedTargets: string,
  kg: string, cm: string, born: string, sex: string, activity: string, now: number,
): Promise<Reply> {
  if (!isGoal(goal)) return { ok: false, error: 'Vyber cíl.' };
  if (!isGear(gear)) return { ok: false, error: 'Vyber vybavení.' };
  const t = targets(kcal, protein, savedTargets);
  if (typeof t === 'string') return { ok: false, error: t };
  const plan = readPlan(planJson).map((d, i) => ({ ...d, letter: d.letter ?? LETTERS[i] }));
  const body = measures(kg, cm, born, sex, activity, yearOf(now));
  if (body === 'wrong') return { ok: false, error: 'Zkontroluj váhu, výšku a rok narození.' };
  const profile: Profile = { name: name.trim(), goal, note: note.trim(), targets: t, ...(body ? { body } : {}), gear, plan };
  return reply(await call<Setup>(store, server, 'PUT', '/v1/setup', profile));
}

// ---------- keys ----------

export const saveKey = async (store: Store, server: string, provider: string, key: string): Promise<Reply> =>
  reply(await call<Setup>(store, server, 'PUT', `/v1/keys/${encodeURIComponent(provider)}`, { key: key.trim() }));

export const removeKey = async (store: Store, server: string, provider: string): Promise<Reply> =>
  reply(await call<Setup>(store, server, 'DELETE', `/v1/keys/${encodeURIComponent(provider)}`));

// ---------- the mog icon ----------

/** Uploads the portrait and asks for an icon. The server deletes the portrait when it is done. */
export async function makeIcon(store: Store, storage: Storage, server: string, path: string, type: string, consent: boolean): Promise<Reply> {
  if (path === '') return { ok: false, error: 'Nejdřív vyber fotku.' };
  if (!consent) return { ok: false, error: 'Bez souhlasu fotku nikam neposílám.' };
  let photo: Awaited<ReturnType<typeof uploadPhoto>>;
  try {
    photo = await uploadPhoto(store, storage, server, path, type);
  } catch (e) {
    if ((e as { code?: string }).code === 'bake') throw e;
    return { ok: false, error: 'Fotku se nepodařilo otevřít. Vyber ji znovu.' };
  }
  if (photo.error) return { ok: false, error: photo.error };
  return reply(await call<Setup>(store, server, 'POST', '/v1/icon', { mediaId: photo.mediaId, consent: true }));
}

export const setIconPhotos = async (store: Store, server: string, on: boolean): Promise<Reply> =>
  reply(await call<Setup>(store, server, 'PATCH', '/v1/icon', { photos: on }));

export const removeIcon = async (store: Store, server: string): Promise<Reply> => reply(await call<Setup>(store, server, 'DELETE', '/v1/icon'));
