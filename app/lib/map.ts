// From the server's JSON (spec/api.ts) to the view's records (shapes.contract): unions
// become a `kind`, absent fields "" or 0, numbers Czech text. Every answer is built field by
// field, since an extra field fails the resource.
import type { Result } from '../app.contract.d.ts';
import type {
  Chip, DayClose, Entry, ExerciseResult, Meal, Progress, RankState, Reminder, Report, Settings, SugarTotals, Today, Training, Workout,
} from '../spec/api.ts';
import { freeSugarLimits } from '../spec/sugars.ts';
import { RANKS } from '../spec/game.ts';
import { proteinRange } from '../spec/profile.ts';
import { exerciseView } from './exercises.ts';
import { clock, dateShort, dayLabel, dec, grams, hm, int, kcal, modelLabel, ms, plural, quarter, signed, span, usd } from './fmt.ts';

type TodayView = Result<'loadToday'>;
type RankView = TodayView['rank'];
type MealView = Result<'loadMeal'>;
type TrainingView = Result<'loadTraining'>;
type LiftRow = TrainingView['lifts'][number];
type ProgressView = Result<'loadProgress'>;
type SettingsView = Result<'loadSettings'>;
type ReminderView = Result<'loadReminders'>[number];
export type Bubble = Result<'liveFeed'>['turns'][number]['bubbles'][number];
type ReportView = Bubble['reports'][number];
type ChipView = ReportView['chips'][number];

// ---------- shared ----------

/** A level's number: from game.ts by id, else the digits of its name ("Úroveň 3"), else 0. */
export function levelOf(id: string | undefined, name: string | undefined): number {
  const def = RANKS.find((x) => x.id === id);
  if (def) return def.level;
  const digits = /(\d+)/.exec(name ?? '');
  return digits ? Number(digits[1]) : 0;
}

export function rankView(r: RankState | null | undefined): RankView {
  if (!r) return { id: '', name: '', level: 0, xp: '', progress: 0, nextName: '', toNext: '' };
  const next = r.next ? levelOf(r.next.id, r.next.name) : 0;
  return {
    id: r.id,
    name: r.name,
    level: levelOf(r.id, r.name),
    xp: `${int(r.xp)} XP`,
    progress: clamp(r.progress, 0, 1),
    nextName: r.next?.name ?? '',
    toNext: r.next
      ? `${next > 0 ? `Do úrovně ${next}` : 'Do další úrovně'} zbývá ${int(Math.max(0, r.next.xp - r.xp))} XP`
      : 'Nejvyšší úroveň',
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
const round1 = (n: number) => Math.round(n * 10) / 10;

export const confidenceLabel = (c: string) => (c === 'high' ? 'Jistota vysoká' : c === 'low' ? 'Jistota nízká' : 'Jistota střední');

export function thumbFor(name: string): string {
  return exerciseView(name).thumb;
}

function setsText(e: ExerciseResult): string {
  if (e.sets.length === 0) return '';
  const same = e.sets.every((s) => s.kg === e.sets[0].kg);
  const load = (kg: number) => kg === 0 ? 'Vlastní váha' : `${dec(kg, 2)} kg`;
  const reps = (s: ExerciseResult['sets'][number]) =>
    `${s.reps}${s.toFailure ? ' (na doraz)' : s.rir !== undefined ? ` (rezerva ${s.rir})` : ''}`;
  if (same) {
    const unit = e.sets.some((s) => s.toFailure || s.rir !== undefined) ? '' : ' opak.';
    return `${load(e.sets[0].kg)} · ${e.sets.map(reps).join(' / ')}${unit}`;
  }
  return e.sets.map((s) => `${load(s.kg)} × ${reps(s)}`).join(' · ');
}

export function liftRow(e: ExerciseResult): LiftRow {
  const guide = exerciseView(e.name);
  // A walk is stored with a placeholder set. Duration belongs to the workout.
  if (guide.name === 'Incline Treadmill Walk' && e.sets.length === 1 && e.sets[0].kg === 0 && e.sets[0].reps === 1) {
    return { ...guide, sets: 'Chůze do kopce', prev: '', badgeKind: '', badge: '' };
  }
  // prev.kg is the maximum across the session. Individual sets could have been lighter.
  const prev = e.prev;
  const previousLoad = prev && prev.kg > 0 ? `max. ${dec(prev.kg, 2)} kg` : 'vlastní váha';
  return {
    ...guide,
    sets: setsText(e),
    prev: prev ? `Minule ${previousLoad} · ${prev.reps.join(' / ')} opak.` : '',
    badgeKind: e.badge?.kind ?? '',
    badge: e.badge?.label ?? '',
  };
}

// ---------- Kouč ----------

function chipView(c: Chip): ChipView {
  const a = c.action;
  return {
    id: c.id,
    label: a.type === 'open' && a.route.startsWith('/kouc?opravit=') ? 'Opravit' : c.label,
    kind: a.type,
    say: a.type === 'say' ? a.text : '',
    mealId: a.type === 'patchMeal' ? a.mealId : '',
    patch: a.type === 'patchMeal' ? JSON.stringify(a.patch) : '',
    route: a.type === 'open' ? a.route : '',
  };
}

const mealGrams = (g: number | undefined, fraction = 1) =>
  g != null && Number.isFinite(g) ? `${dec(g * fraction)} g` : '—';

const mealEnergy = (value: number) => Number.isFinite(value) ? kcal(value) : '— kcal';

// Item values describe the original serving. Corrections belong to the meal as a
// whole, so compare with the uncorrected sum rounded once, as in mealTotals.
function mealBreakdown(items: Meal['items'], fraction?: number, totals?: Meal['totals']) {
  const consumed = items.filter(it => it.tag !== 'leftover');
  const known = fraction != null && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1;
  let adjustment = '';
  if (known && fraction > 0 && totals && consumed.length) {
    const difference = (key: 'kcal' | 'c' | 'p' | 'f' | 'fiber', round: (value: number) => number) => {
      if (!Number.isFinite(totals[key]) || consumed.some(it => !Number.isFinite(it[key]))) return undefined;
      const base = consumed.reduce((sum, it) => sum + (it[key] ?? 0), 0);
      return round(totals[key] - round(base * fraction));
    };
    const energy = difference('kcal', Math.round);
    const carbs = difference('c', round1);
    const protein = difference('p', Math.round);
    const fat = difference('f', Math.round);
    const fiber = difference('fiber', Math.round);
    const changes = [
      energy ? `${signed(energy)} kcal` : '',
      protein ? `bílkoviny ${signed(protein)} g` : '',
      fat ? `tuky ${signed(fat)} g` : '',
      fiber ? `vláknina ${signed(fiber)} g` : '',
      carbs ? `sacharidy ${signed(carbs)} g` : '',
    ].filter(Boolean);
    if (changes.length) adjustment = `Úprava celého jídla · ${changes.join(' · ')}`;
  }
  const rows = items.map(it => {
    const leftover = it.tag === 'leftover';
    const eaten = known && fraction > 0 && !leftover;
    const energy = eaten && Number.isFinite(it.kcal) ? `${dec(it.kcal * fraction)} kcal` : '';
    const nutrients = eaten ? [
      `B ${mealGrams(it.p, fraction)}`, `S ${mealGrams(it.c, fraction)}`,
      `T ${mealGrams(it.f, fraction)}`, `vláknina ${mealGrams(it.fiber, fraction)}`,
    ].join(' · ') : '';
    let serving = it.name.includes(it.portion) ? '' : it.portion;
    if (!leftover && known && fraction < 1) {
      const original = serving && !/^(celá )?porce$/i.test(serving) ? ` (${serving})` : '';
      serving = fraction === 0 ? 'Odloženo' : `${quarter(fraction)} z původní porce${original}`;
    }
    const range = eaten && Number.isFinite(it.range?.low) && Number.isFinite(it.range?.high)
      && Math.round(it.range.low * fraction) !== Math.round(it.range.high * fraction)
      ? `${span(it.range.low * fraction, it.range.high * fraction)} kcal` : '';
    return {
      id: it.id,
      name: it.name,
      tag: it.tag ?? '',
      portion: [serving, it.note].filter(Boolean).join(' · '),
      range,
      // Only show a standalone energy figure in the compact list when it
      // doesn't need the portion or adjustment context of the expanded rows.
      kcal: fraction === 1 && !adjustment && consumed.length > 1 ? energy : '',
      amount: eaten ? energy || '— kcal' : '',
      nutrients,
      nutrition: eaten ? `${energy || '— kcal'} · ${nutrients}` : '',
    };
  });
  return { items: rows, adjustment };
}

export function reportView(r: Report): ReportView {
  const empty: ReportView = {
    kind: r.kind, title: '', mealId: '', workoutId: '',
    items: [], lifts: [], totals: '', macros: '', stats: [], portionLabel: '', adjustment: '', body: '', chips: [],
  };
  switch (r.kind) {
    case 'meal': {
      // Saved reports may predate eaten totals. Adding item kcal would ignore portions and corrections.
      const eaten = r.eaten;
      const full = eaten?.fraction === 1;
      const range = eaten?.totals.range;
      const estimate = r.confidence === 'low' ? 'Hrubý odhad' : 'Odhad';
      const detail = [
        eaten && !full ? (eaten.fraction === 0 ? 'Odloženo' : `Snědeno ${quarter(eaten.fraction)} porce`) : '',
        range && range.low !== range.high ? `${estimate} ${span(range.low, range.high)} kcal` : r.confidence === 'low' ? estimate : '',
      ].filter(Boolean).join(' · ');
      const t = eaten?.totals;
      return {
        ...empty,
        ...mealBreakdown(r.items, eaten?.fraction, t),
        title: r.title && r.title !== 'Jídlo' ? r.title :
          r.items.filter(i => i.tag !== 'leftover').map(i => i.name).join(' a ') || r.title || 'Jídlo',
        mealId: r.mealId,
        portionLabel: !full && eaten ? (eaten.fraction === 0 ? 'Odloženo' : `Snědeno ${quarter(eaten.fraction)} porce`) : '',
        stats: t ? [
          { label: 'kcal', value: Number.isFinite(t.kcal) ? int(t.kcal) : '—' },
          { label: 'Bílkoviny', value: mealGrams(t.p) },
          { label: 'Sacharidy', value: mealGrams(t.c) },
          { label: 'Tuky', value: mealGrams(t.f) },
          { label: 'Vláknina', value: mealGrams(t.fiber) },
        ] : [],
        totals: t ? `${mealEnergy(t.kcal)} · ${mealGrams(t.p)} bílkovin` : '',
        macros: t ? `Sacharidy ${mealGrams(t.c)} · tuky ${mealGrams(t.f)} · vláknina ${mealGrams(t.fiber)}` : '',
        body: eaten ? detail : 'Snědené množství zjistíš v detailu.',
        chips: r.chips.map(chipView),
      };
    }
    case 'workout':
      return {
        ...empty,
        title: r.title,
        workoutId: r.workoutId,
        lifts: r.exercises.map(liftRow),
        totals: [r.effort ? `Námaha ${r.effort} z 5` : '', r.durationMin ? `${r.durationMin} min` : ''].filter(Boolean).join(' · '),
        chips: r.chips.map(chipView),
      };
    case 'weight':
      return {
        ...empty,
        title: 'Váha',
        body: `${dec(r.kg)} kg${r.trend7d !== undefined ? `, trend ${signed(r.trend7d)} kg za týden` : ''}`,
      };
    case 'note':
      return { ...empty, title: r.title, body: r.body };
  }
}

const STATUS: Record<string, string> = {
  queued: 'Ve frontě',
  transcribing: 'Přepisuji hlasovku...',
  thinking: 'Kouč přemýšlí...',
  error: 'Nepovedlo se',
  done: '',
};
export const statusLabel = (s: string) => STATUS[s] ?? '';

/** Decorative bars for a voice message: the API sends no levels, so they come from its id. */
export function wave(id: string, n = 24): number[] {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push(round1(0.2 + ((h % 1000) / 1000) * 0.8));
  }
  return out;
}

const blank: Bubble = {
  id: '', side: 'me', kind: 'text', text: '', local: '', mediaId: '', photos: [], duration: '', transcript: '', status: '', statusLabel: '', error: '',
  model: '', streaming: false, time: '', wave: [], reports: [], requestId: '', retry: false,
};

export function bubbleOf(e: Entry, models: { id: string; label: string }[] = []): Bubble {
  switch (e.type) {
    case 'user':
      return {
        ...blank,
        id: e.id,
        side: 'me',
        kind: e.kind,
        text: e.kind === 'voice' ? e.transcript ?? '' : e.text ?? '',
        mediaId: e.mediaIds?.[0] ?? '',
        // A photo's voice note: its length, then what was said once it is transcribed.
        duration: e.kind === 'voice' || (e.kind === 'photo' && (!!e.voiceMediaId || (e.durationMs ?? 0) > 0)) ? clock(e.durationMs) : '',
        transcript: e.kind === 'photo' ? e.transcript ?? '' : '',
        status: e.status,
        // Work in progress has its own line under the turn; a message says only that it failed.
        statusLabel: e.status === 'error' ? statusLabel(e.status) : '',
        error: e.status === 'error' ? e.error ?? 'Kouč tuhle zprávu nezpracoval.' : '',
        time: hm(e.at),
        wave: e.kind === 'voice' ? wave(e.id) : [],
        requestId: e.requestId,
      };
    case 'coach':
      return { ...blank, id: e.id, side: 'coach', kind: 'coach', text: e.text, model: modelLabel(e.model, models), streaming: e.streaming, time: hm(e.at) };
    case 'report':
      return { ...blank, id: e.id, side: 'report', kind: 'report', reports: [reportView(e.report)], time: hm(e.at) };
    case 'system':
      return { ...blank, id: e.id, side: 'system', kind: 'system', text: e.text, time: hm(e.at) };
  }
}

export const emptyBubble = blank;

// ---------- Dnes ----------

const pct = (part: number, whole: number) => round1(clamp((part / Math.max(1, whole)) * 100, 0, 100));

/** The kcal bar: each meal a segment in the order eaten. Past the target the bar's scale grows
 * to the day's total, and the part beyond the target becomes its own segment marked over. */
function budgetSegs(meals: Today['meals'], target: number): TodayView['segs'] {
  const eaten = meals.filter((m) => m.kcal > 0);
  const total = eaten.reduce((s, m) => s + m.kcal, 0);
  const scale = Math.max(target, total, 1);
  const cut = total > target ? (target / scale) * 100 : 101;
  const segs: TodayView['segs'] = [];
  let sum = 0;
  for (const m of eaten) {
    const from = (sum / scale) * 100;
    sum += m.kcal;
    const to = (sum / scale) * 100;
    if (from < cut && to > cut) {
      segs.push({ id: m.id, left: round1(from), width: round1(cut - from), over: false });
      segs.push({ id: `${m.id}-over`, left: round1(cut), width: round1(to - cut), over: true });
    } else {
      segs.push({ id: m.id, left: round1(from), width: round1(to - from), over: from >= cut });
    }
  }
  return segs;
}

// The bar and the difference share the same target. Mission thresholds live separately.
function nutrient(id: string, label: string, amount: number, target: number, closed: boolean): TodayView['nutrients'][number] {
  const value = Math.round(amount), diff = Math.round(target) - value;
  const goal = id === 'p' || id === 'fiber';
  return {
    id, label, actual: grams(amount), fill: pct(value, target),
    amount: `${id === 'c' ? dec(amount) : int(value)} / ${grams(target)}`,
    tone: goal ? 'goal' : 'budget',
    status: closed ? '' : diff > 0 ? `zbývá ${grams(diff)}` : goal || diff === 0 ? 'splněno' : `+${grams(-diff)}`,
  };
}

function sugarView(t: SugarTotals, limits?: Today['freeSugarLimits']): TodayView['sugar'] {
  const format = (g?: number, partial?: boolean) =>
    g == null || (partial && g === 0) ? '' : `${partial ? '≥ ' : ''}${dec(g)} g`;
  const total = format(t.sugars, t.sugarsPartial);
  const free = format(t.freeSugars, t.freeSugarsPartial);
  return {
    line: total ? `Z toho cukry ${total}${free ? ` · volné ${free}` : ''}` : free ? `Volné cukry ${free}` : '',
    hint: t.sugarsPartial || t.freeSugarsPartial ? 'U části položek chybí údaje.' : '',
    limits: limits ? `Volné cukry denně pod ${grams(limits.limit)}, ideálně do ${grams(limits.ideal)}.` : '',
  };
}

export function todayView(server: string, t: Today): TodayView {
  const now = ms(t.now);
  const target = t.targets.kcal;
  const left = Math.round(t.remaining.kcal);
  const [pLo] = proteinRange(t.targets.p);
  const done = t.quests.filter((q) => q.done).length;
  return {
    server,
    loaded: true,
    dayKey: t.dayKey,
    dayLabel: dayLabel(t.dayKey),
    now: hm(t.now),
    closed: t.closed,
    remainingKcal: kcal(t.closed ? t.totals.kcal : Math.abs(left)),
    kcalCaption: t.closed ? 'Snědeno' : left < 0 ? 'Nad cílem' : 'Zbývá',
    kcalDetail: t.closed ? `Cíl ${kcal(target)}` : `Snědeno ${int(t.totals.kcal)} z ${kcal(target)}`,
    balance: left === 0 ? 'Přesně na cíli' : `${kcal(Math.abs(left))} ${left < 0 ? 'nad' : 'pod'} cílem`,
    eatenLabel: `Snědeno ${int(t.totals.kcal)} z ${kcal(target)}`,
    eatenPct: Math.round(pct(t.totals.kcal, target)),
    segs: budgetSegs(t.meals, target),
    sugar: sugarView(t.totals, t.freeSugarLimits ?? freeSugarLimits(target)),
    nutrients: [
      nutrient('p', 'Bílkoviny', t.totals.p, t.targets.p, t.closed),
      nutrient('c', 'Sacharidy', t.totals.c, t.targets.c, t.closed),
      nutrient('f', 'Tuky', t.totals.f, t.targets.f, t.closed),
      nutrient('fiber', 'Vláknina', t.totals.fiber, t.targets.fiber, t.closed),
    ],
    // Later today: what the coach planned and food waiting in the fridge, not what is past.
    upcoming: t.closed ? [] : t.timeline.events
      .filter((e) => (e.kind === 'planned' || e.kind === 'leftover') && ms(e.at) > now)
      .map((e) => ({ id: e.id, time: hm(e.at), label: e.label })),
    planTitle: t.foodPlan?.title ?? '',
    planReason: t.foodPlan?.reason ?? '',
    planTotal: t.foodPlan ? kcal(t.foodPlan.meals.reduce((sum,m) => sum + m.kcal, 0)) : '',
    dishes: (t.foodPlan?.meals ?? []).map(m => ({
      slot: m.slot, title: m.title, tip: m.tip,
      macros: `${kcal(m.kcal)} · B ${grams(m.p)} · S ${grams(m.c)} · T ${grams(m.f)} · vláknina ${grams(m.fiber)}`,
    })),
    briefs: !t.closed && t.brief
      ? [{
          id: t.brief.id,
          title: t.brief.title,
          body: t.brief.body,
          accept: t.brief.actions.find((a) => a.id === 'accept')?.label ?? 'Beru',
          another: t.brief.actions.find((a) => a.id === 'another')?.label ?? 'Chci jiný návrh',
        }]
      : [],
    quests: t.quests.map((q) => ({
      id: q.id,
      label: q.id === 'q_protein' ? `Alespoň ${grams(pLo)} bílkovin` : q.id === 'q_meals' ? 'Dvě zapsaná jídla' : q.label,
      xp: `+${int(q.xp)} XP`,
      progress: q.id === 'q_protein' ? clamp(t.totals.p / pLo, 0, 1) : clamp(q.progress, 0, 1),
      done: q.done,
      detail: q.done || q.id !== 'q_protein' ? '' : `Zapsáno ${grams(t.totals.p)}`,
    })),
    questsDone: `${done} z ${t.quests.length}`,
    streakDays: t.streak.days,
    streakLabel: `${t.streak.days} ${plural(t.streak.days, 'den', 'dny', 'dní')}`,
    freezes: t.streak.freezesLeft > 0 ? `Zbývá ${t.streak.freezesLeft} ${plural(t.streak.freezesLeft, 'zmrazení', 'zmrazení', 'zmrazení')}` : '',
    week: t.streak.week.map((d) => ({ key: d.dayKey, label: d.label, state: d.state })),
    rank: rankView(t.rank),
    mascot: { mood: t.mascot.mood, text: t.closed ? '' : t.mascot.text },
    meals: t.meals.slice().reverse().map((m) => ({
      id: m.id,
      time: hm(m.at),
      title: m.title,
      kcal: kcal(m.kcal),
      protein: `${grams(m.p)} bílkovin`,
      confidence: m.confidence,
    })),
    workoutTitle: t.workout?.title ?? '',
    workoutStatus: t.workout?.status ?? '',
  };
}

// ---------- Detail jídla ----------

const PORTION: [number, string][] = [[0, 'nic snědeno'], [0.25, 'za čtvrt porce'], [0.5, 'za půl porce'], [0.75, 'za tři čtvrtě porce'], [1, 'za celou porci']];

export function mealView(server: string, m: Meal): MealView {
  const lo = m.totals.range.low, hi = m.totals.range.high, k = m.totals.kcal;
  const pad = Math.max(40, (hi - lo) * 0.6);
  const min = Math.max(0, Math.min(lo, k) - pad), max = Math.max(hi, k) + pad;
  const pos = (v: number) => clamp((v - min) / Math.max(1, max - min), 0, 1);
  const caption = PORTION.find(([f]) => Math.abs(f - m.eatenFraction) < 0.01)?.[1] ?? `za ${quarter(m.eatenFraction)} porce`;
  return {
    server,
    id: m.id,
    loaded: true,
    title: m.title,
    time: hm(m.at),
    photoId: m.photoMediaId ?? '',
    confidence: m.confidence,
    confidenceLabel: confidenceLabel(m.confidence),
    fraction: m.eatenFraction,
    kcal: mealEnergy(k),
    kcalCaption: caption,
    rangeLow: int(lo),
    rangeHigh: int(hi),
    rangeLowAt: round1(pos(lo) * 1000) / 1000,
    rangeHighAt: round1(pos(hi) * 1000) / 1000,
    pointAt: round1(pos(k) * 1000) / 1000,
    protein: mealGrams(m.totals.p),
    carbs: mealGrams(m.totals.c),
    sugar: sugarView(m.totals),
    fat: mealGrams(m.totals.f),
    fiber: mealGrams(m.totals.fiber),
    ...mealBreakdown(m.items, m.eatenFraction, m.totals),
    drivers: m.drivers.map((d) => ({
      id: d.id,
      label: d.label,
      deltas: d.options
        .filter((o) => o.kcalDelta !== 0)
        .map((o) => `${o.label} ${o.kcalDelta > 0 ? '+' : ''}${int(o.kcalDelta)} kcal`)
        .join(' · '),
      options: d.options.map((o) => ({
        id: o.id,
        label: o.label,
        delta: o.kcalDelta === 0 ? '' : `${o.kcalDelta > 0 ? '+' : ''}${int(o.kcalDelta)} kcal`,
        selected: o.selected,
      })),
    })),
    hasLeftover: !!m.leftover && m.leftover.fraction > 0,
    leftoverLabel: m.leftover ? `${m.leftover.label}. Zítra ti ho kouč nabídne v návrhu.` : '',
    offerTomorrow: m.leftover?.offerTomorrow ?? false,
  };
}

// ---------- Fitko ----------

function planRows(exercises: NonNullable<Training['next']>['exercises']) {
  let totalSets: number | null = 0;
  let nextHint = '';
  const plan = exercises.map((e) => {
    const row = { ...exerciseView(e.name), target: e.target, load: '', note: e.note ?? '' };
    // Targets are free text. Only expand the formats emitted by nextWorkout.
    const target = /^(\d+)\s*×\s*(\d+)(?:[-–](\d+))?(?:\s*@\s*(\d+(?:[,.]\d+)?)\s*kg)?$/.exec(e.target.trim());
    if (!target) {
      totalSets = null;
      return row;
    }
    const [, count, lo, hi, kg] = target;
    if (totalSets !== null) totalSets += Number(count);
    const range = hi ? `${lo}–${hi}` : lo;
    row.target = `${count} ${plural(Number(count), 'série', 'série', 'sérií')} × ${range} opakování`;
    if (kg) row.load = Number(kg.replace(',', '.')) === 0 ? 'Vlastní váha' : `${kg.replace('.', ',')} kg`;
    if (!kg && row.note === 'první zápis: váha s rezervou 2-3 opakování') {
      nextHint = 'U nových cviků si nech rezervu 2–3 opakování.';
      row.note = '';
    }
    // Older servers emitted this note even when the last set was below range.
    const previous = /^o 1 opakování víc než minule \((\d+(?:\/\d+)*)\)$/.exec(row.note);
    if (previous) row.note = `Minule ${previous[1].split('/').join(' / ')} opak.`;
    // The target already includes this increase.
    const step = /^horní hranice splněná, přidej ([\d,]+) kg$/.exec(row.note);
    if (step) row.note = `O ${step[1]} kg víc než minule`;
    return row;
  });
  return { plan, totalSets, nextHint };
}

const workoutSummary = (count: number, sets: number) => [
  `${count} ${plural(count, 'cvik', 'cviky', 'cviků')}`,
  sets ? `${sets} ${plural(sets, 'série', 'série', 'sérií')}` : '',
].filter(Boolean).join(' · ');

export function workoutView(server: string, w: Workout): Result<'loadWorkout'> {
  const lifts = w.exercises.map(liftRow);
  const count = w.exercises.reduce((n, e, i) => n + (lifts[i].name === 'Incline Treadmill Walk' ? 0 : e.sets.length), 0);
  return {
    server, id: w.id, title: w.title,
    date: `${dayLabel(w.dayKey)}, ${hm(w.at)}`,
    meta: [workoutSummary(w.exercises.length, count), w.durationMin ? `${w.durationMin} min` : ''].filter(Boolean).join(' · '),
    effort: w.effort ?? 0,
    lifts,
  };
}

let stamp = 0;
export function trainingView(server: string, t: Training): TrainingView {
  const w = t.latest && workoutView(server, t.latest);
  const { plan, totalSets, nextHint } = planRows(t.next?.exercises ?? []);
  const current = planRows(t.currentPlan?.exercises ?? []);
  return {
    server,
    stamp: ++stamp,
    loaded: true,
    hasNext: !!t.next,
    nextTitle: t.next?.title ?? '',
    nextWhen: t.next?.when ?? '',
    nextMeta: workoutSummary(plan.length, totalSets ?? 0),
    nextHint,
    plan,
    currentPlan: current.plan,
    currentHint: current.nextHint,
    hasLatest: !!w,
    latestId: w?.id ?? '',
    latestTitle: w?.title ?? '',
    latestDate: w?.date ?? '',
    latestMeta: w?.meta ?? '',
    effort: w?.effort ?? 0,
    lifts: w?.lifts ?? [],
    history: t.history.map((h) => ({
      id: h.id,
      date: dateShort(h.at),
      title: h.title,
      volume: h.volumeKg > 0 ? `Objem ${int(h.volumeKg)} kg` : '',
      effort: h.effort ? `Námaha ${h.effort} z 5` : '',
    })),
    noteTitle: t.coachNote?.title ?? '',
    noteBody: t.coachNote?.body ?? '',
  };
}

// ---------- Progres ----------

function weekDetail(c: Progress['checkin']) {
  const detail = c?.detail;
  const count = c?.daysLogged ?? 0;
  if (!detail) return {
    workouts: '', averages: [], goalHits: '', dates: [],
    basis: !count ? 'Den se po skončení sám uzavře a pak tu uvidíš zapsaná jídla.'
      : count === 1 ? 'První záznam. Na trend je zatím brzy.'
      : `Denní průměr za ${count} ${plural(count, 'den', 'dny', 'dní')} se záznamem jídla.`,
  };
  const { days, targets, workoutTarget } = detail;
  const closed = days.filter(d => d.status === 'closed');
  const meals = closed.flatMap(d => d.totals ? [d.totals] : []);
  const sessions = closed.reduce((sum, d) => sum + (d.workouts ?? 0), 0);
  const averages: ProgressView['averages'] = [];
  let goalHits = '';
  if (meals.length && c) {
    const mean = (key: 'c' | 'f' | 'fiber') => meals.reduce((sum, t) => sum + t[key], 0) / meals.length;
    averages.push(
      { id: 'kcal', label: 'Energie', actual: kcal(c.avgKcal), amount: `${int(c.avgKcal)} / ${kcal(targets.kcal)}`, fill: pct(c.avgKcal, targets.kcal), tone: 'budget', status: '' },
      nutrient('p', 'Bílkoviny', c.avgP, targets.p, true),
      nutrient('c', 'Sacharidy', mean('c'), targets.c, true),
      nutrient('f', 'Tuky', mean('f'), targets.f, true),
      nutrient('fiber', 'Vláknina', mean('fiber'), targets.fiber, true),
    );
    const energy = closed.filter(d => d.kcalInRange).length;
    const protein = meals.filter(t => t.p >= targets.p).length;
    goalHits = `Dny v cíli · Energie (±10 %) ${energy}/${meals.length} · Bílkoviny (alespoň ${grams(targets.p)}) ${protein}/${meals.length}`;
  }
  const basis = [
    !meals.length ? 'Zatím žádný uzavřený den s jídlem.' : meals.length < 7 ? 'Průměr počítáme jen ze dnů s jídlem.' : '',
    days.some(d => d.status === 'open') ? 'Neuzavřené dny se do souhrnu nepočítají.'
      : detail.todayOpen ? 'Dnešek se započítá, až skončí.' : '',
  ].filter(Boolean).join(' ');
  const dates = [...days].reverse().map(d => {
    const t = d.totals;
    const label = dayLabel(d.dayKey);
    const n = d.workouts;
    return {
      key: d.dayKey, label: label.charAt(0).toUpperCase() + label.slice(1),
      status: d.status === 'missing' ? 'Bez záznamu' : d.status === 'open' ? 'Neuzavřeno' : '',
      energy: t ? kcal(t.kcal) : d.status === 'missing' ? '' : 'Jídlo nezapsáno',
      macros: t ? `Bílkoviny ${grams(t.p)} · Sacharidy ${dec(t.c)} g · Tuky ${grams(t.f)} · Vláknina ${grams(t.fiber)}` : '',
      sugars: t ? sugarView(t).line : '',
      training: n == null ? '' : n === 0 ? 'Trénink nezapsán' : `${n} ${plural(n, 'trénink', 'tréninky', 'tréninků')}`,
    };
  });
  return { workouts: closed.length ? `${sessions} z ${workoutTarget}` : '—', averages, goalHits, dates, basis };
}

export function progressView(server: string, p: Progress): ProgressView {
  const pts = p.weight.points, trend = p.weight.trend;
  const all = pts.concat(trend);
  const day = (k: string) => Date.parse(`${k}T12:00:00Z`) / 86400000;
  const d0 = all.length ? Math.min(...all.map((x) => day(x.dayKey))) : 0;
  const d1 = all.length ? Math.max(...all.map((x) => day(x.dayKey))) : 1;
  const kgs = all.map((x) => x.kg);
  const lo = kgs.length ? Math.floor((Math.min(...kgs) - 0.2) * 2) / 2 : 0;
  const hi = kgs.length ? Math.ceil((Math.max(...kgs) + 0.2) * 2) / 2 : 1;
  const X = (k: string) => round1(8 + ((day(k) - d0) / Math.max(1, d1 - d0)) * 296);
  const Y = (v: number) => round1(136 - ((v - lo) / Math.max(0.1, hi - lo)) * 120);
  const grid: ProgressView['grid'] = [];
  const step = hi - lo > 2 ? 1 : 0.5;
  for (let v = lo; v <= hi + 1e-9 && grid.length < 6; v += step) grid.push({ y: Y(v), label: dec(v) });
  const end = trend[trend.length - 1];
  const waist = p.waist?.points ?? [];
  const c = p.checkin;
  const days = c?.days ?? [];
  const count = c?.daysLogged ?? 0;
  const spark = (series: number[]) => {
    if (series.length < 2) return '';
    const a = Math.min(...series), b = Math.max(...series);
    return series.map((v, i) => `${round1(2 + (i / (series.length - 1)) * 60)},${round1(19 - ((v - a) / Math.max(1, b - a)) * 16)}`).join(' ');
  };
  return {
    server,
    loaded: true,
    hasCheckin: !!c,
    checkinTitle: c ? `Týden ${c.week}${c.week <= c.weeksTotal ? ` z ${c.weeksTotal}` : ''}` : '',
    period: days.length === 7 ? `${dateShort(days[0].dayKey)} – ${dateShort(days[6].dayKey)}` : 'Posledních 7 dní',
    days: days.map(d => ({ key: d.dayKey, label: dayLabel(d.dayKey).slice(0, 2), state: d.logged ? 'logged' : 'empty' })),
    daysLogged: `${count} z 7`,
    avgKcal: c && count ? int(c.avgKcal) : '',
    avgP: c && count ? grams(c.avgP) : '',
    ...weekDetail(c),
    verdictTone: c?.verdict.tone ?? '',
    // A proposed target has its own card with buttons.
    verdict: c && !p.targets?.advice.kcal && (c.verdict.tone === 'adjust' || count >= 4) ? c.verdict.label : '',
    target: p.targets ? `${kcal(p.targets.now.kcal)} · ${grams(p.targets.now.p)} bílkovin` : '',
    targetWhy: (p.targets?.advice.reason ?? '').replace(/(\d) (?=\d{3})/g, '$1\u00a0'), // numbers stay on one line
    targetKcal: p.targets?.now.kcal ?? 0,
    proposedKcal: p.targets?.advice.kcal ?? 0,
    proposed: p.targets?.advice.kcal ? kcal(p.targets.advice.kcal).replace(/\s*kcal$/, '') : '',
    summary: c?.summary ?? '',
    hasWeight: pts.length > 1,
    weightLatest: p.weight.latest !== null ? `${dec(p.weight.latest)} kg` : '',
    weightChange: p.weight.change4w !== null
      ? `${signed(p.weight.change4w)} kg za 4 týdny`
      : pts.length > 1 ? `${dateShort(pts[0].dayKey)} – ${dateShort(pts[pts.length - 1].dayKey)} · vážení a klouzavý průměr`
      : pts.length ? `První vážení ${dateShort(pts[0].dayKey)} Další bod přibude po vážení v jiný den.` : 'Zvaž se po probuzení, ideálně před jídlem.',
    dots: pts.map((x) => ({ x: X(x.dayKey), y: Y(x.kg) })),
    trend: trend.map((x) => `${X(x.dayKey)},${Y(x.kg)}`).join(' '),
    hasWaist: !!p.waist,
    waistLatest: p.waist?.latest != null ? `${dec(p.waist.latest)} cm` : '',
    waistChange: !waist.length ? 'Napiš kouči třeba „pas 84 cm“.'
      : waist.length > 1 ? `${signed(round1(waist[waist.length - 1].cm - waist[0].cm))} cm od ${dateShort(waist[0].dayKey)}`
      : `První měření ${dateShort(waist[0].dayKey)}`,
    waistSpark: spark(waist.map((x) => x.cm)),
    endX: end ? X(end.dayKey) : 0,
    endY: end ? Y(end.kg) : 0,
    grid,
    strength: p.strength.map((s) => ({
      name: s.name,
      value: s.unit === 'reps' ? `${int(s.e1rm)} opak.` : `${dec(s.e1rm)} kg`,
      change: s.series.length < 2 || !s.series[0] ? '' : `${s.changePct > 0 ? '+' : ''}${int(s.changePct)} %`,
      up: s.changePct > 0,
      spark: s.series[0] ? spark(s.series) : '',
    })),
  };
}

// ---------- Mozek ----------

const ROLES: [keyof Settings['roles'], string][] = [['chat', 'Chat s koučem'], ['photo', 'Fotky jídla'], ['weekly', 'Týdenní kontrola']];
const PROVIDERS: Record<string, string> = { anthropic: 'Claude', openai: 'OpenAI' };
const EFFORT: Record<string, string> = { low: 'úsilí nízké', medium: 'úsilí střední', high: 'úsilí vysoké' };

export function settingsView(server: string, s: Settings): SettingsView {
  const models = s.available.flatMap((p) => p.models);
  return {
    server,
    loaded: true,
    roles: ROLES.map(([role, label]) => {
      const m = s.roles[role];
      // Each role carries its own menu, its choice checked, so a row never looks into another list.
      const options = s.available.map((p) => ({
        provider: p.provider,
        label: PROVIDERS[p.provider] ?? p.provider,
        models: p.models.map((o) => ({ id: o.id, label: o.label, checked: p.provider === m.provider && o.id === m.model })),
      }));
      return { role, label, provider: m.provider, model: m.model, modelLabel: modelLabel(m.model, models), effort: m.effort ? EFFORT[m.effort] ?? m.effort : '', options };
    }),
    chatModel: modelLabel(s.roles.chat.model, models),
    stt: `${s.stt.model} · ${PROVIDERS[s.stt.provider] ?? s.stt.provider}`,
    usageSince: `Od ${dateShort(s.usage.since)}`,
    usageTotal: usd(s.usage.usd),
    usage: s.usage.byProvider.map((u) => ({
      provider: u.provider,
      label: PROVIDERS[u.provider] ?? u.provider,
      messages: `${int(u.messages)} ${plural(u.messages, 'zpráva', 'zprávy', 'zpráv')}`,
      usd: usd(u.usd),
    })),
    memory: s.memory.map((m) => ({ id: m.id, text: m.text, date: dateShort(m.at) })),
    remindersOn: s.reminders.enabled,
    remindersMax: s.reminders.maxPerDay,
  };
}

const REMINDER_ROUTE: Record<string, string> = { meal: '/', gym: '/fitko', sleep: '/', checkin: '/progres' };
export function reminderView(r: Reminder): ReminderView {
  return { id: r.id, at: ms(r.at), title: r.title, body: r.body, route: REMINDER_ROUTE[r.kind] ?? '/' };
}
