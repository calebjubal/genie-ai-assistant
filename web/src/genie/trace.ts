/** One readable line for each tool call (G1), written from the tool's real answer and not by the model. */
import { SIGN_UP, wordsFor, type Known } from "./signup";
import type { Cart, Order, Preview, Suggestions, ToolCall } from "./types";

type Line = { verdict: "working" | "done" | "refused" | "needs you"; text: string };
export const rupees = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const WORKING: Record<string, string> = {
  search_restaurants: "Searching",
  get_menu: "Reading a menu",
  get_suggestions: "Looking at the hour and the weather",
  add_to_cart: "Adding to the cart",
  update_cart_item: "Changing the cart",
  view_cart: "Looking at the cart",
  preview_order: "Checking the order",
  place_order: "Placing the order",
  track_order: "Looking up the order",
  cancel_order: "Cancelling the order",
  [SIGN_UP]: "Opening the sign-up form",
};

/** Ids are long. The start is enough to recognise one in two places. */
const short = (id: string) => `${id.slice(0, 10)}…`;
const SKY = { rain: "raining", hot: "hot", cold: "cold", mild: "" };

/** "tea time, 24° and raining" */
export function momentWords({ part_of_day: part, weather }: Suggestions["moment"]): string {
  if (!weather) return part;
  return `${part}, ${weather.temperature_c}°${SKY[weather.sky] && ` and ${SKY[weather.sky]}`}`;
}

function search(input: Record<string, unknown>, output: any): string {
  const { city, avoiding_allergens: avoiding = [], max_price: price } = output.applied;
  const what = input.query ?? input.cuisine;
  const parts = [
    `Searched ${city}`,
    what && `for “${what}”`,
    price && `up to ${rupees(price)}`,
    avoiding.length > 0 && `without ${avoiding.join(", ").replaceAll("_", " ")}`,
  ];
  const found = output.no_match ? output.no_match.message : `${count(output.total_matches, "dish", "dishes")} found`;
  return `${parts.filter(Boolean).join(" ")}: ${found}`;
}

export function describe({ tool, input, output }: ToolCall): Line {
  if (!output) return { verdict: "working", text: `${WORKING[tool] ?? tool}…` };
  // Nothing is wrong with the order. It only waits for the visitor.
  if (output.error?.code === "ACCOUNT_NEEDED")
    return { verdict: "needs you", text: "The order can be placed once you have an account" };
  if (output.error) return { verdict: "refused", text: output.error.message };
  const done = (text: string): Line => ({ verdict: "done", text });
  const cart = output as unknown as Cart;
  const dish = (cart.items ?? []).find?.((item) => item.dish_id === input.dish_id);
  const order = output as unknown as Order;
  switch (tool) {
    case "search_restaurants":
      return done(search(input, output));
    case "get_menu": {
      const menu = output as any;
      const blocked = menu.blocked_dishes.length ? `, ${menu.blocked_dishes.length} blocked for you` : "";
      return done(`Read the menu of ${menu.restaurant.name}: ${count(menu.dishes.length, "dish", "dishes")}${blocked}`);
    }
    case "get_suggestions": {
      const { moment, suggestions, goes_with_cart: side } = output as unknown as Suggestions;
      const found = suggestions.length ? count(suggestions.length, side ? "side" : "idea") : "nothing";
      return done(`It is ${momentWords(moment)}: ${found} that ${suggestions.length > 1 ? "fit" : "fits"}`);
    }
    case "add_to_cart":
      return done(
        `Added ${dish?.name ?? "a dish"}. Now ${dish?.quantity ?? 1} in the cart, ${rupees(cart.total)} in total`,
      );
    case "update_cart_item":
      return done(
        input.quantity === 0
          ? `Removed a dish. The cart is ${rupees(cart.total)}`
          : `Set ${dish?.name ?? "a dish"} to ${input.quantity}. The cart is ${rupees(cart.total)}`,
      );
    case "view_cart":
      return done(
        cart.items.length
          ? `Looked at the cart: ${count(cart.items.length, "dish", "dishes")}, ${rupees(cart.total)}`
          : "Looked at the cart: it is empty",
      );
    case "preview_order": {
      const { total, checks_passed: checks, confirmation_id: id } = output as unknown as Preview;
      const passed = `${count(checks.length, "check")} passed`;
      return {
        verdict: "needs you",
        text: `Checked the order: ${rupees(total)}, ${passed}, confirmation ${short(id)} issued`,
      };
    }
    case "place_order": {
      if (output.status === "needs_second_confirmation")
        return {
          verdict: "needs you",
          text: `Not placed yet. ${rupees(output.total as number)} is above ₹2,000, so it needs a second yes`,
        };
      const { order_id: id, restaurant } = output.order as Order;
      const confirmation = short(String(input.confirmation_id));
      return done(`Placed ${short(id)} on your yes to ${confirmation}, with ${restaurant.name}`);
    }
    case "track_order":
      return done(`The order is ${STATUS_WORDS[order.status].toLowerCase()}`);
    case "cancel_order":
      return done("Cancelled the order");
    case SIGN_UP: {
      const known = wordsFor(output.known as Known);
      return {
        verdict: "needs you",
        text: `Opened the sign-up form${known.length ? ` with your ${known.join(", ")}` : ""}`,
      };
    }
    default:
      return done(tool);
  }
}

export const STATUS_WORDS: Record<Order["status"], string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Being prepared",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
