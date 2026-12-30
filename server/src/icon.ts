// The "mog icon": the person's own portrait turned into an app icon by OpenAI's image model, on their own key.
// The uploaded photo is deleted as soon as the icon exists (or the job fails for good); the icon then serves as the
// reference for exercise pictures with the person's likeness (exercise-photos.ts).
import type { IconState, IconStyle } from "../../spec/setup";
import { getKv, setKv } from "./store";
import { mediaKey } from "./util";

export const IMAGE_MODEL = "gpt-image-2.6-sunburst";
export const ICON_KEY = "icon";
export const STYLES: IconStyle[] = ["studio", "comic", "clay"];
const RUN_MS = 240_000;

/** `source` is the uploaded portrait, `previous` a finished icon that stays in use until the new one is ready. */
export interface StoredIcon {
  state: "queued" | "running" | "ready" | "failed";
  at: number; // queued: when; running: the crash-recovery deadline
  attempts: number;
  style: IconStyle;
  mediaId: string;
  source: string | null;
  previous: string | null;
  error: string | null;
  photos: boolean;
}

export const storedIcon = (sql: SqlStorage): StoredIcon | null => getKv<StoredIcon | null>(sql, ICON_KEY) ?? null;

export function iconState(sql: SqlStorage): IconState {
  const icon = storedIcon(sql);
  if (!icon) return { state: "none", mediaId: null, style: "studio", error: null, photos: false };
  return { state: icon.state, mediaId: icon.state === "ready" ? icon.mediaId : icon.previous, style: icon.style, error: icon.error, photos: icon.photos };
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

const LOOK: Record<IconStyle, string> = {
  studio: "Photorealistic studio portrait with crisp rim light and a deep violet to black gradient background.",
  comic: "Bold graphic-novel illustration with clean ink lines, flat cel shading and a vivid violet background.",
  clay: "Polished 3D character render with soft clay-like materials, big soft shadows and a plain violet background.",
};

export function iconPrompt(style: IconStyle): string {
  return [
    "Create a square app icon from this portrait of an adult.",
    "Keep the person clearly recognizable: same face shape, eyes, nose, skin tone, age, hair, facial hair, glasses and head covering if they have them. Do not change ethnicity, gender expression or apparent age.",
    "Give them a calm, confident, composed look: chin level, direct gaze, relaxed jaw, a plain dark athletic crew-neck T-shirt.",
    LOOK[style],
    "Head and shoulders, centered, the face filling about two thirds of the height, the whole head and hair inside the frame with even space around it.",
    "One person only. No text, letters, logos, borders, rounded corners, hands or props. Fully opaque edge to edge.",
  ].join(" ");
}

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
    if (env.MOG_FAKE_MODELS === "1") {
      await source.body.cancel();
      result = { bytes: FAKE_PNG, usd: 0 };
    } else {
      const image = new Blob([await source.arrayBuffer()], { type: source.httpMetadata?.contentType ?? "image/jpeg" });
      result = await editImage(key, image, { prompt: iconPrompt(job.style), size: "1024x1024", quality: "high", output_format: "png", background: "opaque" });
      const size = pngSize(result.bytes);
      if (size?.width !== 1024 || size.height !== 1024) throw Error("invalid icon");
    }
    await env.MEDIA.put(mediaKey(job.mediaId), result.bytes, { httpMetadata: { contentType: "image/png" } });
    return { state: "ready", usd: result.usd, error: null };
  } catch (e) {
    const retry = e instanceof ImagesError && e.status === 503 && job.attempts < 2;
    console.error("icon", retry ? "deferred" : "failed", e instanceof ImagesError ? e.message : "unavailable");
    return { state: retry ? "queued" : "failed", usd: 0, error: retry ? null : imagesError(e) };
  }
}
