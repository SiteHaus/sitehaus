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
  createProject,
  createTicket,
  createTicketAttachment,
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

const ticketRow = (id: string) =>
  t.db.query.ticketsTable.findFirst({ where: eq(schema.ticketsTable.id, id) });

async function setup() {
  const { dashboard } = await createStaff(t.db);
  const { a, b } = await twoTenants(t.db);
  const aProject = await createProject(t.db, { clientId: a.client.id });
  const bProject = await createProject(t.db, { clientId: b.client.id });
  const theirs = await createTicket(t.db, {
    projectId: bProject.id,
    authorId: b.member.id,
  });
  return {
    a,
    b,
    aProject,
    bProject,
    theirs,
    admin: await actor(t, a.admin, dashboard),
    member: await actor(t, a.member, dashboard),
  };
}

describe("another tenant's ticket", () => {
  it('every /tickets route on it is 404 and nothing changes', async () => {
    const { a, theirs, admin } = await setup();
    const att = await createTicketAttachment(t.db, {
      ticketId: theirs.id,
      uploadedBy: a.admin.id,
    });
    const as = { tenant: a.client };
    const base = `/tickets/${theirs.id}`;

    expect((await admin.call('get', base, as)).status).toBe(404);
    expect(
      (await admin.call('patch', base, as).send({ title: 'Hijacked' })).status,
    ).toBe(404);
    expect(
      (
        await admin
          .call('patch', `${base}/status`, as)
          .send({ status: 'in_progress' })
      ).status,
    ).toBe(404);
    expect(
      (
        await admin
          .call('patch', `${base}/assign`, as)
          .send({ assigneeId: a.admin.id })
      ).status,
    ).toBe(404);
    expect((await admin.call('get', `${base}/attachments`, as)).status).toBe(
      404,
    );
    expect(
      (
        await admin
          .call('post', `${base}/attachments/upload`, as)
          .attach('file', Buffer.from('hi'), {
            filename: 'x.txt',
            contentType: 'text/plain',
          })
      ).status,
    ).toBe(404);
    expect(
      (await admin.call('delete', `${base}/attachments/${att.id}`, as)).status,
    ).toBe(404);

    expect(await ticketRow(theirs.id)).toMatchObject({
      title: theirs.title,
      status: 'open',
      assigneeId: null,
    });
    expect(t.storage.deleted).toEqual([]);
    expect(t.storage.objects.size).toBe(0);
  });

  it("GET /tickets?projectId=<B's project> returns nothing", async () => {
    const { a, bProject, admin } = await setup();

    const res = await admin.call('get', `/tickets?projectId=${bProject.id}`, {
      tenant: a.client,
    });

    expect(res.status).toBe(200);
    expect(res.body.tickets).toEqual([]);
  });
});

describe('a client-role member', () => {
  it('can create a ticket and upload an attachment on their own project but cannot PATCH it', async () => {
    const { a, aProject, member } = await setup();
    const as = { tenant: a.client };

    const created = await member
      .call('post', '/tickets', as)
      .send({ projectId: aProject.id, title: 'Broken link' });
    expect(created.status).toBe(201);
    const id = created.body.id ?? created.body.ticket?.id;

    const up = await member
      .call('post', `/tickets/${id}/attachments/upload`, as)
      .attach('file', Buffer.from('hi'), {
        filename: 'x.txt',
        contentType: 'text/plain',
      });
    expect(up.status).toBe(201);
    expect(t.storage.objects.size).toBe(1);

    expect(
      (
        await member
          .call('patch', `/tickets/${id}`, as)
          .send({ title: 'Changed' })
      ).status,
    ).toBe(403);
    expect((await ticketRow(id))!.title).toBe('Broken link');
  });
});

describe('assigning tickets (SIT-325)', () => {
  it("a tenant admin cannot assign their ticket to another tenant's user", async () => {
    const { a, b, aProject, admin } = await setup();
    const mine = await createTicket(t.db, {
      projectId: aProject.id,
      authorId: a.member.id,
    });
    const as = { tenant: a.client };

    const outsider = await admin
      .call('patch', `/tickets/${mine.id}/assign`, as)
      .send({ assigneeId: b.member.id });
    expect(outsider.status).toBeGreaterThanOrEqual(400);
    expect(outsider.status).toBeLessThan(500);
    expect((await ticketRow(mine.id))!.assigneeId).toBeNull();

    const member = await admin
      .call('patch', `/tickets/${mine.id}/assign`, as)
      .send({ assigneeId: a.member.id });
    expect(member.status).toBe(200);
    expect((await ticketRow(mine.id))!.assigneeId).toBe(a.member.id);
  });
});
