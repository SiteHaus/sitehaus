import { describe, expect, it } from '@jest/globals';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Public } from 'src/public.decorator';
import { MfaOptional, MfaPending } from './mfa.decorator';
import { MfaGuard } from './mfa.guard';

// Real decorators on real handlers, read by a real Reflector, so a renamed
// metadata key breaks these tests the same way it would break the app.
class Routes {
  @Public() publicRoute() {}
  @MfaOptional() optionalRoute() {}
  @MfaPending() pendingOnlyRoute() {}
  protectedRoute() {}
}

type Mfa = 'pending' | 'complete' | undefined;

function ctx(handler: keyof Routes, mfa: Mfa): ExecutionContext {
  const req = { user: { userId: 'u', clientId: 'c', sessionId: 's', mfa } };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
  } as unknown as ExecutionContext;
}

const guard = new MfaGuard(new Reflector());

describe('MfaGuard', () => {
  it('lets a pending token through a public route', async () => {
    await expect(
      guard.canActivate(ctx('publicRoute', 'pending')),
    ).resolves.toBe(true);
  });

  it('lets a pending token through an MfaOptional route', async () => {
    await expect(
      guard.canActivate(ctx('optionalRoute', 'pending')),
    ).resolves.toBe(true);
  });

  it('rejects a full token on an MfaPending route', async () => {
    await expect(
      guard.canActivate(ctx('pendingOnlyRoute', undefined)),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      guard.canActivate(ctx('pendingOnlyRoute', 'complete')),
    ).rejects.toThrow(ForbiddenException);
  });

  it('accepts a pending token on an MfaPending route', async () => {
    await expect(
      guard.canActivate(ctx('pendingOnlyRoute', 'pending')),
    ).resolves.toBe(true);
  });

  it('rejects a pending token on an ordinary protected route', async () => {
    await expect(
      guard.canActivate(ctx('protectedRoute', 'pending')),
    ).rejects.toThrow(ForbiddenException);
  });

  it('accepts a full token and a token with no mfa claim on an ordinary protected route', async () => {
    await expect(
      guard.canActivate(ctx('protectedRoute', 'complete')),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(ctx('protectedRoute', undefined)),
    ).resolves.toBe(true);
  });
});
