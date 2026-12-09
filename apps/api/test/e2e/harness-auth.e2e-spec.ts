import { afterAll, beforeAll, beforeEach, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';
import { createClient, createUser, resetDb } from '@site-haus/testing';
import { createTestApp, loginAs, type TestApp } from '../app';
import { bearer, enableTotp, pkce } from '../auth';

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

it('captures outgoing email in the fake, with its code', async () => {
  const client = await createClient(t.db, { firstParty: true });

  const res = await t.http
    .post('/auth/register')
    .set('x-client-key', client.key)
    .send({
      email: 'new-user@test.local',
      firstName: 'New',
      lastName: 'User',
      password: 'Password123!',
    });

  expect(res.status).toBe(200);
  expect(t.resend.lastCodeTo('new-user@test.local')).toMatch(/^\d{6}$/);
});

it('enableTotp turns 2FA on for the user', async () => {
  const client = await createClient(t.db);
  const user = await createUser(t.db);
  const { accessToken } = await loginAs(t, {
    email: user.email,
    password: user.password,
    clientKey: client.key,
  });

  const { secret, backupCodes } = await enableTotp(t.app, user.id);

  expect(secret).toEqual(expect.any(String));
  expect(backupCodes).toHaveLength(10);
  const status = await t.http
    .get('/auth/2fa/status')
    .set('x-client-key', client.key)
    .set('Authorization', bearer(accessToken));
  expect(status.body.enabled).toBe(true);
});

it('pkce challenge is the S256 of the verifier', () => {
  const { verifier, challenge } = pkce();
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
  expect(challenge).toBe(
    createHash('sha256').update(verifier).digest('base64url'),
  );
});
