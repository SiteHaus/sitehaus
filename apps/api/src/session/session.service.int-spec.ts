import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import { type ConfigType } from '@nestjs/config';
import {
  createClient,
  createSession,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { AuditService } from 'src/audit/audit.service';
import authConfig from 'src/conf/auth.config';
import { CryptoService } from 'src/crypto/crypto.service';
import { DevicesService } from 'src/devices/devices.service';
import { SessionService } from './session.service';

const { db, close } = createTestDb();
const authCfg = authConfig() as ConfigType<typeof authConfig>;
const crypto = new CryptoService(authCfg);
const svc = new SessionService(
  db,
  crypto,
  {} as DevicesService, // revoke never touches devices
  new AuditService(db, crypto),
  authCfg,
);

beforeEach(() => resetDb(db));
afterAll(() => close());

describe('SessionService.revoke against a real database', () => {
  it("revokes the caller's own session and writes an audit row", async () => {
    const client = await createClient(db);
    const owner = await createUser(db);
    const s = await createSession(db, {
      userId: owner.id,
      clientId: client.id,
    });

    const ok = await svc.revoke(s.id, {
      clientId: client.id,
      userId: owner.id,
    });

    expect(ok).toBe(true);
    const row = await db.query.sessionsTable.findFirst({
      where: (t, { eq }) => eq(t.id, s.id),
    });
    expect(row!.revokedAt).not.toBeNull();
    const audit = await db.query.auditLogTable.findMany({
      where: (t, { eq }) => eq(t.targetId, s.id),
    });
    expect(audit.map((a) => a.action)).toEqual(['session.revoked']);
  });

  it("refuses to revoke another user's session and leaves it active", async () => {
    const client = await createClient(db);
    const owner = await createUser(db);
    const attacker = await createUser(db);
    const s = await createSession(db, {
      userId: owner.id,
      clientId: client.id,
    });

    const ok = await svc.revoke(s.id, {
      clientId: client.id,
      userId: attacker.id,
    });

    expect(ok).toBe(false);
    const row = await db.query.sessionsTable.findFirst({
      where: (t, { eq }) => eq(t.id, s.id),
    });
    expect(row!.revokedAt).toBeNull();
  });
});
