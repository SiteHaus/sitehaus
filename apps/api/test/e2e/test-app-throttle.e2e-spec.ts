import { afterAll, beforeAll, beforeEach, expect, it } from '@jest/globals';
import { createClient, createUser, resetDb } from '@site-haus/testing';
import { createTestApp, loginAs, type TestApp } from '../app';

// The harness resets rate-limit counters between tests, so a file can log in
// as often as it needs. Rate limiting itself gets its own dedicated spec.
let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
});

for (let i = 1; i <= 6; i++) {
  it(`login ${i} of 6 in one file is not rate limited`, async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    await expect(
      loginAs(t, {
        email: user.email,
        password: user.password,
        clientKey: client.key,
      }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });
  });
}
