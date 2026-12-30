// Every route through the real Worker: auth, CORS, media, inputs, thread, events (SSE and long poll), settings, memory,
// workouts, reminders, brief, day close and export. Models are scripted fakes.
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { ApiError, DayClose, Entry, EventsPage, InputAccepted, MediaStored, Reminder, Settings, StreamEvent, ThreadPage, Today, Training, Transcript, Workout } from "../../spec/api";
import { fakeTranscripts } from "../src/stt";
import { fakeModels } from "../src/testing";
import { allEvents, api, BASE, call, calls, drain, mediaId, reply, resetAll, setNow, TOKEN, textInput } from "./helpers";

beforeEach(() => resetAll());

async function turn(text: string, responses: Parameters<typeof fakeModels.anthropic.setResponses>[0]): Promise<InputAccepted> {
  fakeModels.openai.setResponses(responses);
  const res = await api<InputAccepted>("POST", "/v1/inputs", textInput(text));
  expect(res.status).toBe(202);
  await drain();
  return res.json;
}

/** Opens the SSE stream and collects events until `until` says stop (or the timeout). */
async function sse(path: string, until: (events: (StreamEvent & { id: number })[]) => boolean, headers: Record<string, string> = {}, timeoutMs = 10_000) {
  const res = await exports.default.fetch(new Request(`${BASE}${path}`, { headers: { authorization: `Bearer ${TOKEN}`, ...headers } }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: (StreamEvent & { id: number })[] = [];
  let buffer = "";
  let retry: string | null = null;
  const deadline = Date.now() + timeoutMs;
  while (!until(events) && Date.now() < deadline) {
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 200))]);
    if (chunk === null) continue;
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let i: number;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const id = /^id: (\d+)$/m.exec(frame)?.[1];
      const data = /^data: (.*)$/m.exec(frame)?.[1];
      if (/^retry: /m.test(frame)) retry = frame;
      if (data) events.push({ ...(JSON.parse(data) as StreamEvent), id: id ? Number(id) : -1 });
    }
  }
  await reader.cancel();
  return { events, retry };
}

const kotleta = () =>
  call("log_meal", {
    title: "Kotleta a Birell",
    confidence: "mid",
    items: [
      { name: "Kotleta", dbId: "DM15", portion: "celá porce", kcal: 500, low: 380, high: 590, p: 44, c: 0, f: 36, fiber: 0 },
      { name: "Birell 0,5 l", dbId: "DM12", portion: "0,5 l", kcal: 105, low: 100, high: 110, p: 1, c: 22, f: 0, fiber: 0, tag: "drink" },
    ],
  });

describe("auth, CORS and health", () => {
  it("serves health without a token and refuses everything else without the right one", async () => {
    const health = await api<{ ok: boolean; version: string }>("GET", "/v1/health", undefined, { token: null });
    expect(health.status).toBe(200);
    expect(health.json).toEqual({ ok: true, version: "0.1.0" });
    const missing = await api<ApiError>("GET", "/v1/today", undefined, { token: null });
    expect(missing.status).toBe(401);
    expect(missing.json.error.code).toBe("unauthorized");
    const wrong = await api<ApiError>("GET", "/v1/today", undefined, { token: "test-token-x" });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error.message).toBe("Neplatný přístupový token.");
    expect((await api("GET", "/v1/today")).status).toBe(200);
  });

  it("runs the tests with test bindings, not real secrets", () => {
    expect(env.MOG_FAKE_MODELS).toBe("1");
    expect(env.MOG_TOKEN === "test-token").toBe(true);
    expect(env.ANTHROPIC_API_KEY === "test-anthropic-key").toBe(true);
    expect(env.OPENAI_API_KEY === "test-openai-key").toBe(true);
  });

  it("answers CORS preflight and unknown routes", async () => {
    const pre = await exports.default.fetch(new Request(`${BASE}/v1/inputs`, { method: "OPTIONS" }));
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre.headers.get("access-control-allow-headers")).toContain("Authorization");
    const unknown = await api<ApiError>("GET", "/v1/nope");
    expect(unknown.status).toBe(404);
    expect(unknown.json.error.code).toBe("not_found");
    expect((await api("DELETE", "/v1/today")).status).toBe(404);
    expect(unknown.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("media", () => {
  it("stores and serves private media by id", async () => {
    const id = mediaId();
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const put = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: bytes, contentType: "audio/m4a" });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ id, bytes: 5, contentType: "audio/m4a" });
    const again = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: bytes, contentType: "audio/m4a" });
    expect(again.status).toBe(200);
    const get = await exports.default.fetch(new Request(`${BASE}/v1/media/${id}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("audio/m4a");
    expect(get.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
    const noAuth = await api("GET", `/v1/media/${id}`, undefined, { token: null });
    expect(noAuth.status).toBe(401);
  });

  it("accepts uppercase UUIDs from iOS", async () => {
    const id = `m_${crypto.randomUUID().toUpperCase()}`;
    const put = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: new Uint8Array([9]), contentType: "image/png" });
    expect(put.json.id).toBe(id);
    expect((await api("GET", `/v1/media/${id.toLowerCase()}`)).status).toBe(200);
  });

  it("accepts web voice: webm from Chrome, ogg from Firefox", async () => {
    for (const [type, stored] of [["audio/webm;codecs=opus", "audio/webm"], ["audio/ogg", "audio/ogg"]] as const) {
      const id = mediaId();
      const put = await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: new Uint8Array([1, 2]), contentType: type });
      expect(put.status).toBe(200);
      expect(put.json.contentType).toBe(stored);
    }
  });

  it("rejects bad ids, types and sizes", async () => {
    expect((await api<ApiError>("PUT", "/v1/media/abc", undefined, { raw: new Uint8Array([1]), contentType: "image/png" })).status).toBe(400);
    expect((await api<ApiError>("PUT", `/v1/media/${mediaId()}`, undefined, { raw: new Uint8Array([1]), contentType: "image/gif" })).status).toBe(400);
    expect((await api<ApiError>("PUT", `/v1/media/${mediaId()}`, undefined, { raw: new Uint8Array(0), contentType: "image/png" })).status).toBe(400);
    const big = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 16; i++) controller.enqueue(new Uint8Array(1024 * 1024));
        controller.close();
      },
    });
    const tooLarge = await api<ApiError>("PUT", `/v1/media/${mediaId()}`, undefined, { raw: big, contentType: "image/jpeg" });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.json.error.code).toBe("too_large");
    expect((await api("GET", `/v1/media/${mediaId()}`)).status).toBe(404);
  });
});

describe("dictation", () => {
  it("turns a recording into text, stores nothing and starts no turn", async () => {
    fakeTranscripts.push("Dal jsem si dva rohlíky se šunkou.");
    const before = (await env.MEDIA.list()).objects.length;
    const r = await api<Transcript>("POST", "/v1/transcribe?durationMs=2400", undefined, { raw: new Uint8Array([1, 2, 3]), contentType: "audio/mp4" });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ text: "Dal jsem si dva rohlíky se šunkou." });
    expect((await env.MEDIA.list()).objects.length).toBe(before);
    expect((await api<ThreadPage>("GET", "/v1/thread")).json.entries).toEqual([]);
  });

  it("refuses what is not audio, an empty body and a bad length, and needs the token", async () => {
    const one = new Uint8Array([1]);
    expect((await api<ApiError>("POST", "/v1/transcribe", undefined, { raw: one, contentType: "image/png" })).status).toBe(400);
    expect((await api<ApiError>("POST", "/v1/transcribe", undefined, { raw: new Uint8Array(0), contentType: "audio/m4a" })).status).toBe(400);
    expect((await api<ApiError>("POST", "/v1/transcribe?durationMs=abc", undefined, { raw: one, contentType: "audio/m4a" })).status).toBe(400);
    expect((await api("POST", "/v1/transcribe", undefined, { raw: one, contentType: "audio/m4a", token: null })).status).toBe(401);
  });

  it("says in Czech when the transcription fails", async () => {
    const r = await api<ApiError>("POST", "/v1/transcribe", undefined, { raw: new Uint8Array([1, 2]), contentType: "audio/webm;codecs=opus" });
    expect(r.status).toBe(502);
    expect(r.json.error).toEqual({ code: "model_error", message: "Testovací přepis není připravený." });
  });
});

describe("inputs", () => {
  it("is idempotent by requestId and refuses a different body with the same id", async () => {
    fakeModels.openai.setResponses([kotleta(), reply("Zapsáno.")]);
    const input = textInput("Kotleta a velkej Birell");
    const first = await api<InputAccepted>("POST", "/v1/inputs", input);
    const second = await api<InputAccepted>("POST", "/v1/inputs", input);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.json.entryId).toBe(first.json.entryId);
    await drain();
    const third = await api<InputAccepted>("POST", "/v1/inputs", input);
    expect(third.json).toEqual({ requestId: input.requestId, entryId: first.json.entryId, status: "done" });
    expect(fakeModels.openai.state.callCount).toBe(2);
    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.meals).toHaveLength(1);
    const conflict = await api<ApiError>("POST", "/v1/inputs", { ...input, text: "Něco jiného" });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.code).toBe("conflict");
  });

  it("validates the request", async () => {
    const bad = async (body: unknown) => (await api<ApiError>("POST", "/v1/inputs", body)).status;
    expect(await bad({})).toBe(400);
    expect(await bad(textInput("x", { createdAt: "2026-12-14T21:00:00" }))).toBe(400);
    expect(await bad(textInput("x", { createdAt: new Date(Date.now() + 3_600_000).toISOString() }))).toBe(400);
    expect(await bad(textInput("", {}))).toBe(400);
    expect(await bad(textInput("x", { kind: "voice" }))).toBe(400);
    expect(await bad(textInput("x", { kind: "voice", mediaIds: [mediaId()] }))).toBe(400);
    expect(await bad(textInput("x", { context: { screen: "jinde" as never } }))).toBe(400);
    const audio = mediaId();
    await api("PUT", `/v1/media/${audio}`, undefined, { raw: new Uint8Array([1]), contentType: "audio/m4a" });
    expect(await bad(textInput("x", { kind: "photo", mediaIds: [audio] }))).toBe(400);
    const notJson = await exports.default.fetch(
      new Request(`${BASE}/v1/inputs`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "{" }),
    );
    expect(notJson.status).toBe(400);
  });

  it("rate limits bursts", async () => {
    let limited = 0;
    for (let i = 0; i < 31; i++) {
      const res = await api<ApiError>("POST", "/v1/inputs", textInput(`zpráva ${i}`));
      if (res.status === 429) limited++;
    }
    expect(limited).toBe(1);
  });
});

describe("thread and events", () => {
  it("pages the thread oldest first", async () => {
    await turn("První", [reply("Jedna.")]);
    await turn("Druhá", [reply("Dva.")]);
    const all = await api<ThreadPage>("GET", "/v1/thread");
    expect(all.json.entries.map((e: Entry) => e.type)).toEqual(["user", "coach", "user", "coach"]);
    expect(all.json.hasMore).toBe(false);
    const page = await api<ThreadPage>("GET", "/v1/thread?limit=2");
    expect(page.json.entries.map((e: Entry) => (e.type === "coach" ? e.text : e.type))).toEqual(["user", "Dva."]);
    expect(page.json.hasMore).toBe(true);
    const older = await api<ThreadPage>("GET", `/v1/thread?limit=2&before=${page.json.entries[0].seq}`);
    expect(older.json.entries.map((e: Entry) => (e.type === "coach" ? e.text : e.type))).toEqual(["user", "Jedna."]);
    expect(older.json.hasMore).toBe(false);
    expect((await api("GET", "/v1/thread?limit=abc")).status).toBe(400);
    const capped = await api<ThreadPage>("GET", "/v1/thread?limit=999");
    expect(capped.status).toBe(200);
  });

  it("gives the stream position with the thread page, so a client resumes there and misses nothing", async () => {
    const empty = await api<ThreadPage>("GET", "/v1/thread");
    expect(empty.json.entries).toEqual([]);
    expect(typeof empty.json.last).toBe("number");
    await turn("První", [reply("Jedna.")]);
    const page = await api<ThreadPage>("GET", "/v1/thread");
    const all = await api<EventsPage>("GET", "/v1/events/poll?after=0");
    expect(page.json.last).toBeGreaterThanOrEqual(all.json.last);
    expect(page.json.last).toBeGreaterThanOrEqual(Math.max(...page.json.entries.map((e: Entry) => e.seq)));
    expect((await api<EventsPage>("GET", `/v1/events/poll?after=${page.json.last}`)).json.events).toEqual([]);
    await turn("Druhá", [reply("Dva.")]);
    const next = await api<EventsPage>("GET", `/v1/events/poll?after=${page.json.last}`);
    expect(next.json.events.length).toBeGreaterThan(0);
    expect(next.json.events.every((e) => e.seq > page.json.last)).toBe(true);
    expect(next.json.events.some((e) => e.type === "entry" && e.entry.type === "coach" && e.entry.text === "Dva.")).toBe(true);
  });

  it("opens the stream with a comment, so Apple's URLSession hands over the head at once", async () => {
    const res = await exports.default.fetch(new Request(`${BASE}/v1/events?after=0`, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const first = await reader.read();
    await reader.cancel();
    expect(new TextDecoder().decode(first.value)).toMatch(/^: ok\n\n/);
  });

  it("streams events over SSE, resumes with after and Last-Event-ID, and pings", async () => {
    await turn("První", [reply("Jedna.")]);
    const page = await api<EventsPage>("GET", "/v1/events/poll?after=0");
    const ids = page.json.events.map((e) => e.seq);
    expect(ids.length).toBeGreaterThan(3);
    const full = await sse("/v1/events?after=0", (ev) => ev.length >= ids.length);
    expect(full.retry).toContain("retry: 3000");
    expect(full.events.map((e) => e.id)).toEqual(ids);
    const fromQuery = await sse(`/v1/events?after=${ids[1]}`, (ev) => ev.length >= ids.length - 2);
    expect(fromQuery.events[0].id).toBe(ids[2]);
    const fromHeader = await sse("/v1/events", (ev) => ev.length >= ids.length - 3, { "last-event-id": String(ids[2]) });
    expect(fromHeader.events[0].id).toBe(ids[3]);
    // A seq from another life of the store (newer than anything here) replays from the start.
    const future = await sse("/v1/events?after=999999", (ev) => ev.length >= ids.length);
    expect(future.events[0].id).toBe(ids[0]);
  });

  it("delivers live events to an open stream", async () => {
    const last = (await api<EventsPage>("GET", "/v1/events/poll?after=0")).json.last;
    const streaming = sse(`/v1/events?after=${last}`, (ev) => ev.some((e) => e.type === "changed"));
    await new Promise((r) => setTimeout(r, 100));
    await api("PATCH", "/v1/settings", { reminders: { maxPerDay: 2 } });
    const { events } = await streaming;
    expect(events.find((e) => e.type === "changed")).toMatchObject({ type: "changed", what: ["settings", "reminders"] });
  });

  it("long polls: times out empty, wakes on a new event", async () => {
    const last = (await api<EventsPage>("GET", "/v1/events/poll?after=0")).json.last;
    const started = Date.now();
    const empty = await api<EventsPage>("GET", `/v1/events/poll?after=${last}&wait=1`);
    expect(empty.json).toEqual({ events: [], last });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    const waiting = api<EventsPage>("GET", `/v1/events/poll?after=${last}&wait=20`);
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await api("PATCH", "/v1/settings", { reminders: { enabled: true } });
    const woke = await waiting;
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(woke.json.events[0].type).toBe("changed");
    expect(woke.json.last).toBe(woke.json.events[0].seq);
    expect((await api("GET", "/v1/events/poll?after=x")).status).toBe(400);
  });
});

describe("settings and memory", () => {
  it("reads defaults, switches the chat model for the next turn, validates", async () => {
    const s = await api<Settings>("GET", "/v1/settings");
    // Defaults: the best overall picks of a private benchmark.
    expect(s.json.roles).toEqual({
      chat: { provider: "openai", model: "gpt-6.1-terra", fast: true },
      photo: { provider: "openai", model: "gpt-6.2-sol", effort: "low" },
      weekly: { provider: "anthropic", model: "claude-opus-5-5", effort: "high" },
    });
    expect(s.json.stt).toEqual({ provider: "openai", model: "gpt-transcribe" });
    expect(s.json.available.map((a) => a.provider)).toEqual(["anthropic", "openai"]);
    expect(s.json.usage.byProvider.map((b) => b.provider)).toEqual(["anthropic", "openai"]);
    expect(s.json.reminders).toEqual({ enabled: true, maxPerDay: 10 });
    const patched = await api<Settings>("PATCH", "/v1/settings", { roles: { chat: { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" } } });
    expect(patched.status).toBe(200);
    expect(patched.json.roles.chat).toEqual({ provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" });
    expect(patched.json.roles.photo).toEqual({ provider: "openai", model: "gpt-6.2-sol", effort: "low" });
    fakeModels.anthropic.setResponses([reply("Ahoj z Anthropicu.")]);
    await api("POST", "/v1/inputs", textInput("Ahoj"));
    await drain();
    expect(fakeModels.anthropic.state.callCount).toBe(1);
    expect(fakeModels.openai.state.callCount).toBe(0);
    const thread = await api<ThreadPage>("GET", "/v1/thread");
    const coach = thread.json.entries.find((e) => e.type === "coach");
    expect(coach).toMatchObject({ type: "coach", text: "Ahoj z Anthropicu.", model: "claude-sonnet-5-5", streaming: false });
    const usage = await api<Settings>("GET", "/v1/settings");
    expect(usage.json.usage.byProvider.find((b) => b.provider === "anthropic")?.messages).toBe(1);
    const bad = [
      { roles: { chat: { provider: "openai", model: "claude-sonnet-5-5" } } },
      { roles: { chat: { provider: "anthropic", model: "claude-sonnet-5-5", fast: true } } },
      { roles: { boss: {} } },
      { theme: "x" },
      { stt: { provider: "x" } },
      [],
    ];
    for (const body of bad) {
      const res = await api<ApiError>("PATCH", "/v1/settings", body);
      expect(res.status).toBe(400);
    }
    const stt = await api<Settings>("PATCH", "/v1/settings", { stt: { provider: "workers-ai" } });
    expect(stt.json.stt).toEqual({ provider: "workers-ai", model: "@cf/openai/whisper-large-v3-turbo" });
  });

  it("remembers through the agent and forgets on DELETE", async () => {
    await turn("Pamatuj si, že nejím koriandr", [call("remember", { text: "Nejí koriandr." }), reply("Beru na vědomí.")]);
    const s = await api<Settings>("GET", "/v1/settings");
    expect(s.json.memory.map((m) => m.text)).toEqual(["Nejí koriandr."]);
    const id = s.json.memory[0].id;
    const del = await api<Settings>("DELETE", `/v1/memory/${id}`);
    expect(del.status).toBe(200);
    expect(del.json.memory).toEqual([]);
    expect((await api<ApiError>("DELETE", `/v1/memory/${id}`)).status).toBe(404);
  });
});

describe("workouts, reminders, brief, day close, export", () => {
  it("patches workout effort", async () => {
    await turn("Kladka", [call("log_workout", { title: "Trénink A", exercises: [{ name: "kladka", sets: [{ kg: 45, reps: 10 }] }] }), reply("Zapsáno.")]);
    const training = await api<Training>("GET", "/v1/training");
    const id = training.json.latest!.id;
    const ok = await api<Workout>("PATCH", `/v1/workouts/${id}`, { effort: 4 });
    expect(ok.json.effort).toBe(4);
    expect((await api("PATCH", `/v1/workouts/${id}`, { effort: 6 })).status).toBe(400);
    expect((await api("PATCH", `/v1/workouts/${id}`, { effort: 2.5 })).status).toBe(400);
    expect((await api("PATCH", "/v1/workouts/w_nope", { effort: 3 })).status).toBe(404);
  });

  it("caps reminders a day by the settings", async () => {
    await api("PATCH", "/v1/settings", { reminders: { maxPerDay: 3 } });
    setNow("2026-12-14T12:00:00+01:00");
    const r = (at: string) => ["schedule_reminder", { at, kind: "meal", title: "Jídlo", body: "Čas na bílkoviny." }] as [string, Record<string, string>];
    let toolResults: string[] = [];
    fakeModels.openai.setResponses([
      calls(r("13:00"), r("14:00"), r("15:00"), r("16:00")),
      (context) => {
        toolResults = context.messages.filter((m) => m.role === "toolResult").map((m) => JSON.stringify(m.content));
        return reply("Naplánováno.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Připomeň mi jídlo"));
    await drain();
    expect(toolResults).toHaveLength(4);
    expect(toolResults.filter((t) => t.includes("víc dovolené není"))).toHaveLength(1);
    const list = await api<Reminder[]>("GET", "/v1/reminders");
    expect(list.json.map((x) => x.at)).toEqual(["2026-12-14T13:00:00+01:00", "2026-12-14T14:00:00+01:00", "2026-12-14T15:00:00+01:00"]);
    await api("PATCH", "/v1/settings", { reminders: { maxPerDay: 1 } });
    expect((await api<Reminder[]>("GET", "/v1/reminders")).json).toHaveLength(1);
    await api("PATCH", "/v1/settings", { reminders: { enabled: false } });
    expect((await api<Reminder[]>("GET", "/v1/reminders")).json).toEqual([]);
  });

  it("brief: accept puts it on the timeline, another asks the agent quietly", async () => {
    setNow("2026-12-14T12:00:00+01:00");
    await turn("Co si dát?", [call("suggest_next_meal", { title: "Kotleta bez přílohy a velký Birell", body: "Zbývá 90 g bílkovin.", at: "18:30" }), reply("Navrhuju kotletu.")]);
    const today = await api<Today>("GET", "/v1/today");
    const brief = today.json.brief!;
    expect(brief.title).toBe("Kotleta bez přílohy a velký Birell");
    expect(brief.actions.map((a) => a.id)).toEqual(["accept", "another"]);
    const accepted = await api<Today>("POST", `/v1/brief/${brief.id}/accept`);
    expect(accepted.json.brief).toBeNull();
    expect(accepted.json.timeline.events.find((e) => e.kind === "planned" && e.label === brief.title)?.at).toBe("2026-12-14T18:30:00+01:00");
    expect((await api("POST", `/v1/brief/${brief.id}/accept`)).status).toBe(200);
    expect((await api("POST", `/v1/brief/${brief.id}/another`)).status).toBe(409);

    await turn("A jinak?", [call("suggest_next_meal", { title: "Tvaroh s ovocem", body: "Rychlé bílkoviny." }), reply("Tvaroh.")]);
    const second = (await api<Today>("GET", "/v1/today")).json.brief!;
    const entriesBefore = (await api<ThreadPage>("GET", "/v1/thread")).json.entries.length;
    fakeModels.openai.setResponses([call("suggest_next_meal", { title: "Kuřecí wrap", body: "Jiná volba." }), reply("Wrap.")]);
    const another = await api<Today>("POST", `/v1/brief/${second.id}/another`);
    expect(another.status).toBe(200);
    expect(another.json.brief).toBeNull();
    await drain();
    expect((await api<Today>("GET", "/v1/today")).json.brief?.title).toBe("Kuřecí wrap");
    expect((await api<ThreadPage>("GET", "/v1/thread")).json.entries.length).toBe(entriesBefore);
    expect((await api("POST", `/v1/brief/${second.id}/accept`)).status).toBe(409);
    expect((await api("POST", "/v1/brief/b_nope/accept")).status).toBe(404);
    expect((await api("POST", `/v1/brief/${second.id}/later`)).status).toBe(404);
  });

  it("brief: the next logged meal settles open suggestions, a meal from before them does not", async () => {
    setNow("2026-12-14T17:00:00+01:00");
    await turn("Co k večeři?", [call("suggest_next_meal", { title: "Kotleta bez přílohy a velký Birell", body: "Zbývá 90 g bílkovin.", at: "18:30" }), reply("Navrhuju kotletu.")]);
    const planned = (await api<Today>("GET", "/v1/today")).json.brief!;
    await api("POST", `/v1/brief/${planned.id}/accept`);
    setNow("2026-12-14T17:10:00+01:00");
    await turn("A něco menšího?", [call("suggest_next_meal", { title: "Tvaroh s ovocem", body: "Rychlé bílkoviny." }), reply("Tvaroh.")]);
    const open = (await api<Today>("GET", "/v1/today")).json.brief!;
    const plannedOnTimeline = (t: Today) => t.timeline.events.filter((e) => e.kind === "planned" && e.label === planned.title);

    setNow("2026-12-14T17:20:00+01:00");
    let results: string[] = [];
    const capture = (text: string) => (context: { messages: { role: string; content: unknown }[] }) => {
      results = context.messages.filter((m) => m.role === "toolResult").map((m) => JSON.stringify(m.content));
      return reply(text);
    };
    await turn("V poledne jsem měl rizoto", [call("log_meal", { title: "Rizoto", confidence: "mid", at: "12:00", items: [{ name: "Rizoto", portion: "talíř", kcal: 600, low: 500, high: 700, p: 20, c: 90, f: 18, fiber: 3 }] }), capture("Zapsáno.")]);
    expect(results.at(-1)).toContain("Uloženo");
    expect(results.at(-1)).not.toContain("zmizel");
    let today = (await api<Today>("GET", "/v1/today")).json;
    expect(today.brief?.id).toBe(open.id);
    expect(plannedOnTimeline(today)).toHaveLength(1);

    setNow("2026-12-14T19:00:00+01:00");
    await turn("Dal jsem si kotletu", [kotleta(), capture("Zapsáno.")]);
    expect(results.at(-1)).toContain("Návrh „Kotleta bez přílohy a velký Birell“, „Tvaroh s ovocem“ tím zmizel z obrazovky Dnes.");
    today = (await api<Today>("GET", "/v1/today")).json;
    expect(today.brief).toBeNull();
    expect(plannedOnTimeline(today)).toEqual([]);
    expect(today.meals.map((m) => m.title)).toEqual(["Rizoto", "Kotleta a Birell"]);
    expect((await api<ApiError>("POST", `/v1/brief/${open.id}/accept`)).status).toBe(409);
    expect((await api<ApiError>("POST", `/v1/brief/${open.id}/another`)).status).toBe(409);
    expect((await api<ApiError>("POST", `/v1/brief/${planned.id}/another`)).status).toBe(409);

    setNow("2026-12-14T20:00:00+01:00");
    await turn("Ještě něco?", [call("suggest_next_meal", { title: "Skyr", body: "Na noc." }), reply("Skyr.")]);
    expect((await api<Today>("GET", "/v1/today")).json.brief?.title).toBe("Skyr");
  });

  it("closes the day once and returns the same result again", async () => {
    setNow("2026-12-14T21:00:00+01:00");
    await turn("Kotleta", [kotleta(), reply("Zapsáno.")]);
    expect((await api<ApiError>("POST", "/v1/day/close", {})).status).toBe(400);
    const first = await api<DayClose>("POST", "/v1/day/close", { requestId: "close-1" });
    expect(first.status).toBe(200);
    expect(first.json.dayKey).toBe("2026-12-14");
    expect(first.json.rankAfter.xp).toBe(first.json.rankBefore.xp + first.json.xpTotal);
    const second = await api<DayClose>("POST", "/v1/day/close", { requestId: "close-2" });
    expect(second.json).toEqual(first.json);
    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.closed).toBe(true);
    expect(today.json.rank.xp).toBe(first.json.rankAfter.xp);
    const thread = await api<ThreadPage>("GET", "/v1/thread");
    expect(thread.json.entries.filter((e) => e.type === "system").map((e) => (e.type === "system" ? e.text : ""))).toEqual(["Den uzavřen"]);
  });

  it("exports the day as Markdown with short hyphens only", async () => {
    setNow("2026-12-14T21:00:00+01:00");
    await turn("Kotleta", [kotleta(), reply("Zapsáno.")]);
    await turn("Kladka", [call("log_workout", { title: "Trénink A", exercises: [{ name: "Horní kladka", sets: [{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10, toFailure: true }] }] }), reply("Zapsáno.")]);
    const res = await api("GET", "/v1/export/2026-12-14");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.text).toContain("# Pondělí 14. 12. 2026");
    expect(res.text).toContain("DM15 · Kotleta");
    expect(res.text).toContain("| Lat Pulldown | 47,5 kg × 11, 47,5 kg × 10 (na doraz) | první zápis |");
    expect(res.text).toContain("**Snědeno za den:** 605 kcal (480-700)");
    expect(res.text).not.toMatch(/[‒-―−]/);
    expect((await api("GET", "/v1/export/14-12-2026")).status).toBe(400);
    const empty = await api("GET", "/v1/export/2026-01-01");
    expect(empty.text).toContain("Žádné zapsané jídlo.");
  });
});
