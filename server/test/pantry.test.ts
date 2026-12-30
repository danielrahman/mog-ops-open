import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Today, Settings } from "../../spec/api";
import { editPantry, readPantry, type StockEdit } from "../src/pantry";
import { parseImport, productLabel, projectOrders, type Purchase } from "../src/rohlik-data";
import { fakeModels } from "../src/testing";
import { api, call, drain, now, reply, resetAll, setNow, stub, textInput } from "./helpers";

const date = "2026-12-21",
  key = "123456789012345678901234";
const yogurt: Purchase = {
  sku: 123456,
  name: "Test řecký jogurt bílý",
  units: 1,
  amount: 1000,
  unit: "g",
  label: { openedDays: 3, minC: 2, maxC: 6 },
};
const chicken: Purchase = { sku: 234567, name: "Kuřecí prsní řízky", units: 2, amount: 550, unit: "g", weighed: true };
const skyr: Purchase = {
  sku: 345678,
  name: "Test Skyr jahoda",
  units: 10,
  amount: 1300,
  unit: "g",
  label: { per100: { unit: "g", kcal: 81, p: 9.5, c: 10, f: 0.3, sugars: 8 } },
};
const delivery = { key, date, fromMinute: 720, items: [chicken, yogurt, skyr] };
const imported = (batch = delivery) => api<{ changed: number; lines: number }>("POST", "/v1/pantry/import", { deliveries: [batch] });
const read = async (q = "") => (await api<ReturnType<typeof readPantry>>("GET", "/v1/pantry" + q)).json;
const get = async (item: Purchase) => {
  const page = await read("?query=rh" + item.sku);
  if (page.mode !== "stock" || !("status" in page.items[0])) throw Error("missing");
  return page.items[0];
};
const change = (item: Purchase, args: Omit<StockEdit, "id">) =>
  runInDurableObject(stub(), (_, state) => editPantry(state.storage.sql, now(), { id: key + "-" + item.sku, ...args }));

beforeEach(async () => {
  await resetAll();
  setNow(date + "T14:00:00+01:00");
});

describe("Rohlík projection", () => {
  it("uses delivered quantities and actual total weight only once, drops personal information, skipped orders, claims and non-food", async () => {
    const order = {
      state: "DELIVERED",
      orderTime: "2026-12-20T08:30:57.000+0100",
      deliverySlot: { timeRange: "2026-12-21 12:00-13:00" },
      address: "soukromé",
      phone: "soukromé",
      itemsCount: 6,
      items: [
        { id: 1, name: "Hovězí mleté maso", unit: "kg", quantity: 2, textualAmount: "300 g", price: "soukromé" },
        { id: 2, name: "Jogurt bílý", quantity: 1, textualAmount: "1 kg" },
        { id: 3, name: "Skyr jahoda", quantity: 10, textualAmount: "130 g" },
        { id: 4, name: "Toaletní papír", quantity: 1 },
        { id: 5, name: "Esenciální olej", quantity: 1 },
        { id: 6, name: "Smetana", quantity: 0 },
      ],
      warrantyInfo: {
        disabledData: [
          { productId: 1, totalWeight: 0.582, weighted: true },
          { productId: 2, alreadyClaimed: true, alreadyClaimedPieces: 1 },
        ],
        enabledData: [{ productId: 3, alreadyClaimedPieces: 2 }],
      },
    };
    const projected = await projectOrders([
      order,
      order,
      { ...order, state: "CANCELLED" },
      { ...order, state: "UPCOMING" },
      { ...order, itemsCount: 5 },
    ]);
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({
      date,
      fromMinute: 720,
      items: [
        { sku: 1, amount: 582, unit: "g", units: 2, weighed: true },
        { sku: 3, amount: 1040, unit: "g", units: 8 },
      ],
    });
    expect(JSON.stringify(projected)).not.toMatch(/soukromé|08:30|warranty|price/);
    expect(
      await projectOrders([
        { ...order, deliverySlot: null },
        { ...order, state: "CREATED" },
        { ...order, itemsCount: 9 },
      ]),
    ).toEqual([]);
  });

  it("does not infer actual expiry from a catalogue page or missing nutrition from zeros", () => {
    const description = "<p>Skladování</p> Skladujte při teplotě 2–6 °C. Po otevření spotřebujte do 3 dnů. Výrobce cizí instrukce.";
    const amount = (amount: number | null, unit = "g") => ({ amount, unit });
    const composition = {
      productId: 10,
      nutritionalValues: [
        {
          portion: "100g",
          values: {
            protein: amount(10),
            carbohydrates: amount(4),
            fats: amount(0),
            fiber: amount(null),
            energyKCal: amount(56, "kCal"),
          },
        },
      ],
    };
    expect(productLabel(description, composition, 10)).toEqual({
      minC: 2,
      maxC: 6,
      openedDays: 3,
      per100: { unit: "g", kcal: 56, p: 10, c: 4, f: 0 },
    });
    expect(productLabel(description, composition, 11)?.per100).toBeUndefined();
    expect(productLabel("Před konzumací výrobek důkladně ohřejte. Skladování Skladujte při teplotě -18 °C.", {}, 11)).toEqual({
      heatFirst: true,
      maxC: -18,
      frozen: true,
    });
    expect(productLabel("Skladování Po otevření skladujte v lednici a spotřebujte do 3 dnů.", null, 10)).toEqual({
      chillOpened: true,
      openedDays: 3,
    });
    expect(productLabel("Zaručená trvanlivost 7 dní.", {}, 10)).toBeUndefined();
  });

  it("reprojects a private import, rejects invalid dates, future slots and duplicate lines", () => {
    const projected = parseImport(
      {
        deliveries: [
          { ...delivery, address: "soukromé", items: [{ ...chicken, customer: "soukromé", label: { useBy: "2026-12-23" } }] },
        ],
      },
      date,
    );
    expect(JSON.stringify(projected)).not.toMatch(/soukromé|useBy/);
    for (const bad of [
      { date: "2026-02-29" },
      { date: "2026-12-22" },
      { items: [skyr, skyr] },
      { items: [{ ...skyr, units: -4 }] },
      { fromMinute: 1440 },
    ]) {
      expect(parseImport({ deliveries: [{ ...delivery, ...bad }] }, date)).toBeUndefined();
    }
  });
});

describe("The coach and food inventory", () => {
  it("finds historical deliveries by inclusive date and keeps them separate from today's stock", async () => {
    const old = "2025-03-01";
    await imported({ ...delivery, date: old });
    await imported({ ...delivery, key: "333333333333333333333333", date: old, items: [chicken] });
    expect((await read()).total).toBe(0);
    const history = await read("?query=ku%C5%99ec%C3%AD&from=" + old + "&to=" + old);
    expect(history.mode).toBe("deliveries");
    expect(history.items).toHaveLength(2);
    expect(history.items[0]).toMatchObject({ name: chicken.name, delivered: old, bought: 2, total: 550, unit: "g" });
    expect(history.items[0]).not.toHaveProperty("remainingEstimate");
    expect((await api("GET", "/v1/pantry?from=2025-03-01&to=2025-02-01")).status).toBe(400);
    expect((await api("GET", "/v1/pantry?from=2025-02-29")).status).toBe(400);
  });
  it("authenticates, imports once and passes the same conditional plan to Dnes and the coach without adding calories", async () => {
    for (const [method, path] of [
      ["GET", "/v1/pantry"],
      ["POST", "/v1/pantry/import"],
    ]) {
      expect((await api(method, path, undefined, { token: null })).status).toBe(401);
    }
    const before = (await api<Today>("GET", "/v1/today")).json;
    expect((await imported()).json).toMatchObject({ changed: 3, lines: 3 });
    expect((await imported()).json).toMatchObject({ changed: 0, lines: 3 });
    const after = (await api<Today>("GET", "/v1/today")).json;
    expect(after.totals).toEqual(before.totals);
    expect(after.meals).toEqual(before.meals);
    expect(after.foodPlan?.meals[1].tip).toContain("spotřebujte do");
    const tools = (await api<Settings>("GET", "/v1/settings")).json.coachTools;
    expect(tools).toEqual(expect.arrayContaining(["get_pantry", "update_pantry"]));
    const seen: string[] = [];
    fakeModels.openai.setResponses([
      call("get_pantry", { query: "kuřecí" }),
      call("get_food_plan", {}),
      call("search_food", { query: "RH345678" }),
      (ctx) => {
        for (const m of ctx.messages)
          if (m.role === "toolResult") seen.push(m.content.map((c) => (c.type === "text" ? c.text : "")).join(""));
        return reply("Hotovo.");
      },
    ]);
    await api("POST", "/v1/inputs", textInput("Co mám doma?"));
    await drain();
    expect(JSON.parse(seen[0]).items).toHaveLength(1);
    expect(JSON.parse(seen[1])).toEqual(after.foodPlan);
    expect(seen[2]).toContain("130 g");
    expect(seen[2]).toContain('"p":9.5');
  });
  it("checks calendar midnight before the diary day changes and distinguishes age, use by and best before", async () => {
    await imported();
    expect(await get(chicken)).toMatchObject({ priority: true, status: "possible", ageDays: 0 });
    await change(chicken, { action: "use_by", date });
    await change(yogurt, { action: "best_before", date });
    setNow("2026-12-22T00:01:00+01:00");
    expect(await get(chicken)).toMatchObject({ status: "avoid", ageDays: 1 });
    expect(await get(yogurt)).toMatchObject({ status: "check" });
    expect((await get(yogurt)).reason).toContain("kvality");
    await change(chicken, { action: "reset" });
    setNow("2026-12-23T00:01:00+01:00");
    expect(await get(chicken)).toMatchObject({ status: "check", ageDays: 2 });
    const day = (await api<Today>("GET", "/v1/today")).json;
    expect(day.dayKey).toBe("2026-12-22");
    expect(day.foodPlan?.meals.some((m) => m.tip.includes("kuřecí prsa z nákupu"))).toBe(false);
  });
  it("makes chilled, opened, or frozen stock conditional and never changes earlier dates silently", async () => {
    await imported();
    expect((await change(yogurt, { action: "opened", date: "2026-12-22" })).isError).toBe(true);
    await change(yogurt, { action: "opened", date });
    await change(chicken, { action: "use_by", date });
    await change(chicken, { action: "frozen", date });
    setNow("2026-12-24T11:20:00+01:00");
    expect(await get(yogurt)).toMatchObject({ status: "check", opened: date });
    expect(await get(chicken)).toMatchObject({ status: "check", frozen: date });
    setNow("2026-12-25T10:00:00+01:00");
    expect(await get(yogurt)).toMatchObject({ status: "avoid" });
    await change(yogurt, { action: "frozen", date: "2026-12-25" });
    expect(await get(yogurt)).toMatchObject({ status: "avoid" });
    await change(chicken, { action: "frozen", date: "2026-12-22" });
    expect(await get(chicken)).toMatchObject({ status: "avoid" });
  });
  it("takes a user correction through the coach, preserves it over refresh and exposes only habits in history", async () => {
    await imported();
    fakeModels.openai.setResponses([
      call("get_pantry", { query: "skyr" }),
      call("update_pantry", { action: "remaining", value: 2, unit: "ks", id: key + "-" + skyr.sku }),
      reply("Upraveno."),
    ]);
    await api("POST", "/v1/inputs", textInput("Zbyly mi 2 jahodové skyry."));
    await drain();
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 260, unit: "g" });
    expect((await imported()).json.changed).toBe(0);
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 260 });
    expect((await change(skyr, { action: "remaining", unit: "ml", value: 2 })).isError).toBe(true);
    expect((await change(skyr, { action: "remaining", unit: "ks", value: 30 })).isError).toBe(true);
    await change(skyr, { action: "gone" });
    expect(await get(skyr)).toMatchObject({ status: "gone", remainingEstimate: 0 });
    expect((await read()).items).toHaveLength(2);
    const history = await read("?history=1&query=skyr");
    expect(history.items).toEqual([{ dbId: "RH345678", name: skyr.name, deliveries: 1, lastDate: date }]);
    expect((await api<Today>("GET", "/v1/today")).json.meals).toHaveLength(0);
    expect((await imported({ ...delivery, items: [yogurt] })).json).toMatchObject({ changed: 2, lines: 1 });
  });
  it("recomputes exact SKU consumption after an edit, avoiding restaurant meals, leftovers and pre-delivery consumption", async () => {
    await imported();
    const food = {
      name: "Skyr jahoda",
      dbId: "RH345678",
      portion: "1 ks",
      kcal: 105,
      low: 105,
      high: 105,
      p: 12,
      c: 13,
      f: 0.4,
      fiber: 0,
    };
    fakeModels.openai.setResponses([
      call("log_meal", { title: "Ráno", confidence: "high", items: [food], at: "2026-12-21T11:30:00+01:00" }),
      call("log_meal", { title: "Doma", confidence: "high", items: [food, { ...food, tag: "leftover" }, { ...food, dbId: "DM01" }] }),
      reply("Zapsáno."),
    ]);
    await api("POST", "/v1/inputs", textInput("Ráno jeden skyr a další teď."));
    await drain();
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 1170 });
    const meal = (await api<Today>("GET", "/v1/today")).json.meals.find((x) => x.title === "Doma")!;
    expect((await api("PATCH", "/v1/meals/" + meal.id, { eatenFraction: 0.5 })).status).toBe(200);
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 1235 });
    await change(skyr, { action: "remaining", value: 3, unit: "ks" });
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 390 });
    setNow(date + "T15:00:00+01:00");
    fakeModels.openai.setResponses([
      call("log_meal", { title: "Ještě kus", confidence: "high", items: [{ ...food, portion: "130 g" }] }),
      reply("OK"),
    ]);
    await api("POST", "/v1/inputs", textInput("Ještě 130 g skyru."));
    await drain();
    expect(await get(skyr)).toMatchObject({ remainingEstimate: 260 });
  });
  it("recognises older dairy logs only for a unique matching product, not another flavour, and flags peeled produce", async () => {
    const strawberry = { ...skyr, name: "Test Můj Skyr 0 % jahoda" };
    const vanilla = { ...skyr, sku: 345679, name: "Test Můj Skyr 0 % vanilka" };
    const milk: Purchase = { sku: 123450, name: "Test Bio čerstvé mléko plnotučné 4 %", units: 2, unit: "ml", amount: 2000 };
    const banana: Purchase = { sku: 123460, name: "Banán 1 ks", units: 5, amount: 710, unit: "g", weighed: true };
    await imported({ ...delivery, items: [strawberry, vanilla, milk, banana] });
    const food = (name: string, portion: string) => ({
      name,
      portion,
      kcal: 105,
      low: 105,
      high: 105,
      p: 12,
      c: 13,
      f: 0.4,
      fiber: 0,
    });
    fakeModels.openai.setResponses([
      call("log_meal", {
        title: "Svačina",
        confidence: "high",
        items: [
          food("Test Můj Skyr jahoda", "130 g"),
          food("Test BIO čerstvé mléko 4 %", "325 ml"),
          food("Test BIO čerstvé mléko 3,9 %", "200 ml"),
          food("Skyr", "130 g"),
          food("Banán", "77 g bez slupky"),
        ],
      }),
      reply("OK"),
    ]);
    await api("POST", "/v1/inputs", textInput("Moje svačina."));
    await drain();
    expect(await get(strawberry)).toMatchObject({ remainingEstimate: 1170, remainingPieces: 9, matchedByName: true });
    expect(await get(vanilla)).toMatchObject({ remainingEstimate: 1300, remainingPieces: 10 });
    expect(await get(milk)).toMatchObject({ remainingEstimate: 1675 });
    expect(await get(banana)).toMatchObject({ remainingEstimate: null, status: "check" });
  });
});

describe("Home recipes", () => {
  const mince: Purchase = { sku: 456789, name: "Test Hovězí mleté podíl tuku 10%", units: 1, amount: 582, unit: "g", weighed: true };
  const jasmine: Purchase = { sku: 567890, name: "Test Rýže jasmínová", units: 1, amount: 1000, unit: "g" };
  const dish = (portion: string) => ({ title: "Pad kra pao", confidence: "mid",
    items: [{ name: "Pad kra pao", dbId: "DM08", kcal: 727, low: 600, high: 900, p: 44, c: 75, f: 25, fiber: 4, portion }] });
  it("take their raw ingredients out of the fridge, also the day after the delivery advice expires", async () => {
    await imported({ ...delivery, items: [mince, jasmine, chicken] });
    fakeModels.openai.setResponses([call("log_meal", dish("celá porce bez vejce")), reply("Zapsáno.")]);
    await api("POST", "/v1/inputs", textInput("pad kra pao"));
    await drain();
    expect(await get(mince)).toMatchObject({ remainingEstimate: 407, matchedByName: true });
    expect(await get(jasmine)).toMatchObject({ remainingEstimate: 925 });
    expect(await get(chicken)).toMatchObject({ remainingEstimate: 550 });
    setNow("2026-12-23T00:52:00+01:00");
    fakeModels.openai.setResponses([call("log_meal", dish("2 porce")), reply("Zapsáno.")]);
    await api("POST", "/v1/inputs", textInput("dvakrát pad kra pao"));
    await drain();
    expect(await get(mince)).toMatchObject({ remainingEstimate: 57, status: "check" });
    expect(await get(jasmine)).toMatchObject({ remainingEstimate: 775 });
  });
});
