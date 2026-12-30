import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { Meal, ThreadPage } from "../../spec/api";
import { TARGETS } from "../../spec/game";
import type { StoredMeal } from "../src/gamelogic";
import { putEntry, putMeal } from "../src/store";
import { dayTotals, mealReport, toMeal } from "../src/views";
import { allEvents, api, resetAll, stub } from "./helpers";

function breakfast(): StoredMeal {
  const item = {
    id: "a", name: "Kaše", portion: "200 g", kcal: 300, range: { low: 260, high: 340 },
    p: 12, c: 40, f: 10, fiber: 6,
  };
  return {
    id: "m", title: "Snídaně", at: Date.UTC(2026, 0, 1, 10), dayKey: "2026-01-01",
    source: "text", confidence: "mid", chips: [], eatenFraction: 0.5,
    items: [item, { ...item, id: "b", tag: "leftover" }],
    drivers: [{ id: "d", label: "Med", options: [
      { id: "o", label: "Bez medu", kcalDelta: -40, carbsDelta: -10, selected: true },
    ] }],
  };
}

it("rebuilds the card from the same corrected meal as the detail, preserving item fiber and portions", () => {
  const meal = breakfast();
  const report = mealReport(meal, dayTotals([meal, meal]), TARGETS);
  expect(report.title).toBe(meal.title);
  expect(report.items).toEqual(meal.items);
  expect(report.items).toEqual(toMeal(meal).items);
  expect(report.eaten).toEqual({ fraction: 0.5, totals: toMeal(meal).totals });
  expect(report.eaten?.totals).toMatchObject({ kcal: 130, p: 6, c: 15, f: 5, fiber: 3 });
  expect(report.dayTotals.kcal).toBe(260);
});

it("hydrates legacy cards and replaces them in the stream after editing a portion", async () => {
  await resetAll();
  const meal = breakfast();
  await runInDurableObject(stub(), (_instance, state) => {
    const sql = state.storage.sql;
    putMeal(sql, meal, meal.at);
    const report = structuredClone(mealReport(meal, dayTotals([meal]), TARGETS));
    delete report.eaten;
    delete report.items[0].fiber;
    putEntry(sql, {
      id: "rep_old", type: "report", seq: 0, at: "2026-01-01T11:00:00+01:00", replyTo: "u", report,
    }, meal.at);
  });
  const history = (await api<ThreadPage>("GET", "/v1/thread")).json;
  expect(history.entries[0]).toMatchObject({
    id: "rep_old", report: { items: meal.items, eaten: { fraction: 0.5, totals: { kcal: 130 } } },
  });
  const patched = await api<Meal>("PATCH", `/v1/meals/${meal.id}`, { eatenFraction: 0.25 });
  expect(patched.status).toBe(200);
  const edit = (await allEvents(history.last)).find(event => event.type === "entry");
  expect(edit).toMatchObject({
    entry: { id: "rep_old", seq: history.entries[0].seq, report: {
      items: meal.items, eaten: { fraction: 0.25, totals: patched.json.totals },
    } },
  });
});

it("switches the sauce on the original card, counts it once and restores the first option", async () => {
  await resetAll();
  const meal = breakfast();
  meal.eatenFraction = 1;
  meal.title = "Burger, nuggetky a omáčka";
  meal.items = [{ ...meal.items[0], kcal:751, p:40, c:60, f:38, fiber:3, range:{low:680, high:872} }];
  meal.drivers = [{id:"sauce",label:"omáčka",options:[
    { id:"bbq", label:"Sladkokyselá / BBQ", selected:true, kcalDelta:0 },
    { id:"mayo", label:"Majonézová / česneková", selected:false, kcalDelta:70, carbsDelta:-8, fatDelta:11 },
  ]}];
  meal.chips = [{label:"Majonézová omáčka", driverId:"sauce", optionId:"mayo"}];
  await runInDurableObject(stub(), (_instance, state) => {
    putMeal(state.storage.sql, meal, meal.at);
    putEntry(state.storage.sql, { id:"card", seq:0, type:"report", at:"2026-01-01T11:00:00+01:00",replyTo:"u",
      report:mealReport(meal, dayTotals([meal]), TARGETS) },meal.at);
  });
  const read = async () => {
    const card = (await api<ThreadPage>("GET","/v1/thread")).json.entries[0];
    if (card.type !== "report" || card.report.kind !== "meal") throw Error("missing meal card");
    const chip = card.report.chips[0];
    if (chip.action.type !== "patchMeal") throw Error("missing correction");
    return { label:chip.label, patch:chip.action.patch, kcal:card.report.dayTotals.kcal };
  };
  const initial = await read();
  for (let i=0;i<2;i++) {
    const corrected = await api<Meal>("PATCH","/v1/meals/m",initial.patch);
    expect(corrected.json.totals).toMatchObject({kcal:821,c:52,f:49});
  }
  const corrected = await read();
  expect(corrected.kcal).toBe(821);
  expect(corrected.label).toContain("Vrátit");
  await api("PATCH","/v1/meals/m",corrected.patch);
  expect(await read()).toEqual(initial);
});
