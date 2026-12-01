import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["practice-ui.spec.js", "workspace-app.spec.js"],
  outputDir: "../../.cache/tests/practice-playwright",
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4174",
    headless: true,
    launchOptions: { executablePath: process.env.PRACTICE_BROWSER_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `"${process.execPath}" "${path.resolve("node_modules/vite/bin/vite.js")}" --host 127.0.0.1 --port 4174 --strictPort`,
    url: "http://127.0.0.1:4174/practice-fixture.html",
    reuseExistingServer: true,
    timeout: 30000,
  },
});
