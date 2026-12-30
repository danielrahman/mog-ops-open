// Turns: streaming over SSE, voice (speech-to-text), photo, errors, ordering by createdAt, recovery after eviction.
import { exports } from "cloudflare:workers";
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Entry, EventsPage, InputAccepted, Meal, Settings, StreamEvent, ThreadPage, Today, Training, UserEntry } from "../../spec/api";
import { fakeTranscripts } from "../src/stt";
import { fakeModels } from "../src/testing";
import { isoLocal } from "../src/time";
import { fakeKt } from "../src/kt";
import { fakePhotoRead, PhotoReadError } from "../src/photoread";
import { fakeSearch, WebSearchError } from "../src/websearch";
import { TARGETS } from "../../spec/game";
import { api, BASE, call, drain, mediaId, now, reply, resetAll, sayThenCall, setNow, stub, TOKEN, textInput } from "./helpers";

beforeEach(() => resetAll());

type Context = Parameters<Extract<Parameters<typeof fakeModels.openai.setResponses>[0][number], (...a: never[]) => unknown>>[0];

function lastUserContent(context: Context): { type: string; text?: string; mimeType?: string; data?: string }[] {
  const users = context.messages.filter((m) => m.role === "user");
  const content = users[users.length - 1]?.content;
  return typeof content === "string" ? [{ type: "text", text: content }] : (content as { type: string }[]);
}

const PNG_1X1 = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

async function openStream(after: number) {
  const res = await exports.default.fetch(new Request(`${BASE}/v1/events?after=${after}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: (StreamEvent & { id: number })[] = [];
  let buffer = "";
  let done = false;
  const pump = (async () => {
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let i: number;
      while ((i = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const id = /^id: (\d+)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (data && id) events.push({ ...(JSON.parse(data) as StreamEvent), id: Number(id) });
      }
    }
  })();
  return {
    events,
    async until(pred: (e: (StreamEvent & { id: number })[]) => boolean, timeoutMs = 10_000) {
      const end = Date.now() + timeoutMs;
      while (!pred(events) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    },
    async close() {
      done = true;
      await reader.cancel();
      await pump.catch(() => undefined);
    },
  };
}

describe("text turn", () => {
  it("streams the answer as deltas, then replaces it with the final entry, then reports, then 'changed'", async () => {
    const long = "Zapsáno: kotleta 500 kcal (380-590) a Birell 0,5 l 105 kcal. Dnes máš 605 kcal a 45 g bílkovin, zbývá 95 g. " +
      "Na večer dej tvaroh nebo kuřecí, ať to dorovnáš. Špagety máš na potom, ty zapíšu, až je sníš. ".repeat(2);
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      (context) => {
        seen = context;
        return call("log_meal", {
          title: "Kotleta a Birell",
          confidence: "mid",
          items: [
            { name: "Kotleta", dbId: "DM15", portion: "celá porce", kcal: 500, low: 380, high: 590, p: 44, c: 0, f: 36, fiber: 0 },
            { name: "Birell 0,5 l", dbId: "DM12", portion: "0,5 l", kcal: 105, low: 100, high: 110, p: 1, c: 22, f: 0, fiber: 0, tag: "drink" },
            { name: "Špagety s kuřetem", dbId: "DM09", portion: "na potom", kcal: 0, low: 0, high: 0, p: 0, c: 0, f: 0, fiber: 0, tag: "leftover" },
          ],
          drivers: [{ label: "velikost Birellu", options: [{ label: "0,5 l", kcalDelta: 0, selected: true }, { label: "0,3 l", kcalDelta: -42, selected: false }] }],
          chips: [{ label: "Byl to malý Birell", driver: 0, option: 1 }],
        });
      },
      reply(long),
    ]);
    setNow("2026-12-14T21:04:00+01:00");
    const stream = await openStream(0);
    const input = textInput("Kotleta bez přílohy a velkej Birell, špagety mám s sebou na potom", { context: { screen: "kouc" } });
    const accepted = await api<InputAccepted>("POST", "/v1/inputs", input);
    expect(accepted.status).toBe(202);
    expect(accepted.json.status).toBe("queued");
    await stream.until((ev) => ev.some((e) => e.type === "changed"));
    await stream.close();
    await drain();

    const header = lastUserContent(seen!)[0].text!;
    expect(header).toMatch(/^\[Kontext: 14\. 12\. 2026 21:04 \(Praha\), logický den 2026-12-14, vstup text, obrazovka kouc\. Dnes \(2026-12-14\): zatím žádné jídlo\./);
    expect(header).toContain("\nUživatel: Kotleta bez přílohy a velkej Birell, špagety mám s sebou na potom");

    const ev = stream.events;
    const kinds = ev.map((e) => (e.type === "entry" ? `entry:${e.entry.type}${e.entry.type === "coach" ? (e.entry.streaming ? ":live" : ":final") : e.entry.type === "user" ? `:${e.entry.status}` : ""}` : e.type === "turn" ? `turn:${e.status}` : e.type));
    expect(kinds[0]).toBe("entry:user:queued");
    expect(kinds).toContain("turn:thinking");
    const live = kinds.indexOf("entry:coach:live");
    const final = kinds.indexOf("entry:coach:final");
    expect(live).toBeGreaterThan(kinds.indexOf("turn:thinking"));
    expect(final).toBeGreaterThan(live);
    const deltas = ev.filter((e): e is Extract<StreamEvent, { type: "delta" }> & { id: number } => e.type === "delta");
    expect(deltas.length).toBeGreaterThan(1);
    const coachFinal = ev[final] as Extract<StreamEvent, { type: "entry" }>;
    const coachEntry = coachFinal.entry as Extract<Entry, { type: "coach" }>;
    expect(deltas.every((d) => d.entryId === coachEntry.id)).toBe(true);
    expect(coachEntry.text).toBe(long.trim());
    expect(coachEntry.text.startsWith(deltas.map((d) => d.text).join("").trim().slice(0, 40))).toBe(true);
    expect(kinds.slice(final + 1)).toEqual(["entry:report", "entry:user:done", "turn:done", "changed"]);
    expect(ev.at(-1)).toMatchObject({ type: "changed", what: ["today", "progress"] });
    expect(ev.map((e) => e.id)).toEqual([...ev.map((e) => e.id)].sort((a, b) => a - b));

    // After the turn: deltas are gone from storage, the final entry carries the text.
    const replay = await api<EventsPage>("GET", "/v1/events/poll?after=0");
    expect(replay.json.events.some((e) => e.type === "delta")).toBe(false);

    const thread = await api<ThreadPage>("GET", "/v1/thread");
    const [user, coach, report] = thread.json.entries;
    expect(user).toMatchObject({ type: "user", status: "done", text: input.text, requestId: input.requestId });
    expect(coach).toMatchObject({ type: "coach", streaming: false, replyTo: user.id, model: "gpt-6.1-terra" });
    expect(report.type).toBe("report");
    if (report.type !== "report" || report.report.kind !== "meal") throw new Error("expected a meal report");
    expect(report.report.items.map((i) => i.dbId)).toEqual(["DM15", "DM12", "DM09"]);
    expect(report.report.eaten).toMatchObject({ fraction: 1, totals: { kcal: 605, p: 45 } });
    expect(report.report.dayTotals).toEqual({ kcal: 605, kcalTarget: TARGETS.kcal, p: 45, pTarget: TARGETS.p });
    expect(report.report.chips.map((c) => c.label)).toEqual(["Byl to malý Birell", "Opravit"]);

    // The chip applies a one-tap correction.
    const chip = report.report.chips[0];
    if (chip.action.type !== "patchMeal") throw new Error("expected patchMeal");
    const patched = await api<Meal>("PATCH", `/v1/meals/${chip.action.mealId}`, chip.action.patch);
    expect(patched.json.totals.kcal).toBe(563);
  });

  it("streams every model request of a run: text before a tool call, then the answer after it", async () => {
    const before = "Mrknu do databáze, jestli tam tu kotletu mám, a hned to zapíšu i s Birellem. ".repeat(3).trim();
    const after = "Zapsáno: kotleta 500 kcal (380-590) a Birell 0,5 l 105 kcal. Na večer dej tvaroh, ať dorovnáš bílkoviny. ".repeat(3).trim();
    fakeModels.anthropic.setResponses([sayThenCall(before, "search_food", { query: "kotleta" }), reply(after)]);
    // A model switch first, so the turn also configures the conversation before it submits.
    expect((await api("PATCH", "/v1/settings", { roles: { chat: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" } } })).status).toBe(200);
    const stream = await openStream(0);
    expect((await api("POST", "/v1/inputs", textInput("Kotleta a Birell"))).status).toBe(202);
    await stream.until((ev) => ev.some((e) => e.type === "turn" && e.status === "done"));
    await stream.close();
    await drain();

    const deltas = stream.events.filter((e) => e.type === "delta").map((e) => (e.type === "delta" ? e.text : ""));
    expect(deltas.length).toBeGreaterThan(2);
    const coach = stream.events.find((e) => e.type === "entry" && e.entry.type === "coach" && !e.entry.streaming);
    if (coach?.type !== "entry" || coach.entry.type !== "coach") throw new Error("expected the final coach entry");
    expect(coach.entry.text).toBe(`${before}\n\n${after}`);
    // Both requests stream as their own paragraph. The last few characters of each request may arrive only with the
    // final entry: Pi clears the partial and stores the finished message in one commit.
    const streamed = deltas.join("").split("\n\n");
    expect(streamed).toHaveLength(2);
    expect(streamed[0].length).toBeGreaterThan(0);
    expect(streamed[1].length).toBeGreaterThan(0);
    expect(before.startsWith(streamed[0])).toBe(true);
    expect(after.startsWith(streamed[1])).toBe(true);
    expect(coach.entry.model).toBe("claude-haiku-5-5");
  });
});

function lastToolResult(context: Context): { text: string; isError: boolean } {
  const results = context.messages.filter((m) => m.role === "toolResult") as { content: { text?: string }[]; isError: boolean }[];
  const last = results[results.length - 1];
  return { text: last.content.map((c) => c.text ?? "").join(""), isError: last.isError };
}

async function providerUsd(provider: "anthropic" | "openai"): Promise<number | undefined> {
  const settings = await api<Settings>("GET", "/v1/settings");
  return settings.json.usage.byProvider.find((p) => p.provider === provider)?.usd;
}
const anthropicUsd = () => providerUsd("anthropic");

describe("web search", () => {
  const request = "Kolkovna Olympia, Praha: předkrm s tatarákem, gramáž a přílohy";

  it("looks the dish up with today's date, hands the coach the answer with its sources, and counts the cost", async () => {
    const answer = "Tatarák z hovězí svíčkové 150 g se 4 topinkami a česnekem, 329 Kč.\nOdhad: 650-850 kcal, 35-45 g bílkovin.";
    fakeSearch.answers.push({ text: answer, sources: [{ title: "Menu | Kolkovna", url: "https://www.kolkovna.cz/cs/menu" }], usd: 0.12 });
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      call("search_web", { request }),
      (context) => {
        seen = context;
        return reply("Zapíšu tatarák podle menu.");
      },
    ]);
    setNow("2026-12-14T21:04:00+01:00");
    expect((await api("POST", "/v1/inputs", textInput("Byl jsem v Kolkovně a měl tatarák jako předkrm"))).status).toBe(202);
    await drain();

    expect(fakeSearch.requests).toEqual([{ request, today: "14. 12. 2026" }]);
    expect(lastToolResult(seen!)).toEqual({ isError: false, text: `${answer}\nZdroje: Menu | Kolkovna (https://www.kolkovna.cz/cs/menu)` });
    expect(await anthropicUsd()).toBeCloseTo(0.12, 4);
  });

  it("tells the coach to estimate without the web when the lookup fails, and still counts what it spent", async () => {
    fakeSearch.answers.push(new WebSearchError("Anthropic 529", 0.03));
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      call("search_web", { request }),
      (context) => {
        seen = context;
        return reply("Odhadnu to bez menu.");
      },
    ]);
    expect((await api("POST", "/v1/inputs", textInput("Tatarák v Kolkovně"))).status).toBe(202);
    await drain();

    expect(lastToolResult(seen!)).toEqual({ isError: true, text: "Hledání na webu selhalo (Anthropic 529). Odhadni jídlo bez něj." });
    expect(await anthropicUsd()).toBeCloseTo(0.03, 4);
  });
});

describe("voice turn", () => {
  it("transcribes first, then logs the workout sets from the transcript", async () => {
    setNow("2026-12-14T17:40:00+01:00");
    const transcript = "Kladka 47 a půl, jedenáct, deset, devět, poslední na doraz. Šikmá s dvacítkama deset, devět, osm.";
    fakeTranscripts.push(transcript);
    const audio = mediaId();
    await api("PUT", `/v1/media/${audio}`, undefined, { raw: new Uint8Array([0, 1, 2, 3]), contentType: "audio/m4a" });
    let said = "";
    fakeModels.openai.setResponses([
      (context) => {
        said = lastUserContent(context)[0].text ?? "";
        return call("log_workout", {
          title: "Trénink A",
          exercises: [
            { name: "Kladka", sets: [{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10 }, { kg: 47.5, reps: 9, toFailure: true }] },
            { name: "Šikmá", sets: [{ kg: 20, reps: 10 }, { kg: 20, reps: 9 }, { kg: 20, reps: 8 }] },
          ],
        });
      },
      reply("Kladka 47,5 kg 11/10/9, šikmá 20 kg 10/9/8. Zapsáno."),
    ]);
    const input = textInput("", { kind: "voice", mediaIds: [audio], durationMs: 9000 });
    delete input.text;
    const stream = await (async () => {
      const res = await api<InputAccepted>("POST", "/v1/inputs", input);
      expect(res.status).toBe(202);
      await drain();
      return api<EventsPage>("GET", "/v1/events/poll?after=0");
    })();
    expect(said).toContain(`Uživatel (hlasovka): ${transcript}`);
    expect(said).toContain("vstup hlasovka");
    const statuses = stream.json.events.filter((e) => e.type === "turn").map((e) => (e.type === "turn" ? e.status : ""));
    expect(statuses).toEqual(["transcribing", "thinking", "done"]);
    const thread = await api<ThreadPage>("GET", "/v1/thread");
    const user = thread.json.entries[0] as UserEntry;
    expect(user).toMatchObject({ type: "user", kind: "voice", transcript, status: "done", durationMs: 9000, mediaIds: [audio] });
    const training = await api<Training>("GET", "/v1/training");
    expect(training.json.latest?.title).toBe("Trénink A");
    expect(training.json.latest?.transcriptEntryId).toBe(user.id);
    expect(training.json.latest?.exercises.map((e) => [e.name, e.sets])).toEqual([
      ["Lat Pulldown", [{ kg: 47.5, reps: 11 }, { kg: 47.5, reps: 10 }, { kg: 47.5, reps: 9, toFailure: true }]],
      ["Incline Dumbbell Press", [{ kg: 20, reps: 10 }, { kg: 20, reps: 9 }, { kg: 20, reps: 8 }]],
    ]);
    const report = thread.json.entries.find((e) => e.type === "report");
    expect(report?.type === "report" && report.report.kind).toBe("workout");
    expect(training.json.next?.title).toBe("Trénink B");
  });

  it("reports a failed transcription in Czech", async () => {
    const audio = mediaId();
    await api("PUT", `/v1/media/${audio}`, undefined, { raw: new Uint8Array([1]), contentType: "audio/wav" });
    fakeTranscripts.push("");
    const input = textInput("", { kind: "voice", mediaIds: [audio] });
    delete input.text;
    await api("POST", "/v1/inputs", input);
    await drain();
    const user = (await api<ThreadPage>("GET", "/v1/thread")).json.entries[0] as UserEntry;
    expect(user.status).toBe("error");
    expect(user.error).toBe("V hlasovce nebylo slyšet nic k zápisu.");
    expect(fakeModels.openai.state.callCount).toBe(0);
  });
});

describe("photo turn", () => {
  it("sends the fitted image to the photo model and links the meal to the photo", async () => {
    const photo = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    let content: ReturnType<typeof lastUserContent> = [];
    fakeModels.openai.setResponses([
      (context) => {
        content = lastUserContent(context);
        return call("log_meal", {
          title: "Pizza",
          confidence: "low",
          items: [{ name: "Pizza", portion: "½", kcal: 600, low: 450, high: 800, p: 25, c: 70, f: 22, fiber: 4 }],
        });
      },
      reply("Půlka pizzy, 450-800 kcal."),
    ]);
    await api("POST", "/v1/inputs", textInput("Půlka", { kind: "photo", mediaIds: [photo] }));
    await drain();
    expect(content[0].text).toContain("vstup fotka");
    expect(content[0].text).toContain("Uživatel poslal fotku s popiskem: Půlka");
    expect(content[0].text).toContain(`Fotka ${photo}: vidíš zmenšený náhled, drobný text přečti v plném rozlišení přes read_photo.`);
    const image = content.find((c) => c.type === "image");
    expect(image?.mimeType).toMatch(/^image\/(png|jpeg)$/);
    expect((image?.data ?? "").length).toBeGreaterThan(10);
    const today = await api<Today>("GET", "/v1/today");
    const meal = await api<Meal>("GET", `/v1/meals/${today.json.meals[0].id}`);
    expect(meal.json).toMatchObject({ source: "photo", photoMediaId: photo, confidence: "low" });
  });

  it("takes a voice note said over the photo: transcribes it and sends it with the image", async () => {
    const photo = mediaId();
    const note = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    await api("PUT", `/v1/media/${note}`, undefined, { raw: new Uint8Array([0, 1, 2, 3]), contentType: "audio/m4a" });
    fakeTranscripts.push("Snědl jsem jen půlku, zbytek si nechám na večer.");
    let content: ReturnType<typeof lastUserContent> = [];
    fakeModels.openai.setResponses([
      (context) => {
        content = lastUserContent(context);
        return call("log_meal", {
          title: "Pizza",
          confidence: "mid",
          items: [{ name: "Pizza", portion: "½", kcal: 600, low: 500, high: 700, p: 25, c: 70, f: 22, fiber: 4 }],
        });
      },
      reply("Půlka pizzy, zbytek na večer."),
    ]);
    // The note first and the photo second: the server keeps the image first all the same.
    const res = await api("POST", "/v1/inputs", textInput("Pizza", { kind: "photo", mediaIds: [note, photo], durationMs: 4000 }));
    expect(res.status).toBe(202);
    await drain();
    expect(content[0].text).toContain("Uživatel poslal fotku s popiskem: Pizza a k ní řekl (hlasovka): Snědl jsem jen půlku, zbytek si nechám na večer.");
    expect(content.filter((c) => c.type === "image")).toHaveLength(1);
    // Only the photo is offered to read_photo, not the voice note.
    expect(content[0].text).toContain(`Fotka ${photo}:`);
    expect(content[0].text).not.toContain(note);
    const user = (await api<ThreadPage>("GET", "/v1/thread")).json.entries[0] as UserEntry;
    expect(user).toMatchObject({ kind: "photo", text: "Pizza", transcript: "Snědl jsem jen půlku, zbytek si nechám na večer.", mediaIds: [photo, note], status: "done" });
    const today = await api<Today>("GET", "/v1/today");
    const meal = await api<Meal>("GET", `/v1/meals/${today.json.meals[0].id}`);
    expect(meal.json.photoMediaId).toBe(photo);
  });

  it("refuses a photo with two voice notes, and a voice note alone sent as a photo", async () => {
    const photo = mediaId();
    const a = mediaId();
    const b = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    await api("PUT", `/v1/media/${a}`, undefined, { raw: new Uint8Array([1]), contentType: "audio/m4a" });
    await api("PUT", `/v1/media/${b}`, undefined, { raw: new Uint8Array([2]), contentType: "audio/m4a" });
    const two = await api<{ error: { message: string } }>("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [photo, a, b] }));
    expect(two.status).toBe(400);
    expect(two.json.error.message).toBe("K fotce jde přidat nejvýš jedna hlasovka.");
    const alone = await api<{ error: { message: string } }>("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [a] }));
    expect(alone.status).toBe(400);
    expect(alone.json.error.message).toBe("Fotka potřebuje mediaIds s nahraným obrázkem.");
  });

  it("refuses HEIC with a Czech message instead of sending it", async () => {
    const photo = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: new Uint8Array([0, 0, 0, 24]), contentType: "image/heic" });
    await api("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [photo] }));
    await drain();
    const user = (await api<ThreadPage>("GET", "/v1/thread")).json.entries[0] as UserEntry;
    expect(user.status).toBe("error");
    expect(user.error).toBe("Fotku ve formátu HEIC zatím neumím přečíst. Pošli ji jako JPEG.");
    expect(fakeModels.openai.state.callCount).toBe(0);
  });
});

describe("search_food", () => {
  const kofola = {
    id: "aa11bb22cc33dd44ee55ff6600112233",
    title: "Kofola originál",
    kcal: 33,
    p: 0,
    c: 8.3,
    f: 0,
    fiber: null,
    units: { unit: "ml" as const, portions: [{ label: "plechovka", amount: 330 }, { label: "láhev (500 ml)", amount: 500 }] },
  };
  const kofolaLight = { id: "aa11bb22cc33dd44ee55ff6600112234", title: "Kofola bez cukru", kcal: 1.2, p: 0, c: 0.2, f: 0, fiber: null };
  const skyr = {
    id: "c31e74cc511a411cb20428ac92f4fc1d",
    title: "Můj skyr jahoda 0% tuku Milko",
    kcal: 81.9,
    p: 9.5,
    c: 10,
    f: 0.3,
    fiber: null,
    units: { unit: "g" as const, portions: [{ label: "balení (130 g)", amount: 130 }] },
  };

  /** One turn in which the coach searches `query`; returns what the tool handed back. */
  async function search(query: string): Promise<{ text: string; isError: boolean }> {
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      call("search_food", { query }),
      (context) => {
        seen = context;
        return reply("Mám to.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput(`Kolik má ${query}?`));
    await drain();
    return lastToolResult(seen!);
  }

  it("adds Kalorické tabulky with pack sizes after the app's items and answers the same words from storage", async () => {
    fakeKt.foods.push(kofola, kofolaLight, skyr);
    expect(await search("Kofola")).toEqual({
      isError: false,
      text: [
        "Vlastní databáze: nic.",
        "Kalorické tabulky (hodnoty na 100 g nebo 100 ml):",
        "Kofola originál | 33 kcal | B 0 S 8,3 T 0 vl. ? | na 100 ml | plechovka (330 ml), láhev (500 ml)",
        "Kofola bez cukru | 1,2 kcal | B 0 S 0,2 T 0 vl. ? | na 100 g",
      ].join("\n"),
    });
    expect(fakeKt.requests).toEqual(["search:Kofola", `units:${kofola.id}`, `units:${kofolaLight.id}`]);
    expect((await search("KOFOLA")).text).toContain("Kofola originál | 33 kcal");
    expect(fakeKt.requests).toHaveLength(3);

    // The app's own skyr recipes come first, the product from the shop after them.
    const both = (await search("Milko skyr jahoda")).text;
    expect(both).toMatch(/^Vlastní databáze \(hodnoty pro porci v řádku\):\nDM\d\d \| /);
    expect(both).toContain(
      "Kalorické tabulky (hodnoty na 100 g nebo 100 ml):\nMůj skyr jahoda 0% tuku Milko | 81,9 kcal | B 9,5 S 10 T 0,3 vl. ? | na 100 g | balení (130 g)",
    );
  });

  it("tries again without the pack size, and an id of the app's item skips the site", async () => {
    fakeKt.foods.push(skyr);
    expect((await search("Milko skyr jahoda 130 g")).text).toContain("Můj skyr jahoda 0% tuku Milko | 81,9 kcal");
    expect(fakeKt.requests).toEqual(["search:Milko skyr jahoda 130 g", "search:Milko skyr jahoda", `units:${skyr.id}`]);
    expect((await search("DM09")).text).toMatch(/^Vlastní databáze \(hodnoty pro porci v řádku\):\nDM09 \| .*krevetami/);
    expect(fakeKt.requests).toHaveLength(3);
  });

  it("falls back to stored items with a note when the site does not answer", async () => {
    fakeKt.foods.push(kofola);
    await search("Kofola");
    // A month later the stored search is stale and the site is down.
    setNow(isoLocal(now() + 31 * 86_400_000));
    fakeKt.fail = "HTTP 503";
    expect((await search("Kofola")).text).toBe(
      [
        "Vlastní databáze: nic.",
        "Kalorické tabulky teď neodpověděly (HTTP 503), níž jsou dřív uložené položky.",
        "Kalorické tabulky (hodnoty na 100 g nebo 100 ml):",
        "Kofola originál | 33 kcal | B 0 S 8,3 T 0 vl. ? | na 100 ml | plechovka (330 ml), láhev (500 ml)",
      ].join("\n"),
    );
    // Other words matching a stored title find it too; words nothing stored matches get the note alone.
    expect((await search("kofola orig")).text).toContain("Kofola originál | 33 kcal");
    expect((await search("Birell")).text).toContain("Kalorické tabulky teď neodpověděly (HTTP 503).\nKalorické tabulky: nic.");
  });
});

describe("read_photo", () => {
  const question = "Výživové hodnoty na 100 g a gramáž balení";

  it("reads the stored photo with the coach's question, hands over the answer and counts the cost", async () => {
    const photo = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    const answer = "Islandský skyr jahoda, 130 g.\nNa 100 g: 387 kJ / 92 kcal.\nBílkoviny, tuky a sacharidy jsou mimo záběr.";
    fakePhotoRead.answers.push({ text: answer, usd: 0.03 });
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      call("read_photo", { photo, question }),
      (context) => {
        seen = context;
        return reply("Na 100 g má 92 kcal, zbytek dohledám.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Co to má?", { kind: "photo", mediaIds: [photo] }));
    await drain();

    expect(fakePhotoRead.requests).toEqual([{ question, mimeType: "image/png" }]);
    expect(lastToolResult(seen!)).toEqual({ isError: false, text: answer });
    expect(await anthropicUsd()).toBeCloseTo(0.03, 4);
  });

  it("reads a photo from an earlier turn by the id in its context", async () => {
    const photo = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    fakeModels.openai.setResponses([reply("Vidím dva skyry. Snědl jsi je?")]);
    await api("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [photo] }));
    await drain();
    fakePhotoRead.answers.push({ text: "Na 100 g: 92 kcal, bílkoviny 10 g.", usd: 0.02 });
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      (context) => {
        // The earlier turn's context still names the photo, so the coach can pass its id.
        const users = context.messages.filter((m) => m.role === "user");
        const first = users[0]?.content as { type: string; text?: string }[];
        expect(first[0].text).toContain(`Fotka ${photo}:`);
        return call("read_photo", { photo, question });
      },
      (context) => {
        seen = context;
        return reply("Kelímek 130 g má 120 kcal a 13 g bílkovin.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Je to na té fotce"));
    await drain();

    expect(fakePhotoRead.requests).toEqual([{ question, mimeType: "image/png" }]);
    expect(lastToolResult(seen!)).toEqual({ isError: false, text: "Na 100 g: 92 kcal, bílkoviny 10 g." });
  });

  it("refuses an id that is not a stored photo without calling the reader", async () => {
    const note = mediaId();
    await api("PUT", `/v1/media/${note}`, undefined, { raw: new Uint8Array([0, 1, 2, 3]), contentType: "audio/m4a" });
    const results: { text: string; isError: boolean }[] = [];
    fakeModels.openai.setResponses([
      call("read_photo", { photo: note, question }),
      (context) => {
        results.push(lastToolResult(context));
        return call("read_photo", { photo: "fotka-1", question });
      },
      (context) => {
        results.push(lastToolResult(context));
        return call("read_photo", { photo: mediaId(), question });
      },
      (context) => {
        results.push(lastToolResult(context));
        return reply("Tu fotku nemám.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Přečti tu fotku"));
    await drain();

    const missing = "Fotka s tímhle id v úložišti není, nebo ji neumím přečíst (HEIC, zvuk).";
    expect(results).toEqual([
      { isError: true, text: missing },
      { isError: true, text: "Id fotky musí být m_ a UUID z hranaté závorky u zprávy." },
      { isError: true, text: missing },
    ]);
    expect(fakePhotoRead.requests).toEqual([]);
  });

  it("points the coach to the preview or the web when the read fails, and still counts what it spent", async () => {
    const photo = mediaId();
    await api("PUT", `/v1/media/${photo}`, undefined, { raw: PNG_1X1, contentType: "image/png" });
    fakePhotoRead.answers.push(new PhotoReadError("Anthropic 529", 0.02));
    let seen: Context | undefined;
    fakeModels.openai.setResponses([
      call("read_photo", { photo, question }),
      (context) => {
        seen = context;
        return reply("Přečíst to nejde, dohledám výrobek.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("", { kind: "photo", mediaIds: [photo] }));
    await drain();

    expect(lastToolResult(seen!)).toEqual({
      isError: true,
      text: "Čtení fotky selhalo (Anthropic 529). Vycházej z náhledu, u baleného výrobku zkus search_web.",
    });
    expect(await anthropicUsd()).toBeCloseTo(0.02, 4);
  });
});

describe("failures and ordering", () => {
  it("turns a model error into a Czech error on the user's bubble", async () => {
    const { fauxAssistantMessage } = await import("@earendil-works/pi-ai/providers/faux");
    const boom = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "529 overloaded" });
    fakeModels.openai.setResponses([boom(), boom(), boom()]);
    await api("POST", "/v1/inputs", textInput("Ahoj"));
    await drain();
    const events = (await api<EventsPage>("GET", "/v1/events/poll?after=0")).json.events;
    const turn = events.filter((e) => e.type === "turn").at(-1);
    expect(turn).toMatchObject({ type: "turn", status: "error", error: "Model teď neodpovídá, zkus to za chvíli." });
    const user = (await api<ThreadPage>("GET", "/v1/thread")).json.entries[0] as UserEntry;
    expect(user.status).toBe("error");
    // The next turn works again.
    fakeModels.openai.setResponses([reply("Jsem zpátky.")]);
    await api("POST", "/v1/inputs", textInput("Haló"));
    await drain();
    const last = (await api<ThreadPage>("GET", "/v1/thread")).json.entries.at(-1);
    expect(last).toMatchObject({ type: "coach", text: "Jsem zpátky." });
  });

  it("runs turns one at a time in createdAt order, not arrival order", async () => {
    const order: string[] = [];
    const record = (text: string) => (context: Context) => {
      order.push(lastUserContent(context)[0].text!.split("\n").at(-1)!);
      return reply(text);
    };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    fakeModels.openai.setResponses([
      async (context) => {
        order.push(lastUserContent(context)[0].text!.split("\n").at(-1)!);
        await gate;
        return reply("První.");
      },
      record("Druhá."),
      record("Třetí."),
    ]);
    await api("POST", "/v1/inputs", textInput("X teď"));
    await new Promise((r) => setTimeout(r, 50));
    const t = now();
    await api("POST", "/v1/inputs", textInput("B před minutou", { createdAt: isoLocal(t - 60_000) }));
    await api("POST", "/v1/inputs", textInput("A před dvěma minutami", { createdAt: isoLocal(t - 120_000) }));
    release();
    await drain();
    expect(order).toEqual(["Uživatel: X teď", "Uživatel: A před dvěma minutami", "Uživatel: B před minutou"]);
  });

  it("finishes a turn after the Durable Object is evicted mid-answer", async () => {
    let calls = 0;
    fakeModels.openai.setResponses([
      // The request in flight when the object goes away never answers (in production the instance is gone; here its
      // promise would otherwise live on in the shared test isolate).
      async () => {
        calls++;
        await new Promise(() => undefined);
        throw new Error("unreachable");
      },
      () => {
        calls++;
        return call("log_meal", { title: "Tvaroh", confidence: "high", items: [{ name: "Tvaroh", portion: "250 g", kcal: 300, low: 280, high: 320, p: 30, c: 10, f: 15, fiber: 0 }] });
      },
      () => {
        calls++;
        return reply("Tvaroh zapsán.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Tvaroh"));
    await new Promise((r) => setTimeout(r, 150));
    await evictDurableObject(stub());
    await runDurableObjectAlarm(stub());
    await drain();
    const thread = (await api<ThreadPage>("GET", "/v1/thread")).json.entries;
    expect(thread[0]).toMatchObject({ type: "user", status: "done" });
    expect(thread.find((e) => e.type === "coach")).toMatchObject({ text: "Tvaroh zapsán.", streaming: false });
    const today = await api<Today>("GET", "/v1/today");
    expect(today.json.meals).toHaveLength(1);
    expect(calls).toBe(3);
  });

  it("answers a message that comes after an alarm found the queue empty", async () => {
    fakeModels.openai.setResponses([reply("Jsem tu.")]);
    await runInDurableObject(stub(), (_, state) => state.storage.setAlarm(Date.now() + 60_000));
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    await api("POST", "/v1/inputs", textInput("Haló"));
    // Not drain(): with a stuck queue it would wait for ever.
    let status = "";
    for (let i = 0; i < 80 && status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const first = (await api<ThreadPage>("GET", "/v1/thread")).json.entries[0] as UserEntry | undefined;
      status = first?.status ?? "";
    }
    expect(status).toBe("done");
  });
});

describe("workout history and corrections in chat", () => {
  async function send(text: string) {
    expect((await api("POST", "/v1/inputs", textInput(text))).status).toBe(202);
    await drain();
  }
  async function latest() {
    return (await api<Training>("GET", "/v1/training")).json.latest!;
  }
  it("finds old bench, renames in place, protects repeated sets and refreshes previous cards", async () => {
    setNow("2026-12-14T20:20:00+01:00");
    const set = { kg: 60, reps: 9 };
    fakeModels.openai.setResponses([
      call("log_workout", { title: "A", exercises: [
        {name:"Bench Press", sets:[set, set]}, {name:"Biceps Curl", sets:[{kg:25, reps:8}]}
      ] }), reply("Ok"),
    ]);
    await send("Bench 2x9 a biceps");
    const old = await latest();
    setNow("2026-12-20T20:20:00+01:00");
    let result = "";
    const edit = { workoutId:old.id, position:2, name:"Biceps Curl", sets:1, action:"rename", newName:"EZ-Bar Curl" };
    fakeModels.openai.setResponses([
      call("get_training", {exercise:"bench"}),
      ctx => {
        result = lastToolResult(ctx).text;
        return call("correct_workout", edit);
      }, reply("Opraveno"),
    ]);
    await send("Kdy byl bench? Biceps byl s EZ.");
    expect(result).toContain(old.id);
    expect(result).toContain("2026-12-14");
    expect((await latest()).exercises.map(e=>e.name)).toEqual(["Bench Press","EZ-Bar Curl"]);
    const patch = (edit: object) => api("PATCH", "/v1/workouts/"+old.id, {edit});
    expect((await patch({...edit,action:"remove"})).status).toBe(409);
    expect((await patch({position:1,name:"Bench Press",sets:2,action:"remove_set",setNumber:2})).status).toBe(200);
    expect((await latest()).exercises[0].sets).toEqual([set]);
    expect((await patch({position:2,name:"EZ-Bar Curl",sets:1,action:"remove"})).status).toBe(200);
    const entries = (await api<ThreadPage>("GET","/v1/thread")).json.entries;
    const cards = entries.filter(e=>e.type === "report" && e.report.kind === "workout");
    expect(cards.length).toBeGreaterThanOrEqual(2);
    for(const card of cards) expect(card).toMatchObject({report:{exercises:[{name:"Bench Press",sets:[set]}]}});
  });

  it("keeps all four photos together with a single voice note", async () => {
    const ids = Array.from({length:5},()=>mediaId());
    for (const id of ids) await api("PUT", "/v1/media/"+id, undefined, {raw:PNG_1X1,contentType:"image/png"});
    expect((await api("POST","/v1/inputs",textInput("test",{kind:"photo",mediaIds:ids}))).status).toBe(400);
    const voice = mediaId();
    await api("PUT","/v1/media/"+voice,undefined,{raw:new Uint8Array([0,1]),contentType:"audio/m4a"});
    fakeTranscripts.push("Jeden talíř.");
    let pictures = 0;
    fakeModels.openai.setResponses([ctx=>{
      pictures = lastUserContent(ctx).filter(x=>x.type==="image").length;
      return reply("Ok");
    }]);
    const mediaIds = [...ids.slice(0,4),voice];
    expect((await api("POST","/v1/inputs",textInput("Popis",{kind:"photo",mediaIds}))).status).toBe(202);
    await drain();
    expect(pictures).toBe(4);
    expect((await api<ThreadPage>("GET","/v1/thread")).json.entries[0]).toMatchObject({voiceMediaId:voice,mediaIds,transcript:"Jeden talíř."});
  });
});
