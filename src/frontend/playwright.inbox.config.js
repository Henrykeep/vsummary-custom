import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "practice-inbox.spec.js",
  outputDir: process.env.COOKIE_INBOX_BROWSER_OUTPUT ?? path.resolve("../../.cache/quality-tests/cookie-practice-inbox-20261122-v1/browser/run-local"),
  workers: 1,
  retries: 0,
  timeout: 30000,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:4176", viewport: { width: 1440, height: 960 }, reducedMotion: "reduce", colorScheme: "light" },
  webServer: {
    command: `"${process.execPath}" "${path.resolve("node_modules/vite/bin/vite.js")}" --config vite.inbox-fixture.config.js`,
    url: "http://127.0.0.1:4176/practice-inbox-fixture.html",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
