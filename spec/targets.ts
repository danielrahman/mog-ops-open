// Daily targets: the first estimate from body measures, and the correction from what the person really eats and weighs.
// Pure functions, shared by the server and the app.
//
// The first estimate is only a formula. After about two weeks the diary knows better: energy used is what was eaten minus
// what the body stored (about 7700 kcal per kg). Steps and workouts are already inside that number, so nothing is added
// for them. Meals logged a little too low every day do not matter either, because the target is counted the same way.

export type Goal = 'cut' | 'keep' | 'gain';

export interface Targets {
  kcal: number;
  p: number;
  c: number;
  f: number;
  fiber: number;
  proteinRange: readonly [number, number]; // the mission counts from the first number
}

export type Sex = 'm' | 'f' | 'x'; // x: not said, counted halfway between the two formulas
export type Activity = 'low' | 'mid' | 'high';

/** What the first estimate needs. All of it is optional in the app; without it the estimate uses weight alone. */
export interface Body {
  kg: number;
  cm: number;
  birthYear: number;
  sex: Sex;
  activity: Activity;
}

export const KCAL_MIN = 1200;
export const KCAL_MAX = 6000;
const KCAL_PER_KG_BODY = 7700;
const round50 = (n: number) => Math.round(n / 50) * 50;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** The mission starts a little below the target, on a round number: 150 g gives 130-150 g. */
export const proteinRange = (p: number): [number, number] => [Math.round((p * 0.87) / 5) * 5, p];

/** Fat about 28 % of energy, the rest of it carbs. */
export function targetsFrom(kcal: number, p: number): Targets {
  const f = Math.round((kcal * 0.28) / 9);
  return { kcal, p, f, c: Math.max(50, Math.round((kcal - 4 * p - 9 * f) / 4)), fiber: clamp(Math.round(kcal / 80), 20, 40), proteinRange: proteinRange(p) };
}

// ---------- the first estimate ----------

const KCAL_PER_KG: Record<Goal, number> = { cut: 26, keep: 31, gain: 35 };
const ACTIVITY: Record<Activity, number> = { low: 1.4, mid: 1.55, high: 1.75 };
const SEX: Record<Sex, number> = { m: 5, f: -161, x: -78 };

export const bmi = (kg: number, cm: number): number => kg / (cm / 100) ** 2;

/** Energy at rest by Mifflin and St Jeor. */
export const restKcal = (b: Body, year: number): number => 10 * b.kg + 6.25 * b.cm - 5 * (year - b.birthYear) + SEX[b.sex];

/** Below this neither the estimate nor the coach goes. */
export const kcalFloor = (body: Body | undefined, year: number): number => (body ? Math.max(KCAL_MIN, Math.ceil(restKcal(body, year) / 50) * 50) : 1500);

/** Where the goal puts food against the energy used. */
const forGoal = (used: number, goal: Goal): number => (goal === 'cut' ? used - Math.min(500, used * 0.15) : goal === 'gain' ? used * 1.07 : used);

/** Losing weight makes no sense for somebody slim or still growing. BMI is used for nothing else. */
export function safeGoal(goal: Goal, body: Body | undefined, year: number): { goal: Goal; why: '' | 'slim' | 'young' } {
  if (goal !== 'cut' || !body) return { goal, why: '' };
  if (year - body.birthYear < 18) return { goal: 'keep', why: 'young' };
  return bmi(body.kg, body.cm) < 20 ? { goal: 'keep', why: 'slim' } : { goal, why: '' };
}

/** A rough start from body weight alone. */
export function suggestTargets(kg: number, goal: Goal): Targets {
  return targetsFrom(clamp(round50(kg * KCAL_PER_KG[goal]), 1500, 4500), clamp(Math.round((kg * 1.8) / 5) * 5, 70, 220));
}

/** The start from all measures. Protein counts at most the weight at BMI 27, so it does not grow with body fat. */
export function startTargets(body: Body, goal: Goal, year: number): Targets {
  const kcal = forGoal(restKcal(body, year) * ACTIVITY[body.activity], safeGoal(goal, body, year).goal);
  const lean = Math.min(body.kg, 27 * (body.cm / 100) ** 2);
  return targetsFrom(clamp(round50(kcal), kcalFloor(body, year), 4500), clamp(Math.round((lean * 1.8) / 5) * 5, 70, 220));
}

// ---------- the correction from the diary ----------

export interface TargetAdvice {
  /** waiting: too little data. hold: the target fits. change: `kcal` is the proposed target. */
  state: 'waiting' | 'hold' | 'change';
  reason: string; // Czech, one to three sentences
  used: { low: number; high: number } | null; // measured energy use a day
  perWeek: number | null; // kg a week, by the line through the weigh-ins
  kcal: number | null;
}

const WINDOW = 28;
const NEED = { weighIns: 6, span: 14, share: 0.7, fresh: 4 };
const HOLD_DAYS = 7; // at most one decision a week
const STEP = 200;
const TOO_NOISY = 350;

const dayNo = (key: string) => Date.parse(`${key}T12:00:00Z`) / 86_400_000;
const cz = (n: number, d = 0) => n.toFixed(d).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, d ? '' : ' ');
const signed = (n: number) => `${n > 0 ? '+' : ''}${cz(n, 1)}`;

/**
 * `days` are finished days with food, `weights` one weigh-in a day, both in any order. `decided` is the day the target was
 * last set or confirmed.
 */
export function targetAdvice(input: {
  today: string;
  goal: Goal;
  kcal: number;
  floor: number;
  days: { dayKey: string; kcal: number }[];
  weights: { dayKey: string; kg: number }[];
  decided: string | null;
}): TargetAdvice {
  const today = dayNo(input.today);
  const w = input.weights.map((x) => ({ d: dayNo(x.dayKey), kg: x.kg })).filter((x) => x.d <= today && x.d >= today - WINDOW).sort((a, b) => a.d - b.d);
  const from = w[0]?.d ?? today;
  const to = w.at(-1)?.d ?? today;
  const span = to - from;
  // Half-eaten records say nothing about a day. What is eaten on the last weigh-in's day comes after the scales.
  const food = input.days.filter((x) => dayNo(x.dayKey) >= from && dayNo(x.dayKey) < to && x.kcal >= input.kcal * 0.5);
  const wait = (reason: string): TargetAdvice => ({ state: 'waiting', reason, used: null, perWeek: null, kcal: null });

  const missing: string[] = [];
  if (w.length < NEED.weighIns) missing.push(`aspoň ${NEED.weighIns} vážení (zatím ${w.length})`);
  if (w.length > 1 && span < NEED.span) missing.push(`${NEED.span} dní mezi prvním a posledním (zatím ${span})`);
  if (w.length > 0 && today - to > NEED.fresh) missing.push('čerstvé vážení');
  if (span >= NEED.span && food.length < span * NEED.share) missing.push(`zapsané jídlo aspoň v ${Math.ceil(span * NEED.share)} dnech z ${span} (zatím ${food.length})`);
  if (missing.length) return wait(`Na výpočet podle tebe potřebuju ${missing.join(', ')}. Do té doby cíl neměním.`);

  const midD = w.reduce((s, x) => s + x.d, 0) / w.length;
  const midKg = w.reduce((s, x) => s + x.kg, 0) / w.length;
  const spread = w.reduce((s, x) => s + (x.d - midD) ** 2, 0);
  const slope = w.reduce((s, x) => s + (x.d - midD) * (x.kg - midKg), 0) / spread;
  const rest = w.reduce((s, x) => s + (x.kg - midKg - slope * (x.d - midD)) ** 2, 0);
  // Weight moves by a few hundred grams of water a day even when these points happen to line up.
  const error = (Math.max(0.3, Math.sqrt(rest / (w.length - 2))) / Math.sqrt(spread)) * KCAL_PER_KG_BODY;
  if (error > TOO_NOISY) return wait('Váha zatím moc skáče, než aby se z ní dal výdej spočítat. Važ se častěji, nejlíp ráno po probuzení. Do té doby cíl neměním.');

  const eaten = food.reduce((s, x) => s + x.kcal, 0) / food.length;
  const used = eaten - slope * KCAL_PER_KG_BODY;
  if (used < KCAL_MIN || used > KCAL_MAX) return wait('Výdej z těchhle čísel nevychází rozumně, nejspíš chybí část jídel. Cíl neměním.');
  const perWeek = Math.round(slope * 70) / 10 || 0;
  const range = { low: round50(used - error), high: round50(used + error) };
  const facts = `Za ${span} dní jíš průměrně ${cz(eaten)} kcal a váha se mění o ${signed(perWeek)} kg týdně, takže vydáš asi ${cz(range.low)}-${cz(range.high)} kcal denně.`;
  const base = { used: range, perWeek };

  const diff = Math.max(input.floor, forGoal(used, input.goal)) - input.kcal;
  const next = clamp(round50(input.kcal + clamp(diff, -STEP, STEP)), input.floor, KCAL_MAX);
  const recent = input.decided !== null && today - dayNo(input.decided) < HOLD_DAYS;
  if (Math.abs(diff) < Math.max(100, error) || Math.abs(next - input.kcal) < 50) {
    const off = Math.round((eaten - input.kcal) / 10) * 10;
    const gap = Math.abs(off) >= 200 ? ` Cíl sedí, jen jíš v průměru o ${cz(Math.abs(off))} kcal ${off > 0 ? 'víc' : 'míň'}.` : ' Cíl sedí.';
    return { state: 'hold', reason: facts + gap, ...base, kcal: null };
  }
  if (recent) return { state: 'hold', reason: `${facts} Cíl se měnil nebo potvrdil před pár dny, další úpravu navrhnu nejdřív po týdnu.`, ...base, kcal: null };
  const plan = { cut: 'na pomalé hubnutí', keep: 'na držení váhy', gain: 'na pomalé nabírání' }[input.goal];
  return { state: 'change', reason: `${facts} ${plan[0].toUpperCase()}${plan.slice(1)} navrhuju ${cz(next)} místo ${cz(input.kcal)} kcal.`, ...base, kcal: next };
}
