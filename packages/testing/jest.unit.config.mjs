import base from "./jest.config.mjs";

// Unit specs need no database, so no globalSetup.
/** @type {import('jest').Config} */
export default {
  ...base,
  roots: ["<rootDir>/src"],
  testRegex: "\\.spec\\.ts$",
  globalSetup: undefined,
};
