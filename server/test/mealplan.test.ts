import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { FoodPlan, Macros } from "../../spec/api";
import { TARGETS } from "../../spec/game";
import type { StoredMeal } from "../src/gamelogic";
import { mealPlan as planFor } from "../src/mealplan";
import { putMeal } from "../src/store";
import { addDays } from "../src/time";

const mealPlan = (sql: SqlStorage, day: string, eaten: Parameters<typeof planFor>[2], pantry?: Parameters<typeof planFor>[4]) =>
  planFor(sql, day, eaten, TARGETS, pantry);

const day = "2026-12-21";
const empty = { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 };
const beef = { name: "Dobré řeznictví Hovězí mleté podíl tuku 10%", priority: true };
const chicken = { name: "Kuřecí prsní řízky", priority: true };

function withDb(check: (sql: SqlStorage) => void) {
  return runInDurableObject(env.MOG.getByName(crypto.randomUUID()), (_, state) => check(state.storage.sql));
}

function entry(dayKey: string, name: string, values: Partial<Macros> = {}): StoredMeal {
  const id = crypto.randomUUID();
  const macros = { kcal: 575, p: 38, c: 65, f: 18, fiber: 8, ...values };
  return {
    id, dayKey, at: Date.parse(dayKey), title: "Jídlo", source: "text", confidence: "mid", eatenFraction: 1,
    items: [{ id, name, ...macros, range: { low: macros.kcal, high: macros.kcal }, portion: "1 porce" }],
    drivers: [], chips: [],
  };
}

function sum(plan: FoodPlan, key: keyof Macros) {
  return plan.meals.reduce((total, meal) => total + meal[key], 0);
}

function expectFullDay(plan: FoodPlan) {
  expect(sum(plan, "kcal")).toBeGreaterThanOrEqual(TARGETS.kcal * 0.9);
  expect(sum(plan, "kcal")).toBeLessThanOrEqual(TARGETS.kcal);
  expect(sum(plan, "p")).toBeGreaterThanOrEqual(TARGETS.proteinRange[0]);
  expect(sum(plan, "fiber")).toBeGreaterThanOrEqual(28);
}

describe("Plán jídel", () => {
  it("upřednostní přesnou kombinaci na ciabattu a nepředpokládá, že samotná bazalka stačí", () => withDb(sql => {
    const small = {...TARGETS,kcal:TARGETS.kcal-735,p:95,f:42,c:205,fiber:24};
    const pantry = ["Ciabatta", "Mozzarella", "Rajčatové pyré", "Cibule", "Bazalka"].map(name=>({name,priority:false,grams:140}));
    const full=mealPlan(sql,day,small,[beef,...pantry]);
    expect(full.meals[0].title).toContain("ciabatta s hovězím");
    expect(full.meals[0].tip).toContain("spotřebujte do");
    expect(mealPlan(sql,day,small,[beef,...pantry.slice(1)]).meals[0].title).not.toContain("ciabatta s hovězím");
  }));
  it("přepočítá etiketu na kelímek a nesáhne po nedostatečném zbytku masa", () => withDb(sql => {
    const cup = {name:"Milko skyr vanilka",priority:true,grams:1300,packGrams:130,per100:{unit:"g" as const,kcal:99,p:10,c:14,f:0.3}};
    const small = { ...TARGETS, kcal: TARGETS.kcal - 140, p: 110 };
    const plan = mealPlan(sql,day,small,[cup]);
    expect(plan.meals[0]).toMatchObject({title:"Vanilkový skyr",kcal:129,p:13});
    expect(JSON.stringify(mealPlan(sql,day,empty,[{...chicken,grams:45},{...beef,grams:90}]))).not.toContain("z nákupu");
    const stock = [cup, ...["Hruška","Alnatura BIO Maliny","Chia semínka","Řecký jogurt 10 %"].map(name=>({name,priority:false,grams:400}))];
    const snack = mealPlan(sql,day,{...TARGETS,kcal: TARGETS.kcal-455,p:115,fiber:10},stock);
    expect(snack.meals[0].tip).toContain("prohřej 125 g malin");
    expect(snack.meals[0].tip).not.toContain("banán");
    expect(sum(snack,"kcal")).toBeLessThanOrEqual(455);
  }));

  it("dá přednost dnešnímu nákupu podle druhu masa a připomene kontrolu obalu i chlazení", () => withDb(sql => {
    const pad = mealPlan(sql, day, empty, [beef, { ...chicken, priority: false }]);
    const parm = mealPlan(sql, day, empty, [chicken, { ...beef, priority: false }]);
    expect(pad.meals[1].title).toContain("Pad Kra Pao");
    expect(pad.meals[1].tip).toMatch(/mleté hovězí.*thajskou bazalku.*volské oko.*jasmínovou rýži/);
    expect(parm.meals[1].title).toContain("Chicken Parm");
    expect(parm.meals[1].tip).toMatch(/kuřecí prsa.*panka.*mozzarelly/);
    for (const plan of [pad, parm]) {
      expect(plan.meals[1].tip).toMatch(/Máš ještě .* z nákupu\?.*spotřebujte do.*chlazení/);
      expectFullDay(plan);
      expect(JSON.stringify(plan)).not.toMatch(/pantryOnly|"main"|vloč|proteinov[áé] tortill/i);
    }
  }));

  it("nepřičítá bonus za každé balení a nepřenáší zásoby na zítřek ani do dalšího volání", () => withDb(sql => {
    const baseline = mealPlan(sql, day, empty);
    const normal = { ...beef, priority: false };
    const pantry = [normal, chicken, normal, normal, normal] as const;
    expect(mealPlan(sql, day, empty, pantry)).toEqual(mealPlan(sql, day, empty, [chicken, normal]));
    expect(mealPlan(sql, day, empty, [beef, normal])).toEqual(mealPlan(sql, day, empty, [beef]));
    expect(mealPlan(sql, day, TARGETS, pantry)).toEqual(mealPlan(sql, day, TARGETS));
    expect(mealPlan(sql, day, empty, [])).toEqual(baseline);
  }));

  it("nezamění párky, jiné řezy, mleté směsi ani přílohy za hlavní surovinu", () => withDb(sql => {
    const other = ["Hovězí párky", "Kuřecí párky", "Mleté vepřové maso", "Mleté hovězí a vepřové",
      "Hovězí zadní", "Kuřecí prsní šunka", "Kuřecí stehna", "Cibule", "Bazalka", "Panko", "Mutti rajčatové pyré",
      "Ovocný jogurt maliny", "Skyr maliny"];
    expect(mealPlan(sql, day, empty, other.map(name => ({ name, priority: true })))).toEqual(mealPlan(sql, day, empty));
  }));

  it("i s více surovinami zachová cíle na celý den a nepřekročí zbytek rozpočtu", () => withDb(sql => {
    const pantry = [beef, chicken, { name: "Bílý řecký jogurt", priority: false },
      { name: "Milko Můj Skyr 0 % vanilka", priority: false }, { name: "Maliny", priority: true }];
    for (let i = 0; i < 14; i++) {
      const plan = mealPlan(sql, addDays(day, i), empty, pantry);
      expectFullDay(plan);
      expect(plan.meals[1].tip).toContain("spotřebujte do");
    }
    for (const left of [80, 100, 449, 450, 799, 800, 1649, 1650]) {
      const plan = mealPlan(sql, day, { ...empty, kcal: TARGETS.kcal - left }, pantry);
      expect(sum(plan, "kcal")).toBeGreaterThan(0);
      expect(sum(plan, "kcal")).toBeLessThanOrEqual(left);
    }
  }));

  it("zohlední i jogurt, maliny a 130g skyr, jen když se porce vejde", () => withDb(sql => {
    const yogurt = mealPlan(sql, day, empty, [{ name: "Řecký jogurt bílý", priority: false }]);
    expect(yogurt.meals[0].tip).toContain("bílý řecký jogurt z nákupu?");
    const small = { ...TARGETS, kcal: TARGETS.kcal - 110, p: 110 };
    for (const flavor of ["jahoda", "vanilka"]) {
      const skyr = { name: `Milko Můj Skyr 0 % ${flavor} 130 g`, priority: true };
      const plan = mealPlan(sql, day, small, [skyr, beef]);
      expect(plan.meals[0].tip).toMatch(/skyr z nákupu\?.*130 g/);
      expect(plan.meals[0].tip).not.toContain("chlazení");
      expect(sum(plan, "kcal")).toBeLessThanOrEqual(110);
    }
    const last = mealPlan(sql, day, { ...small, kcal: TARGETS.kcal - 80 }, [chicken, { name: "Maliny", priority: false }]);
    expect(last.meals[0].tip).toContain("maliny z nákupu?");
    expect(last.meals[0].tip).not.toContain("spotřebujte do");
  }));

  it("u malé svačiny nepřebije nákup chybějící bílkoviny nebo vlákninu", () => withDb(sql => {
    const small = { kcal: TARGETS.kcal - 150, p: 100, c: 260, f: 73, fiber: 30 };
    for (let i = 0; i < 7; i++) {
      const key = addDays(day, i);
      const protein = mealPlan(sql, key, small, [{ name: "Maliny", priority: true }]);
      const fiber = mealPlan(sql, key, { ...small, p: 150, fiber: 5 }, [{ name: "Milko Můj Skyr 0 % jahoda", priority: true }]);
      expect(sum(protein, "p")).toBeGreaterThanOrEqual(10);
      expect(sum(fiber, "fiber")).toBeGreaterThanOrEqual(5);
    }
  }));

  it("střídá celé dny, stejné vstupy vrátí stejný návrh bez zápisu", () => withDb(sql => {
    const titles = new Set<string>();
    for (let i = 0; i < 14; i++) {
      const key = addDays(day, i);
      const plan = mealPlan(sql, key, empty);
      expect(mealPlan(sql, key, empty)).toEqual(plan);
      expect(plan.meals.map(m => m.slot)).toEqual(["Po probuzení", "Večer", "Na noc"]);
      expectFullDay(plan);
      expect(JSON.stringify(plan)).not.toMatch(/vloč|oves|oats/i);
      for (const meal of plan.meals) {
        expect(meal.tip).toMatch(/\d|jed(en|na)/i);
        expect(meal).not.toHaveProperty("taste");
      }
      titles.add(plan.meals[1].title);
    }
    expect(titles.size).toBeGreaterThanOrEqual(5);
    expect(sql.exec("SELECT * FROM meals").toArray()).toHaveLength(0);
  }));

  it("vejde se i do hraničních rozpočtů a po prvním jídle neopakuje probuzení", () => withDb(sql => {
    for (const left of [80, 115, 245, 449, 450, 799, 800, 950, 1649, 1650, 2100]) {
      const plan = mealPlan(sql, day, { ...empty, kcal: TARGETS.kcal - left });
      expect(plan.title).toBe("Na zbytek dne");
      expect(sum(plan, "kcal")).toBeGreaterThan(0);
      expect(sum(plan, "kcal")).toBeLessThanOrEqual(left);
      expect(plan.meals.map(m => m.slot)).not.toContain("Po probuzení");
    }
    expect(mealPlan(sql, day, { ...empty, kcal: 1300 }).meals.map(m => m.slot)).toEqual(["Večer", "Na noc"]);
    expect(mealPlan(sql, day, { ...empty, kcal: 2000 }).meals.map(m => m.slot)).toEqual(["Na noc"]);
  }));

  it("při vyčerpání rozpočtu ukáže celý zítřek s novými cíli i přes konec roku", () => withDb(sql => {
    const next = mealPlan(sql, "2027-01-01", empty);
    for (const kcal of [2221, 2300, 2700]) {
      const plan = mealPlan(sql, "2026-12-31", { ...TARGETS, kcal });
      expect(plan.title).toMatch(/zítra/);
      expect(plan.reason).toMatch(/Zítřejší/);
      expect(plan.meals).toEqual(next.meals);
    }
  }));

  it("při stejných kaloriích upřednostní chybějící bílkoviny a vlákninu a šetří tuk", () => withDb(sql => {
    const lean = mealPlan(sql, day, { kcal: 1050, p: 42, c: 110, f: 73, fiber: 3 });
    const other = mealPlan(sql, day, { kcal: 1050, p: 130, c: 110, f: 25, fiber: 26 });
    expect(sum(lean, "f")).toBeLessThan(sum(other, "f"));
    expect(sum(lean, "p")).toBeGreaterThan(sum(other, "p"));
    expect(sum(lean, "fiber")).toBeGreaterThan(sum(other, "fiber"));
  }));

  it("na noc rozliší malou porci bílkovin od doplnění vlákniny", () => withDb(sql => {
    const protein = mealPlan(sql, day, { kcal: 2150, p: 100, c: 260, f: 73, fiber: 30 });
    const fruit = mealPlan(sql, day, { kcal: 2150, p: 150, c: 260, f: 73, fiber: 5 });
    expect(sum(protein, "p")).toBeGreaterThan(sum(fruit, "p"));
    expect(sum(fruit, "fiber")).toBeGreaterThan(sum(protein, "fiber"));
    expect(fruit.reason).toContain("doplnit vlákninu");
  }));

  it("zohlední oblíbené položky ze 14 dnů, vynechá smazané, nesnědené, starší a budoucí", () => withDb(sql => {
    const week = () => Array.from({ length: 7 }, (_, i) => mealPlan(sql, addDays(day, i), empty));
    const initial = week();
    for (let i = 0; i < 3; i++) {
      putMeal(sql, entry(addDays(day, -14), "Tatarák"), 0);
      putMeal(sql, entry(addDays(day, 7), "Tatarák"), 0);
      putMeal(sql, entry(addDays(day, -1), "Tatarák"), 0, true);
      putMeal(sql, { ...entry(day, "Tatarák"), eatenFraction: 0 }, 0);
      const partial = entry(addDays(day, -2), "Příloha");
      partial.title = "Příloha a tatarák";
      partial.items.push({ ...entry(day, "Tatarák").items[0], tag: "leftover" });
      putMeal(sql, partial, 0);
    }
    expect(week()).toEqual(initial);
    for (let i = 0; i < 3; i++) {
      const meal = entry(addDays(day, -7 + i), "Hovězí tatarák");
      putMeal(sql, meal, 0);
    }
    const count = (plans: FoodPlan[]) => plans.filter(plan => /tatarák/i.test(plan.meals[1].title)).length;
    expect(count(week())).toBeGreaterThan(count(initial));
  }));

  it("váží historii podle snědené části a upraví nabídku při vysokém tuku a nízké vláknině", () => withDb(sql => {
    const key = "2026-12-17";
    const week = () => Array.from({ length: 7 }, (_, i) => mealPlan(sql, addDays(key, i), empty));
    const total = (plans: FoodPlan[], k: "f" | "fiber") => plans.reduce((n, plan) => n + sum(plan, k), 0);
    const baseline = week();
    for (let i = 1; i <= 3; i++) putMeal(sql, { ...entry(addDays(key, -i), "Menu", { ...TARGETS, f: 111, fiber: 12 }), eatenFraction: 0.3 }, 0);
    expect(mealPlan(sql, key, empty)).toEqual(baseline[0]);
    for (let i = 1; i <= 3; i++) putMeal(sql, entry(addDays(key, -i), "Menu", { ...TARGETS, f: 111, fiber: 12 }), 1);
    const adjusted = week();
    expect(adjusted[0].reason).toMatch(/tuku.*vlákniny/);
    expect(total(adjusted, "f")).toBeLessThan(total(baseline, "f"));
    expect(total(adjusted, "fiber")).toBeGreaterThan(total(baseline, "fiber"));
  }));
});
