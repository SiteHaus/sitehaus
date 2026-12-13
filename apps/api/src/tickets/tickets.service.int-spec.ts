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
  createProject,
  createTestDb,
  createTicket,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { seedPermissionCatalog, twoTenants } from '../../test/tenancy';
import { TicketsService } from './tickets.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: TicketsService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(TicketsService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(async () => {
  await resetDb(db);
  await seedPermissionCatalog(db);
});

const ticketRow = (id: string) =>
  db.query.ticketsTable.findFirst({ where: eq(schema.ticketsTable.id, id) });

async function setup() {
  const { a, b } = await twoTenants(db);
  const aProject = await createProject(db, { clientId: a.client.id });
  const bProject = await createProject(db, { clientId: b.client.id });
  const mine = await createTicket(db, {
    projectId: aProject.id,
    authorId: a.member.id,
  });
  const theirs = await createTicket(db, {
    projectId: bProject.id,
    authorId: b.member.id,
  });
  const ctx = { userId: a.admin.id, clientId: a.client.id };
  return { a, b, aProject, bProject, mine, theirs, ctx };
}

describe("another client's tickets are out of reach", () => {
  it("list returns only A's, a projectId of B's project returns nothing (0d94800), and staff see both", async () => {
    const { a, bProject, mine, theirs } = await setup();

    expect((await svc.list({}, a.client.id)).tickets.map((t) => t.id)).toEqual([
      mine.id,
    ]);
    expect(
      (await svc.list({ projectId: bProject.id }, a.client.id)).tickets,
    ).toEqual([]);
    expect(
      (await svc.list({}, a.client.id, true)).tickets.map((t) => t.id).sort(),
    ).toEqual([mine.id, theirs.id].sort());
  });

  it("getById, update, transitionStatus and assign on B's ticket return null and change nothing", async () => {
    const { a, theirs, ctx } = await setup();

    expect(await svc.getById(theirs.id, a.client.id)).toBeNull();
    expect(
      await svc.update(theirs.id, a.client.id, { title: 'Hijacked' }, ctx),
    ).toBeNull();
    expect(
      await svc.transitionStatus(theirs.id, a.client.id, 'in_progress', ctx),
    ).toBeNull();
    expect(
      await svc.assign(theirs.id, a.client.id, a.admin.id, ctx),
    ).toBeNull();

    const row = (await ticketRow(theirs.id))!;
    expect(row).toMatchObject({
      title: theirs.title,
      status: 'open',
      assigneeId: null,
    });
  });

  it("create on B's project returns the error and adds nothing", async () => {
    const { bProject, ctx } = await setup();

    expect(
      await svc.create({ projectId: bProject.id, title: 'Sneaky' }, ctx),
    ).toEqual({
      error: 'Project not found or access denied',
    });
    expect(
      await db.query.ticketsTable.findMany({
        where: eq(schema.ticketsTable.title, 'Sneaky'),
      }),
    ).toEqual([]);
  });
});

describe('status and assignment', () => {
  it('follows open, in_progress, resolved, closed and refuses open to resolved', async () => {
    const { a, mine, ctx } = await setup();

    expect(
      await svc.transitionStatus(mine.id, a.client.id, 'resolved', ctx),
    ).toEqual({
      error: expect.stringContaining('Cannot transition'),
    });
    for (const status of ['in_progress', 'resolved', 'closed'] as const) {
      expect(
        await svc.transitionStatus(mine.id, a.client.id, status, ctx),
      ).toMatchObject({ status });
    }
  });

  it('assign to an unknown user returns "Assignee not found"', async () => {
    const { a, mine, ctx } = await setup();

    expect(
      await svc.assign(
        mine.id,
        a.client.id,
        '00000000-0000-4000-8000-000000000000',
        ctx,
      ),
    ).toEqual({
      error: 'Assignee not found',
    });
  });

  it("assign refuses a user who is not a member of the ticket's tenant", async () => {
    const { a, b, mine, ctx } = await setup();

    const res = await svc.assign(mine.id, a.client.id, b.member.id, ctx);

    expect(res).toEqual({ error: 'Assignee not found' });
    expect((await ticketRow(mine.id))!.assigneeId).toBeNull();
  });

  it("assign accepts a member of the ticket's tenant, and staff may assign anyone", async () => {
    const { a, b, mine, ctx } = await setup();

    expect(
      await svc.assign(mine.id, a.client.id, a.member.id, ctx),
    ).toMatchObject({ assigneeId: a.member.id });
    expect(
      await svc.assign(mine.id, a.client.id, b.admin.id, ctx, true),
    ).toMatchObject({ assigneeId: b.admin.id });
  });
});
