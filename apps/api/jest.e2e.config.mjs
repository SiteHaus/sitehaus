// HTTP tests: the full Nest app against real Postgres and Redis.
process.env.TEST_DB_NAMESPACE = "api_e2e";

import base from "./jest.base.mjs";

/** @type {import('jest').Config} */
export default {
  ...base,
  roots: ["<rootDir>/src", "<rootDir>/test"],
  coverageDirectory: "<rootDir>/coverage/e2e",
  testRegex: "\\.e2e-spec\\.ts$",
  globalSetup: "<rootDir>/../../packages/testing/jest/global-setup.mjs",
  setupFiles: ["<rootDir>/test/setup-env.ts"],
};
