// MOG OPS data module: every source the Contract views ask, against the MOG OPS server
// (spec/API.md). Reads throw an ApiFailure (the resource keeps its last answer and the view
// reads the failure); writes answer { ok, error } with a Czech message that is safe to show.
// The token lives in the secret store (Keychain on iOS) and is never logged.
import { healthStatistics } from '@exact/health';
import { activity, clearActivity } from './lib/activity.ts';
import type { Answer, Result, Sources, Storage, Store } from './app.contract.d.ts';
import type { MealPatch, ModelChoice, Progress, Reminder, Settings, SettingsPatch, Today, Transcript, Meal, Workout } from './spec/api.ts';
import { TOKEN_KEY, base, call, errorOf, getJson, reply, token } from './lib/http.ts';
import { mealView, progressView, reminderView, settingsView, todayView, trainingView, workoutView } from './lib/map.ts';
import { searchExercises } from './lib/exercises.ts';
import { forgetThread, liveFeed, pollFeed } from './lib/feed.ts';
import { dropItem, enqueue, finishUpload, flushOutbox, exerciseArt, exerciseGallery, forgetMedia, loadOutbox, mediaPath } from './lib/outbox.ts';
import { loadSetup, makeIcon, planDraft, removeIcon, removeKey, saveKey, saveSetup, setIconPhotos, suggest } from './lib/setup.ts';
import { flushSets, forgetSets, latestTraining, tapLog, tapSet, undoSet } from './lib/sets.ts';

/** The server a new install offers: the local one, or the deployed Worker set at build. */
const API = import.meta.env.API_BASE_URL ?? 'http://127.0.0.1:8787';

// The server's address is the person's to type, so both schemes are granted.
export const grants = `net.fetch http:
net.fetch https:
secret.keep mog.token
fs.read app:/data
fs.write app:/data
fs.read app:/cache
fs.write app:/cache
fs.read app:/tmp
device.health-read purpose.health
device.microphone purpose.microphone
device.camera purpose.camera
device.notifications purpose.notifications`;

type Reply = Result<'brief'>;
const isBake = (e: unknown) => (e as { code?: string })?.code === 'bake';

function normalize(url: string): string {
  let u = url.trim().replace(/\/+$/, '');
  if (u === '') return '';
  if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|10\.|192\.168\.|\[?::1)/.test(u) ? 'http://' : 'https://') + u;
  return u;
}

async function connect(store: Store, url: string, tok: string): Promise<Result<'connect'>> {
  const server = normalize(url);
  const secret = tok.trim();
  if (server === '') return { ok: false, error: 'Zadej adresu serveru.', server: '' };
  if (secret === '') return { ok: false, error: 'Zadej token.', server: '' };
  try {
    const health = await fetch(`${server}/v1/health`, { cache: 'no-store', exactTimeout: 10000 });
    if (!health.ok) return { ok: false, error: 'Na téhle adrese neběží server MOG OPS.', server: '' };
    const check = await fetch(`${server}/v1/settings`, {
      headers: { authorization: `Bearer ${secret}` }, cache: 'no-store', exactTimeout: 10000,
    });
    if (check.status === 401) return { ok: false, error: 'Server tenhle token nezná.', server: '' };
    if (!check.ok) return { ok: false, error: `Server odpověděl chybou ${check.status}.`, server: '' };
  } catch (e) {
    if (isBake(e)) throw e;
    return { ok: false, error: 'Server na téhle adrese neodpovídá. Zkontroluj adresu a připojení.', server: '' };
  }
  store.set(TOKEN_KEY, secret);
  return { ok: true, error: '', server };
}

/** Dictation: the recording goes up as the body and comes back as text. The file goes once it
 * is text; a failed transcription keeps it, for another try or for the outbox as a voice message. */
async function transcribe(store: Store, storage: Storage, server: string, path: string, type: string, durationMs: number): Promise<Result<'transcribe'>> {
  try {
    const res = await fetch(`${base(server)}/v1/transcribe?durationMs=${Math.max(0, Math.round(durationMs))}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token(store)}`, 'content-type': type || 'audio/mp4' },
      exactBodyFrom: path,
      exactTimeout: 60000,
    });
    if (!res.ok) return { ok: false, text: '', error: (await errorOf(res)).message };
    const body = (await res.json()) as Transcript;
    await storage.fs.rm(path).catch(() => undefined);
    return { ok: true, text: body.text.trim(), error: '' };
  } catch (e) {
    if (isBake(e)) throw e;
    if ((e as { code?: string }).code === 'ENOENT') return { ok: false, text: '', error: 'Nahrávka se ztratila. Nahraj ji znovu.' };
    return { ok: false, text: '', error: 'Server je nedostupný, přepis teď nejde.' };
  }
}

const patchMeal = async (store: Store, server: string, id: string, patch: MealPatch): Promise<Reply> =>
  reply(await call<Meal>(store, server, 'PATCH', `/v1/meals/${encodeURIComponent(id)}`, patch));

async function patchSettings(store: Store, server: string, change: (s: Settings) => SettingsPatch | string): Promise<Reply> {
  const now = await call<Settings>(store, server, 'GET', '/v1/settings');
  if (!now.ok) return reply(now);
  const patch = change(now.body);
  if (typeof patch === 'string') return { ok: false, error: patch };
  return reply(await call<Settings>(store, server, 'PATCH', '/v1/settings', patch));
}

const sources: Sources = {
  appDefaults: () => ({ server: API }),

  // ---------- connection ----------
  connect: ([url, tok], store) => connect(store, url, tok),
  disconnect: async ([server], store, storage) => {
    store.forget(TOKEN_KEY);
    forgetThread(server);
    await forgetMedia(storage, server);
    await forgetSets(storage, server);
    return { ok: true, error: '' };
  },

  // ---------- the thread and the outbox ----------
  liveFeed: ([server], store) => liveFeed(store, server),
  pollFeed: ([server], store) => pollFeed(store, server),
  loadOutbox: ([server], _store, storage) => loadOutbox(storage, server),
  enqueue: (args, _store, storage) => enqueue(storage, ...args),
  flushOutbox: ([server, background, retryId], store, storage) => flushOutbox(store, storage, server, background, retryId),
  finishUpload: ([server, id, ok], _store, storage) => finishUpload(storage, server, id, ok),
  dropItem: ([server, requestId], _store, storage) => dropItem(storage, server, requestId),
  exerciseGallery: ([server], store, storage) => exerciseGallery(store, storage, server),
  mediaPath: ([server, id], store, storage) => mediaPath(store, storage, server, id),
  exerciseArt: ([server, names], store, storage) => exerciseArt(store, storage, server, names),
  searchExercises: ([query, group, gear, plan, skip, first, limit]) => searchExercises(query, group, gear, plan, skip, first, limit),

  // ---------- dictation ----------
  transcribe: ([server, path, type, durationMs], store, storage) => transcribe(store, storage, server, path, type, durationMs),
  forgetTake: async ([path], _store, storage) => {
    if (path.startsWith('app:/data/out/')) await storage.fs.rm(path).catch(() => undefined);
    return { ok: true, error: '' };
  },

  // ---------- Dnes ----------
  loadToday: async ([server], store) => todayView(server, await getJson<Today>(store, server, '/v1/today')),
  brief: async ([server, id, action], store) =>
    reply(await call<Today>(store, server, 'POST', `/v1/brief/${encodeURIComponent(id)}/${action === 'another' ? 'another' : 'accept'}`)),

  // ---------- Detail jídla ----------
  loadMeal: async ([server, id], store) => mealView(server, await getJson<Meal>(store, server, `/v1/meals/${encodeURIComponent(id)}`)),
  setPortion: ([server, id, fraction], store) => patchMeal(store, server, id, { eatenFraction: Math.min(1, Math.max(0, fraction)) }),
  chooseDriver: ([server, id, driverId, optionId], store) => patchMeal(store, server, id, { driverChoices: [{ driverId, optionId }] }),
  setLeftoverOffer: ([server, id, on], store) => patchMeal(store, server, id, { leftoverOfferTomorrow: on }),
  deleteMeal: ([server, id], store) => patchMeal(store, server, id, { deleted: true }),
  patchMealJson: async ([server, id, json], store) => {
    let patch: MealPatch;
    try {
      patch = JSON.parse(json) as MealPatch;
    } catch {
      return { ok: false, message: 'Oprava se nedala přečíst.' };
    }
    const result = await call<Meal>(store, server, 'PATCH', `/v1/meals/${encodeURIComponent(id)}`, patch);
    if (!result.ok) return { ok: false, message: result.error };
    const meal = result.body;
    const choice = patch.driverChoices?.[0];
    const label = meal.drivers.find(d => d.id === choice?.driverId)?.options.find(o => o.selected)?.label;
    return { ok: true, message: `Uloženo · ${label ? label + ' · ' : ''}${meal.totals.kcal} kcal za jídlo` };
  },

  // ---------- Fitko ----------
  loadWorkout: async ([server, id], store) =>
    workoutView(server, await getJson<Workout>(store, server, `/v1/workouts/${encodeURIComponent(id)}`)),
  loadTraining: async ([server], store, storage) => trainingView(server, await latestTraining(store, storage, server)),
  loadTapLog: ([server, now, offset, extra], _store, storage) => tapLog(storage, server, now, offset, extra),
  tapSet: ([server, exercise, kg, reps, title, at, offset], _store, storage) => tapSet(storage, server, exercise, kg, reps, title, at, offset),
  undoSet: ([server, id, at, offset], _store, storage) => undoSet(storage, server, id, at, offset),
  flushSets: ([server], store, storage) => flushSets(store, storage, server),
  setEffort: async ([server, workoutId, effort], store) => {
    if (workoutId === '') return { ok: false, error: 'Žádný trénink k hodnocení.' };
    const n = Math.min(5, Math.max(1, Math.round(effort)));
    return reply(await call(store, server, 'PATCH', `/v1/workouts/${encodeURIComponent(workoutId)}`, { effort: n }));
  },

  // ---------- Progres ----------
  readActivity: ([now, offset, zone, full], _store, storage) =>
    activity(storage, (type, start, end) => healthStatistics({ type, start, end, interval: 'P1D' }), now, offset, zone, full),
  removeActivity: (_args, _store, storage) => clearActivity(storage),
  loadProgress: async ([server], store) => progressView(server, await getJson<Progress>(store, server, '/v1/progress')),
  setTarget: async ([server, kcal], store) => reply(await call<Progress>(store, server, 'PATCH', '/v1/targets', { kcal })),

  // ---------- Mozek ----------
  loadSettings: async ([server], store) => settingsView(server, await getJson<Settings>(store, server, '/v1/settings')),
  patchModel: ([server, role, provider, model], store) =>
    patchSettings(store, server, (s) => {
      if (role !== 'chat' && role !== 'photo' && role !== 'weekly') return 'Neznámá role modelu.';
      if (provider !== 'anthropic' && provider !== 'openai') return 'Neznámý poskytovatel.';
      const offered = s.available.find((p) => p.provider === provider)?.models.some((m) => m.id === model);
      if (!offered) return 'Tenhle model server nenabízí.';
      const before = s.roles[role];
      const next: ModelChoice = { provider, model };
      if (before.provider === provider && before.effort) next.effort = before.effort;
      return { roles: { ...s.roles, [role]: next } };
    }),
  patchReminders: ([server, on], store) =>
    patchSettings(store, server, (s) => ({ reminders: { enabled: on, maxPerDay: s.reminders.maxPerDay } })),
  forgetMemory: async ([server, id], store) => reply(await call<Settings>(store, server, 'DELETE', `/v1/memory/${encodeURIComponent(id)}`)),

  // ---------- setup: profile, keys, the mog icon, the plan ----------
  loadSetup: ([server], store) => loadSetup(store, server),
  suggestTargets: ([kg, cm, born, sex, activity, goal, now]) => suggest(kg, cm, born, sex, activity, goal, now),
  planDraft: ([saved, gear, days, edits]) => planDraft(saved, gear, days, edits),
  saveSetup: ([server, ...profile], store) => saveSetup(store, server, ...profile),
  saveKey: ([server, provider, key], store) => saveKey(store, server, provider, key),
  removeKey: ([server, provider], store) => removeKey(store, server, provider),
  makeIcon: ([server, path, type, consent], store, storage) => makeIcon(store, storage, server, path, type, consent),
  setIconPhotos: ([server, on], store) => setIconPhotos(store, server, on),
  removeIcon: ([server], store) => removeIcon(store, server),

  // ---------- reminders ----------
  loadReminders: async ([server], store) => (await getJson<Reminder[]>(store, server, '/v1/reminders')).map(reminderView),
};

export const answer: Answer = (source, args, store, storage, native) => sources[source](args, store, storage, native);
