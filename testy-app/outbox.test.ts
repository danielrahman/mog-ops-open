import { exerciseKey } from './spec/exercises.ts';
// The outbox (app/lib/outbox.ts) on an in-memory disk and a fake fetch. Run it with ./spust.sh,
// which lays app/lib, spec and a stub of the native transfer module out beside this file.
import { test, expect, beforeEach } from 'bun:test';
// @ts-ignore stub
import { transfers, retired } from '@exact/background-transfer';
import { threadOf, snapshot } from './lib/feed.ts';
import { enqueue, flushOutbox, finishUpload, loadOutbox, dropItem } from './lib/outbox.ts';

// ---- in-memory host ----
const files = new Map<string, Uint8Array>();
const dirs = new Set<string>();
const enoent = (p: string) => Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
const storage: any = {
  fs: {
    mkdir: async (d: string) => { if (dirs.has(d)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); dirs.add(d); },
    stat: async (p: string) => {
      if (files.has(p)) return { isFile: true, isDirectory: false, size: files.get(p)!.length };
      if (dirs.has(p)) return { isFile: false, isDirectory: true, size: 0 };
      throw enoent(p);
    },
    readFile: async (p: string) => { const f = files.get(p); if (!f) throw enoent(p); return f; },
    atomicWriteFile: async (p: string, d: Uint8Array) => { files.set(p, d); },
    compressImage: async (src: string, dest: string) => { files.set(dest, files.get(src) ?? new Uint8Array([1])); return { path: dest, type: 'image/jpeg' }; },
    copyFile: async (a: string, b: string) => { files.set(b, files.get(a)!); },
    rm: async (p: string) => { files.delete(p); },
    rename: async (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); },
  },
};
const store: any = { get: (k: string) => (k === 'mog.token' ? 'test-token' : null) };

type Call = { url: string; method: string; headers: any; body?: any; from?: string };
let calls: Call[] = [];
let failNext: ((c: Call) => boolean) | null = null;
(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const c: Call = { url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined, from: init.exactBodyFrom };
  calls.push(c);
  if (failNext && failNext(c)) { failNext = null; throw Object.assign(new Error('offline'), { code: 'offline' }); }
  if (c.method === 'POST') return new Response(JSON.stringify({ requestId: c.body.requestId, turnId: 't1', status: 'queued' }), { status: 202, headers: { 'content-type': 'application/json' } });
  return new Response(null, { status: 200 });
};
(globalThis as any).exactHost = () => 'web';

beforeEach(() => { calls = []; failNext = null; transfers.length = 0; retired.length = 0; });

const AT = Date.UTC(2026, 11, 14, 20, 0, 0);

async function photoWithVoice(server: string) {
  files.set('app:/tmp/pick.jpg', new Uint8Array([9, 9, 9]));
  files.set('app:/data/out/v-1', new Uint8Array([7, 7]));
  return enqueue(storage, server, 'photo', ' Oběd ', [{ path: 'app:/tmp/pick.jpg', type: 'image/jpeg' }], 4200, AT, 60, 'kouc', '', '', 'app:/data/out/v-1', 'audio/mp4');
}

test('a photo with a voice note uploads both files, then posts one message naming both', async () => {
  const server = 'https://a.test';
  const q = await photoWithVoice(server);
  expect(q.ok).toBe(true);
  expect(q.waiting).toBe(1);

  const out = await loadOutbox(storage, server);
  expect(out.turns[0].bubbles[0].kind).toBe('photo');
  expect(out.turns[0].bubbles[0].duration).toBe('0:04');

  const r = await flushOutbox(store, storage, server, false, '');
  expect(r.ok).toBe(true);
  expect(r.sent).toBe(1);
  const puts = calls.filter((c) => c.method === 'PUT');
  const posts = calls.filter((c) => c.method === 'POST');
  expect(puts.length).toBe(2);
  expect(posts.length).toBe(1);
  expect(puts[0].headers['content-type']).toBe('image/jpeg');
  expect(puts[0].from).toMatch(/^app:\/data\/out\/.+\.jpg$/);
  expect(puts[1].headers['content-type']).toBe('audio/mp4');
  expect(puts[1].from).toBe('app:/data/out/v-1');
  const photoId = decodeURIComponent(puts[0].url.split('/v1/media/')[1]);
  const voiceId = decodeURIComponent(puts[1].url.split('/v1/media/')[1]);
  expect(photoId).not.toBe(voiceId);
  const body = posts[0].body;
  expect(posts[0].url).toBe('https://a.test/v1/inputs');
  expect(body.kind).toBe('photo');
  expect(body.text).toBe('Oběd');
  expect(body.mediaIds).toEqual([photoId, voiceId]);
  expect(body.durationMs).toBe(4200);
  expect(body.context).toEqual({ screen: 'kouc' });
  expect(body.createdAt).toBe('2026-12-14T21:00:00+01:00');
  expect(puts.every((c) => c.headers.authorization === 'Bearer test-token')).toBe(true);
});

test('a photo without a voice note posts one media id and no duration', async () => {
  const server = 'https://b.test';
  files.set('app:/tmp/pick2.jpg', new Uint8Array([5]));
  const q = await enqueue(storage, server, 'photo', 'Svačina', [{ path: 'app:/tmp/pick2.jpg', type: 'image/jpeg' }], 0, AT, 60, 'kouc', '', '', '', '');
  expect(q.ok).toBe(true);
  expect((await loadOutbox(storage, server)).turns[0].bubbles[0].duration).toBe('');
  await flushOutbox(store, storage, server, false, '');
  const posts = calls.filter((c) => c.method === 'POST');
  expect(calls.filter((c) => c.method === 'PUT').length).toBe(1);
  expect(posts[0].body.mediaIds.length).toBe(1);
  expect('durationMs' in posts[0].body).toBe(false);
});

test('a voice note goes only with a photo', async () => {
  const q = await enqueue(storage, 'https://c.test', 'text', 'Ahoj', [], 0, AT, 60, 'kouc', '', '', 'app:/data/out/v-2', 'audio/mp4');
  expect(q.ok).toBe(false);
  expect(q.error).toBe('Hlasovku jde přiložit jen k fotce.');
});

test('when the signal drops between the two files, the next round sends only the voice note', async () => {
  const server = 'https://d.test';
  await photoWithVoice(server);
  failNext = (c) => c.method === 'PUT' && c.headers['content-type'] === 'audio/mp4';
  const r1 = await flushOutbox(store, storage, server, false, '');
  expect(r1.ok).toBe(false);
  expect(calls.filter((c) => c.method === 'POST').length).toBe(0);
  const firstPhotoUrl = calls[0].url;

  calls = [];
  const r2 = await flushOutbox(store, storage, server, false, '');
  expect(r2.ok).toBe(true);
  expect(r2.sent).toBe(1);
  const puts = calls.filter((c) => c.method === 'PUT');
  expect(puts.length).toBe(1);
  expect(puts[0].headers['content-type']).toBe('audio/mp4');
  expect(puts[0].url).not.toBe(firstPhotoUrl);
  expect(calls.filter((c) => c.method === 'POST')[0].body.mediaIds.length).toBe(2);
});

test('a background transfer carries both files and its end lets the message go', async () => {
  const server = 'https://e.test';
  (globalThis as any).exactHost = () => 'native';
  try {
    await photoWithVoice(server);
    const r1 = await flushOutbox(store, storage, server, true, '');
    expect(r1.ok).toBe(true);
    expect(transfers.length).toBe(1);
    expect(transfers[0].requests.length).toBe(2);
    expect(transfers[0].requests[0].headers).toContainEqual({ name: 'Content-Type', value: 'image/jpeg' });
    expect(transfers[0].requests[1].headers).toContainEqual({ name: 'Content-Type', value: 'audio/mp4' });
    expect(transfers[0].requests[1].bodyFrom).toBe('app:/data/out/v-1');
    expect(calls.length).toBe(0);
    expect((await loadOutbox(storage, server)).turns[0].bubbles[0].status).toBe('uploading');

    await finishUpload(storage, server, transfers[0].id, true);
    expect(retired).toEqual([transfers[0].id]);
    (globalThis as any).exactHost = () => 'web';
    const r2 = await flushOutbox(store, storage, server, false, '');
    expect(r2.sent).toBe(1);
    expect(calls.filter((c) => c.method === 'PUT').length).toBe(0);
    expect(calls.filter((c) => c.method === 'POST')[0].body.mediaIds.length).toBe(2);
  } finally {
    (globalThis as any).exactHost = () => 'web';
  }
});

test('a failed background transfer leaves both files to go again', async () => {
  const server = 'https://f.test';
  (globalThis as any).exactHost = () => 'native';
  await photoWithVoice(server);
  await flushOutbox(store, storage, server, true, '');
  const id = transfers[0].id;
  await finishUpload(storage, server, id, false);
  (globalThis as any).exactHost = () => 'web';
  calls = [];
  const r = await flushOutbox(store, storage, server, false, '');
  expect(r.sent).toBe(1);
  expect(calls.filter((c) => c.method === 'PUT').length).toBe(2);
});

test('dropping an item removes the photo and its voice note', async () => {
  const server = 'https://g.test';
  const q = await photoWithVoice(server);
  expect(files.has('app:/data/out/v-1')).toBe(true);
  await dropItem(storage, server, q.requestId);
  expect(files.has('app:/data/out/v-1')).toBe(false);
  expect([...files.keys()].some((k) => k.startsWith('app:/data/out/') && k.includes(q.requestId))).toBe(false);
});

const LIST = 'app:/data/outbox.json';
const staged = Array.from({ length: 4 }, (_, n) => ({ path: `app:/tmp/picked/${n}.png`, type: 'image/png' }));

function album(server: string, voice = '', host = storage, photos = staged) {
  photos.forEach((photo, i) => files.set(photo.path, new Uint8Array([i])));
  if (voice) files.set(voice, new Uint8Array([8]));
  return enqueue(host, server, 'photo', ' Série ', photos, voice ? 4200 : 0, AT, 60, 'fitko', 'meal', '', voice, 'audio/mp4');
}

test('four photos and audio resume after restart, then retry only the same POST if its response was lost', async () => {
  const server = 'https://four.test';
  const voice = 'app:/data/out/v-four';
  const q = await album(server, voice);
  expect(q.ok).toBe(true);
  const local = (await loadOutbox(storage, server)).turns[0].bubbles[0];
  expect(local.photos.map(p => files.get(p.path)![0])).toEqual([0, 1, 2, 3]);
  expect(local.photos.every(p => p.path.startsWith('app:/data/out/'))).toBe(true);
  failNext = c => c.from === local.photos[2].path;
  expect((await flushOutbox(store, storage, server, false, '')).ok).toBe(false);
  expect(calls.map(c => c.from)).toEqual(local.photos.slice(0, 3).map(p => p.path));
  const failedUrl = calls[2].url;
  const restarted = await import('./lib/outbox.ts?restart');
  calls = [];
  failNext = c => c.method === 'POST';
  expect((await restarted.flushOutbox(store, storage, server, false, '')).sent).toBe(0);
  expect(calls[0].url).toBe(failedUrl);
  expect(calls.map(c => c.from)).toEqual([local.photos[2].path, local.photos[3].path, voice, undefined]);
  const body = calls[3].body;
  expect(body.requestId).toBe(q.requestId);
  expect(body.mediaIds).toEqual([...local.photos.map(p => p.id), calls[2].url.split('/').pop()]);
  expect(new Set(body.mediaIds).size).toBe(5);
  expect(body.durationMs).toBe(4200);
  expect(body.context).toEqual({ screen: 'fitko', mealId: 'meal' });
  expect(body.text).toBe('Série');
  calls = [];
  expect((await restarted.flushOutbox(store, storage, server, false, '')).sent).toBe(1);
  expect(calls.map(c => c.body)).toEqual([body]);
  threadOf(server).byRequest.set(q.requestId, 'user');
  expect((await restarted.loadOutbox(storage, server)).turns).toHaveLength(0);
  expect(local.photos.some(p => files.has(p.path))).toBe(false);
  expect(files.has(voice)).toBe(false);
});

test('native transfer keeps all image IDs in order, never adds a duration without audio', async () => {
  const server = 'https://native.test';
  const q = await album(server);
  const local = (await loadOutbox(storage, server)).turns[0].bubbles[0];
  (globalThis as any).exactHost = () => 'native';
  try {
    await flushOutbox(store, storage, server, true, '');
    expect(transfers[0].requests.map((r: any) => r.bodyFrom)).toEqual(local.photos.map(p => p.path));
    await finishUpload(storage, server, transfers[0].id, true);
    await flushOutbox(store, storage, server, true, '');
    expect(calls).toHaveLength(1);
    expect(calls[0].body.mediaIds).toEqual(local.photos.map(p => p.id));
    expect(calls[0].body.durationMs).toBeUndefined();
    await dropItem(storage, server, q.requestId);
    expect(local.photos.some(p => files.has(p.path))).toBe(false);
  } finally {
    (globalThis as any).exactHost = () => 'web';
  }
});

test('failed save keeps original camera and recorder files, with no pending or orphan copies', async () => {
  const server = 'https://full.test';
  const voice = 'app:/data/out/v-full';
  const camera = { path: 'app:/data/out/p-full.jpg', type: 'image/jpeg' };
  const photos = [camera, ...staged.slice(1)];
  const full = { fs: { ...storage.fs, atomicWriteFile: async () => { throw new Error('disk full'); } } };
  const before = new Set(files.keys());
  const q = await album(server, voice, full, photos);
  expect(q.ok).toBe(false);
  expect(files.has(voice) && files.has(camera.path)).toBe(true);
  expect([...files.keys()].filter(k => k.startsWith('app:/data/out/') && !before.has(k)).sort()).toEqual([camera.path, voice]);
  expect((await loadOutbox(storage, server)).turns).toHaveLength(0);
  expect((await flushOutbox(store, storage, server, false, '')).sent).toBe(0);
  expect(calls).toHaveLength(0);
  const saved = await album(server, voice, storage, photos);
  expect(saved.ok).toBe(true);
  expect(files.has(camera.path)).toBe(false);
  expect(files.has(voice)).toBe(true);
});

test('accepts only 1–4 photos and leaves no partial message if a file cannot be copied', async () => {
  const server = 'https://incomplete.test';
  expect((await album(server, '', storage, [])).ok).toBe(false);
  expect((await album(server, '', storage, [...staged, staged[0]])).ok).toBe(false);
  const broken = { fs: { ...storage.fs,
    compressImage: async (src: string, dest: string) => {
      if (src === staged[2].path) throw enoent(src);
      return storage.fs.compressImage(src, dest);
    },
    copyFile: async (src: string) => { throw enoent(src); },
  } };
  const before = [...files.keys()];
  expect((await album(server, '', broken)).ok).toBe(false);
  expect([...files.keys()]).toEqual(before);
  expect((await loadOutbox(storage, server)).turns).toHaveLength(0);
});

test('an old queue upgrades its partially uploaded photo and voice without replacing either ID', async () => {
  const old = await import('./lib/outbox.ts?legacy');
  const server = 'https://legacy.test';
  const item = { server, requestId: 'previous', kind: 'photo', text: '', createdAt: new Date(AT).toISOString(),
    path: 'app:/data/out/old.jpg', type: 'image/jpeg', mediaId: 'photo', uploaded: true,
    voicePath: 'app:/data/out/old.m4a', voiceType: 'audio/mp4', voiceMediaId: 'audio', voiceUploaded: false,
    durationMs: 2600, screen: 'dnes', mealId: '', workoutId: '', state: 'waiting', tries: 1, error: '', transferId: '' };
  const legacy = { fs: { ...storage.fs,
    readFile: async (path: string) => {
      expect(path).toBe(LIST);
      return new TextEncoder().encode(JSON.stringify([item]));
    }, atomicWriteFile: async () => {},
  } };
  expect((await old.loadOutbox(legacy, server)).turns[0].bubbles[0].photos).toEqual([{ id: 'photo', path: item.path }]);
  await old.flushOutbox(store, legacy, server, false, '');
  expect(calls.map(c => c.from)).toEqual([item.voicePath, undefined]);
  expect(calls[1].body.mediaIds).toEqual(['photo', 'audio']);
  expect(calls[1].body.requestId).toBe('previous');
});

test('feed renders every photo and excludes explicit and legacy voice notes from image downloads', () => {
  const thread = threadOf('https://feed.test');
  const data = [
    { mediaIds: ['a', 'b', 'c', 'd'] },
    { mediaIds: ['e', 'f', 'g', 'h', 'voice'], voiceMediaId: 'voice', durationMs: 2400, transcript: 'Popis' },
    { mediaIds: ['i', 'legacy'], durationMs: 6000 },
  ];
  data.forEach((entry, seq) => {
    const id = String(seq);
    thread.order.push(id);
    thread.entries.set(id, { type: 'user', kind: 'photo', id, requestId: id, at: new Date(AT).toISOString(), status: 'done', seq, ...entry });
  });
  const result = snapshot(thread);
  expect(result.mediaIds).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  const bubbles = result.turns.flatMap(t => t.bubbles);
  expect(bubbles.map(b => b.photos.length)).toEqual([4, 4, 1]);
  expect(bubbles.map(b => b.duration)).toEqual(['', '0:02', '0:06']);
  expect(bubbles.map(b => b.mediaId)).toEqual(['', 'voice', 'legacy']);
  expect(bubbles[1].transcript).toBe('Popis');
});

test('failed native batch resumes in foreground under the same media IDs, audio last', async () => {
  const server = 'https://native-retry.test';
  (globalThis as any).exactHost = () => 'native';
  try {
    await album(server, 'app:/data/out/v-native-retry');
    await flushOutbox(store, storage, server, true, '');
    const { id, requests } = transfers[0];
    expect(requests).toHaveLength(5);
    expect(requests[4].bodyFrom).toBe('app:/data/out/v-native-retry');
    await finishUpload(storage, server, id, false);
    await finishUpload(storage, server, id, true); // obsolete completion
    failNext = c => c.url === requests[1].url;
    expect((await flushOutbox(store, storage, server, true, '')).sent).toBe(0);
    calls = [];
    expect((await flushOutbox(store, storage, server, true, '')).sent).toBe(1);
    expect(transfers).toHaveLength(1);
    expect(calls.slice(0, -1).map(c => c.url)).toEqual(requests.slice(1).map((r: any) => r.url));
    expect(calls[4].body.mediaIds).toEqual(requests.map((r: any) => r.url.split('/').pop()));
  } finally {
    (globalThis as any).exactHost = () => 'web';
  }
});

test('standalone voice still sends one audio file and no photos', async () => {
  const server = 'https://voice.test';
  const audio = 'app:/data/out/v-alone';
  files.set(audio, new Uint8Array([9]));
  const q = await enqueue(storage, server, 'voice', '', [], 3300, AT, 60, 'progres', '', '', audio, 'audio/mp4');
  expect(q.ok).toBe(true);
  expect((await loadOutbox(storage, server)).turns[0].bubbles[0].photos).toEqual([]);
  await flushOutbox(store, storage, server, false, '');
  expect(calls.map(c => c.from)).toEqual([audio, undefined]);
  expect(calls[1].body.mediaIds).toEqual([calls[0].url.split('/').pop()]);
  expect(calls[1].body.durationMs).toBe(3300);
  expect(calls[1].body.context.screen).toBe('progres');
});

test('personal demos load once per server and still work when one file is missing', async () => {
  const { exerciseGallery } = await import('./lib/outbox.ts');
  const ready = 'm_00000000-0000-4000-8000-000000000001';
  const missing = 'm_00000000-0000-4000-8000-000000000002';
  const prev = globalThis.fetch;
  const seen: string[] = [];
  try {
    (globalThis as any).fetch = async (url: string, init: any) => {
      seen.push(url);
      if (init.headers.authorization !== 'Bearer test-token') throw Error('missing token');
      if (url.endsWith('exercise-photos')) return Response.json({ photos: [
        {name:'Face Pull', id:ready}, {name:'Cable Curl', id:missing},
      ], library: ['Hammer Grip Incline DB Bench Press'] });
      if (url.endsWith(missing)) return new Response(null, {status:404});
      files.set(init.exactBodyTo, new Uint8Array([255,216,255,217]));
      return new Response(null, {headers:{'content-type':'image/jpeg'}});
    };
    const server = 'https://gym.test';
    const a = await exerciseGallery(store, storage, server);
    expect(a.mine).toEqual(['Face Pull']);
    expect(a.library).toEqual(['Hammer Grip Incline DB Bench Press']);
    expect(a.photos).toEqual([{id:'face pull', path:'app:/cache/media/gym.test/'+ready+'.jpg'}]);
    expect(await exerciseGallery(store, storage, server)).toEqual(a);
    expect(seen.filter(x => x.endsWith(ready))).toHaveLength(1);
    const b = await exerciseGallery(store, storage, 'https://gym2.test');
    expect(b.photos[0].path).not.toBe(a.photos[0].path);
    expect(seen.filter(x => x.endsWith(ready))).toHaveLength(2);
  } finally { globalThis.fetch = prev; }
});

test('a library drawing is downloaded once in both positions, and a missing one does not stop the rest', async () => {
  const { exerciseArt } = await import('./lib/outbox.ts');
  const { LIBRARY } = await import('./spec/library.ts');
  const [good, bad] = LIBRARY.filter((e) => e.art);
  const bare = LIBRARY.find((e) => !e.art)!;
  const prev = globalThis.fetch;
  const seen: string[] = [];
  try {
    (globalThis as any).fetch = async (url: string, init: any) => {
      seen.push(url);
      if (init.headers.authorization !== 'Bearer test-token') throw Error('missing token');
      if (url.includes(encodeURIComponent(bad.id))) return new Response(null, { status: 502 });
      files.set(init.exactBodyTo, new Uint8Array([137, 80, 78, 71]));
      return new Response(null, { headers: { 'content-type': 'image/png' } });
    };
    const load = () => exerciseArt(store, storage, 'https://art.test', [bad.name, good.name, good.name, bare.name, 'Bench Press', 'Neznámý cvik']);
    const art = await load();
    expect(art.missing).toBe(1);
    expect(art.files.map((f) => f.id)).toEqual([`${exerciseKey(good.name)}/0`, `${exerciseKey(good.name)}/1`]);
    expect(seen.filter((u) => u.includes(encodeURIComponent(good.id)))).toEqual([0, 1].map((p) => `https://art.test/v1/exercise-art/${encodeURIComponent(good.id)}/${p}`));
    const before = seen.length;
    expect((await load()).files).toEqual(art.files);
    expect(seen.slice(before).every((u) => u.includes(encodeURIComponent(bad.id)))).toBe(true);
  } finally { globalThis.fetch = prev; }
});
