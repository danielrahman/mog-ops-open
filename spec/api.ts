// MOG OPS API v1: the one source of truth for the server (server/) and the app (app/).
// Types only, no runtime code, so both sides can `import type` from here.
// Semantics, auth, errors and the event stream: see API.md next to this file.

import type { DayStart } from './rules.ts';
import type { Goal, TargetAdvice } from './targets.ts';

export type ISODateTime = string; // "2026-12-14T21:04:00+01:00", always with offset
export type DayKey = string; // "2026-12-14": logical day, starts at midnight Europe/Prague, or at the hour the person chose (rules.ts)

export type Provider = 'anthropic' | 'openai';
export type Confidence = 'low' | 'mid' | 'high';
export type InputKind = 'voice' | 'photo' | 'text';
export type TurnStatus = 'queued' | 'transcribing' | 'thinking' | 'done' | 'error';

export interface Range {
  low: number;
  high: number;
}

// Both values are in grams. Omitted means unavailable, including for historical meals.
export interface SugarAmounts {
  sugars?: number;
  freeSugars?: number;
}

export interface SugarTotals extends SugarAmounts {
  sugarsPartial?: boolean;
  freeSugarsPartial?: boolean;
}

// Source values for a whole item, or the consumed amounts when nested in totals.
export type NutrientKey = 'saltG' | 'sodiumMg' | 'calciumMg' | 'waterG' | 'pheMg'
  | 'saturatedFatG' | 'transFatG' | 'monoFatG' | 'polyFatG' | 'cholesterolMg';
export type Nutrients = Partial<Record<NutrientKey, number>>;
export interface NutrientTotals {
  nutrients?: Nutrients;
  nutrientsPartial?: NutrientKey[];
}

export interface Macros {
  kcal: number;
  p: number; // protein g
  c: number; // carbs g
  f: number; // fat g
  fiber: number; // g
}

// ---------- Input (vysílačka) ----------

export interface InputRequest {
  requestId: string; // client UUID, idempotency key: the same requestId never creates a second turn
  createdAt: ISODateTime; // when the person pressed the button (comes from the view's clock)
  kind: InputKind;
  text?: string; // typed text, or a caption sent with a photo
  // Uploaded first with PUT /v1/media/:id. A photo may add one voice note said over it,
  // which the server transcribes like a voice message; it keeps the images first.
  mediaIds?: string[];
  durationMs?: number; // length of a voice message, or of a photo's voice note
  voiceMediaId?: string; // set by the server: the photo's voice note among mediaIds
  context?: {
    screen?: 'dnes' | 'kouc' | 'fitko' | 'progres';
    mealId?: string; // "correct this meal" from a meal detail
    workoutId?: string;
  };
}

export interface InputAccepted {
  requestId: string;
  entryId: string; // id of the user entry in the thread
  status: TurnStatus;
}

// Dictation: the composer's recording as text, to be edited before it is sent.
export interface Transcript {
  text: string;
}

export interface MediaStored {
  id: string;
  bytes: number;
  contentType: string;
}

// ---------- Thread (Kouč) ----------

export type Entry = UserEntry | CoachEntry | ReportEntry | SystemEntry;

interface EntryBase {
  seq: number; // seq of the stream event that created the entry; a replacement (same id) keeps it
  id: string;
  at: ISODateTime;
}

export interface UserEntry extends EntryBase {
  type: 'user';
  requestId: string;
  kind: InputKind;
  text?: string;
  transcript?: string; // filled in after speech-to-text
  mediaIds?: string[];
  durationMs?: number;
  voiceMediaId?: string;
  status: TurnStatus;
  error?: string; // Czech, short, shown under the bubble when status == 'error'
}

export interface CoachEntry extends EntryBase {
  type: 'coach';
  text: string; // full text so far; `delta` events append to it while streaming
  replyTo?: string; // user entry id
  model: string; // e.g. "claude-sonnet-5-5", shown small in the chat
  streaming: boolean;
}

export interface ReportEntry extends EntryBase {
  type: 'report';
  replyTo: string;
  report: Report;
}

export interface SystemEntry extends EntryBase {
  type: 'system';
  text: string; // "Den uzavřen", "Postup na úroveň 2"
}

export type Report = MealReport | WorkoutReport | WeightReport | NoteReport;

export interface MealReport {
  kind: 'meal';
  mealId: string;
  title: string; // Meal title, or "Jídlo" on older reports
  confidence: Confidence;
  items: MealItem[]; // whole portions, before meal-wide corrections
  // Absent on older saved reports. Never infer these from the full portions.
  eaten?: { fraction: number; totals: Meal['totals'] };
  dayTotals: { kcal: number; kcalTarget: number; p: number; pTarget: number };
  chips: Chip[];
}

export interface WorkoutReport {
  kind: 'workout';
  workoutId: string;
  title: string; // "Trénink B"
  exercises: ExerciseResult[];
  effort?: number; // 1-5
  durationMin?: number;
  chips: Chip[];
}

export interface WeightReport {
  kind: 'weight';
  kg: number;
  trend7d?: number; // kg change of the 7-day trend
}

export interface NoteReport {
  kind: 'note';
  title: string;
  body: string;
}

export interface Chip {
  id: string;
  label: string; // "Byl to malý Birell"
  action:
    | { type: 'say'; text: string } // sent as a new text input
    | { type: 'patchMeal'; mealId: string; patch: MealPatch }
    | { type: 'open'; route: string }; // app route, e.g. "/jidlo/m_123"
}

// ---------- Meals ----------

export interface MealItem extends SugarAmounts {
  fiber?: number;
  nutrients?: Nutrients & { source: string };
  id: string;
  name: string;
  kcal: number;
  range: Range; // kcal range
  p: number;
  c: number;
  f: number;
  portion: string; // "celá porce", "0,5 l", "½"
  dbId?: string; // id from data/*.json when matched
  tag?: 'leftover' | 'drink';
  note?: string;
}

export interface Meal {
  id: string;
  at: ISODateTime;
  dayKey: DayKey;
  title: string;
  source: InputKind;
  photoMediaId?: string;
  confidence: Confidence;
  items: MealItem[];
  eatenFraction: number; // 0..1 of the whole meal actually eaten
  leftover?: { fraction: number; label: string; offerTomorrow: boolean };
  totals: Macros & SugarTotals & NutrientTotals & { range: Range }; // for the eaten part
  drivers: Driver[]; // what moves the estimate most, with one-tap options
}

export interface Driver {
  id: string;
  label: string; // "smetana"
  options: { id: string; label: string; kcalDelta: number; proteinDelta?: number; fatDelta?: number; fiberDelta?: number; carbsDelta?: number; sugarsDelta?: number; freeSugarsDelta?: number; selected: boolean }[];
}

export interface MealPatch {
  eatenFraction?: number;
  leftoverOfferTomorrow?: boolean;
  driverChoices?: { driverId: string; optionId: string }[];
  deleted?: boolean;
}

// ---------- Today (Dnes) ----------

export interface FoodPlan {
  title: string;
  reason: string;
  meals: (Macros & { slot: string; title: string; tip: string })[];
}

export interface Today {
  foodPlan?: FoodPlan;
  dayKey: DayKey;
  now: ISODateTime; // server clock: the app's data module has none
  closed: boolean;
  targets: Macros;
  freeSugarLimits?: { ideal: number; limit: number };
  totals: Macros & SugarTotals & NutrientTotals & { kcalRange: Range };
  remaining: { kcal: number; p: number };
  timeline: Timeline;
  brief: Brief | null;
  quests: Quest[]; // always 3
  streak: Streak;
  rank: RankState;
  mascot: MascotLine; // text '' when the coach has no news or advice; Dnes then leaves the line out
  meals: { id: string; at: ISODateTime; title: string; kcal: number; p: number; confidence: Confidence }[];
  workout: { id: string; title: string; at?: ISODateTime; status: 'planned' | 'done' } | null;
}

export interface Timeline {
  start: ISODateTime; // the day's span: wake or 13:00
  end: ISODateTime; // right end (planned sleep or 6:00)
  events: TimelineEvent[];
}

export interface TimelineEvent {
  id: string;
  at: ISODateTime;
  kind: 'meal' | 'gym' | 'planned' | 'leftover' | 'wake' | 'sleep';
  label: string;
  kcal?: number;
  ref?: string; // meal or workout id
}

export interface Brief {
  id: string;
  title: string; // "Kotleta bez přílohy a velký Birell"
  body: string; // one sentence
  actions: { id: 'accept' | 'another'; label: string }[];
}

export interface Quest {
  id: string;
  label: string; // "Bílkoviny 130-150 g"
  xp: number;
  progress: number; // 0..1
  done: boolean;
}

export interface Streak {
  days: number;
  freezesLeft: number; // 0..2
  todayCounts: boolean;
  week: { dayKey: DayKey; label: string; state: 'done' | 'freeze' | 'missed' | 'today' | 'future' }[]; // Po..Ne
}

export interface RankState {
  id: string; // see game.ts RANKS
  name: string;
  xp: number; // total
  floorXp: number; // xp where this rank starts
  next: { id: string; name: string; xp: number } | null;
  progress: number; // 0..1 towards next
}

export interface MascotLine {
  mood: 'proud' | 'hyped' | 'stern' | 'sleepy' | 'chill';
  text: string;
}

// ---------- Training (Fitko) ----------

export interface Training {
  next: { title: string; when?: string; exercises: { name: string; target: string; note?: string }[] } | null;
  // The plan for the workout already being logged, up to the end of the day.
  currentPlan?: NonNullable<Training['next']>;
  latest: Workout | null;
  history: { id: string; at: ISODateTime; title: string; volumeKg: number; effort?: number }[];
  coachNote: { title: string; body: string } | null;
  /** Days that start at another hour than midnight, for the app's own count of the day. Absent on older servers. */
  dayStarts?: DayStart[];
  /** For logging sets by a tap, without the coach. Absent on older servers. */
  log?: {
    dayKey: DayKey; // the logical day `today` belongs to
    today: { name: string; sets: { kg: number; reps: number; id?: string }[] }[];
    recent: { name: string; dayKey: DayKey; sets: { kg: number; reps: number }[] }[]; // last earlier session of each lift, newest first
  };
}

/** POST /v1/sets: one tapped set, or taking one back. Idempotent by `requestId`, which becomes the set's `id`. */
export type SetRequest =
  | { requestId: string; at: ISODateTime; exercise: string; kg: number; reps: number; title?: string }
  | { requestId: string; at: ISODateTime; undo: string };

export interface Workout {
  id: string;
  at: ISODateTime;
  dayKey: DayKey;
  title: string;
  durationMin?: number;
  effort?: number; // 1-5
  transcriptEntryId?: string;
  exercises: ExerciseResult[];
}

export interface ExerciseResult {
  name: string;
  sets: { kg: number; reps: number; rir?: number; toFailure?: boolean; id?: string }[]; // `id`: a set logged by a tap
  prev?: { kg: number; reps: number[] };
  badge?: { kind: 'record' | 'reps' | 'weight' | 'same' | 'down'; label: string };
}

// ---------- Progress (Progres) ----------

export interface ProgressDay {
  dayKey: DayKey;
  status: 'closed' | 'open' | 'missing';
  totals: (Macros & SugarTotals) | null; // no food record is not a zero intake
  workouts: number | null; // logged sessions, unknown on an unrecorded day
  kcalInRange: boolean | null;
}

export interface Progress {
  checkin: {
    week: number;
    weeksTotal: number;
    daysLogged: number; // closed days with food, of 7
    days?: { dayKey: DayKey; logged: boolean }[]; // rolling window, oldest first
    detail?: { // absent on older servers
      todayOpen: boolean;
      targets: Macros;
      workoutTarget: number;
      days: ProgressDay[]; // same seven dates, not seven non-empty records
    };
    avgKcal: number;
    avgP: number;
    verdict: { tone: 'ok' | 'adjust'; label: string };
    summary: string;
  } | null;
  weight: {
    points: { dayKey: DayKey; kg: number }[];
    trend: { dayKey: DayKey; kg: number }[];
    latest: number | null;
    change4w: number | null;
  };
  /** Absent on older servers. */
  waist?: { points: { dayKey: DayKey; cm: number }[]; latest: number | null };
  /** Always empty since 23. 12. 2026. Kept so an app installed before that date still opens Progres. */
  looks?: { photos: never[]; routines: never[] };
  /** The daily target and what the diary says about it. Absent on older servers. */
  targets?: { goal: Goal; now: Macros; advice: TargetAdvice };
  /** `unit` "kg": estimated one-rep max. "reps": the best single set of a bodyweight lift. `e1rm` and `series` are in that unit. */
  strength: { name: string; e1rm: number; changePct: number; series: number[]; unit?: 'kg' | 'reps' }[];
}

// ---------- Day close (Den uzavřen) ----------

export interface DayClose {
  dayKey: DayKey;
  streak: Streak;
  xp: { label: string; xp: number }[];
  xpTotal: number;
  rankBefore: RankState;
  rankAfter: RankState;
  promoted: boolean;
  order: string; // the plan for tomorrow, shown under "Na zítra"
  mascot: MascotLine;
}

// ---------- Settings (Mozek) ----------

export interface ModelChoice {
  provider: Provider;
  model: string;
  effort?: 'low' | 'medium' | 'high';
  fast?: boolean;
}

export interface Settings {
  roles: { chat: ModelChoice; photo: ModelChoice; weekly: ModelChoice };
  stt: { provider: string; model: string };
  available: { provider: Provider; models: { id: string; label: string }[] }[];
  coachTools?: string[]; // Names registered for the chat and photo coach on the running server.
  usage: { since: DayKey; usd: number; byProvider: { provider: Provider; messages: number; usd: number }[] };
  memory: { id: string; text: string; at: ISODateTime }[];
  reminders: { enabled: boolean; maxPerDay: number };
}

// Merged into the current settings: one role or one reminder field can change alone.
export interface SettingsPatch {
  roles?: Partial<Settings['roles']>;
  reminders?: Partial<Settings['reminders']>;
  stt?: { provider: 'openai' | 'workers-ai'; model?: string };
}

export interface Reminder {
  id: string;
  at: ISODateTime;
  kind: 'meal' | 'gym' | 'sleep' | 'checkin';
  title: string;
  body: string;
}

// ---------- Event stream ----------

export type StreamEvent =
  | { type: 'entry'; entry: Entry } // new or replaced entry (same id = replace)
  | { type: 'delta'; entryId: string; text: string } // append to a streaming coach entry
  | { type: 'turn'; requestId: string; status: TurnStatus; error?: string }
  | { type: 'changed'; what: ('today' | 'training' | 'progress' | 'settings' | 'reminders')[] }
  | { type: 'ping' };

export interface EventsPage {
  events: (StreamEvent & { seq: number })[];
  last: number; // pass as `after` next time
}

export interface ThreadPage {
  entries: Entry[]; // oldest first
  hasMore: boolean;
  last: number; // stream seq when the page was read: open /v1/events?after=last and nothing is missed
}

export interface ApiError {
  error: { code: string; message: string }; // message in Czech, safe to show
}

// ---------- Routes ----------
// All under the base URL, all JSON unless noted, all need `Authorization: Bearer <token>` except /v1/health.
export const ROUTES = {
  health: 'GET /v1/health', // -> { ok: true, version: string }
  putMedia: 'PUT /v1/media/:id', // raw body, Content-Type image/jpeg|image/heic|image/png|audio/mp4|audio/m4a|audio/wav|audio/webm|audio/ogg -> MediaStored
  getMedia: 'GET /v1/media/:id', // -> bytes
  postInput: 'POST /v1/inputs', // InputRequest -> 202 InputAccepted (idempotent by requestId)
  transcribe: 'POST /v1/transcribe?durationMs=<ms>', // raw audio body, Content-Type audio/mp4|audio/m4a|audio/wav|audio/webm|audio/ogg -> Transcript (nothing stored, no turn)
  thread: 'GET /v1/thread?before=<seq>&limit=<n>', // -> ThreadPage
  events: 'GET /v1/events?after=<seq>', // -> text/event-stream of StreamEvent (id: seq)
  eventsPoll: 'GET /v1/events/poll?after=<seq>&wait=<s>', // -> EventsPage (long poll, wait <= 25)
  today: 'GET /v1/today', // -> Today
  meal: 'GET /v1/meals/:id', // -> Meal
  patchMeal: 'PATCH /v1/meals/:id', // MealPatch -> Meal
  training: 'GET /v1/training', // -> Training
  workout: 'GET /v1/workouts/:id', // -> Workout
  patchWorkout: 'PATCH /v1/workouts/:id', // { effort } -> Workout
  progress: 'GET /v1/progress', // -> Progress
  targets: 'PATCH /v1/targets', // { kcal?, p?, c?, f?, fiber?, goal? } -> Progress; the current kcal confirms the target for a week
  brief: 'POST /v1/brief/:id/:action', // action accept|another -> Today
  closeDay: 'POST /v1/day/close', // { requestId } -> DayClose
  settings: 'GET /v1/settings', // -> Settings
  patchSettings: 'PATCH /v1/settings', // SettingsPatch -> Settings
  setup: 'GET /v1/setup', // -> Setup (setup.ts)
  putSetup: 'PUT /v1/setup', // Profile -> Setup
  putKey: 'PUT /v1/keys/:provider', // { key } -> Setup, checked with the provider first
  deleteKey: 'DELETE /v1/keys/:provider', // -> Setup
  makeIcon: 'POST /v1/icon', // IconRequest -> Setup
  patchIcon: 'PATCH /v1/icon', // { photos } -> Setup
  deleteIcon: 'DELETE /v1/icon', // -> Setup
  deleteMemory: 'DELETE /v1/memory/:id', // -> Settings
  reminders: 'GET /v1/reminders', // -> Reminder[]
  exportDay: 'GET /v1/export/:dayKey', // -> text/markdown, the day's summary for denik/
} as const;
