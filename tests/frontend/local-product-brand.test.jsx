import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalHost } from "@src/local-features/workspace/localHost";
import { WorkspaceVideoScopeEmbed } from "@src/local-features/workspace/ui/WorkspaceVideoScopeEmbed";
import { LocalProductState } from "@src/local-features/workspace/ui/LocalProductState";

const embedRuntime = vi.hoisted(() => ({
  controller: { state: { library: null }, onResolveBilibiliInboxVideo: vi.fn() },
}));

vi.mock("@workspace/workspace/model/useWorkspaceController", () => ({
  useWorkspaceController: () => embedRuntime.controller,
}));
vi.mock("@workspace/workspace/ui/workspacePageModel", () => ({
  buildWorkspacePageModel: () => ({ shell: {} }),
}));

const repositoryRoot = path.resolve(process.cwd(), "../..");
const storageKey = "vsummary:local-installation:brand-regression";
const renamedStorageKey = "cookie:local-installation:brand-regression";
const originalLocation = window.location.href;
const originalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");

function readRepositoryFile(relativePath) {
  return readFileSync(path.resolve(repositoryRoot, relativePath), "utf8");
}

function parseHtml(relativePath) {
  return new DOMParser().parseFromString(readRepositoryFile(relativePath), "text/html");
}

beforeEach(() => {
  const values = new Map();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
  });
  window.history.replaceState(null, "", "/");
  embedRuntime.controller = { state: { library: null }, onResolveBilibiliInboxVideo: vi.fn() };
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(storageKey);
  window.localStorage.removeItem(renamedStorageKey);
  window.history.replaceState(null, "", originalLocation);
  if (originalStorage) {
    Object.defineProperty(window, "localStorage", originalStorage);
  } else {
    delete window.localStorage;
  }
});

describe("local cookie product identity", () => {
  it("uses cookie in updater help and startup errors without renaming database or credential identifiers", () => {
    expect(readRepositoryFile("updater/update.py")).toContain("Update packaged cookie installation.");
    expect(readRepositoryFile("updater/apply_and_restart.py")).toContain("Apply a pending cookie Pack update and restart.");
    const mysql = readRepositoryFile("src/backend/local/persistence/managed_mysql.py");
    for (const message of [
      "MySQL listener does not belong to this cookie data directory.",
      "Another cookie instance is already managing this local MySQL data directory.",
      "Managed MySQL runtime is missing from the cookie installation. Reinstall the full package.",
      "E:\\\\Apps\\\\cookie",
    ]) expect(mysql).toContain(message);
    expect(mysql).toContain('LOCAL_DATABASE_NAME: Final = "vsummary"');
    expect(mysql).toContain('LOCAL_DATABASE_USER: Final = "vsummary_app"');
    expect(mysql).toContain('"vsummary_app.keychain"');
    expect(mysql).toContain('"vsummary_app.dpapi"');
    expect(mysql).toContain('"vsummary-mysql.lock"');
  });

  it("renders cookie through the real local host brand slot", () => {
    const host = createLocalHost();
    try {
      const { container } = render(host.renderBrand());
      expect(screen.getByText("cookie", { exact: true })).toBeVisible();
      expect(container.querySelector(".workspace-product-name")).toHaveTextContent(/^cookie$/);
      expect(container.querySelector(".workspace-product-symbol")).toHaveAttribute("aria-hidden", "true");
    } finally {
      host.api.dispose();
    }
  });

  it("keeps reading and writing the existing installation storage namespace", () => {
    window.localStorage.setItem(storageKey, "saved before the rename");
    const host = createLocalHost();
    try {
      expect(host.storage.getItem("brand-regression")).toBe("saved before the rename");
      host.storage.setItem("brand-regression", "saved after the rename");
      expect(window.localStorage.getItem(storageKey)).toBe("saved after the rename");
      expect(window.localStorage.getItem(renamedStorageKey)).toBeNull();
      host.storage.removeItem("brand-regression");
      expect(window.localStorage.getItem(storageKey)).toBeNull();
    } finally {
      host.api.dispose();
    }
  });

  it("renames the extension without changing its version, permissions or integration endpoints", () => {
    const manifest = JSON.parse(readRepositoryFile("extensions/bilibili-sidepanel/manifest.json"));
    expect(manifest.name).toBe("cookie B站总结");
    expect(manifest.action.default_title).toBe("cookie B站总结");
    expect(manifest.description).toBe("在 Bilibili 视频页将当前视频交给本机 cookie 处理。");
    expect(manifest.version).toBe("0.1.2");
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe("116");
    expect(manifest.permissions).toEqual(["sidePanel", "tabs", "storage", "webNavigation", "scripting"]);
    expect(manifest.host_permissions).toEqual([
      "https://www.bilibili.com/video/BV*",
      "https://bilibili.com/video/BV*",
      "http://127.0.0.1:4173/*",
    ]);
    expect(manifest.background).toEqual({ service_worker: "background.js", type: "module" });
    expect(manifest.side_panel).toEqual({ default_path: "sidepanel.html" });
    expect(manifest.content_scripts).toEqual([{
      matches: ["https://www.bilibili.com/video/BV*", "https://bilibili.com/video/BV*"],
      js: ["content-seek-core.js", "content-seek.js"],
      run_at: "document_idle",
    }]);
  });

  it("uses cookie in the extension title, visible brand and accessible workspace name", () => {
    const sidepanel = parseHtml("extensions/bilibili-sidepanel/sidepanel.html");
    expect(sidepanel.title).toBe("cookie B站总结");
    expect(sidepanel.querySelector(".unsupported__eyebrow").textContent).toBe("cookie");
    expect(sidepanel.querySelector("#workspace").getAttribute("title")).toBe("cookie 视频工作区");
    expect(sidepanel.querySelector('script[type="module"]').getAttribute("src")).toBe("sidepanel.js");
  });

  it("uses the requested lowercase browser title", () => {
    const application = parseHtml("src/frontend/index.html");
    expect(application.title).toBe("cookie");
    expect(application.querySelector('script[type="module"]').getAttribute("src")).toBe("/src/main.jsx");
  });

  it("preserves state content and actions beneath the local brand", () => {
    const onAction = vi.fn();
    render(<LocalProductState title="无法打开内容" description="请稍后重试。" actionLabel="重试" onAction={onAction} />);
    expect(screen.getByRole("main")).toHaveTextContent("cookie");
    expect(screen.getByRole("heading", { name: "无法打开内容", exact: true })).toBeVisible();
    expect(screen.getByText("请稍后重试。", { exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重试", exact: true }));
    expect(onAction).toHaveBeenCalledOnce();
  });

  it.each([
    [null, "当前页面不支持"],
    ["https://www.bilibili.com/video/BV1example", "正在打开视频工作区"],
  ])("shows cookie in the embedded workspace state for %s", (videoUrl, heading) => {
    if (videoUrl) {
      window.history.replaceState(null, "", `/?bilibili_url=${encodeURIComponent(videoUrl)}`);
    }
    render(<WorkspaceVideoScopeEmbed />);
    expect(screen.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(screen.getByText("cookie", { exact: true })).toBeVisible();
    expect(embedRuntime.controller.onResolveBilibiliInboxVideo).not.toHaveBeenCalled();
  });

  it("keeps cookie visible when the embedded workspace cannot resolve a video", async () => {
    const videoUrl = "https://www.bilibili.com/video/BV1example";
    window.history.replaceState(null, "", `/?bilibili_url=${encodeURIComponent(videoUrl)}`);
    embedRuntime.controller.state.library = { series: [] };
    embedRuntime.controller.onResolveBilibiliInboxVideo.mockRejectedValue(new Error("测试导入失败"));
    render(<WorkspaceVideoScopeEmbed />);
    expect(await screen.findByRole("heading", { name: "无法打开视频工作区", exact: true })).toBeVisible();
    expect(screen.getByText("cookie", { exact: true })).toBeVisible();
    expect(screen.getByText("测试导入失败", { exact: true })).toBeVisible();
    expect(embedRuntime.controller.onResolveBilibiliInboxVideo).toHaveBeenCalledExactlyOnceWith(videoUrl);
  });
});
