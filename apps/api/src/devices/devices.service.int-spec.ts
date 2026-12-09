import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import {
  createClient,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { SessionService } from 'src/session/session.service';
import { createAuthModule } from '../../test/int-module';
import { DevicesService } from './devices.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let devices: DevicesService;
let sessions: SessionService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  devices = mod.get(DevicesService);
  sessions = mod.get(SessionService);
});
beforeEach(() => resetDb(db));
afterAll(async () => {
  await mod.close();
  await close();
});

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0';

const deviceOf = async (sessionId: string) =>
  (await db.query.sessionsTable.findFirst({
    where: (t, { eq }) => eq(t.id, sessionId),
  }))!.deviceId!;

const sessionRow = (id: string) =>
  db.query.sessionsTable.findFirst({ where: (t, { eq }) => eq(t.id, id) });

describe('DevicesService.resolveOrCreateForSession', () => {
  it('reuses the device of a live session with the same user agent', async () => {
    const client = await createClient(db);
    const other = await createClient(db);
    const user = await createUser(db);
    const a = await sessions.createSession({
      userId: user.id,
      clientId: client.id,
      ua: CHROME_MAC,
    });
    const b = await sessions.createSession({
      userId: user.id,
      clientId: other.id,
      ua: CHROME_MAC,
    });

    expect(await deviceOf(b.sessionId)).toBe(await deviceOf(a.sessionId));
  });

  it('creates a labelled device for a new user agent', async () => {
    const client = await createClient(db);
    const user = await createUser(db);
    const s = await sessions.createSession({
      userId: user.id,
      clientId: client.id,
      ua: FIREFOX_WIN,
    });

    const deviceId = await deviceOf(s.sessionId);
    const created = await db.query.devicesTable.findFirst({
      where: (t, { eq }) => eq(t.id, deviceId),
    });
    expect(created).toMatchObject({
      browser: 'Firefox',
      platform: 'Windows',
      label: 'Firefox on Windows',
    });
  });
});

describe('DevicesService.listForUserClient', () => {
  it('groups live sessions per device with counts, for that client only', async () => {
    const client = await createClient(db);
    const other = await createClient(db);
    const user = await createUser(db);
    await sessions.createSession({
      userId: user.id,
      clientId: client.id,
      ua: CHROME_MAC,
    });
    await sessions.createSession({
      userId: user.id,
      clientId: client.id,
      ua: FIREFOX_WIN,
    });
    await sessions.createSession({
      userId: user.id,
      clientId: other.id,
      ua: 'other-client-only-agent',
    });

    const list = await devices.listForUserClient(user.id, client.id);

    expect(list.map((d) => d.label).sort()).toEqual([
      'Chrome on Mac OS',
      'Firefox on Windows',
    ]);
    expect(list.every((d) => d.activeSessions === 1)).toBe(true);
  });
});

describe('DevicesService ownership', () => {
  async function victimDevice() {
    const client = await createClient(db);
    const victim = await createUser(db);
    const attacker = await createUser(db);
    const s = await sessions.createSession({
      userId: victim.id,
      clientId: client.id,
      ua: CHROME_MAC,
    });
    return {
      client,
      victim,
      attacker,
      s,
      deviceId: await deviceOf(s.sessionId),
    };
  }

  it("rename of another user's device throws NotFoundException and changes nothing", async () => {
    const { attacker, deviceId } = await victimDevice();

    await expect(
      devices.rename(attacker.id, deviceId, 'pwned'),
    ).rejects.toThrow(NotFoundException);

    const dev = await db.query.devicesTable.findFirst({
      where: (t, { eq }) => eq(t.id, deviceId),
    });
    expect(dev!.label).toBe('Chrome on Mac OS');
  });

  it("revoking another user's device throws ForbiddenException and revokes nothing", async () => {
    const { client, attacker, s, deviceId } = await victimDevice();

    await expect(
      devices.revokeAllSessionsForDevice(attacker.id, client.id, deviceId),
    ).rejects.toThrow(ForbiddenException);

    expect((await sessionRow(s.sessionId))!.revokedAt).toBeNull();
  });

  it("revoking your own device ends only that client's sessions on it", async () => {
    const { client, victim, s, deviceId } = await victimDevice();
    const other = await createClient(db);
    const elsewhere = await sessions.createSession({
      userId: victim.id,
      clientId: other.id,
      ua: CHROME_MAC,
    });

    await devices.revokeAllSessionsForDevice(victim.id, client.id, deviceId);

    expect((await sessionRow(s.sessionId))!.revokedAt).not.toBeNull();
    expect((await sessionRow(elsewhere.sessionId))!.revokedAt).toBeNull();
  });
});
