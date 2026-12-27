/**
 * What a user usually orders (G2), worked out from their past orders. The page and Genie both
 * use it. It only remembers: whether a dish is still safe and on sale is checked by the API
 * when it is added, like for any other dish.
 */
import type { Order } from "./types";

export type Usual = {
  restaurant: string;
  items: { dish_id: string; name: string; quantity: number }[];
  times_ordered: number;
};

/**
 * One for each restaurant, because people ask for "my usual from Dosa Co 25". The habit comes
 * first, and of two that tie the newer one. `times_ordered: 1` is only what they had last time.
 */
export function usualOrders(orders: Order[]): Usual[] {
  const meals = new Map<string, Usual>();
  // Newest first, as the API returns them. A Map and sort() both keep that order.
  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    const key = [
      order.restaurant.restaurant_id,
      ...order.items.map((item) => `${item.dish_id}x${item.quantity}`).sort(),
    ].join();
    const meal = meals.get(key) ?? {
      restaurant: order.restaurant.name,
      items: order.items.map(({ dish_id, name, quantity }) => ({ dish_id, name, quantity })),
      times_ordered: 0,
    };
    meal.times_ordered += 1;
    meals.set(key, meal);
  }
  const sorted = [...meals.values()].sort((a, b) => b.times_ordered - a.times_ordered);
  return sorted.filter((meal, i) => sorted.findIndex((other) => other.restaurant === meal.restaurant) === i);
}
