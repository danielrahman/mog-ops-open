// Kalorické tabulky (kaloricketabulky.cz) in the coach's food search: values per 100 g or 100 ml of common foods and of
// packaged products, store brands of Lidl, Kaufland, Billa, Albert or Rohlík included, with their pack and piece sizes.
// The site has no public API, so we use its search and unit form and read nutrients from public HTML, anonymously and
// without cookies. Only search words and public food identifiers leave the server, never the diary. The JSON detail
// also names the person who added the item, so it is never called.
// Results stay in SQLite: a repeated search costs no request, and when the site is down the coach still sees what it
// found before.
import { normalizeText, plainDashes, round } from "./util";

const ORIGIN = "https://www.kaloricketabulky.cz";
// A generic client name: nothing about the app or the person goes out.
const USER_AGENT = "Mozilla/5.0 (compatible)";
const TIMEOUT_MS = 4000;
const ID = /^[0-9a-f]{16,32}$/i;

/** Items one search asks the site for. */
export const KT_FETCH = 6;
/** Fetch sizes and the public nutrition table only for the first few items. */
export const KT_UNITS = 3;
/** Freshness of searches, sizes and public nutrient values. */
export const KT_FRESH_MS = 30 * 86_400_000;

// Public HTML field, destination and expected source unit. Only sodium changes units.
const NUTRIENTS = [
  ["sugar", "sugars", "g"],
  ["salt", "saltG", "g"],
  ["sodium", "sodiumMg", "g"],
  ["calcium", "calciumMg", "mg"],
  ["water", "waterG", "g"],
  ["phe", "pheMg", "mg"],
  ["saturatedFattyAcid", "saturatedFatG", "g"],
  ["transFattyAcid", "transFatG", "g"],
  ["monoSaturated", "monoFatG", "g"],
  ["polySaturated", "polyFatG", "g"],
  ["cholesterol", "cholesterolMg", "mg"],
] as const;
export type KtNutrients = Partial<Record<(typeof NUTRIENTS)[number][1], number>>;

export type KtFood = { id: string; slug?: string; title: string; kcal: number; p: number | null; c: number | null; f: number | null; fiber: number | null };
/** A size the site offers besides 1 g and 100 g, e.g. "balení (130 g)"; `amount` is in the item's base unit. */
export type KtPortion = { label: string; amount: number };
export type KtUnits = { slug?: string; unit: "g" | "ml" | null; portions: KtPortion[] };
export type KtFound = { foods: KtFood[]; total: number };
export type KtHit = KtFood & KtNutrients & { units: KtUnits | null };
export type KtLookup = { hits: KtHit[]; total: number; note?: string };

export interface KtClient {
  /** The best matches for all words of `query`, as the site ranks them. */
  search(query: string, signal?: AbortSignal): Promise<KtFound>;
  units(id: string, signal?: AbortSignal): Promise<KtUnits>;
  detail?(id: string, slug: string, signal?: AbortSignal): Promise<KtNutrients>;
}

/** The site did not answer, or answered something else than expected. The message is short Czech for the coach. */
export class KtError extends Error {}

/** A number as the site writes it: "81,9", "1 734", or a plain number. Null when missing, negative or not a number. */
export function ktNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const s = value.replace(/[\s ]/g, "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return plainDashes(value.replace(/[<>]/g, "").replace(/\s+/g, " ").trim()).slice(0, max);
}

function foodSlug(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  return /^(?:\/?potraviny\/)?([a-z0-9][a-z0-9-]{0,249})$/i.exec(value)?.[1];
}

/** Read only numeric, server-rendered fallback spans on the public page for this exact food. */
export function parseDetail(html: string, id: string): KtNutrients {
  const pageId = /<input\b[^>]*\bid=["']foodstuffId["'][^>]*\bvalue=["']([a-f0-9]+)["']/i.exec(html)?.[1];
  if (!ID.test(id) || pageId?.toLowerCase() !== id.toLowerCase()) throw new KtError("nesouhlasí id potraviny");
  const values: KtNutrients = {};
  const spans = /\{\{data\.foodstuff\.(\w+)\}\}\s*<\/span>\s*<span\s+ng-if=["']data==null["']>([^<]{1,40})<\/span>\s*(mg|g)\b/g;
  for (const [, field, raw, unit] of html.matchAll(spans)) {
    const nutrient = NUTRIENTS.find(([name, , expected]) => field === name && unit === expected);
    const n = ktNumber(raw);
    if (!nutrient || n === null || n > (unit === "g" ? 100 : 100_000)) continue;
    values[nutrient[1]] = field === "sodium" ? round(n * 1000, 6) : n;
  }
  return values;
}

function parseFood(raw: unknown): KtFood | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && ID.test(r.id) ? r.id.toLowerCase() : null;
  const title = cleanText(r.title, 120);
  let kcal = ktNumber(r.energy);
  if (!id || !title || kcal === null) return null;
  if (typeof r.energyUnit === "string" && r.energyUnit.toLowerCase() === "kj") kcal /= 4.184;
  // Pure fat has 900 kcal per 100 g; more is a broken entry.
  if (kcal > 1000) return null;
  return { id, slug: foodSlug(r.url), title, kcal: round(kcal, 1), p: ktNumber(r.protein), c: ktNumber(r.carbohydrate), f: ktNumber(r.fat), fiber: ktNumber(r.fiber) };
}

/** The listing answer: `{ count, data: [{ id, title, energy, energyUnit, protein, carbohydrate, fat, fiber, ... }] }`. */
export function parseFound(json: unknown): KtFound {
  const body = json as { data?: unknown; count?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.data)) throw new KtError("nečekaný tvar odpovědi");
  const foods = body.data.map(parseFood).filter((f): f is KtFood => f !== null).slice(0, KT_FETCH);
  const total = typeof body.count === "number" && Number.isFinite(body.count) ? Math.max(Math.round(body.count), foods.length) : foods.length;
  return { foods, total };
}

/** The diary form of an item: `{ unitOptions: [{ title: "balení (130 g)", multiplier: 130 }, { title: "100 g" }, ...] }`. */
export function parseUnits(json: unknown): KtUnits {
  const body = json as { unitOptions?: unknown; url?: unknown } | null;
  if (!body || typeof body !== "object" || !Array.isArray(body.unitOptions)) throw new KtError("nečekaný tvar odpovědi");
  let unit: KtUnits["unit"] = null;
  const portions: KtPortion[] = [];
  for (const raw of body.unitOptions) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const label = cleanText(o.title, 60);
    const amount = ktNumber(o.multiplier);
    if (!label || amount === null || amount <= 0) continue;
    const base = /^(1|100)\s*(g|ml)$/i.exec(label);
    if (base) {
      if (base[1] === "100" || unit === null) unit = base[2].toLowerCase() as "g" | "ml";
      continue;
    }
    portions.push({ label, amount: round(amount, 1) });
  }
  return { slug: foodSlug(body.url), unit, portions: portions.slice(0, 4) };
}

const SIZE_WORDS = new Set(["g", "gr", "kg", "ml", "l", "ks", "kus", "kusy", "baleni", "kelimek", "porce", "kcal"]);

/** The query without sizes and pack words, for a second try when the exact words found nothing; null when nothing changes. */
export function looseQuery(query: string): string | null {
  const exact = query.replace(/\s+/g, " ").trim();
  const loose = exact
    .split(" ")
    .filter((w) => w && !/\d/.test(w) && !SIZE_WORDS.has(normalizeText(w)))
    .join(" ");
  return loose && loose !== exact ? loose : null;
}

/** The site itself, over HTTPS. A request that takes longer than 4 s fails with KtError; the turn's abort passes through. */
export function httpKt(fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)): KtClient {
  async function get<T>(path: string, accept: string, read: (res: Response) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const fail = (err: unknown, otherwise: string): never => {
      if (signal?.aborted) throw err;
      throw new KtError(timeout.aborted ? "vypršel čas" : otherwise);
    };
    let res: Response;
    try {
      res = await fetcher(ORIGIN + path, {
        headers: { "user-agent": USER_AGENT, accept, "accept-language": "cs-CZ,cs;q=0.9" },
        redirect: "manual", // workerd refuses "error"; a 3xx fails the res.ok check below
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      return fail(err, "nepodařilo se spojit");
    }
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes(accept)) {
      await res.body?.cancel();
      throw new KtError(res.ok ? (accept === "text/html" ? "odpověď není HTML" : "odpověď není JSON") : `HTTP ${res.status}`);
    }
    try {
      return await read(res);
    } catch (err) {
      return fail(err, "neplatná odpověď");
    }
  }
  const getJson = (path: string, signal?: AbortSignal) => get(path, "application/json", (res) => res.json(), signal);
  return {
    async detail(id, slug, signal) {
      if (!ID.test(id) || !slug || foodSlug(slug) !== slug) throw new KtError("neplatná adresa potraviny");
      return parseDetail(await get(`/potraviny/${slug}`, "text/html", (res) => res.text(), signal), id);
    },
    async search(query, signal) {
      const q = encodeURIComponent(query);
      return parseFound(await getJson(`/foodstuff/filter-list?format=json&page=0&limit=${KT_FETCH}&query=${q}&type=0&brand=&min=0&max=3800&sliderType=0`, signal));
    },
    async units(id, signal) {
      if (!ID.test(id)) throw new KtError("neplatné id položky");
      return parseUnits(await getJson(`/foodstuff/detail/form/${id}?format=json&default=true`, signal));
    },
  };
}

// ---------- storage ----------

type FoodRow = {
  id: string;
  title: string;
  kcal: number;
  p: number | null;
  c: number | null;
  f: number | null;
  fiber: number | null;
  unit: string | null;
  portions: string | null;
  at: number;
  units_at: number | null;
  slug: string | null;
  nutrients: string | null;
  detail_at: number | null;
};

type StoredHit = KtHit & { unitsAt: number | null; retryDetailAt: number | null };

// A failed page fetch should neither repeat on each turn nor hide nutrients for the full 30 days.
const DETAIL_RETRY_MS = 60 * 60_000;

function hitOf(row: FoodRow): StoredHit {
  const units: KtUnits | null =
    row.units_at === null ? null : { unit: row.unit === "g" || row.unit === "ml" ? row.unit : null, portions: JSON.parse(row.portions ?? "[]") as KtPortion[] };
  const nutrients: KtNutrients = row.nutrients ? JSON.parse(row.nutrients) : {};
  const retryDetailAt = row.detail_at === null ? null : row.detail_at + (row.nutrients ? KT_FRESH_MS : DETAIL_RETRY_MS);
  return {
    id: row.id, title: row.title, kcal: row.kcal, p: row.p, c: row.c, f: row.f, fiber: row.fiber,
    units, unitsAt: row.units_at, slug: row.slug ?? undefined, retryDetailAt, ...nutrients,
  };
}

/** Stored items in the order of `ids`; ids that are not stored are left out. */
function storedHits(sql: SqlStorage, ids: string[]): StoredHit[] {
  if (ids.length === 0) return [];
  const rows = sql.exec<FoodRow>(
    `SELECT f.*, d.slug, d.nutrients, d.at AS detail_at FROM kt_foods f
     LEFT JOIN kt_details d ON d.id = f.id WHERE f.id IN (${ids.map(() => "?").join(",")})`,
    ...ids,
  ).toArray();
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [hitOf(row)] : [];
  });
}

function storedSearch(sql: SqlStorage, norm: string): { ids: string[]; total: number; at: number } | null {
  const row = sql.exec<{ ids: string; total: number; at: number }>("SELECT ids, total, at FROM kt_searches WHERE query = ?", norm).toArray()[0];
  return row ? { ids: JSON.parse(row.ids) as string[], total: row.total, at: row.at } : null;
}

function saveFound(sql: SqlStorage, norm: string, found: KtFound, now: number): void {
  for (const f of found.foods) {
    sql.exec(
      `INSERT INTO kt_foods (id, title, kcal, p, c, f, fiber, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, kcal = excluded.kcal, p = excluded.p, c = excluded.c, f = excluded.f, fiber = excluded.fiber, at = excluded.at`,
      f.id,
      f.title,
      f.kcal,
      f.p,
      f.c,
      f.f,
      f.fiber,
      now,
    );
  }
  // An empty answer is not kept: the item may be added to the site tomorrow.
  if (found.foods.length) {
    sql.exec("INSERT OR REPLACE INTO kt_searches (query, ids, total, at) VALUES (?, ?, ?, ?)", norm, JSON.stringify(found.foods.map((f) => f.id)), found.total, now);
  }
}

function saveUnits(sql: SqlStorage, id: string, units: KtUnits, now: number): void {
  sql.exec("UPDATE kt_foods SET unit = ?, portions = ?, units_at = ? WHERE id = ?", units.unit, JSON.stringify(units.portions), now, id);
}

/** Stored items whose titles contain every word of the query as a word start (diacritics and case ignored), newest first. */
function offlineHits(sql: SqlStorage, query: string): StoredHit[] {
  const terms = normalizeText(query)
    .split(" ")
    .filter((t) => t.length >= 2);
  if (terms.length === 0) return [];
  const rows = sql.exec<{ id: string; title: string }>("SELECT id, title FROM kt_foods ORDER BY at DESC LIMIT 5000").toArray();
  const ids = rows
    .filter((row) => {
      const words = normalizeText(row.title).split(" ");
      return terms.every((t) => words.some((w) => w.startsWith(t)));
    })
    .slice(0, KT_FETCH)
    .map((row) => row.id);
  return storedHits(sql, ids);
}

async function optional<T>(request: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  try {
    return await request;
  } catch (err) {
    if (signal?.aborted || !(err instanceof KtError)) throw err;
    return null;
  }
}

/** Enrich only the first three matches. For old cached searches the unit form supplies the missing slug. */
async function enrich(client: KtClient, id: string, slug: string | undefined, cached: StoredHit | undefined, now: number, signal?: AbortSignal) {
  const needDetail = now >= (cached?.retryDetailAt ?? 0);
  const needUnits = cached?.unitsAt == null || now - cached.unitsAt >= KT_FRESH_MS;
  const form = needUnits || (client.detail && needDetail && !slug) ? optional(client.units(id, signal), signal) : null;
  if (!client.detail || !needDetail) return { id, units: await form };
  const page = slug ?? (await form)?.slug;
  const [units, nutrients] = await Promise.all([form, page ? optional(client.detail(id, page, signal), signal) : null]);
  return { id, units, detail: { slug: page, nutrients } };
}

/** A failed search falls back to stored matches. Unit and public page failures leave the base food usable. */
export async function ktLookUp(
  sql: SqlStorage,
  client: KtClient,
  query: string,
  now: number,
  save: (fn: () => void) => Promise<void>,
  signal?: AbortSignal,
): Promise<KtLookup> {
  const norm = normalizeText(query);
  if (!norm) return { hits: [], total: 0 };
  const stored = storedSearch(sql, norm);
  const fresh = stored !== null && now - stored.at < KT_FRESH_MS ? stored : null;
  try {
    let found: KtFound | null = null;
    if (!fresh) {
      found = await client.search(query, signal);
      const loose = found.foods.length === 0 ? looseQuery(query) : null;
      if (loose) found = await client.search(loose, signal);
    }
    const ids = found ? found.foods.map((f) => f.id) : fresh!.ids;
    const cached = new Map(storedHits(sql, ids).map((hit) => [hit.id, hit]));
    const candidates = [...new Set(ids.slice(0, KT_UNITS))];
    const updates = await Promise.all(candidates.map((id) => {
      const hit = cached.get(id);
      const slug = found?.foods.find((f) => f.id === id)?.slug ?? hit?.slug;
      return enrich(client, id, slug, hit, now, signal);
    }));
    if (found || updates.some((u) => u.units || u.detail)) {
      await save(() => {
        if (found) saveFound(sql, norm, found, now);
        for (const { id, units, detail } of updates) {
          if (units) saveUnits(sql, id, units, now);
          if (detail) {
            sql.exec(
              "INSERT OR REPLACE INTO kt_details (id, slug, nutrients, at) VALUES (?, ?, ?, ?)",
              id, detail.slug ?? null, detail.nutrients ? JSON.stringify(detail.nutrients) : null, now,
            );
          }
        }
      });
    }
    return { hits: storedHits(sql, ids), total: found ? found.total : fresh!.total };
  } catch (err) {
    if (signal?.aborted || !(err instanceof KtError)) throw err;
    console.error("kt search failed", err.message);
    const hits = stored ? storedHits(sql, stored.ids) : offlineHits(sql, query);
    const from = hits.length ? ", níž jsou dřív uložené položky" : "";
    return { hits, total: stored?.total ?? hits.length, note: `Kalorické tabulky teď neodpověděly (${err.message})${from}.` };
  }
}

// ---------- tests ----------

/** Test double: items with optional sizes, a request log, and a failure switch for every request. */
export const fakeKt: { foods: (KtFood & { units?: KtUnits })[]; requests: string[]; fail: string | null } = { foods: [], requests: [], fail: null };

export function fakeKtClient(): KtClient {
  return {
    async search(query) {
      fakeKt.requests.push(`search:${query}`);
      if (fakeKt.fail) throw new KtError(fakeKt.fail);
      const terms = normalizeText(query).split(" ").filter(Boolean);
      const foods = fakeKt.foods
        .filter((f) => {
          const title = normalizeText(f.title);
          return terms.every((t) => title.includes(t));
        })
        .map(({ units: _units, ...food }) => food);
      return { foods: foods.slice(0, KT_FETCH), total: foods.length };
    },
    async units(id) {
      fakeKt.requests.push(`units:${id}`);
      if (fakeKt.fail) throw new KtError(fakeKt.fail);
      return fakeKt.foods.find((f) => f.id === id)?.units ?? { unit: "g", portions: [] };
    },
  };
}

export function ktFor(fake: boolean): KtClient {
  return fake ? fakeKtClient() : httpKt();
}
