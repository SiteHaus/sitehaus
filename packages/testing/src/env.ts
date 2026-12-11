/**
 * Redis for integration and HTTP tests. Deliberately no default: the HTTP test
 * app runs real BullMQ workers, and on the dev Redis they would take jobs from
 * a running dev API. Locally, point it at a spare logical database such as
 * redis://localhost:6379/15.
 */
export function testRedisUrl(): string {
  const url = process.env.TEST_REDIS_URL;
  if (!url) {
    throw new Error(
      "TEST_REDIS_URL is not set: point it at a Redis that no dev app uses (for example redis://localhost:6379/15)",
    );
  }
  return url;
}
