import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { createProject, resetDb, type ProjectRow } from '@site-haus/testing';
import { createTestApp, type TestApp } from '../app';
import { bearer } from '../auth';
import {
  actor,
  createStaff,
  twoTenants,
  type Tenant,
  type TestUser,
} from '../tenancy';
import { type ClientRow } from '@site-haus/testing';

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

type World = {
  dashboard: ClientRow;
  staff: TestUser;
  a: Tenant;
  b: Tenant;
  projectA: ProjectRow;
  projectB: ProjectRow;
};

async function world(): Promise<World> {
  const { dashboard, staff } = await createStaff(t.db);
  const { a, b } = await twoTenants(t.db);
  const projectA = await createProject(t.db, { clientId: a.client.id });
  const projectB = await createProject(t.db, { clientId: b.client.id });
  return { dashboard, staff, a, b, projectA, projectB };
}

const ids = (body: { projects?: { id: string }[] }) =>
  (body.projects ?? []).map((p) => p.id);

describe('tenant guard chain (GET /projects)', () => {
  it("a member through the dashboard key with their own x-client-id sees only their tenant's projects", async () => {
    const w = await world();
    const me = await actor(t, w.a.member, w.dashboard);

    const res = await me.call('get', '/projects', { tenant: w.a.client });

    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([w.projectA.id]);
  });

  it("a member through the dashboard key with another tenant's x-client-id is refused (SIT-311)", async () => {
    const w = await world();
    const me = await actor(t, w.a.member, w.dashboard);

    const res = await me.call('get', '/projects', { tenant: w.b.client });

    expect(res.status).toBe(403);
    expect(res.body.projects).toBeUndefined();
  });

  it("a tenant admin through the dashboard key with another tenant's x-client-id is refused", async () => {
    const w = await world();
    const me = await actor(t, w.a.admin, w.dashboard);

    const res = await me.call('get', '/projects', { tenant: w.b.client });

    expect(res.status).toBe(403);
    expect(res.body.projects).toBeUndefined();
  });

  it("genuine staff through the dashboard key with no x-client-id see every tenant's projects", async () => {
    const w = await world();
    const me = await actor(t, w.staff, w.dashboard);

    const res = await me.call('get', '/projects');

    expect(res.status).toBe(200);
    expect(ids(res.body).sort()).toEqual([w.projectA.id, w.projectB.id].sort());
  });

  it("a member logged in on their own client key who adds another tenant's x-client-id gets 400", async () => {
    const w = await world();
    const me = await actor(t, w.a.member, w.a.client);

    const res = await me.call('get', '/projects', { tenant: w.b.client });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Client header mismatch');
  });

  it("a token for tenant A sent with only tenant B's x-client-id gets 401", async () => {
    const w = await world();
    const me = await actor(t, w.a.admin, w.a.client);

    const res = await t.http
      .get('/projects')
      .set('Authorization', bearer(me.token))
      .set('x-client-id', w.b.client.id);

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Token audience mismatch');
  });

  it('an unknown x-client-id is refused with 401', async () => {
    const w = await world();
    const me = await actor(t, w.a.member, w.dashboard);

    const res = await me
      .call('get', '/projects')
      .set('x-client-id', '00000000-0000-4000-8000-000000000000');

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Unknown client');
  });

  it("a member through the dashboard key with no x-client-id sees no tenant's projects", async () => {
    const w = await world();
    const me = await actor(t, w.a.member, w.dashboard);

    const res = await me.call('get', '/projects');

    expect(res.status).toBe(403);
    expect(ids(res.body)).toEqual([]);
  });
});
