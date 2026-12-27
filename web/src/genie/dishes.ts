/**
 * Finds the dishes that Genie names in an answer, with the facts the tools gave about them.
 *
 * Why both are needed (M4, M5): a tool finds more dishes than Genie recommends, and a model
 * can write a wrong price. A card appears only for a dish the answer names, and its price,
 * spice level and time come from the tool, never from the model's text.
 */
import { textOf, toolCalls, type Dish, type GenieMessage, type ToolCall } from "./types";

const MOST = 4;
const withoutSize = (name: string) => name.replace(/\s*\([^)]*\)$/, "");
const prefer = <T>(list: T[], wanted: (one: T) => boolean) => (list.some(wanted) ? list.filter(wanted) : list);

const looksOnly = ({ tool }: ToolCall) => ["search_restaurants", "get_menu", "get_suggestions"].includes(tool);

/** The dishes named in the last of these messages. */
export function namedDishes(messages: Pick<GenieMessage, "parts">[]): Dish[] {
  const message = messages.at(-1);
  if (!message) return [];
  // Genie may answer from an earlier search. Only searches after the last cart or order step
  // count: from then on the summary is what matters, and "enjoy your dosa" offers nothing.
  const all = messages.flatMap(toolCalls);
  if (!toolCalls(message).every(looksOnly)) return [];
  const calls = all.slice(all.findLastIndex((call) => !looksOnly(call)) + 1);
  const found = new Map<string, Dish>();
  for (const { output } of calls) {
    if (!output || output.error) continue;
    const { restaurants = [], no_match: none, restaurant, dishes = [], suggestions = [] } = output as any;
    for (const place of restaurants)
      for (const dish of place.dishes) found.set(dish.dish_id, { ...dish, restaurant: place });
    for (const dish of none?.alternatives ?? []) found.set(dish.dish_id, dish);
    for (const dish of suggestions) found.set(dish.dish_id, dish);
    for (const dish of dishes) found.set(dish.dish_id, { ...dish, restaurant });
  }

  // Menus write "Kadai Paneer (Regular)", and models often leave the size out. Both ways count.
  const byName = new Map<string, Dish[]>();
  for (const dish of found.values()) {
    for (const name of new Set([dish.name, withoutSize(dish.name)]))
      byName.set(name, [...(byName.get(name) ?? []), dish]);
  }
  const answer = textOf(message).toLowerCase();
  let left = answer;
  const mentions: { at: number; name: string }[] = [];
  // Longest first, and each name is blanked out: "Masala Dosa" is also part of "Mysore Masala Dosa".
  for (const name of [...byName.keys()].sort((a, b) => b.length - a.length)) {
    for (let at = left.indexOf(name.toLowerCase()); at >= 0; at = left.indexOf(name.toLowerCase())) {
      left = left.slice(0, at) + " ".repeat(name.length) + left.slice(at + name.length);
      mentions.push({ at, name });
    }
  }
  mentions.sort((a, b) => a.at - b.at);

  // Several places and sizes can share a name. The words up to the next dish say which one is meant.
  const named = new Map<string, Dish>();
  const seen = new Set<string>();
  mentions.forEach(({ at, name }, index) => {
    const words = answer.slice(at, mentions[index + 1]?.at).replaceAll(",", "");
    const pick = (dishes: Dish[]) => {
      const priced = prefer(dishes, (dish) => new RegExp(`₹\\s?${dish.price}(?!\\d)`).test(words));
      const placed = prefer(priced, (dish) => answer.includes(dish.restaurant.name.toLowerCase()));
      const dish = prefer(placed, (one) => one.name === name)[0]!;
      named.set(dish.dish_id, dish);
    };
    const same = byName.get(name)!;
    const places = new Set(
      same.map((dish) => dish.restaurant.name).filter((place) => words.includes(place.toLowerCase())),
    );
    for (const place of places) pick(same.filter((dish) => dish.restaurant.name === place));
    // A dish mentioned again without a place is the one already shown.
    if (!places.size && !seen.has(name)) pick(same);
    seen.add(name);
  });
  return [...named.values()].slice(0, MOST);
}
