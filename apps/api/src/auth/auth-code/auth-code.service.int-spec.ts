import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { type TestingModule } from '@nestjs/testing';
import { schema } from '@site-haus/db';
import {
  createClient,
  createTestDb,
  createUser,
  resetDb,
} from '@site-haus/testing';
import { type Queue } from 'bullmq';
import { pkce } from '../../../test/auth';
import { createAuthModule } from '../../../test/int-module';
import { AuthCodeCleanupProcessor } from './auth-code-cleanup.processor';
import { AuthCodeService } from './auth-code.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let codes: AuthCodeService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  codes = mod.get(AuthCodeService);
});
beforeEach(() => resetDb(db));
afterAll(async () => {
  await mod.close();
  await close();
});

const REDIRECT = 'https://app.test/callback';

async function issued() {
  const client = await createClient(db);
  const user = await createUser(db);
  const { verifier, challenge } = pkce();
  const { code } = await codes.create({
    userId: user.id,
    clientId: client.id,
    redirectUri: REDIRECT,
    codeChallenge: challenge,
  });
  return { client, user, verifier, code };
}

const codeRows = () => db.select().from(schema.authCodesTable);

const backdateAll = () =>
  db
    .update(schema.authCodesTable)
    .set({ expiresAt: new Date(Date.now() - 1000) });

describe('AuthCodeService.consume', () => {
  it('with the right verifier returns a live session and links the code to it', async () => {
    const { client, user, verifier, code } = await issued();

    const res = await codes.consume({
      code,
      codeVerifier: verifier,
      clientId: client.id,
      redirectUri: REDIRECT,
    });

    expect(res.userId).toBe(user.id);
    const session = await db.query.sessionsTable.findFirst({
      where: (t, { eq }) => eq(t.id, res.sessionId),
    });
    expect(session).toMatchObject({ clientId: client.id, revokedAt: null });
    const [row] = await codeRows();
    expect(row!.sessionId).toBe(res.sessionId);
    expect(row!.consumedAt).not.toBeNull();
  });

  it('fails on a wrong verifier and burns the code', async () => {
    const { client, verifier, code } = await issued();
    const attempt = (codeVerifier: string) =>
      codes.consume({
        code,
        codeVerifier,
        clientId: client.id,
        redirectUri: REDIRECT,
      });

    await expect(attempt(pkce().verifier)).rejects.toThrow(
      'PKCE validation failed',
    );
    await expect(attempt(verifier)).rejects.toThrow(
      'Invalid authorization code',
    );
  });

  it('fails for another client', async () => {
    const { verifier, code } = await issued();
    const other = await createClient(db);
    await expect(
      codes.consume({
        code,
        codeVerifier: verifier,
        clientId: other.id,
        redirectUri: REDIRECT,
      }),
    ).rejects.toThrow('Client ID mismatch');
  });

  it('fails for another redirect_uri', async () => {
    const { client, verifier, code } = await issued();
    await expect(
      codes.consume({
        code,
        codeVerifier: verifier,
        clientId: client.id,
        redirectUri: 'https://evil.test/callback',
      }),
    ).rejects.toThrow('Redirect URI mismatch');
  });

  it('fails for an expired code', async () => {
    const { client, verifier, code } = await issued();
    await backdateAll();
    await expect(
      codes.consume({
        code,
        codeVerifier: verifier,
        clientId: client.id,
        redirectUri: REDIRECT,
      }),
    ).rejects.toThrow('Invalid authorization code');
  });

  it('fails for a code already used', async () => {
    const { client, verifier, code } = await issued();
    const input = {
      code,
      codeVerifier: verifier,
      clientId: client.id,
      redirectUri: REDIRECT,
    };
    await codes.consume(input);
    await expect(codes.consume(input)).rejects.toThrow(
      'Invalid authorization code',
    );
  });

  it('lets exactly one of two parallel exchanges of a code succeed', async () => {
    const { client, user, verifier, code } = await issued();
    const input = {
      code,
      codeVerifier: verifier,
      clientId: client.id,
      redirectUri: REDIRECT,
    };

    const results = await Promise.allSettled([
      codes.consume(input),
      codes.consume(input),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const sessions = await db.query.sessionsTable.findMany({
      where: (t, { eq }) => eq(t.userId, user.id),
    });
    expect(sessions).toHaveLength(1);
  });
});

describe('expired auth code cleanup (ff67528)', () => {
  async function oneLiveOneExpired() {
    await issued();
    await backdateAll();
    await issued();
  }

  it('expireOld deletes expired codes, keeps live ones, and returns the count', async () => {
    await oneLiveOneExpired();

    expect(await codes.expireOld()).toBe(1);

    const left = await codeRows();
    expect(left).toHaveLength(1);
    expect(left[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('the hourly cleanup job removes expired codes', async () => {
    await oneLiveOneExpired();
    const queue = { upsertJobScheduler: async () => undefined };
    const processor = new AuthCodeCleanupProcessor(
      codes,
      queue as unknown as Queue,
    );

    await processor.process();

    expect(await codeRows()).toHaveLength(1);
  });
});
