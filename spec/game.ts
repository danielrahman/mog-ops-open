// MOG OPS game rules: levels, XP, missions, streak and the coach's short lines.
// Pure data and pure functions only, so the server computes with it and the app can show it.
// Tone: plain and friendly, never shaming. No character, no army, no memes.

// A level. The API calls it a rank (RankState in api.ts); the app shows "Úroveň 3".
export interface Rank {
  id: string;
  name: string;
  xp: number; // where the level starts
  level: number;
}

// With ~120 XP on a good day: level 5 in about two weeks, level 10 around day 85,
// the end of the 12-week plan.
export const RANKS: Rank[] = [
  { id: 'level1', name: 'Úroveň 1', xp: 0, level: 1 },
  { id: 'level2', name: 'Úroveň 2', xp: 250, level: 2 },
  { id: 'level3', name: 'Úroveň 3', xp: 600, level: 3 },
  { id: 'level4', name: 'Úroveň 4', xp: 1100, level: 4 },
  { id: 'level5', name: 'Úroveň 5', xp: 1800, level: 5 },
  { id: 'level6', name: 'Úroveň 6', xp: 2700, level: 6 },
  { id: 'level7', name: 'Úroveň 7', xp: 3900, level: 7 },
  { id: 'level8', name: 'Úroveň 8', xp: 5500, level: 8 },
  { id: 'level9', name: 'Úroveň 9', xp: 7500, level: 9 },
  { id: 'level10', name: 'Úroveň 10', xp: 10000, level: 10 },
];

export function rankIndex(xp: number): number {
  let i = 0;
  for (let k = 0; k < RANKS.length; k++) if (xp >= RANKS[k].xp) i = k;
  return i;
}

export function rankState(xp: number) {
  const i = rankIndex(xp);
  const r = RANKS[i];
  const n = RANKS[i + 1] ?? null;
  return {
    id: r.id,
    name: r.name,
    xp,
    floorXp: r.xp,
    next: n ? { id: n.id, name: n.name, xp: n.xp } : null,
    progress: n ? Math.min(1, (xp - r.xp) / (n.xp - r.xp)) : 1,
  };
}

// ---------- XP ----------
export const XP = {
  meal: 10, // per logged meal, at most MEAL_XP_CAP per day
  mealCap: 4,
  workout: 50,
  record: 25, // per personal record, at most 3 per workout
  recordCap: 3,
  weight: 5,
  kcalInRange: 20, // day within ±10 % of the kcal target
  dayClosed: 10,
  streakBonusCap: 30, // day close adds min(streak days, 30)
} as const;

// ---------- Missions: three on a training day, two on a rest day ----------
// 1) log two meals, 2) the day's training (left out on a rest day), 3) protein in range.
export const MISSIONS = {
  meals: { label: 'Zapiš 2 jídla', xp: 20, target: 2 },
  training: { label: (title: string) => title, xp: 50 }, // e.g. "Trénink B"
  protein: { label: (lo: number, hi: number) => `Bílkoviny ${lo}-${hi} g`, xp: 30 },
} as const;

// ---------- Streak ----------
// A day counts when at least one meal or a workout is logged.
// A missed day uses a freeze automatically. Freezes: max 2, one earned for each full 7 days.
export const STREAK = { freezeMax: 2, freezeEvery: 7 } as const;

// ---------- Targets ----------
// Starting point for a gentle 6–8 week cut. The protein quest still unlocks at 130 g.
export const TARGETS = { kcal: 2300, p: 150, c: 260, f: 73, fiber: 30, proteinRange: [130, 150] } as const;
export const DAY_START_HOUR = 0; // a day starts at midnight, Europe/Prague; the person can move it (rules.ts)
export const MAX_REMINDERS_PER_DAY = 10;

// ---------- Coach ----------
// The coach has no character: a plain, short, friendly voice, always on the person's side.
// The API still calls its line on Dnes `mascot` (api.ts MascotLine); `mood` stays for it.
export const MASCOT = {
  name: 'Kouč',
  persona:
    'Mluvíš česky, tykáš, krátce, věcně a přátelsky. Nehraješ žádnou postavu a nevtipkuješ. ' +
    'Nikdy nezahanbuješ a nevyčítáš. Čísla píšeš přesně, nejisté věci jako rozsah.',
};

export type MascotMood = 'proud' | 'hyped' | 'stern' | 'sleepy' | 'chill';

// Short lines per event for the coach's line on Dnes and the closed day. The server picks
// one (rotating, never the same twice in a row). Dnes shows only news and advice: the server
// blanks confirmations and instructions there (DNES_QUIET in server/src/gamelogic.ts).
export const MASCOT_LINES: Record<string, { mood: MascotMood; lines: string[] }> = {
  wake: { mood: 'chill', lines: ['Den začíná. První jídlo zapiš hlasem nebo fotkou.', 'Nový den. Zapisuj průběžně, klidně i zpětně.'] },
  mealProtein: { mood: 'proud', lines: ['Zapsáno, bílkoviny přibyly.', 'Zapsáno. Dobrá porce bílkovin.'] },
  meal: { mood: 'chill', lines: ['Zapsáno.', 'Zapsáno. Počítá se celý týden, ne jedno jídlo.'] },
  leftover: { mood: 'proud', lines: ['Zapsáno i se zbytkem na potom.', 'Zbytek čeká na potom. Započítá se, až ho sníš.'] },
  workout: { mood: 'hyped', lines: ['Trénink zapsaný.', 'Odcvičeno a zapsáno.'] },
  record: { mood: 'hyped', lines: ['Nový osobní rekord.', 'Osobní rekord, zapsáno.'] },
  proteinHit: { mood: 'proud', lines: ['Bílkoviny na dnešek splněné.', 'Cíl bílkovin je splněný.'] },
  proteinLow: { mood: 'stern', lines: ['Bílkovinám ještě kus chybí.', 'Do cíle bílkovin ještě kus zbývá.'] },
  late: { mood: 'sleepy', lines: ['Je pozdě. Spánek pomáhá regeneraci.', 'Je pozdě, regenerace je taky trénink.'] },
  dayClosed: { mood: 'proud', lines: ['Den je uzavřený.', 'Uzavřeno. Zítra navážeme.'] },
  streak7: { mood: 'hyped', lines: ['Sedm dní v řadě.', 'Celý týden bez přerušení.'] },
  freezeUsed: { mood: 'chill', lines: ['Včerejší pauzu pokrylo zmrazení, řada drží.', 'Den pauzy pokrylo zmrazení. Řada pokračuje.'] },
  promoted: { mood: 'hyped', lines: ['Nová úroveň.', 'Postup na další úroveň.'] },
  weight: { mood: 'chill', lines: ['Váha zapsaná. Počítá se trend, ne jeden den.', 'Váha zapsaná.'] },
  idle: { mood: 'chill', lines: ['Jídlo zapiš hlasem nebo fotkou.', 'Zapsat jde kdykoli, i zpětně.'] },
};
