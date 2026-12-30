import type { FoodLabel } from "./rohlik-data";
import type { FoodPlan, Macros } from "../../spec/api";
import type { Targets } from "../../spec/profile";
import { foodById } from "./food";
import { foodPrefsOf, mentions, type FoodPrefs } from "./foodprefs";
import { mealTotals } from "./gamelogic";
import { mealsBetween } from "./store";
import { addDays, daysBetween } from "./time";
import { normalizeText } from "./util";

type Budget = Pick<Macros, "kcal" | "p" | "c" | "f" | "fiber">;

const tastes = {
  eggs: /tureck|cilbir|vejce|vajick/,
  shake: /protein|shake/,
  skyr: /skyr/,
  wrap: /tortil|wrap|tacos/,
  pasta: /spaghet|spaget|testovin|pasta/,
  tartare: /tatar|tartar/,
  burger: /burger|double cheese|triple cheese/,
  beef: /trhane hovezi|gulas|svickov/,
  chicken: /kure|kureci/,
  salmon: /losos/,
  shrimp: /krevet/,
  lentils: /cocka|cockou|cockov/,
  fruit: /malin|jablk|kiwi/,
  curd: /tvaroh/,
};

// Druh a úprava masa rozhodují, se kterými domácími recepty nákup spárovat.
function mainIngredient(name: string) {
  const text = normalizeText(name);
  if (/\bskyr\b/.test(text) && /\b(?:jahod|vanilk)/.test(text)) return "ochucený skyr";
  if (/\brecky (?:bily )?jogurt\b/.test(text) && /\bbily\b/.test(text)) return "bílý řecký jogurt";
  if (/\bmaliny\b/.test(text) && !/\b(?:jogurt|skyr|tvaroh|dzem|sirup)/.test(text)) return "maliny";
  if (/\b(?:veprov|kruti|uzen|obalovan|park[yu]|parek|sunk)/.test(text)) return;
  if (/\b(?:hovezi (?:maso )?mlete|mlete (?:maso )?hovezi)\b/.test(text)) return "mleté hovězí";
  if (/\bkureci (?:prsa|prsni (?:rizky|rizek|filety?))\b/.test(text)) return "kuřecí prsa";
}

type Ingredient = NonNullable<ReturnType<typeof mainIngredient>>;
type PantryItem = { name: string; priority: boolean; grams?: number; packGrams?: number; per100?: FoodLabel["per100"] };
type Dish = Omit<FoodPlan["meals"][number], "slot"> & {
  taste: string; // a key of `tastes`, or the title of the person's own meal
  own?: boolean;
  main?: Ingredient;
  pantryOnly?: boolean;
  needed?: number;
  sides?: RegExp[];
};

// Odhady pro celé uvedené porce. Vlákninu odhadujeme zvlášť, protože v databázi receptů chybí.
function fromMenu(id: string, fiber: number): Budget {
  const { kcal, p, c, f } = foodById(id)!;
  return { kcal, p, c, f, fiber };
}

const first: Dish[] = [
  { taste: "eggs", title: "Turecká vejce s křupavým chlebem",
    tip: "Na 200 g skyru s česnekem dej 2 vejce a 10 g chilli másla. Přidej 140 g žitného chleba a 200 g rajčat.",
    kcal: 705, p: 50, c: 76, f: 23, fiber: 12 },
  { taste: "shake", title: "Jahodový shake a toast s arašídovým máslem",
    tip: "Rozmixuj 30 g jahodového proteinu, 300 ml polotučného mléka a banán. K tomu 100 g celozrnného toastu s 25 g arašídového másla.",
    kcal: 755, p: 51, c: 90, f: 23, fiber: 11 },
  { taste: "wrap", title: "Dvě opečené tortilly s kuřetem a limetkou",
    tip: "Do 2 celozrnných tortill po 60 g rozděl 120 g hotového kuřecího prsa, 80 g avokáda, 150 g rajčat a 60 g jogurtu s limetkou.",
    kcal: 765, p: 54, c: 73, f: 26, fiber: 16 },
  { taste: "skyr", title: "Jahodový skyr s malinami a pistáciemi",
    tip: "Smíchej 2 jahodové skyry po 140 g se 125 g malin, banánem a 25 g pistácií. K tomu 80 g opečeného kváskového chleba.",
    kcal: 730, p: 42, c: 103, f: 16, fiber: 16 },
  { taste: "eggs", title: "Turecká vejce, pečená cizrna a pita",
    tip: "Na 200 g česnekového skyru dej 2 vejce, 100 g vařené cizrny a 10 g chilli másla. K tomu 120 g pity a 150 g okurky.",
    kcal: 840, p: 55, c: 100, f: 23, fiber: 12 },
  { taste: "lentils", title: "Vejce v rajčatech s čočkou a topinkami",
    tip: "V 150 g passaty prohřej 150 g vařené čočky a 100 g cherry rajčat. Přidej 2 vejce, 8 g oleje a 80 g celozrnného chleba.",
    ...fromMenu("DM18", 19) },
  { taste: "fruit", main: "bílý řecký jogurt", pantryOnly: true, needed: 300, title: "Řecký jogurt s hruškou a malinami",
    tip: "Do 300 g řeckého jogurtu vmíchej 15 g chia. Přidej hrušku, banán, 125 g malin, 25 g pistácií a 15 g medu.",
    kcal: 715, p: 40, c: 88, f: 22, fiber: 22 },
];

const dinner: Dish[] = [
  { taste: "pasta", title: "Špagety s krevetami a česnekem",
    tip: "Ke 110 g suchých špaget dej 200 g loupaných krevet, 150 g cherry rajčat, 12 g oleje, česnek a chilli.",
    kcal: 728, p: 54, c: 92, f: 16, fiber: 6 },
  { taste: "burger", title: "Domácí dvojitý cheeseburger",
    tip: "Opeč dvě placky po 90 g z hovězího (10 % tuku) a zapeč se 30 g čedaru. Dej do housky se salátem, okurkou a hořčicí.",
    kcal: 735, p: 54, c: 49, f: 35, fiber: 3 },
  { taste: "beef", title: "Trhané hovězí s bramborovou kaší",
    tip: "Ke 140 g dušeného hovězího dej 250 g kaše a 200 g zeleniny. Šťávu nech jen z masa, bez zahuštění.",
    kcal: 620, p: 51, c: 46, f: 25, fiber: 5 },
  { taste: "tartare", title: "Hovězí tatarák s topinkami",
    tip: "Ze 150 g čerstvého hovězího na tatarák, žloutku a hořčice. K tomu 100 g chleba opečeného na 8 g oleje a okurka.",
    kcal: 595, p: 41, c: 57, f: 22, fiber: 5 },
  { taste: "shrimp", title: "Rigatoni s krevetami a chilli",
    tip: "Ke 95 g suchých rigatoni dej 160 g loupaných krevet, 150 g passaty, 80 g zeleniny, 12 g oleje a 10 g sýra.",
    ...fromMenu("DM09", 7) },
  { taste: "pasta", title: "Těstoviny s kuřetem a smetanou",
    tip: "Ke 100 g suchých těstovin dej 160 g kuřecích prsou, 60 ml smetany na vaření, 150 g špenátu a limetku.",
    kcal: 720, p: 56, c: 83, f: 18, fiber: 4 },
  { taste: "salmon", title: "Losos teriyaki s brokolicí",
    tip: "Opeč 170 g lososa na 10 g oleje, potři 35 g teriyaki. Přidej 75 g rýže v suchém stavu a 150 g brokolice.",
    ...fromMenu("DM07", 6) },
  { taste: "pasta", title: "Špagety s kuřetem, chilli a pečenými rajčaty",
    tip: "Ke 120 g suchých špaget dej 170 g kuřecích prsou před úpravou, 250 g cherry rajčat, 10 g oleje a 15 g parmazánu.",
    kcal: 820, p: 61, c: 97, f: 20, fiber: 8 },
  { taste: "wrap", title: "Křupavé tortilly s fazolemi a kuřetem",
    tip: "Do 2 celozrnných tortill po 60 g dej 110 g hotového kuřecího prsa, 100 g slitých fazolí, 30 g čedaru a 150 g rajčatové salsy.",
    kcal: 840, p: 63, c: 91, f: 23, fiber: 16 },
  { taste: "chicken", main: "kuřecí prsa", needed: 180, title: "Citronové kuře a brambory ve slupce",
    tip: "Upeč 180 g kuřecích prsou a 350 g brambor nasucho. Přidej 200 g brokolice a 80 g skyru s citronem a koprem.",
    kcal: 580, p: 62, c: 68, f: 5, fiber: 12 },
  { taste: "wrap", title: "Tacos s treskou, fazolemi a limetkou",
    tip: "Upeč 150 g tresky s uzenou paprikou. Rozděl ji do 3 malých kukuřičných tortill po 25 g s 90 g slitých fazolí, 150 g zelí a 50 g jogurtu s limetkou.",
    kcal: 455, p: 43, c: 55, f: 5, fiber: 14 },
  { taste: "burger", title: "Kuřecí burger s coleslaw",
    tip: "Opeč 150 g kuřecích prsou na 5 g oleje. Dej do housky s 20 g čedaru a 120 g zelí s jogurtem a citronem.",
    kcal: 535, p: 49, c: 50, f: 15, fiber: 5 },
  { taste: "beef", main: "mleté hovězí", pantryOnly: true, needed: 180, sides: [/thajsk\w* bazalk|bazalka thajsk/, /jasminov\w* ryz|ryze jasmine/, /fazolk/, /chilli/], title: "Pad Kra Pao s mletým hovězím",
    tip: "Propeč 180 g mletého hovězího (10 % tuku) s česnekem, chilli a 150 g fazolek. Přidej thajskou bazalku, volské oko a jasmínovou rýži (90 g za sucha).",
    kcal: 790, p: 52, c: 87, f: 25, fiber: 7 },
  { taste: "chicken", main: "kuřecí prsa", pantryOnly: true, needed: 150, sides: [/ciabatta/, /panko/, /mozzarella/, /rajcatove pyre|passata/, /bazalka/], title: "Chicken Parm v ciabattě",
    tip: "Obal 150 g kuřecích prsou ve vejci a 20 g panka. Propeč na 5 g oleje, zapeč se 100 g passaty, 50 g mozzarelly a 10 g parmazánu. Dej do 120 g ciabatty s bazalkou.",
    kcal: 830, p: 64, c: 81, f: 25, fiber: 6 },
];

const night: Dish[] = [
  { taste: "skyr", title: "Jahodový skyr", tip: "Jeden kelímek jahodového skyru, 140 g. Rychlá porce bílkovin bez vaření.",
    kcal: 115, p: 14, c: 13, f: 1, fiber: 0 },
  { taste: "fruit", main: "maliny", needed: 150, title: "Maliny s limetkou", tip: "Miska 150 g malin s pár kapkami limetky přidá vlákninu i bez velké porce.",
    kcal: 80, p: 2, c: 9, f: 1, fiber: 10 },
  { taste: "curd", title: "Tvaroh s jablkem a skořicí", tip: "Do 150 g odtučněného tvarohu nastrouhej 150 g jablka i se slupkou.",
    ...fromMenu("DM11", 4) },
  { taste: "skyr", title: "Jahodový skyr s malinami", tip: "Do 2 jahodových skyrů po 140 g přidej 125 g malin. Pár jich rozmačkej na omáčku.",
    kcal: 295, p: 30, c: 33, f: 3, fiber: 8 },
  { taste: "fruit", title: "Ovoce s limetkou a mátou", tip: "Nakrájej jedno jablko se slupkou, banán a 100 g jahod. Zakápni limetkou a přidej mátu.",
    kcal: 215, p: 3, c: 46, f: 1, fiber: 9 },
  { taste: "shake", title: "Jahodový protein s banánem", tip: "Rozmixuj 30 g jahodového proteinu, 250 ml polotučného mléka a 120 g banánu. S ledem bude hustší.",
    kcal: 345, p: 34, c: 40, f: 6, fiber: 3 },
  { taste: "wrap", title: "Tortilla s tuňákem a nakládanou okurkou",
    tip: "Celozrnnou tortillu 60 g naplň 100 g slitého tuňáka ve vlastní šťávě, 60 g skyru s hořčicí a 150 g okurky a papriky.",
    kcal: 380, p: 40, c: 39, f: 6, fiber: 7 },
  { taste: "chicken", main: "kuřecí prsa", needed: 110, title: "Kuřecí sendvič se šťávou z rajčat",
    tip: "Opeč 110 g kuřecích prsou na 8 g oleje se 180 g cherry rajčat. Šťávu nech vsáknout do 100 g celozrnného chleba, přidej 80 g okurky.",
    ...fromMenu("DM20", 10) },
  { taste: "lentils", title: "Teplá čočka s fetou a citronem",
    tip: "Smíchej 160 g vařené čočky, 200 g zeleniny, 30 g fety, lžičku oleje a citron. Přikusuj 80 g celozrnného chleba.",
    ...fromMenu("DM05", 19) },
  { taste: "shake", title: "Jahodový shake a tousty s tvarohem",
    tip: "Rozmixuj 30 g jahodového proteinu, 300 ml polotučného mléka a banán. Na 100 g celozrnného toastu rozetři 100 g odtučněného tvarohu a 100 g malin.",
    kcal: 720, p: 57, c: 95, f: 11, fiber: 16 },
  { taste: "wrap", title: "Dvě tortilly s krůtou a pikantní salsou",
    tip: "Do 2 celozrnných tortill po 60 g dej 120 g hotových krůtích prsou, 100 g slitých fazolí, 150 g rajčatové salsy a 60 g jogurtu.",
    kcal: 715, p: 58, c: 92, f: 12, fiber: 16 },
  { taste: "shrimp", title: "Česnekové krevety s rýží a křupavou okurkou",
    tip: "Opeč 180 g loupaných krevet na 5 g oleje s česnekem. Přidej 110 g rýže v suchém stavu, 250 g okurky s paprikou a 20 g sladké chilli omáčky.",
    kcal: 690, p: 48, c: 107, f: 8, fiber: 5 },
  { taste: "curd", title: "Tvarohový krém s banánem a malinami",
    tip: "Vyšlehej 250 g odtučněného tvarohu s banánem, 125 g malin a 25 g pistácií. K tomu 100 g celozrnného toastu s 20 g medu.",
    kcal: 785, p: 47, c: 103, f: 17, fiber: 20 },
  { taste: "skyr", main: "ochucený skyr", pantryOnly: true, needed: 130, title: "Jahodový nebo vanilkový skyr",
    tip: "Dej si 130 g skyru s 0 % tuku.",
    kcal: 100, p: 12, c: 13, f: 0, fiber: 0 },
];

const ownDishes = (prefs: FoodPrefs, when: FoodPrefs["dishes"][number]["when"]): Dish[] =>
  prefs.dishes.filter((d) => d.when === when).map(({ when: _, ...d }) => ({ ...d, taste: Object.entries(tastes).find(([, words]) => words.test(normalizeText(d.title)))?.[0] ?? d.title, own: true }));

function history(sql: SqlStorage, dayKey: string, planDay: string, targets: Targets) {
  const repeats = new Map<Dish["taste"], number>();
  const today = new Set<Dish["taste"]>();
  let kcal = 0, f = 0, fiber = 0;
  for (const meal of mealsBetween(sql, addDays(dayKey, -13), dayKey)) {
    const eaten = mealTotals(meal);
    if (!eaten.kcal) continue;
    const items = meal.items.filter(i => i.tag !== "leftover");
    const names = items.map(i => i.name + " " + (foodById(i.dbId)?.name ?? ""));
    if (items.length === meal.items.length) names.push(meal.title);
    const text = normalizeText(names.join(" "));
    for (const [taste, words] of Object.entries(tastes)) {
      if (!words.test(text)) continue;
      if (meal.dayKey === planDay) today.add(taste);
      else repeats.set(taste, (repeats.get(taste) ?? 0) + 1);
    }
    if (meal.dayKey === planDay) continue; // dnešek už je v předaných součtech
    kcal += eaten.kcal;
    f += eaten.f;
    fiber += eaten.fiber;
  }
  // Poměr k zapsané energii nepočítá prázdné dny ani neúplné zápisy jako celý den bez jídla.
  const days = kcal / targets.kcal;
  return { repeats, today, highFat: days >= 1 && f > targets.f * days, lowFiber: days >= 1 && fiber < targets.fiber * days };
}

export function mealPlan(sql: SqlStorage, dayKey: string, totals: Budget, targets: Targets, pantry: readonly PantryItem[] = []): FoodPlan {
  const prefs = foodPrefsOf(sql);
  const allowed = (d: Dish) => !mentions(`${d.title} ${d.tip}`, prefs.avoid);
  const snack = [...night, ...ownDishes(prefs, "snack")].filter(allowed);
  const remaining = targets.kcal - totals.kcal;
  const tomorrow = remaining < Math.min(...snack.map((d) => d.kcal), 400); // ani nejmenší porce se už nevejde
  const planDay = tomorrow ? addDays(dayKey, 1) : dayKey;
  const eaten = tomorrow ? { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 } : totals;
  const budget = targets.kcal - eaten.kcal;
  const past = history(sql, dayKey, planDay, targets);
  const day = daysBetween("1970-01-01", planDay);
  const full = budget >= 1650;
  const pair = budget >= 800;

  // Za každou surovinu počítáme jen nejvyšší bonus. U hlavního jídla už
  // běžná shoda mírně převáží denní rotaci (nejvýš 33 bodů).
  const stock = (tomorrow ? [] : pantry).map((item) => ({ ...item, main: mainIngredient(item.name), text: normalizeText(item.name) }));
  function bonusFor(dish: Dish) {
    if (!dish.main) return 0;
    const matches = stock.filter((s) => s.main === dish.main && (s.grams == null || s.grams >= (dish.needed ?? 1)));
    if (!matches.length) return 0;
    const sides = dish.sides?.filter((re) => stock.some((s) => re.test(s.text))).length ?? 0;
    return (matches.some((s) => s.priority) ? 70 : 35) + sides * 9;
  }
  const bowls: Dish[] = [];
  const enough = (regex: RegExp, grams: number) => stock.some((s) => regex.test(s.text) && (s.grams == null || s.grams >= grams));
  const toast = [/ciabatta/, /mozzarella/, /rajcatove pyre|passata/, /cibule/, /bazalka/];
  const canToast = [90, 40, 120, 60, 2].every((grams, index) => enough(toast[index], grams));
  const dinners: Dish[] = canToast
    ? [
        ...dinner,
        {
          taste: "beef",
          main: "mleté hovězí",
          needed: 150,
          sides: toast,
          pantryOnly: true,
          title: "Zapečená ciabatta s hovězím ragú",
          tip: "Na pánvi důkladně propeč 150 g mletého masa (10 % tuku) s 60 g cibule. Přidej 120 g rajčatového pyré a redukuj do zhoustnutí. Na 90 g ciabatty zapeč se 40 g mozzarelly a přidej bazalku.",
          kcal: 715,
          p: 52,
          c: 50,
          f: 29,
          fiber: 6,
        },
      ]
    : dinner;
  const banana = enough(/\bbanan\b/, 120),
    pear = enough(/\bhruska\b/, 140);
  const hasToppings = enough(/\bmaliny\b/, 125) && enough(/\bchia\b/, 15) && (banana || pear);
  const cups = stock.flatMap((s) => {
    const label = s.per100,
      grams = s.packGrams;
    if (s.main !== "ochucený skyr" || !grams || grams > 250 || !label || label.unit !== "g" || (s.grams ?? 0) < grams) return [];
    const portion = (value: number) => Math.round((value * grams) / 100);
    const flavor = s.text.includes("jahod") ? "Jahodový" : "Vanilkový";
    if (hasToppings && (s.grams ?? 0) >= 2 * grams) {
      // Two actual pots and estimates for raspberries, chia and 120 g peeled banana or 140 g pear.
      const fruit = banana ? "banán" : "nakrájenou hrušku";
      const base = {
        taste: "skyr",
        main: s.main,
        pantryOnly: true,
        needed: 2 * grams,
        sides: [/\bmaliny\b/, /\bchia\b/, banana ? /\bbanan\b/ : /\bhruska\b/],
        title: flavor + " skyr s horkými malinami",
        tip:
          "Důkladně prohřej 125 g malin. Smíchej 2 kelímky (" +
          grams +
          " g každý) s 15 g chia, přidej " +
          fruit +
          " a přelij malinami.",
        kcal: portion(2 * label.kcal) + (banana ? 219 : 192),
        p: portion(2 * label.p) + (banana ? 8 : 7),
        c: portion(2 * label.c) + (banana ? 34 : 28),
        f: portion(2 * label.f) + 6,
        fiber: portion(2 * (label.fiber ?? 0)) + (banana ? 13 : 14),
      } satisfies Dish;
      bowls.push(base);
      if (enough(/recky.*jogurt.*10/, 100) && pear) {
        bowls.push({
          ...base,
          title: "Malinový pohár se skyrem a hruškou",
          tip:
            base.tip.replace("2 kelímky", "2 kelímky " + flavor.toLowerCase().replace(/ý$/, "ého") + " skyru") +
            " Navrch dej 100 g řeckého jogurtu 10 %" +
            (banana ? " a nakrájenou hrušku" : "") +
            ". Ověř otevření a datum jogurtu.",
          kcal: base.kcal + (banana ? 208 : 128),
          p: base.p + 6,
          c: base.c + (banana ? 25 : 4),
          f: base.f + 10,
          fiber: base.fiber + (banana ? 4 : 0),
        });
      }
    }
    return [
      {
        taste: "skyr",
        main: s.main,
        pantryOnly: true,
        needed: grams,
        title: flavor + " skyr",
        tip: "Jeden kelímek (" + grams + " g). Ověř datum na obalu.",
        kcal: portion(label.kcal),
        p: portion(label.p),
        c: portion(label.c),
        f: portion(label.f),
        fiber: portion(label.fiber ?? 0),
      } satisfies Dish,
    ];
  });
  const snacks = cups.length ? [...snack.filter((d) => d.taste !== "skyr"), ...cups, ...bowls] : snack;
  const breakfasts = [...(bowls.length ? [...first.filter((d) => d.taste !== "skyr"), ...bowls] : first), ...ownDishes(prefs, "first")];
  const mainMeals = [...dinners, ...ownDishes(prefs, "main")];

  // Výběr je stabilní při obnovení obrazovky. Každý den zvýhodníme jinou
  // z dostupných variant a známé chutě, které dnes ještě nebyly na talíři.
  function options(menu: Dish[], weight: number) {
    const choices = menu.filter(
      (d) => allowed(d) && d.kcal <= budget && (!d.pantryOnly || bonusFor(d)) && !(stock.some((s) => s.main) && d.taste === "wrap"),
    );
    const rotated = (day + Math.floor(day / choices.length)) % choices.length;
    return choices.map((dish, i) => {
      const familiar = Math.min(3, past.repeats.get(dish.taste) ?? 0);
      const rotation = i === rotated ? weight : 0;
      const bonus = past.today.has(dish.taste) ? -35 : familiar * 9 + rotation;
      // U malé svačiny má větší váhu doplnění bílkovin a vlákniny.
      const match = bonusFor(dish);
      const liked = (dish.own ? 25 : 0) + (mentions(`${dish.title} ${dish.tip}`, prefs.prefer) ? 30 : 0);
      return { dish, bonus: bonus + liked + match * Math.min(1, dish.kcal / 500) };
    });
  }

  // Když chutě vyřadí všechno, zbytek rozpisu platí dál bez toho jídla.
  const some = <T,>(list: T[]) => (list.length ? list : [null]);
  const starters = full ? some(options(breakfasts, 15)) : [null];
  const mains = pair ? some(options(mainMeals, 33)) : [null];
  const late = some(options(pair || budget < 450 ? snacks : [...snacks, ...mainMeals], pair ? 10 : 14));
  let best = -Infinity;
  let chosen: Dish[] = [];
  let places: number[] = [];
  for (const a of starters)
    for (const b of mains)
      for (const c of late) {
        const combo = [a, b, c].filter((x) => x !== null);
        if (new Set(combo.map((x) => x.dish.taste)).size !== combo.length) continue;
        let { kcal, p, f, fiber } = eaten;
        let carbs = eaten.c;
        let score = 0;
        for (const { dish, bonus } of combo) {
          kcal += dish.kcal;
          p += dish.p;
          carbs += dish.c;
          f += dish.f;
          fiber += dish.fiber;
          score += bonus;
        }
        if (kcal > targets.kcal) continue;
        // Přednost má dostatek bílkovin a vlákniny. Překročení tuku stojí víc
        // než malá rezerva. Při dlouhodobé nerovnováze preferujeme i lepší poměr.
        score -= (targets.kcal - kcal) * 0.14 + Math.abs(targets.c - carbs) * 0.24;
        score -= Math.max(0, targets.p - p) * 1.8 + Math.max(0, p - targets.p) * 0.75;
        score -= Math.max(0, f - targets.f) * 2.5 + Math.max(0, targets.f - f) * 0.25;
        score -= Math.max(0, targets.fiber - fiber) * 2.5;
        if (past.highFat) score -= f * 1.1;
        if (past.lowFiber) score += Math.min(fiber, targets.fiber + 8) * 1.5;
        if (score > best) {
          best = score;
          chosen = combo.map((x) => x.dish);
          places = [a, b, c].flatMap((x, i) => (x ? [i] : []));
        }
      }

  const slots = [eaten.kcal ? "Teď" : "Po probuzení", "Večer", pair || budget < 450 ? "Na noc" : "Večer"];
  const meals = chosen.map(({ taste, own, main, pantryOnly, needed, sides, ...dish }, i) => {
    if (main && bonusFor(chosen[i])) {
      const meat = main === "mleté hovězí" || main === "kuřecí prsa";
      const check = meat ? " Ověř „spotřebujte do“ a chlazení." : "";
      dish.tip = `Máš ještě ${main} z nákupu?${check} ${dish.tip}`;
    }
    if (/malin/i.test(dish.tip) && !/prohřej.*malin/i.test(dish.tip)) dish.tip += " Mražené maliny před jídlem důkladně prohřej.";
    return { slot: slots[places[i]], ...dish };
  });
  const protein = meals.reduce((sum, m) => sum + m.p, 0);
  const fiber = meals.reduce((sum, m) => sum + m.fiber, 0);
  const why =
    !pair && eaten.p >= targets.proteinRange[0] && eaten.fiber < targets.fiber && fiber >= 5
      ? "Bílkovin už máš dost, teď se hodí doplnit vlákninu."
      : !pair && eaten.p < targets.proteinRange[0] && protein >= 10
        ? `Do cíle ti chybí asi ${Math.round(targets.p - eaten.p)} g bílkovin.`
        : past.highFat && past.lowFiber
          ? "V zápisech je víc tuku a málo vlákniny."
          : past.highFat
            ? "V posledních zápisech vychází tuk nad cílem."
            : past.lowFiber
              ? "V zápisech chybí vláknina."
              : eaten.f >= targets.f
                ? "Dnešní cíl pro tuk už máš pokrytý."
                : eaten.kcal
                  ? `Na dnešek zbývá asi ${Math.round(budget)} kcal.`
                  : "Rozpis počítá i s jídlem na noc.";
  const contribution = fiber ? `${protein} g bílkovin a ${fiber} g vlákniny` : `${protein} g bílkovin`;
  return {
    title: tomorrow ? "Plán na zítra" : eaten.kcal ? "Na zbytek dne" : "Plán na dnešek",
    reason:
      (tomorrow ? "Na dnešek už nezbývá místo na celou porci. " : "") +
      `${why} ${tomorrow ? "Zítřejší plán" : "Návrh"} přidá asi ${contribution}.`,
    meals,
  };
}
