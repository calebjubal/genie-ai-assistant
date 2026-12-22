/**
 * One database handle for the whole app.
 *
 * With DATABASE_URL it uses `pg` and a pool, which Neon recommends on Vercel.
 * Without it, it runs PGlite (Postgres inside Node), so a fresh clone needs no
 * account. Both speak the same SQL, so the domain code cannot tell them apart.
 */
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const LOCAL_DATA_DIR = ".data/pg";

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const [{ Pool }, { drizzle }, { attachDatabasePool }] = await Promise.all([
      import("pg"), import("drizzle-orm/node-postgres"), import("@vercel/functions"),
    ]);
    const pool = new Pool({ connectionString: url, max: 5 });
    // Closes idle connections before Vercel suspends the function.
    attachDatabasePool(pool);
    return drizzle(pool, { schema }) as unknown as Db;
  }
  if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Vercel has no permanent disk, so the local database cannot be used there.");
  }
  const [{ PGlite }, { drizzle }, { mkdir }] = await Promise.all([
    import("@electric-sql/pglite"), import("drizzle-orm/pglite"), import("node:fs/promises"),
  ]);
  await mkdir(LOCAL_DATA_DIR, { recursive: true });
  return drizzle(new PGlite(LOCAL_DATA_DIR), { schema }) as unknown as Db;
}

// Why: Next.js reloads modules during development. Without a global, every edit
// would open the database again, and PGlite allows only one process per folder.
const cache = globalThis as unknown as { twiggyDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  cache.twiggyDb ??= connect().catch((error) => {
    cache.twiggyDb = undefined;
    throw error;
  });
  return cache.twiggyDb;
}
