// A Nest testing module with the real auth-area services wired to a test
// database, for integration specs. Nest resolves constructor dependencies,
// so specs don't break when a service gains one. Add any provider Nest
// reports missing as the real class, never a fake.
import { type ConfigType } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Db } from '@site-haus/db';
import { AuditService } from '../src/audit/audit.service';
import { AuthCodeService } from '../src/auth/auth-code/auth-code.service';
import { AuthService } from '../src/auth/auth.service';
import { OAuthService } from '../src/auth/oauth/oauth.service';
import { OtpService } from '../src/auth/otp/otp.service';
import { TokenService } from '../src/auth/token/token.service';
import { TotpService } from '../src/auth/totp/totp.service';
import { ClientsService } from '../src/clients/clients.service';
import authConfig from '../src/conf/auth.config';
import { CryptoService } from '../src/crypto/crypto.service';
import { DRIZZLE } from '../src/db/tokens';
import { DevicesService } from '../src/devices/devices.service';
import { ModulesService } from '../src/modules/modules.service';
import { RolesService } from '../src/roles/roles.service';
import { SessionService } from '../src/session/session.service';
import { UsersService } from '../src/users/users.service';

export async function createAuthModule(db: Db): Promise<TestingModule> {
  const cfg = authConfig() as ConfigType<typeof authConfig>;
  return Test.createTestingModule({
    imports: [
      JwtModule.register({
        secret: cfg.secret,
        signOptions: { algorithm: cfg.alg },
        verifyOptions: { algorithms: [cfg.alg] },
      }),
    ],
    providers: [
      { provide: DRIZZLE, useValue: db },
      { provide: authConfig.KEY, useValue: cfg },
      AuditService,
      AuthCodeService,
      AuthService,
      ClientsService,
      CryptoService,
      DevicesService,
      ModulesService,
      OAuthService,
      OtpService,
      RolesService,
      SessionService,
      TokenService,
      TotpService,
      UsersService,
    ],
  }).compile();
}
