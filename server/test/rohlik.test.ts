import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { readPantry } from "../src/pantry";
import { Rohlik } from "../src/rohlik";
import { loopback, fetchDeliveries, RohlikApi, type Transport } from "../src/rohlik-api";
import { api } from "./helpers";

const port = 53120,
  callback = loopback(port);
const date = "2026-12-21";
function order(minute: number) {
  return {
    orderTime: date + "T07:" + String(minute).padStart(2, "0") + ":00.000+0100",
    state: "DELIVERED",
    itemsCount: 1,
    deliverySlot: { timeRange: date + " 12:00-13:00" },
    address: "DONOTSTORE",
    phone: "DONOTSTORE",
    items: [{ id: 555555, name: "Bílý jogurt", quantity: 2, textualAmount: "140 g", price: "DONOTSTORE" }],
  };
}

function fake() {
  const calls: string[] = [];
  let verifications = 0;
  let time = Date.parse(date + "T14:00:00+01:00");
  const mode = { unavailable: false, expired: false, labelsFail: false };
  const fetch: Transport = async (target, init) => {
    expect(init.redirect).toBe("manual");
    const headers = new Headers(init.headers);
    if (target === "https://identity.rohlik.cz/connect/register") {
      const body = JSON.parse(String(init.body));
      expect(body.redirect_uris).toEqual([callback]);
      return Response.json({
        redirect_uris: [callback],
        client_id: "test",
        client_secret: "private-secret",
        token_endpoint_auth_method: "client_secret_basic",
      });
    }
    if (target === "https://identity.rohlik.cz/oauth2/token") {
      verifications++;
      const form = new URLSearchParams(String(init.body));
      if (form.get("grant_type") === "authorization_code") {
        expect(form.get("code")).toBe("example-code");
        expect(form.get("code_verifier")).toHaveLength(43);
      } else {
        expect(form.get("refresh_token")).toBe("private-refresh-" + (verifications - 1));
        if (mode.expired) return new Response(null, { status: 400 });
      }
      expect(headers.get("authorization")).toBe("Basic " + btoa("test:private-secret"));
      return Response.json({
        access_token: "private-access-" + verifications,
        refresh_token: "private-refresh-" + verifications,
        expires_in: 600,
      });
    }
    if (target === "https://identity.rohlik.cz/oauth2/revoke") {
      expect(String(init.body)).toContain("token=private-refresh-");
      return new Response(null, { status: 200 });
    }
    expect(target).toBe("https://mcp.rohlik.cz/mcp");
    expect(headers.get("authorization")).toBe("Bearer private-access-" + verifications);
    const { id, method, params } = JSON.parse(String(init.body));
    if (method === "initialize")
      return Response.json(
        { jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } },
        { headers: { "mcp-session-id": "session" } },
      );
    expect(headers.get("mcp-session-id")).toBe("session");
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    expect(method).toBe("tools/call");
    calls.push(params.name);
    expect(["fetch_orders", "get_product_details", "get_products_composition_batch"]).toContain(params.name);
    if (params.name === "fetch_orders") {
      if (mode.unavailable) return new Response("private-down", { status: 503 });
      expect(params.arguments).toMatchObject({ order_type: "delivered", limit: 15 });
      const result = { structuredContent: { result: { orders: [order(1)] } } };
      const event = JSON.stringify({ jsonrpc: "2.0", id, result });
      return new Response(":comment\r\n\r\nevent: message\r\ndata: " + event + "\r\n\r\n", {
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    }
    expect(params.arguments.product_ids).toEqual([555555]);
    if (mode.labelsFail && params.name === "get_product_details") return new Response(null, { status: 500 });
    const details = {
      555555: {
        productId: 555555,
        description: "Skladování Skladujte při teplotě 2–6 °C. Po otevření spotřebujte do 3 dnů. Výrobce DONOTSTORE.",
      },
    };
    const values = {
      energyKCal: { amount: 52, unit: "kCal" },
      protein: { amount: 5, unit: "g" },
      carbohydrates: { amount: 8, unit: "g" },
      fats: { amount: 0, unit: "g" },
    };
    const nutrition = { 555555: { productId: 555555, nutritionalValues: [{ portion: "100 g", values }] } };
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(params.name === "get_product_details" ? { result: details } : nutrition) }],
      },
    });
  };
  return {
    api: new RohlikApi(fetch),
    mode,
    calls,
    now: () => time,
    advance: (minutes: number) => {
      time += minutes * 60_000;
    },
    verifications: () => verifications,
  };
}

function isolated(check: (service: Rohlik, server: ReturnType<typeof fake>, sql: SqlStorage) => Promise<void>) {
  return runInDurableObject(env.MOG.getByName(crypto.randomUUID()), async (_, state) => {
    const sql = state.storage.sql,
      server = fake();
    const service = new Rohlik(
      { sql, token: "test", now: server.now, write: async (fn) => fn(), changed: () => {}, notify: () => {} },
      server.api,
    );
    await check(service, server, sql);
  });
}
async function link(service: Rohlik) {
  const url = new URL((await service.connect(port)).link);
  expect(url.origin).toBe("https://identity.rohlik.cz");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("redirect_uri")).toBe(callback);
  expect(url.searchParams.get("code_challenge")).toHaveLength(43);
  const state = url.searchParams.get("state")!;
  expect(await service.complete("not-" + state, "example-code")).toBe(false);
  expect(await service.complete(state, "example-code")).toBe(true);
  expect(await service.complete(state, "example-code")).toBe(false);
}

describe("Private on-demand connection", () => {
  it("uses the registered loopback and sends the private client secret only to the token endpoint", async () => {
    let requests=0;
    const identity = new RohlikApi(async (target,init)=>{
      requests++;
      expect(target).toBe("https://identity.rohlik.cz/oauth2/token");
      expect(init.redirect).toBe("manual");
      const body=new URLSearchParams(String(init.body));
      expect(body.get("client_secret")).toBe("only-at-issuer");
      expect(body.get("redirect_uri")).toBe(callback);
      return Response.json({access_token:"private",refresh_token:"refresh",expires_in:300});
    });
    const registered={client_id:"client",token_endpoint_auth_method:"client_secret_post",client_secret:"only-at-issuer",
      redirect_uris:[callback],client_secret_expires_at:1800000000};
    const {pending,link}=await identity.authorize(0,port,registered);
    expect(link).not.toContain("only-at-issuer");
    expect(link).not.toContain(pending.verifier);
    expect(new URL(link).searchParams.get("scope")!.split(" ").sort()).toEqual(["email","offline_access","openid","roles"]);
    await expect(identity.authorize(0,port+1,registered)).rejects.toThrow("registration");
    expect(await identity.credentials(pending,0,"code")).toMatchObject({refresh:"refresh",client:{expires:1800000000000}});
    expect(requests).toBe(1);
  });
  it("does not commit an older sync or reuse its promise when changing the connection", () =>
    isolated(async(service,server,sql)=>{
      await link(service);
      const started=Promise.withResolvers<void>(), finish=Promise.withResolvers<void>();
      const session=server.api.session.bind(server.api);
      server.api.session=async ()=>{
        started.resolve();
        await finish.promise;
        return async ()=>({orders:[order(3)]});
      };
      const old=service.sync();
      await started.promise;
      await service.disconnect();
      server.api.session=session;
      await link(service);
      const current=service.sync();
      expect(current).not.toBe(old);
      await current;
      finish.resolve();
      await old;
      expect(readPantry(sql,server.now()).total).toBe(1);
      expect(server.calls.filter(c=>c==="fetch_orders")).toHaveLength(1);
      expect(service.status()).toMatchObject({linked:true,issue:null});
    }));
  it("authenticates management routes and rejects callbacks with an invalid state", async () => {
    for (const [method, suffix] of [
      ["GET", ""],
      ["POST", "/connect"],
      ["POST", "/callback"],
      ["POST", "/sync"],
      ["DELETE", ""],
    ]) {
      expect((await api(method, "/v1/rohlik" + suffix, undefined, { token: null })).status).toBe(401);
    }
    const callbackResponse = await api("POST", "/v1/rohlik/callback", { code: "no", state: "never" });
    expect(callbackResponse.status).toBe(400);
    expect(callbackResponse.headers.get("cache-control")).toBe("no-store");
    expect((await api("GET", "/v1/rohlik")).json).toMatchObject({ linked: false, lastSuccess: null });
  });
  it("binds a one-time state to a verifier, rejects expired login and does not contact the shop before login", () =>
    isolated(async (service, server) => {
      const url = new URL((await service.connect(port)).link);
      server.advance(16);
      expect(await service.complete(url.searchParams.get("state")!, "example-code")).toBe(false);
      await service.sync(true);
      expect(server.calls).toEqual([]);
      expect(server.verifications()).toBe(0);
    }));
  it("coalesces reads, preserves rotated tokens, stores no plaintext or personal information and unlinks", () =>
    isolated(async (service, server, sql) => {
      await link(service);
      await Promise.all([service.sync(), service.sync(), service.sync(true)]);
      expect(server.calls.sort()).toEqual(["fetch_orders", "get_product_details", "get_products_composition_batch"]);
      expect(service.status()).toMatchObject({ issue: null, linked: true, renewable: true });
      const inventory = readPantry(sql, server.now());
      expect(inventory.items).toMatchObject([
        { name: "Bílý jogurt", remainingEstimate: 280, label: { minC: 2, maxC: 6, openedDays: 3 } },
      ]);
      for (const obj of [service.status(), sql.exec("SELECT * FROM kv").toArray(), sql.exec("SELECT * FROM grocery_lots").toArray()]) {
        expect(JSON.stringify(obj)).not.toMatch(/private-|DONOTSTORE|example-code/);
      }
      await service.sync();
      expect(server.calls).toHaveLength(3);
      server.advance(21);
      await service.sync();
      server.advance(21);
      await service.sync();
      expect(server.verifications()).toBe(3);
      expect(server.calls).toHaveLength(5);
      expect(await service.disconnect()).toEqual({ linked: false, revoked: true });
      expect(service.status().linked).toBe(false);
      await service.sync(true);
      expect(server.calls).toHaveLength(5);
      expect(readPantry(sql, server.now()).total).toBe(1);
    }));
  it("separates catalogue, transport, and expired consent failures without overwriting existing orders", () =>
    isolated(async (service, server, sql) => {
      await link(service);
      server.mode.labelsFail = true;
      await service.sync();
      expect(service.status().issue).toBe("labels");
      expect(readPantry(sql, server.now()).total).toBe(1);
      expect(readPantry(sql, server.now()).items).toMatchObject([{ label: { per100: { kcal: 52 } } }]);
      server.mode.labelsFail = false;
      server.advance(1);
      await service.sync(true);
      expect(service.status().issue).toBeNull();
      expect(readPantry(sql, server.now()).items).toMatchObject([{ label: { openedDays: 3 } }]);
      const success = service.status().lastSuccess;
      server.mode.unavailable = true;
      server.advance(1);
      await service.sync(true);
      expect(service.status()).toMatchObject({ issue: "unavailable", lastSuccess: success });
      server.mode.expired = true;
      server.advance(21);
      await service.sync();
      expect(service.status()).toMatchObject({ issue: "login", lastSuccess: success });
      expect(readPantry(sql, server.now()).total).toBe(1);
    }));
  it("follows a dated page only for a gap and deduplicates overlapping replies", async () => {
    let n = 0;
    const latest = Array.from({ length: 15 }, (_, i) => order(i));
    const orders = await fetchDeliveries(async (_name, args) => {
      n++;
      if (n === 1) return { orders: latest };
      expect(args).toMatchObject({ date_from: "2026-12-01", date_to: n === 2 ? date : "2026-12-11" });
      return n === 2 ? { orders: [order(15), order(14)], message: "date_to=2026-12-11" } : { orders: [order(16)] };
    }, "2026-12-01");
    expect(orders).toHaveLength(17);
    expect(n).toBe(3);
    await expect(fetchDeliveries(async () => ({ orders: [{ ...order(1), itemsCount: 3 }] }), null)).rejects.toThrow("incomplete");
  });
});
