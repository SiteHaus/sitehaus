import { expect, it } from "@jest/globals";
import globalSetup from "./global-setup.mjs";

it("globalSetup refuses to run without TEST_DATABASE_URL", async () => {
  const saved = process.env.TEST_DATABASE_URL;
  delete process.env.TEST_DATABASE_URL;
  try {
    await expect(globalSetup({ maxWorkers: 1 })).rejects.toThrow("TEST_DATABASE_URL");
  } finally {
    process.env.TEST_DATABASE_URL = saved;
  }
});
