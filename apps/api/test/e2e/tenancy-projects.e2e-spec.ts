import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { eq, schema } from '@site-haus/db';
import { createMilestone, createProject, resetDb } from '@site-haus/testing';
import { createTestApp, type TestApp } from '../app';
import { actor, createStaff, twoTenants } from '../tenancy';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
  t.resend.reset();
  t.storage.reset();
});

const projectRow = (id: string) =>
  t.db.query.projectsTable.findFirst({
    where: eq(schema.projectsTable.id, id),
  });

async function setup() {
  const { dashboard, staff } = await createStaff(t.db);
  const { a, b } = await twoTenants(t.db);
  return {
    a,
    b,
    admin: await actor(t, a.admin, dashboard),
    member: await actor(t, a.member, dashboard),
    staff: await actor(t, staff, dashboard),
  };
}

describe('creating projects', () => {
  it('a non-staff project create lands in the acting tenant even when the body names another client (0d94800)', async () => {
    const { a, b, admin } = await setup();

    const res = await admin
      .call('post', '/projects', { tenant: a.client })
      .send({ clientId: b.client.id, name: 'Planted', type: 'saas' });

    expect(res.status).toBe(201);
    expect(
      (await projectRow(res.body.id ?? res.body.project?.id))!.clientId,
    ).toBe(a.client.id);
  });

  it('staff can create a project for another client', async () => {
    const { b, staff } = await setup();

    const res = await staff
      .call('post', '/projects')
      .send({ clientId: b.client.id, name: 'For B', type: 'saas' });

    expect(res.status).toBe(201);
    expect(
      (await projectRow(res.body.id ?? res.body.project?.id))!.clientId,
    ).toBe(b.client.id);
  });
});

describe("another tenant's project", () => {
  it('GET, PATCH, DELETE /projects/:id and PATCH /projects/:id/status are 404', async () => {
    const { a, b, admin } = await setup();
    const theirs = await createProject(t.db, {
      clientId: b.client.id,
      name: 'Theirs',
    });
    const as = { tenant: a.client };

    expect((await admin.call('get', `/projects/${theirs.id}`, as)).status).toBe(
      404,
    );
    expect(
      (
        await admin
          .call('patch', `/projects/${theirs.id}`, as)
          .send({ name: 'Hijacked' })
      ).status,
    ).toBe(404);
    expect(
      (await admin.call('delete', `/projects/${theirs.id}`, as)).status,
    ).toBe(404);
    expect(
      (
        await admin
          .call('patch', `/projects/${theirs.id}/status`, as)
          .send({ status: 'in_progress' })
      ).status,
    ).toBe(404);

    const row = (await projectRow(theirs.id))!;
    expect(row).toMatchObject({
      name: 'Theirs',
      status: 'submitted',
      isActive: true,
    });
  });

  it('a clientId in a PATCH body does not move a project', async () => {
    const { a, b, admin } = await setup();
    const mine = await createProject(t.db, { clientId: a.client.id });

    await admin
      .call('patch', `/projects/${mine.id}`, { tenant: a.client })
      .send({ name: 'Renamed', clientId: b.client.id });

    expect((await projectRow(mine.id))!.clientId).toBe(a.client.id);
  });
});

describe('a client-role member', () => {
  it('cannot create or change projects (403) but can read them', async () => {
    const { a, member } = await setup();
    const mine = await createProject(t.db, {
      clientId: a.client.id,
      name: 'Ours',
    });
    const as = { tenant: a.client };

    expect(
      (
        await member
          .call('post', '/projects', as)
          .send({ clientId: a.client.id, name: 'X', type: 'saas' })
      ).status,
    ).toBe(403);
    expect(
      (
        await member
          .call('patch', `/projects/${mine.id}`, as)
          .send({ name: 'Y' })
      ).status,
    ).toBe(403);
    expect(
      (
        await member
          .call('patch', `/projects/${mine.id}/status`, as)
          .send({ status: 'in_progress' })
      ).status,
    ).toBe(403);
    expect(
      (await member.call('delete', `/projects/${mine.id}`, as)).status,
    ).toBe(403);
    const read = await member.call('get', `/projects/${mine.id}`, as);
    expect(read.status).toBe(200);
    expect((await projectRow(mine.id))!.name).toBe('Ours');
  });

  it('can sign off a completed milestone on their own project', async () => {
    const { a, member } = await setup();
    const mine = await createProject(t.db, { clientId: a.client.id });
    const m = await createMilestone(t.db, {
      projectId: mine.id,
      status: 'completed',
    });

    const res = await member.call('post', `/milestones/${m.id}/sign-off`, {
      tenant: a.client,
    });

    expect(res.status).toBeLessThan(300);
    const row = await t.db.query.milestonesTable.findFirst({
      where: eq(schema.milestonesTable.id, m.id),
    });
    expect(row!.signedOffBy).toBe(a.member.id);
  });
});

describe('malformed ids', () => {
  it.failing(
    'SIT-324 GET /projects/not-a-uuid is 400 or 404, not 500',
    async () => {
      const { a, admin } = await setup();

      const res = await admin.call('get', '/projects/not-a-uuid', {
        tenant: a.client,
      });

      expect([400, 404]).toContain(res.status);
    },
  );
});
