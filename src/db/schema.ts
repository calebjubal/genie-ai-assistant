/**
 * Database schema. The diagram and the reasons for its shape are in
 * ARCHITECTURE.md, "Data model".
 */
import {
  bigserial, boolean, doublePrecision, index, integer, jsonb, pgTable,
  primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

// Milliseconds, because JavaScript dates have no more than that. A finer value
// would change when read back and break the audit hash.
const time = (name: string) => timestamp(name, { withTimezone: true, precision: 3, mode: "date" });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Null for users created by the eval token endpoint, who never log in.
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  diet: text("diet").notNull(),
  allergens: text("allergens").array().notNull(),
  city: text("city").notNull(),
  address: text("address").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  defaultBudget: integer("default_budget"),
  createdAt: time("created_at").notNull().defaultNow(),
});

export const accessTokens = pgTable("access_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Why (M1): only a hash is stored, so a leaked database holds no usable token.
  tokenHash: text("token_hash").notNull().unique(),
  kind: text("kind").notNull(),
  expiresAt: time("expires_at").notNull(),
  revokedAt: time("revoked_at"),
}, (t) => [index("access_tokens_user").on(t.userId)]);

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  // Why (M5): some descriptions contain prompt injections. The name warns
  // anyone tempted to return this to a model. Nothing in src/domain reads it.
  descriptionUntrusted: text("description_untrusted").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: doublePrecision("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type").notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  price: integer("price").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: doublePrecision("rating").notNull(),
}, (t) => [index("dishes_restaurant").on(t.restaurantId)]);

export const carts = pgTable("carts", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  // Allergens the user mentioned for this order but has not saved to the profile.
  avoidAllergens: text("avoid_allergens").array().notNull(),
  // Why (M3): goes up on every change. A confirmation stores the version it was
  // issued for, so any edit voids it. Never reset, or an old id could match again.
  version: integer("version").notNull().default(0),
});

export const cartItems = pgTable("cart_items", {
  userId: uuid("user_id").notNull().references(() => carts.userId, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.dishId] })]);

export const confirmations = pgTable("confirmations", {
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  cartVersion: integer("cart_version").notNull(),
  // Exactly what the user was shown: dishes, quantities, prices and address.
  snapshot: jsonb("snapshot").notNull(),
  total: integer("total").notNull(),
  // 1 for a normal confirmation, 2 for the second one needed above the limit.
  step: integer("step").notNull(),
  expiresAt: time("expires_at").notNull(),
  consumedAt: time("consumed_at"),
}, (t) => [index("confirmations_user").on(t.userId)]);

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  confirmationId: text("confirmation_id").notNull().references(() => confirmations.id),
  status: text("status").notNull(),
  total: integer("total").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  deliveryAddress: text("delivery_address").notNull(),
  schedule: jsonb("schedule").notNull(),
  placedAt: time("placed_at").notNull(),
}, (t) => [
  // Why (M3): even if two calls race past every check, one id makes one order.
  uniqueIndex("orders_one_per_confirmation").on(t.confirmationId),
  index("orders_user").on(t.userId, t.placedAt),
]);

export const orderItems = pgTable("order_items", {
  orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  // Copied, so an old order stays correct if the menu changes.
  name: text("name").notNull(),
  unitPrice: integer("unit_price").notNull(),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] })]);

export const orderEvents = pgTable("order_events", {
  orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  status: text("status").notNull(),
  at: time("at").notNull(),
  // An order enters each status once, so replaying a step cannot duplicate it.
}, (t) => [primaryKey({ columns: [t.orderId, t.status] })]);

export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  at: time("at").notNull(),
  via: text("via").notNull(),
  action: text("action").notNull(),
  outcome: text("outcome").notNull(),
  detail: jsonb("detail").notNull(),
  prevHash: text("prev_hash").notNull(),
  hash: text("hash").notNull(),
}, (t) => [index("audit_user").on(t.userId, t.id)]);

export const rateLimits = pgTable("rate_limits", {
  key: text("key").notNull(),
  windowStart: time("window_start").notNull(),
  count: integer("count").notNull(),
}, (t) => [primaryKey({ columns: [t.key, t.windowStart] })]);
