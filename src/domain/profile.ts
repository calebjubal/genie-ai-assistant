/** Diets, allergens and cities, and how loosely written input maps onto them. */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** The only allergens the dataset records. */
export const ALLERGENS = ["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"] as const;
const KNOWN = new Set<string>(ALLERGENS);

/**
 * Looks up a word that came from outside. Why: a plain object also "contains"
 * inherited names, so the word "constructor" would return a function.
 */
export const lookUp = <T>(table: Record<string, T>, word: string): T | undefined =>
  Object.hasOwn(table, word) ? table[word] : undefined;

const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ["peanut"], groundnut: ["peanut"], moongphali: ["peanut"],
  // Someone who says only "nuts" may mean either kind, so assume both.
  nut: ["peanut", "tree_nut"],
  tree_nut: ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], almond: ["tree_nut"],
  walnut: ["tree_nut"], pistachio: ["tree_nut"], kaju: ["tree_nut"], badam: ["tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], butter: ["dairy"],
  ghee: ["dairy"], curd: ["dairy"], cream: ["dairy"], paneer: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"], tofu: ["soy"],
  egg: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], shrimp: ["shellfish"], prawn: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"],
  // Fish is not tracked by the dataset, so it is kept and handled as unverified.
  seafood: ["shellfish", "fish"],
};

export const singular = (word: string) =>
  word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;

/**
 * Maps "Peanuts", "tree nuts" or "milk" to the dataset's names.
 *
 * Why (M5): a word we do not know is kept, never dropped. Silently ignoring an
 * allergy is the one mistake here that could hurt somebody.
 */
export function normaliseAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = singular(raw.trim().toLowerCase().replace(/[\s-]+/g, "_"));
    if (!word || word === "none") continue;
    for (const name of lookUp(ALLERGEN_WORDS, word) ?? [word]) out.add(name);
  }
  return [...out].sort();
}

/** Allergens the dataset cannot confirm either way. */
export const unverifiedAllergens = (allergens: readonly string[]) => allergens.filter((a) => !KNOWN.has(a));

export const isTrackedAllergen = (allergen: string) => KNOWN.has(allergen);

const DIET_WORDS: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg", jain: "jain", eggetarian: "eggetarian", egg: "eggetarian",
  nonveg: "nonveg", nonvegetarian: "nonveg",
};
export const normaliseDiet = (input: string): Diet | undefined =>
  lookUp(DIET_WORDS, input.toLowerCase().replace(/[^a-z]/g, ""));

/**
 * The average position of each city's restaurants in the dataset. Used as the
 * default address, because we have no address lookup.
 */
export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.968, lng: 77.587 },
  Mumbai: { lat: 19.059, lng: 72.878 },
  Delhi: { lat: 28.622, lng: 77.215 },
  Hyderabad: { lat: 17.389, lng: 78.48 },
  Pune: { lat: 18.512, lng: 73.874 },
  Chennai: { lat: 13.069, lng: 80.275 },
};
const CITY_WORDS: Record<string, string> = {
  bangalore: "Bengaluru", bombay: "Mumbai", newdelhi: "Delhi", madras: "Chennai", poona: "Pune",
};
export function normaliseCity(input: string): string | undefined {
  const word = input.toLowerCase().replace(/[^a-z]/g, "");
  return lookUp(CITY_WORDS, word) ?? Object.keys(CITIES).find((city) => city.toLowerCase() === word);
}

/** Matches any allergen word we know, for reading lists such as "peanuts, soy and milk". */
export const ALLERGEN_PATTERN = `(?:tree[\\s-]nut|${Object.keys(ALLERGEN_WORDS).filter((w) => w !== "tree_nut").join("|")})s?`;
