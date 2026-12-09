import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import {
  createClient,
  createUser,
  resetDb,
  type ClientRow,
} from '@site-haus/testing';
import { getRefreshCookieName } from '../../src/auth/cookie/cookies';
import { createTestApp, type TestApp } from '../app';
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

const NEW_PASSWORD = 'New-Password-456!';

async function login(
  client: ClientRow,
  user: { email: string; password: string },
  ua = 'agent-a',
) {
  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', client.key)
    .set('User-Agent', ua)
    .send({ email: user.email, password: user.password });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  return {
    accessToken: res.body.accessToken as string,
    cookie: refreshCookie(res.headers['set-cookie'], client.key)!,
  };
}

const authed = (
  method: 'get' | 'post' | 'delete',
  path: string,
  client: ClientRow,
  token: string,
) =>
  t.http[method](path)
    .set('x-client-key', client.key)
    .set('Authorization', bearer(token));

const me = (client: ClientRow, token: string) =>
  authed('get', '/auth/me', client, token);

const refresh = (client: ClientRow, cookie: string) =>
  t.http
    .post('/auth/refresh')
    .set('x-client-key', client.key)
    .set('Cookie', cookie);

const canLogin = async (client: ClientRow, email: string, password: string) =>
  (
    await t.http
      .post('/auth/login')
      .set('x-client-key', client.key)
      .send({ email, password })
  ).status === 200;

const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

describe('password change', () => {
  it('is 401 for a wrong current password', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await authed(
      'post',
      '/password/change',
      client,
      accessToken,
    ).send({
      currentPassword: 'Not-The-Password-1!',
      newPassword: NEW_PASSWORD,
    });

    expect(res.status).toBe(401);
    expect(await canLogin(client, user.email, user.password)).toBe(true);
  });

  it('revokes other sessions and keeps the current one', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const current = await login(client, user, 'agent-a');
    const other = await login(client, user, 'agent-b');

    const res = await authed(
      'post',
      '/password/change',
      client,
      current.accessToken,
    ).send({
      currentPassword: user.password,
      newPassword: NEW_PASSWORD,
    });

    expect(res.status).toBe(204);
    expect((await me(client, current.accessToken)).status).toBe(200);
    expect((await me(client, other.accessToken)).status).toBe(401);
    expect(await canLogin(client, user.email, NEW_PASSWORD)).toBe(true);
  });
});

describe('password reset', () => {
  const requestReset = (client: ClientRow, email: string) =>
    t.http
      .post('/password/request-password-reset')
      .set('x-client-key', client.key)
      .send({ email });

  const reset = (client: ClientRow, email: string, code: string) =>
    t.http
      .post('/password/reset')
      .set('x-client-key', client.key)
      .send({ email, code, newPassword: NEW_PASSWORD });

  it('is 204 for an unknown email and sends nothing', async () => {
    const client = await createClient(t.db);
    const res = await requestReset(client, 'nobody@test.local');
    expect(res.status).toBe(204);
    expect(t.resend.sent).toEqual([]);
  });

  it('sets the new password with the emailed code and ends every session', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const before = await login(client, user);

    expect((await requestReset(client, user.email)).status).toBe(204);
    const res = await reset(
      client,
      user.email,
      t.resend.lastCodeTo(user.email)!,
    );

    expect(res.status).toBe(204);
    expect(await canLogin(client, user.email, user.password)).toBe(false);
    expect(await canLogin(client, user.email, NEW_PASSWORD)).toBe(true);
    expect((await me(client, before.accessToken)).status).toBe(401);
    expect((await refresh(client, before.cookie)).status).toBe(401);
  });

  it('answers the fifth wrong code with 429, then refuses the right code', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    await requestReset(client, user.email);
    const code = t.resend.lastCodeTo(user.email)!;

    for (let i = 0; i < 4; i++) {
      expect((await reset(client, user.email, wrong(code))).status).toBe(401);
    }
    expect((await reset(client, user.email, wrong(code))).status).toBe(429);
    expect((await reset(client, user.email, code)).status).toBe(401);
    expect(await canLogin(client, user.email, user.password)).toBe(true);
  });
});

describe('login with a reset code', () => {
  const resetLogin = async (client: ClientRow, email: string) => {
    await t.http
      .post('/password/request-password-reset')
      .set('x-client-key', client.key)
      .send({ email });
    return t.http
      .post('/auth/login-with-reset-code')
      .set('x-client-key', client.key)
      .send({ email, code: t.resend.lastCodeTo(email) });
  };

  it('issues tokens and verifies an unverified user', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db, { isVerified: false });

    const res = await resetLogin(client, user.email);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ isOtpLogin: true, requires2FA: false });
    expect((await me(client, res.body.accessToken)).body.user.isVerified).toBe(
      true,
    );
  });

  it('still requires 2FA from a 2FA user (F-041)', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);

    const res = await resetLogin(client, user.email);

    expect(res.status).toBe(200);
    expect(res.body.requires2FA).toBe(true);
    const status = await authed(
      'get',
      '/auth/2fa/status',
      client,
      res.body.accessToken,
    );
    expect(status.status).toBe(403);
  });
});

describe('2FA (28e67c7)', () => {
  it('setup then enable returns 10 backup codes and the session keeps refreshing', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken, cookie } = await login(client, user);

    const setup = await authed('post', '/auth/2fa/setup', client, accessToken);
    expect(setup.status).toBe(200);
    const enable = await authed(
      'post',
      '/auth/2fa/enable',
      client,
      accessToken,
    ).send({
      secret: setup.body.secret,
      code: totpCode(setup.body.secret),
    });

    expect(enable.status).toBe(200);
    expect(enable.body.backupCodes).toHaveLength(10);
    expect((await refresh(client, cookie)).status).toBe(200);
  });

  async function twoFactorUser() {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { secret, backupCodes } = await enableTotp(t.app, user.id);
    const disable = (body: { password: string; code: string }) =>
      authed('post', '/auth/2fa/disable', client, accessToken).send(body);
    const enabled = async () =>
      (await authed('get', '/auth/2fa/status', client, accessToken)).body
        .enabled;
    return { user, secret, backupCodes, disable, enabled };
  }

  it('refuses to disable with the password but a wrong code', async () => {
    const { user, secret, disable, enabled } = await twoFactorUser();

    const res = await disable({
      password: user.password,
      code: wrong(totpCode(secret)),
    });

    expect(res.status).toBe(401);
    expect(await enabled()).toBe(true);
  });

  it('refuses to disable with a wrong password', async () => {
    const { secret, disable, enabled } = await twoFactorUser();

    const res = await disable({
      password: 'Not-The-Password-1!',
      code: totpCode(secret),
    });

    expect(res.status).toBe(401);
    expect(await enabled()).toBe(true);
  });

  it('disables with the password and a current code', async () => {
    const { user, secret, disable, enabled } = await twoFactorUser();

    expect(
      (await disable({ password: user.password, code: totpCode(secret) }))
        .status,
    ).toBe(204);
    expect(await enabled()).toBe(false);
  });

  it('disables with the password and a backup code', async () => {
    const { user, backupCodes, disable, enabled } = await twoFactorUser();

    expect(
      (await disable({ password: user.password, code: backupCodes[0]! }))
        .status,
    ).toBe(204);
    expect(await enabled()).toBe(false);
  });
});

describe('email change', () => {
  it('sends a code to the new address, and confirming it switches the email', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const req = await authed(
      'post',
      '/auth/email/request',
      client,
      accessToken,
    ).send({
      newEmail: 'moved@test.local',
      password: user.password,
    });
    expect(req.status).toBe(204);
    const code = t.resend.lastCodeTo('moved@test.local')!;

    const confirm = await authed(
      'post',
      '/auth/email/confirm',
      client,
      accessToken,
    ).send({ code });

    expect(confirm.status).toBe(200);
    expect(confirm.body.email).toBe('moved@test.local');
    expect(await canLogin(client, 'moved@test.local', user.password)).toBe(
      true,
    );
  });

  it('is 401 for a wrong password and sends nothing', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await authed(
      'post',
      '/auth/email/request',
      client,
      accessToken,
    ).send({
      newEmail: 'moved@test.local',
      password: 'Not-The-Password-1!',
    });

    expect(res.status).toBe(401);
    expect(t.resend.sent).toEqual([]);
  });

  it('is 409 for an address already in use', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const taken = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await authed(
      'post',
      '/auth/email/request',
      client,
      accessToken,
    ).send({
      newEmail: taken.email,
      password: user.password,
    });

    expect(res.status).toBe(409);
  });
});

describe('account deletion', () => {
  const del = (
    client: ClientRow,
    token: string,
    body: object,
    cookie?: string,
  ) => {
    const req = authed('delete', '/auth/account', client, token);
    return (cookie ? req.set('Cookie', cookie) : req).send(body);
  };

  it('is 401 for a wrong password', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await del(client, accessToken, {
      password: 'Not-The-Password-1!',
      confirmation: 'DELETE',
    });

    expect(res.status).toBe(401);
    expect((await me(client, accessToken)).status).toBe(200);
  });

  it('is 400 unless the confirmation is DELETE', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await del(client, accessToken, {
      password: user.password,
      confirmation: 'delete',
    });

    expect(res.status).toBe(400);
  });

  it('closes the account: clears refresh cookies, and the old token and cookie stop working', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { accessToken, cookie } = await login(client, user);

    const res = await del(
      client,
      accessToken,
      { password: user.password, confirmation: 'DELETE' },
      `${cookie}; sh_refresh=legacy`,
    );

    expect(res.status).toBe(204);
    const cleared = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(
      cleared.some((c) =>
        c.startsWith(`${getRefreshCookieName(client.key)}=;`),
      ),
    ).toBe(true);
    expect(cleared.some((c) => c.startsWith('sh_refresh=;'))).toBe(true);
    expect(await canLogin(client, user.email, user.password)).toBe(false);
    expect((await me(client, accessToken)).status).toBe(401);
    expect((await refresh(client, cookie)).status).toBe(401);
  });
});
