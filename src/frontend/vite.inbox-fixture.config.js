import path from "node:path";
import base from "./vite.config.js";

export default {
  ...base,
  cacheDir: path.resolve("../../.cache/quality-tests/cookie-practice-inbox-20261122-v1/browser/vite-cache"),
  server: { ...base.server, host: "127.0.0.1", port: 4176, strictPort: true, proxy: {} },
};
