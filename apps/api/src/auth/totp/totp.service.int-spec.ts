import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { type TestingModule } from '@nestjs/testing';
import { createTestDb, createUser, resetDb } from '@site-haus/testing';
import { CryptoService } from 'src/crypto/crypto.service';
import { totpCode } from '../../../test/auth';
import { createAuthModule } from '../../../test/int-module';
import { TotpService } from './totp.service';

const { db, close } = createTestDb();
let mod: TestingModule;
let totp: TotpService;

beforeAll(async () => {
  mod = await createAuthModule(db);
  totp = mod.get(TotpService);
});
beforeEach(() => resetDb(db));
afterAll(async () => {
  await mod.close();
  await close();
});

const credential = (userId: string) =>
  db.query.totpCredentialsTable.findFirst({
    where: (t, { eq }) => eq(t.userId, userId),
  });

async function enabledUser() {
  const user = await createUser(db);
  const { secret } = await totp.setup(user.id, user.email);
  const { backupCodes } = await totp.enable(user.id, secret, totpCode(secret));
  return { user, secret, backupCodes };
}

describe('TotpService.enable', () => {
  it('rejects a wrong code and stores nothing', async () => {
    const user = await createUser(db);
    const { secret } = await totp.setup(user.id, user.email);
    const bad = totpCode(secret) === '000000' ? '111111' : '000000';

    await expect(totp.enable(user.id, secret, bad)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(await credential(user.id)).toBeUndefined();
  });

  it('stores the secret encrypted and returns 10 backup codes', async () => {
    const { user, secret, backupCodes } = await enabledUser();

    const cred = await credential(user.id);
    expect(cred!.secretEncrypted).not.toContain(secret);
    expect(mod.get(CryptoService).decrypt(cred!.secretEncrypted)).toBe(secret);
    expect(backupCodes).toHaveLength(10);
    expect(cred!.backupCodesHashed).not.toContain(backupCodes[0]);
  });

  it('refuses to enable twice', async () => {
    const { user, secret } = await enabledUser();
    await expect(
      totp.enable(user.id, secret, totpCode(secret)),
    ).rejects.toThrow(ConflictException);
    await expect(totp.setup(user.id, user.email)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('TotpService.verify', () => {
  it('accepts the current code once and rejects its replay', async () => {
    const { user, secret } = await enabledUser();
    const code = totpCode(secret);

    expect(await totp.verify(user.id, code)).toBe(true);
    expect(await totp.verify(user.id, code)).toBe(false);
  });

  it("accepts the next step's code", async () => {
    const { user, secret } = await enabledUser();
    expect(await totp.verify(user.id, totpCode(secret, 1))).toBe(true);
  });

  it('accepts a backup code once', async () => {
    const { user, backupCodes } = await enabledUser();

    expect(await totp.verify(user.id, backupCodes[3]!)).toBe(true);
    expect(await totp.verify(user.id, backupCodes[3]!)).toBe(false);
    expect((await credential(user.id))!.backupCodesHashed).toHaveLength(9);
  });

  it('returns false when 2FA is off', async () => {
    const user = await createUser(db);
    expect(await totp.verify(user.id, '123456')).toBe(false);
  });
});

describe('TotpService.disable', () => {
  it('removes the credential, and a second disable throws ConflictException', async () => {
    const { user } = await enabledUser();

    await totp.disable(user.id);

    expect(await totp.isEnabled(user.id)).toBe(false);
    await expect(totp.disable(user.id)).rejects.toThrow(ConflictException);
  });
});
