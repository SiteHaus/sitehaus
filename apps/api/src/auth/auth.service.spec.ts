import { jest } from '@jest/globals';
import type { ConfigType } from '@nestjs/config';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Db } from '@site-haus/db';
import type { AuditService } from 'src/audit/audit.service';
import type authConfig from 'src/conf/auth.config';
import type { CryptoService } from 'src/crypto/crypto.service';
import type { RolesService } from 'src/roles/roles.service';
import type { SessionService } from 'src/session/session.service';
import type { UsersService } from 'src/users/users.service';
import { AuthService } from './auth.service';
import type { TokenService } from './token/token.service';
import type { TotpService } from './totp/totp.service';

const USER_ID = 'user-1';
const CTX = { clientId: 'client-1', ip: '127.0.0.1', ua: 'jest' };

function makeService(opts: {
  has2fa: boolean;
  clientFirstParty?: boolean;
  hasRole?: boolean;
  isGenuineStaff?: boolean;
  refreshSession?: { userId: string; mfaVerifiedAt: Date | null } | null;
}) {
  const isEnabled = jest.fn(async () => opts.has2fa);
  const totp = { isEnabled } as unknown as TotpService;

  const log = jest.fn(async () => undefined);
  const audit = { log } as unknown as AuditService;

  const createSession = jest.fn(async () => ({
    sessionId: 'session-1',
    refreshToken: 'refresh-token',
    refreshExpiresAt: new Date('2026-01-01T00:00:00Z'),
  }));
  const rotate = jest.fn(async () => ({
    userId: USER_ID,
    sessionId: 'session-2',
    refreshToken: 'refresh-token-2',
    refreshExpiresAt: new Date('2026-01-01T00:00:00Z'),
  }));
  const validateRefreshToken = jest.fn(async () =>
    opts.refreshSession === undefined
      ? null
      : opts.refreshSession && {
          ...opts.refreshSession,
          sessionId: 'session-1',
          clientId: CTX.clientId,
        },
  );
  const sessions = {
    createSession,
    rotate,
    validateRefreshToken,
  } as unknown as SessionService;

  const signAccessToken = jest.fn(async () => 'access-token');
  const verifyAccess = jest.fn(async () => ({
    sub: USER_ID,
    sid: 'session-1',
    aud: CTX.clientId,
    iat: 0,
    exp: 9999999999,
  }));
  const tokens = { signAccessToken, verifyAccess } as unknown as TokenService;

  const cfg = { accessTtlSec: 900 } as ConfigType<typeof authConfig>;

  const isGenuineStaff = jest.fn(async () => opts.isGenuineStaff ?? false);
  const permsForUserClient = jest.fn(async () => new Set<string>());
  const roles = {
    isGenuineStaff,
    permsForUserClient,
  } as unknown as RolesService;

  const findByEmail = jest.fn(async () => ({
    id: USER_ID,
    email: 'u@example.test',
    status: 'active',
  }));
  const findById = jest.fn(async () => ({
    id: USER_ID,
    email: 'u@example.test',
    firstName: 'U',
    lastName: 'Ser',
    isVerified: true,
    status: 'active',
  }));
  const getPasswordCredential = jest.fn(async () => ({ passwordHash: 'h' }));
  const createUserWithPassword = jest.fn(async () => ({ id: USER_ID }));
  const users = {
    findByEmail,
    findById,
    getPasswordCredential,
    createUserWithPassword,
  } as unknown as UsersService;

  const crypto = {
    verifyPassword: jest.fn(async () => true),
    hashPassword: jest.fn(async () => 'hash'),
  } as unknown as CryptoService;

  const db = {
    query: {
      clientsTable: {
        findFirst: jest.fn(async () => ({
          firstParty: opts.clientFirstParty ?? true,
        })),
      },
      userRolesTable: {
        findFirst: jest.fn(async () =>
          opts.hasRole ? { roleId: 'role-1' } : undefined,
        ),
      },
      sessionsTable: {
        findFirst: jest.fn(async () => ({
          id: 'session-1',
          clientId: CTX.clientId,
        })),
      },
    },
  } as unknown as Db;

  const service = new AuthService(
    users,
    crypto,
    sessions,
    tokens,
    roles,
    totp,
    audit,
    cfg,
    db,
  );

  return {
    service,
    isEnabled,
    log,
    createSession,
    signAccessToken,
    rotate,
    isGenuineStaff,
    createUserWithPassword,
  };
}

describe('AuthService.issueTokensForOTP — F-041', () => {
  it('issues an mfa-pending token and skips the login audit log when 2FA is enabled', async () => {
    const { service, isEnabled, log, signAccessToken } = makeService({
      has2fa: true,
    });

    const result = await service.issueTokensForOTP(USER_ID, CTX);

    expect(isEnabled).toHaveBeenCalledWith(USER_ID);
    expect(result.requires2FA).toBe(true);
    expect(signAccessToken.mock.calls[0][0]).toMatchObject({ mfa: 'pending' });
    expect(log).not.toHaveBeenCalled();
  });

  it('issues a full token and logs a login audit event when 2FA is disabled', async () => {
    const { service, isEnabled, log, signAccessToken } = makeService({
      has2fa: false,
    });

    const result = await service.issueTokensForOTP(USER_ID, CTX);

    expect(isEnabled).toHaveBeenCalledWith(USER_ID);
    expect(result.requires2FA).toBe(false);
    expect(signAccessToken.mock.calls[0][0]).toMatchObject({ mfa: undefined });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        action: 'user.login',
        clientId: CTX.clientId,
      }),
    );
  });

  it('still returns a refresh token when 2FA is enabled (a real session backs the pending state)', async () => {
    const { service } = makeService({ has2fa: true });

    const result = await service.issueTokensForOTP(USER_ID, CTX);

    expect(result.refreshToken).toBe('refresh-token');
    expect(result.sessionId).toBe('session-1');
  });
});

describe('AuthService.introspect — clientIsFirstParty means genuine staff', () => {
  it('is false for a non-staff user even when the token audience is a first-party app', async () => {
    const { service, isGenuineStaff } = makeService({
      has2fa: false,
      clientFirstParty: true,
      isGenuineStaff: false,
    });

    const r = await service.introspect('tok');

    expect(isGenuineStaff).toHaveBeenCalledWith(USER_ID);
    expect(r).toMatchObject({
      active: true,
      session: { clientIsFirstParty: false },
    });
  });

  it('is true only for genuine staff on a first-party audience', async () => {
    const { service } = makeService({
      has2fa: false,
      clientFirstParty: true,
      isGenuineStaff: true,
    });

    const r = await service.introspect('tok');

    expect(r).toMatchObject({ session: { clientIsFirstParty: true } });
  });

  it('is false for staff whose token audience is a merchant client', async () => {
    const { service } = makeService({
      has2fa: false,
      clientFirstParty: false,
      isGenuineStaff: true,
    });

    const r = await service.introspect('tok');

    expect(r).toMatchObject({ session: { clientIsFirstParty: false } });
  });
});

describe('AuthService tenant membership on register/login', () => {
  const LOGIN = { email: 'u@example.test', password: 'pw' };
  const REG = { ...LOGIN, firstName: 'U', lastName: 'Ser' };

  it('refuses login to a merchant client the user has no role in', async () => {
    const { service, createSession } = makeService({
      has2fa: false,
      clientFirstParty: false,
      hasRole: false,
    });

    await expect(service.login(LOGIN, CTX)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(createSession).not.toHaveBeenCalled();
  });

  it('allows login to a merchant client the user is a member of', async () => {
    const { service } = makeService({
      has2fa: false,
      clientFirstParty: false,
      hasRole: true,
    });

    await expect(service.login(LOGIN, CTX)).resolves.toMatchObject({
      sessionId: 'session-1',
    });
  });

  it('allows login to a first-party client without a role', async () => {
    const { service } = makeService({
      has2fa: false,
      clientFirstParty: true,
      hasRole: false,
    });

    await expect(service.login(LOGIN, CTX)).resolves.toMatchObject({
      sessionId: 'session-1',
    });
  });

  it('refuses OTP login to a merchant client the user has no role in', async () => {
    const { service } = makeService({
      has2fa: false,
      clientFirstParty: false,
      hasRole: false,
    });

    await expect(
      service.issueTokensForOTP(USER_ID, CTX),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses self-registration through a merchant client key', async () => {
    const { service, createUserWithPassword } = makeService({
      has2fa: false,
      clientFirstParty: false,
    });

    await expect(service.register(REG, CTX)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(createUserWithPassword).not.toHaveBeenCalled();
  });
});

describe('AuthService.refresh — 2FA bypass', () => {
  const REFRESH = { ...CTX, refreshToken: 'refresh-token' };

  it('refuses to rotate an MFA-pending session of a 2FA user', async () => {
    const { service, rotate } = makeService({
      has2fa: true,
      refreshSession: { userId: USER_ID, mfaVerifiedAt: null },
    });

    await expect(service.refresh(REFRESH)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(rotate).not.toHaveBeenCalled();
  });

  it('rotates a 2FA user session once MFA was verified', async () => {
    const { service, rotate } = makeService({
      has2fa: true,
      refreshSession: { userId: USER_ID, mfaVerifiedAt: new Date() },
    });

    await expect(service.refresh(REFRESH)).resolves.toMatchObject({
      sessionId: 'session-2',
    });
    expect(rotate).toHaveBeenCalled();
  });

  it('rotates a session for a user without 2FA', async () => {
    const { service, rotate } = makeService({
      has2fa: false,
      refreshSession: { userId: USER_ID, mfaVerifiedAt: null },
    });

    await service.refresh(REFRESH);
    expect(rotate).toHaveBeenCalled();
  });
});
