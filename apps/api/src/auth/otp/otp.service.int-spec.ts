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
import { createTestDb, createUser, resetDb } from '@site-haus/testing';
import { createAuthModule } from '../../../test/int-module';
import { OtpService } from './otp.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let otps: OtpService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  otps = mod.get(OtpService);
});
beforeEach(() => resetDb(db));
afterAll(async () => {
  await mod.close();
  await close();
});

/** A code guaranteed not to be `code`. */
const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

describe('OtpService', () => {
  it('create returns a 6-digit code that consume accepts once', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'email_verification');

    expect(code).toMatch(/^\d{6}$/);
    expect(await otps.consume(user.id, 'email_verification', code)).toEqual({
      ok: true,
      otp: { meta: null },
    });
    expect(await otps.consume(user.id, 'email_verification', code)).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('create invalidates the previous live code of the same purpose, not other purposes', async () => {
    const user = await createUser(db);
    const first = await otps.create(user.id, 'password_reset');
    const verify = await otps.create(user.id, 'email_verification');
    const second = await otps.create(user.id, 'password_reset');

    if (first.code !== second.code) {
      expect(
        await otps.consume(user.id, 'password_reset', first.code),
      ).toMatchObject({ ok: false });
    }
    expect(
      await otps.consume(user.id, 'password_reset', second.code),
    ).toMatchObject({ ok: true });
    expect(
      await otps.consume(user.id, 'email_verification', verify.code),
    ).toMatchObject({ ok: true });
  });

  it('a wrong code counts an attempt and returns invalid', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'email_verification');

    expect(
      await otps.consume(user.id, 'email_verification', wrong(code)),
    ).toEqual({ ok: false, reason: 'invalid' });

    const row = await db.query.otpsTable.findFirst({
      where: (t, { eq }) => eq(t.userId, user.id),
    });
    expect(row!.attempts).toBe(1);
  });

  it('after 5 wrong codes the right code returns too_many_attempts', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'password_reset');

    for (let i = 0; i < 4; i++) {
      expect(
        await otps.consume(user.id, 'password_reset', wrong(code)),
      ).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(await otps.consume(user.id, 'password_reset', wrong(code))).toEqual({
      ok: false,
      reason: 'too_many_attempts',
    });

    const row = await db.query.otpsTable.findFirst({
      where: (t, { eq }) => eq(t.userId, user.id),
    });
    expect(row!.consumedAt).not.toBeNull();

    expect(await otps.consume(user.id, 'password_reset', code)).toMatchObject({
      ok: false,
    });
  });

  it('refuses the right code once attempts reached the limit, even if the code was not marked used', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'password_reset');
    await db
      .update(schema.otpsTable)
      .set({ attempts: 5 })
      .where(eq(schema.otpsTable.userId, user.id));

    expect(await otps.consume(user.id, 'password_reset', code)).toEqual({
      ok: false,
      reason: 'too_many_attempts',
    });
  });

  it('an expired code returns expired', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'email_verification');
    await db
      .update(schema.otpsTable)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.otpsTable.userId, user.id));

    expect(await otps.consume(user.id, 'email_verification', code)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('no code returns not_found', async () => {
    const user = await createUser(db);
    expect(await otps.consume(user.id, 'email_change', '123456')).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('meta round-trips through consume', async () => {
    const user = await createUser(db);
    const { code } = await otps.create(user.id, 'email_change', {
      meta: { newEmail: 'new@test.local' },
    });

    expect(await otps.consume(user.id, 'email_change', code)).toEqual({
      ok: true,
      otp: { meta: { newEmail: 'new@test.local' } },
    });
  });
});
