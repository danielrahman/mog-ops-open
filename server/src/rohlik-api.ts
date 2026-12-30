// Rohlík CZ OAuth and read-only MCP. There is deliberately no general tool proxy or user-supplied URL.
import { fields, productLabel, projectOrders, validDate, type Delivery } from "./rohlik-data";

const identity = "https://identity.rohlik.cz";
const resource = "https://mcp.rohlik.cz/mcp";
export function loopback(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("invalid port");
  return "http://127.0.0.1:" + port + "/oauth/callback";
}
const context = "Doporučit jídlo podle doručených potravin a údajů na obalu.";
const protocol = "2025-06-18";
// The shop's resource metadata lists openid, email and roles. A token without email is refused as invalid_token.
const scopes = "openid email offline_access roles";
type ReadTool = "fetch_orders" | "get_product_details" | "get_products_composition_batch";
type Data = Record<string, unknown>;
export type Client = { id: string; secret?: string; method: "client_secret_post" | "client_secret_basic" | "none"; expires?: number };
export type Credentials = { client: Client; access: string; refresh?: string; expires: number };
export type Pending = { client: Client; state: string; verifier: string; expires: number; redirect: string };
export class SignInRequired extends Error {}
/** The rights an access token carries: audience, scopes and claim names. Never its values about the person. */
export function rights(access: string): string {
  try {
    const part = access.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    const claims = fields(JSON.parse(atob(part)));
    return `aud=${JSON.stringify(claims.aud ?? null)} scope=${JSON.stringify(claims.scope ?? claims.scp ?? null)} claims=${Object.keys(claims).join(",")}`.slice(0, 400);
  } catch {
    return "opaque token";
  }
}
/** What refused us, without any token or address: "token 400 invalid_grant", "initialize 403 cf-challenge". */
async function refusal(step: string, response: Response) {
  const challenge = response.headers.get("www-authenticate") ?? "";
  const named = /error="([\w.-]{1,60})"/.exec(challenge)?.[1];
  const described = /error_description="([^"]{1,120})"/.exec(challenge)?.[1];
  const body = fields(await response.json().catch(() => ({})));
  const code = named ?? (typeof body.error === "string" ? body.error.slice(0, 60) : "");
  const about = described ?? (typeof body.error_description === "string" ? body.error_description.slice(0, 120) : "");
  const mitigated = response.headers.get("cf-mitigated");
  return [step, response.status, code, about, mitigated && "cf-" + mitigated].filter(Boolean).join(" ");
}
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function random() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}
const encode = new TextEncoder();
const postJson = (data: Data) => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

function form(client: Client, params: Record<string, string>) {
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded" });
  const body = new URLSearchParams(params);
  if (client.method === "client_secret_basic") {
    headers.set("authorization", "Basic " + btoa(encodeURIComponent(client.id) + ":" + encodeURIComponent(client.secret!)));
  } else {
    body.set("client_id", client.id);
    if (client.method === "client_secret_post") body.set("client_secret", client.secret!);
  }
  return { headers, body };
}

export class RohlikApi {
  constructor(private readonly request: Transport = (url, init) => fetch(url, init)) {}

  private post(url: string, init: RequestInit, timeout = 8000) {
    // workerd may not support redirect:"error". All callers reject non-2xx results.
    return this.request(url, { ...init, method: "POST", redirect: "manual", signal: AbortSignal.timeout(timeout) });
  }

  async authorize(now: number, port: number, registered?: unknown) {
    const redirect = loopback(port);
    let data = fields(registered);
    if (!registered) {
      const response = await this.post(
        identity + "/connect/register",
        postJson({
          client_name: "MOG OPS",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "client_secret_post",
          scope: scopes,
        }),
      );
      if (!response.ok) throw Error("registration");
      data = fields(await response.json());
    }
    const method = data.token_endpoint_auth_method;
    if (
      (method !== "client_secret_basic" && method !== "client_secret_post" && method !== "none") ||
      typeof data.client_id !== "string" ||
      !data.client_id ||
      !Array.isArray(data.redirect_uris) ||
      !data.redirect_uris.includes(redirect) ||
      (method !== "none" && (typeof data.client_secret !== "string" || !data.client_secret))
    )
      throw Error("registration");
    const expires =
      typeof data.client_secret_expires_at === "number" && data.client_secret_expires_at > 0
        ? data.client_secret_expires_at * 1000
        : undefined;
    const client: Client = { id: data.client_id, method, secret: method === "none" ? undefined : String(data.client_secret), expires };
    const verifier = random(),
      state = random();
    const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(verifier))));
    const params = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirect,
      response_type: "code",
      scope: scopes,
      resource,
      prompt: "consent",
      code_challenge_method: "S256",
      code_challenge: challenge,
      state,
      nonce: random(),
    });
    const pending: Pending = { client, verifier, state, redirect, expires: now + 15 * 60_000 };
    return { link: identity + "/oauth2/authorize?" + params.toString(), pending };
  }

  async credentials(source: Pending | Credentials, now: number, code?: string): Promise<Credentials> {
    const { client } = source;
    const grant: Record<string, string> =
      "verifier" in source
        ? { grant_type: "authorization_code", code: code!, code_verifier: source.verifier, redirect_uri: source.redirect, resource }
        : { grant_type: "refresh_token", refresh_token: source.refresh!, resource };
    if (!grant.code && !grant.refresh_token) throw new SignInRequired();
    const result = await this.post(identity + "/oauth2/token", form(client, grant));
    if (result.status === 400 || result.status === 401) throw new SignInRequired(await refusal(code ? "code" : "refresh", result));
    if (!result.ok) throw Error(await refusal("oauth", result));
    const data = fields(await result.json());
    const expires = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 900;
    if (
      typeof data.access_token !== "string" ||
      !data.access_token ||
      (data.token_type && String(data.token_type).toLowerCase() !== "bearer")
    )
      throw new SignInRequired();
    return {
      client,
      access: data.access_token,
      expires: now + expires * 1000,
      refresh:
        typeof data.refresh_token === "string" && data.refresh_token
          ? data.refresh_token
          : "refresh" in source
            ? source.refresh
            : undefined,
    };
  }

  async revoke(auth: Credentials) {
    const result = await this.post(
      identity + "/oauth2/revoke",
      form(auth.client, {
        token: auth.refresh || auth.access,
        token_type_hint: auth.refresh ? "refresh_token" : "access_token",
      }),
    );
    return result.ok;
  }

  async session(access: string) {
    const headers = new Headers({
      authorization: "Bearer " + access,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "user-agent": "MOG-OPS/1.0",
    });
    let sequence = 0;
    const rpc = async (method: string, params?: Data) => {
      const id = method === "notifications/initialized" ? undefined : ++sequence;
      const response = await this.post(
        resource,
        { headers: new Headers(headers), body: JSON.stringify({ jsonrpc: "2.0", method, id, params }) },
        12000,
      );
      if (response.status === 401 || response.status === 403) {
        const reason = await refusal(method, response);
        // Bot protection in front of the shop is not a lost consent: a new sign-in would not help.
        if (response.headers.get("cf-mitigated") || response.headers.get("content-type")?.includes("text/html")) throw Error(reason);
        throw new SignInRequired(reason);
      }
      if (!response.ok) throw Error(await refusal(method, response));
      if (method === "initialize") {
        const session = response.headers.get("mcp-session-id");
        if (session) headers.set("mcp-session-id", session);
      }
      if (!id) {
        await response.body?.cancel();
        return {};
      }
      const result = await readResult(response, id);
      if (result.isError) throw Error("tool");
      return result;
    };
    const init = await rpc("initialize", {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: "MOG OPS", version: "1.0" },
    });
    if (typeof init.protocolVersion !== "string" || !/^\d{4}-\d\d-\d\d$/.test(init.protocolVersion)) throw Error("protocol");
    headers.set("mcp-protocol-version", init.protocolVersion);
    await rpc("notifications/initialized");
    return async (name: ReadTool, args: Data) => {
      const result = await rpc("tools/call", { name, arguments: { ...args, context } });
      let raw: unknown = result.structuredContent;
      if (!raw && Array.isArray(result.content)) {
        const block = result.content.map(fields).find((c) => c.type === "text" && typeof c.text === "string");
        if (block) raw = JSON.parse(String(block.text));
      }
      const root = fields(fields(raw).result ?? raw);
      if (root.error_code || root.error) throw Error("tool");
      return fields(root.data ?? root);
    };
  }
}

// Streamable HTTP can return JSON or keep the SSE stream open after the matching result.
async function readResult(response: Response, id: number) {
  const result = (event: Data) => {
    if (event.id !== id || event.error || !event.result) throw Error("rpc");
    return fields(event.result);
  };
  if (!response.headers.get("content-type")?.includes("text/event-stream")) return result(fields(await response.json()));
  const reader = response.body!.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      bytes += value?.length ?? 0;
      if (bytes > 8 * 1024 * 1024) throw Error("size");
      buffer += done ? "\n\n" : decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop()!;
      for (const part of parts) {
        const json = part
          .split(/\r?\n/)
          .filter((s) => s.startsWith("data:"))
          .map((s) => s.slice(5).trimStart())
          .join("\n");
        if (!json) continue;
        const event = fields(JSON.parse(json));
        if (event.id === id) return result(event);
      }
      if (done) throw Error("rpc");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Read = Awaited<ReturnType<RohlikApi["session"]>>;
export async function fetchDeliveries(read: Read, since: string | null) {
  const collected = new Map<string, Delivery>();
  async function page(args: Data) {
    const result = await read("fetch_orders", { order_type: "delivered", ...args });
    if (!Array.isArray(result.orders)) throw Error("orders");
    const orders = await projectOrders(result.orders);
    if (orders.length !== result.orders.length) throw Error("incomplete");
    for (const order of orders) collected.set(order.key, order);
    return { next: String(result.message).match(/date_to=(\d{4}-\d\d-\d\d)/)?.[1], orders };
  }
  // The range endpoint excludes today's deliveries. Always get the unbounded newest page first.
  const current = await page({ limit: 15 });
  let before = current.orders.map((o) => o.date).sort()[0];
  for (let i = 0; since && current.orders.length === 15 && before > since; i++) {
    if (i >= 10) throw Error("gap");
    const { next } = await page({ date_from: since, date_to: before });
    if (!next) break;
    if (!validDate(next) || next >= before) throw Error("cursor");
    before = next;
  }
  return [...collected.values()];
}

export async function enrich(read: Read, orders: Delivery[], needed: Set<number>) {
  const ids = [...needed];
  // Bound requests, not purchases. We can retain a delivery even when product facts are unavailable.
  const retry = new Set(ids);
  for (let i = 0; i < Math.min(100, ids.length); i += 10) {
    const product_ids = ids.slice(i, i + 10);
    const [details, nutrition] = await Promise.allSettled([
      read("get_product_details", { product_ids, include_description: true }),
      read("get_products_composition_batch", { product_ids }),
    ]);
    if (details.status === "fulfilled" && nutrition.status === "fulfilled") {
      for (const id of product_ids) retry.delete(id);
    }
    for (const delivery of orders)
      for (const item of delivery.items) {
        if (!product_ids.includes(item.sku)) continue;
        const product = fields(details.status === "fulfilled" ? details.value[item.sku] : undefined);
        const values = nutrition.status === "fulfilled" ? nutrition.value[item.sku] : undefined;
        item.label = productLabel(product.productId === item.sku ? product.description : undefined, values, item.sku);
      }
    if (details.status === "rejected" && nutrition.status === "rejected") break;
  }
  return [...retry];
}
