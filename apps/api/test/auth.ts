// Helpers for auth tests, shared by the integration and HTTP layers.
import { type INestApplicationContext } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { getRefreshCookieName } from '../src/auth/cookie/cookies';
import { TotpService } from '../src/auth/totp/totp.service';
import { UsersService } from '../src/users/users.service';

/** The TOTP code for `secret`, `stepOffset` 30-second steps from now. Same parameters as TotpService. */
export function totpCode(secret: string, stepOffset = 0): string {
  const totp = new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  return totp.generate({ timestamp: Date.now() + stepOffset * 30_000 });
}

/** Turns 2FA on for a user through the real TotpService, as the setup and enable endpoints do. */
export async function enableTotp(
  app: Pick<INestApplicationContext, 'get'>,
  userId: string,
): Promise<{ secret: string; backupCodes: string[] }> {
  const totp = app.get(TotpService);
  const user = await app.get(UsersService).findById(userId);
  if (!user) throw new Error(`enableTotp: no user ${userId}`);
  const { secret } = await totp.setup(user.id, user.email);
  const { backupCodes } = await totp.enable(user.id, secret, totpCode(secret));
  return { secret, backupCodes };
}

/** A PKCE verifier and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url').slice(0, 64);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** The `name=value` of the refresh cookie for `clientKey` (legacy name without one), ready for a Cookie header. */
export function refreshCookie(
  setCookie: string[] | string | undefined,
  clientKey?: string,
): string | undefined {
  const name = getRefreshCookieName(clientKey);
  return ([] as string[])
    .concat(setCookie ?? [])
    .find((c) => c.startsWith(`${name}=`))
    ?.split(';')[0];
}

export const bearer = (token: string) => `Bearer ${token}`;
