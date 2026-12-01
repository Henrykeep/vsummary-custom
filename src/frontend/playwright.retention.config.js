import { defineConfig } from "@playwright/test";
import path from "node:path";

const browserRoot = path.resolve("../../.cache/quality-tests/cookie-retention-20261122/browser");
if (path.parse(browserRoot).root.toLowerCase() !== "d:\\") throw new Error("隔离验收的缓存、临时文件和输出必须位于 D 盘。");
const tempDir = path.join(browserRoot, "tmp");
const diskCache = path.join(browserRoot, "edge-cache");
const resultsDir = path.join(browserRoot, "results");
const viteCache = path.join(browserRoot, "vite");
const isolatedEnvironment = {
  TEMP: tempDir,
  TMP: tempDir,
  TMPDIR: tempDir,
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  PLAYWRIGHT_BROWSERS_PATH: path.join(browserRoot, "unused-browser-downloads"),
  NPM_CONFIG_CACHE: "D:\\cache\\npm",
};
Object.assign(process.env, isolatedEnvironment);

const serverCode = [
  "import { createServer, loadConfigFromFile } from 'vite';",
  "import path from 'node:path';",
  "const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, path.resolve('vite.config.js'));",
  "const config = loaded.config;",
  "const isolation = { name: 'retention-network-isolation', configureServer(server) { server.middlewares.use((request, response, next) => { if (/^\\/(?:api|mcp)(?:\\/|\\?|$)/.test(request.url)) { response.statusCode = 403; response.end('isolated synthetic fixture only'); return; } next(); }); } };",
  `const server = await createServer({ ...config, configFile: false, plugins: [...config.plugins, isolation], cacheDir: '${viteCache.replaceAll("\\", "/")}', server: { ...config.server, host: '127.0.0.1', port: 4176, strictPort: true, open: false, proxy: undefined } });`,
  "await server.listen();",
].join(" ");

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "retention-ui.spec.js",
  workers: 1,
  retries: 0,
  timeout: 45000,
  outputDir: path.join(resultsDir, "artifacts"),
  reporter: [["list"], ["json", { outputFile: path.join(resultsDir, "report.json") }]],
  use: {
    baseURL: "http://127.0.0.1:4176",
    headless: true,
    acceptDownloads: false,
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      args: [`--disk-cache-dir=${diskCache}`, "--disable-background-networking", "--disable-component-update",
        "--disable-sync", "--no-first-run", "--no-default-browser-check"],
    },
  },
  webServer: {
    command: `"${process.execPath}" --input-type=module -e "${serverCode}"`,
    url: "http://127.0.0.1:4176/retention-fixture.html",
    reuseExistingServer: false,
    timeout: 60000,
    env: isolatedEnvironment,
    stdout: "pipe",
    stderr: "pipe",
  },
});
