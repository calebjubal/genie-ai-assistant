/**
 * When Genie may place an order (M4, M5).
 *
 * Why in code and not in the prompt: a prompt is a request, and a model can be talked out
 * of it. Here the model is simply not given place_order until a person has seen the
 * preview and said yes, and then only for the confirmation id of that preview.
 */
import { textOf, toolCalls, type GenieMessage, type Preview } from "./types";

/**
 * What the page's "Order this" buttons send. It only asks for the summary; a yes comes after it.
 * agent.ts knows these words: a model once answered them with an older summary from the chat.
 */
export const ORDER_CART = "I want to order what is in my cart. Show me the order summary first.";

const CHANGES_THE_CART = ["add_to_cart", "update_cart_item", "place_order", "cancel_order"];

/** The confirmation id the user was asked about in Genie's last message, if there is one. */
export function shownConfirmation(history: GenieMessage[]): string | null {
  // Why: if every model was down when the user said yes, that yes got no answer, and saying it
  // again must still work. Any other unanswered message may have asked for a change, so it ends the search.
  const last = history.findLast((message) => message.role === "assistant" || !isPlainYes(textOf(message)));
  if (last?.role !== "assistant") return null;
  let shown: string | null = null;
  for (const { tool, output } of toolCalls(last)) {
    if (!output || output.error) continue;
    if (CHANGES_THE_CART.includes(tool)) shown = null;
    // Above ₹2,000 place_order orders nothing and returns a new id, which needs a second yes.
    const asksAgain = tool === "place_order" && output.status === "needs_second_confirmation";
    if (tool === "preview_order" || asksAgain) shown = (output as unknown as Preview).confirmation_id ?? null;
  }
  return shown;
}

const YES =
  /(?<![\p{L}\p{M}])(yes+|yep|yeah|yup|ya|ok|okay|sure|confirm|confirmed|go ahead|place it|place the order|order it|do it|proceed|sounds good|looks good|perfect|haa*n?|ji|theek hai|thik hai|kar do|kardo|हाँ|हां|जी|ठीक है)(?![\p{L}\p{M}])|👍|✅/u;
// Anything that adds a condition, a change or a doubt. "Yes, but make it two" is not a yes to this preview.
const NOT_JUST_YES =
  /(?<![\p{L}\p{M}])(no|not|don'?t|never|wait|stop|cancel|later|hold|but|except|instead|change|swap|replace|remove|add|extra|more|less|make|also|without|if|after|before|first|what|which|why|how|when|who|is|does|can|one|two|three|nahi+n?|mat|ruko|lekin|नहीं|मत|रुको|लेकिन)(?![\p{L}\p{M}])|[?\d]|n't/u;

/** True only for a plain yes. When in doubt it is false, and Genie asks again. */
export function isPlainYes(text: string): boolean {
  const said = text.toLowerCase().replaceAll("’", "'").trim();
  return said.length <= 80 && YES.test(said) && !NOT_JUST_YES.test(said);
}

export function allowedConfirmation(history: GenieMessage[], text: string): string | null {
  return isPlainYes(text) ? shownConfirmation(history) : null;
}

/** True if Genie's last message was a question and nothing else, so it must not ask a second time. */
export function alreadyAsked(history: GenieMessage[]): boolean {
  const last = history.at(-1);
  return last?.role === "assistant" && toolCalls(last).length === 0 && textOf(last).endsWith("?");
}
