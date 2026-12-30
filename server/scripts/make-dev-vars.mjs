#!/usr/bin/env node
// Writes server/.dev.vars (mode 600) with a random MOG_TOKEN, for `wrangler dev` and for the first deploy.
// ANTHROPIC_API_KEY and OPENAI_API_KEY are optional: they are taken from the environment or kept from the file, and
// without them the app asks for a key in its setup. No value is ever printed.
//
//   node scripts/make-dev-vars.mjs            keeps an existing MOG_TOKEN
//   node scripts/make-dev-vars.mjs --rotate   makes a new MOG_TOKEN
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TARGET = join(dirname(fileURLToPath(import.meta.url)), "..", ".dev.vars");
// Values are written unquoted, so only characters that dotenv reads back unchanged are accepted.
const SAFE = /^[A-Za-z0-9_\-.:+/=]+$/;

const existing = new Map();
if (existsSync(TARGET)) {
  for (const line of readFileSync(TARGET, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) existing.set(m[1], m[2].replace(/^"(.*)"$/, "$1"));
  }
}

const lines = [];
const report = [];
const keepToken = !process.argv.includes("--rotate") && SAFE.test(existing.get("MOG_TOKEN") ?? "");
lines.push(`MOG_TOKEN=${keepToken ? existing.get("MOG_TOKEN") : randomBytes(32).toString("base64url")}`);
report.push(keepToken ? "MOG_TOKEN: ponechán" : "MOG_TOKEN: nový");

for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) {
  const value = (process.env[name] ?? existing.get(name) ?? "").trim();
  if (!value) report.push(`${name}: není, zadáš ho v aplikaci`);
  else if (!SAFE.test(value)) report.push(`${name}: hodnota má neočekávané znaky, nezapsáno`);
  else {
    lines.push(`${name}=${value}`);
    report.push(`${name}: zapsán`);
  }
}

const tmp = `${TARGET}.tmp-${process.pid}`;
writeFileSync(tmp, `${lines.join("\n")}\n`, { mode: 0o600, flag: "wx" });
renameSync(tmp, TARGET);

console.log("Zapsáno server/.dev.vars (práva 600).");
for (const line of report) console.log(`- ${line}`);
