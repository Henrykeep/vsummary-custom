import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

function sameOriginCredentialsHtmlPlugin() {
  return {
    name: "same-origin-credentials-html",
    transformIndexHtml(html) {
      return html
        .replace(/<link rel="stylesheet" crossorigin /g, '<link rel="stylesheet" ')
        .replace(/<script type="module" crossorigin /g, '<script type="module" crossorigin="use-credentials" ');
    },
  };
}

function safariLookbehindCompatPlugin() {
  const TARGET = "/(?<=^|\\s|\\p{P}|\\p{S})([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu";
  const SAFE_EXPR = `(() => { try { return new RegExp("(?<=^|\\\\s|\\\\p{P}|\\\\p{S})([-.\\\\w+]+)@([-\\\\w]+(?:\\\\.[-\\\\w]+)+)", "gu"); } catch { return /([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)/gu; } })()`;
  return {
    name: "safari-lookbehind-compat",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("mdast-util-gfm-autolink-literal")) {
        return null;
      }
      if (!code.includes(TARGET)) {
        return null;
      }
      return {
        code: code.replace(TARGET, SAFE_EXPR),
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [safariLookbehindCompatPlugin(), react(), sameOriginCredentialsHtmlPlugin()],
  resolve: {
    alias: {
      "@src": path.resolve(__dirname, "src"),
      "@workspace": path.resolve(__dirname, "packages/workspace-ui/src"),
      "@alpha03123/vsummary-workspace-ui/styles.css": path.resolve(__dirname, "packages/workspace-ui/src/styles.css"),
      "@alpha03123/vsummary-workspace-ui": path.resolve(__dirname, "packages/workspace-ui/src/index.jsx"),
      "@testing-library/react": path.resolve(__dirname, "node_modules/@testing-library/react"),
      unified: path.resolve(__dirname, "node_modules/unified"),
      "remark-parse": path.resolve(__dirname, "node_modules/remark-parse"),
      "remark-gfm": path.resolve(__dirname, "node_modules/remark-gfm"),
      "remark-math": path.resolve(__dirname, "node_modules/remark-math"),
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
      "markmap-view": path.resolve(__dirname, "node_modules/markmap-view"),
      d3: path.resolve(__dirname, "node_modules/d3"),
    },
  },
  build: {
    target: ["es2020", "safari14"],
    // Keep all CSS in the entry stylesheet and avoid injecting anonymous modulepreload
    // links so Basic-Auth tunnel proxies (e.g. iPadOS Safari) never 401 lazy chunks,
    // while keeping Vite's preload wrapper so vite:preloadError still fires on chunk failure.
    cssCodeSplit: false,
    modulePreload: {
      polyfill: false,
      resolveDependencies: () => [],
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) {
            return undefined;
          }
          if (
            id.includes("react-markdown") ||
            id.includes("remark-gfm") ||
            id.includes("remark-") ||
            id.includes("rehype-") ||
            id.includes("unified") ||
            id.includes("micromark") ||
            id.includes("mdast") ||
            id.includes("hast") ||
            id.includes("unist") ||
            id.includes("vfile")
          ) {
            return "vendor-markdown";
          }
          if (id.includes("framer-motion")) {
            return "vendor-motion";
          }
          if (id.includes("tailwind-merge") || id.includes("/clsx/") || id.includes("\\clsx\\")) {
            return "vendor-ui";
          }
          if (id.includes("lucide-react")) { return "vendor-icons"; }
          if (
            id.includes("/react-dom/") || id.includes("\\react-dom\\") ||
            id.includes("/react/") || id.includes("\\react\\") ||
            id.includes("/scheduler/") || id.includes("\\scheduler\\")
          ) {
            return "vendor-react";
          }
          if (
            id.includes("react-mosaic-component") ||
            id.includes("react-dnd") ||
            id.includes("dnd-core") ||
            id.includes("dnd-multi-backend") ||
            id.includes("@react-dnd") ||
            id.includes("lodash-es") ||
            id.includes("immutability-helper") ||
            id.includes("/redux/") || id.includes("\\redux\\")
          ) {
            return "vendor-mosaic";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    fs: {
      allow: [path.resolve(__dirname, "../..")],
    },
    proxy: {
      "/api": {
        target: process.env.VSUMMARY_API_URL ?? "http://127.0.0.1:8001",
        changeOrigin: true,
      },
      "/mcp": {
        target: process.env.VSUMMARY_API_URL ?? "http://127.0.0.1:8001",
        changeOrigin: true,
      },
    },
  },
  test: {
    alias: {
      "@workspace": path.resolve(__dirname, "packages/workspace-ui/src"),
      "@alpha03123/vsummary-workspace-ui": path.resolve(__dirname, "packages/workspace-ui/src/index.jsx"),
      "framer-motion": path.resolve(__dirname, "node_modules/framer-motion"),
    },
    environment: "jsdom",
    globals: true,
    include: ["../../tests/frontend/**/*.{test,spec}.{js,jsx,ts,tsx}"],
    setupFiles: "./src/testing/setupTests.js",
  },
});
