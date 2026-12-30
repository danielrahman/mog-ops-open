// The app's own recipes from data/recepty.json, bundled at build time, its search, and the text the coach's search_food tool returns: these items first, then
// Kalorické tabulky (kt.ts).
import recepty from "../../data/recepty.json";
import type { KtHit, KtLookup, KtNutrients, KtUnits } from "./kt";
import { czNum, normalizeText } from "./util";

export interface FoodItem {
  id: string;
  name: string;
  source: string;
  price: number | null;
  kcal: number;
  low: number;
  high: number;
  p: number;
  c: number;
  f: number;
  portion: string;
  note: string;
}

interface RawItem {
  id: string;
  name: string;
  price?: number | null;
  kcal: number;
  low: number;
  high: number;
  p: number;
  c: number;
  f: number;
  portion?: string;
  note?: string;
}

const SOURCES: [string, RawItem[]][] = [["Recepty", recepty as RawItem[]]];

export const FOODS: FoodItem[] = SOURCES.flatMap(([source, items]) =>
  items.map((it) => ({
    id: it.id,
    name: it.name,
    source,
    price: typeof it.price === "number" ? it.price : null,
    kcal: Number(it.kcal),
    low: Number(it.low),
    high: Number(it.high),
    p: Number(it.p),
    c: Number(it.c),
    f: Number(it.f),
    portion: it.portion ?? "",
    note: it.note ?? "",
  })),
);

const BY_ID = new Map(FOODS.map((f) => [f.id.toUpperCase(), f]));

export function foodById(id: string | undefined | null): FoodItem | undefined {
  if (!id) return undefined;
  return BY_ID.get(id.trim().toUpperCase());
}

const INDEX = FOODS.map((food) => ({
  food,
  tokens: normalizeText(`${food.name} ${food.source}`).split(" ").filter(Boolean),
}));

function tokenScore(query: string, token: string): number {
  if (query === token) return 1;
  let common = 0;
  while (common < query.length && common < token.length && query[common] === token[common]) common++;
  const shorter = Math.min(query.length, token.length);
  // Czech endings (kotleta, kotletu) share a stem and differ by a few letters; "milko" and "milkshake" do not.
  if (common >= 4 && common >= Math.ceil(shorter * 0.7) && Math.abs(query.length - token.length) <= 3) return 0.75;
  if (query.length >= 3 && token.startsWith(query)) return 0.6;
  // decimal sizes like "0 5" in "0,5 l" stay as separate tokens
  return 0;
}

/** Items matching `query` by words (diacritics and case ignored, light prefix matching), best first. */
export function searchFood(query: string, limit = 8): { item: FoodItem; score: number }[] {
  const direct = foodById(query);
  if (direct) return [{ item: direct, score: 1 }];
  const terms = normalizeText(query)
    .split(" ")
    .filter((t) => t.length >= 2 || /\d/.test(t));
  if (terms.length === 0) return [];
  const scored = INDEX.map(({ food, tokens }) => {
    let sum = 0;
    let hits = 0;
    for (const term of terms) {
      let best = 0;
      for (const token of tokens) best = Math.max(best, tokenScore(term, token));
      if (best > 0) hits++;
      sum += best;
    }
    return { item: food, score: hits === 0 ? 0 : sum / terms.length };
  }).filter((r) => r.score > 0);
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  return scored.slice(0, Math.max(1, Math.min(limit, 20)));
}

function sizeText(portion: { label: string; amount: number }, unit: KtUnits["unit"]): string {
  const amount = czNum(portion.amount, 1);
  return portion.label.replace(/\s/g, "").includes(amount.replace(/\s/g, "")) ? portion.label : `${portion.label} (${amount} ${unit ?? "g"})`;
}

const NUTRIENT_LABELS: [keyof KtNutrients, string, "g" | "mg"][] = [
  ["sugars", "z toho cukry", "g"],
  ["saltG", "sůl", "g"],
  ["sodiumMg", "sodík", "mg"],
  ["calciumMg", "vápník", "mg"],
  ["waterG", "voda", "g"],
  ["pheMg", "fenylalanin", "mg"],
  ["saturatedFatG", "nasycené tuky", "g"],
  ["transFatG", "trans tuky", "g"],
  ["monoFatG", "mononenasycené tuky", "g"],
  ["polyFatG", "polynenasycené tuky", "g"],
  ["cholesterolMg", "cholesterol", "mg"],
];

function ktLine(hit: KtHit): string {
  const v = (n: number | null) => (n === null ? "?" : czNum(n, 1));
  const unit = hit.units?.unit ?? null;
  const base = unit ? `na 100 ${unit}` : "na 100 g nebo ml";
  const sizes = hit.units?.portions.length ? ` | ${hit.units.portions.map((p) => sizeText(p, unit)).join(", ")}` : "";
  const extras = NUTRIENT_LABELS.flatMap(([key, label, measure]) => {
    const n = hit[key];
    return n == null ? [] : [`${label} ${czNum(n, 6)} ${measure}`];
  });
  const detail = extras.length ? ` | ${extras.join(", ")}` : "";
  return `${hit.title} | ${v(hit.kcal)} kcal | B ${v(hit.p)} S ${v(hit.c)} T ${v(hit.f)} vl. ${v(hit.fiber)}${detail} | ${base}${sizes}`;
}

/** What search_food hands the coach: the app's own items (whole portions), then Kalorické tabulky (per 100 g or 100 ml). */
export function searchText(own: { item: FoodItem }[], kt: KtLookup | null, limit: number): string {
  const lines: string[] = [];
  if (own.length) {
    lines.push("Vlastní databáze (hodnoty pro porci v řádku):");
    for (const { item: f } of own) {
      const note = f.note ? ` Pozn.: ${f.note.slice(0, 160)}` : "";
      lines.push(`${f.id} | ${f.name} | ${f.source} | ${f.kcal} kcal (${f.low}-${f.high}) | B ${czNum(f.p, 1)} S ${czNum(f.c, 1)} T ${czNum(f.f, 1)} | porce: ${f.portion.slice(0, 140)}${note}`);
    }
  } else {
    lines.push("Vlastní databáze: nic.");
  }
  if (kt) {
    if (kt.note) lines.push(kt.note);
    const hits = kt.hits.slice(0, limit);
    if (hits.length) {
      const of = kt.total > hits.length ? `, ${hits.length} z ${czNum(kt.total)} shod` : "";
      lines.push(`Kalorické tabulky (hodnoty na 100 g nebo 100 ml${of}):`);
      for (const hit of hits) lines.push(ktLine(hit));
    } else {
      lines.push(kt.note ? "Kalorické tabulky: nic." : "Kalorické tabulky: nic. Hledají všechna slova naráz, zkus méně slov (značka, druh, příchuť).");
    }
  }
  return lines.join("\n");
}
