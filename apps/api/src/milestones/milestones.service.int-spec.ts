import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { getQueueToken } from '@nestjs/bullmq';
import { type TestingModule } from '@nestjs/testing';
import { eq, schema } from '@site-haus/db';
import {
  createClient,
  createMilestone,
  createProject,
  createTestDb,
  createUser,
  FakeQueue,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { NOTIFICATIONS_QUEUE } from '../notifications/notifications.service';
import { MilestonesService } from './milestones.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: MilestonesService;
let queue: FakeQueue;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(MilestonesService);
  queue = mod.get(getQueueToken(NOTIFICATIONS_QUEUE));
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  queue.reset();
});

const msRow = (id: string) =>
  db.query.milestonesTable.findFirst({
    where: eq(schema.milestonesTable.id, id),
  });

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

describe("another client's milestones are out of reach (0d94800)", () => {
  it("create on B's project returns the error and adds nothing", async () => {
    const { bProject, ctx } = await setup();

    expect(await svc.create(bProject.id, { name: 'Sneaky' }, ctx)).toEqual({
      error: 'Project not found or access denied',
    });
    expect(await db.query.milestonesTable.findMany()).toEqual([]);
  });

  it("update and delete on B's milestone return null and false and change nothing", async () => {
    const { bProject, ctx } = await setup();
    const m = await createMilestone(db, {
      projectId: bProject.id,
      name: 'Theirs',
    });

    expect(await svc.update(m.id, { name: 'Hijacked' }, ctx)).toBeNull();
    expect(await svc.delete(m.id, ctx)).toBe(false);
    expect((await msRow(m.id))!.name).toBe('Theirs');
  });

  it("list on B's project returns null and listUpcoming returns only A's", async () => {
    const { a, aProject, bProject } = await setup();
    const due = new Date(Date.now() + 86_400_000);
    const mine = await createMilestone(db, { projectId: aProject.id });
    const theirs = await createMilestone(db, { projectId: bProject.id });
    await db.update(schema.milestonesTable).set({ dueDate: due });

    expect(await svc.list(bProject.id, a.id)).toBeNull();
    const upcoming = (await svc.listUpcoming(a.id, false)).map((m) => m.id);
    expect(upcoming).toEqual([mine.id]);
    expect(
      (await svc.listUpcoming(a.id, true)).map((m) => m.id).sort(),
    ).toEqual([mine.id, theirs.id].sort());
  });

  it("reorder with a mix of A's and B's ids moves only A's", async () => {
    const { aProject, bProject, ctx } = await setup();
    const m1 = await createMilestone(db, {
      projectId: aProject.id,
      sortOrder: 5,
    });
    const m2 = await createMilestone(db, {
      projectId: aProject.id,
      sortOrder: 6,
    });
    const theirs = await createMilestone(db, {
      projectId: bProject.id,
      sortOrder: 9,
    });

    await svc.reorder([theirs.id, m2.id, m1.id], ctx);

    expect((await msRow(theirs.id))!.sortOrder).toBe(9);
    expect((await msRow(m2.id))!.sortOrder).toBe(1);
    expect((await msRow(m1.id))!.sortOrder).toBe(2);
  });
});

describe('signOff', () => {
  it("returns null for B's milestone", async () => {
    const { a, user, bProject } = await setup();
    const m = await createMilestone(db, {
      projectId: bProject.id,
      status: 'completed',
    });

    expect(await svc.signOff(m.id, a.id, user.id)).toBeNull();
    expect((await msRow(m.id))!.signedOffAt).toBeNull();
  });

  it('refuses a milestone that is not completed', async () => {
    const { a, user, aProject } = await setup();
    const m = await createMilestone(db, {
      projectId: aProject.id,
      status: 'in_progress',
    });

    expect(await svc.signOff(m.id, a.id, user.id)).toEqual({
      error: 'Milestone is not completed yet',
    });
  });

  it('signs off once, queues one milestone.signed_off job, and refuses a second time', async () => {
    const { a, user, aProject } = await setup();
    const m = await createMilestone(db, {
      projectId: aProject.id,
      status: 'completed',
    });

    const res = await svc.signOff(m.id, a.id, user.id);

    expect(res).toMatchObject({ id: m.id, signedOffBy: user.id });
    expect(queue.jobs.map((j) => j.name)).toEqual(['milestone.signed_off']);
    expect(await svc.signOff(m.id, a.id, user.id)).toEqual({
      error: 'Milestone already signed off',
    });
    expect(queue.jobs).toHaveLength(1);
  });
});
