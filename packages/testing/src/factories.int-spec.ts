import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import { verify } from "@node-rs/argon2";
import { createHash } from "node:crypto";
import { createTestDb, resetDb } from "./db";
import { sql } from "@site-haus/db";
import {
  assignRole,
  createClient,
  createInvite,
  createProject,
  createRedirectUri,
  createRole,
  createSession,
  createTicket,
  createUser,
} from "./factories";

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

  it("createRole grants its perms to an assigned user", async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    const role = await createRole(db, { clientId: client.id, perms: ["sessions:read"] });
    await assignRole(db, { userId: user.id, clientId: client.id, roleId: role.id });

    const { rows } = await db.execute<{ perm: string }>(sql`
      select rp.perm from user_roles ur
      join role_permissions rp on rp.role_id = ur.role_id
      where ur.user_id = ${user.id} and ur.client_id = ${client.id}`);
    expect(rows.map((r) => r.perm)).toEqual(["sessions:read"]);
  });

  it("createRole works again after resetDb", async () => {
    const first = await createClient(db);
    await createRole(db, { clientId: first.id, perms: ["sessions:read"] });
    await resetDb(db);
    const second = await createClient(db);
    await expect(
      createRole(db, { clientId: second.id, perms: ["sessions:read"] }),
    ).resolves.toMatchObject({ clientId: second.id });
  });

  it("createRedirectUri registers a uri for the client", async () => {
    const client = await createClient(db);
    await createRedirectUri(db, { clientId: client.id, uri: "https://app.test/cb" });
    const rows = await db.query.clientRedirectUrisTable.findMany({
      where: (t, { eq }) => eq(t.clientId, client.id),
    });
    expect(rows.map((r) => r.uri)).toEqual(["https://app.test/cb"]);
  });

  it("createInvite stores a hash, not the code", async () => {
    const client = await createClient(db);
    const { invite, code } = await createInvite(db, {
      clientId: client.id,
      email: "New@Test.Local",
    });
    expect(invite.codeHash).toBe(createHash("sha256").update(code).digest("base64url"));
    expect(invite.codeHash).not.toBe(code);
    expect(invite.email).toBe("new@test.local");
  });

  it("createTicket links to its project", async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    const project = await createProject(db, { clientId: client.id });
    const ticket = await createTicket(db, { projectId: project.id, authorId: user.id });
    expect(ticket.projectId).toBe(project.id);
    expect(project.clientId).toBe(client.id);
  });
});
