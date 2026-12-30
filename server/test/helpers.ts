// Shared helpers for route tests: authenticated requests through the Worker, the DO stub, fake models and the clock.
import { env, exports } from "cloudflare:workers";
import { abortAllDurableObjects, reset, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { InputRequest, StreamEvent } from "../../spec/api";
import { fakeTranscripts } from "../src/stt";
import { fakeModels, testClock } from "../src/testing";
import { ICON_KEY, type StoredIcon } from "../src/icon";
import { setKv } from "../src/store";
import { OLD_DAY_START } from "../../spec/rules";
import { fakeKt } from "../src/kt";
import { fakePhotoRead } from "../src/photoread";
import { fakeSearch } from "../src/websearch";
import { isoLocal, setDayStarts } from "../src/time";

export const TOKEN = "test-token";
export const BASE = "http://mog.test";

export interface ApiResult<T> {
  status: number;
  headers: Headers;
  text: string;
  json: T;
}

export async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  options: { headers?: Record<string, string>; raw?: BodyInit; contentType?: string; token?: string | null } = {},
): Promise<ApiResult<T>> {
  const headers = new Headers(options.headers ?? {});
  const token = options.token === undefined ? TOKEN : options.token;
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  let payload: BodyInit | undefined;
  if (options.raw !== undefined) {
    payload = options.raw;
    if (options.contentType) headers.set("content-type", options.contentType);
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers.set("content-type", "application/json");
  }
  const res = await exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body: payload }));
  const type = res.headers.get("content-type") ?? "";
  // Binary bodies (media) are read as bytes and dropped; tests that need them fetch directly.
  const text = /^(text\/|application\/json)/.test(type) || type === "" ? await res.text() : (await res.arrayBuffer(), "");
  let json: unknown = undefined;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json: json as T };
}

export const stub = () => env.MOG.getByName("mog");

/** Waits until every queued turn has finished. */
export async function drain(): Promise<void> {
  await stub().drain();
}

/** Moves the Durable Object's clock to `iso` (time keeps running from there). */
export function setNow(iso: string): void {
  testClock.offsetMs = Date.parse(iso) - Date.now();
}

export function now(): number {
  return Date.now() + testClock.offsetMs;
}

export function textInput(text: string, over: Partial<InputRequest> = {}): InputRequest {
  return { requestId: crypto.randomUUID(), createdAt: isoLocal(now()), kind: "text", text, ...over };
}

type ToolArgs = Parameters<typeof fauxToolCall>[1];

export const reply = (text: string) => fauxAssistantMessage([fauxText(text)]);
export const call = (name: string, args: ToolArgs) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
/** Text the model writes before it calls a tool, in the same response. */
export const sayThenCall = (text: string, name: string, args: ToolArgs) =>
  fauxAssistantMessage([fauxText(text), fauxToolCall(name, args)], { stopReason: "toolUse" });
export const calls = (...list: [string, ToolArgs][]) =>
  fauxAssistantMessage(
    list.map(([name, args]) => fauxToolCall(name, args)),
    { stopReason: "toolUse" },
  );

export async function allEvents(after = 0): Promise<(StreamEvent & { seq: number })[]> {
  const res = await api<{ events: (StreamEvent & { seq: number })[]; last: number }>("GET", `/v1/events/poll?after=${after}`);
  return res.json.events;
}

/** A finished mog icon with likeness pictures turned on, without going through the upload. */
export async function giveIcon(photos = true): Promise<string> {
  const id = mediaId();
  await runInDurableObject(stub(), (_, state) =>
    setKv(state.storage.sql, ICON_KEY, {
      state: "ready", at: now(), attempts: 1, mediaId: id, source: null, previous: null, error: null, photos,
    } satisfies StoredIcon));
  return id;
}

export function mediaId(): string {
  return `m_${crypto.randomUUID()}`;
}

/**
 * Fresh storage, fresh Durable Object, no scripted responses, real clock. reset() clears only objects that are running
 * (checked with a probe: after abort or eviction it leaves the data), so wake the object first and abort afterwards.
 * The tests live with days from 9:00, which cross midnight; `midnight` leaves the default.
 */
export async function resetAll({ midnight = false } = {}): Promise<void> {
  await stub().ping();
  await reset();
  await abortAllDurableObjects();
  testClock.offsetMs = 0;
  await runInDurableObject(stub(), (_, state) => {
    const starts = midnight ? [] : [OLD_DAY_START];
    setKv(state.storage.sql, "day_starts", starts);
    setDayStarts(starts);
  });
  fakeModels.anthropic.setResponses([]);
  fakeModels.openai.setResponses([]);
  fakeModels.anthropic.state.callCount = 0;
  fakeModels.openai.state.callCount = 0;
  fakeTranscripts.length = 0;
  fakeSearch.answers.length = 0;
  fakeSearch.requests.length = 0;
  fakePhotoRead.answers.length = 0;
  fakePhotoRead.requests.length = 0;
  fakeKt.foods.length = 0;
  fakeKt.requests.length = 0;
  fakeKt.fail = null;
}
