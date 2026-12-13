import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import { eq, schema } from '@site-haus/db';
import {
  createInvite,
  createRole,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { createTenant, seedPermissionCatalog } from '../../test/tenancy';
import { InvitesService } from './invites.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: InvitesService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(InvitesService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedPermissionCatalog(db);
});

const inviteRow = (id: string) =>
  db.query.invitesTable.findFirst({ where: eq(schema.invitesTable.id, id) });
const rolesOf = async (userId: string) =>
  (
    await db.query.userRolesTable.findMany({
      where: eq(schema.userRolesTable.userId, userId),
    })
  ).map((r) => r.roleId);
const newcomer = {
  password: 'Password123!',
  firstName: 'New',
  lastName: 'Person',
};

describe('InvitesService.create', () => {
  it('makes a 32-character code and revokes a pending invite to the same email on the same client (782489c)', async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const first = await svc.create({
      clientId: a.client.id,
      email: 'x@test.local',
    });
    const onB = await svc.create({
      clientId: b.client.id,
      email: 'x@test.local',
    });

    const second = await svc.create({
      clientId: a.client.id,
      email: 'X@test.local',
    });

    expect(second.code).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect((await inviteRow(first.inviteId))!.revokedAt).not.toBeNull();
    expect((await inviteRow(second.inviteId))!.revokedAt).toBeNull();
    expect((await inviteRow(onB.inviteId))!.revokedAt).toBeNull();
  });
});

describe('InvitesService.list and revoke', () => {
  it("lists only the client's invites and never the code hash", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const { invite } = await createInvite(db, {
      clientId: a.client.id,
      email: 'a@test.local',
    });
    await createInvite(db, { clientId: b.client.id, email: 'b@test.local' });

    const rows = await svc.list(a.client.id);

    expect(rows.map((r) => r.id)).toEqual([invite.id]);
    expect(rows[0]).not.toHaveProperty('codeHash');
  });

  it("revoke with another client's id throws and leaves the invite live", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const { invite } = await createInvite(db, {
      clientId: b.client.id,
      email: 'b@test.local',
    });

    await expect(svc.revoke(invite.id, a.client.id)).rejects.toThrow(
      'Invite not found or already revoked.',
    );
    expect((await inviteRow(invite.id))!.revokedAt).toBeNull();
  });
});

describe('InvitesService.check and accept', () => {
  it('check is valid for the right code and not for a wrong one', async () => {
    const a = await createTenant(db);
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'c@test.local',
    });

    expect(
      (await svc.check({ clientId: a.client.id, email: 'c@test.local', code }))
        .valid,
    ).toBe(true);
    expect(
      (
        await svc.check({
          clientId: a.client.id,
          email: 'c@test.local',
          code: 'nope',
        })
      ).valid,
    ).toBe(false);
  });

  it('five wrong codes revoke the invite, and the right code is then refused (782489c)', async () => {
    const a = await createTenant(db);
    const { invite, code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'd@test.local',
    });
    const attempt = (c: string) =>
      svc.accept({
        clientId: a.client.id,
        email: 'd@test.local',
        code: c,
        ...newcomer,
      });

    for (let i = 0; i < 5; i++) {
      await expect(attempt(`wrong-${i}`)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }

    const row = (await inviteRow(invite.id))!;
    expect(row.failedAttempts).toBe(5);
    expect(row.revokedAt).not.toBeNull();
    await expect(attempt(code)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(
      await db.query.usersTable.findFirst({
        where: eq(schema.usersTable.email, 'd@test.local'),
      }),
    ).toBeUndefined();
  });

  it('an invite at the attempt limit is refused by check and accept even before it is revoked', async () => {
    const a = await createTenant(db);
    const { invite, code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'l@test.local',
    });
    await db
      .update(schema.invitesTable)
      .set({ failedAttempts: 5 })
      .where(eq(schema.invitesTable.id, invite.id));

    expect(
      (await svc.check({ clientId: a.client.id, email: 'l@test.local', code }))
        .valid,
    ).toBe(false);
    await expect(
      svc.accept({
        clientId: a.client.id,
        email: 'l@test.local',
        code,
        ...newcomer,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("accept for a new email creates a verified user with the invite's roles", async () => {
    const a = await createTenant(db);
    const role = await createRole(db, {
      clientId: a.client.id,
      perms: ['projects:read'],
    });
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'e@test.local',
      roleIds: [role.id],
    });

    const res = await svc.accept({
      clientId: a.client.id,
      email: 'e@test.local',
      code,
      ...newcomer,
    });

    const user = (await db.query.usersTable.findFirst({
      where: eq(schema.usersTable.id, res.userId),
    }))!;
    expect(user.isVerified).toBe(true);
    expect(await rolesOf(user.id)).toEqual([role.id]);
  });

  it('accept for an existing user adds roles and leaves the password alone', async () => {
    const a = await createTenant(db);
    const existing = await createUser(db, { email: 'f@test.local' });
    const before = (await db.query.passwordCredentialsTable.findFirst({
      where: eq(schema.passwordCredentialsTable.userId, existing.id),
    }))!.passwordHash;
    const role = await createRole(db, {
      clientId: a.client.id,
      perms: ['projects:read'],
    });
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'f@test.local',
      roleIds: [role.id],
    });

    await svc.accept({
      clientId: a.client.id,
      email: 'f@test.local',
      code,
      password: 'Different123!',
    });

    expect(await rolesOf(existing.id)).toEqual([role.id]);
    const after = (await db.query.passwordCredentialsTable.findFirst({
      where: eq(schema.passwordCredentialsTable.userId, existing.id),
    }))!.passwordHash;
    expect(after).toBe(before);
  });

  it("accept with no roles on the invite gives the client's default role", async () => {
    const a = await createTenant(db);
    const def = await createRole(db, {
      clientId: a.client.id,
      key: 'member',
      isDefault: true,
    });
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'g@test.local',
    });

    const res = await svc.accept({
      clientId: a.client.id,
      email: 'g@test.local',
      code,
      ...newcomer,
    });

    expect(await rolesOf(res.userId)).toEqual([def.id]);
  });

  it('accept refuses an invite whose roles belong to another client, and creates no user', async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const foreign = await createRole(db, {
      clientId: b.client.id,
      perms: ['projects:manage'],
    });
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'h@test.local',
      roleIds: [foreign.id],
    });

    await expect(
      svc.accept({
        clientId: a.client.id,
        email: 'h@test.local',
        code,
        ...newcomer,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      await db.query.usersTable.findFirst({
        where: eq(schema.usersTable.email, 'h@test.local'),
      }),
    ).toBeUndefined();
  });

  it('accept refuses an expired invite', async () => {
    const a = await createTenant(db);
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'i@test.local',
      expiresAt: new Date(Date.now() - 1000),
    });

    await expect(
      svc.accept({
        clientId: a.client.id,
        email: 'i@test.local',
        code,
        ...newcomer,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a second accept of the same invite is refused', async () => {
    const a = await createTenant(db);
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'j@test.local',
    });
    const accept = () =>
      svc.accept({
        clientId: a.client.id,
        email: 'j@test.local',
        code,
        ...newcomer,
      });

    await accept();
    await expect(accept()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("an invite for one client can't be accepted on another", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const { code } = await createInvite(db, {
      clientId: a.client.id,
      email: 'k@test.local',
    });

    await expect(
      svc.accept({
        clientId: b.client.id,
        email: 'k@test.local',
        code,
        ...newcomer,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
