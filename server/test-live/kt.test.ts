// Live check of the Kalorické tabulky client against the real site from workerd. No model calls, costs nothing:
// `npm run test:live -- test-live/kt.test.ts`.
import { describe, expect, it } from "vitest";
import { httpKt } from "../src/kt";

describe("Kalorické tabulky, live", () => {
  it("finds Milko strawberry skyr with its values and pack size", async () => {
    const kt = httpKt();
    let started = Date.now();
    const found = await kt.search("Milko skyr jahoda");
    console.log(`[live] KT hledání: ${found.foods.length} z ${found.total}, ${Date.now() - started} ms`);
    for (const f of found.foods) console.log(`[live]   ${f.title} | ${f.kcal} kcal | B ${f.p} S ${f.c} T ${f.f} vl. ${f.fiber}`);
    const skyr = found.foods.find((f) => /skyr jahoda/i.test(f.title) && /milko/i.test(f.title));
    expect(skyr).toBeDefined();
    expect(skyr!.kcal).toBeGreaterThan(60);
    expect(skyr!.kcal).toBeLessThan(110);
    expect(skyr!.p).toBeGreaterThan(7);

    started = Date.now();
    const units = await kt.units(skyr!.id);
    console.log(`[live] KT gramáž: ${JSON.stringify(units)}, ${Date.now() - started} ms`);
    expect(units.unit).toBe("g");
    expect(units.portions.some((p) => p.amount >= 100 && p.amount <= 200)).toBe(true);
  });

  it("tells a query with no match from a failure", async () => {
    const found = await httpKt().search("qqxzv nesmysl ktery neexistuje");
    expect(found.foods).toEqual([]);
  });
});
