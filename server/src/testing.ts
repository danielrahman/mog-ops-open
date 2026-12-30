// Fake model providers for tests. With MOG_FAKE_MODELS=1 the Durable Object registers these under the real provider
// names, so settings and Pi see "anthropic" and "openai" while no request leaves the process. Tests run in the same
// isolate as the Durable Object and script the responses through this module.
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AVAILABLE } from "./settings";

const models = (provider: "anthropic" | "openai") =>
  (AVAILABLE.find((a) => a.provider === provider)?.models ?? []).map((m) => ({
    id: m.id,
    name: m.label,
    reasoning: true,
    input: ["text", "image"] as ("text" | "image")[],
  }));

export const fakeModels = {
  anthropic: fauxProvider({ provider: "anthropic", models: models("anthropic"), tokensPerSecond: 300, tokenSize: { min: 3, max: 5 } }),
  openai: fauxProvider({ provider: "openai", models: models("openai"), tokensPerSecond: 300, tokenSize: { min: 3, max: 5 } }),
};

/** Shifts the Durable Object's clock in tests. Read only when MOG_FAKE_MODELS is "1". */
export const testClock = { offsetMs: 0 };
