// The outbox. What was said, photographed or typed waits here until the server accepts it:
// the list in app:/data/outbox.json, the files in app:/data/out. Up to four photos and a voice
// note go up before the one message that names them. Each item keeps
// its requestId and createdAt from the moment of the press, so a retry never makes a second
// turn (the server is idempotent by requestId) and a late one lands on the right day.
//
// The list lives in this module's memory and every change to it is synchronous, so answers
// that overlap cannot lose an item; writes to disk run one after another, each writing the
// newest list.
import type { Args, Result, Storage, Store } from '../app.contract.d.ts';
import type { InputRequest } from '../spec/api.ts';
import { backgroundFetch, retireBackgroundFetch } from '@exact/background-transfer';
import { ApiFailure, OFFLINE, REFUSED_TOKEN, base, getJson, headers, token } from './http.ts';
import { clock, hm, isoWithOffset } from './fmt.ts';
import { emptyBubble, wave, type Bubble } from './map.ts';
import { exerciseView } from './exercises.ts';
import { exerciseKey, inLibrary } from '../spec/exercises.ts';
import { threadHas } from './feed.ts';

type Queued = Result<'enqueue'>;
type Outbox = Result<'loadOutbox'>;
type MediaFile = Result<'mediaPath'>;

type State = 'waiting' | 'uploading' | 'sent' | 'failed';
interface FileUp {
  path: string;
  type: string;
  mediaId: string;
  uploaded: boolean;
}

interface Item {
  server: string;
  requestId: string;
  createdAt: string;
  kind: 'voice' | 'photo' | 'text';
  text: string;
  photos: FileUp[];
  voice?: FileUp;
  durationMs: number;
  screen: string;
  mealId: string;
  workoutId: string;
  transferId: string;
  backgroundFailed?: boolean;
  state: State;
  error: string;
  tries: number;
}

// A previous installation stored the first file inline, and an optional
// voice note separately. Keep the IDs and even a partly completed upload.
type LegacyItem = Omit<Item, 'photos' | 'voice'> & FileUp & {
  voicePath?: string;
  voiceType?: string;
  voiceMediaId?: string;
  voiceUploaded?: boolean;
};

function restore(raw: Item | LegacyItem): Item {
  if ('photos' in raw) return raw;
  const { path, type, mediaId, uploaded, voicePath, voiceType, voiceMediaId, voiceUploaded, ...item } = raw;
  const first = { path, type, mediaId, uploaded };
  const photos = item.kind === 'photo' ? [first] : [];
  const voice = item.kind === 'voice' ? first : voicePath && voiceMediaId
    ? { path: voicePath, type: voiceType || 'audio/mp4', mediaId: voiceMediaId, uploaded: !!voiceUploaded }
    : undefined;
  return { ...item, photos, voice };
}

const OUT = 'app:/data/out';
const LIST = 'app:/data/outbox.json';
const MEDIA = 'app:/cache/media';

let items: Item[] | null = null;
let loading: Promise<Item[]> | null = null;
let writing: Promise<unknown> = Promise.resolve();
let rev = 0;

const isBake = (e: unknown) => (e as { code?: string })?.code === 'bake';

async function ensureDir(storage: Storage, dir: string): Promise<void> {
  try {
    await storage.fs.mkdir(dir);
  } catch (e) {
    if (isBake(e)) throw e;
    const s = await storage.fs.stat(dir).catch(() => null);
    if (!s?.isDirectory) throw e;
  }
}

async function list(storage: Storage): Promise<Item[]> {
  if (items) return items;
  loading ??= (async () => {
    try {
      const text = new TextDecoder().decode(await storage.fs.readFile(LIST));
      const parsed = JSON.parse(text) as (Item | LegacyItem)[];
      items ??= parsed.map(restore);
    } catch (e) {
      // Only a missing file is an empty queue. Never overwrite an unreadable queue.
      if ((e as { code?: string })?.code !== 'ENOENT') {
        loading = null;
        throw e;
      }
      items ??= [];
    }
    return items;
  })();
  return loading;
}

// Do not expose a new item to a concurrent flush until its first write succeeds.
function persist(storage: Storage, add?: Item): Promise<unknown> {
  const write = async () => {
    await ensureDir(storage, 'app:/data');
    const all = await list(storage);
    const snapshot = add ? [...all, add] : all;
    await storage.fs.atomicWriteFile(LIST, new TextEncoder().encode(JSON.stringify(snapshot)));
    if (add) all.push(add);
    rev++;
  };
  writing = writing.then(write, write);
  return writing;
}

const waitingOf = (server: string) =>
  (items ?? []).filter((i) => i.server === server && (i.state === 'waiting' || i.state === 'uploading')).length;

const queued = (server: string, ok: boolean, error: string, requestId = '', sent = 0): Queued => ({
  ok, error, requestId, sent, waiting: waitingOf(server),
});

function extFor(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('png')) return '.png';
  if (t.includes('heic')) return '.heic';
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('wav')) return '.wav';
  if (t.includes('webm')) return '.webm';
  if (t.includes('ogg')) return '.ogg';
  if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return '.m4a';
  return '';
}

// ---------- adding ----------

function attachment(path: string, type: string): FileUp {
  return { path, type, mediaId: `m_${crypto.randomUUID()}`, uploaded: false };
}

async function preparePhoto(storage: Storage, photo: Args<'enqueue'>[3][number], dest: string): Promise<FileUp> {
  try {
    const c = await storage.fs.compressImage(photo.path, dest + '.jpg', { maxDimension: 2048, maxBytes: 2_500_000 });
    return attachment(c.path, c.type);
  } catch (e) {
    if (isBake(e)) throw e;
    // No codec on this host: keep a durable copy of the original.
    const type = photo.type || 'image/jpeg';
    const path = dest + (extFor(type) || '.jpg');
    await storage.fs.copyFile(photo.path, path);
    return attachment(path, type);
  }
}

export async function enqueue(
  storage: Storage,
  server: string, kind: string, text: string, staged: Args<'enqueue'>[3], durationMs: number,
  at: number, utcOffset: number, screen: string, mealId: string, workoutId: string,
  voicePath: string, voiceType: string,
): Promise<Queued> {
  if (kind !== 'voice' && kind !== 'photo' && kind !== 'text') return queued(server, false, 'Neznámý druh zprávy.');
  if (kind === 'text' && voicePath) return queued(server, false, 'Hlasovku jde přiložit jen k fotce.');
  if (kind === 'text' && !text.trim()) return queued(server, false, 'Prázdná zpráva.');
  if (kind === 'voice' && !voicePath) return queued(server, false, 'Nahrávka chybí.');
  if (kind === 'photo' ? !staged.length || staged.length > 4 || staged.some(p => !p.path) : staged.length > 0) {
    return queued(server, false, 'Přilož jednu až čtyři fotky.');
  }
  const requestId = crypto.randomUUID();
  const photos: FileUp[] = [];
  try {
    await list(storage);
    if (staged.length) await ensureDir(storage, OUT);
    for (const photo of staged) {
      photos.push(await preparePhoto(storage, photo, `${OUT}/${requestId}-${photos.length}`));
    }
    // A recorder take is already in OUT, whether alone or attached to photos.
    const voice = voicePath ? attachment(voicePath, voiceType || 'audio/mp4') : undefined;
    await persist(storage, {
      server, requestId, createdAt: isoWithOffset(at, utcOffset), kind, text: text.trim(), photos, voice,
      durationMs: Math.max(0, Math.round(durationMs)), screen, mealId, workoutId,
      transferId: '', state: 'waiting', error: '', tries: 0,
    });
  } catch (e) {
    if (isBake(e)) throw e;
    for (const photo of photos) await storage.fs.rm(photo.path).catch(() => undefined);
    return queued(server, false, 'Zprávu se nepodařilo uložit. Zkus to znovu.');
  }
  for (const photo of staged) {
    if (photo.path.startsWith(`${OUT}/p-`)) await storage.fs.rm(photo.path).catch(() => undefined);
  }
  return queued(server, true, '', requestId);
}

// ---------- sending ----------

type Outcome = 'ok' | 'offline' | 'token' | { refused: string };

async function refusal(res: Response): Promise<{ refused: string }> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return { refused: body?.error?.message ?? `Server zprávu odmítl (${res.status}).` };
}

async function judge(res: Response): Promise<Outcome> {
  if (res.ok) return 'ok';
  if (res.status === 401) return 'token';
  if (res.status === 408 || res.status === 429 || res.status >= 500) return 'offline';
  return refusal(res);
}

// The order is part of the API, independent of which uploads had to be retried.
function filesOf(item: Item): FileUp[] {
  return item.voice ? [...item.photos, item.voice] : item.photos;
}

async function removeFiles(storage: Storage, item: Item): Promise<void> {
  for (const file of filesOf(item)) await storage.fs.rm(file.path).catch(() => undefined);
}

async function upload(store: Store, server: string, file: FileUp): Promise<Outcome> {
  try {
    const res = await fetch(`${base(server)}/v1/media/${encodeURIComponent(file.mediaId)}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token(store)}`, 'content-type': file.type },
      exactBodyFrom: file.path,
      exactTimeout: 120000,
    });
    return judge(res);
  } catch (e) {
    if (isBake(e)) throw e;
    const code = (e as { code?: string }).code;
    if (code === 'ENOENT') return { refused: 'Soubor se ztratil. Pošli to znovu.' };
    return 'offline';
  }
}

/** One photo straight to the server, converted like the ones in a message (an iPhone's HEIC becomes a JPEG). */
export async function uploadPhoto(store: Store, storage: Storage, server: string, path: string, type: string): Promise<{ mediaId: string; error: string }> {
  await ensureDir(storage, OUT);
  const file = await preparePhoto(storage, { path, type }, `${OUT}/${crypto.randomUUID()}`);
  const outcome = await upload(store, server, file);
  await storage.fs.rm(file.path).catch(() => undefined);
  const error = outcome === 'ok' ? '' : outcome === 'offline' ? OFFLINE : outcome === 'token' ? REFUSED_TOKEN : outcome.refused;
  return { mediaId: file.mediaId, error };
}

async function post(store: Store, server: string, item: Item): Promise<Outcome> {
  const context: NonNullable<InputRequest['context']> = {};
  if (item.screen === 'dnes' || item.screen === 'kouc' || item.screen === 'fitko' || item.screen === 'progres') context.screen = item.screen;
  if (item.mealId) context.mealId = item.mealId;
  if (item.workoutId) context.workoutId = item.workoutId;
  const body: InputRequest = { requestId: item.requestId, createdAt: item.createdAt, kind: item.kind };
  if (item.text) body.text = item.text;
  const files = filesOf(item);
  if (files.length) body.mediaIds = files.map(file => file.mediaId);
  if (item.voice) body.durationMs = item.durationMs;
  if (Object.keys(context).length) body.context = context;
  try {
    const res = await fetch(`${base(server)}/v1/inputs`, {
      method: 'POST', headers: headers(store), body: JSON.stringify(body), exactTimeout: 20000,
    });
    return judge(res);
  } catch (e) {
    if (isBake(e)) throw e;
    return 'offline';
  }
}

/** Sends what waits, oldest first. A network failure stops the round (the next one comes on
 * the app's timer); a refusal marks that one item and goes on. `retryId` puts a refused item
 * back in line first. With `background` a file goes up as a system transfer that finishes
 * even when the app leaves the screen; finishUpload picks it up again. */
export async function flushOutbox(store: Store, storage: Storage, server: string, background: boolean, retryId: string): Promise<Queued> {
  const all = await list(storage);
  if (retryId) {
    const again = all.find((i) => i.server === server && i.requestId === retryId && i.state === 'failed');
    if (again) {
      again.state = 'waiting';
      again.error = '';
      await persist(storage);
    }
  }
  if (!token(store)) return queued(server, false, REFUSED_TOKEN);
  let sent = 0;
  let error = '';
  for (const item of all.filter((i) => i.server === server)) {
    if (item.state === 'sent' || item.state === 'failed') continue;
    if (item.state === 'uploading') break; // the system transfer is still on its way
    item.tries++;
    const files = filesOf(item).filter(file => !file.uploaded);
    if (files.length) {
      // A failed native batch gives no per-file reason in this callback.
      // Let the regular uploader distinguish offline from a permanent refusal.
      if (background && !item.backgroundFailed && exactHost() === 'native') {
        const started = await startTransfer(store, server, item, files);
        await persist(storage);
        if (started) break;
      }
      let stopped = false;
      let refused = '';
      for (const file of files) {
        const up = await upload(store, server, file);
        if (up === 'offline' || up === 'token') {
          error = up === 'token' ? REFUSED_TOKEN : OFFLINE;
          stopped = true;
          break;
        }
        if (up !== 'ok') {
          refused = up.refused;
          break;
        }
        file.uploaded = true;
        await persist(storage);
      }
      if (stopped) {
        await persist(storage);
        break;
      }
      if (refused) {
        item.state = 'failed';
        item.error = refused;
        error = refused;
        await persist(storage);
        continue;
      }
    }
    const r = await post(store, server, item);
    if (r === 'offline' || r === 'token') {
      error = r === 'token' ? REFUSED_TOKEN : OFFLINE;
      await persist(storage);
      break;
    }
    if (r === 'ok') {
      item.state = 'sent';
      sent++;
    } else {
      item.state = 'failed';
      item.error = r.refused;
      error = r.refused;
    }
    await persist(storage);
  }
  return queued(server, error === '', error, '', sent);
}

async function startTransfer(store: Store, server: string, item: Item, files: FileUp[]): Promise<boolean> {
  const id = `up-${item.requestId}-${item.tries}`;
  // A fast completion may be delivered before the start promise resolves.
  item.state = 'uploading';
  item.transferId = id;
  try {
    await backgroundFetch({
      id,
      requests: files.map((file) => ({
        url: `${base(server)}/v1/media/${encodeURIComponent(file.mediaId)}`,
        method: 'PUT',
        headers: [{ name: 'Authorization', value: `Bearer ${token(store)}` }, { name: 'Content-Type', value: file.type }],
        bodyFrom: file.path,
        form: null,
        saveTo: null,
      })),
      title: 'MOG OPS posílá zprávu',
    });
    return true;
  } catch (e) {
    if (isBake(e)) throw e;
    if (item.transferId !== id) return true;
    item.state = 'waiting';
    item.transferId = '';
    return false; // not on this device: the upload goes the ordinary way
  }
}

/** The root heard a system transfer end. A good one lets its item go on to POST /v1/inputs. */
export async function finishUpload(storage: Storage, server: string, transferId: string, ok: boolean): Promise<Queued> {
  const all = await list(storage);
  const item = all.find((i) => i.state === 'uploading' && i.transferId === transferId);
  if (item) {
    item.state = 'waiting';
    item.transferId = '';
    // A failed batch retries only its pending files, under the same media IDs.
    if (ok) {
      for (const file of filesOf(item)) file.uploaded = true;
    } else {
      item.backgroundFailed = true;
    }
    await persist(storage);
  }
  await retireBackgroundFetch({ id: transferId }).catch((e: unknown) => {
    if (isBake(e)) throw e;
  });
  return queued(server, true, '');
}

export async function dropItem(storage: Storage, server: string, requestId: string): Promise<Queued> {
  const all = await list(storage);
  const i = all.findIndex((x) => x.server === server && x.requestId === requestId);
  if (i >= 0) {
    const [gone] = all.splice(i, 1);
    await persist(storage);
    await removeFiles(storage, gone);
  }
  return queued(server, true, '', requestId);
}

// ---------- showing ----------

// A message on its way needs no word of its own: the line under the turn says so (sending).
function label(i: Item): string {
  if (i.state === 'failed') return 'Neodešlo se';
  return i.state === 'waiting' && i.tries > 0 ? 'Čeká na signál' : '';
}

function sending(mine: Item[]): string {
  if (mine.some(i => i.state === 'uploading')) return 'Nahrávám...';
  return mine.some(i => i.state === 'waiting' && i.tries === 0) ? 'Odesílám...' : '';
}

function bubble(i: Item): Bubble {
  return {
    ...emptyBubble,
    id: `out-${i.requestId}`,
    side: 'me',
    kind: i.kind,
    text: i.text,
    local: i.photos[0]?.path ?? '',
    photos: i.photos.map(file => ({ id: file.mediaId, path: file.path })),
    duration: i.voice ? clock(i.durationMs) : '',
    status: i.state,
    statusLabel: label(i),
    error: i.error,
    time: hm(i.createdAt),
    wave: i.kind === 'voice' ? wave(i.requestId) : [],
    requestId: i.requestId,
    retry: i.state === 'failed',
  };
}

/** What waits for this server, as pending bubbles. Items the thread now shows leave, with their files. */
export async function loadOutbox(storage: Storage, server: string): Promise<Outbox> {
  const all = await list(storage);
  const gone = all.filter((i) => i.server === server && i.state === 'sent' && threadHas(server, i.requestId));
  if (gone.length) {
    // Keep the shared list identity while another enqueue is copying its photos.
    for (const item of gone) all.splice(all.indexOf(item), 1);
    await persist(storage);
    for (const item of gone) await removeFiles(storage, item);
  }
  const mine = (items ?? []).filter((i) => i.server === server);
  return { server, turns: mine.map(i => ({ key: i.requestId, bubbles: [bubble(i)] })), sending: sending(mine), waiting: waitingOf(server), rev };
}

// ---------- media from the server ----------

const kept = new Map<string, string>();
const folder = (server: string) => `${MEDIA}/${base(server).replace(/^[a-z]+:\/\//, '').replace(/[^A-Za-z0-9._-]/g, '_')}`;

/** A photo or voice message, downloaded once into the cache with the token (an image tag
 * cannot send one), answered as its local path. */
export async function mediaPath(store: Store, storage: Storage, server: string, id: string): Promise<MediaFile> {
  const known = kept.get(`${server} ${id}`);
  if (known) {
    const s = await storage.fs.stat(known).catch(() => null);
    if (s?.isFile && s.size > 0) return { id, path: known };
  }
  const path = await download(store, storage, server, `/v1/media/${encodeURIComponent(id)}`, id);
  kept.set(`${server} ${id}`, path);
  return { id, path };
}

/** An authenticated file of the server in the media cache, named `name` with the extension of its type. */
async function download(store: Store, storage: Storage, server: string, from: string, name: string): Promise<string> {
  const dir = folder(server);
  await ensureDir(storage, MEDIA);
  await ensureDir(storage, dir);
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '_');
  const tmp = `${dir}/${safe}.download`;
  const res = await fetch(`${base(server)}${from}`, {
    headers: headers(store, false),
    exactBodyTo: tmp,
    exactTimeout: 60000,
  });
  if (!res.ok) {
    throw new ApiFailure(res.status === 401 ? REFUSED_TOKEN : 'Soubor se nepodařilo stáhnout.', res.status === 401 ? 'unauthorized' : 'http', res.status);
  }
  const path = `${dir}/${safe}${extFor(res.headers.get('content-type') ?? '')}`;
  if (path !== tmp) await storage.fs.rename(tmp, path);
  return path;
}

/**
 * The two drawn positions of library exercises, as "<photoKey>/0" and "<photoKey>/1". They are downloaded once, when
 * somebody opens or trains the exercise; `missing` counts those that did not arrive.
 */
export async function exerciseArt(store: Store, storage: Storage, server: string, names: readonly string[]) {
  const files: MediaFile[] = [];
  let missing = 0;
  for (const name of new Set(names)) {
    const exercise = inLibrary(name);
    if (!exercise?.art) continue;
    try {
      const paths = await Promise.all(['0', '1'].map(async (pose) => {
        const file = `cvik-${exercise.id}-${pose}`;
        const cached = `${folder(server)}/${file.replace(/[^A-Za-z0-9._-]/g, '_')}.png`;
        const stat = await storage.fs.stat(cached).catch(() => null);
        return stat?.isFile && stat.size > 0 ? cached : download(store, storage, server, `/v1/exercise-art/${encodeURIComponent(exercise.id)}/${pose}`, file);
      }));
      paths.forEach((path, pose) => files.push({ id: `${exerciseKey(exercise.name)}/${pose}`, path }));
    } catch (e) {
      if (isBake(e)) throw e;
      missing++;
    }
  }
  return { files, missing };
}

// Fetch independently from the workout and feed. A failed illustration must
// never block a training session. Reuse authenticated downloads across launches.
export async function exerciseGallery(store: Store, storage: Storage, server: string) {
  type Index = { photos: {name: string; id: string}[]; library?: string[] };
  const { photos, library = [] } = await getJson<Index>(store, server, '/v1/exercise-photos');
  const mine: string[] = [];
  const files: MediaFile[] = [];
  for (const {name, id} of photos) {
    if (!/^m_[a-f0-9-]{36}$/i.test(id)) continue;
    try {
      const cached = folder(server) + '/' + id + '.jpg';
      const stat = await storage.fs.stat(cached).catch(() => null);
      const path = stat?.isFile && stat.size > 0 ? cached : (await mediaPath(store, storage, server, id)).path;
      const view = exerciseView(name);
      files.push({id: view.photoKey, path});
      mine.push(view.name);
    } catch (e) {
      if (isBake(e)) throw e;
    }
  }
  return {server, photos: files, mine, library};
}

export async function forgetMedia(storage: Storage, server: string): Promise<void> {
  for (const k of [...kept.keys()]) if (k.startsWith(`${server} `)) kept.delete(k);
  await storage.fs.rm(folder(server)).catch(() => undefined);
}
