import { randomBytes } from "node:crypto";
import { hash } from "@node-rs/argon2";
import {
  clientsTable,
  devicesTable,
  passwordCredentialsTable,
  sessionsTable,
  usersTable,
  type Db,
} from "@site-haus/db";

// Factories insert real rows with sensible defaults and return them. Later
// phases add their own here when they first need them.

let counter = 0;
const next = () => ++counter;

const DAY_MS = 24 * 60 * 60 * 1000;

// argon2id (the library default) like production, with cheaper parameters so tests stay fast.
// Verification reads the parameters from the hash, so the API accepts it.
const TEST_ARGON2 = { memoryCost: 4096, timeCost: 2, parallelism: 1 };

export type ClientRow = typeof clientsTable.$inferSelect;
export type UserRow = typeof usersTable.$inferSelect;
export type SessionRow = typeof sessionsTable.$inferSelect;

export async function createClient(
  db: Db,
  overrides: Partial<typeof clientsTable.$inferInsert> = {},
): Promise<ClientRow> {
  const n = next();
  const [row] = await db
    .insert(clientsTable)
    .values({
      key: `client-${n}`,
      name: `Client ${n}`,
      audience: `client-${n}.test`,
      firstParty: false,
      ...overrides,
    })
    .returning();
  return row!;
}

export async function createUser(
  db: Db,
  overrides: Partial<typeof usersTable.$inferInsert> & { password?: string } = {},
): Promise<UserRow & { password: string }> {
  const { password = "Password123!", ...userOverrides } = overrides;
  const n = next();
  const [user] = await db
    .insert(usersTable)
    .values({
      email: `user-${n}@test.local`,
      firstName: "Test",
      lastName: `User ${n}`,
      isVerified: true,
      status: "active",
      ...userOverrides,
    })
    .returning();
  await db.insert(passwordCredentialsTable).values({
    userId: user!.id,
    passwordHash: await hash(password, TEST_ARGON2),
  });
  return { ...user!, password };
}

export async function createSession(
  db: Db,
  input: { userId: string; clientId: string } & Partial<typeof sessionsTable.$inferInsert>,
): Promise<SessionRow> {
  const [device] = await db.insert(devicesTable).values({ userId: input.userId }).returning();
  const [row] = await db
    .insert(sessionsTable)
    .values({
      deviceId: device!.id,
      refreshHash: randomBytes(32).toString("base64url"),
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
      ...input,
    })
    .returning();
  return row!;
}
