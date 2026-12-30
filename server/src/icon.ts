// The "mog icon": the person's own portrait turned into an app icon by OpenAI's image model, on their own key.
// The uploaded photo is deleted as soon as the icon exists (or the job fails for good); the icon then serves as the
// reference for exercise pictures with the person's likeness (exercise-photos.ts), in its color original.
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { IconState } from "../../spec/setup";
import { getKv, setKv } from "./store";
import { mediaKey } from "./util";

export const IMAGE_MODEL = "gpt-image-2.6-sunburst";
export const ICON_KEY = "icon";
const RUN_MS = 240_000;

/** `source` is the uploaded portrait, `previous` a finished icon that stays in use until the new one is ready. */
export interface StoredIcon {
  state: "queued" | "running" | "ready" | "failed";
  at: number; // queued: when; running: the crash-recovery deadline
  attempts: number;
  mediaId: string;
  source: string | null;
  previous: string | null;
  error: string | null;
  photos: boolean;
}

export const storedIcon = (sql: SqlStorage): StoredIcon | null => getKv<StoredIcon | null>(sql, ICON_KEY) ?? null;

export function iconState(sql: SqlStorage): IconState {
  const icon = storedIcon(sql);
  if (!icon) return { state: "none", mediaId: null, error: null, photos: false };
  return { state: icon.state, mediaId: icon.state === "ready" ? icon.mediaId : icon.previous, error: icon.error, photos: icon.photos };
}

/** The likeness exercise pictures may use now, or null when there is none or the person did not turn them on. */
export function likeness(sql: SqlStorage): string | null {
  const icon = iconState(sql);
  return icon.photos ? icon.mediaId : null;
}

export function iconWake(sql: SqlStorage): number | undefined {
  const icon = storedIcon(sql);
  return icon && (icon.state === "queued" || icon.state === "running") ? icon.at : undefined;
}

export function claimIcon(sql: SqlStorage): StoredIcon | undefined {
  const icon = storedIcon(sql);
  if (!icon || (icon.state !== "queued" && icon.state !== "running") || icon.at > Date.now()) return undefined;
  setKv(sql, ICON_KEY, { ...icon, state: "running", at: Date.now() + RUN_MS, attempts: icon.attempts + 1 } satisfies StoredIcon);
  return icon;
}

// Every icon gets the same look. It is drawn in color and turned black and white here: the color original stays private
// as the reference for exercise pictures, which would otherwise guess the color of hair and skin.
export const ICON_PROMPT = [
  "Create a square app icon from this portrait of an adult: the same person at their absolute peak.",
  "They must stay instantly recognizable: same eye shape and color, nose, mouth, skin tone, freckles and marks, age, hair color and hair type, facial hair pattern, glasses and head covering if they have them. Do not change ethnicity or gender expression.",
  "After a year of hard training: low body fat, sharply defined jawline and cheekbones, a thick strong neck, broad trapezius and shoulders filling a plain black crew-neck T-shirt. Rested clear skin, hair freshly styled with volume, facial hair precisely trimmed. Chin slightly raised, camera just below eye level, relaxed half-lidded confident gaze straight into the lens, a barely visible smirk.",
  "Photorealistic low-key studio portrait like a fitness campaign, made to be converted to black and white: seamless almost black background, a strong thin white rim light from behind on both sides that traces the hair, ears, neck and shoulders, a hard key light from above and to one side that carves shadows under the cheekbones and along the jaw, deep contrast, crisp hair and skin texture. White light only, no colored light, and the real colors of skin, hair and eyes.",
  "Head and shoulders, the face turned a few degrees and filling about two thirds of the height, the whole head and hair inside the frame with a little space above it. One person only. No text, letters, logos, borders, rounded corners, hands or props. Fully opaque edge to edge.",
].join(" ");

/** The color original of an icon. Its key is not a media id, so no route can serve it. */
export const colorKey = (mediaId: string) => `${mediaKey(mediaId)}-color`;
/** Everything stored under a media id, for deleting. */
export const iconKeys = (mediaId: string) => [mediaKey(mediaId), colorKey(mediaId)];

export class ImagesError extends Error {
  constructor(
    readonly status: number,
    readonly refused = false,
  ) {
    super(`images ${status}`);
  }
}

/** A failed OpenAI image request in Czech. The provider's own text is never shown or logged. */
export function imagesError(error: unknown): string {
  if (!(error instanceof ImagesError)) return "Ikonu se nepodařilo vytvořit. Zkus to znovu.";
  if (error.status === 0) return "Chybí klíč OpenAI. Přidej ho a zkus to znovu.";
  if (error.status === 401) return "OpenAI klíč odmítlo. Zkontroluj ho v Mozku.";
  if (error.status === 403) return "Klíč OpenAI nemá přístup k obrázkům. U některých účtů je potřeba nejdřív ověřit organizaci v nastavení OpenAI.";
  if (error.status === 429) return "OpenAI teď nebere další obrázky, nebo na účtu došel kredit.";
  if (error.refused) return "OpenAI tuhle fotku odmítlo. Zkus jinou: obličej zepředu, dobré světlo, jen ty.";
  return "Ikonu se nepodařilo vytvořit. Zkus to znovu.";
}

export async function editImage(
  key: string,
  image: Blob,
  fields: Record<string, string>,
  request: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; usd: number }> {
  if (!key) throw new ImagesError(0);
  const body = new FormData();
  body.append("image", image, image.type === "image/png" ? "reference.png" : "reference.jpg");
  body.set("model", IMAGE_MODEL);
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const res = await request("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body,
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) {
    const code = res.status === 400 ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    if (res.status !== 400) await res.body?.cancel();
    throw new ImagesError(res.status, code === "moderation_blocked" || code === "content_policy_violation");
  }
  const { data, usage } = await res.json<{
    data?: { b64_json?: string }[];
    usage?: { input_tokens_details?: { text_tokens?: number; image_tokens?: number }; output_tokens?: number };
  }>();
  const encoded = data?.[0]?.b64_json;
  if (!encoded || encoded.length > 12_000_000) throw Error("invalid image response");
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const input = usage?.input_tokens_details;
  const usd = ((input?.image_tokens ?? 0) * 8 + (input?.text_tokens ?? 0) * 5 + (usage?.output_tokens ?? 0) * 30) / 1_000_000;
  return { bytes, usd };
}

/** Width and height from a PNG header, or null when the bytes are not a PNG. */
export function pngSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24 || ![137, 80, 78, 71, 13, 10, 26, 10].every((x, i) => b[i] === x)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The same picture without color, still stored as RGB. Reads 8-bit RGB and RGBA without interlacing, what OpenAI returns. */
export function blackAndWhite(png: Uint8Array): Uint8Array<ArrayBuffer> {
  const size = pngSize(png);
  const channels = png[25] === 2 ? 3 : png[25] === 6 ? 4 : 0;
  if (!size || png[24] !== 8 || !channels || png[28] !== 0) throw Error("unsupported png");
  const { width, height } = size;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  for (let i = 8; i + 12 <= png.length; ) {
    const length = view.getUint32(i);
    if (view.getUint32(i + 4) === 0x49444154) parts.push(png.subarray(i + 8, i + 8 + length));
    i += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw Error("damaged png");
  const out = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1;
    const filter = raw[row - 1];
    for (let x = 0; x < stride; x++) {
      const left = x < channels ? 0 : raw[row + x - channels];
      const up = y === 0 ? 0 : raw[row + x - stride - 1];
      const corner = x < channels || y === 0 ? 0 : raw[row + x - stride - 1 - channels];
      raw[row + x] += filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0;
    }
    const to = y * (width * 3 + 1);
    out[to] = 1; // each byte is stored as the difference from the pixel to its left
    for (let x = 0, before = 0; x < width; x++) {
      const p = row + x * channels;
      const gray = Math.round(0.2126 * raw[p] + 0.7152 * raw[p + 1] + 0.0722 * raw[p + 2]);
      out.fill(gray - before, to + 1 + x * 3, to + 4 + x * 3);
      before = gray;
    }
  }
  const head = Buffer.from(png.subarray(16, 29));
  head[9] = 2;
  return new Uint8Array(Buffer.concat([png.subarray(0, 8), chunk("IHDR", head), chunk("IDAT", deflateSync(out)), chunk("IEND", Buffer.alloc(0))]));
}

function paeth(left: number, up: number, corner: number): number {
  const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const box = Buffer.alloc(body.length + 8);
  box.writeUInt32BE(data.length, 0);
  body.copy(box, 4);
  box.writeUInt32BE(crc32(body), body.length + 4);
  return box;
}

// A 1x1 PNG that stands in for the generated icon in tests.
export const FAKE_PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));

export async function processIcon(env: Env, key: string, job: StoredIcon): Promise<{ state: "ready" | "queued" | "failed"; usd: number; error: string | null }> {
  try {
    // Also covers an eviction between the R2 write and the SQLite commit: the paid icon is there already.
    if (await env.MEDIA.head(mediaKey(job.mediaId))) return { state: "ready", usd: 0, error: null };
    // Any other interrupted run may have been charged. Only the person can start it again.
    if (job.state === "running") return { state: "failed", usd: 0, error: "Tvorba ikony se přerušila. Zkus to znovu." };
    const source = job.source ? await env.MEDIA.get(mediaKey(job.source)) : null;
    if (!source) return { state: "failed", usd: 0, error: "Fotka se nenašla v úložišti. Vyber ji znovu." };
    let result: { bytes: Uint8Array; usd: number };
    let icon = FAKE_PNG;
    if (env.MOG_FAKE_MODELS === "1") {
      await source.body.cancel();
      result = { bytes: FAKE_PNG, usd: 0 };
    } else {
      const image = new Blob([await source.arrayBuffer()], { type: source.httpMetadata?.contentType ?? "image/jpeg" });
      result = await editImage(key, image, { prompt: ICON_PROMPT, size: "1024x1024", quality: "high", output_format: "png", background: "opaque" });
      const size = pngSize(result.bytes);
      if (size?.width !== 1024 || size.height !== 1024) throw Error("invalid icon");
      icon = blackAndWhite(result.bytes);
    }
    // The icon last: its presence means the job is complete.
    await env.MEDIA.put(colorKey(job.mediaId), result.bytes, { httpMetadata: { contentType: "image/png" } });
    await env.MEDIA.put(mediaKey(job.mediaId), icon, { httpMetadata: { contentType: "image/png" } });
    return { state: "ready", usd: result.usd, error: null };
  } catch (e) {
    const retry = e instanceof ImagesError && e.status === 503 && job.attempts < 2;
    console.error("icon", retry ? "deferred" : "failed", e instanceof ImagesError ? e.message : "unavailable");
    return { state: retry ? "queued" : "failed", usd: 0, error: retry ? null : imagesError(e) };
  }
}
