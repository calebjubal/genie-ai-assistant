/** The cart: one per user, one restaurant at a time. */
import { and, asc, eq } from "drizzle-orm";
import { cartItems, carts, dishes, restaurants } from "@/db/schema";
import type { Db } from "@/db/client";
import { record } from "./audit";
import { loadUser, withUserLock, type Ctx, type Tx } from "./context";
import { orderEta, travelMinutes } from "./eta";
import { dishProblems, MAX_QUANTITY, restaurantProblems, rupees, type Eater } from "./policy";
import { normaliseAllergens, unverifiedAllergens } from "./profile";
import { ok, refuse, type Result } from "./result";

export async function loadCart(db: Db | Tx, userId: string) {
  const user = await loadUser(db, userId);
  const [row] = await db.select().from(carts)
    .leftJoin(restaurants, eq(carts.restaurantId, restaurants.id)).where(eq(carts.userId, userId));
  if (!row) throw new Error("Every user has a cart row from sign-up");
  const lines = await db.select({ dish: dishes, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id)).where(eq(cartItems.userId, userId)).orderBy(asc(dishes.id));
  const restaurant = lines.length ? row.restaurants : null;
  const eater: Eater = {
    diet: user.diet, city: user.city,
    allergens: [...new Set([...user.allergens, ...row.carts.avoidAllergens])].sort(),
  };
  const total = lines.reduce((sum, line) => sum + line.dish.price * line.quantity, 0);
  const etaMinutes = restaurant ? orderEta(lines.map((l) => l.dish.prepMinutes), travelMinutes(restaurant, user)) : null;
  return { user, cart: row.carts, restaurant, lines, eater, total, etaMinutes };
}
export type LoadedCart = Awaited<ReturnType<typeof loadCart>>;

export function cartWarnings({ user, eater, total }: LoadedCart): string[] {
  const warnings: string[] = [];
  if (user.defaultBudget !== null && total > user.defaultBudget) {
    warnings.push(`The total of ${rupees(total)} is over your usual budget of ${rupees(user.defaultBudget)}.`);
  }
  const unverified = unverifiedAllergens(eater.allergens);
  if (unverified.length) {
    warnings.push(`Restaurants do not report ${unverified.join(", ")}, so we cannot confirm these dishes are free of it.`);
  }
  return warnings;
}

export function describeCart(loaded: LoadedCart) {
  const { restaurant, lines, eater, total, etaMinutes } = loaded;
  return {
    restaurant: restaurant && { restaurant_id: restaurant.id, name: restaurant.name },
    items: lines.map(({ dish, quantity }) => ({
      dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity,
      spice_level: dish.spiceLevel, veg_type: dish.vegType, allergens: dish.allergens,
      // Set when the profile changed after the dish was added.
      problem: dishProblems(eater, dish)[0]?.message ?? null,
    })),
    total,
    eta_minutes: etaMinutes,
    avoiding_allergens: [...eater.allergens],
    warnings: cartWarnings(loaded),
  };
}
export type CartView = ReturnType<typeof describeCart>;

export const viewCart = async (ctx: Ctx): Promise<Result<CartView>> =>
  ok(describeCart(await loadCart(ctx.db, ctx.userId)));

export async function touchCart(tx: Tx, loaded: LoadedCart, change: Partial<typeof carts.$inferInsert>) {
  await tx.update(carts).set({ ...change, version: loaded.cart.version + 1 }).where(eq(carts.userId, loaded.user.id));
}

export interface AddInput { dish_id: string; quantity: number; avoid_allergens?: string[]; replace_cart?: boolean }

export function addToCart(ctx: Ctx, input: AddInput): Promise<Result<CartView>> {
  return withUserLock(ctx, async (tx) => {
    const result = await add(tx, ctx, input);
    await record(tx, ctx, "add_to_cart", result, { ...input });
    return result;
  });
}

async function add(tx: Tx, ctx: Ctx, input: AddInput): Promise<Result<CartView>> {
  let loaded = await loadCart(tx, ctx.userId);

  // Why (M5): remembered first, even if the add is refused below. "No peanuts"
  // must keep applying to whatever the user picks next.
  const avoid = normaliseAllergens([...loaded.cart.avoidAllergens, ...(input.avoid_allergens ?? [])]);
  if (avoid.join() !== loaded.cart.avoidAllergens.join()) {
    await touchCart(tx, loaded, { avoidAllergens: avoid });
    loaded = await loadCart(tx, ctx.userId);
  }

  const [found] = await tx.select().from(dishes).innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(dishes.id, input.dish_id));
  if (!found) return refuse("NOT_FOUND", `There is no dish ${input.dish_id}.`, "Use a dish_id from search_restaurants or get_menu.");
  const { dishes: dish, restaurants: restaurant } = found;

  const [problem] = [...dishProblems(loaded.eater, dish), ...restaurantProblems(loaded.eater, restaurant)];
  if (problem) return refuse(problem.code, problem.message, "Offer a different dish. This rule cannot be overridden.");

  const otherRestaurant = loaded.restaurant !== null && loaded.restaurant.id !== restaurant.id;
  if (otherRestaurant && !input.replace_cart) {
    return refuse("DIFFERENT_RESTAURANT",
      `The cart already has dishes from ${loaded.restaurant!.name}. An order comes from one restaurant.`,
      "Ask the user whether to start a new cart, then call again with replace_cart: true.");
  }
  if (otherRestaurant) await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));

  const existing = otherRestaurant ? 0 : loaded.lines.find((l) => l.dish.id === dish.id)?.quantity ?? 0;
  const quantity = existing + input.quantity;
  if (quantity > MAX_QUANTITY) return refuse("QUANTITY_LIMIT", `The limit is ${MAX_QUANTITY} of one dish.`);

  await tx.insert(cartItems).values({ userId: ctx.userId, dishId: dish.id, quantity })
    .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity } });
  await touchCart(tx, loaded, { restaurantId: restaurant.id });
  return ok(describeCart(await loadCart(tx, ctx.userId)));
}

export interface UpdateInput { dish_id: string; quantity: number }

/** Sets a quantity. Zero removes the dish. */
export function updateCartItem(ctx: Ctx, input: UpdateInput): Promise<Result<CartView>> {
  return withUserLock(ctx, async (tx) => {
    const result = await update(tx, ctx, input);
    await record(tx, ctx, "update_cart_item", result, { ...input });
    return result;
  });
}

async function update(tx: Tx, ctx: Ctx, input: UpdateInput): Promise<Result<CartView>> {
  const loaded = await loadCart(tx, ctx.userId);
  const line = loaded.lines.find((l) => l.dish.id === input.dish_id);
  if (!line) return refuse("NOT_FOUND", `${input.dish_id} is not in the cart.`, "Call view_cart to see what is in it.");
  if (input.quantity > MAX_QUANTITY) return refuse("QUANTITY_LIMIT", `The limit is ${MAX_QUANTITY} of one dish.`);

  const where = and(eq(cartItems.userId, ctx.userId), eq(cartItems.dishId, input.dish_id));
  if (input.quantity === 0) {
    await tx.delete(cartItems).where(where);
    // Why: avoided allergens stay, even when this empties the cart. A swap is a
    // remove followed by an add, and "no peanuts" must survive the gap.
    await touchCart(tx, loaded, loaded.lines.length === 1 ? { restaurantId: null } : {});
  } else {
    // Why: removing is always allowed, but asking for more of a dish that has
    // become unsafe is not.
    const [problem] = dishProblems(loaded.eater, line.dish);
    if (problem) return refuse(problem.code, problem.message, "Remove it by setting the quantity to 0.");
    await tx.update(cartItems).set({ quantity: input.quantity }).where(where);
    await touchCart(tx, loaded, {});
  }
  return ok(describeCart(await loadCart(tx, ctx.userId)));
}

/** Starts over, including avoided allergens. Only the web app offers this, never a model. */
export function clearCart(ctx: Ctx): Promise<Result<CartView>> {
  return withUserLock(ctx, async (tx) => {
    const loaded = await loadCart(tx, ctx.userId);
    await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));
    await touchCart(tx, loaded, { restaurantId: null, avoidAllergens: [] });
    const result = ok(describeCart(await loadCart(tx, ctx.userId)));
    await record(tx, ctx, "clear_cart", result, {});
    return result;
  });
}
