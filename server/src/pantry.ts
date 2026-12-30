import type { StoredItem } from "./gamelogic";
import { foodKind, validDate, type Delivery, type Purchase } from "./rohlik-data";
import { getKv, mealsBetween, setKv } from "./store";
import { addDays, calendarDate, daysBetween, isoLocal, localToMs } from "./time";
import { normalizeText, round } from "./util";

type Row = { id: string; sku: number; day: string; at: number; data: string; corrections: string };
type Unit = "ks" | "g" | "ml";
type Corrections = {
  count?: { at: number; value: number; unit: Unit };
  useBy?: string;
  bestBefore?: string;
  opened?: string;
  frozen?: string;
};
type Stock = Purchase & { id: string; day: string; at: number; info: Corrections; left: number; uncertain: boolean; byName?: boolean };
const windowDays = { raw: 1, chilled: 6, bread: 2, produce: 5, dry: 60, jar: 45 };

export function saveDeliveries(sql: SqlStorage, deliveries: Delivery[], now: number) {
  let changed = 0;
  for (const delivery of deliveries) {
    const current = new Map(
      sql
        .exec<Row>("SELECT * FROM grocery_lots WHERE delivery = ?", delivery.key)
        .toArray()
        .map((r) => [r.sku, r]),
    );
    const at = localToMs(delivery.date, Math.floor(delivery.fromMinute / 60), delivery.fromMinute % 60);
    for (const item of delivery.items) {
      const row = current.get(item.sku);
      current.delete(item.sku);
      const old = row && (JSON.parse(row.data) as Purchase);
      // Preserve catalogue data through a transient enrichment failure, and all user corrections on reimport.
      const label = old?.label ? { ...old.label, ...item.label } : item.label;
      const data = JSON.stringify({ ...item, label });
      if (row && row.at === at && row.data === data) continue;
      sql.exec(
        `INSERT INTO grocery_lots(id,delivery,day,at,sku,data) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET day=excluded.day,at=excluded.at,data=excluded.data`,
        delivery.key + "-" + item.sku,
        delivery.key,
        delivery.date,
        at,
        item.sku,
        data,
      );
      changed++;
    }
    // A fully reclaimed line disappears from a complete, refreshed delivery.
    for (const row of current.values()) {
      sql.exec("DELETE FROM grocery_lots WHERE id=?", row.id);
      changed++;
    }
  }
  setKv(sql, "pantryUpdated", now);
  return { changed, ...pantryStats(sql) };
}

export function pantryStats(sql: SqlStorage) {
  const counts = sql
    .exec<{
      deliveries: number;
      products: number;
      lines: number;
      first: string | null;
      latest: string | null;
    }>("SELECT COUNT(DISTINCT delivery) deliveries, COUNT(DISTINCT sku) products, COUNT(*) lines, MIN(day) first, MAX(day) latest FROM grocery_lots")
    .one();
  return { ...counts, updated: getKv<number>(sql, "pantryUpdated") ?? null };
}

function stock(row: Row): Stock {
  const item: Purchase = JSON.parse(row.data);
  const info: Corrections = JSON.parse(row.corrections);
  let left = item.amount ?? item.units;
  if (info.count) left = info.count.unit === "ks" ? (info.count.value * left) / item.units : info.count.value;
  return { ...item, id: row.id, day: row.day, at: row.at, info, left, uncertain: false };
}

// A date on the package is evidence, time since a delivery is only a reason to check.
// Do not use the diary's 09:00 day boundary for food safety.
function advice(item: Stock, date: string) {
  const { info, label } = item;
  const age = daysBetween(item.day, date);
  const kind = foodKind(item.name)!;
  const review = (reason: string) => ({ status: "check" as const, reason, priority: false });
  const stop = (reason: string) => ({ status: "avoid" as const, reason, priority: false });
  if (item.left <= 0) return { status: "gone" as const, reason: "Vyčerpáno podle záznamů.", priority: false };
  if (info.frozen && info.opened && label?.openedDays && daysBetween(info.opened, info.frozen) > label.openedDays) {
    return stop("Zmrazeno až po lhůtě výrobce od otevření. Nejíst.");
  }
  if (info.frozen && (!info.useBy || info.frozen <= info.useBy)) {
    return review("Domácí zmrazení. Ověřit včasnost, nepřerušené mražení a rozmrazení v lednici. Syrové znovu nemrazit.");
  }
  if (info.useBy && date > info.useBy) return stop("Po datu spotřebujte do. Nejíst ani při normální vůni.");
  if (info.opened) {
    const since = daysBetween(info.opened, date);
    if (label?.openedDays && since > label.openedDays) return stop("Po lhůtě výrobce od otevření. Nejíst.");
    if (label?.openedDays && since === label.openedDays) return review("Ověřit přesný čas otevření. Po lhůtě výrobce nejíst.");
    if (!label?.openedDays && since > 0) return review("Otevřené. Zjistit lhůtu na obalu a skladování.");
  }
  if (info.bestBefore && date > info.bestBefore)
    return review("Po minimální trvanlivosti. Týká se kvality, ověř obal, skladování a stav.");
  if (item.uncertain) return review("V deníku je spotřeba bez srovnatelné hmotnosti nebo množství. Ověřit zbytek.");
  if (age > (label?.frozen ? 60 : windowDays[kind])) {
    return review(
      kind === "raw"
        ? "Starší dodávka masa či ryb. Nenavrhovat. Zjistit datum na obalu, chlazení a případné včasné zmrazení."
        : "Starší nákup. Ověřit, jestli ještě zbývá, obal, otevření a skladování.",
    );
  }
  const priority = !label?.frozen && (kind === "raw" || !!info.opened || info.useBy === date || info.bestBefore === date);
  const reason = label?.frozen
    ? "Ověřit nepřerušené mražení. Po rozmrazení znovu nezmrazovat."
    : kind === "raw"
      ? "Nejdřív ověřit spotřebujte do a nepřerušené chlazení. Důkladně propéct."
      : "Ověřit zbytek, stav, skladování a případné datum na obalu.";
  return { status: "possible" as const, reason, priority };
}

function portion(text: string): { n: number; unit: Unit } | undefined {
  const s = text.toLowerCase().replace(",", ".").replace(/\s+/g, " ").trim();
  if (/bez slupky|oloupan|po (uvaření|upečení|úpravě)|hotov[áé]|vařen[áé]|pečen[áé]/.test(s)) return;
  // One explicit amount only. For "1 kelímek (130 g)" prefer the mass.
  const found = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\b/g)];
  if (found.length === 1 && !/\d\s*[x×*/-]/.test(s)) {
    const [, amount, unit] = found[0];
    return { n: Number(amount) * (unit === "kg" || unit === "l" ? 1000 : 1), unit: unit.endsWith("l") ? "ml" : "g" };
  }
  const count = s.match(/^(\d+(?:\.\d+)?)\s*(?:ks|kus(?:y|ů)?|kelím(?:ek|ky|ků)|balení|lahve|láhev|kelimek)$/);
  if (count) return { n: Number(count[1]), unit: "ks" };
}

// Home recipes (data/doma.json) are logged as one dish. These are the ingredients of a whole portion in their raw or dry
// weight, as far as the recipe gives one, so a cooked dish leaves the fridge too. Vegetables, oil and eggs stay out:
// the recipe does not say which product or how much of a pack.
type Ingredient = { is: RegExp; not?: RegExp; g: number };
const beefMince: Omit<Ingredient, "g"> = { is: /hovezi mlete|mlete hovezi/ };
const chickenBreast: Omit<Ingredient, "g"> = { is: /kureci prs/, not: /kosti|sunk|marinov|uzen/ };
const rice: Omit<Ingredient, "g"> = { is: /\bryze\b/, not: /mlecna|natur|sacc|vaken/ };
const oats: Omit<Ingredient, "g"> = { is: /ovesne vlocky|vlocky ovesne/ };
const whiteSkyr: Omit<Ingredient, "g"> = { is: /skyr/, not: /jahod|vanil|malin|boruv|cokol|kokos|merun|broskv|visn|citron|drink|napoj/ };
const quark: Omit<Ingredient, "g"> = { is: /\btvaroh\b/, not: /jahod|vanil|cokol|dezert/ };
const passata: Omit<Ingredient, "g"> = { is: /passat|rajcatove pyre/ };
const recipes: Record<string, Ingredient[]> = {
  DM01: [{ ...whiteSkyr, g: 250 }, { ...oats, g: 70 }],
  DM02: [{ ...whiteSkyr, g: 250 }, { ...oats, g: 50 }],
  DM03: [{ ...whiteSkyr, g: 175 }],
  DM04: [{ ...quark, g: 150 }],
  DM06: [{ ...quark, g: 100 }],
  DM07: [{ is: /losos/, not: /uzen/, g: 170 }, { ...rice, g: 75 }],
  DM08: [{ ...beefMince, g: 175 }, { ...rice, g: 75 }],
  DM09: [{ ...passata, g: 150 }],
  DM10: [{ is: /kruti prs/, not: /sunk|uzen/, g: 130 }],
  DM11: [{ ...quark, g: 150 }],
  DM13: [{ ...oats, g: 50 }, { ...whiteSkyr, g: 130 }],
  DM15: [{ ...chickenBreast, g: 150 }],
  DM16: [{ ...chickenBreast, g: 105 }, { ...passata, g: 150 }],
  DM17: [{ ...rice, g: 75 }],
  DM18: [{ ...passata, g: 150 }],
  DM19: [{ is: /galaos/, g: 150 }, { is: /\bmaliny\b/, not: /mraz/, g: 125 }, { ...oats, g: 60 }],
  DM20: [{ ...chickenBreast, g: 110 }],
};

function cookRecipe(lots: Stock[], item: StoredItem, meal: { at: number; eatenFraction: number }) {
  const portions = Number(item.portion.toLowerCase().match(/^(\d+(?:[.,]\d+)?)\s*porc/)?.[1].replace(",", ".") ?? 1);
  const date = calendarDate(meal.at);
  for (const { is, not, g } of recipes[item.dbId!] ?? []) {
    let need = g * portions * meal.eatenFraction;
    for (const lot of lots) {
      const name = normalizeText(lot.name);
      if (need <= 0) break;
      if (lot.unit !== "g" || lot.at > meal.at || lot.left <= 0 || lot.info.frozen || !is.test(name) || not?.test(name)) continue;
      if (lot.info.count && lot.info.count.at >= meal.at) continue;
      // Meat two days old gets a "check first" warning, but a logged dish shows it was cooked. Past its use-by date we do not guess.
      const kind = foodKind(lot.name)!;
      if (daysBetween(lot.day, date) > (kind === "raw" ? 5 : windowDays[kind]) || advice(lot, date).status === "avoid") continue;
      const taken = Math.min(lot.left, need);
      lot.left = round(lot.left - taken, 3);
      lot.byName = true;
      need -= taken;
    }
  }
}

function candidates(sql: SqlStorage, now: number) {
  const date = calendarDate(now),
    start = addDays(date, -90);
  const lots = sql
    .exec<Row>("SELECT * FROM grocery_lots WHERE (day>=? OR corrections!='{}') AND at<=? ORDER BY at,id", start, now)
    .toArray()
    .map(stock);
  if (!lots.length) return lots;
  const bySku = new Map<number, Stock[]>();
  for (const lot of lots) {
    const group = bySku.get(lot.sku) ?? [];
    group.push(lot);
    bySku.set(lot.sku, group);
  }
  // Recompute from non-deleted meals. PATCH, a corrected portion, and an undone entry all work without counter writes.
  for (const meal of mealsBetween(sql, addDays(start, -1), date)) {
    if (meal.at > now || meal.eatenFraction <= 0) continue;
    for (const item of meal.items) {
      if (item.tag === "leftover") continue;
      if (item.dbId && recipes[item.dbId]) {
        cookRecipe(lots, item, meal);
        continue;
      }
      const sku = item.dbId ? mealSku(item) : legacySku(lots, item.name, meal.at);
      const matches = sku && bySku.get(sku);
      if (!matches) continue;
      const parsed = portion(item.portion);
      let need = parsed ? parsed.n * meal.eatenFraction : 0;
      for (const lot of matches) {
        if (lot.at > meal.at || lot.left <= 0 || lot.info.frozen) continue;
        if (lot.info.count && lot.info.count.at >= meal.at) break;
        if (advice(lot, calendarDate(meal.at)).status !== "possible") continue;
        if (!item.dbId) lot.byName = true;
        if (!parsed || (parsed.unit !== "ks" && parsed.unit !== lot.unit)) {
          lot.uncertain = true;
          break;
        }
        const scale = parsed.unit === "ks" && lot.amount ? lot.amount / lot.units : 1;
        const taken = Math.min(lot.left, need * scale);
        lot.left = round(lot.left - taken, 3);
        need -= taken / scale;
        if (need <= 0.0001) break;
      }
    }
  }
  return lots;
}

// The diary predates RH ids. Match only distinctive, complete product names (including
// brand, flavour and significant fat percentages). Avoid assigning a generic dish to a SKU.
function legacySku(lots: Stock[], name: string, at: number) {
  const normalize = (s: string) => normalizeText(s.replace(/\b0\s*%/g, "")).replace(/\bplnotucne (?=\d)/g, "");
  const wanted = normalize(name);
  const banana = wanted === "banan";
  if (!banana && (wanted.split(" ").length < 3 || !/\b(skyr|jogurt|mleko|tvaroh|kefir|maslo|smetana)\b/.test(wanted))) return;
  const eligible = lots.filter(
    (lot) =>
      lot.at <= at &&
      (banana ? /^banan( 1 ks)?$/.test(normalize(lot.name)) : normalize(lot.name) === wanted) &&
      daysBetween(lot.day, calendarDate(at)) <= (banana ? windowDays.produce : windowDays.chilled),
  );
  const ids = new Set(eligible.map((lot) => lot.sku));
  return ids.size === 1 ? eligible[0].sku : undefined;
}

function mealSku(item: StoredItem) {
  const id = item.dbId!;
  return /^RH\d+$/.test(id) ? Number(id.slice(2)) : undefined;
}

export function purchasedId(sql: SqlStorage, id?: string | null) {
  const candidate = id?.trim().toUpperCase();
  if (!candidate || !/^RH[1-9]\d{0,9}$/.test(candidate)) return;
  if (sql.exec("SELECT 1 FROM grocery_lots WHERE sku=? LIMIT 1", Number(candidate.slice(2))).toArray().length) return candidate;
}

export function pantryForPlan(sql: SqlStorage, now: number) {
  const date = calendarDate(now);
  return candidates(sql, now).flatMap((item) => {
    const { status, priority } = advice(item, date);
    return status === "possible"
      ? [
          {
            name: item.name,
            priority,
            grams: item.unit === "g" ? item.left : undefined,
            heatFirst: item.label?.heatFirst || item.label?.frozen,
            packGrams: !item.weighed && item.unit === "g" && item.amount ? item.amount / item.units : undefined,
            per100: item.label?.per100,
          },
        ]
      : [];
  });
}

function describe(lot: Stock, date: string) {
  return {
    id: lot.id,
    dbId: "RH" + lot.sku,
    name: lot.name,
    delivered: lot.day,
    ageDays: daysBetween(lot.day, date),
    bought: lot.units,
    total: lot.amount,
    unit: lot.unit ?? "ks",
    weighed: lot.weighed,
    remainingEstimate: lot.uncertain ? null : round(lot.left, 1),
    remainingPieces: !lot.uncertain && !lot.weighed && lot.amount ? round((lot.left * lot.units) / lot.amount, 2) : undefined,
    matchedByName: lot.byName,
    ...lot.info,
    ...advice(lot, date),
    label: lot.label,
  };
}

function matches(item: Purchase, query: string) {
  const name = normalizeText(item.name);
  // Czech grocery queries often use a different inflection than the shop's title.
  const stems = ["jahod", "vanilk", "malin", "jogurt", "skyr", "mlek", "kure", "prs", "hovez", "mlet", "hrusk", "banan", "rajcat"];
  return (
    query === "rh" + item.sku ||
    query === String(item.sku) ||
    query.split(" ").every((term) => {
      if (name.includes(term)) return true;
      const stem = stems.find((s) => term.startsWith(s));
      return stem && name.split(" ").some((word) => word.startsWith(stem));
    })
  );
}

function products(sql: SqlStorage, query: string) {
  // Select one representative from the latest delivery, never details of a customer or order.
  const rows = sql
    .exec<{ data: string; lastDate: string; times: number }>(
      `SELECT data, MAX(day) lastDate, COUNT(*) times
    FROM grocery_lots GROUP BY sku ORDER BY lastDate DESC, times DESC, sku`,
    )
    .toArray();
  return rows.flatMap((row) => {
    const item: Purchase = JSON.parse(row.data);
    return matches(item, query) ? [{ item, lastDate: row.lastDate, times: row.times }] : [];
  });
}

export function purchaseSearch(sql: SqlStorage, text: string, limit: number) {
  const q = normalizeText(text);
  if (!q) return "";
  const found = products(sql, q)
    .slice(0, limit)
    .map(({ item }) => ({
      dbId: "RH" + item.sku,
      name: item.name,
      pack: !item.weighed && item.amount ? round(item.amount / item.units, 2) + " " + item.unit : undefined,
      per100: item.label?.per100 ?? null,
    }));
  return found.length
    ? "Výrobky z doručených nákupů (údaje na 100 g/ml, chybějící ověř jinde, nákup nedokládá spotřebu):\n" +
        JSON.stringify(found) +
        "\n"
    : "";
}

export interface PantryQuery {
  query?: string | null;
  history?: boolean | null;
  from?: string | null;
  to?: string | null;
  offset?: number | null;
  refresh?: boolean | null;
}

export function validPantryRange(args: PantryQuery) {
  return (
    (args.from == null || validDate(args.from)) &&
    (args.to == null || validDate(args.to)) &&
    (!args.from || !args.to || args.from <= args.to)
  );
}

export function readPantry(sql: SqlStorage, now: number, args: PantryQuery = {}) {
  const date = calendarDate(now);
  const query = normalizeText((args.query ?? "").slice(0, 100));
  const offset = Math.max(0, Math.floor(args.offset || 0));
  const pageSize = 25;
  const stats = pantryStats(sql);
  if (args.from || args.to) {
    // Historical purchases must never be treated as evidence of what is in the fridge.
    const lots = sql
      .exec<Row>(
        "SELECT * FROM grocery_lots WHERE day BETWEEN ? AND ? ORDER BY day DESC,at DESC,delivery,sku",
        args.from ?? "2000-01-01",
        args.to ?? date,
      )
      .toArray();
    const items = lots.flatMap((row) => {
      const item: Purchase = JSON.parse(row.data);
      return matches(item, query)
        ? [
            {
              dbId: "RH" + item.sku,
              name: item.name,
              delivered: row.day,
              bought: item.units,
              total: item.amount,
              unit: item.unit,
              group: row.id.slice(0, 8),
            },
          ]
        : [];
    });
    return {
      date,
      stats,
      mode: "deliveries",
      note: "Nákupy v daném období. group rozliší více dodávek téhož dne. Nejde o stav zásob.",
      items: items.slice(offset, offset + pageSize),
      total: items.length,
    };
  }
  if (args.history) {
    const items = products(sql, query)
      .sort((a, b) => b.times - a.times)
      .map(({ item, times, lastDate }) => ({
        dbId: "RH" + item.sku,
        name: item.name,
        deliveries: times,
        lastDate,
      }));
    return {
      date,
      stats,
      mode: "history",
      note: "Nákupní zvyklosti. Nejde o aktuální zásoby.",
      items: items.slice(offset, offset + pageSize),
      total: items.length,
    };
  }
  const items = candidates(sql, now)
    .filter((lot) => matches(lot, query))
    .map((lot) => describe(lot, date))
    .filter((x) => query || x.status === "possible" || (x.status !== "gone" && (x.ageDays <= 7 || x.frozen)))
    .sort((a, b) => Number(b.priority) - Number(a.priority) || a.ageDays - b.ageDays || a.name.localeCompare(b.name, "cs"));
  return {
    date,
    stats,
    mode: "stock",
    asOf: stats.updated ? isoLocal(stats.updated) : null,
    note: "Pouze odhad. possible = podmíněný tip, check = nejdřív ověřit, avoid = nejíst, gone = došlo. Datum dodání není datum spotřeby. heatFirst = před jídlem důkladně prohřát.",
    items: items.slice(offset, offset + pageSize),
    total: items.length,
  };
}

export const operations = ["remaining", "gone", "opened", "frozen", "use_by", "best_before", "reset"] as const;
export type StockEdit = {
  id: string;
  action: (typeof operations)[number];
  value?: number | null;
  unit?: Unit | null;
  date?: string | null;
};

export function editPantry(sql: SqlStorage, now: number, args: StockEdit): { text: string; isError?: boolean } {
  const error = (text: string) => ({ text, isError: true });
  const row = sql.exec<Row>("SELECT * FROM grocery_lots WHERE id=?", args.id).toArray()[0];
  if (!row || !operations.includes(args.action)) return error("Neznámá dodávka nebo změna. Ověř v get_pantry.");
  const item = stock(row);
  const today = calendarDate(now);
  const info = item.info;
  if (args.action === "reset") item.info = {};
  else if (args.action === "gone") info.count = { at: now, value: 0, unit: "ks" };
  else if (args.action === "remaining") {
    const { value, unit } = args;
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      !unit ||
      (unit === "ks" ? value > item.units : unit !== item.unit || value > (item.amount ?? 0))
    ) {
      return error("Uveď zbývající množství konkrétní dodávky v ks nebo ve stejné jednotce jako nákup.");
    }
    info.count = { at: now, value, unit };
  } else {
    const d = args.date;
    if (!validDate(d)) return error("Potřebuji skutečné datum YYYY-MM-DD.");
    if (args.action === "opened" || args.action === "frozen") {
      if (d < item.day || d > today) return error("Datum musí být mezi doručením a dneškem.");
      info[args.action] = d;
    } else if (args.action === "use_by") {
      info.useBy = d;
      delete info.bestBefore;
    } else {
      info.bestBefore = d;
      delete info.useBy;
    }
  }
  const corrections = JSON.stringify(item.info);
  sql.exec("UPDATE grocery_lots SET corrections=? WHERE id=?", corrections, args.id);
  return { text: JSON.stringify({ updated: true, id: item.id, name: item.name, ...item.info }) };
}
