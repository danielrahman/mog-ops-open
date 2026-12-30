// The live thread with the coach. One state per server lives in this module and outlasts
// each answer: the event stream (liveFeed) and the poll that stands in for it (pollFeed)
// both fold events into it and answer a Feed snapshot. A reconnect resumes after the last
// seq it saw, so nothing is shown twice.
import type { Result, Store } from '../app.contract.d.ts';
import type { Entry, EventsPage, StreamEvent, ThreadPage, TurnStatus } from '../spec/api.ts';
import { ApiFailure, base, getJson, headers } from './http.ts';
import { bubbleOf, statusLabel, type Bubble } from './map.ts';
import { turnsOf } from '../chat/turns.ts';

type Feed = Result<'liveFeed'>;
type Rev = 'today' | 'training' | 'progress' | 'settings' | 'reminders';

interface Thread {
  server: string;
  loaded: boolean;
  hasMore: boolean;
  entries: Map<string, Entry>;
  order: string[];
  byRequest: Map<string, string>; // requestId -> user entry id
  /** Coach entries first seen on the stream: their deltas apply. One loaded from the thread
   * page while it streamed already holds an unknown part of them, so it waits for its final entry. */
  deltaOk: Set<string>;
  bubbles: Map<string, Bubble>;
  turns: Map<string, { status: TurnStatus; error: string }>;
  lastTurn: string;
  seq: number;
  rev: number;
  revs: Record<Rev, number>;
  open: boolean;
  ended: boolean;
  endKind: string;
  endStatus: number;
  failures: number;
}

const threads = new Map<string, Thread>();

function fresh(server: string): Thread {
  return {
    server, loaded: false, hasMore: false, entries: new Map(), order: [], byRequest: new Map(), deltaOk: new Set(),
    bubbles: new Map(), turns: new Map(), lastTurn: '', seq: 0, rev: 0,
    revs: { today: 0, training: 0, progress: 0, settings: 0, reminders: 0 },
    open: false, ended: false, endKind: '', endStatus: 0, failures: 0,
  };
}

export function threadOf(server: string): Thread {
  let t = threads.get(server);
  if (!t) threads.set(server, (t = fresh(server)));
  return t;
}

export function forgetThread(server: string): void {
  threads.delete(server);
}

/** The thread already holds the user entry of this request. */
export function threadHas(server: string, requestId: string): boolean {
  return threads.get(server)?.byRequest.has(requestId) ?? false;
}

// ---------- folding events ----------

function upsert(t: Thread, e: Entry, fromStream: boolean): void {
  if (!t.entries.has(e.id)) t.order.push(e.id);
  t.entries.set(e.id, e);
  t.bubbles.delete(e.id);
  if (e.type === 'user' && !t.byRequest.has(e.requestId)) {
    t.byRequest.set(e.requestId, e.id);
    t.rev++;
  }
  if (e.type === 'coach') {
    if (e.streaming && fromStream) t.deltaOk.add(e.id);
    else t.deltaOk.delete(e.id);
  }
}

function apply(t: Thread, ev: StreamEvent): void {
  switch (ev.type) {
    case 'entry':
      upsert(t, ev.entry, true);
      return;
    case 'delta': {
      const e = t.entries.get(ev.entryId);
      if (e && e.type === 'coach' && t.deltaOk.has(e.id)) {
        t.entries.set(e.id, { ...e, text: e.text + ev.text });
        t.bubbles.delete(e.id);
      }
      return;
    }
    case 'turn': {
      t.turns.set(ev.requestId, { status: ev.status, error: ev.error ?? '' });
      t.lastTurn = ev.requestId;
      const id = t.byRequest.get(ev.requestId);
      if (id) t.bubbles.delete(id);
      return;
    }
    case 'changed':
      for (const w of ev.what) if (w in t.revs) t.revs[w]++;
      return;
    case 'ping':
      return;
  }
}

async function load(store: Store, t: Thread): Promise<void> {
  const page = await getJson<ThreadPage>(store, t.server, '/v1/thread?limit=200');
  for (const e of page.entries) {
    upsert(t, e, false);
    if (e.seq > t.seq) t.seq = e.seq;
  }
  // The stream position when the page was read (spec/API.md, Thread): the stream resumes
  // there, so an empty thread does not replay every stored event.
  if (typeof page.last === 'number' && page.last > t.seq) t.seq = page.last;
  t.hasMore = page.hasMore;
  t.loaded = true;
}

// ---------- the snapshot ----------

const PROGRESS: Record<string, number> = { queued: 0, transcribing: 1, thinking: 2, done: 3, error: 3 };
const PHOTOS_KEPT = 40;

function bubbleFor(t: Thread, e: Entry): Bubble {
  const b = bubbleOf(e);
  if (e.type !== 'user') return b;
  if (e.kind === 'photo') {
    const ids = e.mediaIds ?? [];
    // Older entries have no voiceMediaId. Only a recording carried a duration.
    const voice = e.voiceMediaId || (ids.length > 1 && (e.durationMs ?? 0) > 0 ? ids[ids.length - 1] : '');
    b.photos = ids.filter(id => id !== voice).map(id => ({ id, path: '' }));
    b.mediaId = voice;
  }
  const turn = t.turns.get(e.requestId);
  if (!turn || PROGRESS[turn.status] < PROGRESS[e.status]) return b;
  const failed = turn.status === 'error';
  return {
    ...b,
    status: turn.status,
    statusLabel: failed ? statusLabel(turn.status) : '',
    error: failed ? turn.error || e.error || 'Kouč tuhle zprávu nezpracoval.' : '',
  };
}

export function snapshot(t: Thread): Feed {
  const bubbles: Bubble[] = [];
  const requestIds: string[] = [];
  const photos: string[] = [];
  for (const id of t.order) {
    const e = t.entries.get(id);
    if (!e) continue;
    let b = t.bubbles.get(id);
    if (!b) t.bubbles.set(id, (b = bubbleFor(t, e)));
    bubbles.push(b);
    if (e.type === 'user') {
      requestIds.push(e.requestId);
      for (const photo of b.photos) photos.push(photo.id);
    }
  }
  const turn = t.lastTurn ? t.turns.get(t.lastTurn) : undefined;
  const busy = turn && turn.status !== 'done' && turn.status !== 'error';
  return {
    server: t.server,
    turns: turnsOf(bubbles, b => (b.side === 'me' ? b.requestId : ''), b => b.id),
    requestIds,
    mediaIds: photos.slice(-PHOTOS_KEPT),
    seq: t.seq,
    rev: t.rev,
    open: t.open,
    ended: t.ended,
    endKind: t.endKind,
    endStatus: t.endStatus,
    failures: t.failures,
    retryIn: Math.min(30000, 1000 * 2 ** Math.max(0, t.failures - 1)),
    revToday: t.revs.today,
    revTraining: t.revs.training,
    revProgress: t.revs.progress,
    revSettings: t.revs.settings,
    revReminders: t.revs.reminders,
    turnId: t.lastTurn,
    turnStatus: turn?.status ?? '',
    turnLabel: busy ? statusLabel(turn.status) : '',
    hasMore: t.hasMore,
  };
}

function ended(t: Thread, e: unknown): Feed {
  if ((e as { code?: string }).code === 'bake') throw e;
  t.open = false;
  t.ended = true;
  t.failures++;
  if (e instanceof ApiFailure) {
    t.endKind = 'Response';
    t.endStatus = e.status;
  } else {
    t.endKind = (e as { kind?: string }).kind ?? 'Network';
    t.endStatus = 0;
  }
  return snapshot(t);
}

// ---------- the two ways in ----------

type HostEvent = {
  type: string;
  data: string | ArrayBuffer;
  lastEventId: string;
  kind?: string;
  status?: number;
  headers?: Headers;
};

function onStream(t: Thread, ev: HostEvent): Feed {
  if (ev.type === 'open' && ev.headers) {
    t.open = true;
    t.ended = false;
    t.failures = 0;
    return snapshot(t);
  }
  if (ev.type === 'error') {
    t.open = false;
    t.ended = true;
    t.endKind = ev.kind ?? 'Network';
    t.endStatus = ev.status ?? 0;
    t.failures++;
    return snapshot(t);
  }
  t.open = true;
  t.ended = false;
  const seq = Number(ev.lastEventId);
  if (typeof ev.data === 'string' && ev.data !== '') {
    let parsed: StreamEvent | null = null;
    try {
      parsed = JSON.parse(ev.data) as StreamEvent;
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed.type === 'string') apply(t, parsed);
  }
  if (Number.isFinite(seq) && seq > t.seq) t.seq = seq;
  return snapshot(t);
}

/** The event stream: the thread first (once), then events after the last seq, as they come. */
export async function liveFeed(store: Store, server: string): Promise<Feed> {
  const t = threadOf(server);
  if (!t.loaded) {
    try {
      await load(store, t);
    } catch (e) {
      return ended(t, e);
    }
  }
  t.open = false;
  t.ended = false;
  // A connection that died without closing (a phone between networks) sends nothing at all;
  // the server pings every 15 s, so 45 s of silence ends it and the app opens a new one.
  const idle = exactHost() === 'native' ? { exactIdleTimeout: 45000 } : {};
  return fetch(`${base(server)}/v1/events?after=${t.seq}`, {
    headers: headers(store, false),
    cache: 'no-store',
    exactStreamOpen: true,
    ...idle,
    exactStream: (ev) => onStream(t, ev as HostEvent),
  });
}

/** The fallback: what happened since the last seq, asked every few seconds. */
export async function pollFeed(store: Store, server: string): Promise<Feed> {
  const t = threadOf(server);
  try {
    if (!t.loaded) await load(store, t);
    const page = await getJson<EventsPage>(store, server, `/v1/events/poll?after=${t.seq}&wait=0`);
    for (const ev of page.events) {
      apply(t, ev);
      if (ev.seq > t.seq) t.seq = ev.seq;
    }
    if (page.last > t.seq) t.seq = page.last;
    t.open = true;
    t.ended = false;
    t.failures = 0;
    t.endKind = '';
    t.endStatus = 0;
    return snapshot(t);
  } catch (e) {
    return ended(t, e);
  }
}
