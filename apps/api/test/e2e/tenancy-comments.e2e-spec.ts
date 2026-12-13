import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { eq, schema } from '@site-haus/db';
import { createComment, createProject, resetDb } from '@site-haus/testing';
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

const bodyOf = async (id: string) =>
  (await t.db.query.commentsTable.findFirst({
    where: eq(schema.commentsTable.id, id),
  }))!.body;

async function setup() {
  const { dashboard, staff } = await createStaff(t.db);
  const { a, b } = await twoTenants(t.db);
  const aProject = await createProject(t.db, { clientId: a.client.id });
  const bProject = await createProject(t.db, { clientId: b.client.id });
  return {
    a,
    b,
    aProject,
    bProject,
    aAdmin: await actor(t, a.admin, dashboard),
    aMember: await actor(t, a.member, dashboard),
    bAdmin: await actor(t, b.admin, dashboard),
    staff: await actor(t, staff, dashboard),
  };
}

describe('comments across tenants (f110a34)', () => {
  it("listing or posting on another tenant's project is 403", async () => {
    const { a, bProject, aAdmin } = await setup();
    const as = { tenant: a.client };

    const list = await aAdmin.call(
      'get',
      `/comments?targetType=project&targetId=${bProject.id}`,
      as,
    );
    const post = await aAdmin
      .call('post', '/comments', as)
      .send({ targetType: 'project', targetId: bProject.id, body: 'Hello' });

    expect(list.status).toBe(403);
    expect(post.status).toBe(403);
    expect(await t.db.query.commentsTable.findMany()).toEqual([]);
  });

  it('a client-role member never sees internal comments; staff do', async () => {
    const { a, aProject, aMember, staff } = await setup();
    const open = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.admin.id,
    });
    const internal = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.admin.id,
      isInternal: true,
    });
    const path = `/comments?targetType=project&targetId=${aProject.id}`;

    const asMember = await aMember.call('get', path, { tenant: a.client });
    const asStaff = await staff.call('get', path);

    expect(asMember.body.comments.map((c: { id: string }) => c.id)).toEqual([
      open.id,
    ]);
    expect(
      asStaff.body.comments.map((c: { id: string }) => c.id).sort(),
    ).toEqual([open.id, internal.id].sort());
  });

  it('an author can delete their own comment', async () => {
    const { a, aProject, aMember } = await setup();
    const c = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.member.id,
    });

    expect(
      (await aMember.call('delete', `/comments/${c.id}`, { tenant: a.client }))
        .status,
    ).toBe(204);
    expect(await bodyOf(c.id)).toBe('[deleted]');
  });

  it('a member who is not the author and lacks comments:manage cannot delete it (403) and it remains', async () => {
    const { a, aProject, aMember } = await setup();
    const c = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.admin.id,
      body: 'Keep me',
    });

    expect(
      (await aMember.call('delete', `/comments/${c.id}`, { tenant: a.client }))
        .status,
    ).toBe(403);
    expect(await bodyOf(c.id)).toBe('Keep me');
  });

  it("a same-tenant admin with comments:manage can delete another member's comment", async () => {
    const { a, aProject, aAdmin } = await setup();
    const c = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.member.id,
    });

    expect(
      (await aAdmin.call('delete', `/comments/${c.id}`, { tenant: a.client }))
        .status,
    ).toBe(204);
    expect(await bodyOf(c.id)).toBe('[deleted]');
  });

  it('an admin of another tenant cannot delete the comment (403) and it remains', async () => {
    const { a, b, aProject, bAdmin } = await setup();
    const c = await createComment(t.db, {
      targetType: 'project',
      targetId: aProject.id,
      authorId: a.member.id,
      body: 'Keep me',
    });

    expect(
      (await bAdmin.call('delete', `/comments/${c.id}`, { tenant: b.client }))
        .status,
    ).toBe(403);
    expect(await bodyOf(c.id)).toBe('Keep me');
  });
});
