/**
 * Orders after they are placed, including the simulator that moves them along.
 *
 * Why there is no background worker: Vercel runs code only while handling a
 * request. The due time of every step is fixed when the order is placed, and
 * whoever reads the order first applies the steps that are due, with the time
 * they were due. The history is the same as if a worker had been running.
 */
import { and, asc, desc, eq } from "drizzle-orm";
import { orderEvents, orderItems, orders, restaurants } from "@/db/schema";
import { record } from "./audit";
import { withUserLock, type Ctx, type Tx } from "./context";
import { ok, refuse, type Result } from "./result";

export const STEPS = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
type Step = (typeof STEPS)[number];
export type OrderStatus = "PLACED" | Step | "CANCELLED";
export type Schedule = Record<Step, string>;

/** Real milliseconds per simulated minute. */
function simulatedMinute(): number {
  const seconds = Number(process.env.SIM_SECONDS_PER_MINUTE ?? 5);
  return (Number.isFinite(seconds) && seconds > 0 ? seconds : 5) * 1000;
}

/** Food leaves at `prep` and arrives at `eta`, so the simulation keeps the promise made in the preview. */
export function makeSchedule(placedAt: Date, prepMinutes: number, etaMinutes: number): Schedule {
  const at = (minutes: number) => new Date(placedAt.getTime() + minutes * simulatedMinute()).toISOString();
  return {
    ACCEPTED: at(1),
    PREPARING: at(Math.min(5, prepMinutes / 2)),
    OUT_FOR_DELIVERY: at(prepMinutes),
    DELIVERED: at(etaMinutes),
  };
}

type OrderRow = typeof orders.$inferSelect;

const isFinished = (status: string) => status === "DELIVERED" || status === "CANCELLED";

async function applyDueSteps(tx: Tx, order: OrderRow, now: Date): Promise<OrderRow> {
  if (isFinished(order.status)) return order;
  const schedule = order.schedule as Schedule;
  const due = STEPS.slice(STEPS.indexOf(order.status as Step) + 1).filter((step) => new Date(schedule[step]) <= now);
  if (due.length === 0) return order;
  await tx.insert(orderEvents)
    .values(due.map((status) => ({ orderId: order.id, status, at: new Date(schedule[status]) }))).onConflictDoNothing();
  const status = due.at(-1)!;
  await tx.update(orders).set({ status }).where(eq(orders.id, order.id));
  return { ...order, status };
}

async function lockOrder(tx: Tx, ctx: Ctx, orderId: string) {
  // Why (M1): the user id is part of the lookup. Another user's order is "not
  // found", which also avoids confirming that the id exists.
  const [order] = await tx.select().from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, ctx.userId))).for("update");
  return order && applyDueSteps(tx, order, ctx.now());
}

const notFound = (orderId: string) => refuse("NOT_FOUND", `You have no order ${orderId}.`);

async function describeOrder(tx: Tx, order: OrderRow, now: Date) {
  const [restaurant] = await tx.select({ id: restaurants.id, name: restaurants.name }).from(restaurants).where(eq(restaurants.id, order.restaurantId));
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).orderBy(asc(orderItems.dishId));
  const events = await tx.select().from(orderEvents).where(eq(orderEvents.orderId, order.id)).orderBy(asc(orderEvents.at));
  const schedule = order.schedule as Schedule;
  const next = isFinished(order.status) ? undefined : STEPS[STEPS.indexOf(order.status as Step) + 1];
  const remaining = (new Date(schedule.DELIVERED).getTime() - now.getTime()) / simulatedMinute();
  return {
    order_id: order.id,
    status: order.status as OrderStatus,
    restaurant: { restaurant_id: restaurant!.id, name: restaurant!.name },
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice })),
    total: order.total,
    delivery_address: order.deliveryAddress,
    placed_at: order.placedAt.toISOString(),
    eta_minutes: order.etaMinutes,
    minutes_remaining: isFinished(order.status) ? 0 : Math.max(0, Math.ceil(remaining)),
    can_cancel: canCancel(order.status),
    history: events.map((e) => ({ status: e.status, at: e.at.toISOString() })),
    next_step: next ? { status: next, due_at: schedule[next] } : null,
  };
}
export type OrderView = Awaited<ReturnType<typeof describeOrder>>;

export function trackOrder(ctx: Ctx, orderId: string): Promise<Result<OrderView>> {
  return ctx.db.transaction(async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    return order ? ok(await describeOrder(tx, order, ctx.now())) : notFound(orderId);
  });
}

export function listOrders(ctx: Ctx, limit = 20): Promise<Result<OrderView[]>> {
  return ctx.db.transaction(async (tx) => {
    const rows = await tx.select().from(orders).where(eq(orders.userId, ctx.userId))
      .orderBy(desc(orders.placedAt)).limit(limit).for("update");
    const views: OrderView[] = [];
    for (const row of rows) views.push(await describeOrder(tx, await applyDueSteps(tx, row, ctx.now()), ctx.now()));
    return ok(views);
  });
}

const canCancel = (status: string) => status === "PLACED" || status === "ACCEPTED";

export function cancelOrder(ctx: Ctx, orderId: string): Promise<Result<OrderView>> {
  return withUserLock(ctx, async (tx) => {
    const result = await cancel(tx, ctx, orderId);
    await record(tx, ctx, "cancel_order", result, { order_id: orderId });
    return result;
  });
}

async function cancel(tx: Tx, ctx: Ctx, orderId: string): Promise<Result<OrderView>> {
  // Due steps are applied first, so an order cannot be cancelled on the strength
  // of an old status nobody had looked at.
  const order = await lockOrder(tx, ctx, orderId);
  if (!order) return notFound(orderId);
  if (!canCancel(order.status)) {
    return refuse("TOO_LATE_TO_CANCEL", `This order is ${order.status.toLowerCase().replace(/_/g, " ")} and can no longer be cancelled.`);
  }
  await tx.insert(orderEvents).values({ orderId, status: "CANCELLED", at: ctx.now() });
  await tx.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, orderId));
  return ok(await describeOrder(tx, { ...order, status: "CANCELLED" }, ctx.now()));
}

/** Used by checkout, inside its transaction. */
export async function createOrder(tx: Tx, order: OrderRow, items: Omit<typeof orderItems.$inferInsert, "orderId">[]) {
  await tx.insert(orders).values(order);
  await tx.insert(orderItems).values(items.map((item) => ({ ...item, orderId: order.id })));
  await tx.insert(orderEvents).values({ orderId: order.id, status: "PLACED", at: order.placedAt });
  return describeOrder(tx, order, order.placedAt);
}
