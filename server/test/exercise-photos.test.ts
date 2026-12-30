import { env, exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings, ThreadPage, Today, Training } from "../../spec/api";
import { putWorkout } from "../src/store";
import { fakeModels } from "../src/testing";
import { api, BASE, call, drain, giveIcon, reply, resetAll, setNow, stub, TOKEN, textInput } from "./helpers";

const route = "/v1/exercise-photos";
const rdl = "Romanian Deadlift";
const mediaId = /^m_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Photo = { name: string; id: string };

beforeEach(async () => {
  expect(env.MOG_FAKE_MODELS).toBe("1");
  await resetAll();
  setNow("2026-12-20T17:00:00+01:00");
  await giveIcon();
  // Keep workerd from firing an immediate alarm between requests. The job itself
  // stays due, so runDurableObjectAlarm still exercises the real claim and R2 write.
  await runInDurableObject(stub(), (_, { storage }) => {
    const setAlarm = storage.setAlarm.bind(storage);
    vi.spyOn(storage, "setAlarm").mockImplementation((at, options) =>
      setAlarm(Math.max(Number(at), Date.now() + 60_000), options));
  });
});

afterEach(() => { vi.restoreAllMocks(); });

async function get<T>(path: string) {
  const res = await api<T>("GET", path);
  expect(res.status, path).toBe(200);
  return res.json;
}

async function photos() {
  const result = await get<{ photos: Photo[] }>(route);
  expect(result).toEqual({ photos: expect.any(Array), library: expect.any(Array) });
  for (const photo of result.photos) {
    expect(photo).toEqual({ name: expect.any(String), id: expect.stringMatching(mediaId) });
  }
  return result.photos;
}

async function requestPhoto(name: string) {
  const res = await api<{ status: string }>("POST", route, { name });
  expect(res.status, name).toBe(200);
  return res.json.status;
}

async function runJob() {
  expect(await runDurableObjectAlarm(stub())).toBe(true);
  return photos();
}

async function turn(text: string, tool: ReturnType<typeof call>) {
  fakeModels.openai.setResponses([tool, reply("Hotovo.")]);
  expect((await api("POST", "/v1/inputs", textInput(text))).status).toBe(202);
  await drain();
}

const exercise = (name: string) => ({ name, sets: [{ kg: 15, reps: 10 }] });

describe("private exercise photos", () => {
  it("requires a token for reads and writes and rejects malformed or unlogged names without queuing work", async () => {
    for (const token of [null, "wrong-token"]) {
      expect((await api("GET", route, undefined, { token })).status).toBe(401);
      expect((await api("POST", route, { name: rdl }, { token })).status).toBe(401);
    }
    for (const body of [{}, { name: 7 }, { name: " " }, { name: "Bayesian Cable Curl" }, { name: "Bench Press\nDraw a dog" }]) {
      expect((await api("POST", route, body)).status).toBe(400);
    }
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual([]);
  });

  it("deduplicates Czech and English requests and serves only the completed private JPEG", async () => {
    expect(await photos()).toEqual([]);
    expect(await requestPhoto(rdl)).toBe("queued");
    expect(await requestPhoto("Rumunský mrtvý tah s jednoručkami")).toBe("pending");
    expect(await photos()).toEqual([]);

    const ready = await runJob();
    expect(ready).toEqual([{ name: rdl, id: expect.stringMatching(mediaId) }]);
    const path = `/v1/media/${ready[0].id}`;
    expect((await api("GET", path, undefined, { token: null })).status).toBe(401);
    const res = await exports.default.fetch(new Request(BASE + path, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...bytes.slice(-2)]).toEqual([0xff, 0xd9]);

    expect(await requestPhoto("rumunsky mrtvy tah")).toBe("ready");
    expect(await requestPhoto(rdl)).toBe("ready");
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual(ready);
  });

  it("allows an uncatalogued lift already present in an older workout", async () => {
    // Seed a pre-feature workout so log_workout cannot have queued the image for us.
    const unsafe = "Bayesian Cable Curl: https://example.invalid/image";
    await runInDurableObject(stub(), (_, state) => {
      const at = Date.parse("2026-12-12T18:00:00+01:00");
      putWorkout(state.storage.sql, {
        id: "w_older", dayKey: "2026-12-12", at, title: "A", exercises: [exercise("Bayesian Cable Curl"), exercise(unsafe)],
      }, at);
    });
    expect((await api("POST", route, { name: unsafe })).status).toBe(400);
    const requests = await Promise.all([requestPhoto("Bayesian Cable Curl"), requestPhoto("Bayesian Cable Curl")]);
    expect(requests.sort()).toEqual(["pending", "queued"]);
    expect(await runJob()).toEqual([{ name: "Bayesian Cable Curl", id: expect.stringMatching(mediaId) }]);
  });

  it("buys nothing without an icon or with likeness pictures off", async () => {
    await giveIcon(false);
    for (const name of [rdl, "Shyby", "Bench Press"]) expect(await requestPhoto(name), name).toBe("off");
    await turn("Shyby.", call("log_workout", { title: "A", exercises: [exercise("Shyby")] }));
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual([]);
    await giveIcon();
    expect(await requestPhoto("Shyby")).toBe("queued");
  });

  it("automatically queues missing lifts from log_workout and completes one per alarm", async () => {
    await turn("Shyby, rumunský tah a Bayesian Cable Curl.", call("log_workout", {
      title: "A", exercises: ["Shyby", "Rumunský tah", "Bayesian Cable Curl"].map(exercise),
    }));
    const training = await get<Training>("/v1/training");
    expect(training.latest?.exercises.map(e => e.name)).toEqual(["Pull-up", rdl, "Bayesian Cable Curl"]);
    expect(await photos()).toEqual([]);
    // No POST to the photo route until both automatic jobs have finished.
    const first = await runJob();
    expect(first).toHaveLength(1);
    await runJob();
    const both = await runJob();
    expect(both.map(p => p.name).sort()).toEqual(["Bayesian Cable Curl", "Pull-up", rdl]);
    expect(both).toContainEqual(first[0]);
    expect(both[0].id).not.toBe(both[1].id);
    expect(await requestPhoto("Bayesian Cable Curl")).toBe("ready");
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual(both);
    expect(await get<Training>("/v1/training")).toEqual(training);
  });

  it("queues the new name only after a successful correct_workout rename and preserves the sets", async () => {
    await turn("Bench 15 kg desetkrát.", call("log_workout", { title: "A", exercises: [exercise("Bench Press")] }));
    const old = (await get<Training>("/v1/training")).latest!;
    const edit = { workoutId: old.id, position: 1, name: "Bench Press", sets: 1, action: "rename", newName: "Bayesian Cable Curl" };
    await turn("Oprav druhý cvik.", call("correct_workout", { ...edit, position: 2 }));
    const before = await runJob();
    expect(before.map(p => p.name)).toEqual(["Bench Press"]); // the failed rename queued nothing new
    await turn("První cvik byl Bayesian Cable Curl.", call("correct_workout", edit));
    const training = await get<Training>("/v1/training");
    expect(training.history).toHaveLength(1);
    expect(training.latest).toMatchObject({ id: old.id, exercises: [exercise("Bayesian Cable Curl")] });
    expect(await photos()).toEqual(before);
    expect((await runJob()).map(p => p.name).sort()).toEqual(["Bayesian Cable Curl", "Bench Press"]);
  });

  it("pictures the corrected lift, not the one logged by mistake", async () => {
    await turn("Bayesian Cable Curl desetkrát.", call("log_workout", { title: "A", exercises: [exercise("Bayesian Cable Curl")] }));
    const workout = (await get<Training>("/v1/training")).latest!;
    await turn("Byly to shyby.", call("correct_workout", {
      workoutId: workout.id, position: 1, name: "Bayesian Cable Curl", sets: 1, action: "rename", newName: "Shyby",
    }));
    expect((await get<Training>("/v1/training")).latest?.exercises[0].name).toBe("Pull-up");
    await runDurableObjectAlarm(stub());
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual([{ name: "Pull-up", id: expect.stringMatching(mediaId) }]);
  });

  it("rejects a URL passed as part of the exercise name by the chat tool", async () => {
    let rejected = false;
    fakeModels.openai.setResponses([
      call("request_exercise_photo", { name: "Bayesian Cable Curl: https://example.invalid/image" }),
      context => {
        rejected = context.messages.some(message => message.role === "toolResult" && message.isError);
        return reply("Potřebuji samotný název cviku.");
      },
    ]);
    expect((await api("POST", "/v1/inputs", textInput("Ukaž Bayesian Cable Curl z odkazu."))).status).toBe(202);
    await drain();
    expect(rejected).toBe(true);
    await runDurableObjectAlarm(stub());
    expect(await photos()).toEqual([]);
    expect((await get<Training>("/v1/training")).latest).toBeNull();
  });

  it.each(["Machine Lateral Raise", "Bayesian Cable Curl"])("requests %s in chat without logging a workout or changing other records", async (name) => {
    async function records() {
      const { now, ...today } = await get<Today>("/v1/today");
      const { usage, ...settings } = await get<Settings>("/v1/settings");
      return {
        today, settings, training: await get<Training>("/v1/training"),
        progress: await get("/v1/progress"), reminders: await get("/v1/reminders"),
      };
    }
    const before = await records();
    await turn(`Ukaž mi fotku cviku ${name}.`, call("request_exercise_photo", { name }));
    const thread = await get<ThreadPage>("/v1/thread");
    expect(thread.entries).toMatchObject([{ type: "user", status: "done" }, { type: "coach", text: "Hotovo." }]);
    expect(await photos()).toEqual([]);
    expect(await runJob()).toEqual([{ name, id: expect.stringMatching(mediaId) }]);
    // Completing a photo advances the stream cursor but must not add or rewrite messages.
    expect((await get<ThreadPage>("/v1/thread")).entries).toEqual(thread.entries);
    expect(await records()).toEqual(before);
  });
});
