// The same projection runs locally before an import and at the edge for MCP.
// Never persist the source response, order number, customer, address, price or payment fields.
type Fields = Record<string, unknown>;
export const fields = (x: unknown): Fields => (x && typeof x === "object" && !Array.isArray(x) ? (x as Fields) : {});
const rows = (x: unknown) => (Array.isArray(x) ? x.map(fields) : []);
const positive = (n: unknown, max: number): n is number => typeof n === "number" && n > 0 && n <= max;
const skuId = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x > 0 && x < 1e10;
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export const validDate = (d: unknown): d is string =>
  typeof d === "string" &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;

export interface FoodLabel {
  minC?: number;
  maxC?: number;
  openedDays?: number;
  chillOpened?: boolean;
  heatFirst?: boolean;
  frozen?: boolean;
  per100?: {
    unit: "g" | "ml";
    kcal: number;
    p: number;
    c: number;
    f: number;
    sugars?: number;
    fiber?: number;
    saltG?: number;
    saturatedFatG?: number;
  };
}
export interface Purchase {
  sku: number;
  name: string;
  units: number; // purchased packs or pieces, NOT the number of claimable items
  amount?: number; // total for the whole line
  unit?: "g" | "ml";
  weighed?: boolean;
  label?: FoodLabel;
}
export interface Delivery {
  key: string;
  date: string;
  fromMinute: number;
  items: Purchase[];
}

// Positive classification. Unrecognised items (e.g. household goods) don't enter the diary.
// Categories control when to *ask*, never establish a use-by date.
export function foodKind(name: string) {
  const t = fold(name);
  if (
    /\b(esencialni|etericky|kosmetick\w*|krem na|mydl\w*|sprchov\w*|sampon|koupel\w*|cistic\w*|papir\w*|drogeri\w*|prani|mycky|krmivo|pro psy|pro kocky|svick[ay]|toaletni|kyselina citronova|vune|parfem\w*|kapsle|krem na ruce|balzam|gel|losion|deodorant)\b/.test(
      t,
    )
  )
    return;
  if (
    /\b(vyvar\w*|demi glace|salat\w*|cappelletti|ravioli|z pasta fresca|listove testo|vaje\w* bilky|cerstve drozdi|drozdi cerstve|pomazank\w*)\b/.test(
      t,
    )
  )
    return "chilled";
  if (
    /\b(omack\w*|passat\w*|protlak\w*|pyre|kecup\w*|horcic\w*|majonez\w*|kapary|cornichons|olivy|v nalevu|ve sladkokyselem|susena v oleji|zavarene|loupana rajcata|drcena rajcata|filety z ancovicek|tahini)\b/.test(
      t,
    )
  )
    return "jar";
  if (
    /\b(kure\w*|kruti|kachn\w*|husi|hovezi|veprov\w*|teleci|jehneci|maso|drubez\w*|mlete maso|salsiccia|steak|ribeye|rosten\w*|kosti|losos\w*|tunak\w*|tresk\w*|morsky vlk|ryba|pstruh\w*|krevet\w*|kreveta|filet\w*|musle)\b/.test(
      t,
    ) &&
    !/\b(sadlo|luj|uzen[ayie]|slanina|sunk\w*|parky|sp[e]k)\b/.test(t)
  )
    return "raw";
  if (
    /\b(vejce|vajick\w*|jogurt\w*|skyr\w*|tvaroh|mleko|kefir|maslo|smetan\w*|slehack\w*|syr\w*|mozzarell\w*|parmi\w*|parmezan|gruyere|cheddar|manchego|pecorino|burrat\w*|mascarpone|cheese|lucina|zerve|ricotta|stracciatella|bryndza|slanina|sunk\w*|mortadella|pancetta|uzen\w*|guanciale|miniparecky|parky|salam|sadlo|luj|spek|milkshake)\b/.test(
      t,
    )
  )
    return "chilled";
  if (
    /\b(chleb\w*|rohlik\w*|ciabatt\w*|baget\w*|bulk\w*|buchty|zavin|kolac\w*|loupak|focaccia|tortilla|pita)\b/.test(
      t.replace(/^rohlik cz /, ""),
    )
  )
    return "bread";
  if (
    /\b(cukr\w*|mouk\w*|testovin\w*|spaghet\w*|penne|chifferi|ryze|kuskus|polenta|krupick\w*|skrob|strouhank\w*|semink\w*|chia|olej|ocet|cock\w*|cizr\w*|pistaci\w*|orech\w*|mandle|arasid\w*|cokolad\w*|piskot\w*|protein bar|chips|kakao|pudin\w*|kyp\w*|drozdi|koren\w*|pepr\w*|vanilk\w*|glutamat|bobkovy|szafran|safran|kmin|curry|majoranka|limetove listy|mak|kotanyi|sul|med|mineralni voda|coca cola|kava|caj)\b/.test(
      t,
    )
  )
    return "dry";
  if (
    /\b(banan\w*|jabl\w*|hrus\w*|malin\w*|boruv\w*|jahod\w*|citro\w*|limet\w*|pomeranc\w*|avokad\w*|mango|kiwi|fruit|ovoc\w*|zelenin\w*|cibul\w*|salot\w*|cesnek\w*|brambor\w*|brokol\w*|spenat|rajc\w*|okur\w*|paprik\w*|celer\w*|mrkev|fazol\w*|hrase\w*|rukol\w*|microgreens|klicky|bazalk\w*|pazitk\w*|koriandr|petrzel\w*|rozmaryn\w*|tymian|mata|salvej|chilli|zazvor|jedle kvety|lanyz\w*|shii take|zampion\w*|lisky|kvetak|cuketa|lilek)\b/.test(
      t,
    )
  )
    return "produce";
}
function cleanName(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 200 ||
    /[<>{}\u0000-\u001f\u007f@\u202a-\u202e\u2066-\u2069]|https?:|www\./i.test(value)
  )
    return;
  const name = value.replace(/\s+/g, " ").trim();
  if (name && foodKind(name)) return name;
}

function readLabel(input: unknown): FoodLabel | undefined {
  const x = fields(input),
    out: FoodLabel = {};
  for (const k of ["minC", "maxC"] as const) {
    const n = x[k];
    if (typeof n === "number" && n >= -40 && n <= 35) out[k] = n;
  }
  if (positive(x.openedDays, 365) && Number.isInteger(x.openedDays)) out.openedDays = x.openedDays;
  for (const k of ["chillOpened", "heatFirst", "frozen"] as const) if (x[k] === true) out[k] = true;
  const { unit, kcal, p, c, f, ...extras } = fields(x.per100);
  const grams = (v: unknown): v is number => v === 0 || positive(v, 100);
  if ((unit === "g" || unit === "ml") && (kcal === 0 || positive(kcal, 1000)) && grams(p) && grams(c) && grams(f)) {
    out.per100 = { unit, kcal, p, c, f };
    for (const k of ["sugars", "fiber", "saltG", "saturatedFatG"] as const) if (grams(extras[k])) out.per100[k] = extras[k];
  }
  return Object.keys(out).length ? out : undefined;
}

// Only structured facts from a product page cross the boundary. A catalogue shelf-life
// guarantee is never a date on the actual package.
export function productLabel(description: unknown, composition: unknown, sku: number): FoodLabel | undefined {
  const text =
    typeof description === "string"
      ? description
          .slice(0, 50000)
          .replace(/<[^>]*>|&nbsp;|\s+/gi, " ")
          .replace(/\u2060/g, "")
          .replace(/\s+/g, " ")
      : "";
  const storage =
    text
      .split(/\bSkladování\s+/i)[1]
      ?.split(/Výrobce|Vyrobeno pro|Dodavatel|Distributor|Použití/i)[0]
      .slice(0, 400) ?? "";
  const range = storage.match(/([−-]?\d+)\s*(?:°\s*C\s*)?(?:až|[-–—])\s*\+?(\d+)\s*°\s*C/i);
  const max = storage.match(/(?:do|max\.?|při teplotě)\s*([−-]?\d+)\s*°\s*C/i);
  const opened = fold(storage).split("po otevreni")[1] ?? "";
  const facts: Fields = {
    minC: range ? Number(range[1].replace("−", "-")) : undefined,
    maxC: Number((range?.[2] ?? max?.[1])?.replace("−", "-")),
    openedDays: Number(opened.match(/spotrebujte (?:nejpozdeji )?do (\d+) dn/)?.[1]),
    chillOpened: /lednic|chladnic/.test(opened),
    frozen: /[-−]\s*18\s*°|hluboce (?:z)?mražen/i.test(storage + " " + text.slice(0, 180)),
    heatFirst: /pred (?:konzumaci|pouzitim|podavanim).{0,85}(?:ohrej|prohrej|tepelne|provar|uvar)|nutn\w* tepelne uprav/.test(
      fold(text),
    ),
  };
  const entry = fields(composition);
  const per =
    entry.productId === sku &&
    rows(entry.nutritionalValues).find(
      (v) => (v.productId == null || v.productId === sku) && /^100\s*(g|ml)$/i.test(String(v.portion)),
    );
  if (per) {
    const read = (key: string, unit = "g") => {
      const field = fields(fields(per.values)[key]);
      return String(field.unit).toLowerCase() === unit ? field.amount : undefined;
    };
    facts.per100 = {
      unit: /ml$/i.test(String(per.portion)) ? "ml" : "g",
      kcal: read("energyKCal", "kcal"),
      p: read("protein"),
      c: read("carbohydrates"),
      f: read("fats"),
      sugars: read("sugars"),
      fiber: read("fiber"),
      saltG: read("salt"),
      saturatedFatG: read("saturatedFats"),
    };
  }
  return readLabel(facts);
}

function line(item: Fields, warranty: Fields | undefined): Purchase | undefined {
  const name = cleanName(item.name);
  if (!name || !skuId(item.id) || !positive(item.quantity, 10000) || !Number.isInteger(item.quantity)) return;
  const claimed = warranty?.alreadyClaimedPieces ?? 0;
  if (
    typeof claimed !== "number" ||
    !Number.isInteger(claimed) ||
    claimed < 0 ||
    claimed >= item.quantity ||
    (warranty?.alreadyClaimed && !claimed)
  )
    return;
  const units = item.quantity - claimed;
  const result: Purchase = { sku: Number(item.id), name, units };
  if (warranty?.weighted) {
    // totalWeight is kg for the full line, never per package. A partial return has unknown weight.
    result.weighed = true;
    if (!claimed && positive(warranty.totalWeight, 1000) && item.unit === "kg") {
      result.amount = Math.round(warranty.totalWeight * 1000);
      result.unit = "g";
    }
  } else {
    const size = String(item.textualAmount)
      .trim()
      .match(/^(\d+(?:[,.]\d+)?)\s*(kg|g|l|ml)$/i);
    if (size) {
      const unit = size[2].toLowerCase();
      const total = Number(size[1].replace(",", ".")) * (unit === "kg" || unit === "l" ? 1000 : 1) * units;
      if (positive(total, 1e6)) {
        result.amount = Math.round(total * 100) / 100;
        result.unit = unit.endsWith("l") ? "ml" : "g";
      }
    }
  }
  return result;
}

export async function projectOrders(orders: unknown): Promise<Delivery[]> {
  const result = new Map<string, Delivery>();
  for (const o of rows(orders)) {
    if (o.state !== "DELIVERED") continue;
    const slot = String(fields(o.deliverySlot).timeRange).match(/^(\d{4}-\d\d-\d\d) ([01]\d|2[0-3]):([0-5]\d)/);
    const ordered = typeof o.orderTime === "string" ? Date.parse(o.orderTime.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) : NaN;
    if (
      !slot ||
      !validDate(slot[1]) ||
      !Number.isFinite(ordered) ||
      !Array.isArray(o.items) ||
      (typeof o.itemsCount === "number" && o.itemsCount !== o.items.length)
    )
      continue;
    const info = fields(o.warrantyInfo);
    const claims = [...rows(info.enabledData), ...rows(info.disabledData)];
    const items = rows(o.items).flatMap(
      (i) =>
        line(
          i,
          claims.find((w) => w.productId === i.id),
        ) ?? [],
    );
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("rohlik-order:" + ordered));
    const key = Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
    if (new Set(items.map((i) => i.sku)).size !== items.length) continue; // ambiguous payload
    result.set(key, { key, date: slot[1], fromMinute: Number(slot[2]) * 60 + Number(slot[3]), items });
  }
  return [...result.values()];
}

/** Validate and re-project even a private local import. Reject partial/ambiguous replacements. */
export function parseImport(body: unknown, today: string): Delivery[] | undefined {
  const source = fields(body).deliveries;
  if (!Array.isArray(source) || source.length === 0 || source.length > 100) return;
  const out: Delivery[] = [];
  for (const d of rows(source)) {
    if (
      typeof d.key !== "string" ||
      !/^[0-9a-f]{24}$/.test(d.key) ||
      !validDate(d.date) ||
      d.date > today ||
      typeof d.fromMinute !== "number" ||
      !Number.isInteger(d.fromMinute) ||
      d.fromMinute < 0 ||
      d.fromMinute >= 1440 ||
      !Array.isArray(d.items) ||
      d.items.length > 500
    )
      return;
    const items: Purchase[] = [];
    for (const x of rows(d.items)) {
      const name = cleanName(x.name);
      if (!name || !skuId(x.sku) || !positive(x.units, 10000) || !Number.isInteger(x.units)) return;
      const item: Purchase = { sku: Number(x.sku), name, units: x.units };
      if (x.amount != null || x.unit != null) {
        if (!positive(x.amount, 1e6) || (x.unit !== "g" && x.unit !== "ml")) return;
        item.amount = x.amount;
        item.unit = x.unit;
      }
      if (x.weighed === true) item.weighed = true;
      item.label = readLabel(x.label);
      items.push(item);
    }
    if (new Set(items.map((x) => x.sku)).size !== items.length) return;
    out.push({ key: d.key, date: d.date, fromMinute: d.fromMinute, items });
  }
  return new Set(out.map((d) => d.key)).size === out.length ? out : undefined;
}
