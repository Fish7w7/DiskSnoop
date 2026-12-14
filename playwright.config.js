"use strict";

// End-to-end smoke tests of the real Electron app (tests/e2e). They start the
// app with an isolated --user-data-dir under tmp/bench and never touch the
// user's DiskSnoop data. Set E2E_EXECUTABLE to a packaged DiskSnoop.exe
// (release/win-unpacked) to run the same tests against the packaged build.

const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "tests/e2e",
  testMatch: "*.spec.js",
  // One Electron app at a time: tests share the scan fixture.
  workers: 1,
  fullyParallel: false,
  timeout: 180000,
  expect: { timeout: 15000 },
  retries: 0,
  reporter: [["list"]],
  outputDir: "tmp/bench/e2e-results"
});
