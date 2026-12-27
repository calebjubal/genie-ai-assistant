/** The parts of the API's answers that Genie and the chat page read. The full types are in the API's /docs. */
import type { UIMessage } from "ai";
import type { Refusal } from "../mcp/api";

type Item = {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total?: number;
  problem?: string | null;
};
export type Dish = {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  spice_level: number;
  rating: number;
  eta_minutes: number;
  allergens: string[];
  restaurant: { restaurant_id: string; name: string };
};
/** What suits the hour, the weather and the cart. */
export type Suggestions = {
  moment: {
    local_time: string;
    part_of_day: string;
    weather: { sky: "rain" | "hot" | "cold" | "mild"; temperature_c: number } | null;
  };
  goes_with_cart: boolean;
  suggestions: (Dish & { because: string[] })[];
};
export type Cart = {
  restaurant: { restaurant_id: string; name: string } | null;
  items: Item[];
  total: number;
  eta_minutes: number | null;
  avoiding_allergens: string[];
  warnings: string[];
};
export type Preview = Cart & {
  delivery_address: string;
  checks_passed: string[];
  needs_second_confirmation: boolean;
  confirmation_id: string;
  expires_at: string;
};
export type Order = {
  order_id: string;
  status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  restaurant: { restaurant_id: string; name: string };
  items: Item[];
  total: number;
  delivery_address: string;
  placed_at: string;
  minutes_remaining: number;
  can_cancel: boolean;
  history: { status: Order["status"]; at: string }[];
};
export type Profile = {
  is_guest: boolean;
  name: string;
  email: string | null;
  diet: string;
  allergens: string[];
  city: string;
  address: string;
  address_parts: AddressParts | null;
  budget: number | null;
  home: Point;
  home_is_pinned: boolean;
};
export type AddressParts = { flat: string; area: string; landmark?: string | null };
export type Point = { lat: number; lng: number };
/** The simulated rider's trip. The page works out the position in between. */
export type Trip = {
  restaurant: Point;
  home: Point;
  rider_starts: Point;
  assigned_at: string;
  picks_up_at: string;
  delivers_at: string;
  travel_minutes: number;
  now: string;
};

/** What the page shows under each answer, and what the evals add up. */
export type AnswerFacts = {
  model?: string;
  switched?: boolean;
  seconds?: number;
  toolCalls?: number;
  inputTokens?: number;
  outputTokens?: number;
};
export type GenieMessage = UIMessage<AnswerFacts>;
type ToolOutput = Record<string, unknown> & { error?: Refusal };
export type ToolCall = { id: string; tool: string; input: Record<string, unknown>; output?: ToolOutput };

/** The tool calls in a message, in order. A call that never got an answer has no output. */
export function toolCalls(message: Pick<GenieMessage, "parts">): ToolCall[] {
  return message.parts.flatMap((part) => {
    if (part.type !== "dynamic-tool") return [];
    const input = (part.input ?? {}) as Record<string, unknown>;
    const failed = { error: { code: "INVALID_INPUT", message: part.errorText ?? "The call was not valid." } };
    const output =
      part.state === "output-available"
        ? (part.output as ToolOutput)
        : part.state === "output-error"
          ? failed
          : undefined;
    return [{ id: part.toolCallId, tool: part.toolName, input, output }];
  });
}

export function textOf(message: Pick<GenieMessage, "parts">): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
}
