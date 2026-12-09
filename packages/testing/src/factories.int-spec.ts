import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import { verify } from "@node-rs/argon2";
import { createTestDb, resetDb } from "./db";
import { createClient, createSession, createUser } from "./factories";

const { db, close } = createTestDb();

beforeEach(() => resetDb(db));
afterAll(() => close());

describe("factories", () => {
  it("createClient makes unique, third-party clients by default", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    expect(a.key).not.toBe(b.key);
    expect(a.firstParty).toBe(false);
  });

  it("createClient applies overrides", async () => {
    const c = await createClient(db, { key: "dashboard", firstParty: true });
    expect(c.key).toBe("dashboard");
    expect(c.firstParty).toBe(true);
  });

  it("createUser stores a verifiable password hash", async () => {
    const u = await createUser(db, { password: "s3cret-Pass" });
    const pc = await db.query.passwordCredentialsTable.findFirst({
      where: (t, { eq }) => eq(t.userId, u.id),
    });
    expect(await verify(pc!.passwordHash, "s3cret-Pass")).toBe(true);
    expect(u.password).toBe("s3cret-Pass");
    expect(u.isVerified).toBe(true);
    expect(u.status).toBe("active");
  });

  it("createUser makes unique emails", async () => {
    const a = await createUser(db);
    const b = await createUser(db);
    expect(a.email).not.toBe(b.email);
  });

  it("createSession links user, client and a device", async () => {
    const c = await createClient(db);
    const u = await createUser(db);
    const s = await createSession(db, { userId: u.id, clientId: c.id });
    expect(s.userId).toBe(u.id);
    expect(s.clientId).toBe(c.id);
    expect(s.deviceId).toBeTruthy();
    expect(s.revokedAt).toBeNull();
    expect(s.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });
});
