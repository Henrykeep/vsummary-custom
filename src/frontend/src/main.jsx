import "./polyfills";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "@alpha03123/vsummary-workspace-ui/styles.css";

import "./styles.css";

const PRELOAD_RELOAD_KEY = "vsummary.vite-preload-reload-at";
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    try {
      const now = Date.now();
      const last = Number(window.sessionStorage?.getItem(PRELOAD_RELOAD_KEY) ?? "0");
      if (!Number.isFinite(last) || now - last > 15_000) {
        window.sessionStorage?.setItem(PRELOAD_RELOAD_KEY, String(now));
        event.preventDefault();
        window.location.reload();
      }
    } catch {
      // Fall back to WorkspaceErrorBoundary if storage or reload is unavailable.
    }
  });
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
