// Model roles, speech-to-text choice and reminder settings: defaults, validation and the PATCH merge.
import type { ModelChoice, Provider, Settings, SettingsPatch } from "../../spec/api";
import { MAX_REMINDERS_PER_DAY } from "../../spec/game";
import { isRecord } from "./util";

export const MODEL_ROLES = ["chat", "photo", "weekly"] as const;
export type Role = (typeof MODEL_ROLES)[number];
export type SttProvider = "openai" | "workers-ai";

export interface StoredSettings {
  roles: Record<Role, ModelChoice>;
  stt: { provider: SttProvider; model: string };
  reminders: { enabled: boolean; maxPerDay: number };
}

// Defaults: the "best overall" picks of a Czech food and gym benchmark (December 2026), all switchable in PATCH /v1/settings.
// Chat: GPT-6.1 Terra without reasoning, with priority processing (`fast`). Photos: GPT-6.2 Sol, effort low.
// Weekly review: Claude Opus 5.5, effort high. Speech-to-text: gpt-transcribe with a Czech vocabulary prompt.
export const DEFAULT_SETTINGS: StoredSettings = {
  roles: {
    chat: { provider: "openai", model: "gpt-6.1-terra", fast: true },
    photo: { provider: "openai", model: "gpt-6.2-sol", effort: "low" },
    weekly: { provider: "anthropic", model: "claude-opus-5-5", effort: "high" },
  },
  stt: { provider: "openai", model: "gpt-transcribe" },
  reminders: { enabled: true, maxPerDay: MAX_REMINDERS_PER_DAY },
};

/** What a role runs on when only this provider has a key. */
const ONLY: Record<Provider, StoredSettings["roles"]> = {
  openai: {
    chat: DEFAULT_SETTINGS.roles.chat,
    photo: DEFAULT_SETTINGS.roles.photo,
    weekly: { provider: "openai", model: "gpt-6.2-sol", effort: "high" },
  },
  anthropic: {
    chat: { provider: "anthropic", model: "claude-opus-5-5", effort: "low" },
    photo: { provider: "anthropic", model: "claude-opus-5-5", effort: "medium" },
    weekly: DEFAULT_SETTINGS.roles.weekly,
  },
};

/** The stored roles, with a role moved to the other provider when its own has no key and the other one does. */
export function rolesInUse(roles: StoredSettings["roles"], connected: (p: Provider) => boolean): StoredSettings["roles"] {
  const pick = (role: Role): ModelChoice => {
    const other: Provider = roles[role].provider === "openai" ? "anthropic" : "openai";
    return connected(roles[role].provider) || !connected(other) ? roles[role] : ONLY[other][role];
  };
  return { chat: pick("chat"), photo: pick("photo"), weekly: pick("weekly") };
}

export const AVAILABLE: Settings["available"] = [
  {
    provider: "anthropic",
    models: [
      { id: "claude-fable-5-2", label: "Fable 5.2" },
      { id: "claude-opus-5-6", label: "Opus 5.6" },
      { id: "claude-opus-5-5", label: "Opus 5.5" },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
      { id: "claude-haiku-5-5", label: "Haiku 5.5" },
    ],
  },
  {
    provider: "openai",
    models: [
      { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
      { id: "gpt-6-luna", label: "GPT-6 Luna" },
    ],
  },
];

export const STT_MODELS: Record<SttProvider, string[]> = {
  openai: ["gpt-transcribe", "gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"],
  "workers-ai": ["@cf/openai/whisper-large-v3-turbo", "@cf/openai/whisper"],
};

/** Approximate list prices in USD per audio minute, for the usage estimate only. */
export const STT_USD_PER_MINUTE: Record<string, number> = {
  "gpt-transcribe": 0.0045,
  "gpt-4o-transcribe": 0.006,
  "gpt-4o-mini-transcribe": 0.003,
  "whisper-1": 0.006,
};

const EFFORTS = ["low", "medium", "high"] as const;

/** OpenAI models whose reasoning can be switched off ("none"); Pi's thinking level "off" maps to it. */
const NO_REASONING = new Set(["gpt-6.1-terra", "gpt-6-luna"]);

/**
 * Pi thinking level for a role. Without an explicit effort, chat on Terra or Luna runs without reasoning (the benchmark's
 * best setting); everything else gets the role default. Never "off" for Claude: Claude 5.5 and 5.6 models reject disabled thinking.
 */
export function thinkingLevel(choice: ModelChoice, role: Role): "off" | "low" | "medium" | "high" {
  if (choice.effort) return choice.effort;
  if (role === "chat" && choice.provider === "openai" && NO_REASONING.has(choice.model)) return "off";
  return role === "weekly" ? "high" : role === "photo" ? "medium" : "low";
}

/**
 * `fast` means Claude fast mode (Opus 5.5, Fable 5.2) or OpenAI priority processing ("Fast" in OpenAI's price list).
 * Opus 5.6 has no fast mode on the Claude API (docs of 28. 12. 2026), only on Google Cloud.
 */
export function supportsFast(choice: Pick<ModelChoice, "provider" | "model">): boolean {
  return choice.provider === "openai" || choice.model === "claude-opus-5-5" || choice.model === "claude-fable-5-2";
}

function isProvider(v: unknown): v is Provider {
  return v === "anthropic" || v === "openai";
}

function validChoice(value: unknown): ModelChoice | string {
  if (!isRecord(value)) return "Model musí být objekt s provider a model.";
  if (!isProvider(value.provider)) return "Neznámý poskytovatel modelu.";
  const list = AVAILABLE.find((a) => a.provider === value.provider)?.models ?? [];
  if (typeof value.model !== "string" || !list.some((m) => m.id === value.model)) return `Model ${String(value.model)} není v nabídce.`;
  if (value.effort !== undefined && !EFFORTS.includes(value.effort as (typeof EFFORTS)[number])) return "Effort musí být low, medium nebo high.";
  if (value.fast !== undefined && typeof value.fast !== "boolean") return "Fast musí být true nebo false.";
  if (value.fast === true && !supportsFast({ provider: value.provider, model: value.model })) return "Rychlý režim má jen Opus 5.5, Fable 5.2 a modely OpenAI.";
  const choice: ModelChoice = { provider: value.provider, model: value.model };
  if (value.effort !== undefined) choice.effort = value.effort as ModelChoice["effort"];
  if (value.fast !== undefined) choice.fast = value.fast as boolean;
  return choice;
}

/**
 * Applies a SettingsPatch. Roles may be patched one at a time. `stt` is accepted as an extension of the contract
 * (CONTRACT-NOTES.md). Returns the new settings or a Czech error.
 */
export function applySettingsPatch(current: StoredSettings, patch: unknown): StoredSettings | string {
  if (!isRecord(patch)) return "Tělo požadavku musí být objekt.";
  const next: StoredSettings = structuredClone(current);
  const body = patch as SettingsPatch & { stt?: unknown };
  if (body.roles !== undefined) {
    if (!isRecord(body.roles)) return "roles musí být objekt.";
    for (const [role, value] of Object.entries(body.roles)) {
      if (role !== "chat" && role !== "photo" && role !== "weekly") return `Neznámá role ${role}.`;
      const choice = validChoice(value);
      if (typeof choice === "string") return choice;
      next.roles[role] = choice;
    }
  }
  if (body.reminders !== undefined) {
    if (!isRecord(body.reminders)) return "reminders musí být objekt.";
    const r = body.reminders as Record<string, unknown>;
    if (r.enabled !== undefined) {
      if (typeof r.enabled !== "boolean") return "reminders.enabled musí být true nebo false.";
      next.reminders.enabled = r.enabled;
    }
    if (r.maxPerDay !== undefined) {
      if (typeof r.maxPerDay !== "number" || !Number.isInteger(r.maxPerDay) || r.maxPerDay < 0 || r.maxPerDay > MAX_REMINDERS_PER_DAY) {
        return `reminders.maxPerDay musí být celé číslo 0-${MAX_REMINDERS_PER_DAY}.`;
      }
      next.reminders.maxPerDay = r.maxPerDay;
    }
  }
  if (body.stt !== undefined) {
    if (!isRecord(body.stt)) return "stt musí být objekt.";
    const provider = body.stt.provider;
    if (provider !== "openai" && provider !== "workers-ai") return "stt.provider musí být openai nebo workers-ai.";
    const model = body.stt.model ?? STT_MODELS[provider][0];
    if (typeof model !== "string" || !STT_MODELS[provider].includes(model)) return `Model přepisu ${String(model)} není v nabídce.`;
    next.stt = { provider, model };
  }
  for (const key of Object.keys(patch)) {
    if (key !== "roles" && key !== "reminders" && key !== "stt") return `Pole ${key} nejde měnit.`;
  }
  return next;
}
