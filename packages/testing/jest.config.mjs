// Test databases for this package's own specs live under the "testing"
// namespace so they never collide with another suite running in parallel.
process.env.TEST_DB_NAMESPACE = "testing";

/** @type {import('jest').Config} */
export default {
  preset: "ts-jest/presets/default-esm",
  testEnvironment: "node",
  extensionsToTreatAsEsm: [".ts"],
  roots: ["<rootDir>/src", "<rootDir>/jest"],
  moduleFileExtensions: ["ts", "js", "mjs", "json"],
  coverageDirectory: "<rootDir>/coverage/int",
  testRegex: "\\.int-spec\\.(ts|mjs)$",
  globalSetup: "<rootDir>/jest/global-setup.mjs",
  transform: {
    "^.+\\.ts$": ["ts-jest", { useESM: true, tsconfig: "<rootDir>/tsconfig.json" }],
  },
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "^@site-haus/db$": "<rootDir>/../db/src/schema.ts",
  },
};
