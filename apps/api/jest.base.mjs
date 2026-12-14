// Shared Jest settings for every test layer in apps/api.
/** @type {import('jest').Config} */
export default {
  preset: "ts-jest/presets/default-esm",
  testEnvironment: "node",
  extensionsToTreatAsEsm: [".ts"],
  roots: ["<rootDir>/src"],
  moduleFileExtensions: ["ts", "js", "json"],
  transform: {
    "^.+\\.ts$": ["ts-jest", { useESM: true, tsconfig: "<rootDir>/tsconfig.spec.json" }],
  },
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
    "^src/(.*)$": "<rootDir>/src/$1",
    "^@site-haus/validation/forms/users$":
      "<rootDir>/test/__mocks__/@site-haus/validation/forms/users.ts",
    "^@site-haus/validation(.*)$": "<rootDir>/../../packages/validation/src$1",
    "^@site-haus/utils/(.*)$": "<rootDir>/../../packages/utils/src/$1",
    "^@site-haus/transactional/render/(.*)$":
      "<rootDir>/../../packages/transactional/dist/render/$1.js",
    "^@site-haus/transactional$": "<rootDir>/../../packages/transactional/dist/index.js",
    "^@site-haus/db$": "<rootDir>/../../packages/db/src/schema.ts",
    "^@site-haus/testing$": "<rootDir>/../../packages/testing/src/index.ts",
    "^@site-haus/testing/(.*)$": "<rootDir>/../../packages/testing/src/$1",
  },
};
