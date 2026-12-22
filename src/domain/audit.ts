/**
 * A per-user record of every change that was allowed or refused.
 *
 * Why: when someone asks "why did it order that?", the answer should come from
 * a record and not from a model's memory. Each row carries the hash of the row
 * before it, so an edited or deleted row is detectable. The hash-chained trail
 * is a pattern shared by copyhold, warden and nightclerk (see ARCHITECTURE.md).
 *
 * Limit: the hashes are not signed. Someone with write access to the database
 * could rebuild the whole chain, and removing the newest rows leaves no gap.
 */
import { createHash } from "node:crypto";
import { asc, desc, eq } from "drizzle-orm";
import { auditLog } from "@/db/schema";
import type { Db } from "@/db/client";
import type { Ctx, Tx } from "./context";
import type { Result } from "./result";

const FIRST = "0".repeat(64);

/** JSON with sorted keys, because Postgres does not keep the key order of jsonb. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

interface Entry { userId: string; at: Date; via: string; action: string; outcome: string; detail: unknown }
// Fields are picked by name, because a row read back also has an id and the hashes.
const hashOf = (prev: string, { userId, at, via, action, outcome, detail }: Entry) => createHash("sha256")
  .update(prev + canonical({ userId, at: at.toISOString(), via, action, outcome, detail })).digest("hex");

/** Must run inside withUserLock, or two rows could follow the same one. */
export async function record(tx: Tx, ctx: Ctx, action: string, result: Result<unknown>, detail: Record<string, unknown>) {
  const [last] = await tx.select({ hash: auditLog.hash }).from(auditLog)
    .where(eq(auditLog.userId, ctx.userId)).orderBy(desc(auditLog.id)).limit(1);
  const entry: Entry = {
    userId: ctx.userId, at: ctx.now(), via: ctx.via, action,
    outcome: result.ok ? "allowed" : "refused",
    detail: result.ok ? detail : { ...detail, code: result.code, reason: result.message },
  };
  const prevHash = last?.hash ?? FIRST;
  await tx.insert(auditLog).values({ ...entry, prevHash, hash: hashOf(prevHash, entry) });
}

export async function readAudit(db: Db, userId: string) {
  const rows = await db.select().from(auditLog).where(eq(auditLog.userId, userId)).orderBy(asc(auditLog.id));
  let prev = FIRST;
  let brokenAt: number | null = null;
  for (const row of rows) {
    if (row.prevHash !== prev || row.hash !== hashOf(prev, row)) { brokenAt = row.id; break; }
    prev = row.hash;
  }
  return {
    intact: brokenAt === null,
    broken_at: brokenAt,
    entries: rows.map(({ id, at, via, action, outcome, detail, hash }) => ({ id, at, via, action, outcome, detail, hash })),
  };
}
