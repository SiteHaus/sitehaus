import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { type TestingModule } from '@nestjs/testing';
import { createTestDb, createUser, resetDb } from '@site-haus/testing';
import { UserExistsError } from 'src/errors/auth.errors';
import { createTenantModule } from '../../test/int-module';
import { UsersService } from './users.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: UsersService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(UsersService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

describe('UsersService', () => {
  it('findByEmail matches regardless of case and surrounding spaces', async () => {
    const user = await createUser(db, { email: 'person@test.local' });
    expect((await svc.findByEmail('  Person@TEST.local '))?.id).toBe(user.id);
  });

  it('createUser normalizes the email and refuses one already taken', async () => {
    const created = await svc.createUser({
      email: ' New@Test.Local ',
      firstName: 'N',
      lastName: 'U',
    });
    expect(created.email).toBe('new@test.local');
    await expect(
      svc.createUser({
        email: 'NEW@test.local',
        firstName: 'N',
        lastName: 'U',
      }),
    ).rejects.toBeInstanceOf(UserExistsError);
  });

  it('createUserWithPassword stores the given hash with the user, and a taken email adds nothing', async () => {
    const user = await svc.createUserWithPassword({
      email: 'pw@test.local',
      firstName: 'P',
      lastName: 'W',
      passwordHash: 'hash-1',
    });
    expect((await svc.getPasswordCredential(user.id))?.passwordHash).toBe(
      'hash-1',
    );

    await expect(
      svc.createUserWithPassword({
        email: 'PW@test.local',
        firstName: 'P',
        lastName: 'W',
        passwordHash: 'h',
      }),
    ).rejects.toBeInstanceOf(UserExistsError);
    expect(await db.query.passwordCredentialsTable.findMany()).toHaveLength(1);
  });

  it('setVerified marks the user verified with a timestamp', async () => {
    const user = await createUser(db, { isVerified: false });
    const u = await svc.setVerified(user.id);
    expect(u.isVerified).toBe(true);
    expect(u.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('updateProfile changes only the given user', async () => {
    const me = await createUser(db);
    const other = await createUser(db);
    await svc.updateProfile(me.id, { firstName: 'Renamed' });
    expect((await svc.findById(me.id))?.firstName).toBe('Renamed');
    expect((await svc.findById(other.id))?.firstName).toBe(other.firstName);
  });

  it("updateEmail refuses an address another user holds, and allows the user's own", async () => {
    const me = await createUser(db, { email: 'me@test.local' });
    await createUser(db, { email: 'taken@test.local' });
    await expect(
      svc.updateEmail(me.id, 'Taken@test.local'),
    ).rejects.toBeInstanceOf(UserExistsError);
    expect((await svc.updateEmail(me.id, 'ME@test.local')).email).toBe(
      'me@test.local',
    );
  });

  it('deleteUser marks the user deleted and keeps the row', async () => {
    const user = await createUser(db);
    expect((await svc.deleteUser(user.id))?.status).toBe('deleted');
    expect((await svc.findById(user.id))?.status).toBe('deleted');
  });
});
