import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { searchText } from "../src/food";
import { httpKt, KT_FRESH_MS, KtError, ktLookUp, parseDetail, parseFound, parseUnits } from "../src/kt";

const id = "d10ffdda00be195b";
const banana = { id, title: "banán", energy: "94", carbohydrate: "22", sugar: null, url: "banan" };
const input = `<input id="foodstuffId" type="hidden" value="${id}"/>`;
const span = (name: string, value: string) =>
  `<span ng-if="data!=null" data-ng-cloak>{{data.foodstuff.${name}}}</span> <span ng-if="data==null">${value}</span>`;
const page = `${input}
  ${span("sugar", "19")} g ${span("salt", "0")} g ${span("sodium", "0")} g
  ${span("calcium", "12")} mg ${span("water", "73,9")} g ${span("phe", "60")} mg
  ${span("saturatedFattyAcid", "0,1")} g ${span("transFattyAcid", "0")} g
  ${span("monoSaturated", "0,02")} g ${span("polySaturated", "0,1")} g ${span("cholesterol", "0")} mg`;
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html;charset=UTF-8" } });
const form = { url: "potraviny/banan", sugar: null, unitOptions: [{ title: "100 g", multiplier: 100 }] };
const save = async (fn: () => void) => fn();

describe("Kalorické tabulky public nutrients", () => {
  it("reads banana, retaining zeros and hundredths of a gram", () => {
    expect(parseDetail(page, id)).toEqual({
      sugars: 19, saltG: 0, sodiumMg: 0, calciumMg: 12, waterG: 73.9, pheMg: 60,
      saturatedFatG: 0.1, transFatG: 0, monoFatG: 0.02, polyFatG: 0.1, cholesterolMg: 0,
    });
  });

  it("converts sodium and omits unavailable, malformed and mislabelled amounts", () => {
    const partial = `${input} ${span("sodium", "0,125")} g ${span("sugar", "-")} g ${span("water", "-2")} g
      ${span("calcium", "10")} g ${span("salt", "cca 1")} g ${span("unknown", "5")} g`;
    const nutrients = parseDetail(partial, id);
    expect(nutrients).toEqual({ sodiumMg: 125 });
    const text = searchText([], { total: 1, hits: [{ ...parseFound({ data: [banana] }).foods[0], units: null, ...nutrients }] }, 1);
    expect(text).toContain("sodík 125 mg");
    expect(text).not.toMatch(/cukry|vápník|sůl|voda/);
    expect(() => parseDetail(page, "0000000000000000")).toThrow(KtError);
    expect(() => parseDetail(span("sugar", "19") + " g", id)).toThrow(KtError);
  });

  it("rejects foreign paths before fetching", async () => {
    const client = httpKt(async () => { throw new Error("unexpected request"); });
    for (const url of ["https://example.org/a", "../x", "banan?x", "potraviny/%2f", "a/b"]) {
      expect(parseFound({ data: [{ ...banana, url }] }).foods[0].slug).toBeUndefined();
      expect(parseUnits({ ...form, url }).slug).toBeUndefined();
      await expect(client.detail!(id, url)).rejects.toThrow("neplatná adresa");
    }
  });

  it("asks anonymously for three pages, isolates failures, and shares the cache by food ID", async () => {
    await runInDurableObject(env.MOG.getByName(crypto.randomUUID()), async (_, state) => {
      const sql = state.storage.sql;
      const requests: string[] = [];
      const foods = [banana, ...["second", "third", "fourth"].map((url, i) => ({ ...banana, url, id: String(i + 1).repeat(16) }))];
      const client = httpKt(async (url, init) => {
        const path = new URL(url).pathname;
        requests.push(path);
        if (path === "/foodstuff/filter-list") return Response.json({ data: foods });
        if (path.startsWith("/foodstuff/detail/form/")) return Response.json(form);
        expect(new Headers(init.headers).get("cookie")).toBeNull();
        expect(init.redirect).toBe("manual");
        // Throws on an option the Workers runtime does not support, which a fake fetch would hide.
        new Request("https://example.com", init);
        if (path === "/potraviny/second") return new Response(null, { status: 503 });
        return html(page); // Wrong ID for the third candidate.
      });
      const lookup = (now: number, query = "banán") => ktLookUp(sql, client, query, now, save);
      const result = await lookup(1);
      expect(requests.filter((p) => p.startsWith("/potraviny/"))).toEqual(["/potraviny/banan", "/potraviny/second", "/potraviny/third"]);
      expect(requests).toHaveLength(7);
      expect(result.hits.map((h) => h.sugars)).toEqual([19, undefined, undefined, undefined]);
      expect(result.hits[1]).toMatchObject({ kcal: 94, units: { unit: "g" } });
      const text = searchText([], result, 4);
      expect(text).toContain("z toho cukry 19 g, sůl 0 g, sodík 0 mg, vápník 12 mg, voda 73,9 g, fenylalanin 60 mg");
      expect(text).toContain("mononenasycené tuky 0,02 g");
      expect(text).toContain("cholesterol 0 mg | na 100 g");
      await lookup(2);
      expect(requests).toHaveLength(7);
      await lookup(3, "banán jinak");
      expect(requests).toHaveLength(8);
      await lookup(1 + KT_FRESH_MS);
      expect(requests.filter((p) => p === "/potraviny/banan")).toHaveLength(2);
    });
  });

  it("backfills legacy searches once from the form without repeating the search", async () => {
    await runInDurableObject(env.MOG.getByName(crypto.randomUUID()), async (_, state) => {
      const sql = state.storage.sql;
      sql.exec("INSERT INTO kt_foods (id, title, kcal, unit, at, units_at) VALUES (?, 'banán', 94, 'g', 1, 1)", id);
      sql.exec("INSERT INTO kt_searches (query, ids, total, at) VALUES ('banan', ?, 1, 1)", JSON.stringify([id]));
      const requests: string[] = [];
      const client = httpKt(async (url) => {
        requests.push(new URL(url).pathname);
        return url.includes("/form/") ? Response.json(form) : html(page);
      });
      for (const now of [2, 3]) {
        const result = await ktLookUp(sql, client, "banán", now, save);
        expect(result.hits[0].sugars).toBe(19);
      }
      expect(requests).toEqual([`/foodstuff/detail/form/${id}`, "/potraviny/banan"]);
    });
  });
});
