import { test as base, expect } from "@playwright/test";
import path from "node:path";
import { readdir, rm, stat, writeFile } from "node:fs/promises";

const browserPath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const uuid = value => `70000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const evidence = new WeakMap();

async function directoryBytes(directory) {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await directoryBytes(target);
    else if (entry.isFile()) total += (await stat(target)).size;
  }
  return total;
}

function checkedOutputDirectory(output, target) {
  const root = path.resolve(output);
  const absolute = path.resolve(target);
  const relative = path.relative(root, absolute);
  if (!/^D:\\/i.test(root) || !relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Browser artifacts must remain inside the D: test output: ${absolute}`);
  }
  return absolute;
}

const test = base.extend({
  context: async ({ playwright, baseURL }, use, testInfo) => {
    const profile = checkedOutputDirectory(testInfo.outputDir, testInfo.outputPath("browser-profile"));
    const cache = checkedOutputDirectory(testInfo.outputDir, testInfo.outputPath("browser-cache"));
    const crashes = checkedOutputDirectory(testInfo.outputDir, testInfo.outputPath("browser-crashes"));
    const context = await playwright.chromium.launchPersistentContext(profile, {
      executablePath: browserPath, headless: true, baseURL, viewport: { width: 1440, height: 960 }, reducedMotion: "reduce", colorScheme: "light",
      serviceWorkers: "block", acceptDownloads: false,
      args: [`--disk-cache-dir=${cache}`, `--crash-dumps-dir=${crashes}`, "--disable-gpu-shader-disk-cache", "--disable-component-update", "--no-first-run"],
    });
    const ledger = { pageErrors: [], consoleErrors: [], forbiddenRequests: [], calls: [], environment: { browserPath, profile, cache, crashes,
      temp: process.env.TEMP, browserVersion: context.browser()?.version() ?? "unknown" } };
    evidence.set(context, ledger);
    const track = page => {
      page.on("pageerror", failure => ledger.pageErrors.push(failure.message));
      page.on("console", message => { if (message.type() === "error") ledger.consoleErrors.push(message.text()); });
    };
    context.pages().forEach(track);
    context.on("page", track);
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === baseURL && request.method() === "GET" && !/^\/(api|mcp)(\/|$)/.test(url.pathname)) return route.continue();
      ledger.forbiddenRequests.push({ method: request.method(), url: request.url() });
      return route.abort("blockedbyclient");
    });
    try { await use(context); }
    finally {
      ledger.environment.profileBytes = await directoryBytes(profile);
      ledger.environment.cacheBytes = await directoryBytes(cache);
      await context.close();
      await rm(checkedOutputDirectory(testInfo.outputDir, profile), { recursive: true, force: true });
      await rm(checkedOutputDirectory(testInfo.outputDir, cache), { recursive: true, force: true });
      ledger.environment.profileRemoved = true;
      ledger.environment.cacheRemoved = true;
      await writeFile(testInfo.outputPath("browser-environment.json"), JSON.stringify(ledger.environment, null, 2));
    }
  },
});

test.afterEach(async ({ page, context }, testInfo) => {
  const ledger = evidence.get(context);
  ledger.calls = await page.evaluate(() => window.__cookieInboxFixture?.recorded ?? []).catch(() => []);
  await writeFile(testInfo.outputPath("browser-evidence.json"), JSON.stringify(ledger, null, 2));
  if (testInfo.status !== testInfo.expectedStatus) await page.screenshot({ path: testInfo.outputPath("failure.png"), fullPage: true });
  expect(ledger.pageErrors).toEqual([]);
  expect(ledger.consoleErrors).toEqual([]);
  expect(ledger.forbiddenRequests).toEqual([]);
  expect(ledger.calls.filter(call => ["generateVideoPractice", "submitPracticeAttempt", "generatePracticeVariants", "loadJob", "subscribeDurableJobProgress", "cancelDurableJob", "deletePracticeSet"].includes(call.method))).toEqual([]);
  expect(ledger.calls.filter(call => call.method === "fetchJson" && call.httpMethod !== "GET")).toEqual([]);
});

async function start(page, suffix = "") {
  await page.goto(`/practice-inbox-fixture.html${suffix}`);
  await expect(page.getByRole("button", { name: "更多应用操作", exact: true })).toBeVisible();
  await expect(page.getByText("学习位置与当前课节不一致，已阻止恢复。", { exact: true })).toHaveCount(0);
}

async function openInbox(page) {
  await page.getByRole("button", { name: "更多应用操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "练习疑问", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "练习疑问", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page.locator(".practice-inbox-row")).toHaveCount(20);
  await expect.poll(async () => {
    const metrics = await renderedDialog(dialog);
    return { opaque: metrics.panelOpacity === 1 && metrics.backdropOpacity === 1,
      settled: metrics.transformSettled, foreground: metrics.points.every(point => point.insideDialog) };
  }).toEqual({ opaque: true, settled: true, foreground: true });
}

async function renderedDialog(dialog) {
  return dialog.evaluate(element => {
    const panel = getComputedStyle(element);
    const backdrop = getComputedStyle(element.parentElement);
    const bounds = element.getBoundingClientRect();
    const matrix = new DOMMatrixReadOnly(panel.transform);
    const coordinates = [[bounds.x + bounds.width * .25, bounds.y + 30],
      [bounds.x + bounds.width * .5, bounds.y + bounds.height * .5],
      [bounds.x + bounds.width * .75, bounds.y + bounds.height - 30]];
    const points = coordinates.map(([horizontal, vertical]) => {
      const hit = document.elementFromPoint(horizontal, vertical);
      return { horizontal, vertical, insideDialog: Boolean(hit && element.contains(hit)) };
    });
    return { panelOpacity: Number(panel.opacity), backdropOpacity: Number(backdrop.opacity), panelBackground: panel.backgroundColor,
      transform: panel.transform, transformSettled: matrix.isIdentity, layer: backdrop.zIndex,
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }, points };
  });
}

async function openOriginal(page, issueNumber = 1) {
  await page.locator(`[data-practice-issue-id="${uuid(issueNumber)}"]`).click();
  await expect(page.getByRole("heading", { name: "回到当时的疑问", exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: /题原记录/ })).toBeVisible();
}

async function noLaterAnswers(page) {
  await expect(page.getByText(/LATER_(ANSWER|GRADING|REFERENCE)_MUST/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "当时的参考回答", exact: true })).toHaveCount(0);
}

for (const initialPage of ["bookshelf", "lesson"]) {
  test(`StrictMode ${initialPage} startup reads learning state once and unrelated rerenders do not repeat it`, async ({ page }, testInfo) => {
    await start(page, `?strict_mode=1${initialPage === "bookshelf" ? "&start_home=1" : ""}`);
    if (initialPage === "bookshelf") {
      await expect(page.locator(".workspace-library-home")).toBeVisible();
      await expect(page.locator(".bookshelf-resume-status")).toHaveCount(0);
    } else await expect(page.getByRole("button", { name: "标记已学完", exact: true })).toBeVisible();
    const before = await page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.method === "fetchJson"));
    expect(before.filter(call => call.args.path === "/api/learning/resume")).toHaveLength(1);
    expect(before.filter(call => call.args.path.endsWith("/learning-progress"))).toHaveLength(initialPage === "bookshelf" ? 0 : 1);
    await page.evaluate(() => window.__cookieInboxFixture.checkpoint({ dirty: false, pending: false }));
    await expect(page.locator("[data-fixture-checkpoint]")).toHaveAttribute("data-fixture-version", "1");
    const after = await page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.method === "fetchJson"));
    expect(after.filter(call => call.args.path === "/api/learning/resume")).toHaveLength(1);
    expect(after.filter(call => call.args.path.endsWith("/learning-progress"))).toHaveLength(initialPage === "bookshelf" ? 0 : 1);
    await writeFile(testInfo.outputPath("learning-startup-requests.json"), JSON.stringify({ initialPage, before, after }, null, 2));
  });
}

test("a later inbox page opens original question 25 and restores its exact filters, page and focus", async ({ page }, testInfo) => {
  await start(page);
  await openInbox(page);
  await page.getByRole("button", { name: "全部记录", exact: true }).click();
  await expect(page.locator(".practice-inbox-row")).toHaveCount(20);
  await writeFile(testInfo.outputPath("inbox-desktop-render.json"), JSON.stringify(await renderedDialog(page.getByRole("dialog", { name: "练习疑问", exact: true })), null, 2));
  await page.screenshot({ path: testInfo.outputPath("inbox-desktop.png") });
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.locator(".practice-inbox-row")).toHaveCount(1);
  await openOriginal(page, 21);
  await expect(page.getByRole("article", { name: "第 25 题原记录 · 简答题" })).toBeVisible();
  await expect(page.getByText("记录时尚未提交作答", { exact: true })).toBeVisible();
  await noLaterAnswers(page);
  await page.getByRole("button", { name: "返回练习疑问", exact: true }).click();
  await expect(page.getByRole("button", { name: "全部记录", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".practice-inbox-footer")).toContainText("第 2 页");
  await expect(page.locator(`[data-practice-issue-id="${uuid(21)}"]`)).toBeFocused();
  const calls = await page.evaluate(() => window.__cookieInboxFixture.recorded);
  expect(calls.filter(call => call.method === "loadPracticeAttempt")).toEqual([]);
  expect(calls.filter(call => call.method === "loadVideoPractice")).toEqual([]);
});

test("date filters stay secondary and apply the complete local day only after confirmation", async ({ page }) => {
  await start(page);
  await openInbox(page);
  const dialog = page.getByRole("dialog", { name: "练习疑问", exact: true });
  const filters = dialog.getByRole("button", { name: "更多筛选", exact: true });
  const reads = () => page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.method === "loadPracticeIssueInbox"));
  const before = await reads();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByRole("button", { name: "保存日期", exact: true })).toHaveCount(0);
  await filters.click();
  await expect(filters).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByLabel("疑问对象", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "保存日期", exact: true }).click();
  const dates = dialog.getByRole("form", { name: "核对保存日期筛选", exact: true });
  await expect(dates).toBeVisible();
  await dates.getByLabel("开始日期", { exact: true }).fill("2026-11-21");
  await dates.getByLabel("结束日期", { exact: true }).fill("2026-11-23");
  expect(await reads()).toEqual(before);
  const range = await page.evaluate(() => ({
    created_from: new Date(2026, 10, 21).toISOString().replace(".000Z", ".000000Z"),
    created_to: new Date(2026, 10, 24).toISOString().replace(".000Z", ".000000Z"),
  }));
  await dates.getByRole("button", { name: "应用日期", exact: true }).click();
  await expect.poll(async () => (await reads()).length).toBe(before.length + 1);
  expect((await reads()).at(-1).args).toMatchObject(range);
  await expect(dialog.getByRole("list", { name: "已应用筛选", exact: true })).toContainText("保存日期：2026-11-21 — 2026-11-23");
  await expect(dialog.locator(".practice-inbox-row")).toHaveCount(20);
  await expect(dates).toHaveCount(0);
  await dialog.getByRole("button", { name: "清空筛选", exact: true }).click();
  await expect.poll(async () => (await reads()).length).toBe(before.length + 2);
  const cleared = (await reads()).at(-1).args;
  expect(cleared).not.toHaveProperty("created_from");
  expect(cleared).not.toHaveProperty("created_to");
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByRole("list", { name: "已应用筛选", exact: true })).toHaveCount(0);
});

test("real browser back and forward reopen the same private original without replacing the history slot", async ({ page }) => {
  await start(page);
  await openInbox(page);
  const inboxAddress = page.url();
  await openOriginal(page);
  const originalAddress = page.url();
  await page.evaluate(() => history.back());
  await expect(page.getByRole("dialog", { name: "练习疑问", exact: true })).toBeVisible();
  await expect(page).toHaveURL(inboxAddress);
  await page.evaluate(() => history.forward());
  await expect(page.getByRole("article", { name: "第 25 题原记录 · 简答题" })).toBeVisible();
  await expect(page).toHaveURL(originalAddress);
  await noLaterAnswers(page);
});

test("reload and StrictMode retain the exact null-attempt URL without reading a draft or restoring a job", async ({ page }) => {
  await start(page, "?strict_mode=1");
  const address = await page.evaluate(() => window.__cookieInboxFixture.locationFor(1));
  await page.goto(address);
  await expect(page.getByRole("article", { name: "第 25 题原记录 · 简答题" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("记录时尚未提交作答", { exact: true })).toBeVisible();
  await noLaterAnswers(page);
  const state = await page.evaluate(() => ({ calls: window.__cookieInboxFixture.recorded, entries: window.__cookieInboxFixture.storageEntries() }));
  expect(state.calls.filter(call => ["loadVideoPractice", "loadPracticeAttempt", "lookupPracticeIssueRequest"].includes(call.method))).toEqual([]);
  expect(state.entries.find(storage => storage.name === "A")?.entries ?? []).toEqual([]);
  expect(new URL(page.url()).searchParams.get("practice_attempt")).toBe("none");
});

test("a completed later attempt does not reveal an answer absent from the recorded snapshot", async ({ page }) => {
  await start(page);
  await openInbox(page);
  await openOriginal(page, 2);
  await expect(page.getByRole("article", { name: "第 24 题原记录 · 简答题" })).toBeVisible();
  await expect(page.getByText("保存时的原始作答：发现与匹配是两个阶段。", { exact: true }).first()).toBeVisible();
  await noLaterAnswers(page);
  const calls = await page.evaluate(() => window.__cookieInboxFixture.recorded);
  expect(calls.filter(call => call.method === "loadPracticeAttempt")).toHaveLength(1);
  expect(new URL(page.url()).searchParams.get("practice_attempt")).toBe(uuid(301));
});

test("a failed local reason save blocks leaving and can be retried without losing the editor", async ({ page }) => {
  await start(page);
  await openInbox(page);
  await openOriginal(page);
  await page.getByRole("button", { name: "添加依据", exact: true }).click();
  await page.evaluate(() => window.__cookieInboxFixture.breakStorage());
  const reason = page.getByRole("textbox", { name: "第 25 题的核对理由", exact: true });
  await reason.fill("必须保留的原文条件：发现不等于端点已经匹配。");
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "离开未保存的编辑？", exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "留在当前页面", exact: true }).click();
  await expect(reason).toHaveValue("必须保留的原文条件：发现不等于端点已经匹配。");
  await page.evaluate(() => window.__cookieInboxFixture.restoreStorage());
  await page.getByRole("button", { name: "重试保存理由草稿", exact: true }).click();
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  await expect(page.getByRole("heading", { name: "回到当时的疑问", exact: true })).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get("tool")).toBe("notes");
});

test("an actual held fake receipt blocks navigation until the explicit submission is confirmed", async ({ page }) => {
  await start(page);
  await openInbox(page);
  await openOriginal(page);
  await page.getByRole("button", { name: "添加依据", exact: true }).click();
  await page.getByRole("textbox", { name: "第 25 题的核对理由", exact: true }).fill("已核对原文中的端点匹配条件，保存这条依据。");
  await page.evaluate(() => window.__cookieInboxFixture.holdNext("appendPracticeIssueEvent"));
  await page.getByRole("button", { name: "保存添加依据", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__cookieInboxFixture.held("appendPracticeIssueEvent"))).toBe(true);
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  const blocked = page.getByRole("dialog", { name: "内容正在保存", exact: true });
  await expect(blocked).toBeVisible();
  await blocked.getByRole("button", { name: "我知道了", exact: true }).click();
  await expect(page.getByRole("article", { name: "第 25 题原记录 · 简答题" })).toBeVisible();
  await page.evaluate(() => window.__cookieInboxFixture.release("appendPracticeIssueEvent"));
  const original = page.getByRole("article", { name: "第 25 题原记录 · 简答题" });
  await expect(original.getByText("记录版本 2", { exact: true })).toBeVisible();
  await expect(original.getByText("我想核对通信成立的条件，保留第 1 条原始疑问。", { exact: true }).first()).toBeVisible();
  await original.getByRole("button", { name: "查看完整核对历史 · 2 条", exact: true }).click();
  await expect(original.locator("ol").getByText("已核对原文中的端点匹配条件，保存这条依据。", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("tool")).toBe("notes");
  const calls = await page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.httpMethod === "POST"));
  expect(calls).toHaveLength(1);
  expect(calls[0].method).toBe("appendPracticeIssueEvent");
});

test("a held earlier owner's response cannot revive the old criteria after owner A-to-B-to-A", async ({ page }) => {
  await start(page);
  await openInbox(page);
  await page.evaluate(() => window.__cookieInboxFixture.holdNext("loadPracticeIssueInbox"));
  await page.getByRole("button", { name: "全部记录", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__cookieInboxFixture.held("loadPracticeIssueInbox"))).toBe(true);
  await page.evaluate(() => window.__cookieInboxFixture.switchOwner("B"));
  await expect(page.locator(".practice-inbox-row")).toHaveCount(0);
  await expect(page.getByText("我想核对通信成立的条件，保留第 1 条原始疑问。", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.__cookieInboxFixture.switchOwner("A"));
  await expect(page.locator(".practice-inbox-row")).toHaveCount(20);
  await page.evaluate(() => window.__cookieInboxFixture.release("loadPracticeIssueInbox"));
  await expect(page.getByRole("button", { name: "待核对", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".practice-inbox-row")).toHaveCount(20);
});

test("an invalid cursor stays an error until the user explicitly reloads the first page", async ({ page }) => {
  await start(page);
  await openInbox(page);
  await page.evaluate(() => window.__cookieInboxFixture.failCursor(true));
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("合成游标已失效");
  let calls = await page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.method === "loadPracticeIssueInbox"));
  expect(calls).toHaveLength(2);
  await page.evaluate(() => window.__cookieInboxFixture.failCursor(false));
  await page.getByRole("button", { name: "从第一页重新加载", exact: true }).click();
  await expect(page.locator(".practice-inbox-row")).toHaveCount(20);
  await expect(page.locator(".practice-inbox-footer")).toContainText("第 1 页");
  calls = await page.evaluate(() => window.__cookieInboxFixture.recorded.filter(call => call.method === "loadPracticeIssueInbox"));
  expect(calls).toHaveLength(3);
  expect(calls.at(-1).args).not.toHaveProperty("cursor");
});

test("mobile inbox fits the viewport, scrolls without a visible scrollbar and keeps controls reachable", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page);
  await openInbox(page);
  const dialog = page.getByRole("dialog", { name: "练习疑问", exact: true });
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(391);
  const body = dialog.locator(".practice-inbox-body");
  const measurements = await body.evaluate(element => ({ width: element.scrollWidth, client: element.clientWidth,
    overflow: element.scrollHeight > element.clientHeight, scrollbar: getComputedStyle(element, "::-webkit-scrollbar").width }));
  expect(measurements.width).toBeLessThanOrEqual(measurements.client + 1);
  expect(measurements.overflow).toBe(true);
  expect(measurements.scrollbar).toBe("0px");
  await writeFile(testInfo.outputPath("inbox-mobile-render.json"), JSON.stringify({ ...await renderedDialog(dialog), scroll: measurements }, null, 2));
  await page.screenshot({ path: testInfo.outputPath("inbox-mobile.png") });
  await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.getByRole("button", { name: "下一页", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.locator(".practice-inbox-row")).toHaveCount(1);
});
