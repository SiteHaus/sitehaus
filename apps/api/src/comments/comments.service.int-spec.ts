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
  createComment,
  createDesignDocument,
  createProject,
  createTestDb,
  createTicket,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { CommentsService } from './comments.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: CommentsService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(CommentsService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

const commentRow = (id: string) =>
  db.query.commentsTable.findFirst({ where: eq(schema.commentsTable.id, id) });

async function setup() {
  const a = await createClient(db);
  const author = await createUser(db);
  const other = await createUser(db);
  const project = await createProject(db, { clientId: a.id });
  const ctx = (userId: string) => ({
    userId,
    clientId: a.id,
    isFirstParty: false,
  });
  return { a, author, other, project, ctx };
}

describe('resolveTargetClientId', () => {
  it('resolves project, ticket and design document targets, and null for an unknown id', async () => {
    const { a, author, project } = await setup();
    const ticket = await createTicket(db, {
      projectId: project.id,
      authorId: author.id,
    });
    const doc = await createDesignDocument(db, {
      projectId: project.id,
      createdBy: author.id,
    });

    expect(await svc.resolveTargetClientId('project', project.id)).toBe(a.id);
    expect(await svc.resolveTargetClientId('ticket', ticket.id)).toBe(a.id);
    expect(await svc.resolveTargetClientId('design_document', doc.id)).toBe(
      a.id,
    );
    expect(
      await svc.resolveTargetClientId(
        'project',
        '00000000-0000-4000-8000-000000000000',
      ),
    ).toBeNull();
  });
});

describe('list', () => {
  it('hides internal comments from non-employees and shows them to employees', async () => {
    const { a, author, project } = await setup();
    const open = await createComment(db, {
      targetType: 'project',
      targetId: project.id,
      authorId: author.id,
    });
    const internal = await createComment(db, {
      targetType: 'project',
      targetId: project.id,
      authorId: author.id,
      isInternal: true,
    });
    const q = { targetType: 'project' as const, targetId: project.id };

    expect((await svc.list(q, a.id, false)).comments.map((c) => c.id)).toEqual([
      open.id,
    ]);
    expect(
      (await svc.list(q, a.id, true)).comments.map((c) => c.id).sort(),
    ).toEqual([open.id, internal.id].sort());
  });

  it('paginates by cursor without repeats', async () => {
    const { a, author, project } = await setup();
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await createComment(db, {
        targetType: 'project',
        targetId: project.id,
        authorId: author.id,
      });
      await db
        .update(schema.commentsTable)
        .set({ createdAt: new Date(Date.UTC(2026, 0, 1 + i)) })
        .where(eq(schema.commentsTable.id, c.id));
      made.push(c.id);
    }
    const q = {
      targetType: 'project' as const,
      targetId: project.id,
      limit: 2,
    };

    const first = await svc.list(q, a.id, false);
    const second = await svc.list(
      { ...q, cursor: first.nextCursor },
      a.id,
      false,
    );

    expect(first.comments.map((c) => c.id)).toEqual([made[2], made[1]]);
    expect(second.comments.map((c) => c.id)).toEqual([made[0]]);
    expect(second.nextCursor).toBeUndefined();
  });
});

describe('create, update and remove', () => {
  it('create with a parent on a different target returns the error', async () => {
    const { a, author, project, ctx } = await setup();
    const otherProject = await createProject(db, { clientId: a.id });
    const parent = await createComment(db, {
      targetType: 'project',
      targetId: otherProject.id,
      authorId: author.id,
    });

    expect(
      await svc.create(
        {
          targetType: 'project',
          targetId: project.id,
          body: 'Reply',
          parentId: parent.id,
        },
        ctx(author.id),
      ),
    ).toEqual({ error: 'Parent comment belongs to a different target' });
  });

  it('update by a non-author returns the error and changes nothing', async () => {
    const { author, other, project, ctx } = await setup();
    const c = await createComment(db, {
      targetType: 'project',
      targetId: project.id,
      authorId: author.id,
      body: 'Mine',
    });

    expect(await svc.update(c.id, 'Edited', ctx(other.id))).toEqual({
      error: 'You can only edit your own comments',
    });
    expect((await commentRow(c.id))!.body).toBe('Mine');
  });

  it('remove by a non-author without canManage returns the error; with canManage it soft-deletes', async () => {
    const { author, other, project, ctx } = await setup();
    const c = await createComment(db, {
      targetType: 'project',
      targetId: project.id,
      authorId: author.id,
      body: 'Mine',
    });

    expect(
      await svc.remove(c.id, { ...ctx(other.id), canManage: false }),
    ).toEqual({
      error: 'You can only delete your own comments',
    });
    expect((await commentRow(c.id))!.body).toBe('Mine');

    await svc.remove(c.id, { ...ctx(other.id), canManage: true });
    expect((await commentRow(c.id))!.body).toBe('[deleted]');
  });
});
