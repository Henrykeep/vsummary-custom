import { test, expect } from "@playwright/test";

async function openFixture(page, mode, width, { dark = false, height = 844 } = {}) {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : height });
  const issues = [];
  page.on("pageerror", (error) => issues.push(error.message));
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== "http://127.0.0.1:4174" || url.pathname.startsWith("/api/")) {
      issues.push(`Unexpected fixture request: ${request.method()} ${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(`/search-fixture.html?mode=${mode}${dark ? "&dark" : ""}`);
  const trigger = page.getByRole("button", { name: mode.startsWith("preview") ? "打开保存原文" : "打开课程搜索", exact: true });
  await trigger.click();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).transform === "none");
  return { trigger, issues, dialog: page.getByRole("dialog") };
}

async function fitsViewport(page, dialog) {
  expect(await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 11 && rect.right <= innerWidth - 11 && rect.top >= 11 && rect.bottom <= innerHeight - 11
      && element.scrollWidth <= element.clientWidth + 1;
  })).toBe(true);
}

async function hitTarget(locator) {
  expect(await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.height >= 40 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
}

for (const width of [1440, 390, 320]) {
  test(`search results and pagination retain input position and keyboard navigation ${width}`, async ({ page }, testInfo) => {
    const { trigger, issues, dialog } = await openFixture(page, "results", width);
    const input = page.getByRole("textbox", { name: "搜索关键词", exact: true });
    await expect(input).toBeFocused();
    const initialBounds = await input.boundingBox();
    await page.screenshot({ path: testInfo.outputPath(`search-idle-${width}.png`) });
    await input.fill("DDS");
    await expect(page.getByText("找到 23 份匹配内容", { exact: true })).toBeVisible();
    const results = page.getByRole("list", { name: "全文检索结果", exact: true });
    await expect(results.getByRole("button")).toHaveCount(20);
    await fitsViewport(page, dialog);
    expect(Math.abs((await input.boundingBox()).y - initialBounds.y)).toBeLessThan(1);
    expect(await results.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const first = results.getByRole("button").first();
    expect(await first.locator(".workspace-search-result-title").textContent()).toContain("完整记录");
    expect(await first.locator(".workspace-search-result-excerpt").textContent()).toContain("保留每一步的观察结果");
    await hitTarget(page.getByRole("button", { name: "下一页检索结果", exact: true }));
    await page.screenshot({ path: testInfo.outputPath(`search-results-${width}.png`) });
    await page.getByRole("button", { name: "下一页检索结果", exact: true }).click();
    await expect(page.getByText("第 2 页", { exact: true })).toBeVisible();
    await expect(results.getByRole("button")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "下一页检索结果", exact: true })).toBeDisabled();
    await hitTarget(page.getByRole("button", { name: "上一页检索结果", exact: true }));
    expect(Math.abs((await input.boundingBox()).y - initialBounds.y)).toBeLessThan(1);
    await page.screenshot({ path: testInfo.outputPath(`search-page-two-${width}.png`) });
    await input.focus();
    await page.keyboard.press("ArrowDown");
    await expect(results.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(results.getByRole("button").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(input).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.searchFixture.selected)).toEqual([{ id: "source-21", context: { query: "DDS", page: 2 } }]);
    expect(issues).toEqual([]);
  });

  test(`search empty and recoverable error states preserve controls ${width}`, async ({ page }, testInfo) => {
    let fixture = await openFixture(page, "empty", width);
    const input = page.getByRole("textbox", { name: "搜索关键词", exact: true });
    await input.fill("DDS 不存在的词");
    await expect(page.getByText("没有找到匹配内容", { exact: true })).toBeVisible();
    await fitsViewport(page, fixture.dialog);
    await page.screenshot({ path: testInfo.outputPath(`search-empty-${width}.png`) });
    await page.getByRole("button", { name: "清空关键词", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(fixture.trigger).toBeFocused();
    expect(fixture.issues).toEqual([]);

    fixture = await openFixture(page, "error", width);
    await input.fill("DDS");
    await expect(page.getByRole("alert")).toContainText("输入的关键词已保留");
    await expect(input).toHaveValue("DDS");
    const retry = page.getByRole("button", { name: "重试检索", exact: true });
    await hitTarget(retry);
    await fitsViewport(page, fixture.dialog);
    await page.screenshot({ path: testInfo.outputPath(`search-error-${width}.png`) });
    await retry.click();
    await expect(page.getByText("找到 23 份匹配内容", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.searchFixture.searches.length)).toBe(2);
    expect(fixture.issues).toEqual([]);
  });

  test(`saved source preview uses one scroll area and keeps close reachable ${width}`, async ({ page }, testInfo) => {
    const { trigger, issues, dialog } = await openFixture(page, "preview", width);
    const window = page.getByRole("region", { name: "当前保存原文窗口", exact: true });
    await expect(window).toContainText("## DDS 发现与数据传输");
    await fitsViewport(page, dialog);
    expect(await window.evaluate((element) => ["auto", "scroll"].includes(getComputedStyle(element).overflowY))).toBe(false);
    await hitTarget(page.getByRole("button", { name: "关闭", exact: true }));
    await page.screenshot({ path: testInfo.outputPath(`source-preview-${width}.png`) });
    await window.focus();
    await page.keyboard.press("PageDown");
    await page.locator(".workspace-search-source-body").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(page.getByText("此后还有保存正文", { exact: true })).toBeVisible();
    await hitTarget(page.getByRole("button", { name: "关闭", exact: true }));
    await page.screenshot({ path: testInfo.outputPath(`source-bottom-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(issues).toEqual([]);
  });
}

test("search cancellation and unavailable source states remain truthful in dark narrow layouts", async ({ page }, testInfo) => {
  let fixture = await openFixture(page, "loading", 390, { dark: true, height: 540 });
  const input = page.getByRole("textbox", { name: "搜索关键词", exact: true });
  await input.fill("DDS");
  const cancel = page.getByRole("button", { name: "取消检索", exact: true });
  await expect(cancel).toBeVisible();
  await hitTarget(cancel);
  await cancel.click();
  await expect(page.getByRole("status")).toHaveText("已取消检索，可以重新搜索。");
  await expect(input).toHaveValue("DDS");
  await page.screenshot({ path: testInfo.outputPath("search-cancelled-dark-390.png") });
  expect(fixture.issues).toEqual([]);
  fixture = await openFixture(page, "preview-error", 320, { dark: true });
  await expect(page.getByRole("alert")).toContainText("原文暂时无法读取");
  await page.getByRole("button", { name: "重新读取片段", exact: true }).click();
  await expect(page.getByRole("region", { name: "当前保存原文窗口" })).toBeVisible();
  await fitsViewport(page, fixture.dialog);
  await page.screenshot({ path: testInfo.outputPath("source-recovered-dark-320.png") });
  expect(fixture.issues).toEqual([]);
  fixture = await openFixture(page, "preview-missing", 320);
  await expect(page.getByRole("status")).toContainText("原命中片段已失效");
  await expect(page.getByRole("region", { name: "当前保存原文窗口" })).toHaveCount(0);
  await fitsViewport(page, fixture.dialog);
  await page.screenshot({ path: testInfo.outputPath("source-missing-320.png") });
  expect(fixture.issues).toEqual([]);
});
