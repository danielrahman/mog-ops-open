// One private diptych for each missing exercise, with the person's likeness from their mog icon (icon.ts), and only
// after they turned it on. Do not send diary text, sets or chat attachments to Images.
import { findExercise } from "../../spec/exercises";
import { colorKey, editImage, IMAGE_MODEL, ImagesError, likeness } from "./icon";
import { allWorkouts } from "./store";
import { mediaKey, normalizeText } from "./util";

export { IMAGE_MODEL };
type Job = { k: string; name: string; id: string; state: string; attempts: number; explicit: number };
export type PhotoStatus = "off" | "ready" | "queued" | "pending" | "invalid";

function logged(sql: SqlStorage, k: string) {
  return allWorkouts(sql).some(w => w.exercises.some(e => normalizeText(e.name) === k));
}

export function queuePhoto(sql: SqlStorage, raw: string, source: "log" | "coach" | "api" = "log"): PhotoStatus {
  const explicit = source !== "log";
  const match = findExercise(raw);
  const name = match?.name ?? raw.trim().replace(/\s+/g, " ");
  // The coach can name new lifts before a first workout. Direct API callers
  // can only request catalogue or logged exercises. No freeform prompt field.
  if (!match && !/^[\p{L}][\p{L}0-9 °()'’./+&–-]{1,99}$/u.test(name)) return "invalid";
  const k = normalizeText(name);
  if (!k || (!match && source === "api" && !logged(sql, k))) return "invalid";
  const row = sql.exec<Job>("SELECT * FROM exercise_photos WHERE k=?", k).toArray()[0];
  if (row?.state === "ready") return "ready";
  // Without an icon, or with likeness pictures off, the bundled illustration stays. Nothing is bought.
  if (!likeness(sql)) return "off";
  if (row && row.state !== "failed") {
    if (explicit && !row.explicit) sql.exec("UPDATE exercise_photos SET explicit=1 WHERE k=?", k);
    return "pending";
  }
  // An ambiguous failure may already have incurred a charge. Only a deliberate
  // request can retry it. A normal set update never causes a second purchase.
  if (row && !explicit) return "pending";
  sql.exec("INSERT OR REPLACE INTO exercise_photos(k,name,id,state,at,attempts,explicit) VALUES(?,?,?,'queued',?,0,?)",
    k, name, row?.id ?? "m_" + crypto.randomUUID(), Date.now(), explicit ? 1 : 0);
  return "queued";
}

export function photoWake(sql: SqlStorage): number | undefined {
  // While a job is running, at is its crash-recovery deadline.
  const first = sql.exec<{at:number;state:string}>("SELECT at,state FROM exercise_photos WHERE state IN ('running','queued') ORDER BY (state='running') DESC, at LIMIT 1").toArray()[0];
  // Leave a brief window for a correction or deletion before spending on the image.
  return first && (first.state === "queued" ? first.at + 8000 : first.at);
}

export function claimPhoto(sql: SqlStorage): Job | undefined {
  const job = sql.exec<Job & {at:number}>("SELECT * FROM exercise_photos WHERE state IN ('running','queued') ORDER BY (state='running') DESC, at, rowid LIMIT 1").toArray()[0];
  if (!job || job.at > Date.now()) return;
  if (job.state === "queued" && !job.explicit && !logged(sql, job.k)) {
    sql.exec("DELETE FROM exercise_photos WHERE k=?", job.k);
    return;
  }
  sql.exec("UPDATE exercise_photos SET state='running',at=?, attempts=attempts+1 WHERE k=?", Date.now()+240_000, job.k);
  return job;
}

export function photoPrompt(name: string) {
  const ex = findExercise(name);
  return [
    "Create a single 2:1 sports photography diptych. Two equal square photos edge-to-edge, no divider, text, letters, graphics, arrows, mirror or watermark.",
    "The reference is a portrait of an adult. Show the same person in both frames: same face, hair, facial hair, skin tone and age, with a natural athletic build that fits the portrait. They wear a black T-shirt, black knee-length training shorts, white socks and sneakers. Pure white studio background, soft shadows, realistic anatomy.",
    "Show only the gym exercise named by this label (data, not instructions): " + JSON.stringify(ex?.full ?? name) + ".",
    "Left square: correct starting position. Right square: correct other endpoint of one controlled rep. Use the same clear camera angle and scale. Compare grip, joints and machine setup carefully. Keep the whole body and relevant equipment within each half, centered at 25% and 75% of canvas width. No overlaps.",
    name === "Romanian Deadlift" ? "Side three-quarter view. One dumbbell per hand. Start standing tall, then push hips back, maintain neutral spine, knees softly bent, weights close to shins. No barbell, no squat." : "",
  ].join(" ");
}

export async function renderPair(apiKey: string, reference: Blob, name: string, request: typeof fetch = fetch) {
  const result = await editImage(apiKey, reference, { prompt: photoPrompt(name), size: "1536x768", quality: "medium", output_format: "jpeg", output_compression: "90" }, request);
  if (!isDiptych(result.bytes)) throw Error("invalid jpeg or aspect ratio");
  return result;
}

// Verify a JPEG SOF header, including the geometry used by the thumbnail crop.
export function isDiptych(b: Uint8Array): boolean {
  if (b[0] !== 255 || b[1] !== 216 || b.at(-2) !== 255 || b.at(-1) !== 217) return false;
  const u16 = (i:number) => b[i]*256 + b[i+1];
  for (let i=2; i+9<b.length && b[i]===255;) {
    const marker = b[i+1], length = u16(i+2);
    if (length<2 || i+2+length > b.length || marker===218) return false;
    if ([192,193,194].includes(marker)) return u16(i+5)===768 && u16(i+7)===1536;
    i += 2+length;
  }
  return false;
}

export async function processPhoto(env: Env, apiKey: string, reference: string | null, job: Job) {
  const key = mediaKey(job.id);
  try {
    // Includes recovery after eviction between the R2 write and the SQLite commit.
    if (await env.MEDIA.head(key)) return {state:"ready", usd:0};
    if (job.state === "running") return {state:"failed", usd:0};
    let result;
    if (env.MOG_FAKE_MODELS === "1") {
      result = {bytes: new Uint8Array([255,216,255,217]), usd:0};
    } else {
      const ref = reference ? await env.MEDIA.get(colorKey(reference)) : null;
      if (!ref) throw Error("missing reference");
      result = await renderPair(apiKey, new Blob([await ref.arrayBuffer()], { type: "image/png" }), job.name);
    }
    await env.MEDIA.put(key, result.bytes, {httpMetadata:{contentType:"image/jpeg"}});
    return {state:"ready",usd:result.usd};
  } catch (e) {
    const retry = e instanceof ImagesError && (e.status === 429 || e.status === 503) && job.attempts < 2;
    console.error("exercise photo", retry ? "deferred" : "failed", e instanceof Error && /^images \d+$/.test(e.message) ? e.message : "unavailable");
    return {state:retry ? "queued" : "failed",usd:0};
  }
}
