// What came with one key for everything and the big exercise library: OpenAI's web search and photo reading, and the
// drawings fetched on demand.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../../spec/api";
import { LIBRARY } from "../../spec/library";
import { DEFAULT_PROFILE } from "../../spec/profile";
import { ART_DIGESTS } from "../src/art-digests";
import { exerciseArt } from "../src/exercise-art";
import { askOpenAI, openaiAnswer, openaiPrice, type OpenAIResponse } from "../src/openai";
import { openaiPhotoReader } from "../src/photoread";
import { fakeModels } from "../src/testing";
import { fakeSearch, openaiSearcher } from "../src/websearch";
import { api, call, drain, reply, resetAll, stub, textInput } from "./helpers";

beforeEach(() => resetAll());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const MENU = "https://www.kolkovna.cz/cs/menu";
const answered: OpenAIResponse = {
  status: "completed",
  output: [
    { type: "reasoning" },
    { type: "web_search_call", action: { type: "search" } },
    { type: "web_search_call", action: { type: "open_page" } },
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: `Tatarák 120 g, 299 Kč. ([kolkovna.cz](${MENU}?utm_source=openai))\nZdroje: ${MENU}?utm_source=openai\nOdhad: 450-700 kcal.`,
          annotations: [
            { type: "url_citation", url: `${MENU}?utm_source=openai`, title: "Menu | Kolkovna" },
            { type: "url_citation", url: MENU, title: "Znovu" },
          ],
        },
      ],
    },
  ],
  usage: { input_tokens: 10_000, input_tokens_details: { cached_tokens: 4_000 }, output_tokens: 500 },
};

describe("OpenAI lookups", () => {
  it("keeps the answer without inline links and counts tokens and searches, not opened pages", () => {
    expect(openaiAnswer(answered)).toEqual({
      text: `Tatarák 120 g, 299 Kč.\nZdroje: ${MENU}\nOdhad: 450-700 kcal.`,
      sources: [{ title: "Menu | Kolkovna", url: MENU }],
      refused: false,
    });
    expect(openaiPrice(answered)).toBeCloseTo(6_000 * 2e-6 + 4_000 * 0.1e-6 + 500 * 10e-6 + 0.01, 8);
  });

  it("searches with the web tool, reads a photo at full size and stores neither at OpenAI", async () => {
    const sent: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      return Response.json(answered);
    });
    expect((await openaiSearcher("sk-x").search("Kolkovna: tatarák", "30. 12. 2026")).usd).toBeGreaterThan(0.01);
    await openaiPhotoReader("sk-x").read({ data: "AAAA", mimeType: "image/jpeg" }, "Kolik bílkovin?");
    expect(sent.map((s) => [s.url, s.auth, s.body.store])).toEqual([1, 2].map(() => ["https://api.openai.com/v1/responses", "Bearer sk-x", false]));
    expect(sent[0].body.tools).toMatchObject([{ type: "web_search" }]);
    expect(JSON.stringify(sent[0].body.input)).toContain("Dnes je 30. 12. 2026");
    expect(sent[1].body.tools).toBeUndefined();
    expect(JSON.stringify(sent[1].body.input)).toContain('"image_url":"data:image/jpeg;base64,AAAA","detail":"original"');
  });

  it("tries once more when OpenAI is down and never repeats its message", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const statuses = [503, 200, 429, 401];
    vi.stubGlobal("fetch", async () => {
      const status = statuses.shift()!;
      return Response.json(status === 200 ? answered : { error: { code: "x", message: "tajný dotaz" } }, { status });
    });
    const ask = () => askOpenAI("sk-x", "search_web", { instructions: "", content: [], timeoutMs: 1000 });
    expect((await ask()).text).toContain("Tatarák");
    await expect(ask()).rejects.toThrow("OpenAI 429, moc požadavků nebo došel kredit");
    await expect(ask()).rejects.toThrow("OpenAI 401, neplatný klíč");
    await expect(askOpenAI("", "search_web", { instructions: "", content: [], timeoutMs: 1 })).rejects.toThrow("chybí klíč");
  });

  const only = (keys: { OPENAI_API_KEY: string; ANTHROPIC_API_KEY: string }) =>
    runInDurableObject(stub(), (instance) => {
      const real = Reflect.get(instance, "env") as Env;
      Object.defineProperty(instance, "env", { value: { ...real, MOG: real.MOG, MEDIA: real.MEDIA, ...keys } });
    });
  const usd = async (provider: string) => (await api<Settings>("GET", "/v1/settings")).json.usage.byProvider.find((p) => p.provider === provider)?.usd ?? 0;

  it("looks a dish up with only an OpenAI key and books the cost there", async () => {
    await only({ OPENAI_API_KEY: "test-openai-key", ANTHROPIC_API_KEY: "" });
    fakeSearch.answers.push({ text: "Tatarák 120 g.", sources: [], usd: 0.05 });
    fakeModels.openai.setResponses([call("search_web", { request: "Kolkovna: tatarák" }), reply("Zapíšu ho podle menu.")]);
    await api("POST", "/v1/inputs", textInput("Tatarák v Kolkovně"));
    await drain();
    expect(fakeSearch.requests).toHaveLength(1);
    expect(await usd("openai")).toBeCloseTo(0.05, 4);
    expect(await usd("anthropic")).toBe(0);
  });
});

describe("the big library", () => {
  const { id } = LIBRARY.find((e) => e.art)!;
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const png = async () => new Response(bytes);

  it("fetches a drawing once, checks it and then serves it from storage", async () => {
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
    const real = ART_DIGESTS[id];
    const urls: string[] = [];
    try {
      ART_DIGESTS[id] = "0".repeat(16) + digest;
      const get = (pose: string) => exerciseArt(env, id, pose, async (url) => (urls.push(url), png()));
      for (let i = 0; i < 2; i++) {
        const res = await get("1");
        expect([res.status, res.headers.get("content-type")]).toEqual([200, "image/png"]);
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
      }
      expect(urls).toEqual([`https://raw.githubusercontent.com/apoorvdarshan/fud-ai/ios-v9.2.0/shared/workout-vectors/${id}_male_v2_2.png`]);
      // A file that is not the one we know is neither shown nor kept.
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await get("0")).status).toBe(502);
      expect(await env.MEDIA.head(`cviky/${id}-0.png`)).toBeNull();
    } finally {
      ART_DIGESTS[id] = real;
    }
  });

  it("asks nobody for an unknown exercise or position and needs the token", async () => {
    const never = async (): Promise<Response> => {
      throw new Error("unexpected request");
    };
    for (const [name, pose] of [["../../secret", "0"], ["constructor", "0"], [LIBRARY.find((e) => !e.art)!.id, "0"], [id, "2"]]) expect((await exerciseArt(env, name, pose, never)).status).toBe(404);
    expect((await api("GET", `/v1/exercise-art/${id}/0`, undefined, { token: null })).status).toBe(401);
    expect((await api("GET", "/v1/exercise-art/nic/0")).status).toBe(404);
  });

  it("takes a library lift into the plan and names it for the app's drawings", async () => {
    const plan = structuredClone(DEFAULT_PROFILE.plan);
    plan[0].exercises.push({ name: "Přítahy osy v předklonu nadhmatem", sets: 3, lo: 8, hi: 12 });
    const put = await api<{ profile: typeof DEFAULT_PROFILE }>("PUT", "/v1/setup", { ...DEFAULT_PROFILE, plan });
    expect(put.json.profile.plan[0].exercises.at(-1)?.name).toBe("Bent Over Barbell Row");
    expect((await api<{ library: string[] }>("GET", "/v1/exercise-photos")).json.library).toEqual(["Bent Over Barbell Row"]);
  });
});
