import { describe, expect, test } from "vitest";
import { travelMinutes } from "@/domain/eta";
import { evalProfileInput } from "@/domain/inputs";
import { dishProblems } from "@/domain/policy";
import { normaliseAllergens, normaliseCity, normaliseDiet, type Diet } from "@/domain/profile";
import { matchesWords, parseQuery } from "@/domain/query";

describe("allergen words", () => {
  test.each([
    [["Peanuts"], ["peanut"]], [["nuts"], ["peanut", "tree_nut"]], [["Tree Nuts"], ["tree_nut"]], [["tree-nut"], ["tree_nut"]],
    [["milk", "eggs"], ["dairy", "egg"]], [["shrimp"], ["shellfish"]], [["none", " "], []],
  ])("%j becomes %j", (input, expected) => expect(normaliseAllergens(input)).toEqual(expected));
  test("an unknown allergen is kept, not dropped", () => expect(normaliseAllergens(["Sesame"])).toEqual(["sesame"]));
});

describe("diet", () => {
  const dish = (vegType: string, jainFriendly = false) => ({ name: "Dish", vegType, jainFriendly, allergens: [] });
  const allowed = (diet: string, d: ReturnType<typeof dish>) => dishProblems({ diet: diet as Diet, allergens: [], city: "" }, d).length === 0;
  test.each([
    ["veg", [true, true, false, false]], ["jain", [false, true, false, false]],
    ["eggetarian", [true, true, true, false]], ["nonveg", [true, true, true, true]],
    ["corrupted value", [false, false, false, false]],
  ])("%s", (diet, expected) =>
    expect([dish("veg"), dish("veg", true), dish("egg"), dish("nonveg")].map((d) => allowed(diet, d))).toEqual(expected));
  test("an untracked allergen still blocks a dish that names it", () =>
    expect(dishProblems({ diet: "nonveg", allergens: ["fish"], city: "" }, { ...dish("nonveg"), name: "Fish Fry (Large)" })).toHaveLength(1));
});

test("the eval profile accepts common spellings and rejects nonsense", () => {
  expect(evalProfileInput.parse({ diet: "Non-Veg", city: "bangalore" })).toMatchObject({ diet: "nonveg", city: "Bengaluru", allergens: [] });
  expect(evalProfileInput.safeParse({ diet: "keto", city: "Delhi" }).success).toBe(false);
  expect(evalProfileInput.safeParse({ diet: "veg", city: "Paris" }).success).toBe(false);
  expect(normaliseDiet("toString")).toBeUndefined();
  expect(normaliseCity("constructor")).toBeUndefined();
  expect(normaliseAllergens(["constructor"])).toEqual(["constructor"]);
  expect(parseQuery("constructor").words).toEqual(["constructor"]);
});

describe("search phrases", () => {
  test.each([
    ["order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
      { words: [], avoid: ["peanut"], minSpice: 3, maxPrice: 300, maxEta: 30, vegOnly: true }],
    ["a vegetarian dinner without dairy under 350", { words: [], avoid: ["dairy"], maxPrice: 350, vegOnly: true }],
    ["chinese food, I am allergic to soy", { words: ["chinese"], avoid: ["soy"] }],
    ["jain food, gluten free", { words: [], avoid: ["gluten"] }],
    ["allergic to peanuts, tree nuts and milk", { words: [], avoid: ["dairy", "peanut", "tree_nut"] }],
    ["no peanuts, spicy noodles", { words: ["noodles"], avoid: ["peanut"], minSpice: 3 }],
    ["within 30 minutes", { words: [], avoid: [], maxEta: 30 }],
    ["non-veg biryani", { words: ["biryani"], avoid: [], nonvegOnly: true }],
    ["biryani without mushrooms", { words: ["biryani"], avoid: ["mushroom"] }],
  ])("%s", (text, expected) => expect(parseQuery(text)).toEqual(expected));
  test("words match from the start of a word", () => {
    expect(matchesWords(["biryani"], "Hyderabadi Chicken Biryani (Large)")).toBe(true);
    expect(matchesWords(["ice"], "Jeera Rice")).toBe(false);
    expect(matchesWords(["spice", "house", "7"], "Spice House 77")).toBe(false);
  });
});

test("travel time is rounded up at 25 km/h", () => {
  expect(travelMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
  // One degree of latitude is 111.19 km, which takes 266.9 minutes.
  expect(travelMinutes({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBe(267);
});
