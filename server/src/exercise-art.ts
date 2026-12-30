// The drawn pictures of the big exercise library (spec/library.ts). There are over 200 MB of them, so neither the app nor
// this repo carries them: the first person to open an exercise makes the server fetch its two frames from the pinned
// Fud AI release, check them against the known digests and keep them in R2. Nothing but the file's name goes out.
import { ART_DIGESTS } from "./art-digests";
import { errorResponse } from "./util";

const SOURCE = "https://raw.githubusercontent.com/apoorvdarshan/fud-ai/ios-v9.2.0/shared/workout-vectors";
const FRAME = { "0": 0, "1": 2 } as const; // the start, and the other end of the movement
const MAX_BYTES = 2_000_000;

const png = (body: BodyInit, size: number) =>
  new Response(body, { headers: { "content-type": "image/png", "content-length": String(size), "cache-control": "private, max-age=31536000, immutable" } });

/** GET /v1/exercise-art/:id/:pose, pose 0 or 1. */
export async function exerciseArt(env: Env, id: string, pose: string, fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)): Promise<Response> {
  const digests = Object.hasOwn(ART_DIGESTS, id) ? ART_DIGESTS[id] : "";
  if (!digests || (pose !== "0" && pose !== "1")) return errorResponse("not_found", "Obrázek nenalezen.");
  const key = `cviky/${id}-${pose}.png`;
  const kept = await env.MEDIA.get(key);
  if (kept) return png(kept.body, kept.size);
  let bytes: Uint8Array;
  try {
    const res = await fetcher(`${SOURCE}/${id}_male_v2_${FRAME[pose]}.png`, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) {
      await res.body?.cancel();
      throw new Error(`status ${res.status}`);
    }
    bytes = new Uint8Array(await res.arrayBuffer());
    const start = pose === "0" ? 0 : 16;
    if ((await prefix(bytes)) !== digests.slice(start, start + 16)) throw new Error("digest");
  } catch (err) {
    console.error("exercise art", id, err instanceof Error ? err.message : "unavailable");
    return errorResponse("model_error", "Obrázek se nepodařilo stáhnout.");
  }
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  return png(bytes, bytes.byteLength);
}

/** The first 16 hex digits of SHA-256, the form the Fud AI manifest lists. */
async function prefix(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
