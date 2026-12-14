// Jest global setup for real-database suites. Plain JS so Jest can load it
// without a transform.
//
// Builds one migrated template database per namespace, then clones one
// database per Jest worker from it. Namespaces (TEST_DB_NAMESPACE, set by each
// Jest config) keep suites that Turborepo runs in parallel from colliding.
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const MIGRATIONS = fileURLToPath(new URL("../../db/migrations", import.meta.url));

function requireEnv(name, hint) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: ${hint}`);
  return value;
}

export function dbName(namespace, suffix) {
  if (!/^[a-z0-9_]+$/.test(namespace)) {
    throw new Error(`TEST_DB_NAMESPACE must be lowercase letters, digits or _: got "${namespace}"`);
  }
  return `sitehaus_test_${namespace}_${suffix}`;
}

function withDatabase(serverUrl, database) {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function recreate(admin, name, template) {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(
    template ? `CREATE DATABASE "${name}" TEMPLATE "${template}"` : `CREATE DATABASE "${name}"`,
  );
}

export default async function globalSetup(globalConfig) {
  const serverUrl = requireEnv(
    "TEST_DATABASE_URL",
    "point it at a Postgres server for test databases (any database name; the user needs CREATEDB)",
  );
  const namespace = requireEnv(
    "TEST_DB_NAMESPACE",
    "each Jest config that uses the test database must set it at load time",
  );
  const template = dbName(namespace, "template");

  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await recreate(admin, template);

    const migrator = new pg.Client({ connectionString: withDatabase(serverUrl, template) });
    await migrator.connect();
    try {
      await migrate(drizzle(migrator), { migrationsFolder: MIGRATIONS });
    } finally {
      await migrator.end();
    }

    const workers = Math.max(1, globalConfig.maxWorkers ?? 1);
    for (let n = 1; n <= workers; n++) {
      await recreate(admin, dbName(namespace, n), template);
    }
  } finally {
    await admin.end();
  }
}
