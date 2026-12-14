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
  createClient,
  createProject,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { DesignDocumentsService } from './design-documents.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: DesignDocumentsService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(DesignDocumentsService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

async function setup() {
  const a = await createClient(db);
  const b = await createClient(db);
  const user = await createUser(db);
  const project = await createProject(db, { clientId: a.id });
  return { a, b, user, project, ctx: { userId: user.id, clientId: a.id } };
}

const docRow = (projectId: string) =>
  db.query.designDocumentsTable.findFirst({
    where: eq(schema.designDocumentsTable.projectId, projectId),
  });

describe('DesignDocumentsService', () => {
  it('verifyProjectAccess is true for own, false for another client, true for staff', async () => {
    const { a, b, project } = await setup();

    expect(await svc.verifyProjectAccess(project.id, a.id)).toBeTruthy();
    expect(await svc.verifyProjectAccess(project.id, b.id)).toBeFalsy();
    expect(await svc.verifyProjectAccess(project.id, b.id, true)).toBeTruthy();
  });

  it('create then publish bumps the version and stores a version row', async () => {
    const { project, ctx } = await setup();
    await svc.create(project.id, 'v1 text', ctx);

    await svc.publish(project.id, 'first cut', ctx);
    await svc.updateContent(project.id, 'v2 text');
    await svc.publish(project.id, undefined, ctx);

    const doc = (await docRow(project.id))!;
    expect(doc.currentVersion).toBe(2);
    const versions = await svc.listVersions(doc.id);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect((await svc.getVersion(doc.id, 1))!.content).toBe('v1 text');
    expect((await svc.getVersion(doc.id, 2))!.content).toBe('v2 text');
    expect(await svc.getVersion(doc.id, 3)).toBeNull();
  });

  it('transitionStatus follows its table, stamps approval on approved and clears it on amended', async () => {
    const { user, project, ctx } = await setup();
    await svc.create(project.id, undefined, ctx);

    expect(await svc.transitionStatus(project.id, 'approved', ctx)).toEqual({
      error: expect.stringContaining('Cannot transition'),
    });
    await svc.transitionStatus(project.id, 'in_review', ctx);
    await svc.transitionStatus(project.id, 'approved', ctx);
    expect(await docRow(project.id)).toMatchObject({
      status: 'approved',
      approvedBy: user.id,
    });
    expect((await docRow(project.id))!.approvedAt).not.toBeNull();

    await svc.transitionStatus(project.id, 'amended', ctx);
    expect(await docRow(project.id)).toMatchObject({
      status: 'amended',
      approvedBy: null,
      approvedAt: null,
    });
  });
});
