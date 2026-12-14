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
  createTicket,
  createTicketAttachment,
  createUser,
  FakeStorage,
  resetDb,
} from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { StorageService } from '../storage/storage.service';
import { TicketAttachmentsService } from './ticket-attachments.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: TicketAttachmentsService;
let storage: FakeStorage;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(TicketAttachmentsService);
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

const file = (name = 'note.txt') =>
  ({
    buffer: Buffer.from('hello'),
    mimetype: 'text/plain',
    originalname: name,
    size: 5,
  }) as Express.Multer.File;

async function setup() {
  const a = await createClient(db);
  const b = await createClient(db);
  const user = await createUser(db);
  const mine = await createTicket(db, {
    projectId: (await createProject(db, { clientId: a.id })).id,
    authorId: user.id,
  });
  const theirs = await createTicket(db, {
    projectId: (await createProject(db, { clientId: b.id })).id,
    authorId: user.id,
  });
  return { a, b, user, mine, theirs, ctx: { userId: user.id, clientId: a.id } };
}

describe("another client's ticket", () => {
  it("list, upload and remove on B's ticket throw not_found for A", async () => {
    const { a, theirs, ctx } = await setup();
    const att = await createTicketAttachment(db, {
      ticketId: theirs.id,
      uploadedBy: ctx.userId,
    });

    await expect(svc.list(theirs.id, a.id)).rejects.toThrow('not_found');
    await expect(svc.upload(theirs.id, file(), ctx)).rejects.toThrow(
      'not_found',
    );
    await expect(svc.remove(att.id, theirs.id, ctx)).rejects.toThrow(
      'not_found',
    );

    expect(storage.objects.size).toBe(0);
    expect(storage.deleted).toEqual([]);
    expect(await db.query.ticketAttachmentsTable.findMany()).toHaveLength(1);
  });

  it("remove with A's ticket and B's attachment id returns false and deletes nothing", async () => {
    const { mine, theirs, ctx } = await setup();
    const att = await createTicketAttachment(db, {
      ticketId: theirs.id,
      uploadedBy: ctx.userId,
    });

    expect(await svc.remove(att.id, mine.id, ctx)).toBe(false);
    expect(storage.deleted).toEqual([]);
    expect(
      await db.query.ticketAttachmentsTable.findFirst({
        where: eq(schema.ticketAttachmentsTable.id, att.id),
      }),
    ).toBeDefined();
  });
});

describe('own ticket', () => {
  it('upload writes the object and a row, and remove deletes both', async () => {
    const { mine, ctx } = await setup();

    const up = await svc.upload(mine.id, file(), ctx);

    expect(storage.objects.has(up.storageKey)).toBe(true);
    expect(up.storageKey.startsWith(`tickets/${mine.id}/attachments/`)).toBe(
      true,
    );
    expect(await svc.remove(up.id, mine.id, ctx)).toBe(true);
    expect(storage.deleted).toEqual([up.storageKey]);
    expect(await db.query.ticketAttachmentsTable.findMany()).toEqual([]);
  });

  it('staff (isFirstParty) reach any ticket', async () => {
    const { a, theirs } = await setup();

    await expect(svc.list(theirs.id, a.id, true)).resolves.toEqual([]);
  });
});
