import type { MealItem, NutrientKey, NutrientTotals, Nutrients } from "../../spec/api";
import { czNum, plainDashes, round } from "./util";

const labels: Record<NutrientKey, string> = {
  saltG: "sůl", sodiumMg: "sodík", calciumMg: "vápník", waterG: "voda", pheMg: "PHE",
  saturatedFatG: "nasycené tuky", transFatG: "trans tuky", monoFatG: "mononenasycené tuky",
  polyFatG: "polynenasycené tuky", cholesterolMg: "cholesterol",
};
const keys = Object.keys(labels) as NutrientKey[];

export type NutrientInput = { source: string } & Partial<Record<NutrientKey, number | null>>;

export function cleanNutrients(raw?: NutrientInput | null): MealItem["nutrients"] {
  if (!raw || typeof raw.source !== "string" || !raw.source.trim()) return;
  const values: Nutrients = {};
  for (const key of keys) {
    const n = raw[key];
    if (n != null && Number.isFinite(n) && n >= 0) values[key] = round(n, 4);
  }
  if (Object.keys(values).length) return { ...values, source: plainDashes(raw.source.trim()).slice(0, 120) };
}

// Coverage is independent per nutrient. A known zero counts as data, a missing value does not.
export function sumNutrients(parts: NutrientTotals[], fraction = 1): NutrientTotals {
  const nutrients: Nutrients = {};
  const partial: NutrientKey[] = [];
  for (const key of keys) {
    const known = parts.filter(p => p.nutrients?.[key] != null);
    if (!known.length) continue;
    nutrients[key] = round(known.reduce((sum, p) => sum + (p.nutrients?.[key] ?? 0), 0) * fraction, 4);
    if (known.length < parts.length || parts.some(p => p.nutrientsPartial?.includes(key))) partial.push(key);
  }
  if (!Object.keys(nutrients).length) return {};
  return partial.length ? { nutrients, nutrientsPartial: partial } : { nutrients };
}

export function nutrientText(t: NutrientTotals): string {
  const fields: string[] = [];
  for (const key of keys) {
    const value = t.nutrients?.[key];
    if (value == null) continue;
    const prefix = t.nutrientsPartial?.includes(key) ? "nejméně " : "";
    fields.push(`${labels[key]} ${prefix}${czNum(value, 4)} ${key.endsWith("Mg") ? "mg" : "g"}`);
  }
  return fields.length ? " " + fields.join(", ") + "." : "";
}
