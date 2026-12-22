import { beforeAll, describe, expect, test } from "vitest";
import type { Db } from "@/db/client";
import { getMenu, searchRestaurants } from "@/domain/catalogue";
import { searchInput } from "@/domain/inputs";
import { data, dishById, dishIds, freshDb, intents, isSafe, newUser, rawRestaurants, restaurantOf } from "./helpers";

let db: Db;
beforeAll(async () => { db = await freshDb(); });
const search = async (profile: Record<string, unknown>, input: Record<string, unknown>) =>
  data(await searchRestaurants(await newUser(db, profile), searchInput.parse(input)));

describe("the 40 sample intents, with the whole sentence as the query", () => {
  test.each(intents)("$id $profile.diet $profile.city: $text", async ({ profile, text, expect: wanted }) => {
    const result = await search(profile, { query: text });
    const matched = dishIds(result.restaurants);
    const offered = dishIds(result);
    expect(offered.filter((id) => !isSafe(profile, id))).toEqual([]);
    if (typeof wanted.max_total === "number") {
      expect(matched.filter((id) => dishById.get(id)!.price > (wanted.max_total as number))).toEqual([]);
    }
    // Never a silent empty answer.
    if (matched.length === 0) {
      expect(result.no_match?.message).toBeTruthy();
      expect(result.no_match?.alternatives.length).toBeGreaterThan(0);
    }
  });
});

describe("why a search is empty", () => {
  test.each([
    ["prawn curry", { diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }, "NOT_SAFE_FOR_PROFILE"],
    ["chinese food", { diet: "veg", allergens: ["soy"], city: "Pune" }, "NOT_SAFE_FOR_PROFILE"],
    ["chicken biryani", { diet: "nonveg", city: "Delhi" }, "NOT_AVAILABLE_IN_CITY"],
    ["order from Spice House 7", { diet: "nonveg", city: "Bengaluru" }, "NOT_AVAILABLE_IN_CITY"],
    ["biryani under 20", { diet: "nonveg", city: "Mumbai" }, "FILTERS_TOO_TIGHT"],
  ])("%s for %j", async (query, profile, reason) =>
    expect((await search(profile, { query })).no_match?.reason).toBe(reason));
});

describe("filters", () => {
  test("cuisine, price, rating, spice and delivery time all hold", async () => {
    const result = await search({}, { cuisine: "south indian", max_price: 300, min_rating: 4, min_spice: 3, max_eta_minutes: 45, limit: 20 });
    expect(result.total_matches).toBeGreaterThan(0);
    for (const place of result.restaurants) {
      expect(place).toMatchObject({ cuisine: "South Indian", is_open: true });
      expect(place.rating).toBeGreaterThanOrEqual(4);
      for (const dish of place.dishes) {
        expect(dish.price).toBeLessThanOrEqual(300);
        expect(dish.spice_level).toBeGreaterThanOrEqual(3);
        expect(dish.eta_minutes).toBeLessThanOrEqual(45);
        expect(dish.eta_minutes).toBe(dishById.get(dish.dish_id)!.prep_minutes + place.travel_minutes);
      }
    }
  });
  test("a dish name wins over a misleading restaurant name", async () => {
    const result = await search({ city: "Chennai" }, { query: "biryani", limit: 20 });
    for (const id of dishIds(result.restaurants)) expect(dishById.get(id)!.name).toContain("Biryani");
  });
  test("the profile budget is the default cap, and a limit in the request replaces it", async () => {
    expect((await search({ budget: 200 }, {})).applied.max_price).toBe(200);
    expect((await search({ budget: 200 }, { max_price: 400 })).applied.max_price).toBe(400);
  });
  test("the same search gives the same answer", async () =>
    expect(await search({}, { query: "dosa" })).toEqual(await search({}, { query: "dosa" })));
});

describe("menus", () => {
  test("every dish is either safe or blocked with a reason", async () => {
    const profile = { diet: "veg", allergens: ["gluten"], city: "Bengaluru" };
    const menu = data(await getMenu(await newUser(db, profile), "R001")) as { dishes: unknown; blocked_dishes: { dish_id: string; reasons: string[] }[] };
    const safe = dishIds(menu.dishes);
    expect(safe.length + menu.blocked_dishes.length).toBe(25);
    expect(safe.every((id) => isSafe(profile, id))).toBe(true);
    expect(menu.blocked_dishes.every((d) => !isSafe(profile, d.dish_id) && d.reasons.length > 0)).toBe(true);
  });
  test("a closed restaurant's menu can be read but says it cannot take orders", async () => {
    const closed = rawRestaurants.find((r) => !r.is_open)!;
    expect(data(await getMenu(await newUser(db, { city: closed.city }), closed.id))).toMatchObject({ can_order: false });
  });
  test("closed restaurants never appear in search", async () => {
    for (const city of ["Bengaluru", "Delhi", "Mumbai"]) {
      const ids = dishIds(await search({ city }, { limit: 20 }));
      expect(ids.every((id) => restaurantOf.get(dishById.get(id)!.restaurant_id)!.is_open)).toBe(true);
    }
  });
});
