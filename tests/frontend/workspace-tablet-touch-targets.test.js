import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserTransport } from "@workspace/runtime/browserTransport";

const requireFrontend = createRequire(new NodeURL("../../src/frontend/package.json", import.meta.url));
const postcss = requireFrontend("postcss");

const WORKSPACE_UI = "src/frontend/packages/workspace-ui/src/workspace/ui";

function parse(file) {
  // Resolve against this test file, not the process cwd: vitest runs with
  // --root src/frontend, where a bare relative path would double the prefix.
  return postcss.parse(readFileSync(new NodeURL(`../../${file}`, import.meta.url), "utf8"));
}

// Returns every rule inside an `@media (pointer: coarse)` block, and nothing
// from any other media query. Width-only breakpoints must not hide the rule.
function coarseRules(root) {
  const found = [];
  root.walkAtRules("media", (atRule) => {
    if (!/\(\s*pointer\s*:\s*coarse\s*\)/.test(atRule.params)) return;
    atRule.walkRules((rule) => {
      const declarations = {};
      rule.walkDecls((decl) => { declarations[decl.prop] = decl.value; });
      found.push({ selector: rule.selector, declarations, params: atRule.params });
    });
  });
  return found;
}

function findCoarse(rules, selector) {
  return rules.find((rule) => rule.selector.split(",").map((part) => part.trim()).includes(selector));
}

describe("tablet touch targets are keyed on pointer type, not viewport width", () => {
  it("grows the learning header actions to at least 40px on coarse pointers", () => {
    const rules = coarseRules(parse(`${WORKSPACE_UI}/workspaceLearning.css`));
    for (const selector of [".workspace-learning-copy-link", ".workspace-learning-jump-transcript"]) {
      const rule = findCoarse(rules, selector);
      expect(rule, `${selector} needs a pointer: coarse rule`).toBeDefined();
      // These buttons carry a Tailwind h-7 height; only min-height can win the cascade.
      expect(parseInt(rule.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    }
    for (const selector of [".workspace-learning-completed", ".workspace-learning-small-action"]) {
      const rule = findCoarse(rules, selector);
      expect(rule, `${selector} needs a pointer: coarse rule`).toBeDefined();
      expect(parseInt(rule.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    }
  });

  it("keeps the lesson bulk selector visible and 40px on touch", () => {
    const rules = coarseRules(parse(`${WORKSPACE_UI}/workspaceLibraryPanel.css`));
    const select = findCoarse(rules, ".workspace-course-select");
    expect(select).toBeDefined();
    // A hover-only 0.45 opacity affordance is unusable without a pointer.
    expect(select.declarations.opacity).toBe("1");
    expect(parseInt(select.declarations.width, 10)).toBeGreaterThanOrEqual(40);
    expect(parseInt(select.declarations.height, 10)).toBeGreaterThanOrEqual(40);
    const row = findCoarse(rules, ".workspace-course-lesson");
    expect(row?.declarations["grid-template-columns"]).toMatch(/40px/);
  });

  it("grows the version chip in the app toolbar on touch", () => {
    const rules = coarseRules(parse("src/frontend/src/local-features/workspace/ui/localVersionBadge.css"));
    const badge = findCoarse(rules, ".local-version-badge");
    expect(badge).toBeDefined();
    // The chip ships a Tailwind h-7 height, so min-height is the property that wins.
    expect(parseInt(badge.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
  });

  it("enlarges the 28px practice source disclosure on touch", () => {
    const rules = coarseRules(parse(`${WORKSPACE_UI}/views/workspacePractice.css`));
    const trigger = findCoarse(rules, ".practice-source-notice > .workspace-disclosure-trigger");
    expect(trigger).toBeDefined();
    expect(parseInt(trigger.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
  });

  it("grows the 30px frame-source jump button under markdown images on touch", () => {
    const rules = coarseRules(parse(`${WORKSPACE_UI}/shared/workspaceImagePreview.css`));
    const button = findCoarse(rules, ".workspace-markdown-image-source > button");
    expect(button).toBeDefined();
    expect(parseInt(button.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
  });

  it("keeps mindmap touch pan/zoom smooth and controls 40px without inflating SVG label line-height", () => {
    const rules = coarseRules(parse(`${WORKSPACE_UI}/views/workspaceMindmapControls.css`));
    const svg = findCoarse(rules, ".mindmap-svg");
    expect(svg, ".mindmap-svg needs touch-action: none on coarse pointers").toBeDefined();
    expect(svg.declarations["touch-action"]).toBe("none");

    const label = findCoarse(rules, ".mindmap-svg .markmap-foreign > div > div");
    expect(label?.declarations?.["line-height"]).toBeUndefined();

    for (const selector of [".workspace-mindmap-zoom-action", ".workspace-mindmap-control-action", ".workspace-mindmap-details-toggle"]) {
      const rule = findCoarse(rules, selector);
      expect(rule, `${selector} needs a pointer: coarse rule`).toBeDefined();
      expect(parseInt(rule.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    }
  });

  it("hides the collapsed dock completion label and keeps tablet split/home touch controls at least 40px", () => {
    const learningRoot = parse(`${WORKSPACE_UI}/workspaceLearning.css`);
    let hidesCollapsedLabel = false;
    learningRoot.walkRules((rule) => {
      if (rule.selector.includes(".workspace-learning-dock.is-collapsed .workspace-learning-dock-progress .workspace-learning-completed > span[aria-hidden=\"true\"]:last-child")) {
        rule.walkDecls("display", (decl) => {
          if (decl.value.trim() === "none") hidesCollapsedLabel = true;
        });
      }
    });
    expect(hidesCollapsedLabel).toBe(true);

    const learningCoarse = coarseRules(learningRoot);
    const toolbarAction = findCoarse(learningCoarse, ".workspace-app-toolbar .workspace-toolbar-action");
    expect(parseInt(toolbarAction?.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    const exportTrigger = findCoarse(learningCoarse, ".workspace-learning-actions .workspace-export-trigger");
    expect(parseInt(exportTrigger?.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);

    const studioCoarse = coarseRules(parse(`${WORKSPACE_UI}/workspaceStudioPanels.css`));
    const splitBack = findCoarse(
      studioCoarse,
      ".workspace-learning-split .workspace-pane-leading-actions .workspace-back-button--breadcrumb:not(.workspace-back-button--context-return)",
    );
    expect(splitBack).toBeDefined();
    expect(parseInt(splitBack.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    const splitBackWidth = studioCoarse.find(
      (rule) =>
        rule.selector.split(",").map((part) => part.trim()).includes(
          ".workspace-learning-split .workspace-pane-leading-actions .workspace-back-button--breadcrumb:not(.workspace-back-button--context-return)",
        ) && rule.declarations["min-width"],
    );
    expect(parseInt(splitBackWidth?.declarations["min-width"], 10)).toBeGreaterThanOrEqual(40);

    const homeCoarse = coarseRules(parse(`${WORKSPACE_UI}/libraryHome.css`));
    for (const selector of [".workspace-library-home .bookshelf-sort button", ".workspace-library-home .collection-card-chapters button"]) {
      const rule = findCoarse(homeCoarse, selector);
      expect(rule, `${selector} needs a pointer: coarse rule`).toBeDefined();
      expect(parseInt(rule.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    }
  });

  it("shows and enlarges the reading layout switcher for coarse pointers, including 1024px landscape", () => {
    const root = parse(`${WORKSPACE_UI}/shared/workspaceReadingLayout.css`);
    const rules = coarseRules(root);
    const group = findCoarse(rules, ".workspace-reading-layout-segmented");
    expect(group).toBeDefined();
    const button = findCoarse(rules, ".workspace-reading-layout-segmented button");
    expect(button).toBeDefined();
    expect(parseInt(button.declarations["min-height"], 10)).toBeGreaterThanOrEqual(32);

    const reveal = rules.find((rule) => rule.params.includes("max-width: 1023px")
      && rule.declarations.display === "inline-flex");
    expect(reveal, "the <=1023px hide rule must be undone for coarse pointers").toBeDefined();
  });

  it("keeps the compact subtitle drag handle at least 40px tall/wide on coarse pointers without expanding a dark box or clipping at extremes", () => {
    const root = parse(`${WORKSPACE_UI}/workspaceVideoPlayer.css`);
    const rules = coarseRules(root);
    const handle = findCoarse(rules, ".workspace-subtitle-drag-handle");
    expect(handle, ".workspace-subtitle-drag-handle needs a pointer: coarse rule").toBeDefined();
    expect(parseInt(handle.declarations["min-height"], 10)).toBeGreaterThanOrEqual(40);
    expect(parseInt(handle.declarations["min-width"], 10)).toBeGreaterThanOrEqual(40);
    expect(handle.declarations.top.replace(/\s+/g, "")).toBe("clamp(22px,var(--subtitle-position,82%),calc(100%-22px))");

    let baseBackground = null;
    let baseTop = null;
    root.walkRules(".workspace-subtitle-drag-handle", (rule) => {
      if (rule.parent?.type === "root") {
        rule.walkDecls("background", (decl) => { baseBackground = decl.value; });
        rule.walkDecls("top", (decl) => { baseTop = decl.value.replace(/\s+/g, ""); });
      }
    });
    expect(baseBackground).toBe("transparent");
    expect(baseTop).toBe("var(--subtitle-position,82%)");
  });
});

describe("older iPadOS runtime shims", () => {
  it("does not call AbortSignal.any directly from the shared transport", () => {
    const source = readFileSync(new NodeURL("../../src/frontend/packages/workspace-ui/src/runtime/browserTransport.js", import.meta.url), "utf8");
    // Safari < 17.4 throws "AbortSignal.any is not a function"; every request
    // goes through here, so the guarded helper must intercept all call sites.
    expect(source).not.toMatch(/signal:\s*AbortSignal\.any\(/);
    expect(source).toMatch(/typeof AbortSignal\.any === "function"/);
  });

  it("ships an unconditional crypto.randomUUID fallback in the entry polyfills", () => {
    const source = readFileSync(new NodeURL("../../src/frontend/src/polyfills.js", import.meta.url), "utf8");
    expect(source).toMatch(/crypto\.randomUUID !== "function"/);
    expect(source).toMatch(/getRandomValues/);
  });
});

describe("createBrowserTransport fallback signal cleanup and cancellation semantics", () => {
  const origAny = AbortSignal.any;
  const origFetch = globalThis.fetch;
  const origAdd = AbortSignal.prototype.addEventListener;
  const origRemove = AbortSignal.prototype.removeEventListener;

  afterEach(() => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: origAny });
    globalThis.fetch = origFetch;
    AbortSignal.prototype.addEventListener = origAdd;
    AbortSignal.prototype.removeEventListener = origRemove;
    vi.restoreAllMocks();
  });

  function trackAbortListeners() {
    const active = new Map();
    const recordAdd = (target, listener) => {
      if (!active.has(target)) active.set(target, new Set());
      active.get(target).add(listener);
    };
    const recordRemove = (target, listener) => {
      const set = active.get(target);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) active.delete(target);
    };
    AbortSignal.prototype.addEventListener = function trackedAdd(type, listener, options) {
      if (type === "abort" && typeof listener === "function") {
        recordAdd(this, listener);
        if (options && typeof options === "object" && options.once) {
          const wrapped = (...args) => {
            recordRemove(this, listener);
            return listener.apply(this, args);
          };
          listener.__trackedWrapper = wrapped;
          return origAdd.call(this, type, wrapped, options);
        }
      }
      return origAdd.call(this, type, listener, options);
    };
    AbortSignal.prototype.removeEventListener = function trackedRemove(type, listener, options) {
      if (type === "abort" && typeof listener === "function") {
        recordRemove(this, listener);
        const actual = listener.__trackedWrapper ?? listener;
        return origRemove.call(this, type, actual, options);
      }
      return origRemove.call(this, type, listener, options);
    };
    return {
      totalCount() {
        let count = 0;
        for (const set of active.values()) count += set.size;
        return count;
      },
      countFor(signal) {
        return active.get(signal)?.size ?? 0;
      },
    };
  }

  it("removes scope abort listeners after repeated aborted requests when AbortSignal.any is unavailable", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    const seenSignals = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      seenSignals.push(init.signal);
      return { ok: true, status: 200 };
    });

    const transport = createBrowserTransport({ baseUrl: "http://localhost" });
    for (let i = 0; i < 30; i += 1) {
      const reqController = new AbortController();
      await transport.fetch(`/api/item/${i}`, { signal: reqController.signal });
      reqController.abort(`cancel-${i}`);
      expect(seenSignals[i].aborted).toBe(true);
      expect(seenSignals[i].reason).toBe(`cancel-${i}`);
    }

    expect(tracker.totalCount()).toBe(0);
  });

  it("cleans up listeners on pre-aborted signals, failed fetches, and completed JSON reads while keeping body abort active", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    let capturedSignal = null;
    let resolveJson = null;

    globalThis.fetch = vi.fn(async (url, init) => {
      capturedSignal = init.signal;
      if (url.endsWith("/fail")) {
        throw new Error("network down");
      }
      return {
        ok: true,
        status: 200,
        json: () => new Promise((resolve) => {
          resolveJson = resolve;
        }),
      };
    });

    const transport = createBrowserTransport({ baseUrl: "http://localhost" });

    // 1) Pre-aborted caller signal registers 0 listeners and preserves abort reason.
    const preAborted = new AbortController();
    preAborted.abort("already-aborted");
    await transport.fetch("/api/pre", { signal: preAborted.signal });
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("already-aborted");
    expect(tracker.totalCount()).toBe(0);

    // 2) Rejected fetch cleans up immediately.
    const failing = new AbortController();
    await expect(transport.fetch("/api/fail", { signal: failing.signal })).rejects.toThrow("network down");
    expect(tracker.totalCount()).toBe(0);

    // 3) Successful fetch keeps abort forwarding alive while reading body, then cleans up when json() resolves.
    const okController = new AbortController();
    const res = await transport.fetch("/api/ok", { signal: okController.signal });
    expect(tracker.totalCount()).toBe(2); // scope + okController while response body is unread
    const jsonPromise = res.json();
    expect(capturedSignal.aborted).toBe(false);
    resolveJson({ hello: "world" });
    await expect(jsonPromise).resolves.toEqual({ hello: "world" });
    expect(tracker.totalCount()).toBe(0);
  });

  it("preserves mid-stream cancellation via dispose() and cleans up when a streaming body finishes", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    let capturedSignal = null;
    let streamController = null;

    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedSignal = init.signal;
      const body = new ReadableStream({
        start(controller) {
          streamController = controller;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });

    // 1) Mid-stream dispose() must still abort the combined fetch signal and remove all listeners.
    const transportA = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqA = new AbortController();
    const resA = await transportA.fetch("/api/agent/chat/stream", { signal: reqA.signal });
    const readerA = resA.body.getReader();
    streamController.enqueue(new TextEncoder().encode("data: hi\n\n"));
    const firstChunk = await readerA.read();
    expect(firstChunk.done).toBe(false);
    expect(capturedSignal.aborted).toBe(false);

    transportA.dispose();
    expect(capturedSignal.aborted).toBe(true);
    expect(tracker.totalCount()).toBe(0);
    await readerA.cancel();

    // 2) Normal stream completion cleans up all listeners even when caller never aborts.
    const transportB = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqB = new AbortController();
    const resB = await transportB.fetch("/api/agent/chat/stream", { signal: reqB.signal });
    const readerB = resB.body.getReader();
    streamController.enqueue(new TextEncoder().encode("data: done\n\n"));
    streamController.close();
    expect((await readerB.read()).done).toBe(false);
    expect((await readerB.read()).done).toBe(true);
    await readerB.closed;
    expect(tracker.totalCount()).toBe(0);
  });

  it("keeps abort forwarding active across reader.releaseLock() handoff and cleans up on subsequent abort, completion, or stream error", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    let capturedSignal = null;
    let streamController = null;

    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedSignal = init.signal;
      const body = new ReadableStream({
        start(controller) {
          streamController = controller;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });

    // 1) Releasing a reader lock while the stream is still open must NOT detach subsequent cancellation.
    const transportA = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqA = new AbortController();
    const resA = await transportA.fetch("/api/stream-release-abort", { signal: reqA.signal });
    const readerA = resA.body.getReader();
    readerA.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(2);
    expect(capturedSignal.aborted).toBe(false);

    reqA.abort("cancel-after-release");
    expect(reqA.signal.aborted).toBe(true);
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("cancel-after-release");
    expect(tracker.totalCount()).toBe(0);
    await resA.body.cancel();

    // 2) Handoff to a second reader stays cancellable until the second reader finishes, then cleans up.
    const transportB = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqB = new AbortController();
    const { body: detachedBody } = await transportB.fetch("/api/stream-handoff", { signal: reqB.signal });
    const firstReader = detachedBody.getReader();
    streamController.enqueue(new TextEncoder().encode("chunk-1"));
    expect((await firstReader.read()).done).toBe(false);
    firstReader.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(2);

    const secondReader = detachedBody.getReader();
    streamController.enqueue(new TextEncoder().encode("chunk-2"));
    streamController.close();
    expect((await secondReader.read()).done).toBe(false);
    expect((await secondReader.read()).done).toBe(true);
    secondReader.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(0);

    // 3) Stream error followed by finally { reader.releaseLock() } still cleans up all listeners.
    const transportC = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqC = new AbortController();
    const resC = await transportC.fetch("/api/stream-error", { signal: reqC.signal });
    const readerC = resC.body.getReader();
    streamController.error(new Error("stream broke"));
    await expect(readerC.read()).rejects.toThrow("stream broke");
    readerC.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(0);
  });

  it("keeps abort forwarding live when locked body reads/cancels or preventCancel pipeTo fail without ending the stream", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    let capturedSignal = null;

    globalThis.fetch = vi.fn(async (url, init) => {
      capturedSignal = init.signal;
      if (url.endsWith("/bad-json")) {
        return new Response("not-valid-json", { status: 200 });
      }
      const body = new ReadableStream({
        start(controller) {
          if (url.endsWith("/pipe")) {
            controller.enqueue(new TextEncoder().encode("chunk"));
          }
        },
      });
      return new Response(body, { status: 200 });
    });

    // Case A: locked body -> response.json() rejects -> stream is still live so caller.abort() must propagate.
    const transportA = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqA = new AbortController();
    const resA = await transportA.fetch("/api/locked-json", { signal: reqA.signal });
    const readerA = resA.body.getReader();
    await expect(resA.json()).rejects.toThrow();
    expect(resA.body.locked).toBe(true);
    expect(tracker.totalCount()).toBe(2);
    reqA.abort("abort-after-locked-json");
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("abort-after-locked-json");
    expect(tracker.totalCount()).toBe(0);
    await readerA.cancel();

    // Case B: locked body -> response.body.cancel() rejects -> stream is still live so caller.abort() must propagate.
    const transportB = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqB = new AbortController();
    const resB = await transportB.fetch("/api/locked-cancel", { signal: reqB.signal });
    const readerB = resB.body.getReader();
    await expect(resB.body.cancel()).rejects.toThrow();
    expect(resB.body.locked).toBe(true);
    expect(tracker.totalCount()).toBe(2);
    reqB.abort("abort-after-locked-cancel");
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("abort-after-locked-cancel");
    expect(tracker.totalCount()).toBe(0);
    await readerB.cancel();

    // Case C: pipeTo(failingSink, { preventCancel: true }) rejects -> source stream remains readable so caller.abort() must propagate.
    const transportC = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqC = new AbortController();
    const resC = await transportC.fetch("/api/pipe", { signal: reqC.signal });
    const failingSink = new WritableStream({
      write() {
        throw new Error("sink failed");
      },
    });
    await expect(resC.body.pipeTo(failingSink, { preventCancel: true })).rejects.toThrow("sink failed");
    expect(resC.body.locked).toBe(false);
    expect(tracker.totalCount()).toBe(2);
    // Even a subsequent rejected json() on the disturbed-but-readable body must not detach cancellation.
    await expect(resC.json()).rejects.toThrow();
    expect(tracker.totalCount()).toBe(2);
    reqC.abort("abort-after-pipe-fail");
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("abort-after-pipe-fail");
    expect(tracker.totalCount()).toBe(0);
    await resC.body.cancel();

    // Case D: unlocked untouched body whose json() consumes the body then fails JSON.parse MUST clean up.
    const transportD = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqD = new AbortController();
    const resD = await transportD.fetch("/api/bad-json", { signal: reqD.signal });
    await expect(resD.json()).rejects.toThrow();
    expect(tracker.totalCount()).toBe(0);
  });

  it("re-binds the replaced original stream after Response.clone() and cleans up once all cloned/teed branches finish", async () => {
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    const tracker = trackAbortListeners();
    let capturedSignal = null;

    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedSignal = init.signal;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("cloned-payload"));
          controller.close();
        },
      });
      return new Response(body, { status: 200 });
    });

    // 1) Reviewer repro: clone() replaces res.body; consuming res.body via getReader() + clone.text() leaves 0 listeners.
    const transportA = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqA = new AbortController();
    const resA = await transportA.fetch("/api/clone-read", { signal: reqA.signal });
    const cloneA = resA.clone();
    const readerA = resA.body.getReader();
    while (!(await readerA.read()).done) {}
    readerA.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Clone is still unread, so abort listeners stay active until clone finishes.
    expect(tracker.totalCount()).toBe(2);
    await expect(cloneA.text()).resolves.toBe("cloned-payload");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(0);

    // 2) If clone is consumed first, aborting while the original branch is still unread still propagates.
    const transportB = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqB = new AbortController();
    const resB = await transportB.fetch("/api/clone-abort", { signal: reqB.signal });
    const cloneB = resB.clone();
    await expect(cloneB.text()).resolves.toBe("cloned-payload");
    expect(tracker.totalCount()).toBe(2);
    reqB.abort("abort-while-original-unread");
    expect(capturedSignal.aborted).toBe(true);
    expect(capturedSignal.reason).toBe("abort-while-original-unread");
    expect(tracker.totalCount()).toBe(0);
    await resB.body.cancel();

    // 3) Direct body.tee() also cleans up once both teed branches complete.
    const transportC = createBrowserTransport({ baseUrl: "http://localhost" });
    const reqC = new AbortController();
    const resC = await transportC.fetch("/api/tee", { signal: reqC.signal });
    const [b1, b2] = resC.body.tee();
    const r1 = b1.getReader();
    while (!(await r1.read()).done) {}
    r1.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(2);
    const r2 = b2.getReader();
    while (!(await r2.read()).done) {}
    r2.releaseLock();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tracker.totalCount()).toBe(0);
  });

  it("bypasses the app-shell AbortSignal.any polyfill so completed reads still clean up scope listeners on iPadOS < 17.4", async () => {
    const tracker = trackAbortListeners();
    Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
    vi.resetModules();
    await import("@src/polyfills");
    expect(AbortSignal.any.__vsummaryPolyfill).toBe(true);

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    }));

    const transport = createBrowserTransport({ baseUrl: "http://localhost" });
    for (let i = 0; i < 10; i += 1) {
      const req = new AbortController();
      const res = await transport.fetch(`/api/poly/${i}`, { signal: req.signal });
      await expect(res.json()).resolves.toEqual({ ok: true });
    }
    expect(tracker.totalCount()).toBe(0);
  });
});
