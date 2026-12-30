// The "mog" Durable Object: one per user. It owns MOG OPS's SQLite state, the turn queue, the event stream and the
// Pi Durable harness that runs the coach.
import { claimPhoto, photoWake, processPhoto, queuePhoto } from "./exercise-photos";
import { DurableObject } from "cloudflare:workers";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import {
  createRegistry,
  Harness,
  LiveDoc,
  type Conversation,
  type ConversationId,
  type EntryRecord,
  type Extension,
  type SettledSubmissionRecord,
  type Submission,
  type SubmissionId,
  type Wake,
} from "@earendil-works/pi-durable";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { createCloudflarePiImages } from "@earendil-works/pi-durable/images/pi-images/cloudflare";
import { DurableObjectSqliteDatabase, openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type {
  DayClose,
  EventsPage,
  InputAccepted,
  InputRequest,
  Meal,
  MealPatch,
  MascotLine,
  ModelChoice,
  Progress,
  Provider,
  Reminder,
  Report,
  Settings,
  StreamEvent,
  ThreadPage,
  Today,
  Training,
  Transcript,
  UserEntry,
  Workout,
  WorkoutReport,
} from "../../spec/api";
import type { Setup } from "../../spec/setup";
import { MAX_REMINDERS_PER_DAY, XP } from "../../spec/game";
import { type Control, type Ctx } from "./controls";
import { upcomingReminders } from "./reminders";
import { openDayStarts, rulesOf } from "./rules";
import {
  GOAL_TEXT,
  mogExtension,
  weeklyExtension,
  type CorrectMealArgs,
  type ItemArgs,
  type LogMealArgs,
  type LogWorkoutArgs,
  type ToolOutcome,
  type TurnTools,
} from "./agent";
import { editExercise, history, type Edit } from "./workout-edits";
import { mealPlan } from "./mealplan";
import { editPantry, pantryForPlan, purchasedId, purchaseSearch, readPantry, saveDeliveries, validPantryRange, type PantryQuery } from "./pantry";
import { fields, parseImport } from "./rohlik-data";
import { Rohlik } from "./rohlik";
import { RohlikApi } from "./rohlik-api";
import { foodById, searchFood, searchText } from "./food";
import { cleanNutrients } from "./nutrients";
import { KT_FETCH, ktFor, ktLookUp } from "./kt";
import {
  closeXp,
  computeStreak,
  dnesCloseLine,
  dnesLine,
  fractionLabel,
  mascotLine,
  mealTotals,
  rank,
  type MascotKey,
  type StoredItem,
  type StoredMeal,
} from "./gamelogic";
import { claimIcon, ICON_KEY, iconKeys, iconState, iconWake, likeness, processIcon, storedIcon, type StoredIcon } from "./icon";
import { apiKey, checkKey, hasKey, keySlot, keyState, LABEL, PROVIDERS, sealKey } from "./keys";
import { inLibrary } from "../../spec/exercises";
import { canonicalExercise, exerciseDef, nextDay, planLetterOf, trainingWeekdays } from "./plan";
import { PROFILE_KEY, profileFromBody, profileOf, setupDone } from "./profile";
import { applySettingsPatch, AVAILABLE, DEFAULT_SETTINGS, MODEL_ROLES, rolesInUse, STT_USD_PER_MINUTE, thinkingLevel, type Role, type StoredSettings } from "./settings";
import {
  activeDays,
  addXp,
  allWorkouts,
  appendEvent,
  countXp,
  eventsAfter,
  getEntry,
  getKv,
  getMeal,
  getWorkout,
  isDayClosed,
  maxSeq,
  mealsOfDay,
  migrate,
  pruneEvents,
  putEntry,
  putMeal,
  putWorkout,
  setKv,
  threadPage,
  toolResult,
  saveToolResult,
  totalXp,
  workoutsOfDay,
  type StoredEvent,
  type StoredWorkout,
} from "./store";
import { SttError, transcriberFor } from "./stt";
import { fakeModels, testClock } from "./testing";
import { PhotoReadError, photoReaderFor } from "./photoread";
import { answerText, searcherFor, WebSearchError } from "./websearch";
import { addDays, calendarDate, czechDate, dayEndMs, dayKeyOf, daysBetween, hhmm, isoLocal, localParts, parseIsoWithOffset, resolveTime, dayStartHour, weekdayIndex, weekStart } from "./time";
import { clamp, czNum, fail, isRecord, mediaKey, newId, ok, plainDashes, round, type RouteResult } from "./util";
import {
  buildProgress,
  buildToday,
  buildTraining,
  dayDigest,
  dayTotals,
  dayView,
  exportMarkdown,
  lastPlanLetter,
  mealReport,
  nextWorkout,
  toMeal,
  toWorkout,
  weightPoints,
} from "./views";
import { applyChange, changeFromBody, offerFor, targetsText, targetsView, type TargetChange } from "./targets";
import { trendChange, weightTrend } from "./gamelogic";

const ctxBg = BACKGROUND_CONTEXT;
// The coach keeps one long conversation. Pi compacts it in the background past ~48k tokens and blocks at ~80k, so a
// turn never resends weeks of chat (the 1M-token windows would otherwise compact only near 1M).
const CONTEXT_BLOCKING_TOKENS = 80_000;
const CONTEXT_BACKGROUND_TOKENS = 32_000;
const CONTEXT_KEEP_RECENT_TOKENS = 16_000;

function compactionOverrides(models: Models): Record<string, { reserveTokens: number; backgroundTokens: number; keepRecentTokens: number }> {
  const out: Record<string, { reserveTokens: number; backgroundTokens: number; keepRecentTokens: number }> = {};
  for (const m of models.getModels()) {
    if (m.contextWindow <= CONTEXT_BLOCKING_TOKENS * 1.5) continue;
    out[`${m.provider}/${m.id}`] = {
      reserveTokens: m.contextWindow - CONTEXT_BLOCKING_TOKENS,
      backgroundTokens: CONTEXT_BACKGROUND_TOKENS,
      keepRecentTokens: CONTEXT_KEEP_RECENT_TOKENS,
    };
  }
  return out;
}
const MEDIA_ID = /^m_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/heic"]);
const AUDIO_TYPES = new Set(["audio/mp4", "audio/m4a", "audio/wav"]);
// Images go into Pi's transcript in DO SQLite, whose rows are capped at 2 MB: keep the base64 well below that.
const IMAGE_LIMITS = { maxWidth: 1568, maxHeight: 1568, maxBytes: 1_400_000 };
// read_photo sends the stored photo to the model directly, not into the transcript: up to Claude's 2576 px, base64 below its 5 MB.
// An app photo (at most 2048 px and 2.5 MB) passes as it is.
const READ_LIMITS = { maxWidth: 2576, maxHeight: 2576, maxBytes: 4_500_000 };
const NIGHT_END = 4; // no day closes by itself between midnight and this hour
const REOPEN_DAYS = 60;
const KIND_CZ = { voice: "hlasovka", photo: "fotka", text: "text" } as const;
const SCREEN = new Set(["dnes", "kouc", "fitko", "progres"]);
const encoder = new TextEncoder();

type Purpose = "user" | "brief";
type Changed = ("today" | "training" | "progress" | "settings" | "reminders")[];

type InputRow = {
  request_id: string;
  entry_id: string | null;
  created_at: number;
  accepted_at: number;
  purpose: Purpose;
  body: string;
  status: "queued" | "transcribing" | "thinking" | "done" | "error";
  transcript: string | null;
  submission_id: number | null;
  coach_entry_id: string | null;
  model: string | null;
  changed: string;
  error: string | null;
};

interface Subscriber {
  cursor: number;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  closed: boolean;
  sending: boolean;
  again: boolean;
}

interface LiveTurn {
  requestId: string;
  replyTo: string | null;
  model: string;
  /** Role of the turn and whether its setting has `fast` on; the speed hook and the usage premium read these. */
  role: Role;
  fast: boolean;
  silent: boolean;
  segment: string;
  streamed: string;
  coachEntryId: string | null;
  chain: Promise<void>;
}

type MealReportRef = { kind: "meal"; mealId: string } | { kind: "workout"; workoutId: string } | { kind: "inline"; report: Report };

export class Mog extends DurableObject<Env> {
  private readonly rohlik: Rohlik;
  private readonly sql: SqlStorage;
  private readonly db: DurableObjectSqliteDatabase;
  private readonly fake: boolean;
  private harness!: Harness;
  private mogExt!: Extension;
  private weeklyExt!: Extension;
  private readonly images = createCloudflarePiImages();
  private pumping: Promise<void> | null = null;
  private weeklyRunning = false;
  private live: LiveTurn | null = null;
  private readonly subscribers = new Set<Subscriber>();
  private readonly waiters = new Set<() => void>();
  private recentInputs: number[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.db = new DurableObjectSqliteDatabase(ctx.storage);
    this.fake = env.MOG_FAKE_MODELS === "1";
    this.rohlik = new Rohlik({
      sql:this.sql,token:env.MOG_TOKEN,now:()=>this.now(),write:fn=>this.write(fn),
      changed:()=>this.addChanged(null,["today"],this.now()), notify:()=>this.notify(),
    }, this.fake ? new RohlikApi(async ()=>{throw Error("offline");}) : undefined);
    const models = createModels({
      authContext: {
        env: async (name) => {
          if (name === "ANTHROPIC_API_KEY") return (await this.key("anthropic")) || undefined;
          if (name === "OPENAI_API_KEY") return (await this.key("openai")) || undefined;
          return undefined;
        },
        fileExists: async () => false,
      },
    });
    if (this.fake) {
      models.setProvider(fakeModels.anthropic.provider);
      models.setProvider(fakeModels.openai.provider);
    } else {
      models.setProvider(anthropicProvider());
      models.setProvider(openaiProvider());
    }
    void ctx.blockConcurrencyWhile(async () => {
      // Fallback wakeup in case opening fails half way; arm() replaces it.
      await ctx.storage.setAlarm(Date.now() + 60_000);
      migrate(this.sql);
      openDayStarts(this.sql, setupDone(this.sql));
      if (getKv(this.sql, "usage_since") === undefined) setKv(this.sql, "usage_since", dayKeyOf(this.now()));
      this.mogExt = mogExtension(this.toolHost());
      this.weeklyExt = weeklyExtension((modelId) => {
        const choice = this.settings().roles.weekly;
        return choice.fast === true && choice.model === modelId;
      });
      const registry = createRegistry();
      registry.install(this.mogExt);
      registry.install(this.weeklyExt);
      const storage = await openDurableObjectSqliteStorage(ctx.storage, { prefix: "pi_" });
      this.harness = await Harness.open(
        storage,
        {
          models,
          registry,
          settings: {
            extensions: [this.mogExt],
            afterFailedRun: "keep",
            restartLimit: 3,
            progress: { partialIntervalMs: 100, persistWithinMs: 1000 },
            // 1-hour prompt cache: a person's turns are often minutes apart, rarely seconds.
            stream: { timeoutMs: 120_000, cacheRetention: "long" },
            // Tests fail fast; production keeps Pi's default (3 retries from 2 s).
            ...(this.fake ? { retry: { maxRetries: 1, baseDelayMs: 20 } } : {}),
            compaction: { modelOverrides: compactionOverrides(models) },
          },
          onWake: (wake) => {
            void this.arm(wake).catch(() => ctx.abort("Nepodařilo se naplánovat alarm."));
          },
          onReport: (report) => {
            const error = report.error as { message?: unknown } | undefined;
            console.error(JSON.stringify({ msg: "pi report", kind: report.kind, error: String(error?.message ?? report.error).slice(0, 300) }));
          },
        },
        ctxBg,
      );
      await this.arm(this.harness.wake());
      this.harness.resume();
    });
    void ctx.blockConcurrencyWhile(async () => {
      // Turns left unfinished by an eviction continue in order.
      if (this.nextInput()) this.kick();
      if (this.sql.exec("SELECT COUNT(*) AS n FROM weekly WHERE status = 'pending'").one().n) void this.runWeekly();
    });
  }

  // ---------- infrastructure ----------

  /** Wall clock; tests (MOG_FAKE_MODELS=1 only) can shift it to cross day boundaries. Alarms always use real time. */
  private now(): number {
    return this.fake ? Date.now() + testClock.offsetMs : Date.now();
  }

  private write<T>(fn: () => T): Promise<T> {
    return this.db.transaction(async () => fn());
  }

  private async arm(wake: Wake): Promise<void> {
    const now = Date.now();
    const pending = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM inputs WHERE status IN ('queued','transcribing','thinking')").one().n > 0;
    const candidates = [iconWake(this.sql), photoWake(this.sql), wake.active ? now + 60_000 : undefined, wake.at, pending ? now + 60_000 : undefined].filter((x): x is number => x !== undefined);
    if (candidates.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.min(...candidates));
  }

  override async alarm(): Promise<void> {
    const icon = await this.write(() => claimIcon(this.sql));
    // One paid image at a time, the icon first: the exercise pictures need it.
    const job = icon ? undefined : await this.write(() => claimPhoto(this.sql));
    await this.arm({ ...this.harness.wake(), active: true });
    this.harness.resume();
    this.kick();
    if (this.sql.exec("SELECT COUNT(*) AS n FROM weekly WHERE status = 'pending'").one().n) void this.runWeekly();
    if (icon) await this.finishIcon(icon, await processIcon(this.env, await this.key("openai"), icon));
    if (job) {
      const result = await processPhoto(this.env, await this.key("openai"), likeness(this.sql), job);
      // The icon and its pictures may have been deleted while this one was drawn.
      if (!this.sql.exec("SELECT 1 FROM exercise_photos WHERE id=?", job.id).toArray().length) await this.env.MEDIA.delete(mediaKey(job.id));
      await this.write(() => {
        this.sql.exec("UPDATE exercise_photos SET state=?, at=? WHERE id=?", result.state, Date.now()+60_000*(job.attempts+1), job.id);
        if (result.usd) this.bumpUsage("openai", result.usd, 0);
        if (result.state === "ready") appendEvent(this.sql, {type:"changed",what:["training","settings"]}, this.now());
      });
      this.notify();
    }
    await this.arm(this.harness.wake());
  }

  private key(provider: Provider): Promise<string> {
    return apiKey(this.sql, this.env, provider);
  }

  private hasKey(provider: Provider): boolean {
    return hasKey(this.sql, this.env, provider);
  }

  /** Who looks things up on the web and reads small print: Claude when its key is there, otherwise GPT. */
  private lookupProvider(): Provider | null {
    return this.hasKey("anthropic") ? "anthropic" : this.hasKey("openai") ? "openai" : null;
  }

  private settings(): StoredSettings {
    const stored = getKv<Partial<StoredSettings>>(this.sql, "settings");
    return {
      // With one provider connected every role runs on it, whatever is stored.
      roles: rolesInUse({ ...DEFAULT_SETTINGS.roles, ...(stored?.roles ?? {}) }, (p) => this.hasKey(p)),
      stt: stored?.stt ?? DEFAULT_SETTINGS.stt,
      reminders: { ...DEFAULT_SETTINGS.reminders, ...(stored?.reminders ?? {}) },
    };
  }

  // ---------- events ----------

  private notify(): void {
    for (const sub of this.subscribers) void this.pushTo(sub);
    for (const w of [...this.waiters]) w();
  }

  private async pushTo(sub: Subscriber): Promise<void> {
    if (sub.closed) return;
    if (sub.sending) {
      sub.again = true;
      return;
    }
    sub.sending = true;
    try {
      do {
        sub.again = false;
        const events = eventsAfter(this.sql, sub.cursor);
        for (const ev of events) {
          const { seq, ...event } = ev;
          await sub.writer.write(encoder.encode(`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`));
          sub.cursor = seq;
        }
      } while (sub.again && !sub.closed);
    } catch {
      this.dropSubscriber(sub);
    } finally {
      sub.sending = false;
    }
  }

  private dropSubscriber(sub: Subscriber): void {
    if (sub.closed) return;
    sub.closed = true;
    this.subscribers.delete(sub);
    void sub.writer.close().catch(() => undefined);
  }

  private normalizeAfter(after: number): number {
    if (!Number.isFinite(after) || after < 0) return 0;
    return after > maxSeq(this.sql) ? 0 : Math.floor(after);
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/events") return new Response(null, { status: 404 });
    const fromQuery = Number(url.searchParams.get("after") ?? 0);
    const fromHeader = Number(request.headers.get("last-event-id") ?? 0);
    const after = this.normalizeAfter(Math.max(Number.isFinite(fromQuery) ? fromQuery : 0, Number.isFinite(fromHeader) ? fromHeader : 0));
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const sub: Subscriber = { cursor: after, writer: writable.getWriter(), closed: false, sending: false, again: false };
    this.subscribers.add(sub);
    // A comment first: Apple's URLSession delivers the response head only with the first body bytes.
    void sub.writer.write(encoder.encode(": ok\n\nretry: 3000\n\n")).catch(() => this.dropSubscriber(sub));
    void this.pushTo(sub);
    const ping = setInterval(() => {
      if (sub.closed) {
        clearInterval(ping);
        return;
      }
      void sub.writer.write(encoder.encode(`data: ${JSON.stringify({ type: "ping" })}\n\n`)).catch(() => {
        clearInterval(ping);
        this.dropSubscriber(sub);
      });
    }, 15_000);
    request.signal?.addEventListener("abort", () => {
      clearInterval(ping);
      this.dropSubscriber(sub);
    });
    return new Response(readable, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-store", "x-accel-buffering": "no" },
    });
  }

  async poll(after: number, waitS: number): Promise<RouteResult<EventsPage>> {
    const from = this.normalizeAfter(after);
    let events = eventsAfter(this.sql, from);
    const wait = clamp(Number.isFinite(waitS) ? waitS : 0, 0, 25);
    if (events.length === 0 && wait > 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, wait * 1000);
        this.waiters.add(done);
      });
      events = eventsAfter(this.sql, from);
    }
    return ok({ events: events as EventsPage["events"], last: events.length ? events[events.length - 1].seq : from });
  }

  async thread(before: number | null, limit: number): Promise<RouteResult<ThreadPage>> {
    const page = threadPage(this.sql, before, clamp(Math.floor(limit), 1, 200));
    // Hydrate older meal snapshots, including pre-fiber cards. Keep ids and stream order.
    const days = new Map<string, ReturnType<typeof dayTotals>>();
    const { targets } = profileOf(this.sql);
    for (const entry of page.entries) {
      if (entry.type !== "report" || entry.report.kind !== "meal") continue;
      const meal = getMeal(this.sql, entry.report.mealId);
      if (!meal) {
        entry.report = { kind: "note", title: "Jídlo smazáno", body: "Jídlo už v deníku není." };
        continue;
      }
      if (!days.has(meal.dayKey)) days.set(meal.dayKey, dayTotals(mealsOfDay(this.sql, meal.dayKey)));
      entry.report = mealReport(meal, days.get(meal.dayKey)!, targets);
    }
    return ok(page);
  }

  // ---------- inputs ----------

  async postInput(body: unknown): Promise<RouteResult<InputAccepted>> {
    const parsed = await this.validateInput(body);
    if (typeof parsed === "string") return fail("bad_request", parsed);
    const { input, createdAt } = parsed;
    const existing = this.inputRow(input.requestId);
    if (existing) {
      const prev = JSON.parse(existing.body) as InputRequest;
      const same = prev.kind === input.kind && (prev.text ?? "") === (input.text ?? "") && JSON.stringify(prev.mediaIds ?? []) === JSON.stringify(input.mediaIds ?? []);
      if (!same || existing.purpose !== "user") return fail("conflict", "Tohle requestId už patří jinému vstupu.");
      return ok({ requestId: existing.request_id, entryId: existing.entry_id ?? "", status: existing.status }, 202);
    }
    const now = this.now();
    this.recentInputs = this.recentInputs.filter((t) => t > now - 60_000);
    if (this.recentInputs.length >= 30) return fail("rate_limited", "Moc zpráv za minutu, zkus to za chvíli.");
    this.recentInputs.push(now);
    const entryId = newId("u");
    await this.write(() => {
      this.sql.exec(
        "INSERT INTO inputs (request_id, entry_id, created_at, accepted_at, purpose, body, status) VALUES (?, ?, ?, ?, 'user', ?, 'queued')",
        input.requestId,
        entryId,
        createdAt,
        now,
        JSON.stringify(input),
      );
      putEntry(this.sql, this.userEntry(entryId, input, createdAt, "queued"), now, input.requestId);
    });
    this.notify();
    await this.arm(this.harness.wake());
    this.kick();
    return ok({ requestId: input.requestId, entryId, status: "queued" }, 202);
  }

  private async validateInput(body: unknown): Promise<{ input: InputRequest; createdAt: number } | string> {
    if (!isRecord(body)) return "Tělo požadavku musí být objekt InputRequest.";
    const { requestId, createdAt, kind, text, mediaIds, durationMs, context } = body;
    if (typeof requestId !== "string" || requestId.length < 1 || requestId.length > 100) return "Chybí requestId.";
    let at = parseIsoWithOffset(createdAt);
    if (at === null) return "createdAt musí být ISO čas s offsetem.";
    const now = this.now();
    if (at > now + 10 * 60_000) return "createdAt je v budoucnosti.";
    at = Math.min(at, now);
    if (kind !== "voice" && kind !== "photo" && kind !== "text") return "kind musí být voice, photo nebo text.";
    if (text !== undefined && (typeof text !== "string" || text.length > 4000)) return "text musí být řetězec do 4000 znaků.";
    if (mediaIds !== undefined && (!Array.isArray(mediaIds) || mediaIds.length > 5 || !mediaIds.every((m) => typeof m === "string" && MEDIA_ID.test(m)))) {
      return "mediaIds musí být pole id ve tvaru m_ + UUID (nejvýš 4 fotky a jedna hlasovka).";
    }
    if (durationMs !== undefined && (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0)) return "durationMs musí být číslo.";
    const ids = (mediaIds as string[] | undefined) ?? [];
    if (new Set(ids).size !== ids.length) return "Stejná příloha je ve zprávě víckrát.";
    if (kind === "text" && ids.length) return "K textové zprávě nelze přiložit média.";
    if (kind === "voice" && ids.length > 1) return "Pošli jednu hlasovku.";
    if (kind === "text" && !(typeof text === "string" && text.trim())) return "Textový vstup potřebuje text.";
    if (kind === "voice" && ids.length === 0) return "Hlasovka potřebuje mediaIds s nahraným zvukem.";
    if (kind === "photo" && ids.length === 0) return "Fotka potřebuje mediaIds s nahraným obrázkem.";
    // A photo may carry one voice note said over it: its images go first, the note last.
    const images: string[] = [];
    const notes: string[] = [];
    for (const id of ids) {
      const head = await this.env.MEDIA.head(mediaKey(id));
      if (!head) return `Médium ${id} není nahrané (nejdřív PUT /v1/media/${id}).`;
      const type = head.httpMetadata?.contentType ?? "";
      if (kind === "voice" && !AUDIO_TYPES.has(type)) return `Médium ${id} není zvuk.`;
      if (kind === "photo" && IMAGE_TYPES.has(type)) images.push(id);
      else if (kind === "photo" && AUDIO_TYPES.has(type)) notes.push(id);
      else if (kind === "photo") return `Médium ${id} není obrázek ani zvuk.`;
    }
    if (kind === "photo" && images.length === 0) return "Fotka potřebuje mediaIds s nahraným obrázkem.";
    if (images.length > 4) return "Pošli nejvýš čtyři fotky.";
    if (notes.length > 1) return "K fotce jde přidat nejvýš jedna hlasovka.";
    const input: InputRequest = { requestId, createdAt: createdAt as string, kind };
    if (typeof text === "string" && text.trim()) input.text = text.trim();
    if (ids.length) input.mediaIds = kind === "photo" ? [...images, ...notes] : ids;
    if (notes.length) input.voiceMediaId = notes[0];
    if (typeof durationMs === "number") input.durationMs = Math.round(durationMs);
    if (context !== undefined) {
      if (!isRecord(context)) return "context musí být objekt.";
      const c: NonNullable<InputRequest["context"]> = {};
      if (context.screen !== undefined) {
        if (typeof context.screen !== "string" || !SCREEN.has(context.screen)) return "context.screen je neznámá obrazovka.";
        c.screen = context.screen as NonNullable<InputRequest["context"]>["screen"];
      }
      if (context.mealId !== undefined) {
        if (typeof context.mealId !== "string") return "context.mealId musí být řetězec.";
        c.mealId = context.mealId;
      }
      if (context.workoutId !== undefined) {
        if (typeof context.workoutId !== "string") return "context.workoutId musí být řetězec.";
        c.workoutId = context.workoutId;
      }
      input.context = c;
    }
    return { input, createdAt: at };
  }

  private userEntry(id: string, input: InputRequest, createdAt: number, status: UserEntry["status"], extra: { transcript?: string | null; error?: string } = {}): UserEntry {
    const entry: UserEntry = { seq: 0, id, at: isoLocal(createdAt), type: "user", requestId: input.requestId, kind: input.kind, status };
    if (input.text) entry.text = input.text;
    if (extra.transcript) entry.transcript = extra.transcript;
    if (input.mediaIds) entry.mediaIds = input.mediaIds;
    if (input.voiceMediaId) entry.voiceMediaId = input.voiceMediaId;
    if (input.durationMs !== undefined) entry.durationMs = input.durationMs;
    if (extra.error) entry.error = extra.error;
    return entry;
  }

  private inputRow(requestId: string): InputRow | undefined {
    return this.sql.exec<InputRow>("SELECT * FROM inputs WHERE request_id = ?", requestId).toArray()[0];
  }

  private nextInput(): InputRow | undefined {
    return this.sql
      .exec<InputRow>(
        "SELECT * FROM inputs WHERE status IN ('queued','transcribing','thinking') ORDER BY CASE status WHEN 'queued' THEN 1 ELSE 0 END, created_at, accepted_at LIMIT 1",
      )
      .toArray()[0];
  }

  /** The input whose turn is running now: tools act on its behalf. */
  private currentInput(): InputRow | undefined {
    return this.sql.exec<InputRow>("SELECT * FROM inputs WHERE status = 'thinking' ORDER BY created_at, accepted_at LIMIT 1").toArray()[0];
  }

  private kick(): void {
    // An empty queue must not start the loop: it would end before the assignment below, which would then keep the
    // finished promise and refuse every later message until a restart.
    if (this.pumping || !this.nextInput()) return;
    this.pumping = (async () => {
      try {
        for (;;) {
          const row = this.nextInput();
          if (!row) break;
          await this.processInput(row);
        }
      } finally {
        this.pumping = null;
        await this.arm(this.harness.wake()).catch(() => undefined);
      }
    })();
  }

  /** Waits until the queue is empty; for tests and the live smoke test. */
  async drain(): Promise<void> {
    while (this.pumping || this.nextInput()) {
      if (!this.pumping) this.kick();
      await this.pumping;
    }
  }

  /** Updates the turn's status: the user entry (replaced, same id) and, unless `turnEvent` is false, a `turn` event. */
  private async setStatus(
    row: InputRow,
    status: InputRow["status"],
    extra: { transcript?: string | null; error?: string; turnEvent?: boolean } = {},
  ): Promise<void> {
    const now = this.now();
    await this.write(() => {
      this.sql.exec("UPDATE inputs SET status = ?, transcript = COALESCE(?, transcript), error = ? WHERE request_id = ?", status, extra.transcript ?? null, extra.error ?? null, row.request_id);
      row.status = status;
      if (extra.transcript) row.transcript = extra.transcript;
      if (row.purpose !== "user" || !row.entry_id) return;
      const input = JSON.parse(row.body) as InputRequest;
      putEntry(this.sql, this.userEntry(row.entry_id, input, row.created_at, status, { transcript: row.transcript, error: extra.error }), now, row.request_id);
      if (extra.turnEvent === false) return;
      const turn: StreamEvent = { type: "turn", requestId: row.request_id, status };
      if (extra.error) turn.error = extra.error;
      appendEvent(this.sql, turn, now, row.request_id);
    });
    this.notify();
  }

  private async processInput(row: InputRow): Promise<void> {
    const input = JSON.parse(row.body) as InputRequest;
    try {
      let transcript = row.transcript;
      if (row.purpose === "user" && (input.kind === "voice" || input.voiceMediaId) && !transcript) {
        await this.setStatus(row, "transcribing");
        transcript = await this.transcribe(input);
        await this.setStatus(row, "transcribing", { transcript, turnEvent: false });
      }
      if (row.status !== "thinking") await this.setStatus(row, "thinking");
      const submission = await this.submitTurn(row, input, transcript);
      const settled = await submission.wait(ctxBg);
      await this.finishTurn(row, settled);
    } catch (error) {
      const message = error instanceof SttError || error instanceof TurnError ? error.message : "Kouč tah nedokončil, zkus to znovu.";
      if (!(error instanceof SttError || error instanceof TurnError)) {
        console.error(JSON.stringify({ msg: "turn failed", error: String((error as Error)?.message ?? error).slice(0, 300) }));
      }
      await this.failTurn(row, message);
    } finally {
      this.live = null;
    }
  }

  private async transcribe(input: InputRequest): Promise<string> {
    const id = input.kind === "voice" ? input.mediaIds?.[0] : input.voiceMediaId;
    const obj = id ? await this.env.MEDIA.get(mediaKey(id)) : null;
    if (!obj) throw new SttError("Hlasovka se nenašla v úložišti.");
    const bytes = new Uint8Array(await obj.arrayBuffer());
    return this.transcribeBytes(bytes, obj.httpMetadata?.contentType ?? "audio/mp4", input.durationMs);
  }

  private async transcribeBytes(bytes: Uint8Array, contentType: string, durationMs: number | undefined): Promise<string> {
    const settings = this.settings();
    const openai = settings.stt.provider === "openai" ? await this.key("openai") : "";
    if (settings.stt.provider === "openai" && !openai) throw new SttError("Přepis hlasu potřebuje klíč OpenAI. Přidej ho v Mozku, nebo zprávu napiš.");
    const transcriber = transcriberFor(settings.stt.provider, settings.stt.model, { OPENAI_API_KEY: openai, AI: (this.env as Partial<{ AI: Ai }>).AI }, this.fake);
    const text = await transcriber.transcribe(bytes, contentType, durationMs);
    if (!text) throw new SttError("V hlasovce nebylo slyšet nic k zápisu.");
    if (settings.stt.provider === "openai") {
      const usd = ((durationMs ?? 0) / 60_000) * (STT_USD_PER_MINUTE[settings.stt.model] ?? 0);
      await this.write(() => this.bumpUsage("openai", usd));
    }
    return text;
  }

  /** Dictation from the composer: a recording in, its text out, to edit before it is sent.
   * Nothing is stored and no turn starts. Same speech-to-text model and vocabulary as voice messages. */
  async dictate(audio: Uint8Array, contentType: string, durationMs: number | null): Promise<RouteResult<Transcript>> {
    try {
      return ok({ text: await this.transcribeBytes(audio, contentType, durationMs ?? undefined) });
    } catch (error) {
      if (error instanceof SttError) return fail("model_error", error.message);
      console.error(JSON.stringify({ msg: "dictation failed", error: String((error as Error)?.message ?? error).slice(0, 300) }));
      return fail("model_error", "Přepis se nepovedl, zkus to znovu.");
    }
  }

  /** Usage on top of Pi's own: message counts, speech-to-text and the fast/priority premium Pi does not price. */
  private bumpUsage(provider: string, usd: number, messages = 1): void {
    this.sql.exec(
      "INSERT INTO usage_extra (provider, messages, usd) VALUES (?, ?, ?) ON CONFLICT(provider) DO UPDATE SET messages = messages + excluded.messages, usd = usd + excluded.usd",
      provider,
      messages,
      usd,
    );
  }

  private async rootConversation(): Promise<Conversation> {
    return this.harness.root(ctxBg, { agent: { extensions: [this.mogExt] } });
  }

  private async useModel(conv: Conversation, choice: ModelChoice, role: Role): Promise<void> {
    const agent = await conv.agent(ctxBg);
    const level = thinkingLevel(choice, role);
    if (agent.model?.provider !== choice.provider || agent.model?.modelId !== choice.model || agent.thinkingLevel !== level) {
      await conv.configure({ model: { provider: choice.provider, modelId: choice.model }, thinkingLevel: level }, ctxBg);
    }
  }

  private async submitTurn(row: InputRow, input: InputRequest, transcript: string | null): Promise<Submission> {
    const role: Role = input.kind === "photo" ? "photo" : "chat";
    const choice = this.settings().roles[role];
    if (!this.hasKey(choice.provider)) throw new TurnError("Kouč nemá klíč k modelu. Přidej v Mozku klíč Anthropic nebo OpenAI.");
    if (!(await this.key(choice.provider))) throw new TurnError(`Uložený klíč ${LABEL[choice.provider]} už nejde přečíst. Zadej ho v Mozku znovu.`);
    const conv = await this.rootConversation();
    this.live = {
      requestId: row.request_id,
      replyTo: row.purpose === "user" ? row.entry_id : null,
      model: choice.model,
      role,
      fast: choice.fast === true,
      silent: row.purpose !== "user",
      segment: "",
      streamed: "",
      coachEntryId: row.coach_entry_id,
      chain: Promise.resolve(),
    };
    await this.watchLive(conv.id, this.live);
    if (row.submission_id !== null) {
      const existing = await this.harness.submission(row.submission_id as SubmissionId, ctxBg);
      if (existing) return existing;
    }
    await this.useModel(conv, choice, role);
    const content = await this.buildContent(row, input, transcript, choice);
    await this.arm({ ...this.harness.wake(), active: true });
    const submission = await conv.submit({ type: "input", content, requestId: row.request_id }, ctxBg);
    await this.write(() => {
      this.sql.exec("UPDATE inputs SET submission_id = ?, model = ? WHERE request_id = ?", submission.id, `${choice.provider}/${choice.model}`, row.request_id);
    });
    row.submission_id = submission.id;
    row.model = `${choice.provider}/${choice.model}`;
    return submission;
  }

  private async buildContent(row: InputRow, input: InputRequest, transcript: string | null, choice: ModelChoice) {
    const createdAt = row.created_at;
    const dayKey = dayKeyOf(createdAt);
    if (row.purpose === "brief") return [{ type: "text" as const, text: `[Kontext: ${this.contextLine(createdAt, "text")} ${dayDigest(this.sql, dayKey, true)}]\n${input.text ?? ""}` }];
    const screen = input.context?.screen ? `, obrazovka ${input.context.screen}` : "";
    let extra = "";
    if (input.context?.mealId) {
      const meal = getMeal(this.sql, input.context.mealId);
      if (meal) extra += ` Uživatel opravuje jídlo ${meal.id} (${meal.title}, ${mealTotals(meal).kcal} kcal) z jeho detailu: použij correct_meal.`;
    }
    if (input.context?.workoutId) {
      const w = getWorkout(this.sql, input.context.workoutId);
      if (w) extra += ` Uživatel mluví o tréninku ${w.id} (${w.title}).`;
    }
    extra += await this.write(() => offerFor(this.sql, this.now(), row.request_id));
    // The ids let the coach read a photo at full resolution (read_photo), in this turn or a later one.
    const photoIds = input.kind === "photo" ? (input.mediaIds ?? []).filter((id) => id !== input.voiceMediaId) : [];
    if (photoIds.length === 1) extra += ` Fotka ${photoIds[0]}: vidíš zmenšený náhled, drobný text přečti v plném rozlišení přes read_photo.`;
    if (photoIds.length > 1) extra += ` Fotky ${photoIds.join(", ")}: počet fotek není počet porcí. Slouč obal, etiketu i různé úhly téhož jídla. Vidíš zmenšené náhledy, drobný text přečti v plném rozlišení přes read_photo.`;
    const header = `[Kontext: ${this.contextLine(createdAt, input.kind)}${screen}. ${dayDigest(this.sql, dayKey, dayKey === dayKeyOf(this.now()))}${extra}]`;
    let said: string;
    if (input.kind === "voice") said = `Uživatel (hlasovka): ${transcript ?? ""}`;
    else if (input.kind === "photo") {
      const parts = [input.text ? `s popiskem: ${input.text}` : "", transcript ? `a k ní řekl (hlasovka): ${transcript}` : ""].filter(Boolean);
      said = parts.length ? `Uživatel poslal fotku ${parts.join(" ")}` : "Uživatel poslal fotku bez popisku.";
    }
    else said = `Uživatel: ${input.text ?? ""}`;
    const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [{ type: "text", text: `${header}\n${said}` }];
    if (input.kind === "photo") {
      for (const id of photoIds) {
        const obj = await this.env.MEDIA.get(mediaKey(id));
        if (!obj) throw new TurnError("Fotka se nenašla v úložišti.");
        const type = obj.httpMetadata?.contentType ?? "image/jpeg";
        if (type === "image/heic") {
          await obj.body.cancel();
          throw new TurnError("Fotku ve formátu HEIC zatím neumím přečíst. Pošli ji jako JPEG.");
        }
        const fitted = await fitImage(new Uint8Array(await obj.arrayBuffer()), type, IMAGE_LIMITS, this.images);
        if (fitted.kind !== "fitted") throw new TurnError("Fotku se nepodařilo zpracovat.");
        content.push(fitted.image);
      }
      if (choice.provider === "openai" || choice.provider === "anthropic") {
        // Both providers take JPEG/PNG inline; nothing else to do.
      }
    }
    return content;
  }

  private contextLine(ms: number, kind: keyof typeof KIND_CZ): string {
    return `${czechDate(calendarDate(ms))} ${hhmm(ms)} (Praha), logický den ${dayKeyOf(ms)}, vstup ${KIND_CZ[kind]}`;
  }

  // ---------- live streaming of the coach's answer ----------

  /**
   * Watches Pi's live document and turns the growing answer into `delta` events. The first callback can arrive before
   * the run exists (the model is still being configured), so the watch stops only after it has seen this turn's run end.
   */
  private async watchLive(conversationId: ConversationId, turn: LiveTurn): Promise<void> {
    const watch = await this.harness.watchDoc(LiveDoc, conversationId, ctxBg);
    if (!watch) return;
    let sawRun = false;
    watch.start(async (call) => {
      if (this.live !== turn) {
        void watch.stop();
        return;
      }
      if (call.kind !== "value") return;
      const state = call.value;
      if (state.run) sawRun = true;
      const message = state.generation?.message as { content?: { type: string; text?: string }[] } | undefined;
      const text = (message?.content ?? [])
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => c.text)
        .join("");
      turn.chain = turn.chain.then(() => this.onPartial(turn, text)).catch(() => undefined);
      await turn.chain;
      if (sawRun && !state.run) void watch.stop();
    });
  }

  /**
   * `text` is the answer of the model request in flight. While it grows, the new part goes out as a delta. Text that does
   * not continue the previous one belongs to the next request of the run (after tool calls) and starts a new paragraph.
   */
  private async onPartial(turn: LiveTurn, text: string): Promise<void> {
    if (turn.silent || this.live !== turn || text.length === 0) return;
    let delta: string;
    if (turn.segment !== "" && text.startsWith(turn.segment)) {
      if (text.length === turn.segment.length) return;
      delta = text.slice(turn.segment.length);
    } else {
      delta = turn.streamed ? `\n\n${text}` : text;
    }
    turn.segment = text;
    delta = plainDashes(delta);
    const now = this.now();
    await this.write(() => {
      if (!turn.coachEntryId) {
        turn.coachEntryId = newId("c");
        this.sql.exec("UPDATE inputs SET coach_entry_id = ? WHERE request_id = ?", turn.coachEntryId, turn.requestId);
        const entry = { seq: 0, id: turn.coachEntryId, at: isoLocal(now), type: "coach" as const, text: "", model: turn.model, streaming: true };
        putEntry(this.sql, turn.replyTo ? { ...entry, replyTo: turn.replyTo } : entry, now, turn.requestId);
      }
      appendEvent(this.sql, { type: "delta", entryId: turn.coachEntryId, text: delta }, now, turn.requestId);
    });
    turn.streamed += delta;
    this.notify();
  }

  // ---------- turn end ----------

  /** The run's answer (its assistant texts as paragraphs), the model that wrote it and the run's cost at list prices. */
  private async runText(settled: SettledSubmissionRecord): Promise<{ text: string; model?: string; cost: number }> {
    if (!settled.entry) return { text: "", cost: 0 };
    const conv = await this.harness.conversation(settled.conversationId, ctxBg);
    if (!conv) return { text: "", cost: 0 };
    const page = await conv.entries({ minEntryId: settled.entry, order: "ascending" }, 200, undefined, ctxBg);
    const parts: string[] = [];
    let model: string | undefined;
    let cost = 0;
    for (const entry of page.items as readonly EntryRecord[]) {
      for (const msg of entry.model ?? []) {
        if (msg.role !== "assistant") continue;
        model = (msg as { model?: string }).model ?? model;
        cost += Number((msg as { usage?: { cost?: { total?: number } } }).usage?.cost?.total ?? 0);
        const text = msg.content
          .filter((c): c is { type: "text"; text: string } => c.type === "text")
          .map((c) => c.text)
          .join("")
          .trim();
        if (text) parts.push(text);
      }
    }
    return { text: plainDashes(parts.join("\n\n")), model, cost };
  }

  private async finishTurn(row: InputRow, settled: SettledSubmissionRecord): Promise<void> {
    await this.live?.chain;
    const { text, model, cost } = await this.runText(settled);
    // Fast mode and priority processing cost twice the list price that Pi counts.
    const premium = this.live && this.live.requestId === row.request_id && this.live.fast ? cost : 0;
    if (settled.status !== "done") {
      const failure = await this.runFailure(settled.conversationId);
      console.error(JSON.stringify({ msg: "run unanswered", reason: settled.reason, failure: failure?.reason, detail: String(failure?.detail ?? "").slice(0, 300) }));
      const message =
        failure?.reason === "model_error" || failure?.reason === "interrupted"
          ? "Model teď neodpovídá, zkus to za chvíli."
          : failure?.reason === "no_model"
            ? "Vybraný model není dostupný. Zkontroluj nastavení v Mozku."
            : "Kouč tah nedokončil, zkus to znovu.";
      await this.failTurn(row, message, text);
      return;
    }
    const now = this.now();
    const choice = row.model ?? "";
    await this.write(() => {
      this.completeEntries(row, text || (this.hasReports(row.request_id) ? "" : "Hotovo."), model ?? choice.split("/")[1] ?? choice, now);
      this.sql.exec("UPDATE inputs SET status = 'done', finished_at = ? WHERE request_id = ?", now, row.request_id);
      this.bumpUsage(choice.split("/")[0] || "openai", premium);
      if (row.purpose === "user" && row.entry_id) {
        const input = JSON.parse(row.body) as InputRequest;
        putEntry(this.sql, this.userEntry(row.entry_id, input, row.created_at, "done", { transcript: row.transcript }), now, row.request_id);
        appendEvent(this.sql, { type: "turn", requestId: row.request_id, status: "done" }, now, row.request_id);
      }
      const changed = JSON.parse(row.changed) as Changed;
      const current = this.inputRow(row.request_id);
      const all = new Set<Changed[number]>([...changed, ...(JSON.parse(current?.changed ?? "[]") as Changed)]);
      if (all.size) appendEvent(this.sql, { type: "changed", what: [...all] }, now, row.request_id);
      pruneEvents(this.sql, row.request_id, now);
    });
    row.status = "done";
    this.notify();
  }

  private hasReports(requestId: string): boolean {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM turn_reports WHERE request_id = ?", requestId).one().n > 0;
  }

  /** Final coach entry, then the turn's report entries. Runs inside a write. */
  private completeEntries(row: InputRow, text: string, model: string, now: number): void {
    const live = this.live && this.live.requestId === row.request_id ? this.live : null;
    const coachId = live?.coachEntryId ?? this.inputRow(row.request_id)?.coach_entry_id ?? null;
    if (row.purpose === "user" && (text || coachId)) {
      const id = coachId ?? newId("c");
      const existing = coachId ? getEntry(this.sql, coachId) : undefined;
      const entry = { seq: 0, id, at: existing?.at ?? isoLocal(now), type: "coach" as const, text, model, streaming: false };
      putEntry(this.sql, row.entry_id ? { ...entry, replyTo: row.entry_id } : entry, now, row.request_id);
    }
    const reports = this.sql.exec<{ report: string }>("SELECT report FROM turn_reports WHERE request_id = ? ORDER BY id", row.request_id).toArray();
    const seen = new Set<string>();
    for (const r of reports) {
      const ref = JSON.parse(r.report) as MealReportRef;
      const key = ref.kind === "meal" ? `m:${ref.mealId}` : ref.kind === "workout" ? `w:${ref.workoutId}` : `i:${seen.size}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const report = this.renderReport(ref);
      if (!report || row.purpose !== "user" || !row.entry_id) continue;
      putEntry(this.sql, { seq: 0, id: newId("rep"), at: isoLocal(now), type: "report", replyTo: row.entry_id, report }, now, row.request_id);
    }
    this.sql.exec("DELETE FROM turn_reports WHERE request_id = ?", row.request_id);
  }

  private refreshCards(ref: Exclude<MealReportRef, {kind:"inline"}>, now: number) {
    const field = ref.kind === "meal" ? "mealId" : "workoutId";
    const id = ref.kind === "meal" ? ref.mealId : ref.workoutId;
    const entries = this.sql.exec<{data:string}>(
      `SELECT data FROM entries WHERE json_extract(data, '$.report.${field}') = ? ORDER BY seq`, id
    ).toArray();
    const report = this.renderReport(ref);
    if (!report) return;
    for (const row of entries) {
      const entry = JSON.parse(row.data) as ThreadPage["entries"][number];
      if (entry.type === "report") putEntry(this.sql, { ...entry, report }, now);
    }
  }

  private renderReport(ref: MealReportRef): Report | null {
    if (ref.kind === "inline") return ref.report;
    if (ref.kind === "meal") {
      const meal = getMeal(this.sql, ref.mealId);
      if (!meal) return { kind: "note", title: "Jídlo smazáno", body: "Jídlo už v deníku není." };
      return mealReport(meal, dayTotals(mealsOfDay(this.sql, meal.dayKey)), profileOf(this.sql).targets);
    }
    const w = getWorkout(this.sql, ref.workoutId);
    if (!w) return { kind: "note", title: "Trénink odstraněn", body: "Poslední cvik byl odebrán." };
    const workout = toWorkout(w, allWorkouts(this.sql));
    const report: WorkoutReport = {
      kind: "workout",
      workoutId: w.id,
      title: w.title,
      exercises: workout.exercises,
      chips: [{ id: `c_${w.id}_open`, label: "Detail tréninku", action: { type: "open", route: `/fitko/${w.id}` } }],
    };
    if (w.effort !== undefined) report.effort = w.effort;
    if (w.durationMin !== undefined) report.durationMin = w.durationMin;
    return report;
  }

  private async runFailure(conversationId: ConversationId): Promise<{ reason: string; detail?: string } | undefined> {
    const live = await this.harness.snapshot(LiveDoc, conversationId, ctxBg).catch(() => undefined);
    const failure = (live as { runFailure?: { reason: string; detail?: string } } | undefined)?.runFailure;
    return failure;
  }

  private async failTurn(row: InputRow, message: string, partialText = ""): Promise<void> {
    await this.live?.chain;
    const now = this.now();
    await this.write(() => {
      this.completeEntries(row, partialText, (row.model ?? "").split("/")[1] ?? "", now);
      this.sql.exec("UPDATE inputs SET status = 'error', error = ?, finished_at = ? WHERE request_id = ?", message, now, row.request_id);
      if (row.purpose === "user" && row.entry_id) {
        const input = JSON.parse(row.body) as InputRequest;
        putEntry(this.sql, this.userEntry(row.entry_id, input, row.created_at, "error", { transcript: row.transcript, error: message }), now, row.request_id);
        appendEvent(this.sql, { type: "turn", requestId: row.request_id, status: "error", error: message }, now, row.request_id);
      }
      const current = this.inputRow(row.request_id);
      const changed = JSON.parse(current?.changed ?? "[]") as Changed;
      if (changed.length) appendEvent(this.sql, { type: "changed", what: changed }, now, row.request_id);
      pruneEvents(this.sql, row.request_id, now);
    });
    row.status = "error";
    this.notify();
  }

  // ---------- tools (called by the agent through Pi) ----------

  private toolHost(): TurnTools {
    return {
      logMeal: (key, args) => this.toolLogMeal(key, args),
      correctMeal: (key, args) => this.toolCorrectMeal(key, args),
      logWorkout: (key, args) => this.toolLogWorkout(key, args),
      logWeight: (key, args) => this.toolLogWeight(key, args),
      getTargets: async () => ({ text: targetsText(this.sql, this.now()) }),
      setTargets: (key, args) => this.toolSetTargets(key, args),
      remember: (key, args) => this.toolRemember(key, args.text),
      forget: (key, args) => this.toolForget(key, args.id),
      suggestNextMeal: (key, args) => this.toolSuggest(key, args),
      control: (key, run) => this.control(key, run),
      look: async (run) => ({ text: run(this.controlCtx()) }),
      reopenDay: (key, dayKey) => this.toolReopenDay(key, dayKey),
      getDay: async (args) => {
        const today = dayKeyOf(this.now());
        const day = args.dayKey ?? today;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { text: "dayKey musí být YYYY-MM-DD.", isError: true };
        const meals = mealsOfDay(this.sql, day).map(m => ({
          id: m.id, title: m.title, fraction: m.eatenFraction, totals: mealTotals(m),
          choices: m.drivers.map(d => [d.label, d.options.find(o => o.selected)?.label]),
          items: m.items.map(({name,portion,kcal,p,c,f,fiber,tag})=>({name,portion,kcal,p,c,f,fiber,tag}))
        }));
        return { text: [dayDigest(this.sql, day, day === today), "Položky před násobením fraction, totals po něm:", JSON.stringify(meals), history(this.sql, {dayKey: day})].join("\n") };
      },
      searchFood: (key, args, signal) => this.toolSearchFood(key, args, signal),
      searchWeb: (key, args, signal) => this.toolSearchWeb(key, args.request, signal),
      readPhoto: (key, args, signal) => this.toolReadPhoto(key, args, signal),
      getPantry: async (args) => {
        if (!validPantryRange(args)) return {text:"Zkontroluj rozsah dat YYYY-MM-DD.",isError:true};
        await this.rohlik.sync(!!args.refresh && !args.offset);
        const page = readPantry(this.sql,this.now(),args);
        return {text:JSON.stringify({...page,connection:this.rohlik.status()})};
      },
      updatePantry: (key, args) => this.toolTx(key, () => {
        const {row,requestId} = this.turnRef();
        if (row?.purpose !== "user" || !((JSON.parse(row.body) as InputRequest).text || row.transcript)) {
          return {text:"Změnu zásob musí uživatel výslovně napsat nebo říct.",isError:true};
        }
        const result = editPantry(this.sql,this.now(),args);
        if (!result.isError) this.addChanged(requestId,["today"],this.now());
        return result;
      }),
      getFoodPlan: async () => {
        await this.rohlik.sync();
        const now = this.now(), day = dayKeyOf(now);
        const view = dayView(this.sql, day);
        return { text: JSON.stringify(mealPlan(this.sql, day, view.totals, view.targets, pantryForPlan(this.sql, now))) };
      },
      requestExercisePhoto: (key, name) => this.toolTx(key, () => {
        const status = queuePhoto(this.sql, name, "coach");
        const text = {
          off: "Ukázky s podobou uživatele jsou vypnuté nebo chybí mog ikona. Zapnout je jde v Mozku. V sekci Ukázky cviků a u cviku je běžná ilustrace, pokud ji cvik má.", ready: "Osobní ukázka už je hotová.",
          queued: "Zařazeno. Ukázka se připraví na pozadí.", pending: "Ukázka se už připravuje.",
          invalid: "Uveď jen stručný anglický název cviku.",
        }[status];
        return {text, isError:status === "invalid"};
      }),
      correctWorkout: (key, args) => this.toolCorrectWorkout(key, args),
      getTraining: async (args) => {
        const next = nextWorkout(this.sql, this.now());
        return { text: `Další plán: ${JSON.stringify(next)}\nZápisy (kg × opakování): ${history(this.sql,args)}` };
      },
      profile: () => profileOf(this.sql),
      memoryText: () => {
        const rows = this.sql.exec<{ id: string; text: string }>("SELECT id, text FROM memory ORDER BY at").toArray();
        return rows.length ? `Co si o uživateli pamatuješ (id: text):\n${rows.map((r) => `${r.id}: ${r.text}`).join("\n")}` : "Zatím si nic nepamatuješ.";
      },
      fast: (modelId) => {
        const choice = this.settings().roles[this.live?.role ?? "chat"];
        return choice.fast === true && choice.model === modelId;
      },
    };
  }

  /**
   * The app's recipes, purchases and Kalorické tabulky in one search (an id of an own item skips the site). The text is
   * stored under the task key like a web lookup, so a replay after a crash hands the coach the same lines.
   */
  private async toolSearchFood(key: string, args: { query: string; limit?: number | null }, signal?: AbortSignal): Promise<ToolOutcome> {
    const stored = toolResult<ToolOutcome>(this.sql, key);
    if (stored) return stored;
    const query = String(args.query ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
    if (!query) return { text: "Chybí, co hledat.", isError: true };
    const limit = clamp(Math.round(typeof args.limit === "number" && Number.isFinite(args.limit) ? args.limit : 5), 1, KT_FETCH);
    const own = searchFood(query, limit);
    const purchased = purchaseSearch(this.sql, query, limit);
    const exact = purchasedId(this.sql, query);
    const kt = foodById(query) || exact ? null : await ktLookUp(this.sql, ktFor(this.fake), query, this.now(), (fn) => this.write(fn), signal);
    const outcome: ToolOutcome = { text: purchased + (exact ? "" : searchText(own, kt, limit)) };
    await this.write(() => saveToolResult(this.sql, key, outcome, this.now()));
    return outcome;
  }

  /**
   * One web lookup per tool task. The answer is stored under the task key like other tool results, so a replay after a
   * crash returns it without paying again. A failed lookup stores nothing and tells the coach to estimate without it.
   */
  private async toolSearchWeb(key: string, request: string, signal?: AbortSignal): Promise<ToolOutcome> {
    const stored = toolResult<ToolOutcome>(this.sql, key);
    if (stored) return stored;
    const query = request.trim().slice(0, 500);
    if (!query) return { text: "Chybí, co hledat.", isError: true };
    const provider = this.lookupProvider();
    if (!provider) return { text: "Hledání na webu potřebuje klíč Anthropic nebo OpenAI a uživatel žádný připojený nemá. Odhadni jídlo bez něj.", isError: true };
    const searcher = searcherFor(provider, await this.key(provider), this.fake);
    try {
      const answer = await searcher.search(query, czechDate(calendarDate(this.now())), signal);
      const outcome: ToolOutcome = { text: answerText(answer) };
      await this.write(() => {
        saveToolResult(this.sql, key, outcome, this.now());
        this.bumpUsage(provider, answer.usd, 0);
      });
      return outcome;
    } catch (err) {
      if (!(err instanceof WebSearchError)) throw err;
      console.error("search_web failed", err.message);
      if (err.usd > 0) await this.write(() => this.bumpUsage(provider, err.usd, 0));
      return { text: `Hledání na webu selhalo (${err.message}). Odhadni jídlo bez něj.`, isError: true };
    }
  }

  /**
   * One full-resolution read of a stored photo per tool task, stored under the task key like a web lookup, so a replay
   * after a crash returns it without paying again. Only an image from storage goes out, with the coach's question; the
   * diary stays here. A failed read stores nothing and points the coach to the preview or a web lookup.
   */
  private async toolReadPhoto(key: string, args: { photo: string; question: string }, signal?: AbortSignal): Promise<ToolOutcome> {
    const stored = toolResult<ToolOutcome>(this.sql, key);
    if (stored) return stored;
    const id = args.photo.trim();
    const question = args.question.trim().slice(0, 500);
    if (!question) return { text: "Chybí, co na fotce přečíst.", isError: true };
    if (!MEDIA_ID.test(id)) return { text: "Id fotky musí být m_ a UUID z hranaté závorky u zprávy.", isError: true };
    const provider = this.lookupProvider();
    if (!provider) return { text: "Čtení v plném rozlišení potřebuje klíč Anthropic nebo OpenAI a uživatel žádný připojený nemá. Vycházej z náhledu, u nejasné etikety popros o přepsání hodnot.", isError: true };
    const obj = await this.env.MEDIA.get(mediaKey(id));
    const type = obj?.httpMetadata?.contentType ?? "";
    if (!obj || !IMAGE_TYPES.has(type) || type === "image/heic") {
      await obj?.body.cancel();
      return { text: "Fotka s tímhle id v úložišti není, nebo ji neumím přečíst (HEIC, zvuk).", isError: true };
    }
    const fitted = await fitImage(new Uint8Array(await obj.arrayBuffer()), type, READ_LIMITS, this.images);
    if (fitted.kind !== "fitted") return { text: "Fotku se nepodařilo zpracovat.", isError: true };
    const reader = photoReaderFor(provider, await this.key(provider), this.fake);
    try {
      const answer = await reader.read(fitted.image, question, signal);
      const outcome: ToolOutcome = { text: answer.text };
      await this.write(() => {
        saveToolResult(this.sql, key, outcome, this.now());
        this.bumpUsage(provider, answer.usd, 0);
      });
      return outcome;
    } catch (err) {
      if (!(err instanceof PhotoReadError)) throw err;
      console.error("read_photo failed", err.message);
      if (err.usd > 0) await this.write(() => this.bumpUsage(provider, err.usd, 0));
      return { text: `Čtení fotky selhalo (${err.message}). Vycházej z náhledu, u baleného výrobku zkus search_web.`, isError: true };
    }
  }

  /**
   * Runs a tool's writes once per Pi tool task (`key` = task id): the effect and its result commit together, so a
   * replay after a crash returns the stored result and changes nothing. Errors are not stored; they change nothing.
   */
  private async toolTx(key: string, fn: () => ToolOutcome): Promise<ToolOutcome> {
    const outcome = await this.write(() => {
      const stored = toolResult<ToolOutcome>(this.sql, key);
      if (stored) return stored;
      const result = fn();
      if (!result.isError) saveToolResult(this.sql, key, result, this.now());
      return result;
    });
    this.notify();
    return outcome;
  }

  private turnRef(): { row: InputRow | undefined; refMs: number; requestId: string | null } {
    const row = this.currentInput();
    return { row, refMs: row?.created_at ?? this.now(), requestId: row?.request_id ?? null };
  }

  private addChanged(requestId: string | null, what: Changed, now: number): void {
    if (!requestId) {
      appendEvent(this.sql, { type: "changed", what }, now);
      return;
    }
    const row = this.inputRow(requestId);
    const set = new Set<Changed[number]>([...(JSON.parse(row?.changed ?? "[]") as Changed), ...what]);
    this.sql.exec("UPDATE inputs SET changed = ? WHERE request_id = ?", JSON.stringify([...set]), requestId);
  }

  private queueReport(requestId: string | null, ref: MealReportRef): void {
    if (requestId) this.sql.exec("INSERT INTO turn_reports (request_id, report) VALUES (?, ?)", requestId, JSON.stringify(ref));
  }

  private bumpMascot(key: MascotKey, dayKey: string): void {
    const counters = getKv<Record<string, number>>(this.sql, "mascot_counters") ?? {};
    const prev = getKv<{ key: string; counter: number }>(this.sql, "mascot");
    let n = (counters[key] ?? -1) + 1;
    if (prev && prev.key === key && prev.counter === n) n++;
    counters[key] = n;
    setKv(this.sql, "mascot_counters", counters);
    setKv(this.sql, "mascot", { key, counter: n, dayKey });
  }

  /**
   * Adds XP rows; on a new rank writes the system entry and sets the mascot to the promotion line.
   * Returns true on a promotion, so the caller keeps that line instead of its own. Runs inside a write.
   */
  private awardXp(rows: Parameters<typeof addXp>[1][], now: number): boolean {
    if (rows.length === 0) return false;
    const before = rank(totalXp(this.sql));
    for (const r of rows) addXp(this.sql, r);
    const after = rank(totalXp(this.sql));
    if (after.id === before.id) return false;
    putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text: `Postup na ${after.name.toLowerCase()}` }, now);
    this.bumpMascot("promoted", dayKeyOf(now));
    return true;
  }

  private cleanItems(items: ItemArgs[]): StoredItem[] {
    return items.map((it, i) => {
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0);
      const kcal = Math.round(num(it.kcal));
      const low = Math.round(Math.min(num(it.low), kcal));
      const high = Math.round(Math.max(num(it.high), kcal));
      const item: StoredItem = {
        id: `i_${i + 1}`,
        name: plainDashes(String(it.name ?? "").trim() || "Položka"),
        kcal,
        range: { low, high },
        p: round(num(it.p)),
        c: round(num(it.c), 1),
        f: round(num(it.f)),
        fiber: round(num(it.fiber)),
        portion: plainDashes(String(it.portion ?? "").trim() || "porce"),
      };
      const nutrients = cleanNutrients(it.nutrients);
      if (nutrients) item.nutrients = nutrients;
      if (it.sugars != null && Number.isFinite(it.sugars) && it.sugars >= 0) {
        item.sugars = Math.min(item.c, round(it.sugars, 1));
      }
      if (it.freeSugars != null && Number.isFinite(it.freeSugars) && it.freeSugars >= 0) {
        item.freeSugars = Math.min(item.sugars ?? item.c, round(it.freeSugars, 1));
      } else if (item.sugars === 0) {
        item.freeSugars = 0;
      }
      const db = foodById(it.dbId ?? undefined);
      if (db) item.dbId = db.id;
      else if (it.dbId) item.dbId = purchasedId(this.sql, it.dbId);
      if (it.tag === "leftover" || it.tag === "drink") item.tag = it.tag;
      if (it.note) item.note = plainDashes(it.note);
      return item;
    });
  }

  private cleanDrivers(drivers: LogMealArgs["drivers"], mealId: string): StoredMeal["drivers"] {
    return (drivers ?? []).map((d, i) => {
      const options = (d.options ?? []).map((o, j) => ({
        id: `o_${i + 1}_${j + 1}`,
        label: plainDashes(String(o.label ?? "")),
        kcalDelta: Math.round(Number.isFinite(o.kcalDelta) ? o.kcalDelta : 0),
        ...(o.proteinDelta != null && Number.isFinite(o.proteinDelta) ? { proteinDelta: round(o.proteinDelta, 1) } : {}),
        ...(o.fatDelta != null && Number.isFinite(o.fatDelta) ? { fatDelta: round(o.fatDelta, 1) } : {}),
        ...(o.fiberDelta != null && Number.isFinite(o.fiberDelta) ? { fiberDelta: round(o.fiberDelta, 1) } : {}),
        ...(o.carbsDelta != null && Number.isFinite(o.carbsDelta) ? { carbsDelta: round(o.carbsDelta, 1) } : {}),
        ...(o.sugarsDelta != null && Number.isFinite(o.sugarsDelta) ? { sugarsDelta: round(o.sugarsDelta, 1) } : {}),
        ...(o.freeSugarsDelta != null && Number.isFinite(o.freeSugarsDelta) ? { freeSugarsDelta: round(o.freeSugarsDelta, 1) } : {}),
        selected: o.selected === true,
      }));
      if (options.length && options.filter((o) => o.selected).length !== 1) {
        const zero = options.findIndex((o) => o.kcalDelta === 0);
        options.forEach((o, j) => (o.selected = j === (zero >= 0 ? zero : 0)));
      }
      return { id: `d_${mealId.slice(2, 8)}_${i + 1}`, label: plainDashes(String(d.label ?? "")), options };
    });
  }

  private leftoverOf(
    args: { label: string; offerTomorrow: boolean; plannedAt?: string | null } | null | undefined,
    eatenFraction: number,
    refMs: number,
  ): StoredMeal["leftover"] {
    if (!args) return eatenFraction < 1 ? { fraction: round(1 - eatenFraction, 2), label: `Zbytek ${fractionLabel(1 - eatenFraction)}`, offerTomorrow: false } : undefined;
    const leftover: NonNullable<StoredMeal["leftover"]> = {
      fraction: eatenFraction < 1 ? round(1 - eatenFraction, 2) : 0,
      label: plainDashes(args.label || `Zbytek ${fractionLabel(1 - eatenFraction)}`),
      offerTomorrow: args.offerTomorrow === true,
    };
    const planned = resolveTime(args.plannedAt, refMs, "future");
    if (planned !== null) leftover.plannedAt = planned;
    return leftover;
  }

  private async toolLogMeal(key: string, args: LogMealArgs): Promise<ToolOutcome> {
    if (!Array.isArray(args.items) || args.items.length === 0) return { text: "Jídlo potřebuje aspoň jednu položku.", isError: true };
    const { row, refMs, requestId } = this.turnRef();
    const input = row ? (JSON.parse(row.body) as InputRequest) : undefined;
    const at = resolveTime(args.at, refMs, "past") ?? refMs;
    const eatenFraction = clamp(typeof args.eatenFraction === "number" && Number.isFinite(args.eatenFraction) ? args.eatenFraction : 1, 0, 1);
    const id = newId("m");
    const drivers = this.cleanDrivers(args.drivers, id);
    const chips = (args.chips ?? [])
      .map((c) => {
        const d = drivers[c.driver];
        const o = d?.options[c.option];
        return d && o ? { label: plainDashes(c.label), driverId: d.id, optionId: o.id } : null;
      })
      .filter((c): c is StoredMeal["chips"][number] => c !== null);
    const meal: StoredMeal = {
      id,
      at,
      dayKey: dayKeyOf(at),
      title: plainDashes(args.title?.trim() || "Jídlo"),
      source: input?.kind ?? "text",
      confidence: args.confidence === "low" || args.confidence === "high" ? args.confidence : "mid",
      items: this.cleanItems(args.items),
      eatenFraction,
      leftover: this.leftoverOf(args.leftover, eatenFraction, refMs),
      drivers,
      chips,
    };
    if (requestId) meal.requestId = requestId;
    if (input?.kind === "photo" && input.mediaIds?.[0]) meal.photoMediaId = input.mediaIds[0];
    const now = this.now();
    return this.toolTx(key, () => {
      putMeal(this.sql, meal, now);
      const xp = countXp(this.sql, meal.dayKey, "meal") < XP.mealCap ? [{ id: `xp_meal_${meal.id}`, dayKey: meal.dayKey, at: now, source: "meal", ref: meal.id, label: "Jídlo", xp: rulesOf(this.sql).xp.meal }] : [];
      const promoted = this.awardXp(xp, now);
      const t = mealTotals(meal);
      if (!promoted) this.bumpMascot(meal.leftover && meal.leftover.fraction > 0 ? "leftover" : t.p >= 30 ? "mealProtein" : "meal", meal.dayKey);
      // A suggestion is for the next meal: whatever is logged after it, eaten as suggested or not, settles it.
      const settled = this.sql
        .exec<{ title: string }>("UPDATE briefs SET status = 'done' WHERE day_key = ? AND status IN ('active', 'accepted') AND at <= ? RETURNING title", meal.dayKey, meal.at)
        .toArray();
      this.queueReport(requestId, { kind: "meal", mealId: meal.id });
      this.addChanged(requestId, ["today", "progress"], now);
      const gone = settled.length ? ` Návrh ${settled.map((b) => `„${b.title}“`).join(", ")} tím zmizel z obrazovky Dnes.` : "";
      const result: ToolOutcome = { text: `Uloženo ${meal.id} (${hhmm(meal.at)}, den ${meal.dayKey}): ${t.kcal} kcal (${t.range.low}-${t.range.high}), B ${t.p} g.${gone} ${dayDigest(this.sql, meal.dayKey, meal.dayKey === dayKeyOf(now))}` };
      return result;
    });
  }

  private async toolCorrectMeal(key: string, args: CorrectMealArgs): Promise<ToolOutcome> {
    const meal = getMeal(this.sql, args.mealId);
    if (!meal) return { text: `Jídlo ${args.mealId} neexistuje nebo je smazané.`, isError: true };
    const { refMs, requestId } = this.turnRef();
    const now = this.now();
    if (args.deleted) {
      return this.toolTx(key, () => {
        putMeal(this.sql, meal, now, true);
        this.refreshCards({kind:"meal", mealId:meal.id}, now);
        if (!isDayClosed(this.sql, meal.dayKey)) this.sql.exec("DELETE FROM xp WHERE source = 'meal' AND ref = ?", meal.id);
        this.queueReport(requestId, { kind: "inline", report: { kind: "note", title: "Jídlo smazáno", body: meal.title } });
        this.addChanged(requestId, ["today", "progress"], now);
        return { text: `Smazáno ${meal.id}. ${dayDigest(this.sql, meal.dayKey, meal.dayKey === dayKeyOf(now))}` };
      });
    }
    if (args.title) meal.title = plainDashes(args.title);
    const at = resolveTime(args.at, refMs, "past");
    if (at !== null) {
      meal.at = at;
      meal.dayKey = dayKeyOf(at);
    }
    if (args.confidence) meal.confidence = args.confidence;
    if (args.items && args.items.length) meal.items = this.cleanItems(args.items);
    if (typeof args.eatenFraction === "number" && Number.isFinite(args.eatenFraction)) {
      meal.eatenFraction = clamp(args.eatenFraction, 0, 1);
      if (args.leftover === undefined) meal.leftover = this.leftoverOf(meal.leftover ? { label: meal.leftover.label, offerTomorrow: meal.leftover.offerTomorrow } : null, meal.eatenFraction, refMs);
    }
    if (args.leftover === null) delete meal.leftover;
    else if (args.leftover) meal.leftover = this.leftoverOf(args.leftover, meal.eatenFraction, refMs);
    if (args.drivers) {
      meal.drivers = this.cleanDrivers(args.drivers, meal.id);
      meal.chips = [];
    }
    return this.toolTx(key, () => {
      putMeal(this.sql, meal, now);
      this.refreshCards({kind:"meal", mealId:meal.id}, now);
      this.queueReport(requestId, { kind: "meal", mealId: meal.id });
      this.addChanged(requestId, ["today", "progress"], now);
      const t = mealTotals(meal);
      return { text: `Opraveno ${meal.id}: ${t.kcal} kcal (${t.range.low}-${t.range.high}), B ${t.p} g. ${dayDigest(this.sql, meal.dayKey, meal.dayKey === dayKeyOf(now))}` };
    });
  }

  private async toolCorrectWorkout(key: string, args: Edit): Promise<ToolOutcome> {
    const { requestId } = this.turnRef();
    return this.toolTx(key, () => {
      const now = this.now();
      const result = editExercise(this.sql, args.workoutId, args, now);
      if (result.error) return { text: result.error, isError: true };
      if (args.action === "rename" && result.workout) queuePhoto(this.sql, result.workout.exercises[args.position-1].name);
      const ref = {kind: "workout", workoutId: args.workoutId} as const;
      this.refreshCards(ref, now);
      this.queueReport(requestId, ref);
      this.addChanged(requestId, ["today", "training", "progress"], now);
      return { text: "Opraveno. Aktuální stav: " + history(this.sql, ref) };
    });
  }

  /** XP for a saved workout and its new records, at most `XP.recordCap` of them. Safe to repeat. Runs inside a write. */
  private awardWorkout(w: StoredWorkout, now: number): Workout {
    const { dayKey } = w;
    const view = toWorkout(w, allWorkouts(this.sql));
    const records = view.exercises.filter((e) => e.badge?.kind === "record");
    const xp: Parameters<typeof addXp>[1][] = [{ id: `xp_workout_${w.id}`, dayKey, at: now, source: "workout", ref: w.id, label: "Trénink", xp: rulesOf(this.sql).xp.workout }];
    const already = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM xp WHERE source = 'record' AND ref LIKE ?", `${w.id}:%`).one().n;
    let room = XP.recordCap - already;
    for (const r of records) {
      const id = `xp_rec_${w.id}_${r.name}`;
      const exists = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM xp WHERE id = ?", id).one().n > 0;
      if (exists || room <= 0) continue;
      xp.push({ id, dayKey, at: now, source: "record", ref: `${w.id}:${r.name}`, label: `Rekord: ${r.name}`, xp: rulesOf(this.sql).xp.record });
      room--;
    }
    if (!this.awardXp(xp, now)) this.bumpMascot(records.length ? "record" : "workout", dayKey);
    return view;
  }

  /**
   * One set from a tap in Fitko, or taking one back. No model is involved, so it works while the coach is busy or out of
   * credit. The app sends sets one by one in the order they were done, possibly hours later, and may repeat any of them.
   */
  async logSet(body: unknown): Promise<RouteResult<{ ok: true; workoutId: string | null }>> {
    const okId = (v: unknown): v is string => typeof v === "string" && /^[\w-]{8,80}$/.test(v);
    if (!isRecord(body) || !okId(body.requestId)) return fail("bad_request", "Chybí requestId.");
    const now = this.now();
    const at = parseIsoWithOffset(body.at);
    if (at === null || at > now + 10 * 60_000 || at < now - 14 * 86_400_000) return fail("bad_request", "Neplatný čas série.");
    const { requestId, undo } = body;
    const name = typeof body.exercise === "string" ? canonicalExercise(body.exercise.slice(0, 100)) : "";
    const kg = Number(body.kg), reps = Number(body.reps);
    if (undo !== undefined ? !okId(undo) : !name || typeof body.kg !== "number" || !(kg >= 0 && kg <= 500) || !Number.isInteger(body.reps) || reps < 1 || reps > 200) {
      return fail("bad_request", "Série potřebuje cvik, váhu do 500 kg a 1 až 200 opakování.");
    }
    const result = await this.write(() => {
      const key = `set:${requestId}`;
      const done = toolResult<{ workoutId: string | null }>(this.sql, key);
      if (done) return done;
      const workoutId = undo !== undefined ? this.removeSet(String(undo), now) : this.addSet({ id: requestId, at, name, kg: round(kg, 2), reps, title: body.title }, now);
      saveToolResult(this.sql, key, { workoutId }, now);
      if (workoutId) {
        this.refreshCards({ kind: "workout", workoutId }, now);
        appendEvent(this.sql, { type: "changed", what: ["training", "today", "progress"] }, now);
      }
      return { workoutId };
    });
    await this.arm(this.harness.wake());
    this.notify();
    return ok({ ok: true, workoutId: result.workoutId });
  }

  private addSet(set: { id: string; at: number; name: string; kg: number; reps: number; title: unknown }, now: number): string {
    const dayKey = dayKeyOf(set.at);
    const letter = planLetterOf(typeof set.title === "string" ? set.title : "");
    const title = letter ? `Trénink ${letter}` : "Trénink";
    // One visit is one workout: sets join what is already logged that day, dictated or tapped. A walk logged alone stays apart.
    const w: StoredWorkout = workoutsOfDay(this.sql, dayKey).reverse().find((x) => x.exercises.some((e) => exerciseDef(e.name)?.step !== 0))
      ?? { id: newId("w"), at: set.at, dayKey, title, exercises: [] };
    if (letter && w.title === "Trénink") w.title = title;
    let ex = w.exercises.find((e) => e.name === set.name);
    if (!ex) w.exercises.push((ex = { name: set.name, sets: [] }));
    ex.sets.push({ kg: set.kg, reps: set.reps, id: set.id });
    putWorkout(this.sql, w, now);
    queuePhoto(this.sql, set.name);
    this.awardWorkout(w, now);
    return w.id;
  }

  private removeSet(id: string, now: number): string | null {
    for (const w of allWorkouts(this.sql).reverse()) {
      for (const [i, ex] of w.exercises.entries()) {
        const n = ex.sets.findIndex((s) => s.id === id);
        if (n < 0) continue;
        const at = { position: i + 1, name: ex.name, sets: ex.sets.length };
        editExercise(this.sql, w.id, ex.sets.length > 1 ? { ...at, action: "remove_set", setNumber: n + 1 } : { ...at, action: "remove" }, now);
        const left = getWorkout(this.sql, w.id);
        if (left) this.awardWorkout(left, now); // the record may still stand on another set
        return w.id;
      }
    }
    return null; // already gone, for example the coach rewrote the exercise
  }

  private async toolLogWorkout(key: string, args: LogWorkoutArgs): Promise<ToolOutcome> {
    if (!Array.isArray(args.exercises) || args.exercises.length === 0) return { text: "Trénink potřebuje aspoň jeden cvik se sérií.", isError: true };
    const { row, refMs, requestId } = this.turnRef();
    const at = resolveTime(args.at, refMs, "past") ?? refMs;
    const dayKey = dayKeyOf(at);
    const letter = planLetterOf(args.title ?? "");
    const title = letter ? `Trénink ${letter}` : plainDashes(args.title?.trim() || "Trénink");
    const now = this.now();
    const exercises = args.exercises
      .map((ex) => ({
        name: canonicalExercise(String(ex.name ?? "")),
        sets: (ex.sets ?? [])
          .filter((s) => Number.isFinite(s.kg) && Number.isFinite(s.reps) && s.reps > 0)
          .map((s) => {
            const set: StoredWorkout["exercises"][number]["sets"][number] = { kg: round(Math.max(0, s.kg), 2), reps: Math.round(s.reps) };
            if (typeof s.rir === "number" && Number.isFinite(s.rir)) set.rir = Math.max(0, Math.round(s.rir));
            if (s.toFailure === true) set.toFailure = true;
            return set;
          }),
      }))
      .filter((ex) => ex.name && ex.sets.length);
    if (exercises.length === 0) return { text: "Žádná platná série (kg a opakování).", isError: true };
    return this.toolTx(key, () => {
      const existing = args.workoutId ? getWorkout(this.sql, args.workoutId)
        : workoutsOfDay(this.sql, dayKey).find((w) => w.title.toLowerCase() === title.toLowerCase());
      if (args.workoutId && (!existing || existing.dayKey !== dayKey))
        return {text: "Nesedí trénink a datum. Ověř přes get_training, při doplnění staršího tréninku zadej i původní at.", isError:true};
      if (new Set(exercises.map(e => e.name.toLowerCase())).size !== exercises.length)
        return {text:"Stejný cvik je v požadavku dvakrát. Pošli ho jednou se všemi sériemi.", isError:true};
      const w: StoredWorkout = existing ?? { id: newId("w"), at, dayKey, title, exercises: [] };
      for (const ex of exercises) {
        const i = w.exercises.findIndex((e) => e.name.toLowerCase() === ex.name.toLowerCase());
        if (i >= 0 && ex.sets.length < w.exercises[i].sets.length)
          return {text:"Chybí dřívější série. Ověř get_training a pošli všechny. K odebrání série použij correct_workout.", isError:true};
        if (i >= 0) w.exercises[i] = ex;
        else w.exercises.push(ex);
      }
      if (typeof args.effort === "number" && Number.isFinite(args.effort)) w.effort = clamp(Math.round(args.effort), 1, 5);
      if (typeof args.durationMin === "number" && Number.isFinite(args.durationMin) && args.durationMin > 0) w.durationMin = Math.round(args.durationMin);
      if (args.coachNote?.title) w.coachNote = { title: plainDashes(args.coachNote.title), body: plainDashes(args.coachNote.body ?? "") };
      if (!w.transcriptEntryId && row?.entry_id && row.purpose === "user") w.transcriptEntryId = row.entry_id;
      putWorkout(this.sql, w, now);
      for (const e of exercises) queuePhoto(this.sql, e.name);
      const view = this.awardWorkout(w, now);
      this.queueReport(requestId, { kind: "workout", workoutId: w.id });
      this.addChanged(requestId, ["today", "training", "progress"], now);
      const summary = view.exercises.map((e) => `${e.name} ${e.sets.map((s) => `${czNum(s.kg, 2)}×${s.reps}${s.toFailure ? "!" : ""}`).join(", ")}${e.badge ? ` [${e.badge.label}]` : ""}`).join("; ");
      return { text: `Uloženo ${w.id} ${w.title} (${dayKey}): ${summary}.${w.effort ? ` Námaha ${w.effort}/5.` : ""}` };
    });
  }

  private async toolLogWeight(key: string, args: { kg: number; at?: string | null }): Promise<ToolOutcome> {
    if (!Number.isFinite(args.kg) || args.kg < 30 || args.kg > 250) return { text: "Váha musí být v kg mezi 30 a 250.", isError: true };
    const { refMs, requestId } = this.turnRef();
    const at = resolveTime(args.at, refMs, "past") ?? refMs;
    const dayKey = dayKeyOf(at);
    const now = this.now();
    return this.toolTx(key, () => {
      this.sql.exec("INSERT INTO weights (id, day_key, at, kg) VALUES (?, ?, ?, ?)", newId("wt"), dayKey, at, round(args.kg, 2));
      if (!this.awardXp([{ id: `xp_weight_${dayKey}`, dayKey, at: now, source: "weight", label: "Vážení", xp: rulesOf(this.sql).xp.weight }], now)) this.bumpMascot("weight", dayKey);
      const trend = weightTrend(weightPoints(this.sql));
      const change = trendChange(trend, 7);
      const report: Report = { kind: "weight", kg: round(args.kg, 1) };
      if (change !== null) report.trend7d = change;
      this.queueReport(requestId, { kind: "inline", report });
      this.addChanged(requestId, ["today", "progress"], now);
      return { text: `Váha ${czNum(args.kg, 1)} kg zapsána (${dayKey}).${change !== null ? ` Trend za 7 dní ${change > 0 ? "+" : ""}${czNum(change, 1)} kg.` : ""}` };
    });
  }

  /** The person wrote or dictated this turn, so it may carry their wish. A photo or a background job does not. */
  private spoken(): boolean {
    const { row } = this.turnRef();
    return row?.purpose === "user" && !!((JSON.parse(row.body) as InputRequest).text || row.transcript);
  }

  private controlCtx(): Ctx {
    return { sql: this.sql, now: this.now(), refMs: this.turnRef().refMs, settings: this.settings(), patchSettings: (patch) => this.applySettings(patch) };
  }

  /** One change from controls.ts: once per tool call, only on the person's words, all or nothing. */
  private control(key: string, run: (c: Ctx) => Control): Promise<ToolOutcome> {
    return this.toolTx(key, () => {
      if (!this.spoken()) return { text: "Tohle můžu změnit jen na přání v textu nebo hlasovce.", isError: true };
      const { row, requestId } = this.turnRef();
      const done = run(this.controlCtx());
      if ("error" in done) return { text: `${done.error} Nic se nezměnilo.`, isError: true };
      const now = this.now();
      if (done.workoutId) this.refreshCards({ kind: "workout", workoutId: done.workoutId }, now);
      if (done.line) putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text: done.line }, now, row?.request_id);
      this.addChanged(requestId, done.changed, now);
      return { text: done.text };
    });
  }

  private toolSetTargets(key: string, change: TargetChange): Promise<ToolOutcome> {
    return this.toolTx(key, () => {
      const { row, requestId } = this.turnRef();
      if (!row || !this.spoken()) return { text: "Cíl můžu změnit jen na přání v textu nebo hlasovce.", isError: true };
      if (Object.values(change).every((v) => v == null)) return { text: "Chybí, co změnit.", isError: true };
      const done = this.changeTargets(change, row.request_id);
      if (typeof done === "string") return { text: `${done} Nic se nezměnilo.`, isError: true };
      this.addChanged(requestId, ["today", "progress", "settings"], this.now());
      const { before, after, goal } = done;
      return { text: `Platí od dneška: ${after.kcal} kcal (předtím ${before.kcal}), bílkoviny ${after.p} g (předtím ${before.p}), sacharidy ${after.c} g, tuky ${after.f} g, vláknina ${after.fiber} g. Směr: ${GOAL_TEXT[goal]}.` };
    });
  }

  /** Inside a write: changes the target and leaves a line about it in the conversation. */
  private changeTargets(change: TargetChange, requestId?: string) {
    const now = this.now();
    const done = applyChange(this.sql, change, now);
    if (typeof done !== "string" && JSON.stringify(done.before) !== JSON.stringify(done.after)) {
      const { before: b, after: a } = done;
      const main = a.kcal !== b.kcal || a.p !== b.p;
      const text = main
        ? `Denní cíl ${czNum(a.kcal)} kcal a ${a.p} g bílkovin (předtím ${czNum(b.kcal)} kcal a ${b.p} g)`
        : `Denní cíl: sacharidy ${a.c} g, tuky ${a.f} g, vláknina ${a.fiber} g (předtím ${b.c}, ${b.f} a ${b.fiber} g)`;
      putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text }, now, requestId);
    }
    return done;
  }

  private async toolRemember(key: string, text: string): Promise<ToolOutcome> {
    const clean = plainDashes(String(text ?? "").trim()).slice(0, 300);
    if (!clean) return { text: "Prázdná věc k zapamatování.", isError: true };
    const { requestId } = this.turnRef();
    const now = this.now();
    const id = newId("mem");
    return this.toolTx(key, () => {
      this.sql.exec("INSERT INTO memory (id, text, at) VALUES (?, ?, ?)", id, clean, now);
      this.addChanged(requestId, ["settings"], now);
      return { text: `Zapamatováno jako ${id}.` };
    });
  }

  private async toolForget(key: string, id: string): Promise<ToolOutcome> {
    const { requestId } = this.turnRef();
    const now = this.now();
    return this.toolTx(key, () => {
      const n = this.sql.exec("DELETE FROM memory WHERE id = ?", id).rowsWritten;
      if (!n) return { text: `Paměť ${id} neexistuje.`, isError: true };
      this.addChanged(requestId, ["settings"], now);
      return { text: `Zapomenuto ${id}.` };
    });
  }

  private async toolSuggest(key: string, args: { title: string; body: string; at?: string | null }): Promise<ToolOutcome> {
    const { requestId } = this.turnRef();
    const now = this.now();
    const dayKey = dayKeyOf(now);
    const planned = resolveTime(args.at, now, "future");
    const id = newId("b");
    return this.toolTx(key, () => {
      this.sql.exec("UPDATE briefs SET status = 'replaced' WHERE day_key = ? AND status = 'active'", dayKey);
      this.sql.exec(
        "INSERT INTO briefs (id, day_key, at, status, title, body, planned_at) VALUES (?, ?, ?, 'active', ?, ?, ?)",
        id,
        dayKey,
        now,
        plainDashes(args.title).slice(0, 120),
        plainDashes(args.body).slice(0, 300),
        planned,
      );
      this.addChanged(requestId, ["today"], now);
      return { text: `Návrh ${id} je na obrazovce Dnes.` };
    });
  }

  // ---------- read routes ----------

  async pantry(args: PantryQuery) {
    if (!validPantryRange(args)) return fail("bad_request","Neplatný rozsah dat doručení.");
    return ok({...readPantry(this.sql,this.now(),args),connection:this.rohlik.status()});
  }

  async rohlikStatus(refresh: boolean) {
    if (refresh) await this.rohlik.sync(true);
    return ok(this.rohlik.status());
  }

  async linkRohlik(body: unknown) {
    const {port,registered} = fields(body);
    if (typeof port!=="number" || !Number.isInteger(port) || port<1024 || port>65535) return fail("bad_request","Neplatný lokální port.");
    try { return ok(await this.rohlik.connect(port,registered)); }
    catch { return fail("model_error","Nepodařilo se zahájit přihlášení k Rohlíku."); }
  }

  async completeRohlik(body: unknown) {
    const {state,code} = fields(body);
    if (typeof state!=="string" || typeof code!=="string") return fail("bad_request","Chybí potvrzení Rohlíku.");
    try {
      if (!await this.rohlik.complete(state,code)) return fail("bad_request","Odkaz už není platný.");
      this.ctx.waitUntil(this.rohlik.sync());
      return ok({linked:true});
    } catch { return fail("model_error","Nepodařilo se dokončit propojení s Rohlíkem."); }
  }

  async unlinkRohlik() { return ok(await this.rohlik.disconnect()); }

  async importPantry(body: unknown) {
    const now = this.now();
    const deliveries = parseImport(body,calendarDate(now));
    if (!deliveries) return fail("bad_request","Neplatná nebo neúplná dodávka.");
    const result = await this.write(()=>{
      const saved = saveDeliveries(this.sql,deliveries,now);
      if (saved.changed) this.addChanged(null,["today"],now);
      return saved;
    });
    if (result.changed) this.notify();
    return ok(result);
  }

  async today(): Promise<RouteResult<Today>> {
    const now = this.now();
    this.ctx.waitUntil(this.rohlik.sync());
    await this.autoClose(now);
    return ok(buildToday(this.sql, now, this.mascot(now)));
  }

  /** The coach's line on Dnes; an empty text when it has no news or advice (gamelogic DNES_QUIET). */
  private mascot(now: number): MascotLine {
    const dayKey = dayKeyOf(now);
    const v = dayView(this.sql, dayKey);
    const dayNum = daysBetween("2026-01-01", dayKey);
    if (v.closed) {
      const close = this.storedClose(dayKey);
      if (close) return dnesCloseLine(close.mascot);
    }
    const hour = localParts(now).hh;
    const night = calendarDate(now) !== dayKey; // past midnight, still the evening's day
    if (night && hour >= 4) return dnesLine("late", dayNum);
    const last = getKv<{ key: MascotKey; counter: number; dayKey: string }>(this.sql, "mascot");
    const evening = hour >= 20 || night;
    const protein = v.quests.find((q) => q.id === "q_protein");
    if (last && last.dayKey === dayKey) {
      if (evening && last.key === "meal" && protein && protein.progress < 0.7) return dnesLine("proteinLow", dayNum);
      if (protein?.done && (last.key === "meal" || last.key === "mealProtein")) return dnesLine("proteinHit", last.counter);
      return dnesLine(last.key, last.counter);
    }
    const states = computeStreak({ activeDays: activeDays(this.sql), today: dayKey, todayClosed: v.closed }).states;
    if (states.get(addDays(dayKey, -1)) === "freeze") return dnesLine("freezeUsed", dayNum);
    return dnesLine(v.meals.length ? "meal" : "idle", dayNum);
  }

  async getMeal(id: string): Promise<RouteResult<Meal>> {
    const meal = getMeal(this.sql, id);
    return meal ? ok(toMeal(meal)) : fail("not_found", "Jídlo nenalezeno.");
  }

  async patchMeal(id: string, body: unknown): Promise<RouteResult<Meal>> {
    const meal = getMeal(this.sql, id);
    if (!meal) return fail("not_found", "Jídlo nenalezeno.");
    if (!isRecord(body)) return fail("bad_request", "Tělo musí být MealPatch.");
    const patch = body as MealPatch;
    for (const k of Object.keys(body)) {
      if (!["eatenFraction", "leftoverOfferTomorrow", "driverChoices", "deleted"].includes(k)) return fail("bad_request", `Pole ${k} nejde měnit.`);
    }
    if (patch.eatenFraction !== undefined) {
      if (typeof patch.eatenFraction !== "number" || !Number.isFinite(patch.eatenFraction) || patch.eatenFraction < 0 || patch.eatenFraction > 1) {
        return fail("bad_request", "eatenFraction musí být číslo 0-1.");
      }
      meal.eatenFraction = patch.eatenFraction;
      if (patch.eatenFraction >= 1) {
        if (meal.leftover && !meal.items.some((i) => i.tag === "leftover")) delete meal.leftover;
        else if (meal.leftover) meal.leftover.fraction = 0;
      } else {
        meal.leftover = {
          fraction: round(1 - patch.eatenFraction, 2),
          label: meal.leftover?.label ?? `Zbytek ${fractionLabel(1 - patch.eatenFraction)}`,
          offerTomorrow: meal.leftover?.offerTomorrow ?? false,
          ...(meal.leftover?.plannedAt ? { plannedAt: meal.leftover.plannedAt } : {}),
        };
      }
    }
    if (patch.leftoverOfferTomorrow !== undefined) {
      if (typeof patch.leftoverOfferTomorrow !== "boolean") return fail("bad_request", "leftoverOfferTomorrow musí být true nebo false.");
      if (!meal.leftover) return fail("conflict", "Jídlo nemá žádný zbytek.");
      meal.leftover.offerTomorrow = patch.leftoverOfferTomorrow;
    }
    if (patch.driverChoices !== undefined) {
      if (!Array.isArray(patch.driverChoices)) return fail("bad_request", "driverChoices musí být pole.");
      for (const choice of patch.driverChoices) {
        const driver = isRecord(choice) ? meal.drivers.find((d) => d.id === choice.driverId) : undefined;
        const option = driver?.options.find((o) => o.id === (choice as { optionId?: unknown }).optionId);
        if (!driver || !option) return fail("bad_request", "Neznámý driver nebo možnost.");
        for (const o of driver.options) o.selected = o.id === option.id;
      }
    }
    if (patch.deleted !== undefined && typeof patch.deleted !== "boolean") return fail("bad_request", "deleted musí být true nebo false.");
    const now = this.now();
    await this.write(() => {
      putMeal(this.sql, meal, now, patch.deleted === true);
      this.refreshCards({kind:"meal", mealId:meal.id}, now);
      if (patch.deleted === true && !isDayClosed(this.sql, meal.dayKey)) this.sql.exec("DELETE FROM xp WHERE source = 'meal' AND ref = ?", meal.id);
      appendEvent(this.sql, { type: "changed", what: ["today", "progress"] }, now);
    });
    this.notify();
    return ok(toMeal(meal));
  }

  async exercisePhotos() {
    const photos = this.sql.exec<{name:string;id:string}>("SELECT name,id FROM exercise_photos WHERE state='ready' ORDER BY rowid DESC").toArray();
    // Lifts from the big library in the plan and in recent workouts, so the app downloads just their drawings.
    const used = [...profileOf(this.sql).plan.flatMap((d) => d.exercises), ...allWorkouts(this.sql).slice(-30).flatMap((w) => w.exercises)];
    const library = [...new Set(used.map((e) => inLibrary(e.name)?.name ?? ""))].filter(Boolean);
    return ok({photos, library});
  }

  async requestExercisePhoto(body: unknown) {
    if (!isRecord(body) || typeof body.name !== "string") return fail("bad_request", "Chybí název cviku.");
    const name = body.name;
    const status = await this.write(() => queuePhoto(this.sql, name, "api"));
    if (status === "invalid") return fail("bad_request", "Neznámý cvik.");
    await this.arm(this.harness.wake());
    return ok({status});
  }

  // ---------- setup: profile, keys, mog icon ----------

  async setup(): Promise<RouteResult<Setup>> {
    return ok({
      done: setupDone(this.sql),
      profile: profileOf(this.sql),
      keys: PROVIDERS.map((p) => keyState(this.sql, this.env, p)),
      icon: iconState(this.sql),
    });
  }

  private async setupChanged(what: Changed, change: () => void): Promise<RouteResult<Setup>> {
    await this.write(() => {
      change();
      appendEvent(this.sql, { type: "changed", what }, this.now());
    });
    this.notify();
    await this.arm(this.harness.wake());
    return this.setup();
  }

  async putProfile(body: unknown): Promise<RouteResult<Setup>> {
    const profile = profileFromBody(body);
    if (typeof profile === "string") return fail("bad_request", profile);
    return this.setupChanged(["settings", "today", "training", "progress"], () => {
      const before = profileOf(this.sql);
      // An app from before the body measures does not send them.
      setKv(this.sql, PROFILE_KEY, { ...(before.body ? { body: before.body } : {}), ...profile });
    });
  }

  async putKey(provider: string, body: unknown): Promise<RouteResult<Setup>> {
    const known = PROVIDERS.find((p) => p === provider);
    if (!known) return fail("not_found", "Neznámý poskytovatel.");
    const value = isRecord(body) && typeof body.key === "string" ? body.key.trim() : "";
    if (!value || value.length > 400) return fail("bad_request", "Chybí klíč.");
    // Tests never leave the process, so a fake key passes on its shape alone.
    const error = await checkKey(known, value, this.fake ? async () => new Response("{}") : fetch);
    if (error) return fail("bad_request", error);
    const sealed = await sealKey(value, this.env.MOG_TOKEN, known);
    return this.setupChanged(["settings"], () => setKv(this.sql, keySlot(known), sealed));
  }

  async deleteKey(provider: string): Promise<RouteResult<Setup>> {
    const known = PROVIDERS.find((p) => p === provider);
    if (!known) return fail("not_found", "Neznámý poskytovatel.");
    return this.setupChanged(["settings"], () => setKv(this.sql, keySlot(known), null));
  }

  async postIcon(body: unknown): Promise<RouteResult<Setup>> {
    if (!isRecord(body) || typeof body.mediaId !== "string" || !MEDIA_ID.test(body.mediaId)) return fail("bad_request", "Nejdřív nahraj fotku.");
    if (body.consent !== true) return fail("bad_request", "Potvrď, že jsi na fotce ty, je ti aspoň 18 a fotka může jít do OpenAI.");
    if (!this.hasKey("openai")) return fail("bad_request", "Ikonu kreslí OpenAI. Nejdřív přidej klíč OpenAI.");
    const before = storedIcon(this.sql);
    if (before?.state === "queued" || before?.state === "running") return fail("conflict", "Ikona se už připravuje.");
    const obj = await this.env.MEDIA.get(mediaKey(body.mediaId));
    const type = obj?.httpMetadata?.contentType ?? "";
    if (!obj || (type !== "image/jpeg" && type !== "image/png")) {
      await obj?.body.cancel();
      return fail("bad_request", "Fotka musí být JPEG nebo PNG.");
    }
    // Smaller than what a phone sends: enough for a face, and it drops the photo's metadata such as its location.
    if (!this.fake) {
      const fitted = await fitImage(new Uint8Array(await obj.arrayBuffer()), type, IMAGE_LIMITS, this.images);
      if (fitted.kind !== "fitted") return fail("bad_request", "Fotku se nepodařilo zpracovat. Zkus jinou.");
      const bytes = Uint8Array.from(atob(fitted.image.data), (c) => c.charCodeAt(0));
      await this.env.MEDIA.put(mediaKey(body.mediaId), bytes, { httpMetadata: { contentType: fitted.image.mimeType } });
    } else await obj.body.cancel();
    const source = body.mediaId;
    const next: StoredIcon = {
      state: "queued", at: Date.now(), attempts: 0, mediaId: "m_" + crypto.randomUUID(), source,
      previous: iconState(this.sql).mediaId, error: null, photos: body.photos === undefined ? before?.photos ?? false : body.photos === true,
    };
    // A failed job may still hold the photo it was given.
    if (before?.source && before.source !== source) await this.env.MEDIA.delete(mediaKey(before.source));
    return this.setupChanged(["settings"], () => setKv(this.sql, ICON_KEY, next));
  }

  private async finishIcon(job: StoredIcon, result: Awaited<ReturnType<typeof processIcon>>): Promise<void> {
    const drop = result.state === "ready" ? [job.source, job.previous] : result.state === "failed" ? [job.source] : [];
    // The person may have deleted the icon meanwhile: then the new one goes too.
    const current = storedIcon(this.sql)?.mediaId === job.mediaId;
    if (!current) drop.push(job.mediaId);
    for (const id of drop) if (id) await this.env.MEDIA.delete(iconKeys(id));
    await this.write(() => {
      if (result.usd) this.bumpUsage("openai", result.usd, 0);
      const icon = storedIcon(this.sql);
      if (icon?.mediaId !== job.mediaId) return;
      setKv(this.sql, ICON_KEY, {
        ...icon, state: result.state, at: Date.now() + (result.state === "queued" ? 60_000 : 0), attempts: job.attempts + 1, error: result.error,
        source: result.state === "queued" ? job.source : null, previous: result.state === "ready" ? null : job.previous,
      } satisfies StoredIcon);
      appendEvent(this.sql, { type: "changed", what: ["settings"] }, this.now());
    });
    this.notify();
  }

  /** Exercise pictures with the person's likeness on or off. Off keeps the finished ones and drops what waits. */
  async patchIcon(body: unknown): Promise<RouteResult<Setup>> {
    if (!isRecord(body) || typeof body.photos !== "boolean") return fail("bad_request", "photos musí být true nebo false.");
    const on = body.photos;
    const icon = storedIcon(this.sql);
    if (!icon) return fail("conflict", "Nejdřív si vytvoř ikonu.");
    return this.setupChanged(["settings", "training"], () => {
      setKv(this.sql, ICON_KEY, { ...icon, photos: on } satisfies StoredIcon);
      if (!on) this.sql.exec("DELETE FROM exercise_photos WHERE state = 'queued'");
    });
  }

  /** Removes the icon, a photo still waiting for it and every exercise picture with the person's likeness. */
  async deleteIcon(): Promise<RouteResult<Setup>> {
    const icon = storedIcon(this.sql);
    const pictures = this.sql.exec<{ id: string }>("SELECT id FROM exercise_photos").toArray().map((r) => r.id);
    const result = await this.setupChanged(["settings", "training"], () => {
      setKv(this.sql, ICON_KEY, null);
      this.sql.exec("DELETE FROM exercise_photos");
    });
    for (const id of [icon?.source, icon?.previous, icon?.mediaId, ...pictures]) if (id) await this.env.MEDIA.delete(iconKeys(id));
    return result;
  }

  async training(): Promise<RouteResult<Training>> {
    return ok(buildTraining(this.sql, this.now()));
  }

  async getWorkout(id: string): Promise<RouteResult<Workout>> {
    const w = getWorkout(this.sql, id);
    return w ? ok(toWorkout(w, allWorkouts(this.sql))) : fail("not_found", "Trénink nenalezen.");
  }

  async patchWorkout(id: string, body: unknown): Promise<RouteResult<Workout>> {
    if (isRecord(body) && body.edit !== undefined) {
      const result = await this.write(() => {
        const now = this.now();
        const value = editExercise(this.sql, id, body.edit, now);
        if (value.workout) {
          if (isRecord(body.edit) && body.edit.action === "rename")
            queuePhoto(this.sql, value.workout.exercises[Number(body.edit.position)-1].name);
          this.refreshCards({kind:"workout", workoutId:id},now);
          appendEvent(this.sql, {type:"changed",what:["training","today","progress"]},now);
        }
        return value;
      });
      if (!result.workout) return fail("conflict",result.error);
      await this.arm(this.harness.wake());
      this.notify();
      return ok(toWorkout(result.workout, allWorkouts(this.sql)));
    }
    const w = getWorkout(this.sql, id);
    if (!w) return fail("not_found", "Trénink nenalezen.");
    if (!isRecord(body) || typeof body.effort !== "number" || !Number.isInteger(body.effort) || body.effort < 1 || body.effort > 5) {
      return fail("bad_request", "effort musí být celé číslo 1-5.");
    }
    w.effort = body.effort;
    const now = this.now();
    await this.write(() => {
      putWorkout(this.sql, w, now);
      appendEvent(this.sql, { type: "changed", what: ["training", "today"] }, now);
    });
    this.notify();
    return ok(toWorkout(w, allWorkouts(this.sql)));
  }

  /** The app's buttons on Progres: take the proposed target, or keep the current one for a week. */
  async patchTargets(body: unknown): Promise<RouteResult<Progress>> {
    const change = changeFromBody(body);
    if (typeof change === "string") return fail("bad_request", change);
    const done = await this.write(() => {
      const result = this.changeTargets(change);
      if (typeof result !== "string") appendEvent(this.sql, { type: "changed", what: ["today", "progress", "settings"] }, this.now());
      return result;
    });
    if (typeof done === "string") return fail("bad_request", done);
    this.notify();
    return this.progress();
  }

  async progress(): Promise<RouteResult<Progress>> {
    const now = this.now();
    await this.autoClose(now);
    const row = this.sql
      .exec<{ summary: string | null; week_start: string }>("SELECT summary, week_start FROM weekly WHERE status = 'done' ORDER BY week_start DESC LIMIT 1")
      .toArray()[0];
    const fresh = row && row.week_start >= addDays(weekStart(dayKeyOf(now)), -7) ? row.summary : null;
    return ok(buildProgress(this.sql, now, fresh));
  }

  async reminders(): Promise<RouteResult<Reminder[]>> {
    const s = this.settings();
    if (!s.reminders.enabled) return ok([]);
    return ok(upcomingReminders(this.sql, this.now(), Math.min(s.reminders.maxPerDay, MAX_REMINDERS_PER_DAY)));
  }

  async exportDay(dayKey: string): Promise<RouteResult<string>> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || Number.isNaN(Date.parse(`${dayKey}T12:00:00Z`))) return fail("bad_request", "dayKey musí být YYYY-MM-DD.");
    return { ok: true, status: 200, body: exportMarkdown(this.sql, dayKey, this.now()), contentType: "text/markdown; charset=utf-8" };
  }

  // ---------- settings ----------

  async getSettings(): Promise<RouteResult<Settings>> {
    const s = this.settings();
    const usage = await this.harness.usage(ctxBg);
    const extra = this.sql.exec<{ provider: string; messages: number; usd: number }>("SELECT provider, messages, usd FROM usage_extra").toArray();
    const byProvider: Settings["usage"]["byProvider"] = (["anthropic", "openai"] as const).map((provider) => {
      let usd = 0;
      for (const [key, u] of Object.entries(usage.models)) {
        if (key.startsWith(`${provider}/`)) usd += Number((u as { cost?: { total?: number } }).cost?.total ?? 0);
      }
      const e = extra.find((x) => x.provider === provider);
      return { provider, messages: e?.messages ?? 0, usd: round(usd + (e?.usd ?? 0), 4) };
    });
    return ok({
      roles: s.roles,
      stt: s.stt,
      available: AVAILABLE.filter((a) => this.hasKey(a.provider)),
      coachTools: this.mogExt.tools?.map(tool => tool.name),
      usage: { since: getKv<string>(this.sql, "usage_since") ?? dayKeyOf(this.now()), usd: round(byProvider.reduce((a, b) => a + b.usd, 0), 4), byProvider },
      memory: this.sql
        .exec<{ id: string; text: string; at: number }>("SELECT id, text, at FROM memory ORDER BY at")
        .toArray()
        .map((m) => ({ id: m.id, text: m.text, at: isoLocal(m.at) })),
      reminders: s.reminders,
    });
  }

  /** Inside a write: applies a settings patch, or returns why not. */
  private applySettings(body: unknown): string | null {
    const next = applySettingsPatch(this.settings(), body);
    if (typeof next === "string") return next;
    for (const role of MODEL_ROLES) {
      const provider = next.roles[role].provider;
      if (isRecord(body) && isRecord(body.roles) && body.roles[role] !== undefined && !this.hasKey(provider)) return `Nejdřív připoj klíč ${LABEL[provider]}.`;
    }
    setKv(this.sql, "settings", next);
    return null;
  }

  async patchSettings(body: unknown): Promise<RouteResult<Settings>> {
    const now = this.now();
    const why = await this.write(() => {
      const refused = this.applySettings(body);
      if (!refused) appendEvent(this.sql, { type: "changed", what: ["settings", "reminders"] }, now);
      return refused;
    });
    if (why) return fail("bad_request", why);
    this.notify();
    return this.getSettings();
  }

  async deleteMemory(id: string): Promise<RouteResult<Settings>> {
    const now = this.now();
    const n = await this.write(() => {
      const removed = this.sql.exec("DELETE FROM memory WHERE id = ?", id).rowsWritten;
      if (removed) appendEvent(this.sql, { type: "changed", what: ["settings"] }, now);
      return removed;
    });
    if (!n) return fail("not_found", "Taková vzpomínka neexistuje.");
    this.notify();
    return this.getSettings();
  }

  // ---------- brief ----------

  async briefAction(id: string, action: string): Promise<RouteResult<Today>> {
    if (action !== "accept" && action !== "another") return fail("not_found", "Neznámá akce návrhu.");
    const brief = this.sql.exec<{ id: string; status: string; title: string; planned_at: number | null }>("SELECT id, status, title, planned_at FROM briefs WHERE id = ?", id).toArray()[0];
    if (!brief) return fail("not_found", "Návrh nenalezen.");
    if (brief.status === "done") return fail("conflict", "Po návrhu už je zapsané jídlo.");
    const now = this.now();
    if (action === "accept") {
      if (brief.status === "dismissed" || brief.status === "replaced") return fail("conflict", "Tenhle návrh už neplatí.");
      if (brief.status === "active") {
        await this.write(() => {
          this.sql.exec("UPDATE briefs SET status = 'accepted', planned_at = ? WHERE id = ?", brief.planned_at ?? now + 60 * 60_000, id);
          appendEvent(this.sql, { type: "changed", what: ["today"] }, now);
        });
        this.notify();
      }
      return this.today();
    }
    if (brief.status === "accepted") return fail("conflict", "Návrh je už přijatý.");
    const requestId = `brief_${id}`;
    if (!this.inputRow(requestId)) {
      const text = `Uživatel chce jiný návrh dalšího jídla než „${brief.title}“. Navrhni jinou konkrétní možnost nástrojem suggest_next_meal a odpověz jednou větou.`;
      await this.write(() => {
        this.sql.exec("UPDATE briefs SET status = 'dismissed' WHERE id = ? AND status = 'active'", id);
        this.sql.exec(
          "INSERT INTO inputs (request_id, entry_id, created_at, accepted_at, purpose, body, status) VALUES (?, NULL, ?, ?, 'brief', ?, 'queued')",
          requestId,
          now,
          now,
          JSON.stringify({ requestId, createdAt: isoLocal(now), kind: "text", text } satisfies InputRequest),
        );
        appendEvent(this.sql, { type: "changed", what: ["today"] }, now);
      });
      this.notify();
      await this.arm(this.harness.wake());
      this.kick();
    }
    return this.today();
  }

  // ---------- day close ----------

  private toolReopenDay(key: string, requestedDay?: string | null): Promise<ToolOutcome> {
    return this.toolTx(key, () => {
      const { row, refMs, requestId } = this.turnRef();
      const now = this.now();
      const today = dayKeyOf(now);
      const dayKey = requestedDay ?? dayKeyOf(refMs);
      if (!row || !this.spoken()) return { text: "Den můžu otevřít jen na přímou žádost v textu nebo hlasovce.", isError: true };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey) || dayKey > today || dayKey < addDays(today, -REOPEN_DAYS)) {
        return { text: `Otevřít jde den od ${addDays(today, -REOPEN_DAYS)} do ${today}. Nic se nezměnilo.`, isError: true };
      }
      const close = this.sql.exec<{ request_id: string; at: number }>("SELECT request_id, at FROM day_closes WHERE day_key = ?", dayKey).toArray()[0];
      if (!close) return { text: `Den ${dayKey} už je otevřený. Nic se nezměnilo.` };
      // Offline requests may arrive after a second close. Input timestamps have second precision. A close of an earlier
      // day that came by itself is dated to that day's end, so it never gets here.
      if (close.at > row.accepted_at || Math.floor(close.at / 1000) > Math.floor(refMs / 1000)) {
        return { text: "Den byl mezitím znovu nebo automaticky uzavřen. Zůstal zavřený.", isError: true };
      }
      // An old day closes again by itself when the next day starts, with XP counted from the corrected diary.
      if (dayKey < today) setKv(this.sql, "autoclose_checked", today);
      // Revoke only the close, including any mission and streak bonuses. Keep the diary and its XP.
      this.sql.exec("DELETE FROM xp WHERE day_key = ? AND source = 'close'", dayKey);
      this.sql.exec("DELETE FROM day_closes WHERE day_key = ?", dayKey);
      setKv(this.sql, `cancelled_close:${close.request_id}`, true);
      if (weekdayIndex(dayKey) === 6) {
        this.sql.exec("UPDATE weekly SET status = 'reopened', summary = NULL, submission_id = NULL WHERE week_start = ?", weekStart(dayKey));
      }
      putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text: dayKey === today ? "Den znovu otevřen" : `Den ${czechDate(dayKey)} znovu otevřen` }, now, row.request_id);
      this.addChanged(requestId, ["today", "progress"], now);
      return { text: `Den ${dayKey} je znovu otevřený. Všechny zápisy zůstaly uložené.${dayKey < today ? ` Sám se znovu uzavře v ${Math.max(dayStartHour(addDays(today, 1)), NIGHT_END)}:00 a body přepočítá.` : ""}` };
    });
  }

  private storedClose(dayKey: string): DayClose | undefined {
    const row = this.sql.exec<{ result: string }>("SELECT result FROM day_closes WHERE day_key = ?", dayKey).toArray()[0];
    return row ? (JSON.parse(row.result) as DayClose) : undefined;
  }

  async closeDay(body: unknown): Promise<RouteResult<DayClose>> {
    if (!isRecord(body) || typeof body.requestId !== "string" || !body.requestId) return fail("bad_request", "Chybí requestId.");
    const now = this.now();
    await this.autoClose(now);
    const dayKey = dayKeyOf(now);
    const requestId = body.requestId;
    const result = await this.write(() => {
      // A retry of the original request must not undo the coach's correction.
      if (getKv(this.sql, `cancelled_close:${requestId}`)) return null;
      return this.closeDayTx(dayKey, requestId, now, false);
    });
    if (!result) return fail("conflict", "Tohle uzavření už bylo zrušené. Pro nové uzavření znovu klepni na Uzavřít den.");
    this.notify();
    if (weekdayIndex(dayKey) === 6) void this.runWeekly();
    return ok(result);
  }

  /** Closes `dayKey` inside a write: XP for the day, streak bonus, rank, order for tomorrow, system entries. */
  private closeDayTx(dayKey: string, requestId: string, now: number, auto: boolean): DayClose {
    const existing = this.storedClose(dayKey);
    if (existing) return existing;
    const v = dayView(this.sql, dayKey);
    const rankBefore = rank(totalXp(this.sql));
    const streak = computeStreak({ activeDays: activeDays(this.sql), today: dayKey, todayClosed: true }).streak;
    const items = closeXp(v.quests, v.totals.kcal, v.facts.mealsCount, streak.days, v.targets.kcal, rulesOf(this.sql));
    items.forEach((it, i) => addXp(this.sql, { id: `xp_close_${dayKey}_${i}`, dayKey, at: now, source: "close", label: it.label, xp: it.xp }));
    const rankAfter = rank(totalXp(this.sql));
    const promoted = rankAfter.id !== rankBefore.id;
    const mascotKey: MascotKey = promoted ? "promoted" : streak.days > 0 && streak.days % 7 === 0 ? "streak7" : "dayClosed";
    const counters = getKv<Record<string, number>>(this.sql, "mascot_counters") ?? {};
    const n = (counters[mascotKey] ?? -1) + 1;
    counters[mascotKey] = n;
    setKv(this.sql, "mascot_counters", counters);
    const tomorrow = addDays(dayKey, 1);
    const parts: string[] = [];
    const { plan } = profileOf(this.sql);
    parts.push(trainingWeekdays(plan).has(weekdayIndex(tomorrow)) ? `Zítra ${nextDay(plan, lastPlanLetter(this.sql)).title}.` : "Zítra volno od fitka.");
    if (v.facts.mealsCount && v.totals.p < v.targets.proteinRange[0]) parts.push("První jídlo s aspoň 40 g bílkovin.");
    const leftover = v.meals.find((m) => m.leftover?.offerTomorrow && m.leftover.fraction > 0);
    if (leftover) parts.push(`${leftover.title}: zbytek čeká v lednici.`);
    const result: DayClose = {
      dayKey,
      streak,
      xp: items,
      xpTotal: items.reduce((s, x) => s + x.xp, 0),
      rankBefore,
      rankAfter,
      promoted,
      order: parts.join(" "),
      mascot: mascotLine(mascotKey, n),
    };
    this.sql.exec("INSERT INTO day_closes (day_key, request_id, at, auto, result) VALUES (?, ?, ?, ?, ?)", dayKey, requestId, now, auto ? 1 : 0, JSON.stringify(result));
    if (weekdayIndex(dayKey) === 6) {
      // Enqueue in the same transaction. Each re-close needs a new, stable Pi request id,
      // even when an automatic close is backdated or the first summary is still running.
      this.sql.exec(
        `INSERT INTO weekly (week_start, status, at) VALUES (?, 'pending', ?)
         ON CONFLICT(week_start) DO UPDATE SET status = 'pending', at = MAX(weekly.at + 1, excluded.at)
         WHERE weekly.status = 'reopened'`,
        weekStart(dayKey), this.now(),
      );
    }
    putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text: auto ? `Den ${czechDate(dayKey)} uzavřen automaticky` : "Den uzavřen" }, now);
    if (promoted) putEntry(this.sql, { seq: 0, id: newId("s"), at: isoLocal(now), type: "system", text: `Postup na ${rankAfter.name.toLowerCase()}` }, now);
    appendEvent(this.sql, { type: "changed", what: ["today", "progress"] }, now);
    return result;
  }

  /**
   * Days that ended with activity but were never closed get closed at their end, so no XP is lost. A day that ends in
   * the night waits until 4:00, so a late dinner still gets in.
   */
  private async autoClose(now: number): Promise<void> {
    const today = dayKeyOf(now);
    if (getKv<string>(this.sql, "autoclose_checked") === today || (calendarDate(now) === today && localParts(now).hh < NIGHT_END)) return;
    const open = [...activeDays(this.sql)].filter((d) => d < today && !isDayClosed(this.sql, d)).sort();
    await this.write(() => {
      for (const d of open) {
        this.closeDayTx(d, `auto_${d}`, Math.min(now, dayEndMs(d) - 1), true);
      }
      setKv(this.sql, "autoclose_checked", today);
    });
    if (open.length) this.notify();
    if (open.some(d => weekdayIndex(d) === 6)) void this.runWeekly();
  }

  // ---------- weekly check-in (weekly role) ----------

  private async weeklyConversation(choice: ModelChoice): Promise<Conversation> {
    const id = getKv<number>(this.sql, "weekly_conversation");
    let conv = id !== undefined ? await this.harness.conversation(id as ConversationId, ctxBg) : undefined;
    if (!conv) {
      conv = await this.harness.createConversation(
        { ownership: { kind: "ownerless" }, agent: { extensions: [this.weeklyExt], model: { provider: choice.provider, modelId: choice.model }, thinkingLevel: thinkingLevel(choice, "weekly") } },
        ctxBg,
      );
      const created = conv;
      await this.write(() => setKv(this.sql, "weekly_conversation", created.id));
    }
    return conv;
  }

  private async runWeekly(): Promise<void> {
    if (this.weeklyRunning) return;
    this.weeklyRunning = true;
    try {
      for (;;) {
        const row = this.sql.exec<{ week_start: string; submission_id: number | null; at: number }>("SELECT week_start, submission_id, at FROM weekly WHERE status = 'pending' ORDER BY week_start LIMIT 1").toArray()[0];
        if (!row) break;
        // Never attach an old submission or its answer to a reopened or re-closed Sunday.
        const pending = "WHERE week_start = ? AND status = 'pending' AND at = ?";
        try {
          const choice = this.settings().roles.weekly;
          const conv = await this.weeklyConversation(choice);
          await this.useModel(conv, choice, "weekly");
          let submission = row.submission_id !== null ? await this.harness.submission(row.submission_id as SubmissionId, ctxBg) : undefined;
          if (!submission) {
            await this.arm({ ...this.harness.wake(), active: true });
            if (!this.sql.exec(`SELECT 1 FROM weekly ${pending}`, row.week_start, row.at).toArray().length) continue;
            submission = await conv.submit({ type: "input", content: this.weeklyPrompt(row.week_start), requestId: `weekly_${row.week_start}_${row.at}` }, ctxBg);
            const id = submission.id;
            await this.write(() => this.sql.exec(`UPDATE weekly SET submission_id = ? ${pending}`, id, row.week_start, row.at));
          }
          const settled = await submission.wait(ctxBg);
          const { text, cost } = settled.status === "done" ? await this.runText(settled) : { text: "", cost: 0 };
          const now = this.now();
          await this.write(() => {
            const updated = this.sql.exec(`UPDATE weekly SET status = ?, summary = ? ${pending}`, text ? "done" : "error", text ? text.slice(0, 600) : null, row.week_start, row.at);
            if (choice.fast && cost > 0) this.bumpUsage(choice.provider, cost, 0);
            if (text && updated.rowsWritten) appendEvent(this.sql, { type: "changed", what: ["progress"] }, now);
          });
          this.notify();
        } catch (error) {
          console.error(JSON.stringify({ msg: "weekly failed", error: String((error as Error)?.message ?? error).slice(0, 300) }));
          await this.write(() => this.sql.exec(`UPDATE weekly SET status = 'error' ${pending}`, row.week_start, row.at));
        }
      }
    } finally {
      this.weeklyRunning = false;
    }
  }

  private weeklyPrompt(week: string): string {
    const end = addDays(week, 6);
    const { targets, goal } = profileOf(this.sql);
    const lines: string[] = [`Týden ${czechDate(week)} až ${czechDate(end)}. Cíl: ${GOAL_TEXT[goal]}.`];
    let logged = 0;
    let kcal = 0;
    let p = 0;
    for (let d = week; d <= end; d = addDays(d, 1)) {
      const v = dayView(this.sql, d);
      if (v.meals.length) {
        logged++;
        kcal += v.totals.kcal;
        p += v.totals.p;
        lines.push(`${d}: ${v.totals.kcal} kcal, ${v.totals.p} g bílkovin, ${v.meals.length} jídel${v.workouts.length ? `, ${v.workouts.map((w) => w.title).join(", ")}` : ""}.`);
      } else if (v.workouts.length) lines.push(`${d}: bez zapsaného jídla, ${v.workouts.map((w) => w.title).join(", ")}.`);
    }
    lines.push(`Zapsané dny: ${logged} ze 7. Průměr ${logged ? Math.round(kcal / logged) : 0} kcal a ${logged ? Math.round(p / logged) : 0} g bílkovin (cíl ${targets.kcal} kcal, ${targets.p} g).`);
    const records = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM xp WHERE source = 'record' AND day_key >= ? AND day_key <= ?", week, end).one().n;
    lines.push(`Rekordy: ${records}.`);
    const { advice } = targetsView(this.sql, this.now());
    if (advice.state !== "waiting") lines.push(`Kontrola cíle: ${advice.reason}${advice.kcal ? " Zmiň, že o změně rozhodne uživatel." : ""}`);
    const change = trendChange(weightTrend(weightPoints(this.sql).filter((x) => x.dayKey <= end)), 7);
    if (change !== null) lines.push(`Trend váhy za týden: ${change > 0 ? "+" : ""}${czNum(change, 1)} kg.`);
    return lines.join("\n");
  }

  // ---------- test support ----------

  /** Removes nothing; reports whether the harness is open. Used by tests to wait for construction. */
  async ping(): Promise<boolean> {
    return this.harness !== undefined;
  }
}

class TurnError extends Error {}
