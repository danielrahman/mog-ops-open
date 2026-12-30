// MOG OPS Worker: auth, routing, media in R2, everything else in the user's Durable Object ("mog").
import type { MediaStored } from "../../spec/api";
import { Mog } from "./mog";
import { exerciseArt } from "./exercise-art";
import { errorResponse, mediaKey, type ErrorCode, type RouteResult } from "./util";

export { Mog };

const MEDIA_ID = /^m_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_TYPES = new Set(["image/jpeg", "image/heic", "image/png", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/wav", "audio/webm", "audio/ogg"]);
const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type, Last-Event-ID",
  "access-control-max-age": "86400",
};
const encoder = new TextEncoder();

export default {
  async fetch(request, env): Promise<Response> {
    let response: Response;
    try {
      response = await route(request, env);
    } catch (error) {
      console.error(JSON.stringify({ msg: "request failed", path: new URL(request.url).pathname, error: String((error as Error)?.message ?? error).slice(0, 300) }));
      response = errorResponse("internal", "Na serveru se něco pokazilo, zkus to znovu.");
    }
    return withCors(response);
  },
} satisfies ExportedHandler<Env>;

function withCors(response: Response): Response {
  // Streaming responses keep their body; headers of a fresh Response are mutable.
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
  return out;
}

function fail(code: ErrorCode, message: string): Response {
  return errorResponse(code, message);
}

function send<T>(result: RouteResult<T>): Response {
  if (!result.ok) return Response.json(result.body, { status: result.status });
  if (result.contentType) return new Response(String(result.body), { status: result.status, headers: { "content-type": result.contentType } });
  return Response.json(result.body, { status: result.status });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/v1/health" && method === "GET") return Response.json({ ok: true, version: env.MOG_VERSION });
  if (!path.startsWith("/v1/")) return fail("not_found", "Neznámá adresa.");

  const auth = await authorize(request, env);
  if (auth) return auth;

  const stub = env.MOG.getByName("mog");
  const parts = path.split("/").slice(2); // after "/v1"
  const [head, a, b] = parts;

  switch (head) {
    case "rohlik":
      if (parts.length === 1 && method === "GET") return send(await stub.rohlikStatus(false));
      if (parts.length === 1 && method === "DELETE") return send(await stub.unlinkRohlik());
      if (parts.length === 2 && a === "sync" && method === "POST") return send(await stub.rohlikStatus(true));
      if (parts.length === 2 && (a === "connect" || a === "callback") && method === "POST") {
        const body = await readJson(request);
        if (body instanceof Response) return body;
        const response = a === "connect" ? send(await stub.linkRohlik(body.value)) : send(await stub.completeRohlik(body.value));
        response.headers.set("cache-control","no-store");
        return response;
      }
      break;
    case "pantry":
      if (parts.length === 1 && method === "GET") {
        const offset = optionalInt(url.searchParams.get("offset"));
        if (offset === false) return fail("bad_request", "Neplatný začátek výpisu.");
        return send(await stub.pantry({query:url.searchParams.get("query"),history:url.searchParams.get("history")==="1",
          from:url.searchParams.get("from"),to:url.searchParams.get("to"),offset}));
      }
      if (parts.length === 2 && a === "import" && method === "POST") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.importPantry(body.value));
      }
      break;
    case "media":
      if (parts.length !== 2) break;
      if (method === "PUT") return putMedia(request, env, a);
      if (method === "GET") return getMedia(env, a);
      break;
    case "transcribe":
      if (parts.length === 1 && method === "POST") {
        const audio = await readAudio(request, url);
        return audio instanceof Response ? audio : send(await stub.dictate(audio.bytes, audio.contentType, audio.durationMs));
      }
      break;
    case "inputs":
      if (parts.length === 1 && method === "POST") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.postInput(body.value));
      }
      break;
    case "thread":
      if (parts.length === 1 && method === "GET") {
        const before = optionalInt(url.searchParams.get("before"));
        const limit = optionalInt(url.searchParams.get("limit"));
        if (before === false || limit === false) return fail("bad_request", "before a limit musí být celá čísla.");
        return send(await stub.thread(before ?? null, limit ?? 50));
      }
      break;
    case "events":
      if (parts.length === 1 && method === "GET") {
        const after = optionalInt(url.searchParams.get("after"));
        if (after === false) return fail("bad_request", "after musí být celé číslo.");
        return stub.fetch(new Request(`https://mog/v1/events?after=${after ?? 0}`, { headers: sseHeaders(request), signal: request.signal }));
      }
      if (parts.length === 2 && a === "poll" && method === "GET") {
        const after = optionalInt(url.searchParams.get("after"));
        const wait = optionalInt(url.searchParams.get("wait"));
        if (after === false || wait === false) return fail("bad_request", "after a wait musí být celá čísla.");
        return send(await stub.poll(after ?? 0, Math.min(wait ?? 0, 25)));
      }
      break;
    case "today":
      if (parts.length === 1 && method === "GET") return send(await stub.today());
      break;
    case "meals":
      if (parts.length !== 2) break;
      if (method === "GET") return send(await stub.getMeal(a));
      if (method === "PATCH") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.patchMeal(a, body.value));
      }
      break;
    case "exercise-art": // the library's drawn pictures
      if (parts.length === 3 && method === "GET") return exerciseArt(env, a, b);
      break;
    case "exercise-photos":
      if (parts.length !== 1) break;
      if (method === "GET") return send(await stub.exercisePhotos());
      if (method === "POST") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.requestExercisePhoto(body.value));
      }
      break;
    case "setup": // name, goal, targets, plan; also reports keys and the icon
      if (parts.length !== 1) break;
      if (method === "GET") return send(await stub.setup());
      if (method === "PUT") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.putProfile(body.value));
      }
      break;
    case "keys":
      if (parts.length !== 2) break;
      if (method === "PUT") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.putKey(a, body.value));
      }
      if (method === "DELETE") return send(await stub.deleteKey(a));
      break;
    case "icon":
      if (parts.length !== 1) break;
      if (method === "POST" || method === "PATCH") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await (method === "POST" ? stub.postIcon(body.value) : stub.patchIcon(body.value)));
      }
      if (method === "DELETE") return send(await stub.deleteIcon());
      break;
    case "training":
      if (parts.length === 1 && method === "GET") return send(await stub.training());
      break;
    case "sets":
      if (parts.length === 1 && method === "POST") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.logSet(body.value));
      }
      break;
    case "workouts":
      if (parts.length === 2 && method === "GET") return send(await stub.getWorkout(a));
      if (parts.length === 2 && method === "PATCH") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.patchWorkout(a, body.value));
      }
      break;
    case "progress":
      if (parts.length === 1 && method === "GET") return send(await stub.progress());
      break;
    case "targets":
      if (parts.length === 1 && method === "PATCH") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.patchTargets(body.value));
      }
      break;
    case "brief":
      if (parts.length === 3 && method === "POST") return send(await stub.briefAction(a, b));
      break;
    case "day":
      if (parts.length === 2 && a === "close" && method === "POST") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.closeDay(body.value));
      }
      break;
    case "settings":
      if (parts.length !== 1) break;
      if (method === "GET") return send(await stub.getSettings());
      if (method === "PATCH") {
        const body = await readJson(request);
        return body instanceof Response ? body : send(await stub.patchSettings(body.value));
      }
      break;
    case "memory":
      if (parts.length === 2 && method === "DELETE") return send(await stub.deleteMemory(a));
      break;
    case "reminders":
      if (parts.length === 1 && method === "GET") return send(await stub.reminders());
      break;
    case "export":
      if (parts.length === 2 && method === "GET") return send(await stub.exportDay(a));
      break;
  }
  return fail("not_found", "Neznámá adresa.");
}

function sseHeaders(request: Request): Headers {
  const headers = new Headers();
  const last = request.headers.get("last-event-id");
  if (last && /^\d{1,15}$/.test(last.trim())) headers.set("last-event-id", last.trim());
  return headers;
}

/** null when absent, false when not a non-negative integer. */
function optionalInt(value: string | null): number | null | false {
  if (value === null || value === "") return null;
  if (!/^\d{1,15}$/.test(value)) return false;
  return Number(value);
}

async function authorize(request: Request, env: Env): Promise<Response | null> {
  const expected = env.MOG_TOKEN;
  if (!expected) {
    console.error(JSON.stringify({ msg: "MOG_TOKEN is not set" }));
    return fail("internal", "Server nemá nastavený přístupový token.");
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return fail("unauthorized", "Chybí přístupový token.");
  const [given, wanted] = await Promise.all([digest(match[1].trim()), digest(expected)]);
  if (!crypto.subtle.timingSafeEqual(given, wanted)) return fail("unauthorized", "Neplatný přístupový token.");
  return null;
}

async function digest(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", encoder.encode(value));
}

/** Reads a JSON body of at most 64 KB. */
async function readJson(request: Request): Promise<{ value: unknown } | Response> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) return fail("too_large", "Požadavek je moc velký.");
  const bytes = await readCapped(request.body, MAX_JSON_BYTES);
  if (bytes === null) return fail("too_large", "Požadavek je moc velký.");
  if (bytes.byteLength === 0) return { value: undefined };
  try {
    return { value: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return fail("bad_request", "Tělo požadavku není platný JSON.");
  }
}

/** Reads a body up to `max` bytes; null when it is longer. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** A dictation's recording: audio only, at most 15 MB, with its length in ms from the query when the app knows it. */
async function readAudio(request: Request, url: URL): Promise<{ bytes: Uint8Array; contentType: string; durationMs: number | null } | Response> {
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("audio/") || !MEDIA_TYPES.has(contentType)) return fail("bad_request", "Přepis bere jen zvuk (m4a, mp4, wav, webm, ogg).");
  const durationMs = optionalInt(url.searchParams.get("durationMs"));
  if (durationMs === false) return fail("bad_request", "durationMs musí být celé číslo.");
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) return fail("too_large", "Nahrávka je větší než 15 MB.");
  const bytes = await readCapped(request.body, MAX_MEDIA_BYTES);
  if (bytes === null) return fail("too_large", "Nahrávka je větší než 15 MB.");
  if (bytes.byteLength === 0) return fail("bad_request", "Prázdná nahrávka.");
  return { bytes, contentType, durationMs };
}

async function putMedia(request: Request, env: Env, id: string): Promise<Response> {
  if (!MEDIA_ID.test(id)) return fail("bad_request", "Id média musí být m_ + UUID.");
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!MEDIA_TYPES.has(contentType)) return fail("bad_request", "Nepodporovaný typ média (jpeg, heic, png, m4a, mp4, wav, webm, ogg).");
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) return fail("too_large", "Soubor je větší než 15 MB.");
  const bytes = await readCapped(request.body, MAX_MEDIA_BYTES);
  if (bytes === null) return fail("too_large", "Soubor je větší než 15 MB.");
  if (bytes.byteLength === 0) return fail("bad_request", "Prázdný soubor.");
  await env.MEDIA.put(mediaKey(id), bytes, { httpMetadata: { contentType } });
  const stored: MediaStored = { id, bytes: bytes.byteLength, contentType };
  return Response.json(stored);
}

async function getMedia(env: Env, id: string): Promise<Response> {
  if (!MEDIA_ID.test(id)) return fail("not_found", "Médium nenalezeno.");
  const obj = await env.MEDIA.get(mediaKey(id));
  if (!obj) return fail("not_found", "Médium nenalezeno.");
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "content-length": String(obj.size),
      "cache-control": "private, no-store",
    },
  });
}
