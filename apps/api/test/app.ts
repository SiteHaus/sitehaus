import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Db } from '@site-haus/db';
import { FakeResend } from '@site-haus/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DRIZZLE } from '../src/db/tokens';
import { RESEND } from '../src/email/email.tokens';

export type TestApp = {
  app: INestApplication;
  http: ReturnType<typeof request>;
  db: Db;
  resend: FakeResend;
  close(): Promise<void>;
};

// Boots the real AppModule against this worker's test database (DATABASE_URL
// is set by test/setup-env.ts), with Resend swapped for a recording fake.
export async function createTestApp(): Promise<TestApp> {
  const resend = new FakeResend();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(RESEND)
    .useValue(resend)
    .compile();

  const app = moduleRef.createNestApplication({ rawBody: true });
  await configureApp(app);
  await app.init();

  return {
    app,
    http: request(app.getHttpServer()),
    db: app.get<Db>(DRIZZLE),
    resend,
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
