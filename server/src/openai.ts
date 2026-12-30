// One request to OpenAI's Responses API for a lookup or a photo read, when the user has only an OpenAI key. Plain fetch:
// the server needs a single endpoint, so it does without the SDK, like icon.ts.
export type OpenAIContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail: "original" };
export type OpenAICall = { instructions: string; content: OpenAIContent[]; tools?: Record<string, unknown>[]; maxToolCalls?: number; timeoutMs: number };
export type OpenAIReply = { text: string; sources: { title: string; url: string }[]; usd: number };

/** A request that ended without an answer. `usd` is what it spent before failing, for the usage estimate. */
export class OpenAIError extends Error {
  readonly usd: number;
  constructor(message: string, usd = 0) {
    super(message);
    this.usd = usd;
  }
}

export const MODEL = "gpt-6.2-sol";

// List prices in USD for the usage estimate: GPT-6.2 Sol per token, web search per search (10 USD per 1000). Opening a
// page costs nothing beyond its tokens.
const USD = { input: 2e-6, cached: 0.1e-6, output: 10e-6, search: 0.01 };

type Annotation = { type?: string; url?: string; title?: string };
type Part = { type?: string; text?: string; annotations?: Annotation[] };
type Item = { type?: string; action?: { type?: string }; content?: Part[] };
export type OpenAIResponse = {
  status?: string;
  output?: Item[];
  usage?: { input_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens?: number };
};

/** What one response cost at list prices. */
export function openaiPrice(response: OpenAIResponse): number {
  const input = response.usage?.input_tokens ?? 0;
  const cached = Math.min(input, response.usage?.input_tokens_details?.cached_tokens ?? 0);
  const searches = (response.output ?? []).filter((i) => i.type === "web_search_call" && (i.action?.type ?? "search") === "search").length;
  return (input - cached) * USD.input + cached * USD.cached + (response.usage?.output_tokens ?? 0) * USD.output + searches * USD.search;
}

/** The answer's text without the inline links, and the pages it cites, four at most. */
export function openaiAnswer(response: OpenAIResponse): Omit<OpenAIReply, "usd"> & { refused: boolean } {
  const parts = (response.output ?? []).filter((i) => i.type === "message").flatMap((i) => i.content ?? []);
  const sources: OpenAIReply["sources"] = [];
  for (const { type, url: raw, title } of parts.flatMap((p) => p.annotations ?? [])) {
    if (type !== "url_citation" || !raw) continue;
    const url = plain(raw);
    if (!sources.some((s) => s.url === url)) sources.push({ title: title?.trim() || url, url });
  }
  const text = parts.map((p) => (p.type === "output_text" ? (p.text ?? "") : "")).join("");
  return { text: plain(text.replace(/ ?\(\[[^\]]*\]\([^)\s]*\)\)/g, "")).trim(), sources: sources.slice(0, 4), refused: parts.some((p) => p.type === "refusal") };
}

/** Links from web search carry a tracking parameter. */
const plain = (text: string) => text.replace(/\?utm_source=openai&/g, "?").replace(/[?&]utm_source=openai/g, "");

/** A short reason for the coach and the logs. OpenAI's message can quote the request, so only the status goes out. */
function reason(status: number): string {
  if (status === 401) return "OpenAI 401, neplatný klíč";
  if (status === 429) return "OpenAI 429, moc požadavků nebo došel kredit";
  return `OpenAI ${status}`;
}

/** `tag` names the tool in the logs. The request is not stored at OpenAI (`store: false`). */
export async function askOpenAI(apiKey: string, tag: string, call: OpenAICall, signal?: AbortSignal): Promise<OpenAIReply> {
  if (!apiKey) throw new OpenAIError("chybí klíč OPENAI_API_KEY");
  const body = JSON.stringify({
    model: MODEL,
    store: false,
    reasoning: { effort: "medium" },
    max_output_tokens: 16000,
    instructions: call.instructions,
    input: [{ role: "user", content: call.content }],
    ...(call.tools ? { tools: call.tools, max_tool_calls: call.maxToolCalls } : {}),
  });
  // One retry when OpenAI is briefly down. A timeout is not repeated: the person waits for the coach meanwhile.
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    let data: OpenAIResponse & { error?: { code?: string; type?: string; param?: string } | null };
    try {
      const timeout = AbortSignal.timeout(call.timeoutMs);
      res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      data = await res.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof Error && err.name === "TimeoutError") throw new OpenAIError("vypršel čas");
      if (attempt === 0) continue;
      throw new OpenAIError("nepodařilo se spojit s OpenAI");
    }
    if (!res.ok) {
      if (attempt === 0 && res.status >= 500) continue;
      console.error(tag, res.status, JSON.stringify({ code: data.error?.code, type: data.error?.type, param: data.error?.param }));
      throw new OpenAIError(reason(res.status), 0);
    }
    const usd = openaiPrice(data);
    const { refused, ...answer } = openaiAnswer(data);
    if (refused) throw new OpenAIError("model odpověď odmítl", usd);
    if (!answer.text) throw new OpenAIError(data.status === "incomplete" ? "odpověď se nedokončila" : "nepřišla žádná odpověď", usd);
    return { ...answer, usd };
  }
}
