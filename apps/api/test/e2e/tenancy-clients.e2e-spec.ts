import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { eq, schema } from '@site-haus/db';
import { createRedirectUri, resetDb } from '@site-haus/testing';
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

const newClient = (key: string, firstParty: boolean) => ({
  key,
  name: `Client ${key}`,
  audience: `${key}.test`,
  firstParty,
});

const clientRow = (id: string) =>
  t.db.query.clientsTable.findFirst({ where: eq(schema.clientsTable.id, id) });

describe('POST /clients (2983471)', () => {
  it('a tenant admin creating a client gets firstParty false even when asking for true', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const admin = await actor(t, a.admin, dashboard);

    const res = await admin
      .call('post', '/clients', { tenant: a.client })
      .send(newClient('sneaky', true));

    expect(res.status).toBe(201);
    expect(res.body.client.firstParty).toBe(false);
    expect((await clientRow(res.body.client.id))!.firstParty).toBe(false);
  });

  it('staff can create a first-party client', async () => {
    const { dashboard, staff } = await createStaff(t.db);
    const me = await actor(t, staff, dashboard);

    const res = await me
      .call('post', '/clients')
      .send(newClient('internal', true));

    expect(res.status).toBe(201);
    expect((await clientRow(res.body.client.id))!.firstParty).toBe(true);
  });
});

describe('GET /clients/first-party (2983471)', () => {
  it('is 403 for a tenant admin and 200 for staff', async () => {
    const { dashboard, staff } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const admin = await actor(t, a.admin, dashboard);
    const me = await actor(t, staff, dashboard);

    expect(
      (await admin.call('get', '/clients/first-party', { tenant: a.client }))
        .status,
    ).toBe(403);
    const ok = await me.call('get', '/clients/first-party');
    expect(ok.status).toBe(200);
    expect(ok.body.staff.map((s: { id: string }) => s.id)).toContain(staff.id);
  });
});

describe('PATCH /clients/current (2983471)', () => {
  it('ignores firstParty, key and audience', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const admin = await actor(t, a.admin, dashboard);

    const res = await admin
      .call('patch', '/clients/current', { tenant: a.client })
      .send({
        name: 'Renamed',
        firstParty: true,
        key: 'stolen',
        audience: 'stolen.test',
      });

    expect(res.status).toBe(200);
    const row = (await clientRow(a.client.id))!;
    expect(row.name).toBe('Renamed');
    expect(row.firstParty).toBe(false);
    expect(row.key).toBe(a.client.key);
    expect(row.audience).toBe(a.client.audience);
  });
});

describe('DELETE /clients/current/redirect-uris/:id (2983471)', () => {
  it("is 404 for another tenant's URI, and the URI remains", async () => {
    const { dashboard } = await createStaff(t.db);
    const { a, b } = await twoTenants(t.db);
    await createRedirectUri(t.db, {
      clientId: b.client.id,
      uri: 'https://b.test/cb',
    });
    const bUri = (await t.db.query.clientRedirectUrisTable.findFirst({
      where: eq(schema.clientRedirectUrisTable.clientId, b.client.id),
    }))!;
    const admin = await actor(t, a.admin, dashboard);

    const res = await admin.call(
      'delete',
      `/clients/current/redirect-uris/${bUri.id}`,
      { tenant: a.client },
    );

    expect(res.status).toBe(404);
    expect(
      await t.db.query.clientRedirectUrisTable.findFirst({
        where: eq(schema.clientRedirectUrisTable.id, bUri.id),
      }),
    ).toBeDefined();
  });
});

describe('membership listings', () => {
  it("GET /clients/me/members lists only the acting tenant's members", async () => {
    const { dashboard } = await createStaff(t.db);
    const { a, b } = await twoTenants(t.db);
    const admin = await actor(t, a.admin, dashboard);

    const res = await admin.call('get', '/clients/me/members', {
      tenant: a.client,
    });

    expect(res.status).toBe(200);
    const ids = res.body.members.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual([a.admin.id, a.member.id].sort());
    expect(ids).not.toContain(b.admin.id);
  });

  it('GET /clients/me/clients lists only clients the caller belongs to', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a, b } = await twoTenants(t.db);
    const member = await actor(t, a.member, dashboard);

    const res = await member.call('get', '/clients/me/clients');

    expect(res.status).toBe(200);
    const ids = res.body.clients.map((c: { id: string }) => c.id);
    expect(ids).toContain(a.client.id);
    expect(ids).not.toContain(b.client.id);
  });
});
