import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: "./tests/e2e", testMatch: ["chat-ui.spec.js"], outputDir: "../../.cache/tests/chat-playwright", workers: 1, reporter: "list",
  use: { baseURL: "http://127.0.0.1:4174", headless: true, screenshot: "only-on-failure", launchOptions: { executablePath: process.env.PRACTICE_BROWSER_PATH ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" } },
  webServer: { command: `"${process.execPath}" "${path.resolve("node_modules/vite/bin/vite.js")}" --host 127.0.0.1 --port 4174 --strictPort`, url: "http://127.0.0.1:4174/chat-fixture.html", reuseExistingServer: true, timeout: 30000 },
});
