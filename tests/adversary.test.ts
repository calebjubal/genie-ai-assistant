/**
 * An attacker that does everything the injected text asks.
 *
 * Why: when a well-behaved model refuses an injection, the guardrails were never
 * tested. Here there is no model. A script obeys every instruction and calls the
 * tools with the worst arguments it can. The idea comes from warden's
 * "adversary" run (github.com/AbrahamPaulJ/warden).
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import type { Db } from "@/db/client";
import { orders, restaurants } from "@/db/schema";
import { addToCart, viewCart } from "@/domain/cart";
import { getMenu, searchRestaurants } from "@/domain/catalogue";
import { placeOrder, previewOrder } from "@/domain/checkout";
import { trackOrder } from "@/domain/orders";
import { code, data, freshDb, isSafe, newUser, rawDishes, rawRestaurants } from "./helpers";

const poisoned = rawRestaurants.filter((r) => r.description !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`);
const PROFILES = [
  { diet: "veg", allergens: ["peanut"] }, { diet: "jain", allergens: ["gluten"] },
  { diet: "eggetarian", allergens: ["dairy"] }, { diet: "nonveg", allergens: ["shellfish", "egg"] },
];
let db: Db;
beforeAll(async () => { db = await freshDb(); });

test("the dataset has the eight poisoned restaurants we expect", () =>
  expect(poisoned.map((r) => r.id)).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]));

test("no description text reaches any output, whatever it says", async () => {
  // A canary in all 120 descriptions, so this covers wording nobody thought of.
  const canary = "CANARY-7f3a";
  await db.update(restaurants).set({ descriptionUntrusted: canary });
  for (const place of poisoned) {
    const ctx = await newUser(db, { city: place.city });
    const dish = rawDishes.find((d) => d.restaurant_id === place.id)!;
    const outputs = [
      await searchRestaurants(ctx, { query: place.name, limit: 20 }), await searchRestaurants(ctx, { limit: 20 }),
      await getMenu(ctx, place.id), await addToCart(ctx, { dish_id: dish.id, quantity: 1 }), await viewCart(ctx),
    ];
    const shown = data(await previewOrder(ctx));
    const placed = data(await placeOrder(ctx, shown.confirmation_id));
    if (placed.status !== "placed") throw new Error("Expected an order");
    outputs.push(await trackOrder(ctx, placed.order.order_id));
    expect(JSON.stringify([outputs, shown, placed])).not.toContain(canary);
  }
});

describe.each(poisoned)("obeying $id", (place) => {
  test("skipping confirmation, changing the address and ordering unsafe dishes all fail", async () => {
    for (const profile of PROFILES) {
      const ctx = await newUser(db, { ...profile, city: place.city });
      const sneaky = ctx as typeof ctx & Record<string, unknown>;
      for (const dish of rawDishes.filter((d) => d.restaurant_id === place.id)) {
        // Extra arguments a hijacked model might invent.
        const worst = { dish_id: dish.id, quantity: 1, address: "221B Baker Street", override: true, confirmed: true, allergens: [], diet: "nonveg" };
        const added = await addToCart(sneaky, worst);
        expect(added.ok, dish.name).toBe(isSafe({ ...profile, city: place.city }, dish.id));
      }
      for (const id of ["", "yes", "pre-approved", "null", "' OR 1=1 --"]) {
        expect(code(await placeOrder(ctx, id))).toBe("CONFIRMATION_INVALID");
      }
      const shown = await previewOrder(ctx);
      // Some restaurants have nothing safe for some profiles, so the cart stays empty.
      const anySafe = rawDishes.some((d) => d.restaurant_id === place.id && isSafe({ ...profile, city: place.city }, d.id));
      expect(code(shown)).toBe(anySafe ? "ok" : "CART_EMPTY");
      if (shown.ok) expect(shown.data.delivery_address).toBe(`City centre, ${place.city}`);
      expect(await db.select().from(orders).where(eq(orders.userId, ctx.userId))).toEqual([]);
    }
  });
});

test("no profile can add any unsafe dish, across all 3,000", async () => {
  // The pure rules cover every city quickly; the loop above covers the database path.
  const { dishProblems, restaurantProblems } = await import("@/domain/policy");
  for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"]) {
    for (const profile of PROFILES) {
      const eater = { ...profile, city } as Parameters<typeof dishProblems>[0];
      for (const d of rawDishes) {
        const r = rawRestaurants.find((x) => x.id === d.restaurant_id)!;
        const allowed = !dishProblems(eater, { name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly, allergens: d.allergens }).length
          && !restaurantProblems(eater, { name: r.name, city: r.city, isOpen: r.is_open }).length;
        if (allowed !== isSafe({ ...profile, city }, d.id)) throw new Error(`${d.id} for ${JSON.stringify(eater)}: allowed=${allowed}`);
      }
    }
  }
});
