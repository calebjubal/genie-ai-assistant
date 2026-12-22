/**
 * Turns a loose search phrase into filters and words to match.
 *
 * Why: we do not control how other assistants call the search tool. Many pass
 * the user's sentence as the query. "biryani without peanuts" must not search
 * for peanuts.
 */
import { ALLERGEN_PATTERN, lookUp, normaliseAllergens, singular } from "./profile";

const FILLER = new Set(("a an the and or of for with to me i im am is my some something any anything food foods dish meal " +
  "lunch dinner breakfast snack order get want need please nice good best under below than less more two one that " +
  "in within max rs inr rupees minute min arrive delivery veg vegetarian jain light tasty near from their whatever " +
  "restaurant place friendly allergic allergy office party home people person family friend kid team tonight today now").split(" "));
const SYNONYMS: Record<string, string> = { sweet: "dessert", mithai: "dessert", meetha: "dessert", noodle: "noodles", idly: "idli" };

export interface ParsedQuery {
  words: string[]; avoid: string[];
  vegOnly?: boolean; nonvegOnly?: boolean; minSpice?: number; maxSpice?: number; maxPrice?: number; maxEta?: number;
}

export function parseQuery(query: string | undefined): ParsedQuery {
  const parsed: ParsedQuery = { words: [], avoid: [] };
  let text = ` ${(query ?? "").toLowerCase()} `;
  const take = (pattern: RegExp, use: (word: string) => void) => {
    text = text.replace(pattern, (_all, word: string) => { use(word); return " "; });
  };
  // A word we do not track, such as "mushrooms", is kept and checked against dish names.
  const avoid = (list: string) => {
    const names = list.split(/\s*,\s*|\s+(?:and|or)\s+/).filter((word) => !FILLER.has(word));
    parsed.avoid.push(...normaliseAllergens(names));
  };
  // The first word can be anything. Later ones must be known allergens, or
  // "no peanuts, spicy" would treat spicy as an allergy.
  take(new RegExp(`\\b(?:no|without|allergic to|avoid)\\s+((?:tree[\\s-])?[a-z]+(?:(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)${ALLERGEN_PATTERN}\\b)*)`, "g"), avoid);
  take(/\b([a-z]+)[\s-]free\b/g, avoid);
  take(/(\d+)\s*min[a-z]*/g, (n) => { parsed.maxEta = Number(n); });
  take(/(?:under|below|less than|within|max)\s*(?:rs\.?|inr|₹)?\s*(\d+)\b/g, (n) => { parsed.maxPrice = Number(n); });
  take(/\b(non[\s-]?veg[a-z]*)\b/g, () => { parsed.nonvegOnly = true; });
  if (/\bveg(etarian)?\b/.test(text)) parsed.vegOnly = true;
  take(/\b(spicy|hot|teekha)\b/g, () => { parsed.minSpice = 3; });
  take(/\b(mild)\b/g, () => { parsed.maxSpice = 1; });

  parsed.words = text.split(/[^a-z0-9]+/).filter(Boolean).map(singular)
    .filter((word) => !FILLER.has(word)).map((word) => lookUp(SYNONYMS, word) ?? word);
  return parsed;
}

/** True if every word starts some word of the text. "biryani" matches "Biryanis", not "rice" in "price". */
export function matchesWords(words: readonly string[], text: string): boolean {
  const parts = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.every((word) => parts.some((part) => (/^\d+$/.test(word) ? part === word : part.startsWith(word) || singular(part) === word)));
}
