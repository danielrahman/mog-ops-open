// Web lookups for the coach: a restaurant's menu and one dish's composition and portion, or a packaged product's
// nutrition values and pack size. Pi has no hosted web search, so the search_web tool makes one nested request to Claude
// with Anthropic's web search and web fetch tools, or to GPT with OpenAI's web search when only that key is connected,
// and hands the coach a short factual answer with its sources. Only the request the coach writes leaves the server,
// never the diary.
import Anthropic from "@anthropic-ai/sdk";
import type { Provider } from "../../spec/api";
import { askOpenAI, OpenAIError } from "./openai";

export type WebSource = { title: string; url: string };
export type WebAnswer = { text: string; sources: WebSource[]; usd: number };

export interface WebSearcher {
  /** `today` is the Prague date ("14. 12. 2026"), so a daily lunch menu resolves to the right day. */
  search(request: string, today: string, signal?: AbortSignal): Promise<WebAnswer>;
}

/** A lookup that ended without an answer. `usd` is what it spent before failing, for the usage estimate. */
export class WebSearchError extends Error {
  readonly usd: number;
  constructor(message: string, usd = 0) {
    super(message);
    this.usd = usd;
  }
}

const MODEL = "claude-opus-5-5";
const MAX_RESUMES = 3;

// List prices in USD for the usage estimate: Claude Opus 5.5 per token, web search per request (10 USD per 1000).
// Web fetch costs nothing beyond its tokens. A server-side fallback to another model is priced as Opus 5.5 too.
const USD = { input: 4e-6, output: 20e-6, cacheRead: 0.2e-6, cacheWrite: 5e-6, search: 0.01 };

// Search results localized to Prague. The API rejects "CZ" as an unsupported country code (400), so city and time zone only.
const PRAGUE = { type: "approximate", city: "Prague", timezone: "Europe/Prague" } as const;

const PROMPT = `Dohledáváš na webu podklady pro odhad kalorií. Zpráva říká, co zjistit: jídlo z podniku (podnik, pobočka nebo město a jídlo), nebo balený výrobek (značka, název, příchuť a gramáž).

Jídlo z podniku: najdi aktuální menu podniku: jeho web, PDF menu nebo rozvoz (Wolt, Foodora, Bolt Food). U hledaného jídla zjisti přesný název, složení, gramáž nebo velikost porce, přílohu a cenu. Když podnik uvádí kalorie nebo nutriční hodnoty, opiš je. Když gramáž chybí, hledej popis porce u rozvozu nebo v recenzích. Když jídlo na menu není, napiš to a uveď nejpodobnější jídlo z menu.

Balený výrobek: najdi jeho výživové hodnoty na 100 g a gramáž balení na webu výrobce, v e-shopu (Rohlík, Košík, Tesco, Albert, Billa) nebo v databázi potravin (Kalorické tabulky, Open Food Facts). Opiš energii v kcal, bílkoviny, sacharidy, tuky a vlákninu, pokud je zdroj uvádí. Když najdeš jen jinou příchuť nebo gramáž, napiš, ke které hodnoty patří.

Odpověz česky prostým textem bez markdownu, nejvýš 6 krátkých řádků. Uváděj jen to, co jsi na stránkách našel, nic si nedomýšlej. Předposlední řádek začni slovem "Zdroje:" a napiš adresy nejvýš tří stránek, ze kterých údaje máš. Poslední řádek začni slovem "Odhad:" a napiš svůj odhad kcal a bílkovin celé porce nebo jednoho balení jako rozsah. Pomlčku piš jen krátkou "-".`;

/** What one Claude Opus 5.5 response cost at list prices. read_photo uses it too. */
export function price(usage: Anthropic.Beta.Messages.BetaUsage): number {
  return (
    usage.input_tokens * USD.input +
    usage.output_tokens * USD.output +
    (usage.cache_read_input_tokens ?? 0) * USD.cacheRead +
    (usage.cache_creation_input_tokens ?? 0) * USD.cacheWrite +
    (usage.server_tool_use?.web_search_requests ?? 0) * USD.search
  );
}

/** A short reason for the coach and the logs. SDK messages can quote the request, so only the class and status go out. */
export function reason(err: unknown): string {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return "vypršel čas";
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic 401, neplatný klíč";
  if (err instanceof Anthropic.RateLimitError) return "Anthropic 429, moc požadavků";
  if (err instanceof Anthropic.APIConnectionError) return "nepodařilo se spojit s Anthropicem";
  if (err instanceof Anthropic.APIError) return `Anthropic ${err.status ?? "bez stavu"}`;
  return "neznámá chyba";
}

const NOT_ANSWER = new Set(["text", "thinking", "redacted_thinking", "fallback"]);

/**
 * The answer is the text after the last tool block: text before it is the model narrating its searches. Sources are the
 * pages its answer cites, then the pages it fetched, four at most.
 */
export function finalAnswer(content: Anthropic.Beta.Messages.BetaContentBlock[]): { text: string; sources: WebSource[] } {
  let lastTool = -1;
  content.forEach((block, i) => {
    if (!NOT_ANSWER.has(block.type)) lastTool = i;
  });
  const isText = (b: Anthropic.Beta.Messages.BetaContentBlock): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text";
  let blocks = content.slice(lastTool + 1).filter(isText);
  if (blocks.every((b) => b.text.trim() === "")) blocks = content.filter(isText);
  const text = blocks
    .map((b) => b.text)
    .join("")
    .trim();

  const sources: WebSource[] = [];
  const add = (url: string, title: string | null | undefined) => {
    if (!sources.some((s) => s.url === url)) sources.push({ title: title?.trim() || url, url });
  };
  for (const block of blocks) {
    for (const cite of block.citations ?? []) if (cite.type === "web_search_result_location") add(cite.url, cite.title);
  }
  for (const block of content) {
    if (block.type === "web_fetch_tool_result" && block.content.type === "web_fetch_result") add(block.content.url, block.content.content.title);
  }
  return { text, sources: sources.slice(0, 4) };
}

/**
 * What the coach reads: the answer, then the cited pages. With dynamic filtering the answer usually has no citations, so
 * the prompt asks for a "Zdroje:" line; when the answer has one, it stands alone.
 */
export function answerText(answer: WebAnswer): string {
  if (answer.sources.length === 0 || /^Zdroje:/m.test(answer.text)) return answer.text;
  return `${answer.text}\nZdroje: ${answer.sources.map((s) => `${s.title} (${s.url})`).join("; ")}`;
}

export function anthropicSearcher(apiKey: string): WebSearcher {
  return {
    async search(request, today, signal) {
      if (!apiKey) throw new WebSearchError("chybí klíč ANTHROPIC_API_KEY");
      // One retry, 90 s per attempt: the person waits for the coach's answer meanwhile.
      const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 90_000 });
      const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: "user", content: `Dnes je ${today} (Praha).\nCo zjistit: ${request}` }];
      let container: string | undefined;
      let usd = 0;
      for (let resumes = 0; ; resumes++) {
        let response: Anthropic.Beta.Messages.BetaMessage;
        try {
          response = await client.beta.messages.create(
            {
              model: MODEL,
              max_tokens: 16000,
              // On a safety decline the API reruns the request on a fallback model it picks by category.
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              thinking: { type: "adaptive" },
              output_config: { effort: "medium" },
              system: PROMPT,
              tools: [
                { type: "web_search_20260318", name: "web_search", max_uses: 5, user_location: PRAGUE },
                { type: "web_fetch_20260318", name: "web_fetch", max_uses: 3, max_content_tokens: 15_000 },
              ],
              messages,
              // Dynamic filtering runs code in a container; a resumed turn must reuse it.
              ...(container ? { container } : {}),
            },
            { signal },
          );
        } catch (err) {
          if (signal?.aborted) throw err;
          // The API's error body names the bad field; it carries no key. Logs only, the coach gets the short reason.
          if (err instanceof Anthropic.APIError) console.error("search_web", err.status, JSON.stringify(err.error));
          throw new WebSearchError(reason(err), usd);
        }
        usd += price(response.usage);
        container = response.container?.id ?? container;
        if (response.stop_reason === "pause_turn") {
          // The server-side search loop hit its iteration limit: send the turn back unchanged and it continues.
          if (resumes >= MAX_RESUMES) throw new WebSearchError("hledání se nedokončilo", usd);
          messages.push({ role: "assistant", content: response.content });
          continue;
        }
        if (response.stop_reason === "refusal") throw new WebSearchError("model hledání odmítl", usd);
        const answer = finalAnswer(response.content);
        if (!answer.text) throw new WebSearchError("hledání nevrátilo odpověď", usd);
        return { ...answer, usd };
      }
    },
  };
}

export function openaiSearcher(apiKey: string): WebSearcher {
  return {
    async search(request, today, signal) {
      try {
        return await askOpenAI(
          apiKey,
          "search_web",
          {
            instructions: PROMPT,
            content: [{ type: "input_text", text: `Dnes je ${today} (Praha).\nCo zjistit: ${request}` }],
            tools: [{ type: "web_search", user_location: { ...PRAGUE, country: "CZ" } }],
            maxToolCalls: 8, // the same budget as Claude's: 5 searches and 3 opened pages
            timeoutMs: 120_000,
          },
          signal,
        );
      } catch (err) {
        if (err instanceof OpenAIError) throw new WebSearchError(err.message, err.usd);
        throw err;
      }
    },
  };
}

/** Deterministic searcher for tests (MOG_FAKE_MODELS=1): answers from the queue in order and records each request. */
export const fakeSearch: { answers: (WebAnswer | WebSearchError)[]; requests: { request: string; today: string }[] } = { answers: [], requests: [] };

export function fakeSearcher(): WebSearcher {
  return {
    async search(request, today) {
      fakeSearch.requests.push({ request, today });
      const next = fakeSearch.answers.shift();
      if (next === undefined) throw new WebSearchError("testovací odpověď není připravená");
      if (next instanceof WebSearchError) throw next;
      return next;
    },
  };
}

export function searcherFor(provider: Provider, apiKey: string, fake: boolean): WebSearcher {
  if (fake) return fakeSearcher();
  return provider === "anthropic" ? anthropicSearcher(apiKey) : openaiSearcher(apiKey);
}
