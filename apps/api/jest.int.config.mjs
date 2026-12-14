// Integration tests against a real Postgres (TEST_DATABASE_URL).
// The namespace keeps these databases apart from other suites running in parallel.
process.env.TEST_DB_NAMESPACE = "api_int";

import base from "./jest.base.mjs";

/** @type {import('jest').Config} */
export default {
  ...base,
  coverageDirectory: "<rootDir>/coverage/int",
  testRegex: "\\.int-spec\\.ts$",
  globalSetup: "<rootDir>/../../packages/testing/jest/global-setup.mjs",
  setupFiles: ["<rootDir>/test/setup-env.ts"],
};
