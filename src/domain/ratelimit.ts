/** Fixed-window request counting, shared by every copy of the app. */
import { and, eq, lt, sql } from "drizzle-orm";
import { rateLimits } from "@/db/schema";
import type { Db } from "@/db/client";

/** Counts one request. Returns false once `limit` is passed in the current minute. */
export async function withinLimit(db: Db, key: string, limit: number, now: Date): Promise<boolean> {
  const windowStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const [row] = await db.insert(rateLimits).values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  // The first request of a new window clears old rows for that key, so no cleanup job is needed.
  if (row!.count === 1) await db.delete(rateLimits).where(and(eq(rateLimits.key, key), lt(rateLimits.windowStart, windowStart)));
  return row!.count <= limit;
}
