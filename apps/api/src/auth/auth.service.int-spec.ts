import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { type TestingModule } from '@nestjs/testing';
import { eq, schema } from '@site-haus/db';
import {
  assignRole,
  createClient,
  createRole,
  createSession,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { SessionService } from 'src/session/session.service';
import { enableTotp, totpCode } from '../../test/auth';
import { createAuthModule } from '../../test/int-module';
import { type AccessPayload } from './access/access.guard';
import { AuthService } from './auth.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let auth: AuthService;
let sessions: SessionService;
let jwt: JwtService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  auth = mod.get(AuthService);
  sessions = mod.get(SessionService);
  jwt = mod.get(JwtService);
});
beforeEach(() => resetDb(db));
afterAll(async () => {
  await mod.close();
  await close();
});

const claims = (token: string) => jwt.decode<AccessPayload>(token);

const rolesOf = (userId: string, clientId: string) =>
  db.query.userRolesTable.findMany({
    where: (t, { and, eq }) =>
      and(eq(t.userId, userId), eq(t.clientId, clientId)),
  });

const auditActions = async (userId: string) =>
  (
    await db.query.auditLogTable.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    })
  ).map((a) => a.action);

const sessionRow = (id: string) =>
  db.query.sessionsTable.findFirst({ where: (t, { eq }) => eq(t.id, id) });

const NEW_USER = {
  email: 'new-user@test.local',
  firstName: 'New',
  lastName: 'User',
  password: 'Password123!',
};

describe('AuthService.register', () => {
  it("assigns a first-party client's default role", async () => {
    const client = await createClient(db, { firstParty: true });
    const role = await createRole(db, { clientId: client.id, isDefault: true });

    const res = await auth.register(NEW_USER, { clientId: client.id });

    expect((await rolesOf(res.userId, client.id)).map((r) => r.roleId)).toEqual(
      [role.id],
    );
  });

  it('assigns no role through a merchant client, even one with a default role (8d2e22c)', async () => {
    const client = await createClient(db, { firstParty: false });
    await createRole(db, { clientId: client.id, isDefault: true });

    const res = await auth.register(NEW_USER, { clientId: client.id });

    expect(res.accessToken).toEqual(expect.any(String));
    expect(await rolesOf(res.userId, client.id)).toEqual([]);
  });

  it('refuses a duplicate email in any case', async () => {
    const client = await createClient(db);
    await auth.register(NEW_USER, { clientId: client.id });

    await expect(
      auth.register(
        { ...NEW_USER, email: '  New-User@Test.Local ' },
        { clientId: client.id },
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('writes a user.registered audit row', async () => {
    const client = await createClient(db);
    const res = await auth.register(NEW_USER, { clientId: client.id });
    expect(await auditActions(res.userId)).toContain('user.registered');
  });
});

describe('AuthService.login', () => {
  it('returns tokens and a live session for the right password', async () => {
    const client = await createClient(db);
    const user = await createUser(db);

    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );

    expect(res.requires2FA).toBe(false);
    expect(claims(res.accessToken)).toMatchObject({
      sub: user.id,
      sid: res.sessionId,
      aud: client.id,
    });
    expect(claims(res.accessToken).mfa).toBeUndefined();
    expect(await sessionRow(res.sessionId)).toMatchObject({ revokedAt: null });
  });

  it('ignores case and surrounding spaces in the email', async () => {
    const client = await createClient(db);
    const user = await createUser(db);

    await expect(
      auth.login(
        { email: `  ${user.email.toUpperCase()} `, password: user.password },
        { clientId: client.id },
      ),
    ).resolves.toMatchObject({ userId: user.id });
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const client = await createClient(db);
    const user = await createUser(db);

    const wrongPassword = auth.login(
      { email: user.email, password: 'Wrong-Password-1!' },
      { clientId: client.id },
    );
    const unknownEmail = auth.login(
      { email: 'nobody@test.local', password: user.password },
      { clientId: client.id },
    );

    await expect(wrongPassword).rejects.toThrow('Invalid email or password');
    await expect(unknownEmail).rejects.toThrow('Invalid email or password');
  });

  it('refuses a user who is not active', async () => {
    const client = await createClient(db);
    const user = await createUser(db, { status: 'suspended' });

    await expect(
      auth.login(
        { email: user.email, password: user.password },
        { clientId: client.id },
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('gives a 2FA user a 5-minute mfa pending token and no login audit row', async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    await enableTotp(mod, user.id);

    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );

    expect(res.requires2FA).toBe(true);
    expect(res.accessTokenExpiresIn).toBe(300);
    const c = claims(res.accessToken);
    expect(c.mfa).toBe('pending');
    expect(c.exp - c.iat).toBe(300);
    expect(await auditActions(user.id)).not.toContain('user.login');
  });

  it('lets a user with no role on a merchant client log in (8d2e22c)', async () => {
    const client = await createClient(db, { firstParty: false });
    const user = await createUser(db);

    await expect(
      auth.login(
        { email: user.email, password: user.password },
        { clientId: client.id },
      ),
    ).resolves.toMatchObject({ userId: user.id });
  });
});

describe('AuthService.refresh: 2FA gate (2d90170)', () => {
  async function loggedIn(opts: { twoFactor: boolean }) {
    const client = await createClient(db);
    const user = await createUser(db);
    if (opts.twoFactor) await enableTotp(mod, user.id);
    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );
    return { client, user, res };
  }

  it('refuses an MFA-pending session of a 2FA user', async () => {
    const { client, res } = await loggedIn({ twoFactor: true });

    await expect(
      auth.refresh({ clientId: client.id, refreshToken: res.refreshToken! }),
    ).rejects.toThrow('MFA verification required');
    expect(await sessionRow(res.sessionId)).toMatchObject({ revokedAt: null });
  });

  it('rotates once the session is MFA-verified', async () => {
    const { client, res } = await loggedIn({ twoFactor: true });
    await sessions.markMfaVerified(res.sessionId);

    await expect(
      auth.refresh({ clientId: client.id, refreshToken: res.refreshToken! }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });
  });

  it('rotates for a user without 2FA', async () => {
    const { client, user, res } = await loggedIn({ twoFactor: false });

    const out = await auth.refresh({
      clientId: client.id,
      refreshToken: res.refreshToken!,
    });

    expect(out.userId).toBe(user.id);
    expect(claims(out.accessToken).mfa).toBeUndefined();
  });
});

describe('AuthService.issueTokensForOTP (F-041)', () => {
  it('gives a 2FA user a pending token backed by a real session', async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    await enableTotp(mod, user.id);

    const res = await auth.issueTokensForOTP(user.id, { clientId: client.id });

    expect(res.requires2FA).toBe(true);
    expect(claims(res.accessToken).mfa).toBe('pending');
    expect(res.refreshToken).toEqual(expect.any(String));
    expect(await auditActions(user.id)).not.toContain('user.login');
  });

  it('gives a full token and logs the login otherwise', async () => {
    const client = await createClient(db);
    const user = await createUser(db);

    const res = await auth.issueTokensForOTP(user.id, { clientId: client.id });

    expect(res.requires2FA).toBe(false);
    expect(claims(res.accessToken).mfa).toBeUndefined();
    expect(await auditActions(user.id)).toContain('user.login');
  });
});

describe('AuthService.completeMfaLogin', () => {
  async function pendingLogin() {
    const client = await createClient(db);
    const user = await createUser(db);
    const { secret } = await enableTotp(mod, user.id);
    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );
    const ctx = {
      userId: user.id,
      sessionId: res.sessionId,
      clientId: client.id,
    };
    return { secret, ctx };
  }

  it('rejects a wrong code and leaves the session unverified', async () => {
    const { secret, ctx } = await pendingLogin();
    const bad = totpCode(secret) === '000000' ? '111111' : '000000';

    await expect(auth.completeMfaLogin(bad, ctx)).rejects.toThrow(
      'Invalid 2FA code',
    );
    expect((await sessionRow(ctx.sessionId))!.mfaVerifiedAt).toBeNull();
  });

  it('stamps the session and returns a token with no mfa claim for the right code', async () => {
    const { secret, ctx } = await pendingLogin();

    const res = await auth.completeMfaLogin(totpCode(secret, 1), ctx);

    expect(claims(res.accessToken).mfa).toBeUndefined();
    expect((await sessionRow(ctx.sessionId))!.mfaVerifiedAt).not.toBeNull();
  });
});

describe('AuthService.introspect (2d90170)', () => {
  async function tokenFor(opts: { firstParty: boolean; staff?: boolean }) {
    const client = await createClient(db, { firstParty: opts.firstParty });
    const user = await createUser(db);
    if (opts.staff) {
      const staffHome = await createClient(db, { firstParty: true });
      const admin = await createRole(db, {
        clientId: staffHome.id,
        key: 'admin',
      });
      await assignRole(db, {
        userId: user.id,
        clientId: staffHome.id,
        roleId: admin.id,
      });
    }
    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );
    return { client, user, res };
  }

  it('is inactive for a garbage token', async () => {
    expect(await auth.introspect('not-a-jwt')).toEqual({ active: false });
  });

  it('is inactive for an mfa pending token', async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    await enableTotp(mod, user.id);
    const res = await auth.login(
      { email: user.email, password: user.password },
      { clientId: client.id },
    );
    expect(await auth.introspect(res.accessToken)).toEqual({ active: false });
  });

  it('is inactive once the session is revoked or expired', async () => {
    const revoked = await tokenFor({ firstParty: false });
    await sessions.revoke(revoked.res.sessionId);
    expect(await auth.introspect(revoked.res.accessToken)).toEqual({
      active: false,
    });

    const expired = await tokenFor({ firstParty: false });
    await db
      .update(schema.sessionsTable)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.sessionsTable.id, expired.res.sessionId));
    expect(await auth.introspect(expired.res.accessToken)).toEqual({
      active: false,
    });
  });

  it('is inactive for a user who is no longer active', async () => {
    const { user, res } = await tokenFor({ firstParty: false });
    await db
      .update(schema.usersTable)
      .set({ status: 'suspended' })
      .where(eq(schema.usersTable.id, user.id));
    expect(await auth.introspect(res.accessToken)).toEqual({ active: false });
  });

  it('reports clientIsFirstParty false for a non-staff user on a first-party audience', async () => {
    const { res } = await tokenFor({ firstParty: true });
    const out = await auth.introspect(res.accessToken);
    expect(out).toMatchObject({
      active: true,
      session: { clientIsFirstParty: false },
    });
  });

  it('reports clientIsFirstParty true for staff on a first-party audience', async () => {
    const { res } = await tokenFor({ firstParty: true, staff: true });
    expect(await auth.introspect(res.accessToken)).toMatchObject({
      session: { clientIsFirstParty: true },
    });
  });

  it('reports clientIsFirstParty false for staff on a merchant audience', async () => {
    const { res } = await tokenFor({ firstParty: false, staff: true });
    expect(await auth.introspect(res.accessToken)).toMatchObject({
      session: { clientIsFirstParty: false },
    });
  });

  it("lists the user's permissions on the token audience", async () => {
    const { client, user, res } = await tokenFor({ firstParty: false });
    const role = await createRole(db, {
      clientId: client.id,
      perms: ['sessions:read', 'devices:read'],
    });
    await assignRole(db, {
      userId: user.id,
      clientId: client.id,
      roleId: role.id,
    });
    const elsewhere = await createClient(db);
    const other = await createRole(db, {
      clientId: elsewhere.id,
      perms: ['users:read'],
    });
    await assignRole(db, {
      userId: user.id,
      clientId: elsewhere.id,
      roleId: other.id,
    });

    const out = (await auth.introspect(res.accessToken)) as {
      permissions: string[];
    };

    expect(out.permissions.sort()).toEqual(['devices:read', 'sessions:read']);
  });

  it('keeps the session row the factory makes usable for introspection', async () => {
    // A hand-made session (factory) with a token signed for it is accepted,
    // so later HTTP tests can rely on factory sessions.
    const client = await createClient(db);
    const user = await createUser(db);
    const s = await createSession(db, { userId: user.id, clientId: client.id });
    const token = await jwt.signAsync({
      sub: user.id,
      sid: s.id,
      aud: client.id,
    });
    expect(await auth.introspect(token)).toMatchObject({ active: true });
  });
});
