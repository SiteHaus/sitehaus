import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { eq, schema } from '@site-haus/db';
import {
  createRedirectUri,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { DEFAULT_ROLE_PERMS } from '@site-haus/validation/core/perms';
import { type TestingModule } from '@nestjs/testing';
import { createTenantModule } from '../../test/int-module';
import { createTenant, seedPermissionCatalog } from '../../test/tenancy';
import { createClientSchema } from '@site-haus/validation/forms/client';
import { ClientsService } from './clients.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: ClientsService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(ClientsService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedPermissionCatalog(db);
});

// Built the way the controller builds it, so schema defaults are filled in.
const input = (key: string) =>
  createClientSchema.parse({
    key,
    name: `Client ${key}`,
    audience: `${key}.test`,
  });

const permsOf = async (roleId: string) =>
  new Set(
    (
      await db.query.rolePermissionsTable.findMany({
        where: (t, { eq: e }) => e(t.roleId, roleId),
      })
    ).map((r) => r.perm),
  );

describe('ClientsService.create', () => {
  it('seeds admin, member and client roles with the default perms, makes the creator admin, and enables core modules', async () => {
    const creator = await createUser(db);

    const client = await svc.create(input('acme'), { userId: creator.id });

    const roles = await db.query.rolesTable.findMany({
      where: (t, { eq: e }) => e(t.clientId, client.id),
    });
    expect(roles.map((r) => r.key).sort()).toEqual([
      'admin',
      'client',
      'member',
    ]);
    const byKey = Object.fromEntries(roles.map((r) => [r.key, r]));
    expect(await permsOf(byKey.admin.id)).toEqual(
      new Set(DEFAULT_ROLE_PERMS.admin),
    );
    expect(await permsOf(byKey.member.id)).toEqual(
      new Set(DEFAULT_ROLE_PERMS.member),
    );
    expect(await permsOf(byKey.client.id)).toEqual(
      new Set(DEFAULT_ROLE_PERMS.client),
    );
    expect(byKey.member.isDefault).toBe(true);
    const membership = await db.query.userRolesTable.findMany({
      where: (t, { eq: e }) => e(t.userId, creator.id),
    });
    expect(membership).toEqual([
      expect.objectContaining({ clientId: client.id, roleId: byKey.admin.id }),
    ]);
    const coreModules = await db.query.permissionModulesTable.findMany({
      where: (t, { eq: e }) => e(t.isCore, true),
    });
    const enabled = await db.query.clientModulesTable.findMany({
      where: (t, { eq: e }) => e(t.clientId, client.id),
    });
    expect(enabled.map((m) => m.moduleId).sort()).toEqual(
      coreModules.map((m) => m.id).sort(),
    );
  });

  it('defaults firstParty to false, and so does a raw insert without the column (34defea)', async () => {
    const creator = await createUser(db);
    const client = await svc.create(input('plain'), { userId: creator.id });
    expect(client.firstParty).toBe(false);

    const [raw] = await db
      .insert(schema.clientsTable)
      .values({ key: 'raw', name: 'Raw', audience: 'raw.test' })
      .returning();
    expect(raw!.firstParty).toBe(false);
  });

  it('refuses a duplicate key', async () => {
    const creator = await createUser(db);
    await svc.create(input('dup'), { userId: creator.id });
    await expect(
      svc.create(input('dup'), { userId: creator.id }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ClientsService.update', () => {
  it('changes only name, allowedScopes and requiresConsent (2983471)', async () => {
    const { client } = await createTenant(db);

    const updated = await svc.update(client.id, {
      name: 'Renamed',
      requiresConsent: true,
      ...({
        firstParty: true,
        key: 'stolen',
        audience: 'stolen.test',
      } as object),
    } as Parameters<ClientsService['update']>[1]);

    expect(updated.name).toBe('Renamed');
    expect(updated.requiresConsent).toBe(true);
    expect(updated.firstParty).toBe(false);
    expect(updated.key).toBe(client.key);
    expect(updated.audience).toBe(client.audience);
  });

  it('is NotFound for an unknown client', async () => {
    await expect(
      svc.update('00000000-0000-4000-8000-000000000000', {
        name: 'x',
      } as Parameters<ClientsService['update']>[1]),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ClientsService redirect URIs', () => {
  const uriOf = async (clientId: string) =>
    (await db.query.clientRedirectUrisTable.findFirst({
      where: (t, { eq: e }) => e(t.clientId, clientId),
    }))!;

  it("lists only the client's own", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    await createRedirectUri(db, {
      clientId: a.client.id,
      uri: 'https://a.test/cb',
    });
    await createRedirectUri(db, {
      clientId: b.client.id,
      uri: 'https://b.test/cb',
    });

    expect((await svc.listRedirectUris(a.client.id)).map((u) => u.uri)).toEqual(
      ['https://a.test/cb'],
    );
  });

  it("removing another client's URI is NotFound and removes nothing (2983471)", async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    await createRedirectUri(db, {
      clientId: b.client.id,
      uri: 'https://b.test/cb',
    });
    const bUri = await uriOf(b.client.id);

    await expect(
      svc.removeRedirectUri(a.client.id, bUri.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(
      await db.query.clientRedirectUrisTable.findFirst({
        where: eq(schema.clientRedirectUrisTable.id, bUri.id),
      }),
    ).toBeDefined();
  });

  it('refuses a duplicate URI on the same client', async () => {
    const a = await createTenant(db);
    await svc.addRedirectUri(a.client.id, 'https://a.test/cb');
    await expect(
      svc.addRedirectUri(a.client.id, 'https://a.test/cb'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
