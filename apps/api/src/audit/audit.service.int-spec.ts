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
import { createClient, createTestDb, resetDb } from '@site-haus/testing';
import { createTenantModule } from '../../test/int-module';
import { AuditService } from './audit.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let svc: AuditService;

beforeAll(async () => {
  mod = await createTenantModule(db);
  svc = mod.get(AuditService);
});
afterAll(async () => {
  await mod.close();
  await close();
});
beforeEach(() => resetDb(db));

async function logAt(
  clientId: string,
  action: string,
  day: number,
  targetId?: string,
) {
  await svc.log({ clientId, action, targetType: 'project', targetId });
  const [row] = await db
    .select()
    .from(schema.auditLogTable)
    .where(eq(schema.auditLogTable.action, action));
  await db
    .update(schema.auditLogTable)
    .set({ createdAt: new Date(Date.UTC(2026, 0, day)) })
    .where(eq(schema.auditLogTable.id, row!.id));
  return row!.id;
}

describe('AuditService.listForClient', () => {
  it("returns only that client's rows", async () => {
    const a = await createClient(db);
    const b = await createClient(db);
    const mine = await logAt(a.id, 'a.thing', 1);
    await logAt(b.id, 'b.thing', 1);

    expect((await svc.listForClient(a.id)).logs.map((l) => l.id)).toEqual([
      mine,
    ]);
  });

  it('filters by action, target and date range', async () => {
    const a = await createClient(db);
    const target = '11111111-1111-4111-8111-111111111111';
    const early = await logAt(a.id, 'project.created', 1, target);
    const mid = await logAt(a.id, 'project.updated', 5);
    const late = await logAt(a.id, 'project.cancelled', 9);

    const ids = async (f: Parameters<AuditService['listForClient']>[1]) =>
      (await svc.listForClient(a.id, f)).logs.map((l) => l.id);
    expect(await ids({ action: 'project.updated' })).toEqual([mid]);
    expect(await ids({ targetId: target })).toEqual([early]);
    expect(
      await ids({
        startDate: new Date(Date.UTC(2026, 0, 3)),
        endDate: new Date(Date.UTC(2026, 0, 7)),
      }),
    ).toEqual([mid]);
    expect(await ids({ targetType: 'project' })).toEqual([late, mid, early]);
  });

  it('paginates by cursor without repeats', async () => {
    const a = await createClient(db);
    const made = [
      await logAt(a.id, 'x.1', 1),
      await logAt(a.id, 'x.2', 2),
      await logAt(a.id, 'x.3', 3),
    ];

    const first = await svc.listForClient(a.id, { limit: 2 });
    const second = await svc.listForClient(a.id, {
      limit: 2,
      cursor: first.nextCursor,
    });

    expect(first.logs.map((l) => l.id)).toEqual([made[2], made[1]]);
    expect(second.logs.map((l) => l.id)).toEqual([made[0]]);
    expect(second.nextCursor).toBeUndefined();
  });
});
