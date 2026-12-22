/** What every domain function needs: the database, who is asking, and the time. */
import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { carts, users } from "@/db/schema";
import type { Diet } from "./profile";

export interface Ctx {
  db: Db;
  /** Always from the verified token, never from the request body or a model. */
  userId: string;
  /** Which door the request came through. Recorded in the audit log. */
  via: "web" | "api" | "mcp" | "genie";
  /** Replaceable, so tests can move time without waiting. */
  now: () => Date;
}

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export async function loadUser(db: Db | Tx, userId: string) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new Error("The user for this token no longer exists");
  return { ...user, diet: user.diet as Diet };
}
export type User = Awaited<ReturnType<typeof loadUser>>;

/**
 * Runs `work` while holding a lock on the user's cart row.
 *
 * Why (M3): "check, then order" is only safe if nothing changes in between. One
 * lock per user puts their cart edits, checkouts and cancellations in a queue,
 * and never makes one user wait for another.
 */
export function withUserLock<T>(ctx: Ctx, work: (tx: Tx) => Promise<T>): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await tx.select({ id: carts.userId }).from(carts).where(eq(carts.userId, ctx.userId)).for("update");
    return work(tx);
  });
}
