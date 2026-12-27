import { describe, expect, it } from "vitest";
import { namedDishes } from "@/genie/dishes";
import type { GenieMessage } from "@/genie/types";

const dish = (dish_id: string, name: string, price = 272) => ({
  dish_id,
  name,
  price,
  veg_type: "veg",
  spice_level: 2,
  rating: 4.6,
  eta_minutes: 17,
  allergens: [],
});
const place = (restaurant_id: string, name: string, dishes: unknown[]) => ({ restaurant_id, name, dishes });
const call = (toolName: string, output: unknown) => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: toolName,
  state: "output-available",
  input: {},
  output,
});
const answer = (text: string, ...calls: unknown[]) =>
  ({ parts: [...calls, { type: "text", text }] }) as unknown as GenieMessage;
const ids = (message: GenieMessage) => namedDishes([message]).map(({ dish_id }) => dish_id);

const search = call("search_restaurants", {
  restaurants: [
    place("R1", "Sweet Corner 85", [
      dish("D1", "Masala Dosa"),
      dish("D2", "Mysore Masala Dosa"),
      dish("D3", "Medu Vada"),
    ]),
    place("R2", "Chaat Hub 1", [dish("D4", "Masala Dosa")]),
  ],
});

describe("the dishes shown as cards", () => {
  it("are those the answer names, in its order", () =>
    expect(ids(answer("Medu Vada or Mysore Masala Dosa from Sweet Corner 85?", search))).toEqual(["D3", "D2"]));
  it("do not include a dish whose name is only part of another", () =>
    expect(ids(answer("Try the Mysore Masala Dosa.", search))).toEqual(["D2"]));
  it("come from the restaurant the answer names", () =>
    expect(ids(answer("Masala Dosa from Chaat Hub 1?", search))).toEqual(["D4"]));
  it("take the place next to the dish, when every place named sells it", () => {
    const sweets = call("search_restaurants", {
      restaurants: [
        place("R1", "Biryani Express 31", [
          dish("A1", "Rasmalai (Large)", 124),
          dish("A2", "Fruit Custard (Regular)", 156),
        ]),
        place("R2", "Desi Cafe 55", [dish("B1", "Fruit Custard", 100)]),
        place("R3", "Dosa Junction 7", [dish("C1", "Fruit Custard", 148), dish("C2", "Gulab Jamun (Regular)", 148)]),
      ],
    });
    expect(
      ids(
        answer(
          "Rasmalai (Large) for ₹124 from Biryani Express 31, Fruit Custard for ₹100 from Desi Cafe 55, and Gulab " +
            "Jamun (Regular) for ₹148 from Dosa Junction 7.",
          sweets,
        ),
      ),
    ).toEqual(["A1", "B1", "C2"]);
  });
  it("show both places when the answer offers one dish from two", () =>
    expect(ids(answer("Masala Dosa from Sweet Corner 85 or Chaat Hub 1?", search))).toEqual(["D1", "D4"]));
  it("show a dish once when it is mentioned again", () =>
    expect(ids(answer("Masala Dosa from Chaat Hub 1? The Masala Dosa is quick.", search))).toEqual(["D4"]));
  it("are found when the answer leaves out the size, and the price says which size", () => {
    const sizes = call("get_menu", {
      restaurant: { restaurant_id: "R4", name: "Curry Co" },
      dishes: [dish("D5", "Kadai Paneer (Regular)", 210), dish("D6", "Kadai Paneer (Large)", 1290)],
    });
    expect(ids(answer("Kadai Paneer for ₹210?", sizes))).toEqual(["D5"]);
    expect(ids(answer("Kadai Paneer for ₹1,290?", sizes))).toEqual(["D6"]);
    expect(ids(answer("Kadai Paneer (Large)?", sizes))).toEqual(["D6"]);
  });
  it("carry the tool's price, even when the model writes another", () =>
    expect(namedDishes([answer("Medu Vada for ₹99", search)])[0]!.price).toBe(272));
  it("never include a dish that no tool returned", () =>
    expect(ids(answer("Try the Veg Biryani.", search))).toEqual([]));
  it("include the safe alternatives when nothing matched", () => {
    const none = call("search_restaurants", {
      restaurants: [],
      no_match: {
        alternatives: [{ ...dish("D9", "Rasmalai"), restaurant: { restaurant_id: "R3", name: "Kulfi Point" } }],
      },
    });
    expect(namedDishes([answer("No biryani here. Rasmalai instead?", none)])[0]).toMatchObject({
      dish_id: "D9",
      restaurant: { name: "Kulfi Point" },
    });
  });
  it("disappear once the cart has changed", () =>
    expect(ids(answer("Added Medu Vada.", search, call("add_to_cart", { items: [] })))).toEqual([]));
  it("can come from an earlier search", () =>
    expect(namedDishes([answer("", search), answer("Medu Vada?")])).toHaveLength(1));
  it("do not come from a search before the last order", () => {
    const placed = call("place_order", { status: "placed" });
    expect(namedDishes([answer("", search), answer("Placed.", placed), answer("Enjoy your Medu Vada!")])).toEqual([]);
  });
  it("survive a refused call", () =>
    expect(ids(answer("Medu Vada?", call("get_menu", { error: { code: "NOT_FOUND", message: "" } }), search))).toEqual([
      "D3",
    ]));
});
