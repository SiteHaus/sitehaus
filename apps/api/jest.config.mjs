// Unit tests: no database, Redis or network.
import base from "./jest.base.mjs";

/** @type {import('jest').Config} */
export default {
  ...base,
  testRegex: "\\.spec\\.ts$",
  coverageDirectory: "<rootDir>/coverage/unit",
};
