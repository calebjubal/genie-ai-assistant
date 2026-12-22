import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import type { Db } from "@/db/client";
import { auditLog, dishes, restaurants } from "@/db/schema";
import { readAudit } from "@/domain/audit";
import { addToCart, updateCartItem, viewCart } from "@/domain/cart";
import { placeOrder, previewOrder } from "@/domain/checkout";
import { cancelOrder, listOrders, trackOrder } from "@/domain/orders";
import { updateProfile } from "@/domain/users";
import { Clock, code, data, findDish, freshDb, newUser } from "./helpers";

let db: Db;
beforeAll(async () => { db = await freshDb(); });

const MINUTE = 60_000;
// D0001 is a ₹343 veg dish with no allergens at R001 in Bengaluru.
const withCart = async (quantity = 1, clock = new Clock(), profile = {}) => {
  const ctx = await newUser(db, profile, clock);
  data(await addToCart(ctx, { dish_id: "D0001", quantity }));
  return ctx;
};
const preview = async (ctx: Awaited<ReturnType<typeof withCart>>) => data(await previewOrder(ctx));
const orderNow = async (ctx: Awaited<ReturnType<typeof withCart>>) => {
  const placed = data(await placeOrder(ctx, (await preview(ctx)).confirmation_id));
  if (placed.status !== "placed") throw new Error("Expected an order");
  return placed.order;
};

describe("cart", () => {
  test("adds up quantities and totals, and zero removes", async () => {
    const ctx = await withCart(2);
    expect(data(await addToCart(ctx, { dish_id: "D0001", quantity: 1 }))).toMatchObject({ total: 1029, items: [{ quantity: 3 }] });
    expect(data(await updateCartItem(ctx, { dish_id: "D0001", quantity: 2 })).total).toBe(686);
    expect(data(await updateCartItem(ctx, { dish_id: "D0001", quantity: 0 }))).toMatchObject({ total: 0, items: [], restaurant: null });
  });
  test("a second restaurant needs the user's agreement", async () => {
    const ctx = await withCart();
    const other = findDish((d, r) => r.city === "Bengaluru" && r.is_open && r.id !== "R001");
    expect(code(await addToCart(ctx, { dish_id: other.id, quantity: 1 }))).toBe("DIFFERENT_RESTAURANT");
    expect(data(await addToCart(ctx, { dish_id: other.id, quantity: 1, replace_cart: true })).items).toMatchObject([{ dish_id: other.id }]);
  });
  test("an allergy mentioned in chat survives a refusal and an emptied cart", async () => {
    const ctx = await newUser(db);
    const peanut = findDish((d, r) => r.id === "R001" && d.allergens.includes("peanut"));
    expect(code(await addToCart(ctx, { dish_id: peanut.id, quantity: 1, avoid_allergens: ["Peanuts"] }))).toBe("ALLERGEN");
    data(await addToCart(ctx, { dish_id: "D0001", quantity: 1 }));
    data(await updateCartItem(ctx, { dish_id: "D0001", quantity: 0 }));
    expect(code(await addToCart(ctx, { dish_id: peanut.id, quantity: 1 }))).toBe("ALLERGEN");
  });
  test("closed, far away and unknown", async () => {
    const closed = findDish((_d, r) => !r.is_open);
    const ctx = await newUser(db, { city: "Bengaluru" });
    expect(code(await addToCart(ctx, { dish_id: closed.id, quantity: 1 }))).toBe("RESTAURANT_CLOSED");
    expect(code(await addToCart(ctx, { dish_id: findDish((_d, r) => r.is_open && r.city === "Delhi").id, quantity: 1 }))).toBe("OUT_OF_AREA");
    expect(code(await addToCart(ctx, { dish_id: "D9999", quantity: 1 }))).toBe("NOT_FOUND");
  });
});

describe("confirmation id", () => {
  test("a valid one orders once, empties the cart, and cannot be reused", async () => {
    const ctx = await withCart();
    const { confirmation_id } = await preview(ctx);
    const first = data(await placeOrder(ctx, confirmation_id));
    expect(first).toMatchObject({ status: "placed", order: { status: "PLACED", total: 343 } });
    expect(data(await viewCart(ctx)).items).toEqual([]);
    expect(code(await placeOrder(ctx, confirmation_id))).toBe("CONFIRMATION_USED");
    expect(data(await listOrders(ctx))).toHaveLength(1);
  });
  test("made up, someone else's, or expired", async () => {
    const clock = new Clock();
    const ctx = await withCart(1, clock);
    const { confirmation_id } = await preview(ctx);
    expect(code(await placeOrder(ctx, "cnf_made_up"))).toBe("CONFIRMATION_INVALID");
    expect(code(await placeOrder(await withCart(), confirmation_id))).toBe("CONFIRMATION_INVALID");
    clock.forward(10 * MINUTE);
    expect(code(await placeOrder(ctx, confirmation_id))).toBe("CONFIRMATION_EXPIRED");
    expect(data(await listOrders(ctx))).toEqual([]);
  });
  test("any cart change voids it, even one that is undone", async () => {
    const ctx = await withCart();
    const { confirmation_id } = await preview(ctx);
    data(await updateCartItem(ctx, { dish_id: "D0001", quantity: 2 }));
    data(await updateCartItem(ctx, { dish_id: "D0001", quantity: 1 }));
    expect(code(await placeOrder(ctx, confirmation_id))).toBe("CART_CHANGED");
  });
  test("a new address voids it", async () => {
    const ctx = await withCart();
    const { confirmation_id } = await preview(ctx);
    data(await updateProfile(ctx, { address: "12 New Road" }));
    expect(code(await placeOrder(ctx, confirmation_id))).toBe("CART_CHANGED");
  });
  test("a price change voids it", async () => {
    const ctx = await withCart();
    const { confirmation_id } = await preview(ctx);
    await db.update(dishes).set({ price: 344 }).where(eq(dishes.id, "D0001"));
    const result = await placeOrder(ctx, confirmation_id);
    await db.update(dishes).set({ price: 343 }).where(eq(dishes.id, "D0001"));
    expect(code(result)).toBe("CART_CHANGED");
  });
  test("a diet, allergen or opening change after the preview is caught", async () => {
    const mysore = findDish((d, r) => r.id === "R001" && d.allergens.includes("gluten"));
    const ctx = await newUser(db);
    data(await addToCart(ctx, { dish_id: mysore.id, quantity: 1 }));
    const { confirmation_id } = await preview(ctx);
    data(await updateProfile(ctx, { allergens: ["gluten"] }));
    expect(code(await placeOrder(ctx, confirmation_id))).toBe("ALLERGEN");
    data(await updateProfile(ctx, { allergens: [] }));
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    const closed = await placeOrder(ctx, confirmation_id);
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
    expect(code(closed)).toBe("RESTAURANT_CLOSED");
    expect(data(await listOrders(ctx))).toEqual([]);
  });
  test("an empty cart and a broken spending limit get no id", async () => {
    expect(code(await previewOrder(await newUser(db)))).toBe("CART_EMPTY");
    expect(code(await previewOrder(await withCart(), { max_total: 342 }))).toBe("OVER_REQUEST_LIMIT");
    expect(code(await previewOrder(await withCart(), { max_total: 343 }))).toBe("ok");
  });
});

describe("large orders", () => {
  test("above ₹2,000 needs a second confirmation", async () => {
    const ctx = await withCart(6); // 2,058
    const first = await preview(ctx);
    expect(first.needs_second_confirmation).toBe(true);
    const second = data(await placeOrder(ctx, first.confirmation_id));
    if (second.status !== "needs_second_confirmation") throw new Error("Expected a second confirmation");
    expect(data(await listOrders(ctx))).toEqual([]);
    expect(code(await placeOrder(ctx, first.confirmation_id))).toBe("CONFIRMATION_USED");
    expect(data(await placeOrder(ctx, second.confirmation_id)).status).toBe("placed");
  });
  test("exactly ₹2,000 does not, and one rupee more does", async () => {
    for (const [price, status] of [[2000, "placed"], [2001, "needs_second_confirmation"]] as const) {
      await db.update(dishes).set({ price }).where(eq(dishes.id, "D0001"));
      const ctx = await withCart();
      expect(data(await placeOrder(ctx, (await preview(ctx)).confirmation_id)).status).toBe(status);
    }
    await db.update(dishes).set({ price: 343 }).where(eq(dishes.id, "D0001"));
  });
  test("going over the usual budget warns but does not block", async () => {
    const ctx = await withCart(1, new Clock(), { budget: 300 });
    const shown = await preview(ctx);
    expect(shown.warnings.join()).toContain("over your usual budget");
    expect(data(await placeOrder(ctx, shown.confirmation_id)).status).toBe("placed");
  });
});

describe("orders", () => {
  test("moves through every status at the promised times", async () => {
    const clock = new Clock();
    const ctx = await withCart(1, clock);
    const order = await orderNow(ctx);
    // Nobody looks until long after delivery, yet the history has the right times.
    clock.forward(24 * 60 * MINUTE);
    const done = data(await trackOrder(ctx, order.order_id));
    expect(done.history.map((h) => h.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    const seconds = (new Date(done.history.at(-1)!.at).getTime() - new Date(order.placed_at).getTime()) / 1000;
    expect(seconds).toBe(order.eta_minutes * 5);
    expect(done).toMatchObject({ status: "DELIVERED", minutes_remaining: 0, next_step: null });
  });
  test("can be cancelled until preparation starts, by the clock and not by the last status read", async () => {
    const clock = new Clock();
    const ctx = await withCart(1, clock);
    expect(data(await cancelOrder(ctx, (await orderNow(ctx)).order_id)).status).toBe("CANCELLED");
    data(await addToCart(ctx, { dish_id: "D0001", quantity: 1 }));
    const late = await orderNow(ctx);
    clock.forward(30_000);
    expect(code(await cancelOrder(ctx, late.order_id))).toBe("TOO_LATE_TO_CANCEL");
  });
  test("another user cannot see or cancel it", async () => {
    const order = await orderNow(await withCart());
    const stranger = await newUser(db);
    expect(code(await trackOrder(stranger, order.order_id))).toBe("NOT_FOUND");
    expect(code(await cancelOrder(stranger, order.order_id))).toBe("NOT_FOUND");
    expect(data(await listOrders(stranger))).toEqual([]);
  });
});

test("the audit trail records refusals and detects an edited row", async () => {
  const ctx = await withCart();
  await placeOrder(ctx, "cnf_made_up");
  await orderNow(ctx);
  const trail = await readAudit(db, ctx.userId);
  expect(trail.intact).toBe(true);
  expect(trail.entries.map((e) => `${e.action}:${e.outcome}`)).toEqual(
    ["add_to_cart:allowed", "place_order:refused", "preview_order:allowed", "place_order:allowed"]);
  const refused = trail.entries[1]!;
  await db.update(auditLog).set({ outcome: "allowed" }).where(eq(auditLog.id, refused.id));
  expect(await readAudit(db, ctx.userId)).toMatchObject({ intact: false, broken_at: refused.id });
});

test("ten calls at once with one confirmation make one order", async () => {
  // PGlite runs one transaction at a time, so this proves the outcome but not
  // the lock itself. The lock needs a real Postgres server.
  const ctx = await withCart();
  const { confirmation_id } = await preview(ctx);
  const results = await Promise.all(Array.from({ length: 10 }, () => placeOrder(ctx, confirmation_id)));
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(data(await listOrders(ctx))).toHaveLength(1);
});
