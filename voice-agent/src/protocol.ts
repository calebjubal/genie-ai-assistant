/**
 * What the page and the voice agent tell each other (bonus: voice).
 *
 * Why the agent knows so little: it hears and it speaks. It has no login, no tools and no language model,
 * so nothing that is said to it can order anything. The words go to the page, and from there the same way
 * as typed ones, past the same rules (M3, M5).
 *
 * The page has a copy of these two types in web/src/ui/voice/room.ts, because the two are deployed apart.
 */
export const TOPIC = "genie";

export type FromPage =
  /** `firm`: an order summary. It is said to the end, because a yes needs all of it. */
  { do: "say"; id: number; text: string; firm: boolean } | { do: "hush" };

export type FromAgent =
  | { is: "ready" }
  | { is: "hearing"; on: boolean }
  | { is: "heard"; text: string }
  /** Somebody spoke, and nobody knows what they said. */
  | { is: "unclear" }
  /** `cut`: somebody spoke in between, or it could not be said. */
  | { is: "said"; id: number; cut: boolean; failed: boolean };

const LONGEST = 4_000;

/** Whoever is in the room can send anything, so it is read with care. */
export function readFromPage(data: Uint8Array): FromPage | null {
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null || !("do" in message)) return null;
  if (message.do === "hush") return { do: "hush" };
  const { id, text, firm } = message as Record<string, unknown>;
  if (
    message.do !== "say" ||
    typeof id !== "number" ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > LONGEST
  )
    return null;
  return { do: "say", id, text, firm: firm === true };
}
