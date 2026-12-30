// Reading a photo at full resolution for the coach. The coach's model sees each photo shrunk to fit 1568 px
// (IMAGE_LIMITS in mog.ts: a transcript row holds at most 2 MB), and its provider may shrink it again, so small print
// such as a nutrition table can be unreadable. The read_photo tool sends the stored photo (the app sends at most
// 2048 px) with the coach's question to Claude Opus 5.5, which takes up to 2576 px and 4784 visual tokens without
// shrinking: a 1536x2048 photo arrives whole. With only an OpenAI key it goes to GPT with detail "original", which does
// not shrink it either. The message carries small previews and full quality comes on demand. pi-images cannot crop, so instead of a cut-out going back to the coach, the whole photo goes
// to a model that sees it at native size, and the coach gets text.
import Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../../spec/api";
import { askOpenAI, OpenAIError } from "./openai";
import { price, reason } from "./websearch";

export type PhotoImage = { data: string; mimeType: string };
export type PhotoAnswer = { text: string; usd: number };

export interface PhotoReader {
  read(image: PhotoImage, question: string, signal?: AbortSignal): Promise<PhotoAnswer>;
}

/** A read that ended without an answer. `usd` is what it spent before failing, for the usage estimate. */
export class PhotoReadError extends Error {
  readonly usd: number;
  constructor(message: string, usd = 0) {
    super(message);
    this.usd = usd;
  }
}

const MODEL = "claude-opus-5-5";

const PROMPT = `Čteš fotku v plném rozlišení pro kouče jídla a tréninku. Kouč vidí jen zmenšený náhled a ptá se na detail: výživové hodnoty z obalu, gramáž, účtenku, menu nebo displej stroje.

Piš jen to, co na fotce opravdu je. Čísla opiš přesně i s jednotkami a s tím, k čemu patří (na 100 g, na porci, na balení). Co je useknuté, rozmazané nebo mimo záběr, si nedomýšlej a napiš, že to přečíst nejde. Když si číslicí nejsi jistý, uveď obě možnosti. U výrobku napiš značku, název, příchuť a gramáž, pokud jsou vidět.

Odpověz česky prostým textem bez markdownu, nejvýš 8 krátkých řádků. Pomlčku piš jen krátkou "-".`;

type MediaType = Anthropic.Beta.Messages.BetaBase64ImageSource["media_type"];
const MEDIA_TYPES = new Set<string>(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export function anthropicPhotoReader(apiKey: string): PhotoReader {
  return {
    async read(image, question, signal) {
      if (!apiKey) throw new PhotoReadError("chybí klíč ANTHROPIC_API_KEY");
      if (!MEDIA_TYPES.has(image.mimeType)) throw new PhotoReadError(`formát ${image.mimeType} Claude nepřečte`);
      // One retry, 60 s per attempt: the person waits for the coach's answer meanwhile.
      const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 60_000 });
      let response: Anthropic.Beta.Messages.BetaMessage;
      try {
        response = await client.beta.messages.create(
          {
            model: MODEL,
            max_tokens: 8000,
            // On a safety decline the API reruns the request on a fallback model it picks by category.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            thinking: { type: "adaptive" },
            output_config: { effort: "medium" },
            system: PROMPT,
            messages: [
              {
                role: "user",
                content: [
                  { type: "image", source: { type: "base64", media_type: image.mimeType as MediaType, data: image.data } },
                  { type: "text", text: `Otázka kouče: ${question}` },
                ],
              },
            ],
          },
          { signal },
        );
      } catch (err) {
        if (signal?.aborted) throw err;
        // The API's error body names the bad field; it carries no key. Logs only, the coach gets the short reason.
        if (err instanceof Anthropic.APIError) console.error("read_photo", err.status, JSON.stringify(err.error));
        throw new PhotoReadError(reason(err));
      }
      const usd = price(response.usage);
      if (response.stop_reason === "refusal") throw new PhotoReadError("model čtení odmítl", usd);
      const text = response.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      if (!text) throw new PhotoReadError("čtení nevrátilo odpověď", usd);
      return { text, usd };
    },
  };
}

export function openaiPhotoReader(apiKey: string): PhotoReader {
  return {
    async read(image, question, signal) {
      if (!MEDIA_TYPES.has(image.mimeType)) throw new PhotoReadError(`formát ${image.mimeType} GPT nepřečte`);
      try {
        const { text, usd } = await askOpenAI(
          apiKey,
          "read_photo",
          {
            instructions: PROMPT,
            content: [
              { type: "input_image", image_url: `data:${image.mimeType};base64,${image.data}`, detail: "original" },
              { type: "input_text", text: `Otázka kouče: ${question}` },
            ],
            timeoutMs: 60_000,
          },
          signal,
        );
        return { text, usd };
      } catch (err) {
        if (err instanceof OpenAIError) throw new PhotoReadError(err.message, err.usd);
        throw err;
      }
    },
  };
}

/** Deterministic reader for tests (MOG_FAKE_MODELS=1): answers from the queue in order and records each request. */
export const fakePhotoRead: { answers: (PhotoAnswer | PhotoReadError)[]; requests: { question: string; mimeType: string }[] } = {
  answers: [],
  requests: [],
};

export function fakePhotoReader(): PhotoReader {
  return {
    async read(image, question) {
      fakePhotoRead.requests.push({ question, mimeType: image.mimeType });
      const next = fakePhotoRead.answers.shift();
      if (next === undefined) throw new PhotoReadError("testovací odpověď není připravená");
      if (next instanceof PhotoReadError) throw next;
      return next;
    },
  };
}

export function photoReaderFor(provider: Provider, apiKey: string, fake: boolean): PhotoReader {
  if (fake) return fakePhotoReader();
  return provider === "anthropic" ? anthropicPhotoReader(apiKey) : openaiPhotoReader(apiKey);
}
