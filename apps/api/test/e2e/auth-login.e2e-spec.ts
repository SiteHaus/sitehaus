import { afterAll, beforeAll, beforeEach, expect, it } from '@jest/globals';
import { sql } from '@site-haus/db';
import { createClient, createUser, resetDb } from '@site-haus/testing';
import { getRefreshCookieName } from '../../src/auth/cookie/cookies';
import { createTestApp, type TestApp } from '../app';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
});

it('uses the test database, not DATABASE_URL from .env', async () => {
  const { rows } = await t.db.execute<{ name: string }>(
    sql`select current_database() as name`,
  );
  expect(rows[0]!.name).toMatch(/^sitehaus_test_api_e2e_\d+$/);
});

it('logs in, sets an HttpOnly refresh cookie, and /auth/me returns the user', async () => {
  const client = await createClient(t.db);
  const user = await createUser(t.db);

  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', client.key)
    .send({ email: user.email, password: user.password });

  expect(res.status).toBe(200);
  expect(res.body.accessToken).toEqual(expect.any(String));
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const refresh = cookies.find((c) =>
    c.startsWith(`${getRefreshCookieName(client.key)}=`),
  );
  expect(refresh).toMatch(/HttpOnly/i);

  const me = await t.http
    .get('/auth/me')
    .set('x-client-key', client.key)
    .set('Authorization', `Bearer ${res.body.accessToken}`);
  expect(me.status).toBe(200);
  expect(me.body.user.email).toBe(user.email);
});

it('rejects a wrong password with 401 and sets no cookie', async () => {
  const client = await createClient(t.db);
  const user = await createUser(t.db);

  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', client.key)
    .send({ email: user.email, password: 'Wrong-Password-123!' });

  expect(res.status).toBe(401);
  expect(res.headers['set-cookie']).toBeUndefined();
});

it('rejects login from an unknown client key', async () => {
  const user = await createUser(t.db);

  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', 'no-such-client')
    .send({ email: user.email, password: user.password });

  expect(res.status).toBe(401);
  expect(res.headers['set-cookie']).toBeUndefined();
});
