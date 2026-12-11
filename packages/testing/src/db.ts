import { createDb, type Db } from "@site-haus/db";
import { sql } from "drizzle-orm";
import pg from "pg";

/** Name of a test database in the current namespace (see jest/global-setup.mjs). */
export function testDbName(n: string | number): string {
  const namespace = process.env.TEST_DB_NAMESPACE;
  if (!namespace) {
    throw new Error("TEST_DB_NAMESPACE is not set: the Jest config must set it at load time");
  }
  return `sitehaus_test_${namespace}_${n}`;
}

/** Connection string for this Jest worker's test database. */
export function testDatabaseUrl(workerId?: string): string {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) {
    throw new Error(
      "TEST_DATABASE_URL is not set: point it at a Postgres server for test databases",
    );
  }
  const url = new URL(server);
  url.pathname = `/${testDbName(workerId ?? process.env.JEST_WORKER_ID ?? "1")}`;
  return url.toString();
}

export function createTestDb(): { db: Db; pool: pg.Pool; close(): Promise<void> } {
  const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 5 });
  return { db: createDb(pool), pool, close: () => pool.end() };
}

/**
 * Tables whose rows are seeded by migrations and that the app needs at runtime.
 * resetDb leaves these alone. A migration that seeds a new table must add it here.
 */
export const SEEDED_TABLES: readonly string[] = ["permission_modules"]; // migration 0004: core "iam" module

/**
 * Empty every table in the public schema (tables added by future migrations
 * included), except SEEDED_TABLES. The drizzle schema, which records applied
 * migrations, is untouched.
 */
export async function resetDb(db: Db): Promise<void> {
  const result = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public'`,
  );
  const tables = result.rows
    .filter((r) => !SEEDED_TABLES.includes(r.tablename))
    .map((r) => `"public"."${r.tablename.replace(/"/g, '""')}"`);
  if (tables.length === 0) return;
  await db.execute(sql.raw(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`));
}
