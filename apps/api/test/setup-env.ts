// Runs in every integration and HTTP test worker before any test code.
//
// Values are set unconditionally so tests behave the same on every machine:
// Nest's ConfigModule only fills keys missing from process.env, so these also
// win over a developer's apps/api/.env.
import { testDatabaseUrl } from '@site-haus/testing/db';
import { testRedisUrl } from '@site-haus/testing/env';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl(),
  REDIS_URL: testRedisUrl(),
  JWT_SECRET:
    'test-only-jwt-secret-0123456789abcdef0123456789abcdef0123456789ab',
  IAM_APP_URL: 'http://iam.test',
  DASHBOARD_URL: 'http://dashboard.test',
  COOKIE_DOMAIN: '',
  EMAIL_ENABLED: 'false',
  EMAIL_FROM: 'SiteHaus <noreply@sitehaus.test>',
  RESEND_API_KEY: 're_test_fake',
  STRIPE_SECRET_KEY: 'sk_test_fake',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_fake',
  R2_ACCOUNT_ID: 'test',
  R2_ACCESS_KEY_ID: 'test',
  R2_SECRET_ACCESS_KEY: 'test',
  R2_BUCKET_NAME: 'test',
  OPS_RECIPIENTS: 'ops@sitehaus.test',
  LIGHTHAUS_URL: '',
  COMMERCE_SERVICE_KEY: 'test-only-commerce-service-key-0123456789',
});
