/**
 * Signing up inside the chat (M1, M4): a visitor chooses first, and Genie asks for the rest when they order.
 *
 * Who does what: the API refuses a visitor's order (ACCOUNT_NEEDED), whatever a model does. Genie
 * passes on what the visitor has written about themselves. The page shows a form with that filled
 * in, and only the visitor's own click sends it.
 *
 * Why a form and not questions: the password must never reach a model or the saved chat, and an
 * address or an allergy that a model misheard has to be seen before it counts (M5).
 */
import { z } from "zod";
import { textOf, toolCalls, type GenieMessage } from "./types";

export const SIGN_UP = "start_sign_up";
/** What the page sends when the account exists. Like ORDER_CART it asks for the summary, and is no yes. */
export const SIGNED_UP = "My account is ready. Show me the order summary.";

const part = (what: string) => z.string().max(200).optional().describe(what);
export const signUpInput = z.object({
  name: part("Their name"),
  email: part("Their email address"),
  diet: z.enum(["veg", "nonveg", "jain", "eggetarian"]).optional().describe("Only if they said which one is theirs"),
  flat: part("Flat or house number, floor and building"),
  area: part("Street and area, without the city"),
  landmark: part("A landmark near the door"),
});
export type Known = z.infer<typeof signUpInput>;

export const signUpTool =
  "Shows the visitor a sign-up form in the chat. Pass only what they wrote about themselves, in their own words, " +
  "and leave out the rest: the form asks for it. Call it again when they write more details. It never takes a " +
  "password.";

const LONGEST = { name: 80, email: 200, flat: 80, area: 120, landmark: 80 } as const;
const DIETS = {
  veg: /\bveg(etarian)?s?\b/,
  nonveg: /\bnon[\s-]?veg|\bmeat\b|\beverything\b/,
  jain: /\bjain\b/,
  eggetarian: /\begg/,
};
const plain = (text: string) => ` ${(text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(" ")} `;

/**
 * Keeps only what the visitor really wrote.
 *
 * Why in code: a model that is asked for an email sometimes makes one up, and a wrong one in a
 * filled form is easy to overlook.
 */
export function written(input: Known, said: string): Known {
  const known: Known = {};
  for (const [name, longest] of Object.entries(LONGEST) as [keyof typeof LONGEST, number][]) {
    const value = input[name]?.trim();
    if (value && value.length <= longest && plain(value).trim() && plain(said).includes(plain(value)))
      known[name] = value;
  }
  if (input.diet && DIETS[input.diet].test(said.toLowerCase())) known.diet = input.diet;
  return known;
}

const NAMES: [keyof Known, string][] = [
  ["name", "name"],
  ["email", "email"],
  ["diet", "diet"],
  ["flat", "door number"],
  ["area", "street"],
];
export const wordsFor = (known: Known) => NAMES.filter(([key]) => known[key]).map(([, words]) => words);

export function startSignUp(input: Known, said: string) {
  const known = written(input, said);
  return {
    known,
    still_missing: [...NAMES.filter(([key]) => !known[key]).map(([, words]) => words), "password"],
    next_step:
      "The page now shows the form under your answer. Ask in one sentence to check it and fill in the rest. Do " +
      "not list the fields, and never ask for the password in the chat.",
  };
}

/**
 * The form that belongs under Genie's last message, with everything known so far. Null if there is none.
 *
 * Why the refusal alone is enough: a model may forget the tool, and the visitor would then be told
 * to sign up without a way to do it.
 */
export function openSignUp(messages: GenieMessage[]): Known | null {
  const last = messages.at(-1);
  if (last?.role !== "assistant") return null;
  const asks = toolCalls(last).some(
    ({ tool, output }) => (tool === SIGN_UP && output && !output.error) || output?.error?.code === "ACCOUNT_NEEDED",
  );
  if (!asks) return null;
  const said = messages.flatMap(toolCalls).filter(({ tool, output }) => tool === SIGN_UP && output && !output.error);
  return Object.assign({}, ...said.map(({ output }) => output!.known)) as Known;
}

export const saidBy = (messages: GenieMessage[], text: string) =>
  [...messages.filter(({ role }) => role === "user").map(textOf), text].join("\n");
