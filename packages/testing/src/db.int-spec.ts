import { describe, expect, it } from "@jest/globals";
import { createTestDb, resetDb, SEEDED_TABLES } from "./db";

describe("test database lifecycle", () => {
  it("connects to this worker's database", async () => {
    const { pool, close } = createTestDb();
    const { rows } = await pool.query("select current_database() as name");
    expect(rows[0].name).toBe(`sitehaus_test_testing_${process.env.JEST_WORKER_ID ?? "1"}`);
    await close();
  });

  it("has the migrated schema", async () => {
    const { pool, close } = createTestDb();
    const { rows } = await pool.query("select to_regclass('public.users') as t");
    expect(rows[0].t).toBe("users");
    await close();
  });

  it("resetDb empties every table except migration-seeded reference tables", async () => {
    const { db, pool, close } = createTestDb();
    await pool.query("insert into clients (key, name, audience) values ('k', 'n', 'a')");

    await resetDb(db);

    const { rows } = await pool.query(
      `
      select coalesce(sum((xpath('/row/c/text()',
        query_to_xml(format('select count(*) as c from %I', tablename), false, true, '')))[1]::text::int), 0) as total
      from pg_tables where schemaname = 'public' and tablename <> all($1)`,
      [[...SEEDED_TABLES]],
    );
    expect(Number(rows[0].total)).toBe(0);
    await close();
  });

  it("resetDb keeps the core module row that migration 0004 seeds", async () => {
    const { db, pool, close } = createTestDb();

    await resetDb(db);

    const { rows } = await pool.query(
      "select key, is_core from permission_modules where key = 'iam'",
    );
    expect(rows).toEqual([{ key: "iam", is_core: true }]);
    await close();
  });
});
