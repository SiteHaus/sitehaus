import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { testRedisUrl } from "./env";

describe("testRedisUrl", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.TEST_REDIS_URL;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.TEST_REDIS_URL;
    else process.env.TEST_REDIS_URL = saved;
  });

  it("refuses to fall back to a default Redis when TEST_REDIS_URL is unset", () => {
    delete process.env.TEST_REDIS_URL;
    expect(() => testRedisUrl()).toThrow("TEST_REDIS_URL");
  });

  it("returns TEST_REDIS_URL when set", () => {
    process.env.TEST_REDIS_URL = "redis://localhost:6379/15";
    expect(testRedisUrl()).toBe("redis://localhost:6379/15");
  });
});
