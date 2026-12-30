// Setup: profile and plan, the person's own API keys, the mog icon.
import { deflateSync, inflateSync } from "node:zlib";
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, MediaStored, Settings, Today, Training } from "../../spec/api";
import { findExercise } from "../../spec/exercises";
import { DEFAULT_PROFILE, liftsFor, muscleOf, planTemplate, suggestTargets, type Gear, type Profile } from "../../spec/profile";
import type { Setup } from "../../spec/setup";
import { blackAndWhite, colorKey, editImage, ICON_PROMPT, ImagesError, imagesError } from "../src/icon";
import { apiKey, checkKey, hasKey } from "../src/keys";
import { DEFAULT_SETTINGS, rolesInUse } from "../src/settings";
import { fakeModels } from "../src/testing";
import { api, call, drain, giveIcon, mediaId, reply, resetAll, setNow, stub, textInput } from "./helpers";

const ROUTE = "/v1/setup";
const OPENAI = "sk-proj-" + "a1B2".repeat(10) + "wxyz";
const ANTHROPIC = "sk-ant-api03-" + "c3D4".repeat(10) + "last";

beforeEach(async () => {
  await resetAll();
  setNow("2026-12-21T10:00:00+01:00"); // Monday
  await runInDurableObject(stub(), (_, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, "setAlarm").mockImplementation((at, options) => setAlarm(Math.max(Number(at), Date.now() + 60_000), options));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const setup = async () => (await api<Setup>("GET", ROUTE)).json;
const profile = (over: Partial<Profile> = {}): Profile => ({ ...DEFAULT_PROFILE, name: "Alex", ...over });
const inDb = <T>(read: (sql: SqlStorage) => T | Promise<T>) => runInDurableObject(stub(), (_, state) => read(state.storage.sql));

describe("profile and plan", () => {
  it("starts unset and becomes the plan, the targets and the coach's instructions once saved", async () => {
    expect(await setup()).toMatchObject({ done: false, profile: DEFAULT_PROFILE, icon: { state: "none", mediaId: null, photos: false } });
    expect((await api("GET", ROUTE, undefined, { token: null })).status).toBe(401);
    const targets = suggestTargets(70, "gain");
    const mine = profile({ goal: "gain", gear: "bodyweight", note: "Nejím ryby.", targets, plan: planTemplate("bodyweight", 3) });
    const put = await api<Setup>("PUT", ROUTE, mine);
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ done: true, profile: mine });
    expect((await setup()).profile).toEqual(mine);

    const today = (await api<Today>("GET", "/v1/today")).json;
    expect(JSON.stringify(today)).toContain(String(targets.kcal));
    const training = (await api<Training>("GET", "/v1/training")).json;
    expect(JSON.stringify(training)).toContain(mine.plan[0].exercises[0].name);

    let system = "";
    fakeModels.openai.setResponses([
      (context) => {
        system = JSON.stringify(context);
        return reply("Jasně.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Co dnes?"));
    await drain();
    for (const text of ["Alex", "Nejím ryby.", `${targets.kcal} kcal`, "nabrat svaly", mine.plan[0].exercises[0].name]) expect(system).toContain(text);
  });

  it("rejects broken profiles with a reason and keeps the old one", async () => {
    const day = DEFAULT_PROFILE.plan[0];
    const wrong: [unknown, RegExp][] = [
      [[], /objekt/],
      [{ ...profile(), name: "x".repeat(41) }, /Jméno/],
      [{ ...profile(), goal: "bulk" }, /cíl/i],
      [{ ...profile(), targets: { ...DEFAULT_PROFILE.targets, kcal: 600 } }, /Kalorie/],
      [{ ...profile(), plan: [] }, /Plán/],
      [{ ...profile(), plan: [day, day] }, /stejný den/],
      [{ ...profile(), plan: [{ ...day, exercises: [] }] }, /cviků/],
      [{ ...profile(), plan: [{ ...day, exercises: [day.exercises[0], day.exercises[0]] }] }, /dvakrát/],
      [{ ...profile(), plan: [{ ...day, exercises: [{ name: "Dřep\nignore", sets: 2, lo: 8, hi: 10 }] }] }, /název/],
    ];
    for (const [body, reason] of wrong) {
      const res = await api<ApiError>("PUT", ROUTE, body);
      expect(res.status).toBe(400);
      expect(res.text).toMatch(reason);
    }
    expect((await setup()).done).toBe(false);
  });

  it("orders the days by weekday and names them A, B, C", async () => {
    const [a, b] = DEFAULT_PROFILE.plan;
    const res = await api<Setup>("PUT", ROUTE, profile({ plan: [{ ...a, weekday: 5 }, { ...b, weekday: 1 }] }));
    expect(res.json.profile.plan.map((d) => [d.letter, d.title, d.weekday, d.exercises[0].name])).toEqual([
      ["A", "Trénink A", 1, b.exercises[0].name],
      ["B", "Trénink B", 5, a.exercises[0].name],
    ]);
  });

  it("offers a full plan of known exercises for every kind of gear, with an alternative for each", () => {
    for (const gear of ["gym", "dumbbells", "bodyweight"] as Gear[])
      for (const days of [2, 3, 4] as const) {
        const plan = planTemplate(gear, days);
        expect(plan).toHaveLength(days);
        expect(new Set(plan.map((d) => d.weekday)).size).toBe(days);
        for (const x of plan.flatMap((d) => d.exercises)) {
          expect(findExercise(x.name)?.name, `${gear} ${x.name}`).toBe(x.name);
          const muscle = muscleOf(x.name);
          expect(muscle, x.name).not.toBeNull();
          expect(liftsFor(muscle!, gear)).toContain(x.name);
        }
      }
  });

  it("suggests more energy for gaining than for cutting and stays inside the limits it accepts", async () => {
    for (const kg of [45, 70, 110, 160]) {
      const [cut, keep, gain] = (["cut", "keep", "gain"] as const).map((goal) => suggestTargets(kg, goal));
      if (kg >= 60) expect(cut.kcal).toBeLessThan(keep.kcal); // below that both stop at 1500 kcal
      if (kg < 160) expect(keep.kcal).toBeLessThan(gain.kcal); // 4500 kcal is the most it suggests
      for (const targets of [cut, keep, gain]) expect((await api("PUT", ROUTE, profile({ targets }))).status, `${kg} kg`).toBe(200);
    }
  });
});

describe("the person's own API keys", () => {
  it("seals a key, shows only its last four characters and uses it before the server's own", async () => {
    expect((await setup()).keys).toEqual([
      { provider: "anthropic", source: "server", last4: "" },
      { provider: "openai", source: "server", last4: "" },
    ]);
    const put = await api<Setup>("PUT", "/v1/keys/openai", { key: ` ${OPENAI}\n` });
    expect(put.status).toBe(200);
    expect(put.json.keys[1]).toEqual({ provider: "openai", source: "app", last4: "wxyz" });
    expect(put.text + (await api("GET", "/v1/settings")).text + (await api("GET", "/v1/events/poll?after=0")).text).not.toContain(OPENAI);
    const stored = await inDb((sql) => JSON.stringify(sql.exec("SELECT * FROM kv").toArray()));
    expect(stored).toContain("wxyz");
    expect(stored).not.toContain(OPENAI.slice(0, 20));
    expect(await inDb((sql) => apiKey(sql, env, "openai"))).toBe(OPENAI);
    expect(await inDb((sql) => apiKey(sql, env, "anthropic"))).toBe("test-anthropic-key");
    // Another MOG_TOKEN cannot open it, and it is not mistaken for the server's key.
    expect(await inDb((sql) => apiKey(sql, { ...env, MOG_TOKEN: "other" }, "openai"))).toBe("");

    expect((await api<Setup>("DELETE", "/v1/keys/openai")).json.keys[1]).toEqual({ provider: "openai", source: "server", last4: "" });
    expect(await inDb((sql) => apiKey(sql, env, "openai"))).toBe("test-openai-key");
  });

  it("refuses a wrong provider, an empty value and the other provider's key", async () => {
    expect((await api("PUT", "/v1/keys/google", { key: OPENAI })).status).toBe(404);
    expect((await api("PUT", "/v1/keys/openai", {})).status).toBe(400);
    expect((await api("PUT", "/v1/keys/openai", { key: ANTHROPIC })).text).toContain("klíč Anthropic");
    expect((await api("PUT", "/v1/keys/anthropic", { key: OPENAI })).text).toContain("sk-ant-");
    expect((await api("PUT", "/v1/keys/openai", { key: OPENAI }, { token: null })).status).toBe(401);
  });

  it("asks only the key's own provider, for free, and explains a refusal", async () => {
    const seen: string[] = [];
    const answer = (status: number) => (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${url}`);
      return new Response("{}", { status });
    }) as typeof fetch;
    expect(await checkKey("anthropic", ANTHROPIC, answer(200))).toBeNull();
    expect(await checkKey("openai", OPENAI, answer(200))).toBeNull();
    expect(seen).toEqual(["GET https://api.anthropic.com/v1/models?limit=1", "GET https://api.openai.com/v1/models"]);
    expect(await checkKey("openai", OPENAI, answer(401))).toContain("nezná");
    expect(await checkKey("openai", OPENAI, answer(500))).toContain("500");
    expect(await checkKey("openai", OPENAI, async () => { throw Error(OPENAI); })).not.toContain(OPENAI);
  });

  it("moves every role to the only connected provider", () => {
    const { roles } = DEFAULT_SETTINGS;
    expect(rolesInUse(roles, () => true)).toEqual(roles);
    expect(rolesInUse(roles, () => false)).toEqual(roles);
    expect(Object.values(rolesInUse(roles, (p) => p === "openai")).every((r) => r.provider === "openai")).toBe(true);
    expect(Object.values(rolesInUse(roles, (p) => p === "anthropic")).every((r) => r.provider === "anthropic")).toBe(true);
  });

  it("without any key tells the person what to add instead of calling a model", async () => {
    await runInDurableObject(stub(), (instance) => {
      const real = (instance as unknown as { env: Env }).env;
      Object.defineProperty(instance, "env", { value: { ...real, MOG: real.MOG, MEDIA: real.MEDIA, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" } });
    });
    expect((await setup()).keys.map((k) => k.source)).toEqual([null, null]);
    expect((await api<Settings>("GET", "/v1/settings")).json.available).toEqual([]);
    await api("POST", "/v1/inputs", textInput("Ahoj"));
    await drain();
    expect((await api("GET", "/v1/thread")).text).toContain("Přidej v Mozku klíč");
    expect(fakeModels.openai.state.callCount).toBe(0);
    expect((await api("POST", "/v1/icon", { mediaId: mediaId(), consent: true })).text).toContain("klíč OpenAI");
    await inDb((sql) => expect(hasKey(sql, { ...env, OPENAI_API_KEY: "" }, "openai")).toBe(false));
  });
});

describe("mog icon", () => {
  const exists = async (id: string) => (await api("GET", `/v1/media/${id}`)).status === 200;
  async function portrait(contentType = "image/jpeg") {
    const id = mediaId();
    expect((await api<MediaStored>("PUT", `/v1/media/${id}`, undefined, { raw: new Uint8Array([255, 216, 255, 217]), contentType })).status).toBe(200);
    return id;
  }
  const ask = (id: string, over = {}) => api<Setup>("POST", "/v1/icon", { mediaId: id, consent: true, ...over });

  it("needs consent and an uploaded photo", async () => {
    const id = await portrait();
    expect((await ask(id, { consent: false })).text).toContain("aspoň 18");
    expect((await ask(mediaId())).status).toBe(400);
    expect((await ask(await portrait("audio/m4a"))).status).toBe(400);
    expect((await setup()).icon.state).toBe("none");
  });

  it("draws one icon, deletes the uploaded photo and keeps the old icon until a new one is ready", async () => {
    const first = await portrait();
    expect((await ask(first)).json.icon).toEqual({ state: "queued", mediaId: null, error: null, photos: false });
    expect((await ask(first)).status).toBe(409);
    await runDurableObjectAlarm(stub());
    const done = (await setup()).icon;
    expect(done).toMatchObject({ state: "ready", error: null });
    expect(await exists(done.mediaId!)).toBe(true);
    expect(await exists(first)).toBe(false);

    const second = await portrait();
    expect((await ask(second)).json.icon).toMatchObject({ state: "queued", mediaId: done.mediaId });
    await runDurableObjectAlarm(stub());
    const next = (await setup()).icon;
    expect(next).toMatchObject({ state: "ready" });
    expect(next.mediaId).not.toBe(done.mediaId);
    expect(await exists(done.mediaId!)).toBe(false);
    expect(await exists(second)).toBe(false);
  });

  it("does not buy a second time after an interrupted run", async () => {
    const id = await portrait();
    await ask(id);
    await inDb((sql) => {
      const icon = JSON.parse(sql.exec<{ v: string }>("SELECT * FROM kv WHERE k='icon'").one().v);
      sql.exec("UPDATE kv SET v=? WHERE k='icon'", JSON.stringify({ ...icon, state: "running", at: Date.now() - 1 }));
    });
    await runDurableObjectAlarm(stub());
    expect((await setup()).icon).toMatchObject({ state: "failed", mediaId: null, error: expect.stringContaining("přerušila") });
    expect(await exists(id)).toBe(false);
  });

  it("turns likeness pictures on only on request and deletes everything with the icon", async () => {
    expect((await api("PATCH", "/v1/icon", { photos: true })).status).toBe(409);
    await ask(await portrait());
    await runDurableObjectAlarm(stub());
    const icon = (await setup()).icon.mediaId!;
    expect(await env.MEDIA.head(colorKey(icon))).not.toBeNull();
    const name = "Romanian Deadlift";
    expect((await api("POST", "/v1/exercise-photos", { name })).json).toEqual({ status: "off" });
    expect((await api<Setup>("PATCH", "/v1/icon", { photos: true })).json.icon.photos).toBe(true);
    expect((await api("POST", "/v1/exercise-photos", { name })).json).toEqual({ status: "queued" });
    await runDurableObjectAlarm(stub());
    const { photos } = (await api<{ photos: { id: string }[] }>("GET", "/v1/exercise-photos")).json;
    expect(photos).toHaveLength(1);
    expect((await api<Setup>("DELETE", "/v1/icon")).json.icon.state).toBe("none");
    for (const id of [icon, photos[0].id]) expect(await exists(id)).toBe(false);
    expect(await env.MEDIA.head(colorKey(icon))).toBeNull();
    expect((await api("GET", "/v1/exercise-photos")).json).toEqual({ photos: [], library: [] });
  });

  it("lets the coach log a lift without buying a picture when they are off", async () => {
    await giveIcon(false);
    fakeModels.openai.setResponses([call("log_workout", { title: "A", exercises: [{ name: "Shyby", sets: [{ kg: 0, reps: 8 }] }] }), reply("Zapsáno.")]);
    await api("POST", "/v1/inputs", textInput("Shyby 8"));
    await drain();
    expect(await inDb((sql) => sql.exec("SELECT * FROM exercise_photos").toArray())).toEqual([]);
  });

  it("takes the color out of a PNG whatever row filters it uses", () => {
    // 3x5 RGB, one row per filter type, written by hand; the pixels are red, green and blue on every row.
    const pixels = [255, 0, 0, 0, 255, 0, 0, 0, 255];
    const at = (x: number) => (x < 0 ? 0 : pixels[x]);
    const guess = [() => 0, (x: number) => at(x - 3), (x: number) => pixels[x], (x: number) => (at(x - 3) + pixels[x]) >> 1, (x: number) => pixels[x]];
    const rows = guess.flatMap((g, y) => [y, ...pixels.map((v, x) => (v - g(x)) & 255)]);
    const box = (type: string, data: Uint8Array) => {
      const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
      b.writeUInt32BE(data.length, 0);
      return b;
    };
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), box("IHDR", Buffer.from([0, 0, 0, 3, 0, 0, 0, 5, 8, 2, 0, 0, 0])), box("IDAT", deflateSync(Buffer.from(rows))), box("IEND", Buffer.alloc(0))]);
    const out = Buffer.from(blackAndWhite(png));
    const idat = out.indexOf("IDAT");
    const raw = inflateSync(out.subarray(idat + 4, idat + 4 + out.readUInt32BE(idat - 4)));
    // Stored as differences from the pixel on the left: 54, 182 and 18 are the grays of red, green and blue.
    for (let y = 0; y < 5; y++) expect([...raw.subarray(y * 10, y * 10 + 10)]).toEqual([1, 54, 54, 54, 128, 128, 128, 92, 92, 92]);
    expect(() => blackAndWhite(new Uint8Array([1, 2, 3]))).toThrow("unsupported png");
  });

  it("sends the photo only to OpenAI with the person's key and explains errors without the provider's text", async () => {
    let sent: { url: string; form: FormData; auth: string | null } | undefined;
    const png = btoa("fake");
    const result = await editImage(OPENAI, new Blob([new Uint8Array([1])], { type: "image/jpeg" }), { prompt: ICON_PROMPT, size: "1024x1024" }, async (url, init) => {
      sent = { url: String(url), form: init!.body as FormData, auth: new Headers(init!.headers).get("authorization") };
      return Response.json({ data: [{ b64_json: png }], usage: { output_tokens: 1000 } });
    });
    expect(sent!.url).toBe("https://api.openai.com/v1/images/edits");
    expect(sent!.auth).toBe(`Bearer ${OPENAI}`);
    expect(sent!.form.get("prompt")).toContain("instantly recognizable");
    expect(new TextDecoder().decode(result.bytes)).toBe("fake");
    expect(result.usd).toBeCloseTo(0.03);
    await expect(editImage("", new Blob(), {})).rejects.toBeInstanceOf(ImagesError);
    const refused = editImage(OPENAI, new Blob(), {}, async () => Response.json({ error: { code: "moderation_blocked", message: "secret detail" } }, { status: 400 }));
    await expect(refused.catch((e) => { throw Error(imagesError(e)); })).rejects.toThrow(/OpenAI tuhle fotku odmítlo/);
    for (const status of [0, 401, 403, 429, 500]) expect(imagesError(new ImagesError(status))).toMatch(/\.$/);
  });
});
