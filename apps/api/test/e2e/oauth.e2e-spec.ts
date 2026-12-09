import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { JwtService } from '@nestjs/jwt';
import { eq, schema } from '@site-haus/db';
import {
  createClient,
  createRedirectUri,
  createRole,
  createUser,
  resetDb,
  type ClientRow,
} from '@site-haus/testing';
import { AuthCodeService } from '../../src/auth/auth-code/auth-code.service';
import { getRefreshCookieName } from '../../src/auth/cookie/cookies';
import { SessionService } from '../../src/session/session.service';
import { createTestApp, type TestApp } from '../app';
import { bearer, enableTotp, pkce, refreshCookie } from '../auth';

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

const REDIRECT = 'https://app.test/callback';
const IAM = 'http://iam.test';

async function oauthClient(overrides: Parameters<typeof createClient>[1] = {}) {
  const client = await createClient(t.db, overrides);
  await createRedirectUri(t.db, { clientId: client.id, uri: REDIRECT });
  return client;
}

async function login(
  client: ClientRow,
  user: { email: string; password: string },
) {
  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', client.key)
    .send({ email: user.email, password: user.password });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  return {
    accessToken: res.body.accessToken as string,
    cookie: refreshCookie(res.headers['set-cookie'], client.key)!,
  };
}

type AuthorizeOpts = {
  client: ClientRow;
  challenge?: string;
  redirectUri?: string;
  method?: string;
  scope?: string;
  cookie?: string;
  token?: string;
  byId?: boolean;
};

function authorize(o: AuthorizeOpts) {
  const query: Record<string, string> = {
    redirect_uri: o.redirectUri ?? REDIRECT,
    response_type: 'code',
    code_challenge: o.challenge ?? pkce().challenge,
    code_challenge_method: o.method ?? 'S256',
    state: 'xyz',
    ...(o.byId ? { client_id: o.client.id } : { client_key: o.client.key }),
    ...(o.scope ? { scope: o.scope } : {}),
  };
  let req = t.http.get('/auth/authorize').query(query).redirects(0);
  if (o.cookie) req = req.set('Cookie', o.cookie);
  if (o.token) req = req.set('Authorization', bearer(o.token));
  return req;
}

const exchange = (body: Record<string, string>) =>
  t.http
    .post('/auth/token')
    .send({ grant_type: 'authorization_code', ...body });

const sessionRow = (id: string) =>
  t.db.query.sessionsTable.findFirst({ where: (x, { eq }) => eq(x.id, id) });

/** A code for user on client, minted the way /auth/authorize does. */
async function codeFor(userId: string, client: ClientRow) {
  const { verifier, challenge } = pkce();
  const { code } = await t.app.get(AuthCodeService).create({
    userId,
    clientId: client.id,
    redirectUri: REDIRECT,
    codeChallenge: challenge,
  });
  return { code, verifier };
}

describe('GET /auth/authorize (34e68c6, 278b11f)', () => {
  it('is 400 invalid_client for an unknown client', async () => {
    const res = await t.http
      .get('/auth/authorize')
      .query({
        client_key: 'no-such-client',
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      })
      .redirects(0);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_client');
  });

  it('is 400 JSON with no redirect for an unregistered redirect_uri', async () => {
    const client = await oauthClient();
    const res = await authorize({
      client,
      redirectUri: 'https://evil.test/cb',
    });
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.body.error).toBe('invalid_request');
  });

  it('is 400 for a redirect_uri that only shares a prefix with a registered one', async () => {
    const client = await oauthClient();
    const res = await authorize({ client, redirectUri: `${REDIRECT}/../evil` });
    expect(res.status).toBe(400);
    const longer = await authorize({ client, redirectUri: `${REDIRECT}x` });
    expect(longer.status).toBe(400);
  });

  it('is 400 for the plain challenge method and for a short challenge', async () => {
    const client = await oauthClient();
    expect((await authorize({ client, method: 'plain' })).status).toBe(400);
    expect((await authorize({ client, challenge: 'too-short' })).status).toBe(
      400,
    );
  });

  it('is 400 invalid_scope for a scope the client does not allow', async () => {
    const client = await oauthClient();
    const res = await authorize({ client, scope: 'openid admin' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_scope');
  });

  it('sends a visitor who is not logged in to IAM login with the oauth params', async () => {
    const client = await oauthClient();
    const res = await authorize({ client });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.location!);
    expect(`${loc.origin}${loc.pathname}`).toBe(`${IAM}/login`);
    expect(loc.searchParams.get('oauth_params')).toEqual(expect.any(String));
  });

  it('redirects back with a code and the state for a valid refresh cookie', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { cookie } = await login(client, user);

    const res = await authorize({ client, cookie });

    expect(res.status).toBe(302);
    const loc = new URL(res.headers.location!);
    expect(`${loc.origin}${loc.pathname}`).toBe(REDIRECT);
    expect(loc.searchParams.get('code')).toEqual(expect.any(String));
    expect(loc.searchParams.get('state')).toBe('xyz');
  });

  it('treats an MFA-pending bearer token as not logged in (278b11f)', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { accessToken } = await login(client, user);

    const res = await authorize({ client, token: accessToken });

    expect(res.status).toBe(302);
    expect(res.headers.location!.startsWith(`${IAM}/login`)).toBe(true);
    expect(await t.db.select().from(schema.authCodesTable)).toEqual([]);
  });

  it("sends a 2FA user's cookie from a session that never passed 2FA to login", async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { cookie } = await login(client, user);

    const res = await authorize({ client, cookie });

    expect(res.status).toBe(302);
    expect(res.headers.location!.startsWith(`${IAM}/login`)).toBe(true);
  });

  it('sends a requiresConsent client without consent to /consent by client_id, not client_key', async () => {
    const client = await oauthClient({ requiresConsent: true });
    const user = await createUser(t.db);
    const { cookie } = await login(client, user);

    const res = await authorize({ client, cookie });

    expect(res.status).toBe(302);
    const loc = new URL(res.headers.location!);
    expect(`${loc.origin}${loc.pathname}`).toBe(`${IAM}/consent`);
    expect(loc.searchParams.get('client_id')).toBe(client.id);
    expect(loc.searchParams.has('client_key')).toBe(false);
  });
});

describe('POST /auth/token (34e68c6)', () => {
  it('exchanges a code from /auth/authorize for an access token and sets the refresh cookie', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { cookie } = await login(client, user);
    const { verifier, challenge } = pkce();
    const code = new URL(
      (await authorize({ client, cookie, challenge })).headers.location!,
    ).searchParams.get('code')!;

    const res = await exchange({
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: client.id,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      token_type: 'Bearer',
      requires_2fa: false,
    });
    expect(refreshCookie(res.headers['set-cookie'], client.key)).toBeDefined();
    const claims = t.app
      .get(JwtService)
      .decode<{ sub: string }>(res.body.access_token);
    expect(claims.sub).toBe(user.id);
  });

  it('is 400 invalid_grant for a code used twice', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { code, verifier } = await codeFor(user.id, client);
    const body = {
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: client.id,
    };

    expect((await exchange(body)).status).toBe(200);
    const again = await exchange(body);
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_grant');
  });

  it('is 400 for a wrong verifier, and the code is then spent', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { code, verifier } = await codeFor(user.id, client);
    const body = { code, redirect_uri: REDIRECT, client_id: client.id };

    expect(
      (await exchange({ ...body, code_verifier: pkce().verifier })).status,
    ).toBe(400);
    expect((await exchange({ ...body, code_verifier: verifier })).status).toBe(
      400,
    );
  });

  it('is 400 for a redirect_uri other than the one the code was issued for', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { code, verifier } = await codeFor(user.id, client);
    const res = await exchange({
      code,
      code_verifier: verifier,
      redirect_uri: 'https://evil.test/cb',
      client_id: client.id,
    });
    expect(res.status).toBe(400);
  });

  it('is 400 for a grant_type other than authorization_code', async () => {
    const res = await t.http
      .post('/auth/token')
      .send({ grant_type: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unsupported_grant_type');
  });

  it("auto-joins the user to a first-party client's default role, but not a merchant client's", async () => {
    const dashboard = await oauthClient({ firstParty: true });
    const merchant = await oauthClient({ firstParty: false });
    const dashRole = await createRole(t.db, {
      clientId: dashboard.id,
      isDefault: true,
    });
    await createRole(t.db, { clientId: merchant.id, isDefault: true });
    const user = await createUser(t.db);

    for (const client of [dashboard, merchant]) {
      const { code, verifier } = await codeFor(user.id, client);
      const res = await exchange({
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id: client.id,
      });
      expect(res.status).toBe(200);
    }

    const roles = await t.db.query.userRolesTable.findMany({
      where: (x, { eq }) => eq(x.userId, user.id),
    });
    expect(roles.map((r) => r.roleId)).toEqual([dashRole.id]);
  });

  it('gives a 2FA user requires_2fa and a pending token', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { code, verifier } = await codeFor(user.id, client);

    const res = await exchange({
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: client.id,
    });

    expect(res.status).toBe(200);
    expect(res.body.requires_2fa).toBe(true);
    const claims = t.app
      .get(JwtService)
      .decode<{ mfa?: string }>(res.body.access_token);
    expect(claims.mfa).toBe('pending');
  });
});

describe('POST /auth/consent (34e68c6)', () => {
  async function consent(body: Record<string, unknown>, token?: string) {
    const req = t.http.post('/auth/consent');
    return (token ? req.set('Authorization', bearer(token)) : req).send(body);
  }

  async function setup() {
    const client = await oauthClient({ requiresConsent: true });
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { verifier, challenge } = pkce();
    const body = {
      client_id: client.id,
      redirect_uri: REDIRECT,
      scope: 'openid profile email',
      state: 'xyz',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    };
    return { client, accessToken, verifier, body };
  }

  it('is 401 without a logged-in user', async () => {
    const { body } = await setup();
    expect((await consent({ ...body, approved: true })).status).toBe(401);
  });

  it('is 400 for an unregistered redirect_uri, and mints no code', async () => {
    const { body, accessToken } = await setup();
    const res = await consent(
      { ...body, redirect_uri: 'https://evil.test/cb', approved: true },
      accessToken,
    );
    expect(res.status).toBe(400);
    expect(await t.db.select().from(schema.authCodesTable)).toEqual([]);
  });

  it('returns a redirect_url with a code the token endpoint accepts when approved', async () => {
    const { client, body, accessToken, verifier } = await setup();

    const res = await consent({ ...body, approved: true }, accessToken);

    expect(res.status).toBe(200);
    const url = new URL(res.body.redirect_url);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
    const tokens = await exchange({
      code: url.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: client.id,
    });
    expect(tokens.status).toBe(200);
  });

  it('returns a redirect_url with error=access_denied when denied', async () => {
    const { body, accessToken } = await setup();

    const res = await consent({ ...body, approved: false }, accessToken);

    expect(res.status).toBe(200);
    const url = new URL(res.body.redirect_url);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.has('code')).toBe(false);
  });
});

describe('POST /auth/sso-link (34e68c6)', () => {
  const params = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');

  const ssoLink = (body: Record<string, string>) =>
    t.http.post('/auth/sso-link').type('form').send(body).redirects(0);

  it('is 400 when fields are missing', async () => {
    expect((await ssoLink({ accessToken: 'x' })).status).toBe(400);
  });

  it('sends a revoked source session to login and sets no cookie', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { sid } = t.app.get(JwtService).decode<{ sid: string }>(accessToken);
    await t.app.get(SessionService).revoke(sid);

    const res = await ssoLink({
      accessToken,
      oauthParams: params({ client_id: client.id }),
    });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${IAM}/login`);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('sends an MFA-pending token to login', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    await enableTotp(t.app, user.id);
    const { accessToken } = await login(client, user);

    const res = await ssoLink({
      accessToken,
      oauthParams: params({ client_id: client.id }),
    });

    expect(res.headers.location).toBe(`${IAM}/login`);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('sends oauthParams that are not base64 JSON to login instead of failing', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);

    const res = await ssoLink({ accessToken, oauthParams: '%%%not-json%%%' });

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${IAM}/login`);
  });

  it('sets the client cookie, redirects to /auth/authorize with the params, and copies mfaVerifiedAt', async () => {
    const client = await oauthClient();
    const user = await createUser(t.db);
    const { accessToken } = await login(client, user);
    const { sid } = t.app.get(JwtService).decode<{ sid: string }>(accessToken);
    const verifiedAt = new Date('2026-01-01T00:00:00Z');
    await t.db
      .update(schema.sessionsTable)
      .set({ mfaVerifiedAt: verifiedAt })
      .where(eq(schema.sessionsTable.id, sid));

    const res = await ssoLink({
      accessToken,
      oauthParams: params({ client_key: client.key, state: 'xyz' }),
    });

    expect(res.status).toBe(302);
    const loc = new URL(res.headers.location!);
    expect(loc.pathname).toBe('/auth/authorize');
    expect(loc.searchParams.get('client_key')).toBe(client.key);
    expect(loc.searchParams.get('state')).toBe('xyz');
    const cookie = refreshCookie(res.headers['set-cookie'], client.key)!;
    expect(cookie.startsWith(`${getRefreshCookieName(client.key)}=`)).toBe(
      true,
    );
    const session = await t.app
      .get(SessionService)
      .validateRefreshToken(cookie.split('=').slice(1).join('='));
    expect(session!.sessionId).not.toBe(sid);
    expect((await sessionRow(session!.sessionId))!.mfaVerifiedAt).toEqual(
      verifiedAt,
    );
  });
});
