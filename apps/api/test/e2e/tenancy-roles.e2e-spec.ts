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
  createRole,
  createUser,
  resetDb,
  type ClientRow,
} from '@site-haus/testing';
import { DEFAULT_ROLE_PERMS } from '@site-haus/validation/core/perms';
import { createTestApp, type TestApp } from '../app';
import { actor, createStaff, twoTenants, type Tenant } from '../tenancy';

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
const permsOf = async (roleId: string) =>
  (
    await t.db.query.rolePermissionsTable.findMany({
      where: eq(schema.rolePermissionsTable.roleId, roleId),
    })
  )
    .map((r) => r.perm)
    .sort();
const rolesOf = async (userId: string, clientId: string) =>
  (
    await t.db.query.userRolesTable.findMany({
      where: (r, { and, eq: e }) =>
        and(e(r.userId, userId), e(r.clientId, clientId)),
    })
  ).map((r) => r.roleId);

describe("another tenant's roles", () => {
  it("a tenant admin cannot read, change or delete another tenant's role by id", async () => {
    const { dashboard } = await createStaff(t.db);
    const { a, b } = await twoTenants(t.db);
    const bRole = await roleByKey(b.client.id, 'client');
    const before = await permsOf(bRole.id);
    const admin = await actor(t, a.admin, dashboard);
    const as = { tenant: a.client };

    expect(
      (await admin.call('get', `/roles/${bRole.id}/perms`, as)).status,
    ).toBe(404);
    expect(
      (
        await admin
          .call('patch', `/roles/${bRole.id}`, as)
          .send({ name: 'Hijacked' })
      ).status,
    ).toBe(404);
    expect((await admin.call('delete', `/roles/${bRole.id}`, as)).status).toBe(
      404,
    );
    expect(
      (
        await admin
          .call('post', `/roles/${bRole.id}/perms/replace`, as)
          .send({ perms: [] })
      ).status,
    ).toBe(404);

    const row = await roleByKey(b.client.id, 'client');
    expect(row.name).toBe(bRole.name);
    expect(await permsOf(bRole.id)).toEqual(before);
  });

  it("assigning another tenant's role is 400", async () => {
    const { dashboard } = await createStaff(t.db);
    const { a, b } = await twoTenants(t.db);
    const bAdminRole = await roleByKey(b.client.id, 'admin');
    const admin = await actor(t, a.admin, dashboard);

    const res = await admin.call(
      'post',
      `/roles/users/${a.member.id}/roles/${bAdminRole.id}`,
      {
        tenant: a.client,
      },
    );

    expect(res.status).toBe(400);
    expect(await rolesOf(a.member.id, b.client.id)).toEqual([]);
  });
});

describe('handing out permissions you do not hold', () => {
  // A delegated role manager: can see, edit and assign roles, and read projects, nothing else.
  const LIMITED = [
    'roles:read',
    'roles:assign',
    'roles:manage',
    'projects:read',
  ];

  async function roleManager(dashboard: ClientRow, a: Tenant) {
    const user = await createUser(t.db);
    const role = await createRole(t.db, {
      clientId: a.client.id,
      key: 'role-manager',
      perms: LIMITED,
    });
    await assignRole(t.db, {
      userId: user.id,
      clientId: a.client.id,
      roleId: role.id,
    });
    return { user, role, me: await actor(t, user, dashboard) };
  }

  it('a user with roles:assign cannot assign a role carrying perms they lack', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const { user, role, me } = await roleManager(dashboard, a);
    const adminRole = await roleByKey(a.client.id, 'admin');

    const res = await me.call(
      'post',
      `/roles/users/${user.id}/roles/${adminRole.id}`,
      { tenant: a.client },
    );

    expect(res.status).toBe(403);
    expect(await rolesOf(user.id, a.client.id)).toEqual([role.id]);
  });

  it('a user with roles:manage cannot add to a role perms they lack', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const { role, me } = await roleManager(dashboard, a);

    const res = await me
      .call('post', `/roles/${role.id}/perms/replace`, { tenant: a.client })
      .send({ perms: [...LIMITED, 'projects:manage'] });

    expect(res.status).toBe(403);
    expect(await permsOf(role.id)).toEqual([...LIMITED].sort());
  });

  it('a user with roles:manage cannot make a role carrying perms they lack the default', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const { me } = await roleManager(dashboard, a);
    const adminRole = await roleByKey(a.client.id, 'admin');

    const res = await me
      .call('patch', `/roles/${adminRole.id}`, { tenant: a.client })
      .send({ isDefault: true });

    expect(res.status).toBe(403);
    expect((await roleByKey(a.client.id, 'admin')).isDefault).toBe(false);
  });

  it('can still assign a role, or set role perms, within what they hold', async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const { me } = await roleManager(dashboard, a);
    const reader = await createRole(t.db, {
      clientId: a.client.id,
      key: 'reader',
      perms: ['projects:read'],
    });

    const assign = await me.call(
      'post',
      `/roles/users/${a.member.id}/roles/${reader.id}`,
      { tenant: a.client },
    );
    expect(assign.status).toBe(204);
    expect(await rolesOf(a.member.id, a.client.id)).toContain(reader.id);

    const replace = await me
      .call('post', `/roles/${reader.id}/perms/replace`, { tenant: a.client })
      .send({ perms: ['projects:read', 'roles:read'] });
    expect(replace.status).toBe(204);
    expect(await permsOf(reader.id)).toEqual(['projects:read', 'roles:read']);
  });
});

describe('the admin role on a first-party client', () => {
  // Holds every permission admin carries, but is not staff.
  async function developer(dashboard: ClientRow) {
    const user = await createUser(t.db);
    const role = await createRole(t.db, {
      clientId: dashboard.id,
      key: 'developer',
      perms: DEFAULT_ROLE_PERMS.admin,
    });
    await assignRole(t.db, {
      userId: user.id,
      clientId: dashboard.id,
      roleId: role.id,
    });
    return { user, me: await actor(t, user, dashboard) };
  }

  it('only staff can assign it', async () => {
    const { dashboard, staff } = await createStaff(t.db);
    const { user, me } = await developer(dashboard);
    const adminRole = await roleByKey(dashboard.id, 'admin');

    expect(
      (await me.call('post', `/roles/users/${user.id}/roles/${adminRole.id}`))
        .status,
    ).toBe(403);
    expect(await rolesOf(user.id, dashboard.id)).not.toContain(adminRole.id);

    const asStaff = await actor(t, staff, dashboard);
    expect(
      (
        await asStaff.call(
          'post',
          `/roles/users/${user.id}/roles/${adminRole.id}`,
        )
      ).status,
    ).toBe(204);
    expect(await rolesOf(user.id, dashboard.id)).toContain(adminRole.id);
  });

  it('only staff can make it the default', async () => {
    const { dashboard } = await createStaff(t.db);
    const { me } = await developer(dashboard);
    const adminRole = await roleByKey(dashboard.id, 'admin');

    expect(
      (
        await me
          .call('patch', `/roles/${adminRole.id}`)
          .send({ isDefault: true })
      ).status,
    ).toBe(403);
    expect((await roleByKey(dashboard.id, 'admin')).isDefault).toBe(false);
  });

  it('only staff can delete it or create a role with its key', async () => {
    const { dashboard } = await createStaff(t.db);
    const { me } = await developer(dashboard);
    const adminRole = await roleByKey(dashboard.id, 'admin');

    expect((await me.call('delete', `/roles/${adminRole.id}`)).status).toBe(
      403,
    );
    expect(await roleByKey(dashboard.id, 'admin')).toBeDefined();

    await t.db
      .delete(schema.rolesTable)
      .where(eq(schema.rolesTable.id, adminRole.id));
    expect(
      (await me.call('post', '/roles').send({ key: 'admin', name: 'Admin' }))
        .status,
    ).toBe(403);
    expect(
      await t.db.query.rolesTable.findFirst({
        where: (r, { and, eq: e }) =>
          and(e(r.clientId, dashboard.id), e(r.key, 'admin')),
      }),
    ).toBeUndefined();
  });

  it('only staff can invite someone into it', async () => {
    const { dashboard } = await createStaff(t.db);
    const { me } = await developer(dashboard);
    const adminRole = await roleByKey(dashboard.id, 'admin');

    const res = await me
      .call('post', '/invites')
      .send({ email: 'new@test.local', roleIds: [adminRole.id] });

    expect(res.status).toBe(403);
    expect(await t.db.query.invitesTable.findMany()).toEqual([]);
  });

  it("a tenant's own admin role is unaffected: its admin can assign it", async () => {
    const { dashboard } = await createStaff(t.db);
    const { a } = await twoTenants(t.db);
    const admin = await actor(t, a.admin, dashboard);
    const adminRole = await roleByKey(a.client.id, 'admin');

    const res = await admin.call(
      'post',
      `/roles/users/${a.member.id}/roles/${adminRole.id}`,
      { tenant: a.client },
    );

    expect(res.status).toBe(204);
    expect(await rolesOf(a.member.id, a.client.id)).toContain(adminRole.id);
  });
});
