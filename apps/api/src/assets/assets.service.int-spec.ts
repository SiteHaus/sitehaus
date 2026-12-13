import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { type TestingModule } from '@nestjs/testing';
import { eq, schema } from '@site-haus/db';
import {
  createAsset,
  createClient,
  createProject,
  createTestDb,
  createUser,
  FakeStorage,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { StorageService } from '../storage/storage.service';
import { AssetsService } from './assets.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: AssetsService;
let storage: FakeStorage;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(AssetsService);
  storage = mod.get(StorageService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  storage.reset();
});

const file = (name: string, mimetype: string) =>
  ({
    buffer: Buffer.from('x'),
    mimetype,
    originalname: name,
    size: 1,
  }) as Express.Multer.File;

async function setup() {
  const a = await createClient(db);
  const b = await createClient(db);
  const user = await createUser(db);
  const aProject = await createProject(db, { clientId: a.id });
  const bProject = await createProject(db, { clientId: b.id });
  return {
    a,
    b,
    user,
    aProject,
    bProject,
    ctx: { userId: user.id, clientId: a.id },
  };
}

describe('AssetsService', () => {
  it('verifyProjectAccess is true for own, false for another client, true for staff', async () => {
    const { a, b, aProject } = await setup();

    expect(await svc.verifyProjectAccess(aProject.id, a.id)).toBeTruthy();
    expect(await svc.verifyProjectAccess(aProject.id, b.id)).toBeFalsy();
    expect(await svc.verifyProjectAccess(aProject.id, b.id, true)).toBeTruthy();
  });

  it("getById, update and remove with A's project and B's asset id return null or false and touch nothing", async () => {
    const { user, aProject, bProject, ctx } = await setup();
    const theirs = await createAsset(db, {
      projectId: bProject.id,
      uploadedBy: user.id,
    });

    expect(await svc.getById(theirs.id, aProject.id)).toBeNull();
    expect(
      await svc.update(theirs.id, aProject.id, { notes: 'Hijacked' }, ctx),
    ).toBeNull();
    expect(await svc.remove(theirs.id, aProject.id, ctx)).toBe(false);

    expect(storage.deleted).toEqual([]);
    const row = await db.query.assetsTable.findFirst({
      where: eq(schema.assetsTable.id, theirs.id),
    });
    expect(row!.notes).toBeNull();
  });

  it('upload stores the object and a row; list filters by file type', async () => {
    const { aProject, ctx } = await setup();

    const img = await svc.upload(
      aProject.id,
      file('logo.png', 'image/png'),
      'logo',
      ctx,
    );
    await svc.upload(
      aProject.id,
      file('brief.pdf', 'application/pdf'),
      undefined,
      ctx,
    );

    expect(storage.objects.has(img.storageKey)).toBe(true);
    expect((await svc.list(aProject.id, {})).assets).toHaveLength(2);
    expect(
      (await svc.list(aProject.id, { fileType: 'image' })).assets.map(
        (x) => x.id,
      ),
    ).toEqual([img.id]);
  });

  it('remove of an own asset deletes the row and the stored object', async () => {
    const { aProject, ctx } = await setup();
    const img = await svc.upload(
      aProject.id,
      file('logo.png', 'image/png'),
      undefined,
      ctx,
    );

    expect(await svc.remove(img.id, aProject.id, ctx)).toBe(true);
    expect(storage.deleted).toEqual([img.storageKey]);
    expect(await db.query.assetsTable.findMany()).toEqual([]);
  });
});
