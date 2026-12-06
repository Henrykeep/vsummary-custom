import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_UI_STYLE,
  UI_STYLE_PRESETS,
  UI_STYLE_STORAGE_KEY,
  applyUiStyle,
  loadUiStyle,
  normalizeUiStyle,
  setUiStyle,
} from "@alpha03123/vsummary-workspace-ui";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { defaultLocalUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiSettings";

const requireFrontend = createRequire(new NodeURL("../../src/frontend/package.json", import.meta.url));
const postcss = requireFrontend("postcss");

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.has(String(key)) ? store.get(String(key)) : null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(String(key));
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
  };
}

function parseCss(relPath) {
  return postcss.parse(readFileSync(new NodeURL(`../../${relPath}`, import.meta.url), "utf8"));
}

function collectRuleDecls(root, predicate) {
  const decls = {};
  root.walkRules((rule) => {
    const selectors = rule.selector.split(",").map((part) => part.trim());
    if (!selectors.some(predicate)) return;
    rule.walkDecls((decl) => {
      decls[decl.prop] = decl.value;
    });
  });
  return decls;
}

describe("UI style preset engine", () => {
  let originalLocalStorageDescriptor;

  beforeEach(() => {
    originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      writable: true,
      value: createMemoryStorage(),
    });
    delete document.documentElement.dataset.uiStyle;
    document.documentElement.classList.remove("theme-transitioning");
  });

  afterEach(() => {
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(window, "localStorage", originalLocalStorageDescriptor);
    } else {
      delete window.localStorage;
    }
    delete document.documentElement.dataset.uiStyle;
    document.documentElement.classList.remove("theme-transitioning");
    vi.restoreAllMocks();
  });

  it("exposes 4 flagship style presets and defaults to claude", () => {
    expect(DEFAULT_UI_STYLE).toBe("claude");
    expect(UI_STYLE_PRESETS.map((preset) => preset.id)).toEqual(["claude", "ios", "openai", "studio"]);
    expect(normalizeUiStyle("unknown-theme")).toBe("claude");
    expect(loadUiStyle()).toBe("claude");
  });

  it("applies and persists each UI style without leaving stale values", () => {
    for (const preset of UI_STYLE_PRESETS) {
      expect(setUiStyle(preset.id)).toBe(preset.id);
      expect(document.documentElement.dataset.uiStyle).toBe(preset.id);
      expect(window.localStorage.getItem(UI_STYLE_STORAGE_KEY)).toBe(preset.id);
      expect(loadUiStyle()).toBe(preset.id);
    }
    expect(applyUiStyle("invalid")).toBe("claude");
    expect(document.documentElement.dataset.uiStyle).toBe("claude");
  });

  it("switches UI styles live in Settings General tab without invoking backend preference writes", () => {
    const onChangeSetting = vi.fn();
    render(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings }}
        fasterWhisperModels={[]}
        onChangeSetting={onChangeSetting}
        onLoadLatestLegacyMigrationRun={vi.fn().mockResolvedValue(null)}
      />,
    );

    const gallery = screen.getByRole("group", { name: "界面风格" });
    expect(within(gallery).getByRole("button", { name: /Claude 书房/ })).toHaveAttribute("aria-pressed", "true");

    for (const preset of UI_STYLE_PRESETS) {
      const button = within(gallery).getByRole("button", { name: new RegExp(preset.name) });
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(document.documentElement.dataset.uiStyle).toBe(preset.id);
      expect(window.localStorage.getItem(UI_STYLE_STORAGE_KEY)).toBe(preset.id);
    }

    expect(onChangeSetting).not.toHaveBeenCalled();
  });
});

describe("UI style CSS & responsive layout contracts", () => {
  it("defines complete Light and Dark token palettes for all 4 presets in styles.css", () => {
    const root = parseCss("src/frontend/packages/workspace-ui/src/styles.css");
    const requiredLightTokens = [
      "--canvas",
      "--surface",
      "--raised",
      "--sunken",
      "--strong",
      "--body",
      "--subtle",
      "--line",
      "--workspace-accent-color",
      "--ui-radius-card",
      "--ui-radius-panel",
      "--ui-radius-control",
      "--ui-toolbar-blur",
      "--font-editorial",
    ];
    const requiredDarkTokens = [
      "--canvas",
      "--surface",
      "--raised",
      "--sunken",
      "--strong",
      "--body",
      "--line",
      "--workspace-accent-color",
    ];

    for (const preset of UI_STYLE_PRESETS) {
      const lightDecls = collectRuleDecls(root, (sel) => sel === `:root[data-ui-style="${preset.id}"]`);
      for (const token of requiredLightTokens) {
        expect(lightDecls[token], `${preset.id} light missing ${token}`).toBeTruthy();
      }
      const darkDecls = collectRuleDecls(root, (sel) => sel === `:root.dark[data-ui-style="${preset.id}"]`);
      for (const token of requiredDarkTokens) {
        expect(darkDecls[token], `${preset.id} dark missing ${token}`).toBeTruthy();
      }
    }
  });

  it("bootstraps data-ui-style synchronously in index.html before first paint", () => {
    const html = readFileSync(new NodeURL("../../src/frontend/index.html", import.meta.url), "utf8");
    expect(html).toContain(UI_STYLE_STORAGE_KEY);
    expect(html).toContain("dataset.uiStyle");
    for (const preset of UI_STYLE_PRESETS) {
      expect(html).toContain(`"${preset.id}"`);
    }
  });

  it("preserves narrow-viewport responsive safety contracts (320/390px search input, settings gallery, summary edit toolbar)", () => {
    const homeRoot = parseCss("src/frontend/packages/workspace-ui/src/workspace/ui/libraryHome.css");
    const searchInputDecls = collectRuleDecls(homeRoot, (sel) => sel.endsWith(".bookshelf-search-input"));
    expect(parseFloat(searchInputDecls["font-size"])).toBeGreaterThanOrEqual(14);

    const readingRoot = parseCss("src/frontend/packages/workspace-ui/src/workspace/ui/views/workspaceReadingControls.css");
    const editToolbarDecls = collectRuleDecls(readingRoot, (sel) => sel === ".workspace-summary-controls.is-editing");
    const summaryChildDecls = collectRuleDecls(
      readingRoot,
      (sel) => sel.includes(".workspace-summary-view > :not(.workspace-content-outline)"),
    );
    expect(parseInt(editToolbarDecls["z-index"], 10)).toBeGreaterThan(parseInt(summaryChildDecls["z-index"], 10));

    const settingsRoot = parseCss("src/frontend/src/local-features/workspace/ui/workspaceSettings.css");
    let collapsesGalleryOnNarrow = false;
    settingsRoot.walkAtRules("container", (atRule) => {
      if (!atRule.params.includes("max-width: 440px")) return;
      atRule.walkRules((rule) => {
        if (!rule.selector.includes(".workspace-style-gallery")) return;
        rule.walkDecls("grid-template-columns", (decl) => {
          if (decl.value.trim() === "1fr") collapsesGalleryOnNarrow = true;
        });
      });
    });
    expect(collapsesGalleryOnNarrow).toBe(true);
  });
});
