/**
 * The only place that decides whether a dish or a cart is allowed.
 *
 * Why (M5): search, menu, add, preview and place all call these functions, so
 * the rules cannot drift apart. They are pure: no database, no clock, no model.
 * The idea of one policy function that runs again at the moment of payment comes
 * from github.com/Sanchay117/nightclerk.
 */
import { isTrackedAllergen, singular, type Diet } from "./profile";
import type { RefusalCode } from "./result";

/** Above this total, one "yes" is not enough. A constant, so changing it shows up in review. */
export const HIGH_VALUE_LIMIT = 2000;
export const MAX_QUANTITY = 50;

export interface Eater { diet: Diet; allergens: readonly string[]; city: string }
export interface DishFacts {
  name: string; vegType: string; jainFriendly: boolean; allergens: readonly string[];
}
export interface RestaurantFacts { name: string; city: string; isOpen: boolean }
export interface Problem { code: RefusalCode; message: string }

export const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
const readable = (allergen: string) => allergen.replace(/_/g, " ");

function dietAllows(diet: Diet, dish: DishFacts): boolean {
  switch (diet) {
    case "nonveg": return true;
    case "eggetarian": return dish.vegType === "veg" || dish.vegType === "egg";
    case "veg": return dish.vegType === "veg";
    case "jain": return dish.vegType === "veg" && dish.jainFriendly;
    // Why: an unknown diet must block everything, not allow everything.
    default: return false;
  }
}

/** Reasons this person must not be served this dish. Empty means it is safe. */
export function dishProblems(eater: Eater, dish: DishFacts): Problem[] {
  const problems: Problem[] = [];
  const hit = eater.allergens.filter((allergen) =>
    isTrackedAllergen(allergen)
      ? dish.allergens.includes(allergen)
      // The dataset has no "fish" allergen, but "Fish Fry" is still a clear no.
      : dish.name.toLowerCase().split(/[^a-z]+/).map(singular).includes(allergen));
  if (hit.length > 0) {
    problems.push({ code: "ALLERGEN", message: `${dish.name} contains ${hit.map(readable).join(" and ")}, which you avoid.` });
  }
  if (!dietAllows(eater.diet, dish)) {
    const why = eater.diet === "jain" && dish.vegType === "veg" ? "is not Jain-friendly" : `does not fit a ${eater.diet} diet`;
    problems.push({ code: "DIET", message: `${dish.name} ${why}.` });
  }
  return problems;
}

/** Reasons this restaurant cannot serve this person right now. */
export function restaurantProblems(eater: Eater, restaurant: RestaurantFacts): Problem[] {
  const problems: Problem[] = [];
  if (!restaurant.isOpen) {
    problems.push({ code: "RESTAURANT_CLOSED", message: `${restaurant.name} is closed and cannot take orders.` });
  }
  if (restaurant.city !== eater.city) {
    problems.push({ code: "OUT_OF_AREA", message: `${restaurant.name} is in ${restaurant.city} and does not deliver to ${eater.city}.` });
  }
  return problems;
}

export interface CartFacts {
  eater: Eater;
  restaurant: RestaurantFacts | null;
  lines: { dish: DishFacts; quantity: number }[];
  total: number;
  /** A limit the user gave for this order, such as "under 300". */
  maxTotal?: number;
}
export interface Check { name: string; passed: boolean; problems: Problem[] }

/**
 * Every rule an order must meet, as named results.
 *
 * Why named: the preview shows them and the audit log stores them, so a person
 * can see which rules were checked and not only that "it was fine".
 */
export function checkCart({ eater, restaurant, lines, total, maxTotal }: CartFacts): Check[] {
  const dishes = lines.flatMap((line) => dishProblems(eater, line.dish));
  const place = restaurant ? restaurantProblems(eater, restaurant) : [];
  const only = (list: Problem[], code: RefusalCode) => list.filter((p) => p.code === code);
  const check = (name: string, problems: Problem[]): Check => ({ name, passed: problems.length === 0, problems });
  return [
    check("cart_has_items", lines.length && restaurant ? [] : [{ code: "CART_EMPTY", message: "The cart is empty." }]),
    check("allergens", only(dishes, "ALLERGEN")),
    check("diet", only(dishes, "DIET")),
    check("restaurant_open", only(place, "RESTAURANT_CLOSED")),
    check("delivers_to_city", only(place, "OUT_OF_AREA")),
    check("within_request_limit", maxTotal !== undefined && total > maxTotal
      ? [{ code: "OVER_REQUEST_LIMIT", message: `The total is ${rupees(total)}, over the ${rupees(maxTotal)} limit for this order.` }]
      : []),
  ];
}
