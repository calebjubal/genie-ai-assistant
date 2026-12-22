/**
 * Input shapes, shared by the REST API and the MCP tools so both accept the
 * same things. The descriptions are what a model reads.
 */
import { z } from "zod";
import { MAX_QUANTITY } from "./policy";
import { normaliseAllergens, normaliseCity, normaliseDiet } from "./profile";

const allergens = z.array(z.string().max(40)).max(30);
const dishId = z.string().max(40).describe("Dish id such as D0001, from search_restaurants or get_menu");

export const searchInput = z.object({
  query: z.string().max(200).optional().describe("Dish, cuisine or restaurant name, for example 'chicken biryani'"),
  cuisine: z.string().max(60).optional().describe("South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts or Seafood"),
  veg_only: z.boolean().optional().describe("Only vegetarian dishes. The user's own diet is always applied"),
  max_price: z.number().positive().optional().describe("Highest price per dish in rupees"),
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating"),
  max_eta_minutes: z.number().positive().optional().describe("Longest delivery time in minutes"),
  min_spice: z.number().int().min(0).max(5).optional().describe("0 is mild, 5 is very hot. Use 3 or more for 'spicy'"),
  max_spice: z.number().int().min(0).max(5).optional(),
  avoid_allergens: allergens.optional().describe("Allergens mentioned in this request. The profile's allergens are always applied"),
  sort: z.enum(["best", "price", "eta", "rating"]).optional(),
  limit: z.number().int().min(1).max(20).optional().describe("Most restaurants to return. Default 5"),
});
export type SearchInput = z.infer<typeof searchInput>;

export const addInput = z.object({
  dish_id: dishId,
  quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1),
  avoid_allergens: allergens.optional().describe("Allergens the user mentioned in chat. They apply until this order is placed"),
  replace_cart: z.boolean().optional().describe("Empty a cart from another restaurant first. Only after the user agrees"),
});
export const updateInput = z.object({
  dish_id: dishId,
  quantity: z.number().int().min(0).max(MAX_QUANTITY).describe("New quantity. 0 removes the dish"),
});
export const previewInput = z.object({
  max_total: z.number().positive().optional().describe("Spending limit the user gave for this order, in rupees"),
});
export const placeInput = z.object({
  confirmation_id: z.string().max(80).describe("The id from preview_order, used only after the user has said yes"),
});

const diet = z.string().max(30).transform((value, ctx) => {
  const found = normaliseDiet(value);
  if (!found) { ctx.addIssue("diet must be veg, jain, eggetarian or nonveg"); return z.NEVER; }
  return found;
});
const city = z.string().max(40).transform((value, ctx) => {
  const found = normaliseCity(value);
  if (!found) { ctx.addIssue("city must be Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune"); return z.NEVER; }
  return found;
});
const allergenList = allergens.transform(normaliseAllergens);
const budget = z.number().int().positive().max(1_000_000).nullable();

/** The body of POST /api/eval/token. The field names are fixed by the brief. */
export const evalProfileInput = z.object({
  diet, city, allergens: allergenList.default([]), budget: budget.optional(),
});

const profileFields = {
  name: z.string().trim().min(1).max(80),
  diet, city, allergens: allergenList,
  address: z.string().trim().min(3).max(200),
  budget,
};
export const signupInput = z.object({
  ...profileFields,
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(10).max(200),
  allergens: allergenList.default([]),
  budget: budget.default(null),
});
export type SignupInput = z.infer<typeof signupInput>;
export const loginInput = z.object({ email: z.string().max(200).transform((e) => e.toLowerCase()), password: z.string().max(200) });
export const profilePatchInput = z.object(profileFields).partial();
