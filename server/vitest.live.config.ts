// Opt-in live smoke test with real model and speech-to-text calls: `npm run test:live` (sets MOG_LIVE=1).
// Keys come from .dev.vars (`npm run dev-vars`) and go to the Worker as bindings; nothing prints them.
// The voice sample is synthesized locally with macOS `say -v Zuzana` into .wrangler/live/ (git-ignored), the pack
// photos are drawn there by test-live/labels.py (Pillow).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const WORKOUT = "Kladka 47 a půl, jedenáct, deset, devět, poslední na doraz. Šikmá s dvacítkama deset, devět, osm.";

if (process.env.MOG_LIVE !== "1") {
  throw new Error("Živý test volá placená API. Spouštěj ho přes `npm run test:live`.");
}

function devVars(): Map<string, string> {
  const file = join(import.meta.dirname, ".dev.vars");
  if (!existsSync(file)) throw new Error("Chybí server/.dev.vars, nejdřív spusť `npm run dev-vars`.");
  const values = new Map<string, string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) values.set(m[1], m[2]);
  }
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) {
    if (!values.get(name)) throw new Error(`V .dev.vars chybí ${name}.`);
  }
  return values;
}

/** Czech speech of the workout sentence as AAC in M4A, base64; empty when macOS tools are missing. */
function voiceSample(): string {
  try {
    const dir = join(import.meta.dirname, ".wrangler", "live");
    mkdirSync(dir, { recursive: true });
    const aiff = join(dir, "workout.aiff");
    const m4a = join(dir, "workout.m4a");
    execFileSync("say", ["-v", "Zuzana", "-o", aiff, WORKOUT], { stdio: "ignore", timeout: 60_000 });
    execFileSync("afconvert", ["-f", "m4af", "-d", "aac", aiff, m4a], { stdio: "ignore", timeout: 60_000 });
    return readFileSync(m4a).toString("base64");
  } catch {
    return "";
  }
}

/** The synthetic pack photos as base64 JPEG, by name; empty when Python or Pillow is missing. */
function labelPhotos(): { small: string; cut: string } {
  try {
    const dir = join(import.meta.dirname, ".wrangler", "live");
    mkdirSync(dir, { recursive: true });
    execFileSync("python3", ["-I", join(import.meta.dirname, "test-live", "labels.py"), dir], { stdio: "ignore", timeout: 60_000 });
    const read = (name: string) => readFileSync(join(dir, name)).toString("base64");
    return { small: read("label-small.jpg"), cut: read("label-cut.jpg") };
  } catch {
    return { small: "", cut: "" };
  }
}

const vars = devVars();
const labels = labelPhotos();

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          MOG_TOKEN: "test-token",
          ANTHROPIC_API_KEY: vars.get("ANTHROPIC_API_KEY") ?? "",
          OPENAI_API_KEY: vars.get("OPENAI_API_KEY") ?? "",
          MOG_FAKE_MODELS: "0",
          MOG_LIVE: "1",
          LIVE_WORKOUT_TEXT: WORKOUT,
          LIVE_VOICE_M4A_B64: voiceSample(),
          LIVE_LABEL_SMALL_B64: labels.small,
          LIVE_LABEL_CUT_B64: labels.cut,
        },
      },
    }),
  ],
  test: {
    include: ["test-live/**/*.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
