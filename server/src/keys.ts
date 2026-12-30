// API keys the person types in the app. They are checked with a free request to their provider, sealed (seal.ts) and
// kept in the Durable Object. A key typed in the app wins over the Worker's secret of the same provider. No route ever
// returns a key, only its last four characters, and nothing here logs one.
import type { Provider } from "../../spec/api";
import type { KeyState } from "../../spec/setup";
import { seal, unseal, type Sealed } from "./seal";
import { getKv } from "./store";

const INFO = "provider-key-v1";
export const PROVIDERS: Provider[] = ["anthropic", "openai"];
export const LABEL: Record<Provider, string> = { anthropic: "Anthropic", openai: "OpenAI" };
export const keySlot = (provider: Provider) => `key:${provider}`;
const SHAPE: Record<Provider, RegExp> = { anthropic: /^sk-ant-[A-Za-z0-9_-]{20,300}$/, openai: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/ };

export type StoredKey = Sealed & { last4: string };

const secretOf = (env: Env, provider: Provider): string => (provider === "anthropic" ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY) ?? "";

export function keyState(sql: SqlStorage, env: Env, provider: Provider): KeyState {
  const stored = getKv<StoredKey | null>(sql, keySlot(provider));
  if (stored) return { provider, source: "app", last4: stored.last4 };
  return { provider, source: secretOf(env, provider) ? "server" : null, last4: "" };
}

export const hasKey = (sql: SqlStorage, env: Env, provider: Provider): boolean => keyState(sql, env, provider).source !== null;

/** The key to use now; empty when there is none, or when MOG_TOKEN changed since it was typed. */
export async function apiKey(sql: SqlStorage, env: Env, provider: Provider): Promise<string> {
  const stored = getKv<StoredKey | null>(sql, keySlot(provider));
  if (!stored) return secretOf(env, provider);
  return (await unseal<string>(stored, env.MOG_TOKEN, INFO, keySlot(provider))) ?? "";
}

export async function sealKey(value: string, token: string, provider: Provider): Promise<StoredKey> {
  return { ...(await seal(value, token, INFO, keySlot(provider))), last4: value.slice(-4) };
}

/** Looks at the key's shape, then asks its provider for the list of models, which costs nothing. Czech error or null. */
export async function checkKey(provider: Provider, value: string, request: typeof fetch = fetch): Promise<string | null> {
  if (!SHAPE[provider].test(value)) {
    const other = provider === "openai" && value.startsWith("sk-ant-") ? " Tohle vypadá na klíč Anthropic." : "";
    return `Tohle nevypadá jako klíč ${LABEL[provider]}. Začíná na ${provider === "anthropic" ? "sk-ant-" : "sk-"}.${other}`;
  }
  let res: Response;
  try {
    res =
      provider === "anthropic"
        ? await request("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": value, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(15_000) })
        : await request("https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${value}` }, signal: AbortSignal.timeout(15_000) });
    await res.body?.cancel();
  } catch {
    return `${LABEL[provider]} teď neodpovídá. Zkus to za chvíli.`;
  }
  if (res.ok) return null;
  if (res.status === 401) return `${LABEL[provider]} tenhle klíč nezná. Zkontroluj, že je zkopírovaný celý a není zrušený.`;
  if (res.status === 403) return `Klíč ${LABEL[provider]} nemá oprávnění číst modely. Vytvoř klíč se všemi oprávněními.`;
  return `${LABEL[provider]} klíč neověřil (chyba ${res.status}). Zkus to za chvíli.`;
}
