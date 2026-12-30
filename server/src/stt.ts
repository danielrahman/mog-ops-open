// Speech-to-text for Czech voice messages. Pluggable: OpenAI transcription (default) or Workers AI Whisper.
import { EXERCISES } from "./plan";
import type { SttProvider } from "./settings";

export interface Transcriber {
  transcribe(audio: Uint8Array, contentType: string, durationMs: number | undefined): Promise<string>;
}

export class SttError extends Error {}

// Prompt for OpenAI transcription. A benchmark of December 2026 measured that a vocabulary prompt cuts gpt-transcribe's WER from
// 8 % to 3 % (clean) and 27 % to 10 % (fast speech with noise). Its generic word list garbled this app's own test sentence
// ("Klatka", or "Shyb más" for "Šikmá s"), while the plan's exercise names plus usual foods got it right 3 of 3 times.
// Dishes and exercises only; no personal data.
const GYM_WORDS = ["kladka", "šikmá", "jednoručky", "na doraz", "RIR"];
const FOOD_WORDS = ["Birell", "kotleta", "cappelletti", "skyr", "tvaroh", "cottage", "protein", "burger", "poke", "svíčková"];
// People name the exercises in Czech, so the vocabulary keeps the plan's Czech names (the measured prompt) even though
// the app shows English ones.
const PLAN_WORDS = EXERCISES.filter((e) => !e.extra).map((e) => e.cs);
export const PROMPT = `Hlasová poznámka do deníku jídla a tréninku. Čísla piš číslicemi. Slova: ${[...PLAN_WORDS, ...GYM_WORDS, ...FOOD_WORDS].join(", ")}.`;

const EXTENSION: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
};

export function openAiTranscriber(apiKey: string, model: string): Transcriber {
  return {
    async transcribe(audio, contentType) {
      if (!apiKey) throw new SttError("Chybí klíč OPENAI_API_KEY pro přepis hlasu.");
      const form = new FormData();
      const ext = EXTENSION[contentType] ?? "m4a";
      form.append("file", new File([audio], `hlasovka.${ext}`, { type: contentType }));
      form.append("model", model);
      form.append("language", "cs");
      form.append("response_format", "json");
      form.append("prompt", PROMPT);
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
      });
      if (!res.ok) {
        // The body may echo request details; keep only the status.
        await res.body?.cancel();
        throw new SttError(`Přepis selhal (OpenAI ${res.status}).`);
      }
      const data = (await res.json()) as { text?: unknown };
      if (typeof data.text !== "string") throw new SttError("Přepis nevrátil text.");
      return data.text.trim();
    },
  };
}

export function workersAiTranscriber(ai: Ai | undefined, model: string): Transcriber {
  return {
    async transcribe(audio) {
      if (!ai) throw new SttError("Workers AI není zapnuté (chybí binding AI, viz docs/server.md).");
      let binary = "";
      for (let i = 0; i < audio.length; i += 0x8000) binary += String.fromCharCode(...audio.subarray(i, i + 0x8000));
      const input = { audio: btoa(binary), language: "cs", initial_prompt: PROMPT };
      const out = (await ai.run(model as Parameters<Ai["run"]>[0], input as never)) as { text?: unknown };
      if (typeof out?.text !== "string") throw new SttError("Workers AI nevrátilo text.");
      return out.text.trim();
    },
  };
}

/** Deterministic transcriber for tests (MOG_FAKE_MODELS=1): returns the queued transcripts in order. */
export const fakeTranscripts: string[] = [];

export function fakeTranscriber(): Transcriber {
  return {
    async transcribe() {
      const next = fakeTranscripts.shift();
      if (next === undefined) throw new SttError("Testovací přepis není připravený.");
      return next;
    },
  };
}

export function transcriberFor(provider: SttProvider, model: string, env: { OPENAI_API_KEY?: string; AI?: Ai }, fake: boolean): Transcriber {
  if (fake) return fakeTranscriber();
  return provider === "workers-ai" ? workersAiTranscriber(env.AI, model) : openAiTranscriber(env.OPENAI_API_KEY ?? "", model);
}
