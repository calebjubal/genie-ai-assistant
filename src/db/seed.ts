/** Loads the supplied dataset and the demo users. Safe to run again. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { createUser, hashPassword } from "@/domain/users";
import type { Db } from "./client";
import { dishes, restaurants } from "./schema";

// Why: checked on load, so a damaged file stops here with a clear message and
// not later as a dish with no allergens.
const restaurantFile = z.array(z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), description: z.string(),
  lat: z.number(), lng: z.number(), rating: z.number(), open_hours: z.string(), is_open: z.boolean(), price_band: z.number(),
}));
const dishFile = z.array(z.object({
  id: z.string(), restaurant_id: z.string(), name: z.string(), veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(), spice_level: z.number(),
  allergens: z.array(z.enum(["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"])),
  price: z.number().int(), prep_minutes: z.number().int(), rating: z.number(),
}));

const load = async <T>(schema: z.ZodType<T>, file: string): Promise<T> =>
  schema.parse(JSON.parse(await readFile(path.join(process.cwd(), file), "utf8")));

/** On a repeat run, overwrite every column except the id. */
function overwrite(table: PgTable) {
  return Object.fromEntries(Object.entries(getTableColumns(table)).filter(([key]) => key !== "id")
    .map(([key, column]) => [key, sql.raw(`excluded."${column.name}"`)]));
}

export async function seedCatalogue(db: Db) {
  const [places, food] = await Promise.all([load(restaurantFile, "restaurants.json"), load(dishFile, "dishes.json")]);
  await db.insert(restaurants).values(places.map((r) => ({
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, descriptionUntrusted: r.description, lat: r.lat, lng: r.lng,
    rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
  }))).onConflictDoUpdate({ target: restaurants.id, set: overwrite(restaurants) });
  const rows = food.map((d) => ({
    id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
  }));
  // In batches, because Postgres allows 65,535 values in one statement.
  for (let i = 0; i < rows.length; i += 1000) {
    await db.insert(dishes).values(rows.slice(i, i + 1000)).onConflictDoUpdate({ target: dishes.id, set: overwrite(dishes) });
  }
  return { restaurants: places.length, dishes: rows.length };
}

const DEMO_USERS = [
  { email: "veg@twiggy.test", name: "Asha", diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 },
  { email: "jain@twiggy.test", name: "Jinesh", diet: "jain", allergens: ["gluten"], city: "Mumbai", budget: 500 },
  { email: "egg@twiggy.test", name: "Esha", diet: "eggetarian", allergens: [], city: "Hyderabad", budget: 500 },
  { email: "nonveg@twiggy.test", name: "Naveen", diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 800 },
] as const;

export async function seedDemoUsers(db: Db, password: string) {
  const passwordHash = await hashPassword(password);
  let created = 0;
  for (const user of DEMO_USERS) {
    if (await createUser(db, { ...user, allergens: [...user.allergens], passwordHash })) created++;
  }
  return created;
}
