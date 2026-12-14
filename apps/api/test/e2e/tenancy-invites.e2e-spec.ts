import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { eq, schema } from '@site-haus/db';
import {
  assignRole,
  createInvite,
  createRole,
  createUser,
  resetDb,
} from '@site-haus/testing';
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

const roleByKey = async (clientId: string, key: string) =>
  (await t.db.query.rolesTable.findFirst({
    where: (r, { and, eq: e }) => and(e(r.clientId, clientId), e(r.key, key)),
  }))!;
const invitesOn = (clientId: string) =>
  t.db.query.invitesTable.findMany({
    where: eq(schema.invitesTable.clientId, clientId),
  });

async function setup() {
  const { dashboard } = await createStaff(t.db);
  const { a, b } = await twoTenants(t.db);
  return { a, b, admin: await actor(t, a.admin, dashboard), dashboard };
}

describe('POST /invites', () => {
  it("returns the invite without code or codeHash, and the invitee's email carries the code", async () => {
    const { a, admin } = await setup();
    const reader = await createRole(t.db, {
      clientId: a.client.id,
      perms: ['projects:read'],
    });

    const res = await admin
      .call('post', '/invites', { tenant: a.client })
      .send({ email: 'new@test.local', roleIds: [reader.id] });

    expect(res.status).toBe(201);
    expect(res.body.invite).not.toHaveProperty('code');
    expect(res.body.invite).not.toHaveProperty('codeHash');
    expect(res.body).not.toHaveProperty('code');

    const mail = t.resend.sent.filter((m) => m.to.includes('new@test.local'));
    expect(mail).toHaveLength(1);
    const code = (mail[0]!.html ?? mail[0]!.text ?? '').match(
      /code=([A-Za-z0-9_-]{32})/,
    )?.[1];
    expect(code).toBeDefined();
    const check = await admin.call(
      'get',
      `/invites/check?clientId=${a.client.id}&email=new%40test.local&code=${code}`,
      { tenant: a.client },
    );
    expect(check.body.valid).toBe(true);
  });

  it('inviting with a role whose perms the inviter lacks is 403', async () => {
    const { a, dashboard } = await setup();
    const inviter = await createUser(t.db);
    const limited = await createRole(t.db, {
      clientId: a.client.id,
      key: 'inviter',
      perms: ['invites:read', 'invites:manage', 'projects:read'],
    });
    await assignRole(t.db, {
      userId: inviter.id,
      clientId: a.client.id,
      roleId: limited.id,
    });
    const me = await actor(t, inviter, dashboard);
    const adminRole = await roleByKey(a.client.id, 'admin');

    const res = await me
      .call('post', '/invites', { tenant: a.client })
      .send({ email: 'x@test.local', roleIds: [adminRole.id] });

    expect(res.status).toBe(403);
    expect(await invitesOn(a.client.id)).toEqual([]);
  });

  it("inviting with another tenant's role id is 400", async () => {
    const { a, b, admin } = await setup();
    const bRole = await roleByKey(b.client.id, 'client');

    const res = await admin
      .call('post', '/invites', { tenant: a.client })
      .send({ email: 'x@test.local', roleIds: [bRole.id] });

    expect(res.status).toBe(400);
    expect(await invitesOn(a.client.id)).toEqual([]);
  });

  it('inviting with no roles is refused when the default role carries a perm the inviter lacks', async () => {
    const { a, dashboard } = await setup();
    const inviter = await createUser(t.db);
    const limited = await createRole(t.db, {
      clientId: a.client.id,
      key: 'inviter',
      perms: ['invites:read', 'invites:manage'],
    });
    await assignRole(t.db, {
      userId: inviter.id,
      clientId: a.client.id,
      roleId: limited.id,
    });
    await createRole(t.db, {
      clientId: a.client.id,
      key: 'member',
      isDefault: true,
      perms: ['projects:read'],
    });
    const me = await actor(t, inviter, dashboard);

    const res = await me
      .call('post', '/invites', { tenant: a.client })
      .send({ email: 'x@test.local' });

    expect(res.status).toBe(403);
    expect(await invitesOn(a.client.id)).toEqual([]);
  });
});

describe('GET /invites and cancel', () => {
  it('GET /invites never returns codeHash', async () => {
    const { a, admin } = await setup();
    await createInvite(t.db, { clientId: a.client.id, email: 'p@test.local' });

    const res = await admin.call('get', '/invites', { tenant: a.client });

    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('codeHash');
    expect(JSON.stringify(res.body)).toContain('p@test.local');
  });

  it("POST /invites/:id/cancel with another tenant's invite fails and the invite stays live", async () => {
    const { a, b, admin } = await setup();
    const { invite } = await createInvite(t.db, {
      clientId: b.client.id,
      email: 'q@test.local',
    });

    const res = await admin.call('post', `/invites/${invite.id}/cancel`, {
      tenant: a.client,
    });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    const row = await t.db.query.invitesTable.findFirst({
      where: eq(schema.invitesTable.id, invite.id),
    });
    expect(row!.revokedAt).toBeNull();
  });
});
