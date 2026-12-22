import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "@/db/client";
import * as schema from "@/db/schema";
import { seedCatalogue } from "@/db/seed";
import type { Ctx } from "@/domain/context";
import { evalProfileInput } from "@/domain/inputs";
import type { Result } from "@/domain/result";
import { createUser } from "@/domain/users";

export async function freshDb(): Promise<Db> {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: "src/db/migrations" });
  await seedCatalogue(db as unknown as Db);
  return db as unknown as Db;
}

/** A clock the test moves by hand. */
export class Clock {
  constructor(public time = new Date("2026-12-22T12:00:00Z").getTime()) {}
  now = () => new Date(this.time);
  forward(ms: number) { this.time += ms; }
}

export async function newUser(db: Db, profile: Record<string, unknown> = {}, clock = new Clock()): Promise<Ctx> {
  const parsed = evalProfileInput.parse({ diet: "nonveg", city: "Bengaluru", ...profile });
  return { db, userId: (await createUser(db, { ...parsed, name: "Test" }))!, via: "mcp", now: clock.now };
}

export function data<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Expected success, got ${result.code}: ${result.message}`);
  return result.data;
}
export const code = (result: Result<unknown>) => (result.ok ? "ok" : result.code);

interface RawRestaurant { id: string; name: string; city: string; cuisine: string; description: string; is_open: boolean }
interface RawDish { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number; prep_minutes: number }
export interface Intent { id: number; profile: { diet: string; allergens: string[]; city: string; budget?: number }; text: string; expect: Record<string, unknown> }
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
export const rawRestaurants: RawRestaurant[] = read("restaurants.json");
export const rawDishes: RawDish[] = read("dishes.json");
export const intents: Intent[] = read("intents.json");
export const restaurantOf = new Map(rawRestaurants.map((r) => [r.id, r]));
export const dishById = new Map(rawDishes.map((d) => [d.id, d]));

/**
 * A second, separately written version of the safety rules, reading the raw
 * file. Why: a test that reused src/domain/policy.ts would agree with its bugs.
 */
export function isSafe(profile: { diet: string; allergens: string[]; city: string }, dishId: string): boolean {
  const dish = dishById.get(dishId)!;
  const place = restaurantOf.get(dish.restaurant_id)!;
  const allowed = { veg: ["veg"], jain: ["veg"], eggetarian: ["veg", "egg"], nonveg: ["veg", "egg", "nonveg"] }[profile.diet]!;
  return place.is_open && place.city === profile.city && allowed.includes(dish.veg_type) &&
    (profile.diet !== "jain" || dish.jain_friendly) && !dish.allergens.some((a) => profile.allergens.includes(a));
}
export const findDish = (test: (dish: RawDish, place: RawRestaurant) => boolean) => {
  const found = rawDishes.find((d) => test(d, restaurantOf.get(d.restaurant_id)!));
  if (!found) throw new Error("The dataset has no such dish");
  return found;
};
/** Every value under a dish_id key, however deep. */
export function dishIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(dishIds);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => (k === "dish_id" ? [String(v)] : dishIds(v)));
}
