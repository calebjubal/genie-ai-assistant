/** Creates the tables, loads the dataset and adds the demo users. Run with `npm run db:setup`. */
import { mkdir } from "node:fs/promises";
import { LOCAL_DATA_DIR, type Db } from "@/db/client";
import * as schema from "@/db/schema";
import { seedCatalogue, seedDemoUsers } from "@/db/seed";

const migrationsFolder = "src/db/migrations";

async function open(): Promise<{ db: Db; close: () => Promise<void>; where: string }> {
  // Migrations need a direct connection. Neon's pooler does not keep the session they use.
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new Pool({ connectionString: url, max: 1 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder });
    return { db: db as unknown as Db, close: () => pool.end(), where: new URL(url).hostname };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  await mkdir(LOCAL_DATA_DIR, { recursive: true });
  const client = new PGlite(LOCAL_DATA_DIR);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close(), where: LOCAL_DATA_DIR };
}

const { db, close, where } = await open();
const loaded = await seedCatalogue(db);
const password = process.env.DEMO_PASSWORD;
const demo = password ? `${await seedDemoUsers(db, password)} new demo users` : "no demo users, because DEMO_PASSWORD is not set";
await close();
console.log(`Database ready at ${where}: ${loaded.restaurants} restaurants, ${loaded.dishes} dishes, ${demo}.`);
