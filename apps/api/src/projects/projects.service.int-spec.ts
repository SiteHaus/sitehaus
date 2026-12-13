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
import { ProjectsService } from './projects.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: ProjectsService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(ProjectsService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

const projectRow = (id: string) =>
  db.query.projectsTable.findFirst({ where: eq(schema.projectsTable.id, id) });

async function twoClients() {
  const a = await createClient(db);
  const b = await createClient(db);
  const user = await createUser(db);
  const ctx = { userId: user.id, clientId: a.id };
  return { a, b, user, ctx };
}

describe("another client's project is out of reach", () => {
  it('list, getById, update, transitionStatus and cancel do not see or change it', async () => {
    const { a, b, ctx } = await twoClients();
    const mine = await createProject(db, { clientId: a.id });
    const theirs = await createProject(db, { clientId: b.id, name: 'Theirs' });

    expect((await svc.list({}, a.id)).projects.map((p) => p.id)).toEqual([
      mine.id,
    ]);
    expect(await svc.getById(theirs.id, a.id)).toBeNull();
    expect(
      await svc.update(theirs.id, a.id, { name: 'Hijacked' }, ctx),
    ).toBeNull();
    expect(
      await svc.transitionStatus(theirs.id, a.id, 'in_progress', ctx),
    ).toBeNull();
    expect(await svc.cancel(theirs.id, a.id, ctx)).toBe(false);

    const row = (await projectRow(theirs.id))!;
    expect(row.name).toBe('Theirs');
    expect(row.status).toBe('submitted');
    expect(row.isActive).toBe(true);
  });

  it('with isFirstParty the same calls reach it', async () => {
    const { a, b, ctx } = await twoClients();
    const theirs = await createProject(db, { clientId: b.id });

    expect(
      (await svc.list({}, a.id, true)).projects.map((p) => p.id),
    ).toContain(theirs.id);
    expect(await svc.getById(theirs.id, a.id, true)).not.toBeNull();
    expect(
      (await svc.update(theirs.id, a.id, { name: 'Staff edit' }, ctx, true))!
        .name,
    ).toBe('Staff edit');
    expect(
      await svc.transitionStatus(theirs.id, a.id, 'in_progress', ctx, true),
    ).toMatchObject({
      status: 'in_progress',
    });
    expect(await svc.cancel(theirs.id, a.id, ctx, true)).toBe(true);
  });
});

describe('transitionStatus', () => {
  it('follows submitted, in_progress, launched, completed', async () => {
    const { a, ctx } = await twoClients();
    const p = await createProject(db, { clientId: a.id });

    for (const status of ['in_progress', 'launched', 'completed'] as const) {
      expect(await svc.transitionStatus(p.id, a.id, status, ctx)).toMatchObject(
        { status },
      );
    }
    expect((await projectRow(p.id))!.launchedAt).not.toBeNull();
  });

  it('refuses submitted to completed', async () => {
    const { a, ctx } = await twoClients();
    const p = await createProject(db, { clientId: a.id });

    const res = await svc.transitionStatus(p.id, a.id, 'completed', ctx);

    expect(res).toEqual({
      error: expect.stringContaining('Cannot transition'),
    });
    expect((await projectRow(p.id))!.status).toBe('submitted');
  });

  it('refuses anything from completed or cancelled', async () => {
    const { a, ctx } = await twoClients();
    for (const from of ['completed', 'cancelled'] as const) {
      const p = await createProject(db, { clientId: a.id, status: from });
      for (const to of [
        'submitted',
        'in_progress',
        'launched',
        'completed',
        'cancelled',
      ] as const) {
        expect(await svc.transitionStatus(p.id, a.id, to, ctx)).toEqual({
          error: expect.stringContaining('Cannot transition'),
        });
      }
    }
  });
});

describe('list filters', () => {
  it('filters by status, type and search', async () => {
    const { a } = await twoClients();
    const shop = await createProject(db, {
      clientId: a.id,
      name: 'Bakery shop',
      status: 'in_progress',
    });
    await db
      .update(schema.projectsTable)
      .set({ type: 'ecommerce' })
      .where(eq(schema.projectsTable.id, shop.id));
    const other = await createProject(db, {
      clientId: a.id,
      name: 'Portfolio site',
    });

    const ids = async (f: Parameters<ProjectsService['list']>[0]) =>
      (await svc.list(f, a.id)).projects.map((p) => p.id);
    expect(await ids({ status: 'in_progress' })).toEqual([shop.id]);
    expect(await ids({ type: 'ecommerce' })).toEqual([shop.id]);
    expect(await ids({ search: 'portfolio' })).toEqual([other.id]);
  });

  it('paginates by cursor without repeats', async () => {
    const { a } = await twoClients();
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await createProject(db, { clientId: a.id });
      await db
        .update(schema.projectsTable)
        .set({ updatedAt: new Date(Date.UTC(2026, 0, 1 + i)) })
        .where(eq(schema.projectsTable.id, p.id));
      made.push(p.id);
    }

    const first = await svc.list({ limit: 2 }, a.id);
    const second = await svc.list({ limit: 2, cursor: first.nextCursor }, a.id);

    expect(first.projects.map((p) => p.id)).toEqual([made[2], made[1]]);
    expect(first.nextCursor).toBe(made[1]);
    expect(second.projects.map((p) => p.id)).toEqual([made[0]]);
    expect(second.nextCursor).toBeUndefined();
  });
});
