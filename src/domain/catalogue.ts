/** Search and menus. Only dishes that are safe for this person are ever offered. */
import { eq } from "drizzle-orm";
import { carts, dishes, restaurants } from "@/db/schema";
import { loadUser, type Ctx } from "./context";
import { orderEta, travelMinutes } from "./eta";
import type { SearchInput } from "./inputs";
import { dishProblems, restaurantProblems, rupees, type Eater } from "./policy";
import { normaliseAllergens } from "./profile";
import { matchesWords, parseQuery } from "./query";
import { ok, refuse, type Result } from "./result";

type Dish = typeof dishes.$inferSelect;
type Restaurant = typeof restaurants.$inferSelect;
interface Option { dish: Dish; restaurant: Restaurant; travel: number; eta: number }

const describeDish = (dish: Dish, eta: number) => ({
  dish_id: dish.id, name: dish.name, price: dish.price, veg_type: dish.vegType, jain_friendly: dish.jainFriendly,
  spice_level: dish.spiceLevel, allergens: dish.allergens, rating: dish.rating, eta_minutes: eta,
});

/**
 * Why (M5): the restaurant's own description is left out on purpose. Eight of
 * them carry injected instructions, and the genuine ones only repeat the cuisine
 * and city, which are here already.
 */
const describeRestaurant = (r: Restaurant, travel: number) => ({
  restaurant_id: r.id, name: r.name, cuisine: r.cuisine, city: r.city, rating: r.rating,
  price_band: r.priceBand, is_open: r.isOpen, open_hours: r.openHours, travel_minutes: travel,
});

async function eaterFor(ctx: Ctx, extra: readonly string[] = []) {
  const user = await loadUser(ctx.db, ctx.userId);
  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, ctx.userId));
  const allergens = normaliseAllergens([...user.allergens, ...(cart?.avoidAllergens ?? []), ...extra]);
  return { user, eater: { diet: user.diet, city: user.city, allergens } satisfies Eater };
}

interface Applied {
  city: string; diet: string; avoiding_allergens: readonly string[]; veg_only: boolean;
  max_price?: number; min_rating?: number; max_eta_minutes?: number; min_spice?: number; max_spice?: number;
}
export interface SearchResult {
  total_matches: number;
  /** The filters really used, so an assistant can tell the user what was applied for them. */
  applied: Applied;
  restaurants: ReturnType<typeof group>;
  /** Set only when nothing matched: why, and the nearest safe dishes. */
  no_match: null | {
    reason: EmptyReason; message: string;
    alternatives: (ReturnType<typeof describeDish> & { restaurant: { restaurant_id: string; name: string }; differs_because: string[] })[];
  };
}
type EmptyReason = "NOT_AVAILABLE_IN_CITY" | "RESTAURANT_CLOSED" | "NOT_SAFE_FOR_PROFILE" | "FILTERS_TOO_TIGHT";

export async function searchRestaurants(ctx: Ctx, input: SearchInput): Promise<Result<SearchResult>> {
  const asked = parseQuery(input.query);
  const { user, eater } = await eaterFor(ctx, [...(input.avoid_allergens ?? []), ...asked.avoid]);

  const filters = {
    // Why: the profile budget is the default price cap, because that is what the
    // user told us they normally spend. A limit in the request replaces it.
    max_price: input.max_price ?? asked.maxPrice ?? user.defaultBudget ?? undefined,
    min_rating: input.min_rating,
    max_eta_minutes: input.max_eta_minutes ?? asked.maxEta,
    min_spice: input.min_spice ?? asked.minSpice,
    max_spice: input.max_spice ?? asked.maxSpice,
  };
  const vegOnly = input.veg_only || asked.vegOnly;

  const rows = await ctx.db.select().from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id)).where(eq(restaurants.city, eater.city));
  const all: Option[] = rows.map(({ dishes: dish, restaurants: restaurant }) => {
    const travel = travelMinutes(restaurant, user);
    return { dish, restaurant, travel, eta: orderEta([dish.prepMinutes], travel) };
  });

  // Each step narrows the last, so an empty result can say which step emptied it.
  const wanted = matchText(all, asked.words, input.cuisine);
  const open = wanted.filter((o) => o.restaurant.isOpen);
  const suits = (o: Option) => o.restaurant.isOpen && dishProblems(eater, o.dish).length === 0 &&
    (!vegOnly || o.dish.vegType === "veg") && (!asked.nonvegOnly || o.dish.vegType === "nonveg");
  const safe = open.filter(suits);

  const misses = ({ dish, restaurant, eta }: Option): string[] => {
    const out: string[] = [];
    if (filters.max_price !== undefined && dish.price > filters.max_price) out.push(`costs ${rupees(dish.price)}, over ${rupees(filters.max_price)}`);
    if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) out.push(`restaurant rated ${restaurant.rating}, below ${filters.min_rating}`);
    if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) out.push(`takes ${eta} minutes, over ${filters.max_eta_minutes}`);
    if (filters.min_spice !== undefined && dish.spiceLevel < filters.min_spice) out.push(`spice level ${dish.spiceLevel}, below ${filters.min_spice}`);
    if (filters.max_spice !== undefined && dish.spiceLevel > filters.max_spice) out.push(`spice level ${dish.spiceLevel}, above ${filters.max_spice}`);
    return out;
  };
  const matches = safe.filter((o) => misses(o).length === 0).sort(order(input.sort));

  const applied = { city: eater.city, diet: eater.diet, avoiding_allergens: eater.allergens, veg_only: Boolean(vegOnly), ...filters };
  if (matches.length > 0) {
    return ok({ total_matches: matches.length, applied, restaurants: group(matches, input.limit ?? 5), no_match: null });
  }

  const reason: EmptyReason = wanted.length === 0 ? "NOT_AVAILABLE_IN_CITY"
    : open.length === 0 ? "RESTAURANT_CLOSED"
    : safe.length === 0 ? "NOT_SAFE_FOR_PROFILE" : "FILTERS_TOO_TIGHT";

  // Alternatives never relax safety. They relax what was asked for, or by how much.
  const cuisines = new Set(wanted.map((o) => o.restaurant.cuisine));
  const pool = reason === "FILTERS_TOO_TIGHT" ? safe : all.filter(suits);
  const alternatives = pool
    .map((option) => ({ option, why: misses(option) }))
    .sort((a, b) => a.why.length - b.why.length
      || Number(cuisines.has(b.option.restaurant.cuisine)) - Number(cuisines.has(a.option.restaurant.cuisine))
      || (reason === "FILTERS_TOO_TIGHT" ? a.option.dish.price - b.option.dish.price : 0)
      || order(input.sort)(a.option, b.option));

  return ok({
    total_matches: 0, applied, restaurants: [],
    no_match: {
      reason,
      message: explain(reason, eater, open),
      alternatives: distinct(alternatives).slice(0, 3).map(({ option, why }) => ({
        ...describeDish(option.dish, option.eta),
        restaurant: { restaurant_id: option.restaurant.id, name: option.restaurant.name },
        differs_because: why,
      })),
    },
  });
}

/**
 * Restaurant names mislead: "Biryani Hub 96" sells seafood. So a word matches
 * the dish or cuisine first, and a restaurant name only if nothing else does.
 */
function matchText(options: Option[], words: string[], cuisine: string | undefined): Option[] {
  const inCuisine = cuisine ? options.filter((o) => matchesWords(parseQuery(cuisine).words, o.restaurant.cuisine)) : options;
  if (words.length === 0) return inCuisine;
  // "10 paneer biryanis" is a quantity, but the 7 in "Spice House 7" is a name.
  const names = words.filter((word) => !/^\d+$/.test(word));
  const byDish = names.length ? inCuisine.filter((o) => matchesWords(names, `${o.dish.name} ${o.restaurant.cuisine}`)) : [];
  return byDish.length ? byDish : inCuisine.filter((o) => matchesWords(words, o.restaurant.name));
}

const score = (o: Option) => o.dish.rating + o.restaurant.rating - o.eta / 60;
function order(sort: SearchInput["sort"] = "best") {
  // The id breaks ties, so the same search always gives the same answer.
  return (a: Option, b: Option) => (
    sort === "price" ? a.dish.price - b.dish.price
      : sort === "eta" ? a.eta - b.eta
      : sort === "rating" ? b.restaurant.rating - a.restaurant.rating : 0
  ) || score(b) - score(a) || a.dish.id.localeCompare(b.dish.id);
}

function group(options: Option[], limit: number) {
  const byRestaurant = new Map<string, Option[]>();
  for (const option of options) {
    byRestaurant.set(option.restaurant.id, [...(byRestaurant.get(option.restaurant.id) ?? []), option]);
  }
  return [...byRestaurant.values()].slice(0, limit).map((list) => ({
    ...describeRestaurant(list[0]!.restaurant, list[0]!.travel),
    matching_dishes: list.length,
    dishes: list.slice(0, 3).map((o) => describeDish(o.dish, o.eta)),
  }));
}

/** Three sizes of the same dish are not three alternatives. */
function distinct<T extends { option: Option }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter(({ option }) => {
    const name = option.dish.name.replace(/ \((Regular|Large|Special|Combo)\)$/, "");
    return !seen.has(name) && Boolean(seen.add(name));
  });
}

function explain(reason: EmptyReason, eater: Eater, open: Option[]): string {
  switch (reason) {
    case "NOT_AVAILABLE_IN_CITY": return `No restaurant in ${eater.city} offers this.`;
    case "RESTAURANT_CLOSED": return "The restaurants that offer this are closed right now.";
    case "FILTERS_TOO_TIGHT": return "This is available, but nothing meets every limit. The closest options are listed.";
    case "NOT_SAFE_FOR_PROFILE": {
      const example = open.flatMap((o) => dishProblems(eater, o.dish))[0]?.message;
      return `This is sold in ${eater.city}, but nothing suits this diet and these allergens.${example ? ` For example: ${example}` : ""}`;
    }
  }
}

export async function getMenu(ctx: Ctx, restaurantId: string): Promise<Result<unknown>> {
  const { user, eater } = await eaterFor(ctx);
  const [restaurant] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!restaurant) return refuse("NOT_FOUND", `There is no restaurant ${restaurantId}.`, "Use a restaurant_id from search_restaurants.");
  const travel = travelMinutes(restaurant, user);
  const list = await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId)).orderBy(dishes.id);
  const judged = list.map((dish) => ({ dish, problems: dishProblems(eater, dish) }));
  return ok({
    restaurant: describeRestaurant(restaurant, travel),
    can_order: restaurantProblems(eater, restaurant).length === 0,
    cannot_order_because: restaurantProblems(eater, restaurant).map((p) => p.message),
    dishes: judged.filter((j) => !j.problems.length).map(({ dish }) => describeDish(dish, orderEta([dish.prepMinutes], travel))),
    // Listed with a reason, so an assistant can explain the gap instead of
    // telling the user the dish does not exist.
    blocked_dishes: judged.filter((j) => j.problems.length)
      .map(({ dish, problems }) => ({ dish_id: dish.id, name: dish.name, reasons: problems.map((p) => p.message) })),
  });
}
