#!/usr/bin/env node
// Start a one-time OAuth consent on the Mac. The browser never sees the MOG token
// and Rohlík credentials never enter the chat. The loopback server exits on completion.
//
//   MOG_URL=https://mog-ops.<you>.workers.dev node scripts/connect-rohlik.mjs
//
// Token: MOG_TOKEN, else server/.dev.vars.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--registration")) throw Error("Optional: --registration <private DCR file>");
const base = (process.env.MOG_URL ?? "").replace(/\/+$/, "");
if (!/^https:\/\/[^\s/]+$/.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw Error("Nastav MOG_URL na adresu svého serveru.");
const vars = new URL("../.dev.vars", import.meta.url);
const token = (process.env.MOG_TOKEN || (existsSync(vars) && /^MOG_TOKEN=(.+)$/m.exec(readFileSync(vars, "utf8"))?.[1]) || "").trim();
if (!token) throw Error("Chybí MOG_TOKEN: nastav proměnnou prostředí, nebo spusť npm run dev-vars.");
function registeredClient() {
  if (!args.length) return;
  const { client_id, client_secret, client_secret_expires_at, redirect_uris, token_endpoint_auth_method } = JSON.parse(
    readFileSync(args[1], "utf8"),
  );
  return { client_id, client_secret, client_secret_expires_at, redirect_uris, token_endpoint_auth_method };
}
const registered = registeredClient();
const fixed = registered?.redirect_uris[0]?.match(/^http:\/\/127\.0\.0\.1:(\d{4,5})\/oauth\/callback$/);
if (registered && !fixed) throw Error("Požadován místní návrat na 127.0.0.1.");
async function call(path, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(base + "/v1/rohlik/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) throw Error("MOG OPS HTTP " + response.status);
      return response.json();
    } catch (error) {
      // Only retry a connection that never reached the server. An OAuth code is single-use.
      if (attempt >= 4 || !["ECONNREFUSED", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND"].includes(error.cause?.code)) throw error;
      await delay(1000 * 2 ** attempt);
    }
  }
}

let login,
  busy = false;
const start = "/start/" + randomBytes(20).toString("hex");
const headers = {
  "content-type": "text/plain; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};
const server = createServer(async (req, res) => {
  const finish = (status, text) => {
    res.writeHead(status, headers);
    res.end(text);
  };
  if (req.method !== "GET" || req.headers.host !== host || !login || busy) return finish(404, "Neplatná žádost.");
  const url = URL.parse(req.url, "http://" + host);
  if (!url || url.origin !== "http://" + host) return finish(400, "Neplatná adresa.");
  if (url.pathname === start) {
    res.writeHead(302, { ...headers, location: login.href });
    return res.end();
  }
  if (url.pathname !== "/oauth/callback") return finish(404, "Neplatná adresa.");
  const state = url.searchParams.get("state"),
    code = url.searchParams.get("code");
  if (!state || state !== login.searchParams.get("state")) return finish(400, "Neplatné přihlášení.");
  if (!code) {
    const error = url.searchParams.get("error");
    console.error("Rohlík nepovolil přístup.", ["access_denied", "invalid_scope", "invalid_request"].includes(error) ? error : "");
    finish(400, "Přístup nebyl udělen. Můžeš toto okno zavřít.");
    return stop(1);
  }
  busy = true;
  try {
    const result = await call("callback", { state, code });
    if (result.linked !== true) throw Error();
    // The callback starts a refresh. This joins that same refresh before declaring the connection usable.
    const status = await call("sync", {}).catch(() => null);
    if (!status?.lastSuccess || !status.linked || status.issue === "unavailable" || status.issue === "login") {
      const message = status?.issue === "login"
        ? "Rohlík vyžaduje nové přihlášení. Spusť propojení znovu."
        : "Přihlášení proběhlo. První načtení nákupů zatím není ověřeno. V Kouči zkus napsat „Načti nové nákupy“.";
      finish(200, message);
      console.error(message);
      return stop(1);
    }
    const missing = status.issue === "labels" ? " U některých výrobků chybí údaje z etikety." : "";
    const message = "Rohlík je propojený s MOG OPS. Doručené nákupy se podařilo načíst." + missing;
    finish(200, message + " Můžeš toto okno zavřít.");
    console.log(message);
    if (!status.renewable) console.log("Po vypršení přístupu bude potřeba znovu potvrdit propojení.");
    if (status.validUntil) console.log("Registrace klienta platí do", status.validUntil);
    stop(0);
  } catch {
    finish(502, "Nepodařilo se dokončit přihlášení. Bude potřeba nový odkaz.");
    console.error("Potvrzení selhalo.");
    stop(1);
  }
});
// Plain `open <url>` hands the link to any running Chrome, even a headless one from a test run, where nobody sees it.
// A new instance uses the ordinary profile: it opens its own window, or passes the link to the Chrome already on screen.
function openBrowser(url) {
  try {
    execFileSync("/usr/bin/open", ["-n", "-a", "Google Chrome", "--args", url], { stdio: "ignore" });
  } catch {
    execFileSync("/usr/bin/open", [url], { stdio: "ignore" });
  }
}
let timer, host;
function stop(code) {
  clearTimeout(timer);
  server.close();
  process.exitCode = code;
}
server.listen(fixed ? Number(fixed[1]) : 0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
host = "127.0.0.1:" + port;
try {
  const { link, expires } = await call("connect", { port, registered });
  const auth = new URL(link);
  if (
    auth.origin !== "https://identity.rohlik.cz" ||
    auth.pathname !== "/oauth2/authorize" ||
    auth.searchParams.get("redirect_uri") !== "http://" + host + "/oauth/callback" ||
    !auth.searchParams.get("state") ||
    auth.searchParams.has("client_secret") ||
    auth.searchParams.has("code_verifier")
  )
    throw Error("Neplatný návrat.");
  login = auth;
  timer = setTimeout(
    () => {
      console.error("Platnost odkazu vypršela.");
      stop(1);
    },
    Math.max(1, Date.parse(expires) - Date.now()),
  );
  const local = "http://" + host + start;
  console.log("Přihlášení platí do", expires);
  console.log("Místní odkaz", local);
  try {
    if (process.env.BROWSER !== "none") openBrowser(local);
  } catch {
    console.log("Otevři místní odkaz na tomto Macu.");
  }
} catch {
  stop(1);
  console.error("Přihlášení nelze zahájit. Zkontroluj dostupnost serveru a registrační údaje.");
}
