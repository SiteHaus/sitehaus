import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import {
  assignRole,
  createClient,
  createRole,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import {
  createStaff,
  createTenant,
  seedPermissionCatalog,
} from '../../test/tenancy';
import { RolesService } from './roles.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: RolesService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(RolesService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedPermissionCatalog(db);
});

const roleRow = (id: string) =>
  db.query.rolesTable.findFirst({ where: (t, { eq }) => eq(t.id, id) });
const permsOf = async (roleId: string) =>
  (
    await db.query.rolePermissionsTable.findMany({
      where: (t, { eq }) => eq(t.roleId, roleId),
    })
  )
    .map((r) => r.perm)
    .sort();

describe('permission lookups', () => {
  it("permsForUserClient unions the user's roles on that client and is empty for another", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const user = await createUser(db);
    const r1 = await createRole(db, {
      clientId: a.id,
      perms: ['projects:read'],
    });
    const r2 = await createRole(db, {
      clientId: a.id,
      perms: ['tickets:read'],
    });
    await assignRole(db, { userId: user.id, clientId: a.id, roleId: r1.id });
    await assignRole(db, { userId: user.id, clientId: a.id, roleId: r2.id });

    expect(await svc.permsForUserClient(user.id, a.id)).toEqual(
      new Set(['projects:read', 'tickets:read']),
    );
    expect(await svc.permsForUserClient(user.id, b.id)).toEqual(new Set());
  });

  it("permsForRoles unions the client's own roles and is null when any role belongs to another client", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const r1 = await createRole(db, {
      clientId: a.id,
      perms: ['projects:read'],
    });
    const r2 = await createRole(db, {
      clientId: a.id,
      perms: ['tickets:read'],
    });
    const foreign = await createRole(db, {
      clientId: b.id,
      perms: ['audit:read'],
    });

    expect(await svc.permsForRoles([r1.id, r2.id], a.id)).toEqual(
      new Set(['projects:read', 'tickets:read']),
    );
    expect(await svc.permsForRoles([r1.id, foreign.id], a.id)).toBeNull();
  });

  it('isGenuineStaff is true only for the admin role on a first-party client', async () => {
    const { staff, dashboard } = await createStaff(db);
    const tenant = await createTenant(db);
    const helper = await createUser(db);
    const notAdmin = await createRole(db, {
      clientId: dashboard.id,
      key: 'member',
      perms: ['projects:read'],
    });
    await assignRole(db, {
      userId: helper.id,
      clientId: dashboard.id,
      roleId: notAdmin.id,
    });

    expect(await svc.isGenuineStaff(staff.id)).toBe(true);
    expect(await svc.isGenuineStaff(tenant.admin.id)).toBe(false);
    expect(await svc.isGenuineStaff(helper.id)).toBe(false);
  });
});

describe("another client's role is out of reach", () => {
  it('updateRole, deleteRole, getRolePerms and replaceRolePerms are NotFound and change nothing', async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const bRole = await createRole(db, {
      clientId: b.id,
      perms: ['projects:read'],
    });

    await expect(
      svc.updateRole(bRole.id, a.id, { name: 'Hijacked' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.deleteRole(bRole.id, a.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.getRolePerms(bRole.id, a.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      svc.replaceRolePerms(bRole.id, a.id, ['audit:read']),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect((await roleRow(bRole.id))!.name).toBe(bRole.name);
    expect(await permsOf(bRole.id)).toEqual(['projects:read']);
  });

  it("assignRoleToUser refuses another client's role", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const user = await createUser(db);
    const bRole = await createRole(db, { clientId: b.id });

    await expect(svc.assignRoleToUser(user.id, a.id, bRole.id)).rejects.toThrow(
      'Role does not belong to this client',
    );
    expect(await db.query.userRolesTable.findMany()).toEqual([]);
  });
});

describe('role changes', () => {
  it('createRole refuses a duplicate key and makes a new default the only default', async () => {
    const a = await createClient(db);
    const old = await createRole(db, {
      clientId: a.id,
      key: 'member',
      isDefault: true,
    });

    const fresh = await svc.createRole({
      clientId: a.id,
      key: 'viewer',
      name: 'Viewer',
      isDefault: true,
    });

    expect((await roleRow(old.id))!.isDefault).toBe(false);
    expect(fresh.isDefault).toBe(true);
    await expect(
      svc.createRole({ clientId: a.id, key: 'viewer', name: 'Again' }),
    ).rejects.toThrow('Role key already exists for this client');
  });

  it('updateRole to default makes it the only default', async () => {
    const a = await createClient(db);
    const old = await createRole(db, { clientId: a.id, isDefault: true });
    const other = await createRole(db, { clientId: a.id });

    const updated = await svc.updateRole(other.id, a.id, { isDefault: true });

    expect(updated.isDefault).toBe(true);
    expect((await roleRow(old.id))!.isDefault).toBe(false);
  });

  it('deleteRole refuses the default role', async () => {
    const a = await createClient(db);
    const def = await createRole(db, { clientId: a.id, isDefault: true });
    await expect(svc.deleteRole(def.id, a.id)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('replaceRolePerms swaps the set and rejects a perm not in the catalog', async () => {
    const a = await createTenant(db);
    const role = await createRole(db, {
      clientId: a.client.id,
      perms: ['projects:read'],
    });

    await svc.replaceRolePerms(role.id, a.client.id, [
      'tickets:read',
      'audit:read',
    ]);
    expect(await permsOf(role.id)).toEqual(['audit:read', 'tickets:read']);

    await expect(
      svc.replaceRolePerms(role.id, a.client.id, ['made:up']),
    ).rejects.toThrow('Unknown permissions: made:up');
    expect(await permsOf(role.id)).toEqual(['audit:read', 'tickets:read']);
  });

  it('assigning twice returns null the second time, and unassign removes only that row', async () => {
    const a = await createClient(db);
    const user = await createUser(db);
    const r1 = await createRole(db, { clientId: a.id });
    const r2 = await createRole(db, { clientId: a.id });

    expect(await svc.assignRoleToUser(user.id, a.id, r1.id)).not.toBeNull();
    expect(await svc.assignRoleToUser(user.id, a.id, r1.id)).toBeNull();
    await svc.assignRoleToUser(user.id, a.id, r2.id);
    await svc.unassignRoleFromUser(user.id, a.id, r1.id);

    const left = await db.query.userRolesTable.findMany({
      where: (t, { eq }) => eq(t.userId, user.id),
    });
    expect(left.map((r) => r.roleId)).toEqual([r2.id]);
  });
});
