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
import { JwtService } from '@nestjs/jwt';
import {
  assignRole,
  createClient,
  createRole,
  createUser,
  resetDb,
  type ClientRow,
} from '@site-haus/testing';
import { getRefreshCookieName } from '../../src/auth/cookie/cookies';
import { SessionService } from '../../src/session/session.service';
import { createTestApp, loginAs, type TestApp } from '../app';
import { bearer, enableTotp, refreshCookie, totpCode } from '../auth';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
  t.resend.reset();
});
afterEach(() => jest.restoreAllMocks());

const PASSWORD = 'Password123!';

/** Move Date.now past the 10 s refresh-rotation grace window. */
function afterGraceWindow() {
  const real = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(real + 11_000);
}

const cookieName = (client: ClientRow) => getRefreshCookieName(client.key);

/** True when the response clears the named cookie. */
const clears = (setCookie: unknown, name: string) =>
  ([] as string[])
    .concat((setCookie as string[] | undefined) ?? [])
    .some((c) => c.startsWith(`${name}=;`));

async function login(
  client: ClientRow,
  user: { email: string; password: string },
) {
  const res = await loginAs(t, {
    email: user.email,
    password: user.password,
    clientKey: client.key,
  });
  return { ...res, cookie: refreshCookie(res.cookies, client.key)! };
}

const refresh = (client: ClientRow, cookie?: string) => {
  const req = t.http.post('/auth/refresh').set('x-client-key', client.key);
  return cookie ? req.set('Cookie', cookie) : req;
};

const me = (client: ClientRow, token: string) =>
  t.http
    .get('/auth/me')
    .set('x-client-key', client.key)
    .set('Authorization', bearer(token));

describe('register and verify', () => {
  it('emails a code on register; verify-email with it marks the user verified; a wrong code is 400', async () => {
    const client = await createClient(t.db, { firstParty: true });
    const email = 'fresh@test.local';

    const reg = await t.http
      .post('/auth/register')
      .set('x-client-key', client.key)
      .send({
        email,
        password: PASSWORD,
        firstName: 'Fresh',
        lastName: 'User',
      });
    expect(reg.status).toBe(200);
    expect(reg.body.requiresEmailVerification).toBe(true);
    const code = t.resend.lastCodeTo(email)!;

    const wrong = await t.http
      .post('/auth/verify-email')
      .set('x-client-key', client.key)
      .send({ email, code: code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);

    const ok = await t.http
      .post('/auth/verify-email')
      .set('x-client-key', client.key)
      .send({ email, code });
    expect(ok.status).toBe(204);
    const user = await t.db.query.usersTable.findFirst({
      where: (x, { eq }) => eq(x.email, email),
    });
    expect(user!.isVerified).toBe(true);
  });

  it('lets register and login through a merchant client, with no permissions (8d2e22c)', async () => {
    const merchant = await createClient(t.db, { firstParty: false });
    await createRole(t.db, {
      clientId: merchant.id,
      isDefault: true,
      perms: ['sessions:read'],
    });

    const reg = await t.http
      .post('/auth/register')
      .set('x-client-key', merchant.key)
      .send({
        email: 'shopper@test.local',
        password: PASSWORD,
        firstName: 'Shop',
        lastName: 'Per',
      });
    expect(reg.status).toBe(200);

    const { accessToken } = await login(merchant, {
      email: 'shopper@test.local',
      password: PASSWORD,
    });
    const res = await me(merchant, accessToken);
    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual([]);
  });
});

describe('refresh', () => {
  it('rotates the cookie, and refuses the old cookie after the grace window', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { cookie } = await login(client, user);

    const first = await refresh(client, cookie);
    expect(first.status).toBe(200);
    const next = refreshCookie(first.headers['set-cookie'], client.key);
    expect(next).toBeDefined();
    expect(next).not.toBe(cookie);

    afterGraceWindow();
    expect((await refresh(client, cookie)).status).toBe(401);
  });

  it('is 400 with no cookie, and 401 with a bad cookie, which it clears', async () => {
    const client = await createClient(t.db);

    expect((await refresh(client)).status).toBe(400);

    const bad = await refresh(client, `${cookieName(client)}=junk`);
    expect(bad.status).toBe(401);
    expect(clears(bad.headers['set-cookie'], cookieName(client))).toBe(true);
  });

  it('accepts the legacy sh_refresh cookie, and clears a failing one under the legacy name', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { cookie } = await login(client, user);
    const value = cookie.split('=').slice(1).join('=');

    const ok = await refresh(client, `sh_refresh=${value}`);
    expect(ok.status).toBe(200);

    afterGraceWindow();
    const bad = await refresh(client, `sh_refresh=junk`);
    expect(bad.status).toBe(401);
    expect(clears(bad.headers['set-cookie'], 'sh_refresh')).toBe(true);
  });

  it("refuses client A's cookie presented with client B's key, and leaves A's session live", async () => {
    const a = await createClient(t.db);
    const b = await createClient(t.db);
    const user = await createUser(t.db);
    const { cookie } = await login(a, user);
    const value = cookie.split('=').slice(1).join('=');

    const res = await refresh(b, `${cookieName(b)}=${value}`);
    expect(res.status).toBe(401);

    expect((await refresh(a, cookie)).status).toBe(200);
  });

  it("refuses a 2FA user's refresh until 2fa/verify-login succeeds (2d90170)", async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { secret } = await enableTotp(t.app, user.id);
    const { accessToken, cookie } = await login(client, user);

    expect((await refresh(client, cookie)).status).toBe(401);

    const verify = await t.http
      .post('/auth/2fa/verify-login')
      .set('x-client-key', client.key)
      .set('Authorization', bearer(accessToken))
      .send({ code: totpCode(secret) });
    expect(verify.status).toBe(200);
    expect(verify.body.accessToken).toEqual(expect.any(String));

    expect((await refresh(client, cookie)).status).toBe(200);
  });
});

describe('logout', () => {
  it('revokes the session, so the access token stops working, and clears the cookie', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const out = await t.http
      .post('/auth/logout')
      .set('x-client-key', client.key)
      .set('Authorization', bearer(accessToken));
    expect(out.status).toBe(204);
    expect(clears(out.headers['set-cookie'], cookieName(client))).toBe(true);

    expect((await me(client, accessToken)).status).toBe(401);
  });
});

describe('guard wiring', () => {
  it('is 401 without a bearer token on a protected route', async () => {
    const client = await createClient(t.db);
    const res = await t.http.get('/auth/me').set('x-client-key', client.key);
    expect(res.status).toBe(401);
  });

  it('is 401 for a garbage bearer token', async () => {
    const client = await createClient(t.db);
    expect((await me(client, 'garbage')).status).toBe(401);
  });

  it('is 401 for an expired token', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { sid } = t.app.get(JwtService).decode<{ sid: string }>(accessToken);
    const expired = await t.app.get(JwtService).signAsync({
      sub: user.id,
      sid,
      aud: client.id,
      exp: Math.floor(Date.now() / 1000) - 60,
    });

    expect((await me(client, expired)).status).toBe(401);
  });

  it('is 401 for a token whose session was revoked', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { sid } = t.app.get(JwtService).decode<{ sid: string }>(accessToken);
    await t.app.get(SessionService).revoke(sid);

    expect((await me(client, accessToken)).status).toBe(401);
  });

  it("is 401 for client A's token sent with a merchant client B key, and allowed with a first-party key", async () => {
    const a = await createClient(t.db);
    const merchant = await createClient(t.db, { firstParty: false });
    const firstParty = await createClient(t.db, { firstParty: true });
    const user = await createUser(t.db);
    const { accessToken } = await login(a, user);

    expect((await me(merchant, accessToken)).status).toBe(401);
    expect((await me(firstParty, accessToken)).status).toBe(200);
  });

  it('gives an unverified user 403 on a verified-only route but 200 on /auth/me', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db, { isVerified: false });
    const { accessToken } = await login(client, user);

    const status = await t.http
      .get('/auth/2fa/status')
      .set('x-client-key', client.key)
      .set('Authorization', bearer(accessToken));
    expect(status.status).toBe(403);
    expect((await me(client, accessToken)).status).toBe(200);
  });

  it('gives an mfa pending token 403 on an ordinary route but 200 on /auth/me', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { accessToken } = await login(client, user);

    const status = await t.http
      .get('/auth/2fa/status')
      .set('x-client-key', client.key)
      .set('Authorization', bearer(accessToken));
    expect(status.status).toBe(403);
    expect((await me(client, accessToken)).status).toBe(200);
  });

  it('gives a full token 403 on /auth/2fa/verify-login', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await t.http
      .post('/auth/2fa/verify-login')
      .set('x-client-key', client.key)
      .set('Authorization', bearer(accessToken))
      .send({ code: '123456' });
    expect(res.status).toBe(403);
  });

  it('ignores a garbage bearer token on a public route', async () => {
    const client = await createClient(t.db);
    const res = await t.http
      .post('/auth/register')
      .set('x-client-key', client.key)
      .set('Authorization', bearer('garbage'))
      .send({
        email: 'public@test.local',
        password: PASSWORD,
        firstName: 'Pub',
        lastName: 'Lic',
      });
    expect(res.status).toBe(200);
  });
});

describe('introspect over HTTP (2d90170)', () => {
  const introspect = (token?: string) => {
    const req = t.http.post('/auth/introspect');
    return token ? req.set('Authorization', bearer(token)) : req;
  };

  it('is inactive without a bearer token', async () => {
    const res = await introspect();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ active: false });
  });

  it('is inactive for an mfa pending token', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { accessToken } = await login(client, user);
    expect((await introspect(accessToken)).body).toEqual({ active: false });
  });

  it('reports the staff flag only for genuine staff on a first-party audience', async () => {
    const dashboard = await createClient(t.db, { firstParty: true });
    const customer = await createUser(t.db);
    const staff = await createUser(t.db);
    const admin = await createRole(t.db, {
      clientId: dashboard.id,
      key: 'admin',
    });
    await assignRole(t.db, {
      userId: staff.id,
      clientId: dashboard.id,
      roleId: admin.id,
    });

    const asCustomer = await introspect(
      (await login(dashboard, customer)).accessToken,
    );
    const asStaff = await introspect(
      (await login(dashboard, staff)).accessToken,
    );

    expect(asCustomer.body.session.clientIsFirstParty).toBe(false);
    expect(asStaff.body.session.clientIsFirstParty).toBe(true);
  });
});
