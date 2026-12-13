import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { type Db } from '@site-haus/db';
import { FakeResend, FakeStorage } from '@site-haus/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DRIZZLE } from '../src/db/tokens';
import { RESEND } from '../src/email/email.tokens';
import { StorageService } from '../src/storage/storage.service';

// Rate-limit counters live in memory for the life of the app, and every
// supertest request comes from the same IP, so without a reset a test file
// hits the login limit after a handful of logins.
class ResettableThrottlerStorage implements ThrottlerStorage {
  private inner = new ThrottlerStorageService();

  increment(...args: Parameters<ThrottlerStorage['increment']>) {
    return this.inner.increment(...args);
  }

  reset(): void {
    this.inner.onApplicationShutdown();
    this.inner = new ThrottlerStorageService();
  }

  onApplicationShutdown(): void {
    this.inner.onApplicationShutdown();
  }
}

export type TestApp = {
  app: INestApplication;
  http: ReturnType<typeof request>;
  db: Db;
  resend: FakeResend;
  storage: FakeStorage;
  /** Clear rate-limit counters; call in beforeEach. */
  resetThrottling(): void;
  close(): Promise<void>;
};

// Boots the real AppModule against this worker's test database (DATABASE_URL
// is set by test/setup-env.ts), with Resend swapped for a recording fake and
// rate-limit counters that tests can reset.
export async function createTestApp(): Promise<TestApp> {
  const resend = new FakeResend();
  const storage = new FakeStorage();
  const throttling = new ResettableThrottlerStorage();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(RESEND)
    .useValue(resend)
    .overrideProvider(StorageService)
    .useValue(storage)
    .overrideProvider(ThrottlerStorage)
    .useValue(throttling)
    .compile();

  const app = moduleRef.createNestApplication({ rawBody: true });
  await configureApp(app);
  await app.init();

  return {
    app,
    http: request(app.getHttpServer()),
    db: app.get<Db>(DRIZZLE),
    resend,
    storage,
    resetThrottling: () => throttling.reset(),
    close: () => app.close(),
  };
}

export async function loginAs(
  t: TestApp,
  input: { email: string; password: string; clientKey: string },
): Promise<{ accessToken: string; cookies: string[] }> {
  const res = await t.http
    .post('/auth/login')
    .set('x-client-key', input.clientKey)
    .send({ email: input.email, password: input.password });
  if (res.status !== 200) {
    throw new Error(
      `loginAs failed: ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return {
    accessToken: res.body.accessToken as string,
    cookies: ([] as string[]).concat(res.headers['set-cookie'] ?? []),
  };
}
