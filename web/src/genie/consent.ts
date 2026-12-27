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

/**
 * Finds any of the listed words or phrases, but never as a part of a longer word.
 * Why not \b: it knows only Latin letters, and speech is written down in Hindi letters too.
 */
const anyOf = ({ raw }: TemplateStringsArray) => {
  const words = raw[0]!.trim().split(/\s*,\s*/);
  return new RegExp(`(?<![\\p{L}\\p{M}])(${words.join("|")})(?![\\p{L}\\p{M}])`, "u");
};

/** Without the dot below a Hindi letter, which is written in two ways: "जोड़" and "जोड" are the same word. */
export const undotted = (text: string) => text.normalize("NFD").replaceAll("\u093c", "");

const YES_WORDS = anyOf`
  yes+, yep, yeah, yup, ya, ok, okay, sure, confirm, confirmed, go ahead, place it, place the order, order it, do it,
  proceed, sounds good, looks good, perfect,
  haa*n?, ji, theek hai, thik hai, kar do, kardo,
  हाँ, हां, जी, ठीक है
`;
const saysYes = (said: string) => YES_WORDS.test(said) || /👍|✅/u.test(said);

// Anything that adds a condition, a change or a doubt. "Yes, but make it two" is not a yes to this preview.
const CHANGES_OR_DOUBTS = anyOf`
  no, not, don'?t, never, wait, stop, cancel, later, hold, but, except, instead, change, swap, replace, remove, add,
  extra, more, less, make, also, without, if, after, before, first, what, which, why, how, when, who, is, does, can,
  one, two, three,
  nahi+n?, mat, ruko, lekin,
  नहीं, मत, रुको, लेकिन
`;
// The same in Hindi, in both scripts, because LiveKit writes either. "Haan, do kar do" is "yes, make it two",
// and the "do" of "kar do" is no number. The words are compared without the dot below a letter.
const HINDI_CHANGES_OR_DOUBTS = anyOf`
  aur, ek, do(?=\s+kar), teen, char, bina, badal, hata, daal, jod, pehle, baad, agar, magar, kya, kitn[aei], kab,
  zyada, kam, wal[aei], bhi,
  और, एक, दो(?=\s+कर), तीन, चार, बिना, बदल, हटा, डाल, जोड, पहले, बाद, अगर, मगर, क्या, कितना, कितने, कितनी, कब,
  ज्यादा, कम, वाला, वाली, वाले, भी
`;

/** True only for a plain yes. When in doubt it is false, and Genie asks again. */
export function isPlainYes(text: string): boolean {
  const said = text.toLowerCase().replaceAll("’", "'").trim();
  const addsSomething =
    CHANGES_OR_DOUBTS.test(said) || /[?\d]|n't/.test(said) || HINDI_CHANGES_OR_DOUBTS.test(undotted(said));
  return said.length <= 80 && saysYes(said) && !addsSomething;
}

export function allowedConfirmation(history: GenieMessage[], text: string): string | null {
  return isPlainYes(text) ? shownConfirmation(history) : null;
}

// "No, start a new cart" agrees too, so these words count whatever stands around them.
const NEW_CART =
  /\b(new|fresh|naya) cart\b|\b(replace|empty|clear|drop|forget) (the |my |this |that )?(old |current )?cart\b|\bstart over\b/;
const NO_NEW_CART = /\bno (new|fresh|naya) cart\b|\b(don'?t|do not|never|not) (\w+ ){0,4}(cart|over)\b/;
const SWITCHES = /\b(new|other) (one|place|restaurant)\b|\bswitch\b|\breplace (it|them)\b|\bstart (a )?(new|fresh)\b/;
const QUESTION_WORDS = anyOf`what, how, why, when, where, which, who, kitn[aei], kya, kab, kaise, kyu+n?`;
const asksSomething = (said: string) =>
  QUESTION_WORDS.test(said) || /^(is|are|does|did|will|would|has|have|should)\b/.test(said);
const KEEPS_IT = anyOf`no, nope, not, don'?t, never, keep, cancel, wait, nahi+n?, mat, नहीं, मत`;
export const startNewCart = (restaurant: string) => `Start a new cart with ${restaurant}.`;
export const keepCart = (restaurant: string) => `Keep my cart from ${restaurant}.`;

const plainWords = (text: string) => ` ${(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(" ")} `;
/** "Dosa Co please" names Dosa Co 25, unless the other restaurant is a Dosa Co as well. */
function names(text: string, { from, to }: { from: string; to: string }): boolean {
  const short = (name: string) => plainWords(name.replace(/\s+\d+$/, ""));
  const said = plainWords(text);
  return said.includes(plainWords(to)) || (short(from) !== short(to) && said.includes(short(to)));
}

/** The open choice between two restaurants in Genie's last message, if there is one. */
export function openCartChoice(history: GenieMessage[]): { from: string; to: string } | null {
  const last = history.at(-1);
  if (last?.role !== "assistant") return null;
  const added = toolCalls(last).findLast(({ tool, output }) => tool === "add_to_cart" && output);
  const error = added?.output?.error;
  return error?.code === "DIFFERENT_RESTAURANT" && error.cart_restaurant && error.new_restaurant
    ? { from: error.cart_restaurant, to: error.new_restaurant }
    : null;
}

/**
 * Whether this message lets Genie throw the current cart away (M4).
 *
 * Why in code: `replace_cart` deletes what somebody chose, and a model that is told "ask, then
 * call again" sometimes only does the second half. Now the user has to have been asked, and has
 * to have agreed: "how long would that take?" is no answer. When in doubt Genie asks again.
 */
export function mayReplaceCart(history: GenieMessage[], text: string): boolean {
  const said = text.toLowerCase().replaceAll("’", "'");
  const last = history.at(-1);
  if (asksSomething(said) || NO_NEW_CART.test(said)) return false;
  if (NEW_CART.test(said)) return true;
  if (said.includes("?") || KEEPS_IT.test(said)) return false;
  // Models also ask in their own words, without trying first. A yes to that counts as well.
  const askedInWords =
    last?.role === "assistant" &&
    /\b(new|naya|fresh|replac\w*) (your |the |my )?(current |existing )?cart\b[^?]*\?/i.test(textOf(last));
  const choice = openCartChoice(history);
  return (
    ((askedInWords || choice !== null) && (saysYes(said) || SWITCHES.test(said))) ||
    (choice !== null && names(said, choice))
  );
}

/** Words that are left when somebody is hungry and says nothing else. */
const SAYS_NOTHING = new Set(
  `i i'm im am we me us you can could would will want wanna need like feel feeling order get give bring find show some
  something anything thing stuff nice good great tasty yummy delicious best food meal eat eating hungry starving to
  for of a an the and please hi hey hello genie now today here my is so very really kuch kuchh accha acha achha
  achcha badhiya mast khana khane khila khilao do de dedo mangwa mangao chahiye mujhe hai bhai yaar bhook lagi ko ka`.split(
    /\s+/,
  ),
);

/**
 * True if a message has no dish, taste, price, hour or anything else to go on (M4).
 *
 * Why in code: "something nice" deserves the one question. Models that were told so in words
 * still searched for "nice food" and offered whatever came first.
 */
export function saysNothing(text: string): boolean {
  const words =
    text
      .toLowerCase()
      .replaceAll("’", "'")
      .match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
  return words.length > 0 && words.every((word) => SAYS_NOTHING.has(word));
}

/** True if Genie's last message came from looking at dishes. "Please" then means one of them (M4). */
export function justOffered(history: GenieMessage[]): boolean {
  const last = history.at(-1);
  return (
    last?.role === "assistant" &&
    toolCalls(last).some(
      ({ tool, output }) =>
        ["search_restaurants", "get_menu", "get_suggestions"].includes(tool) && !!output && !output.error,
    )
  );
}

/** True right after an order. Genie has asked then whether there is anything else (M4). */
export function justPlaced(history: GenieMessage[]): boolean {
  const last = history.at(-1);
  return last?.role === "assistant" && placedIn(last);
}
export const placedIn = (message: GenieMessage) =>
  toolCalls(message).some(
    ({ tool, output }) =>
      tool === "place_order" && !!output && !output.error && output.status !== "needs_second_confirmation",
  );

/** True if Genie's last message was a question and nothing else, so it must not ask a second time. */
export function alreadyAsked(history: GenieMessage[]): boolean {
  const last = history.at(-1);
  return last?.role === "assistant" && toolCalls(last).length === 0 && textOf(last).endsWith("?");
}
