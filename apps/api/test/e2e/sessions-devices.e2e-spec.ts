import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { JwtService } from '@nestjs/jwt';
import {
  assignRole,
  createClient,
  createRole,
  createUser,
  resetDb,
  type ClientRow,
  type UserRow,
} from '@site-haus/testing';
import { createTestApp, type TestApp } from '../app';
import { bearer } from '../auth';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetDb(t.db);
  t.resetThrottling();
  t.resend.reset();
});

const MEMBER_PERMS = [
  'sessions:read',
  'sessions:revoke',
  'devices:read',
  'devices:rename',
  'devices:revoke',
];
const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const FIREFOX_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0';

async function member(client: ClientRow, perms = MEMBER_PERMS) {
  const user = await createUser(t.db);
  const role = await createRole(t.db, { clientId: client.id, perms });
  await assignRole(t.db, {
    userId: user.id,
    clientId: client.id,
    roleId: role.id,
  });
  return user;
}

async function login(
  client: ClientRow,
  user: UserRow & { password: string },
  ua = CHROME_MAC,
) {
  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', client.key)
    .set('User-Agent', ua)
    .send({ email: user.email, password: user.password });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  const token = res.body.accessToken as string;
  const { sid } = t.app.get(JwtService).decode<{ sid: string }>(token);
  return { token, sid };
}

const call = (
  method: 'get' | 'post',
  path: string,
  client: ClientRow,
  token: string,
  ua = CHROME_MAC,
) =>
  t.http[method](path)
    .set('x-client-key', client.key)
    .set('User-Agent', ua)
    .set('Authorization', bearer(token));

const sessionRow = (id: string) =>
  t.db.query.sessionsTable.findFirst({ where: (x, { eq }) => eq(x.id, id) });

async function deviceOf(sid: string) {
  return (await sessionRow(sid))!.deviceId!;
}

describe('/session', () => {
  it('is 403 without sessions:read', async () => {
    const client = await createClient(t.db);
    const user = await createUser(t.db);
    const { token } = await login(client, user);

    expect((await call('get', '/session', client, token)).status).toBe(403);
  });

  it("lists only the caller's sessions on this client and marks the current one", async () => {
    const client = await createClient(t.db);
    const other = await createClient(t.db);
    const user = await member(client);
    const stranger = await member(client);
    const current = await login(client, user, CHROME_MAC);
    const second = await login(client, user, FIREFOX_WIN);
    await login(other, user);
    await login(client, stranger);

    const res = await call('get', '/session', client, current.token);

    expect(res.status).toBe(200);
    const sessions = res.body.sessions as { id: string; isCurrent: boolean }[];
    expect(sessions.map((s) => s.id).sort()).toEqual(
      [current.sid, second.sid].sort(),
    );
    expect(sessions.find((s) => s.isCurrent)!.id).toBe(current.sid);
  });

  it("is 404 for another user's session and leaves it live (748aebb)", async () => {
    const client = await createClient(t.db);
    const attacker = await member(client);
    const victim = await member(client);
    const { token } = await login(client, attacker);
    const target = await login(client, victim);

    const res = await call(
      'post',
      `/session/${target.sid}/revoke`,
      client,
      token,
    );

    expect(res.status).toBe(404);
    expect((await sessionRow(target.sid))!.revokedAt).toBeNull();
    expect((await call('get', '/auth/me', client, target.token)).status).toBe(
      200,
    );
  });

  it("revokes the caller's other session, whose token then fails", async () => {
    const client = await createClient(t.db);
    const user = await member(client);
    const current = await login(client, user, CHROME_MAC);
    const other = await login(client, user, FIREFOX_WIN);

    const res = await call(
      'post',
      `/session/${other.sid}/revoke`,
      client,
      current.token,
    );

    expect(res.status).toBe(204);
    expect(
      (await call('get', '/auth/me', client, other.token, FIREFOX_WIN)).status,
    ).toBe(401);
  });

  it('revoke-others keeps the current session', async () => {
    const client = await createClient(t.db);
    const user = await member(client);
    const current = await login(client, user, CHROME_MAC);
    const other = await login(client, user, FIREFOX_WIN);

    const res = await call(
      'post',
      '/session/revoke-others',
      client,
      current.token,
    );

    expect(res.status).toBe(204);
    expect((await sessionRow(current.sid))!.revokedAt).toBeNull();
    expect((await sessionRow(other.sid))!.revokedAt).not.toBeNull();
  });
});

describe('/devices', () => {
  it("lists the caller's devices", async () => {
    const client = await createClient(t.db);
    const user = await member(client);
    const { token } = await login(client, user, CHROME_MAC);
    await login(client, user, FIREFOX_WIN);

    const res = await call('get', '/devices', client, token);

    expect(res.status).toBe(200);
    expect(
      (res.body.devices as { label: string }[]).map((d) => d.label).sort(),
    ).toEqual(['Chrome on Mac OS', 'Firefox on Windows']);
  });

  it("is 404 when renaming another user's device", async () => {
    const client = await createClient(t.db);
    const attacker = await member(client);
    const victim = await member(client);
    const { token } = await login(client, attacker);
    const target = await login(client, victim, FIREFOX_WIN);
    const deviceId = await deviceOf(target.sid);

    const res = await call(
      'post',
      `/devices/${deviceId}/rename`,
      client,
      token,
    ).send({
      label: 'pwned',
    });

    expect(res.status).toBe(404);
    const dev = await t.db.query.devicesTable.findFirst({
      where: (x, { eq }) => eq(x.id, deviceId),
    });
    expect(dev!.label).toBe('Firefox on Windows');
  });

  it("is 403 when revoking another user's device, and revokes nothing", async () => {
    const client = await createClient(t.db);
    const attacker = await member(client);
    const victim = await member(client);
    const { token } = await login(client, attacker);
    const target = await login(client, victim, FIREFOX_WIN);

    const res = await call(
      'post',
      `/devices/${await deviceOf(target.sid)}/revoke`,
      client,
      token,
    );

    expect(res.status).toBe(403);
    expect((await sessionRow(target.sid))!.revokedAt).toBeNull();
  });

  it("revoking your own device ends that device's sessions", async () => {
    const client = await createClient(t.db);
    const user = await member(client);
    const current = await login(client, user, CHROME_MAC);
    const other = await login(client, user, FIREFOX_WIN);

    const res = await call(
      'post',
      `/devices/${await deviceOf(other.sid)}/revoke`,
      client,
      current.token,
    );

    expect(res.status).toBe(204);
    expect((await sessionRow(other.sid))!.revokedAt).not.toBeNull();
    expect((await sessionRow(current.sid))!.revokedAt).toBeNull();
  });
});
