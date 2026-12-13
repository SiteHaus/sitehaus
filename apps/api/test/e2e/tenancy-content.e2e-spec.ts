import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { eq, schema } from '@site-haus/db';
import {
  assignRole,
  createAsset,
  createBusinessProfile,
  createDesignDocument,
  createProject,
  createRole,
  createUser,
  resetDb,
} from '@site-haus/testing';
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
    dashboard,
    admin: await actor(t, a.admin, dashboard),
    member: await actor(t, a.member, dashboard),
    staff: await actor(t, staff, dashboard),
  };
}

describe('business profiles (0e2064d)', () => {
  it('GET /business-profiles/:clientId for another tenant is 403; staff get 200', async () => {
    const { a, b, admin, staff } = await setup();
    await createBusinessProfile(t.db, {
      clientId: b.client.id,
      businessName: 'B Co',
    });

    expect(
      (
        await admin.call('get', `/business-profiles/${b.client.id}`, {
          tenant: a.client,
        })
      ).status,
    ).toBe(403);
    const asStaff = await staff.call(
      'get',
      `/business-profiles/${b.client.id}`,
    );
    expect(asStaff.status).toBe(200);
    expect(JSON.stringify(asStaff.body)).toContain('B Co');
  });

  it('POST and PATCH need profiles:manage', async () => {
    const { a, dashboard } = await setup();
    const reader = await createUser(t.db);
    const role = await createRole(t.db, {
      clientId: a.client.id,
      key: 'reader',
      perms: ['profiles:read'],
    });
    await assignRole(t.db, {
      userId: reader.id,
      clientId: a.client.id,
      roleId: role.id,
    });
    const me = await actor(t, reader, dashboard);
    const as = { tenant: a.client };

    expect(
      (
        await me
          .call('post', '/business-profiles', as)
          .send({ businessName: 'Mine' })
      ).status,
    ).toBe(403);
    expect(
      (
        await me
          .call('patch', '/business-profiles/me', as)
          .send({ businessName: 'Mine' })
      ).status,
    ).toBe(403);
    expect(await t.db.query.businessProfilesTable.findMany()).toEqual([]);
  });
});

describe('design documents', () => {
  it("each route under another tenant's project is 403", async () => {
    const { a, b, bProject, admin } = await setup();
    const before = await createDesignDocument(t.db, {
      projectId: bProject.id,
      createdBy: b.admin.id,
      content: 'secret',
    });
    const base = `/projects/${bProject.id}/design-document`;
    const as = { tenant: a.client };

    const statuses = [
      (await admin.call('get', base, as)).status,
      (await admin.call('post', base, as).send({ content: 'x' })).status,
      (await admin.call('patch', base, as).send({ content: 'x' })).status,
      (await admin.call('post', `${base}/publish`, as).send({})).status,
      (
        await admin
          .call('patch', `${base}/status`, as)
          .send({ status: 'in_review' })
      ).status,
      (await admin.call('get', `${base}/versions`, as)).status,
      (await admin.call('get', `${base}/versions/1`, as)).status,
    ];

    expect(statuses).toEqual([403, 403, 403, 403, 403, 403, 403]);
    const doc = await t.db.query.designDocumentsTable.findFirst({
      where: eq(schema.designDocumentsTable.projectId, bProject.id),
    });
    expect(doc).toMatchObject({
      content: 'secret',
      status: before.status,
      currentVersion: before.currentVersion,
    });
  });

  it('a client-role member may move status only to approved or amended', async () => {
    const { a, aProject, member } = await setup();
    await createDesignDocument(t.db, {
      projectId: aProject.id,
      createdBy: a.admin.id,
      status: 'in_review',
    });
    const path = `/projects/${aProject.id}/design-document/status`;
    const as = { tenant: a.client };

    expect(
      (await member.call('patch', path, as).send({ status: 'draft' })).status,
    ).toBe(403);
    expect(
      (await member.call('patch', path, as).send({ status: 'approved' }))
        .status,
    ).toBe(200);
    expect(
      (await member.call('patch', path, as).send({ status: 'amended' })).status,
    ).toBe(200);
    expect(
      (await member.call('patch', path, as).send({ status: 'in_review' }))
        .status,
    ).toBe(403);
  });

  it('staff may move it to any allowed status', async () => {
    const { a, aProject, staff } = await setup();
    await createDesignDocument(t.db, {
      projectId: aProject.id,
      createdBy: a.admin.id,
    });
    const path = `/projects/${aProject.id}/design-document/status`;

    for (const status of [
      'in_review',
      'draft',
      'in_review',
      'approved',
      'amended',
      'in_review',
    ]) {
      expect((await staff.call('patch', path).send({ status })).status).toBe(
        200,
      );
    }
  });
});

describe('assets', () => {
  it("each route under another tenant's project is 403", async () => {
    const { a, b, bProject, admin } = await setup();
    const theirs = await createAsset(t.db, {
      projectId: bProject.id,
      uploadedBy: b.admin.id,
    });
    const base = `/projects/${bProject.id}/assets`;
    const as = { tenant: a.client };

    const statuses = [
      (await admin.call('get', base, as)).status,
      (await admin.call('get', `${base}/${theirs.id}`, as)).status,
      (
        await admin
          .call('post', `${base}/upload`, as)
          .attach('file', Buffer.from('x'), {
            filename: 'a.png',
            contentType: 'image/png',
          })
      ).status,
      (
        await admin
          .call('patch', `${base}/${theirs.id}`, as)
          .send({ notes: 'x' })
      ).status,
      (await admin.call('delete', `${base}/${theirs.id}`, as)).status,
    ];

    expect(statuses).toEqual([403, 403, 403, 403, 403]);
    expect(t.storage.deleted).toEqual([]);
    expect(t.storage.objects.size).toBe(0);
  });

  it("GET /projects/<A's project>/assets/<B's asset> is 404", async () => {
    const { a, b, aProject, bProject, admin } = await setup();
    const theirs = await createAsset(t.db, {
      projectId: bProject.id,
      uploadedBy: b.admin.id,
    });

    const res = await admin.call(
      'get',
      `/projects/${aProject.id}/assets/${theirs.id}`,
      { tenant: a.client },
    );

    expect(res.status).toBe(404);
  });

  it('upload, then the download URL comes from storage, and delete removes the stored object', async () => {
    const { a, aProject, admin } = await setup();
    const base = `/projects/${aProject.id}/assets`;
    const as = { tenant: a.client };

    const up = await admin
      .call('post', `${base}/upload`, as)
      .attach('file', Buffer.from('png'), {
        filename: 'logo.png',
        contentType: 'image/png',
      });
    expect(up.status).toBe(201);
    const asset = up.body.asset ?? up.body;

    const got = await admin.call('get', `${base}/${asset.id}`, as);
    const downloadUrl = (got.body.asset ?? got.body).downloadUrl;
    expect(downloadUrl).toBe(`https://storage.test/${asset.storageKey}`);
    expect(t.storage.objects.has(asset.storageKey)).toBe(true);

    expect(
      (await admin.call('delete', `${base}/${asset.id}`, as)).status,
    ).toBeLessThan(300);
    expect(t.storage.deleted).toEqual([asset.storageKey]);
  });
});

describe('audit', () => {
  it("GET /audit lists only the acting tenant's entries", async () => {
    const { a, b, admin } = await setup();
    await t.db.insert(schema.auditLogTable).values([
      { clientId: a.client.id, action: 'a.happened' },
      { clientId: b.client.id, action: 'b.happened' },
    ]);

    const res = await admin.call('get', '/audit', { tenant: a.client });

    expect(res.status).toBe(200);
    const actions = res.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('a.happened');
    expect(actions).not.toContain('b.happened');
  });
});
