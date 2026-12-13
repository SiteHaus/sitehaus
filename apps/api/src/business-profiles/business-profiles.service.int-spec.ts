import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import {
  createBusinessProfile,
  createClient,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { BusinessProfilesService } from './business-profiles.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: BusinessProfilesService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(BusinessProfilesService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

describe('BusinessProfilesService', () => {
  it('create refuses a second profile for the same client', async () => {
    const a = await createClient(db);
    const user = await createUser(db);
    const ctx = { userId: user.id, clientId: a.id };
    await svc.create({ businessName: 'First' }, ctx);

    await expect(
      svc.create({ businessName: 'Second' }, ctx),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((await svc.getByClientId(a.id))!.businessName).toBe('First');
  });

  it("update changes only the given client's profile, and getByClientId returns each client's own", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const user = await createUser(db);
    await createBusinessProfile(db, { clientId: a.id, businessName: 'A Co' });
    await createBusinessProfile(db, { clientId: b.id, businessName: 'B Co' });

    await svc.update(
      a.id,
      { businessName: 'A Renamed' },
      { userId: user.id, clientId: a.id },
    );

    expect((await svc.getByClientId(a.id))!.businessName).toBe('A Renamed');
    expect((await svc.getByClientId(b.id))!.businessName).toBe('B Co');
    expect(await svc.getByClientId((await createClient(db)).id)).toBeNull();
  });
});
