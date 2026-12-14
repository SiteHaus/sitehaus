import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { createProject, resetDb } from '@site-haus/testing';
import { createTestApp, type TestApp } from '../app';
import { actor, createStaff, twoTenants } from '../tenancy';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
  t.resend.reset();
  t.storage.reset();
});

describe('tenancy harness', () => {
  it('a tenant member sees their own project through the dashboard key', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const project = await createProject(t.db, { clientId: a.client.id });
    const me = await actor(t, a.member, dashboard);

    const res = await me.call('get', '/projects', { tenant: a.client });

    expect(res.status).toBe(200);
    expect(res.body.projects.map((p: { id: string }) => p.id)).toEqual([
      project.id,
    ]);
  });
});
