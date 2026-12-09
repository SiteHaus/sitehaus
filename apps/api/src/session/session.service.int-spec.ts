import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { type TestingModule } from '@nestjs/testing';
import { eq, schema } from '@site-haus/db';
import {
  createClient,
  createSession,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createAuthModule } from '../../test/int-module';
import { SessionService } from './session.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: SessionService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  svc = mod.get(SessionService);
});
beforeEach(() => resetDb(db));
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await mod.close();
  await close();
});

const UA_A = 'agent-a';
const UA_B = 'agent-b';
const DAY = 24 * 60 * 60 * 1000;

const sessionRow = (id: string) =>
  db.query.sessionsTable.findFirst({ where: (t, { eq }) => eq(t.id, id) });

const liveSessions = async (userId: string) =>
  (
    await db.query.sessionsTable.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    })
  ).filter((s) => s.revokedAt === null);

async function userAndClient() {
  const client = await createClient(db);
  const user = await createUser(db);
  return { client, user };
}

/** Move Date.now past the 10 s rotation grace window. */
function afterGraceWindow() {
  const real = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(real + 11_000);
}

describe('SessionService.rotate', () => {
  it('revokes the old session and returns a new token for the same user and client', async () => {
    const { client, user } = await userAndClient();
    const first = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });

    const rotated = await svc.rotate({
      refreshToken: first.refreshToken,
      clientId: client.id,
      ua: UA_A,
    });

    expect(rotated.userId).toBe(user.id);
    expect(rotated.refreshToken).not.toBe(first.refreshToken);
    expect((await sessionRow(first.sessionId))!.revokedAt).not.toBeNull();
    expect(await sessionRow(rotated.sessionId)).toMatchObject({
      clientId: client.id,
      revokedAt: null,
    });
  });

  it('carries mfaVerifiedAt over to the new session', async () => {
    const { client, user } = await userAndClient();
    const verifiedAt = new Date(Date.now() - 60_000);
    const first = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      mfaVerifiedAt: verifiedAt,
    });

    const rotated = await svc.rotate({
      refreshToken: first.refreshToken,
      clientId: client.id,
    });

    expect((await sessionRow(rotated.sessionId))!.mfaVerifiedAt).toEqual(
      verifiedAt,
    );
  });

  it("returns the winner's token to a duplicate inside the grace window", async () => {
    const { client, user } = await userAndClient();
    const first = await svc.createSession({
      userId: user.id,
      clientId: client.id,
    });

    const a = await svc.rotate({
      refreshToken: first.refreshToken,
      clientId: client.id,
    });
    const b = await svc.rotate({
      refreshToken: first.refreshToken,
      clientId: client.id,
    });

    expect(b).toEqual(a);
    expect(await liveSessions(user.id)).toHaveLength(1);
  });

  it('gives parallel rotates of one token the same new token and leaves one live session', async () => {
    const { client, user } = await userAndClient();
    const first = await svc.createSession({
      userId: user.id,
      clientId: client.id,
    });

    const [a, b] = await Promise.all([
      svc.rotate({ refreshToken: first.refreshToken, clientId: client.id }),
      svc.rotate({ refreshToken: first.refreshToken, clientId: client.id }),
    ]);

    expect(b.refreshToken).toBe(a.refreshToken);
    expect(await liveSessions(user.id)).toHaveLength(1);
  });

  it("treats a replay after the grace window as theft: revokes the user's sessions on that client, and only that client", async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    const first = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const elsewhere = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });
    const otherClient = await svc.createSession({
      userId: user.id,
      clientId: other.id,
    });
    const rotated = await svc.rotate({
      refreshToken: first.refreshToken,
      clientId: client.id,
      ua: UA_A,
    });

    afterGraceWindow();
    await expect(
      svc.rotate({ refreshToken: first.refreshToken, clientId: client.id }),
    ).rejects.toThrow('Invalid refresh');

    expect((await sessionRow(rotated.sessionId))!.revokedAt).not.toBeNull();
    expect((await sessionRow(elsewhere.sessionId))!.revokedAt).not.toBeNull();
    expect((await sessionRow(otherClient.sessionId))!.revokedAt).toBeNull();
  });

  it("does not treat a token signed out by 'sign out others' as theft", async () => {
    const { client, user } = await userAndClient();
    const current = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const other = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });
    await svc.revokeAllOthers(user.id, current.sessionId);

    await expect(
      svc.rotate({ refreshToken: other.refreshToken, clientId: client.id }),
    ).rejects.toThrow('Invalid refresh');

    expect((await sessionRow(current.sessionId))!.revokedAt).toBeNull();
  });

  it('does not treat a token from a revoked session as theft', async () => {
    const { client, user } = await userAndClient();
    const current = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const other = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });
    await svc.revoke(other.sessionId, { clientId: client.id, userId: user.id });

    await expect(
      svc.rotate({ refreshToken: other.refreshToken, clientId: client.id }),
    ).rejects.toThrow('Invalid refresh');

    expect((await sessionRow(current.sessionId))!.revokedAt).toBeNull();
  });

  it('rejects an unknown token and changes nothing', async () => {
    const { client, user } = await userAndClient();
    const live = await svc.createSession({
      userId: user.id,
      clientId: client.id,
    });

    await expect(
      svc.rotate({ refreshToken: 'not-a-token', clientId: client.id }),
    ).rejects.toThrow('Invalid refresh');

    expect((await sessionRow(live.sessionId))!.revokedAt).toBeNull();
  });

  it('refuses to rotate an expired session', async () => {
    const { client, user } = await userAndClient();
    const s = await svc.createSession({ userId: user.id, clientId: client.id });
    await db
      .update(schema.sessionsTable)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.sessionsTable.id, s.sessionId));

    await expect(
      svc.rotate({ refreshToken: s.refreshToken, clientId: client.id }),
    ).rejects.toThrow('Invalid refresh');
  });

  it('rejects a token presented for another client and leaves the session live', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    const s = await svc.createSession({ userId: user.id, clientId: client.id });

    await expect(
      svc.rotate({ refreshToken: s.refreshToken, clientId: other.id }),
    ).rejects.toThrow('Invalid refresh');

    expect((await sessionRow(s.sessionId))!.revokedAt).toBeNull();
  });
});

describe('SessionService.createSession', () => {
  it('revokes the live session on the same device and client, but not on another device', async () => {
    const { client, user } = await userAndClient();
    const sameDevice = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const otherDevice = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });

    const again = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });

    expect((await sessionRow(sameDevice.sessionId))!.revokedAt).not.toBeNull();
    expect((await sessionRow(otherDevice.sessionId))!.revokedAt).toBeNull();
    expect((await sessionRow(again.sessionId))!.revokedAt).toBeNull();
  });
});

describe('SessionService bulk revocation', () => {
  it('revokeAllOthers keeps the current session', async () => {
    const { client, user } = await userAndClient();
    const keep = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const drop = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });

    expect(await svc.revokeAllOthers(user.id, keep.sessionId)).toBe(1);

    expect((await sessionRow(keep.sessionId))!.revokedAt).toBeNull();
    expect((await sessionRow(drop.sessionId))!.revokedAt).not.toBeNull();
  });

  it('revokeAllForUser revokes across clients and audits when given a context', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    await svc.createSession({ userId: user.id, clientId: client.id });
    await svc.createSession({ userId: user.id, clientId: other.id });

    const count = await svc.revokeAllForUser(user.id, { clientId: client.id });

    expect(count).toBe(2);
    expect(await liveSessions(user.id)).toHaveLength(0);
    const audit = await db.query.auditLogTable.findMany({
      where: (t, { eq }) => eq(t.targetId, user.id),
    });
    expect(audit.map((a) => a.action)).toEqual(['sessions.revokedAll']);
  });

  it('revokeAllForUserClient leaves other clients alone', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    await svc.createSession({ userId: user.id, clientId: client.id });
    const kept = await svc.createSession({
      userId: user.id,
      clientId: other.id,
    });

    expect(await svc.revokeAllForUserClient(user.id, client.id)).toBe(1);

    expect((await liveSessions(user.id)).map((s) => s.id)).toEqual([
      kept.sessionId,
    ]);
  });
});

describe('SessionService.revoke', () => {
  it("revokes the caller's own session and writes an audit row", async () => {
    const { client, user: owner } = await userAndClient();
    const s = await createSession(db, {
      userId: owner.id,
      clientId: client.id,
    });

    const ok = await svc.revoke(s.id, {
      clientId: client.id,
      userId: owner.id,
    });

    expect(ok).toBe(true);
    expect((await sessionRow(s.id))!.revokedAt).not.toBeNull();
    const audit = await db.query.auditLogTable.findMany({
      where: (t, { eq }) => eq(t.targetId, s.id),
    });
    expect(audit.map((a) => a.action)).toEqual(['session.revoked']);
  });

  it("refuses to revoke another user's session, leaves it active and writes no audit row", async () => {
    const { client, user: owner } = await userAndClient();
    const attacker = await createUser(db);
    const s = await createSession(db, {
      userId: owner.id,
      clientId: client.id,
    });

    const ok = await svc.revoke(s.id, {
      clientId: client.id,
      userId: attacker.id,
    });

    expect(ok).toBe(false);
    expect((await sessionRow(s.id))!.revokedAt).toBeNull();
    const audit = await db.query.auditLogTable.findMany({
      where: (t, { eq }) => eq(t.targetId, s.id),
    });
    expect(audit).toEqual([]);
  });
});

describe('SessionService lookups', () => {
  it('listForUserClient returns only live sessions of that user and client, newest first, with device info', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    const stranger = await createUser(db);
    const older = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    await db
      .update(schema.sessionsTable)
      .set({ createdAt: new Date(Date.now() - DAY) })
      .where(eq(schema.sessionsTable.id, older.sessionId));
    const newer = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_B,
    });
    const revoked = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: 'agent-c',
    });
    await svc.revoke(revoked.sessionId);
    await svc.createSession({ userId: user.id, clientId: other.id });
    await svc.createSession({ userId: stranger.id, clientId: client.id });

    const rows = await svc.listForUserClient(user.id, client.id);

    expect(rows.map((r) => r.id)).toEqual([newer.sessionId, older.sessionId]);
    expect(rows[0]).toHaveProperty('device');
  });

  it('validateRefreshToken honours the client filter when given and ignores it when not', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    const s = await svc.createSession({ userId: user.id, clientId: client.id });

    expect(await svc.validateRefreshToken(s.refreshToken, other.id)).toBeNull();
    expect(
      await svc.validateRefreshToken(s.refreshToken, client.id),
    ).toMatchObject({ userId: user.id, sessionId: s.sessionId });
    expect(await svc.validateRefreshToken(s.refreshToken)).toMatchObject({
      clientId: client.id,
    });
  });

  it('findActive returns null for a revoked, expired or other-client session', async () => {
    const { client, user } = await userAndClient();
    const other = await createClient(db);
    const live = await createSession(db, {
      userId: user.id,
      clientId: client.id,
    });
    const revoked = await createSession(db, {
      userId: user.id,
      clientId: client.id,
      revokedAt: new Date(),
    });
    const expired = await createSession(db, {
      userId: user.id,
      clientId: client.id,
      expiresAt: new Date(Date.now() - 1000),
    });

    expect(await svc.findActive(live.id, client.id)).toMatchObject({
      userId: user.id,
    });
    expect(await svc.findActive(live.id, other.id)).toBeNull();
    expect(await svc.findActive(revoked.id, client.id)).toBeNull();
    expect(await svc.findActive(expired.id, client.id)).toBeNull();
  });

  it('touch skips the write within 60 s unless the user agent changes', async () => {
    const { client, user } = await userAndClient();
    const s = await svc.createSession({
      userId: user.id,
      clientId: client.id,
      ua: UA_A,
    });
    const recent = new Date(Date.now() - 30_000);
    const stale = new Date(Date.now() - 120_000);
    const setLastUsed = (at: Date) =>
      db
        .update(schema.sessionsTable)
        .set({ lastUsedAt: at })
        .where(eq(schema.sessionsTable.id, s.sessionId));
    const lastUsed = async () =>
      (await sessionRow(s.sessionId))!.lastUsedAt.getTime();

    await setLastUsed(recent);
    await svc.touch(s.sessionId, undefined, UA_A);
    expect(await lastUsed()).toBe(recent.getTime());

    await svc.touch(s.sessionId, undefined, UA_B);
    expect(await lastUsed()).toBeGreaterThan(recent.getTime());

    await setLastUsed(stale);
    await svc.touch(s.sessionId, undefined, UA_B);
    expect(await lastUsed()).toBeGreaterThan(stale.getTime());
  });
});
