#!/usr/bin/env node
// Downloads logical days as Markdown from GET /v1/export/:dayKey into denik/mog-ops/<dayKey>.md.
//
//   node scripts/export-denik.mjs                 current logical day (Europe/Prague, starts at 9:00)
//   node scripts/export-denik.mjs 2026-12-14      a given day
//   node scripts/export-denik.mjs 2026-12-01 2026-12-14   every day from the first to the second
//   node scripts/export-denik.mjs 2026-12-14 --url https://mog-ops.example.workers.dev
//
// Server: --url, else MOG_URL, else http://127.0.0.1:8787 (wrangler dev). Token: MOG_TOKEN, else server/.dev.vars.
// The token only goes into the Authorization header and is never printed.
//
// The script never overwrites a file it did not create. Each export ends with a marker line holding the SHA-256 of the
// text above it. An existing file is replaced only when its marker is valid and the hash still matches, meaning this
// script wrote it and nobody has edited it since. Anything else is left alone and the script exits with code 2, after it
// has saved the other days.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(SERVER, "..");
const DIR = join(ROOT, "denik", "mog-ops");
const MARKER = /<!-- mog-ops export sha256:([0-9a-f]{64}) -->\n?$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_START_HOUR = 9;
const MAX_DAYS = 1000;

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function args() {
  const list = process.argv.slice(2);
  let url = process.env.MOG_URL || "http://127.0.0.1:8787";
  const days = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "--url") url = list[++i] ?? "";
    else if (DAY_KEY.test(list[i]) && !Number.isNaN(Date.parse(list[i])) && days.length < 2) days.push(list[i]);
    else fail(`Neznámý argument: ${list[i]}`);
  }
  if (!/^https?:\/\/[^\s]+$/.test(url)) fail("Adresa serveru musí začínat http:// nebo https://.");
  const [from = currentDayKey(), to = from] = days;
  const dayKeys = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000) dayKeys.push(new Date(at).toISOString().slice(0, 10));
  if (!dayKeys.length) fail("První den musí být před druhým.");
  if (dayKeys.length > MAX_DAYS) fail(`Najednou jde stáhnout nejvýš ${MAX_DAYS} dní.`);
  return { url: url.replace(/\/+$/, ""), dayKeys };
}

/** The logical day in Europe/Prague: before 9:00 it is still the previous date. */
function currentDayKey(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const date = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  if (Number(parts.hour) < DAY_START_HOUR) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function token() {
  if (process.env.MOG_TOKEN) return process.env.MOG_TOKEN;
  const file = join(SERVER, ".dev.vars");
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^MOG_TOKEN=(.+)$/.exec(line.trim());
      if (m) return m[1].replace(/^"(.*)"$/, "$1");
    }
  }
  return fail("Chybí MOG_TOKEN: nastav proměnnou prostředí, nebo spusť `npm run dev-vars`.");
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** True when the file carries a valid marker whose hash matches the text above it. */
function ownedAndUnchanged(text) {
  const at = text.lastIndexOf("<!-- mog-ops export sha256:");
  if (at < 0) return false;
  const m = MARKER.exec(text.slice(at));
  return m !== null && sha256(text.slice(0, at)) === m[1];
}

function render(markdown) {
  const body = `${markdown.endsWith("\n") ? markdown : `${markdown}\n`}\n`;
  return `${body}<!-- mog-ops export sha256:${sha256(body)} -->\n`;
}

const { url, dayKeys } = args();
const auth = { authorization: `Bearer ${token()}` };

async function download(dayKey) {
  let res;
  try {
    res = await fetch(`${url}/v1/export/${dayKey}`, { headers: auth, signal: AbortSignal.timeout(30_000) });
  } catch {
    fail(`Server ${url} neodpovídá. Běží \`npm run dev\`?`);
  }
  const text = await res.text();
  if (res.status === 200) return render(text);
  let message = text.slice(0, 200);
  try {
    message = JSON.parse(text).error?.message ?? message;
  } catch {
    // not JSON, keep the start of the body
  }
  return fail(`Export dne ${dayKey} selhal (HTTP ${res.status}): ${message}`);
}

/** Saves one day. False when a file that is not ours stands in the way. */
function save(dayKey, content) {
  const target = join(DIR, `${dayKey}.md`);
  const shown = relative(ROOT, target);
  if (!existsSync(target)) {
    try {
      writeFileSync(target, content, { flag: "wx", mode: 0o600 });
    } catch {
      console.error(`Soubor ${shown} mezitím vznikl jinde, nepřepisuju ho.`);
      return false;
    }
    console.log(`Uloženo ${shown}`);
    return true;
  }
  const existing = readFileSync(target, "utf8");
  if (!ownedAndUnchanged(existing)) {
    console.error(`Soubor ${shown} nevytvořil tento skript, nebo byl od exportu upravený. Nepřepisuju ho.`);
    return false;
  }
  if (existing === content) {
    console.log(`Beze změny ${shown}`);
    return true;
  }
  const tmp = join(DIR, `.${dayKey}.md.tmp-${process.pid}`);
  try {
    writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    fail(`Zápis ${shown} selhal: ${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(`Aktualizováno ${shown}`);
  return true;
}

mkdirSync(DIR, { recursive: true, mode: 0o700 });
let refused = 0;
for (const dayKey of dayKeys) if (!save(dayKey, await download(dayKey))) refused++;
if (refused) process.exitCode = 2;
