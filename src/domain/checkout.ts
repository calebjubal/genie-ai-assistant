/**
 * Preview, confirm, place.
 *
 * Why the confirmation id lives here and not in a prompt (M3, M5): a prompt can
 * be argued with, a missing database row cannot. The id proves that this user
 * was shown this exact cart, at this price, within the last few minutes. That
 * holds for every client, including assistants whose prompt we do not control.
 */
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { cartItems, confirmations, orders } from "@/db/schema";
import { record } from "./audit";
import { describeCart, loadCart, touchCart, type LoadedCart } from "./cart";
import { withUserLock, type Ctx, type Tx } from "./context";
import { createOrder, makeSchedule, type OrderView } from "./orders";
import { checkCart, HIGH_VALUE_LIMIT, rupees, type Check } from "./policy";
import { ok, refuse, type Refusal, type Result } from "./result";

function confirmationMinutes(): number {
  const minutes = Number(process.env.CONFIRMATION_TTL_MINUTES ?? 10);
  // Why: a typo in a setting must not create confirmations that never expire.
  return Number.isFinite(minutes) && minutes > 0 && minutes <= 60 ? minutes : 10;
}

// Random, so an id cannot be guessed or made up by a model.
const newId = (prefix: string) => `${prefix}_${randomBytes(15).toString("base64url")}`;

const check = (loaded: LoadedCart, maxTotal?: number): Check[] =>
  checkCart({ eater: loaded.eater, restaurant: loaded.restaurant, lines: loaded.lines, total: loaded.total, maxTotal });

function firstFailure(checks: Check[]): Refusal | null {
  const failed = checks.filter((c) => !c.passed);
  const first = failed[0]?.problems[0];
  if (!first) return null;
  return refuse(first.code, first.message, "Fix the cart, then call preview_order again.",
    { problems: failed.flatMap((c) => c.problems.map((p) => p.message)) });
}

/** Everything the user agrees to. If any of it changes, their "yes" no longer counts. */
const snapshotOf = ({ user, restaurant, lines, total }: LoadedCart) => ({
  restaurant_id: restaurant!.id,
  address: user.address,
  items: lines.map((l) => [l.dish.id, l.quantity, l.dish.price] as const),
  total,
});
/** Compared field by field, because Postgres does not keep the key order of jsonb. */
const sameSnapshot = (a: ReturnType<typeof snapshotOf>, b: ReturnType<typeof snapshotOf>) =>
  a.restaurant_id === b.restaurant_id && a.address === b.address && a.total === b.total &&
  JSON.stringify(a.items) === JSON.stringify(b.items);

async function issue(tx: Tx, ctx: Ctx, loaded: LoadedCart, step: 1 | 2) {
  const id = newId("cnf");
  const expiresAt = new Date(ctx.now().getTime() + confirmationMinutes() * 60_000);
  await tx.insert(confirmations).values({
    id, userId: ctx.userId, cartVersion: loaded.cart.version, snapshot: snapshotOf(loaded), total: loaded.total, step, expiresAt,
  });
  return { confirmation_id: id, expires_at: expiresAt.toISOString() };
}

export interface PreviewInput { max_total?: number }

export function previewOrder(ctx: Ctx, input: PreviewInput = {}) {
  return withUserLock(ctx, async (tx) => {
    const result = await preview(tx, ctx, input);
    await record(tx, ctx, "preview_order", result, result.ok
      ? { ...input, total: result.data.total, checks: result.data.checks_passed, confirmation_id: result.data.confirmation_id }
      : { ...input });
    return result;
  });
}

async function preview(tx: Tx, ctx: Ctx, input: PreviewInput) {
  const loaded = await loadCart(tx, ctx.userId);
  const checks = check(loaded, input.max_total);
  const failure = firstFailure(checks);
  if (failure) return failure;
  const needsSecond = loaded.total > HIGH_VALUE_LIMIT;
  return ok({
    ...describeCart(loaded),
    delivery_address: loaded.user.address,
    checks_passed: checks.map((c) => c.name),
    needs_second_confirmation: needsSecond,
    ...(await issue(tx, ctx, loaded, 1)),
    next_step: "Show the user the items, total, address and delivery time. Call place_order only after they say yes."
      + (needsSecond ? ` The total is above ${rupees(HIGH_VALUE_LIMIT)}, so they will be asked twice.` : ""),
  });
}

export type PlaceOutcome =
  | { status: "placed"; order: OrderView }
  | { status: "needs_second_confirmation"; total: number; confirmation_id: string; expires_at: string; next_step: string };

export function placeOrder(ctx: Ctx, confirmationId: string): Promise<Result<PlaceOutcome>> {
  return withUserLock(ctx, async (tx) => {
    const result = await place(tx, ctx, confirmationId);
    await record(tx, ctx, "place_order", result, {
      confirmation_id: confirmationId,
      ...(result.ok && { status: result.data.status }),
      ...(result.ok && result.data.status === "placed" && { order_id: result.data.order.order_id, total: result.data.order.total }),
    });
    return result;
  });
}

async function place(tx: Tx, ctx: Ctx, confirmationId: string): Promise<Result<PlaceOutcome>> {
  const again = "Call preview_order and show the user the new summary.";
  const [confirmation] = await tx.select().from(confirmations)
    .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, ctx.userId)));
  if (!confirmation) return refuse("CONFIRMATION_INVALID", "This confirmation id is not valid.", again);
  if (confirmation.consumedAt) {
    const [existing] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.confirmationId, confirmationId));
    return refuse("CONFIRMATION_USED", existing ? `This confirmation was already used for order ${existing.id}.` : "This confirmation was already used.",
      existing ? "Do not order again. Use track_order for its status." : again, existing && { order_id: existing.id });
  }
  const now = ctx.now();
  if (confirmation.expiresAt <= now) return refuse("CONFIRMATION_EXPIRED", "This confirmation has expired.", again);

  // Why: the rules run again now, because the profile, prices or opening status
  // may have changed since the preview.
  const loaded = await loadCart(tx, ctx.userId);
  const changed = refuse("CART_CHANGED", "The order changed after this preview, so the confirmation no longer applies.", again);
  if (confirmation.cartVersion !== loaded.cart.version) return changed;
  const failure = firstFailure(check(loaded));
  if (failure) return failure;
  if (!sameSnapshot(confirmation.snapshot as ReturnType<typeof snapshotOf>, snapshotOf(loaded))) return changed;

  await tx.update(confirmations).set({ consumedAt: now }).where(eq(confirmations.id, confirmationId));

  if (loaded.total > HIGH_VALUE_LIMIT && confirmation.step === 1) {
    return ok({
      status: "needs_second_confirmation", total: loaded.total, ...(await issue(tx, ctx, loaded, 2)),
      next_step: `Nothing has been ordered yet. Tell the user the total is ${rupees(loaded.total)} and ask them to confirm again. Call place_order with this new id only after a second yes.`,
    });
  }

  const prep = Math.max(...loaded.lines.map((l) => l.dish.prepMinutes));
  const order = await createOrder(tx, {
    id: newId("ord"), userId: ctx.userId, restaurantId: loaded.restaurant!.id, confirmationId, status: "PLACED",
    total: loaded.total, etaMinutes: loaded.etaMinutes!, deliveryAddress: loaded.user.address,
    schedule: makeSchedule(now, prep, loaded.etaMinutes!), placedAt: now,
  }, loaded.lines.map(({ dish, quantity }) => ({ dishId: dish.id, name: dish.name, unitPrice: dish.price, quantity })));

  await tx.delete(cartItems).where(eq(cartItems.userId, ctx.userId));
  await touchCart(tx, loaded, { restaurantId: null, avoidAllergens: [] });
  return ok({ status: "placed", order });
}

