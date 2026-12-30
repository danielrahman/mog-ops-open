// What the meal plan may offer: foods to leave out, foods to prefer and the person's own meals.
import { getKv, setKv } from "./store";
import { normalizeText } from "./util";

export interface OwnDish {
  title: string;
  tip: string; // ingredients and how to make it
  when: "first" | "main" | "snack";
  kcal: number;
  p: number;
  c: number;
  f: number;
  fiber: number;
}

export interface FoodPrefs {
  avoid: string[];
  prefer: string[];
  dishes: OwnDish[];
}

const KEY = "food_prefs";
export const NO_PREFS: FoodPrefs = { avoid: [], prefer: [], dishes: [] };

export const foodPrefsOf = (sql: SqlStorage): FoodPrefs => ({ ...NO_PREFS, ...getKv<Partial<FoodPrefs>>(sql, KEY) });
export const saveFoodPrefs = (sql: SqlStorage, prefs: FoodPrefs): void => setKv(sql, KEY, prefs);

/** Czech endings change ("vločky", "vloček"), so a word matches by its beginning and a similar length. */
function sameWord(word: string, wanted: string): boolean {
  if (wanted.length < 4) return word === wanted || (word.startsWith(wanted) && word.length <= wanted.length + 2);
  const stem = wanted.slice(0, Math.max(3, wanted.length - (wanted.length > 5 ? 2 : 1)));
  return word.startsWith(stem) && word.length <= wanted.length + 3;
}

/** How many of the words in `wanted` stand in `text`, both as written by a person. */
export function wordsFound(text: string, wanted: string): { found: number; of: number } {
  const words = normalizeText(text).split(" ");
  const asked = normalizeText(wanted).split(" ").filter(Boolean);
  return { found: asked.filter((w) => words.some((x) => sameWord(x, w))).length, of: asked.length };
}

/** All the words of any of the phrases. */
export const mentions = (text: string, phrases: readonly string[]): boolean =>
  phrases.some((p) => {
    const { found, of } = wordsFound(text, p);
    return of > 0 && found === of;
  });
