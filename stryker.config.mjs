// Mutation testing for the pure logic modules covered by `npm test` (vitest).
// Run: npm run test:mutation   (incremental; state in reports/stryker-incremental.json)
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  vitest: { configFile: "vitest.config.js" },
  mutate: [
    "public/programEngine.js",
    "public/programEdit.js",
    "public/legacyProgramAdapter.js",
    "public/sync.js",
    "functions/_lib/*.js",
  ],
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  reporters: ["clear-text", "progress", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  tempDirName: ".stryker-tmp",
  coverageAnalysis: "perTest",
  concurrency: 4,
  timeoutMS: 20000,
};
