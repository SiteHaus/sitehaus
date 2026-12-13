import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import { createRole, createTestDb, resetDb } from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { createTenant, seedPermissionCatalog } from '../../test/tenancy';
import { ModulesService } from './modules.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: ModulesService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(ModulesService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedPermissionCatalog(db);
});

const moduleId = async (key: string) =>
  (await db.query.permissionModulesTable.findFirst({
    where: (t, { eq }) => eq(t.key, key),
  }))!.id;

describe('ModulesService', () => {
  it('enabling a module affects only that client', async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    const commerce = await moduleId('commerce');

    await svc.enableModule(a.client.id, commerce);

    const enabled = async (clientId: string) =>
      (await svc.listModules(clientId)).find((m) => m.key === 'commerce')!
        .enabled;
    expect(await enabled(a.client.id)).toBe(true);
    expect(await enabled(b.client.id)).toBe(false);
  });

  it('refuses to enable or disable a core module', async () => {
    const a = await createTenant(db);
    const iam = await moduleId('iam');
    await expect(svc.enableModule(a.client.id, iam)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(svc.disableModule(a.client.id, iam)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("refuses to disable a module while one of the client's roles uses its perms", async () => {
    const a = await createTenant(db);
    const commerce = await moduleId('commerce');
    await svc.enableModule(a.client.id, commerce);
    await createRole(db, { clientId: a.client.id, perms: ['products:read'] });

    await expect(svc.disableModule(a.client.id, commerce)).rejects.toThrow(
      'Cannot disable module',
    );
  });

  it('validatePermissionsForClient rejects perms from a module the client has not enabled', async () => {
    const a = await createTenant(db);
    const b = await createTenant(db);
    await svc.enableModule(b.client.id, await moduleId('commerce'));

    expect(
      await svc.validatePermissionsForClient(a.client.id, [
        'projects:read',
        'products:read',
      ]),
    ).toEqual({
      valid: false,
      invalidPerms: ['products:read'],
    });
    expect(
      (await svc.validatePermissionsForClient(b.client.id, ['products:read']))
        .valid,
    ).toBe(true);
  });
});
