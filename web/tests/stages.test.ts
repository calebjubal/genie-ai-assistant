/** What Genie tells about an order on its way: only what is new, and never something that has not happened. */
import { existsSync } from "node:fs";
import { describe, expect, it, test } from "vitest";
import { justPlaced, shownConfirmation } from "@/genie/consent";
import { instructionsFor } from "@/genie/prompt";
import type { Cart, GenieMessage, Order, Profile, Trip } from "@/genie/types";
import { LINES } from "@/ui/voice/aloud";
import { newer, stageOf, stillTrue, underWay, updateAloud } from "@/ui/voice/stages";

const at = (second: number) => new Date(second * 1000).toISOString();
const trip: Trip = {
  restaurant: { lat: 12.97, lng: 77.59 },
  home: { lat: 13.0, lng: 77.62 },
  rider_starts: { lat: 12.96, lng: 77.58 },
  assigned_at: at(40),
  picks_up_at: at(60),
  delivers_at: at(100),
  travel_minutes: 8,
  now: at(0),
};

describe("the stage of an order", () => {
  test.each([
    ["ACCEPTED", 10, "accepted"],
    ["PREPARING", 20, "preparing"],
    ["PREPARING", 45, "rider"],
    ["OUT_FOR_DELIVERY", 62, "onway"],
    ["OUT_FOR_DELIVERY", 98, "near"],
    ["DELIVERED", 101, "arrived"],
    ["CANCELLED", 50, null],
  ] as const)("%s after %i s is %s", (status, second, stage) =>
    expect(stageOf(status, trip, second * 1000)).toBe(stage),
  );

  it("says nothing about a rider without a trip", () => {
    expect(stageOf("PREPARING", null, 45_000)).toBe("preparing");
    expect(stageOf("OUT_FOR_DELIVERY", null, 98_000)).toBe("onway");
  });
  it("has arrived only when the API says so, whatever the clock says", () =>
    expect(stageOf("OUT_FOR_DELIVERY", trip, 500_000)).not.toBe("arrived"));
});

test("a stage is told once, and none that lies behind", () => {
  expect(newer("placed", "accepted")).toBe("accepted");
  expect(newer("accepted", "accepted")).toBeNull();
  expect(newer("near", "onway")).toBeNull();
  expect(newer("onway", null)).toBeNull();
});

test("two orders on their way are told apart, and finished ones are not followed", () => {
  const update = { id: "1", restaurant: "Dosa Co 25", stage: "arrived" } as const;
  expect(updateAloud(update, false)).toBe(LINES.arrived);
  expect(updateAloud(update, true)).toContain("Dosa Co 25");
  const orders = (["PREPARING", "DELIVERED", "CANCELLED", "PLACED"] as const).map((status) => ({ status }) as Order);
  expect(underWay(orders).map(({ status }) => status)).toEqual(["PREPARING", "PLACED"]);
});

test("news about an order that was cancelled meanwhile is not told", () => {
  const news = [
    { id: "1", restaurant: "Dosa Co 25", stage: "accepted" },
    { id: "2", restaurant: "Sweet Corner 85", stage: "rider" },
  ] as const;
  const orders = [
    { order_id: "1", status: "CANCELLED" },
    { order_id: "2", status: "PREPARING" },
  ] as Order[];
  expect(stillTrue([...news], orders).map(({ id }) => id)).toEqual(["2"]);
  // An order that the page has not read yet is new, not gone.
  expect(stillTrue([...news], [])).toHaveLength(2);
});

test("every sentence of the page is recorded", () => {
  for (const name of Object.keys(LINES))
    expect(existsSync(new URL(`../public/voice/${name}.mp3`, import.meta.url)), name).toBe(true);
});

describe("after an order", () => {
  const placed = (output: object) =>
    ({
      id: "1",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "place_order",
          toolCallId: "c",
          state: "output-available",
          input: {},
          output,
        },
        { type: "text", text: "Placed. Anything else?" },
      ],
    }) as unknown as GenieMessage;
  it("knows a placed order from a refused one and from one that needs a second yes", () => {
    expect(justPlaced([placed({ status: "placed", order: {} })])).toBe(true);
    expect(justPlaced([placed({ error: { code: "CART_CHANGED" } })])).toBe(false);
    expect(justPlaced([placed({ status: "needs_second_confirmation", confirmation_id: "cnf_2" })])).toBe(false);
  });
  it("takes a yes to 'anything else?' for no order", () =>
    expect(shownConfirmation([placed({ status: "placed", order: {} })])).toBeNull());
  it("asks for more once the order is placed, and lets a no be a no", () => {
    const told = (more: object) =>
      instructionsFor({
        profile: { allergens: [] } as unknown as Profile,
        cart: { items: [] } as unknown as Cart,
        orders: [],
        mayPlace: false,
        alreadyAsked: false,
        mustAsk: false,
        ...more,
      });
    expect(told({ mayPlace: true })).toContain("anything else");
    expect(told({ justPlaced: true })).toContain("wish them a good meal");
    expect(told({})).not.toContain("wish them a good meal");
  });
});
