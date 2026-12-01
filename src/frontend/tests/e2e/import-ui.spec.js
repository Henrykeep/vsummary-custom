import { test, expect } from "@playwright/test";

const errorsByPage = new WeakMap();
test.beforeEach(async ({ page }) => {
  const errors = [];
  errorsByPage.set(page, errors);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => { errors.push(`Unexpected service request: ${route.request().method()} ${route.request().url()}`); return route.abort(); });
});
test.afterEach(async ({ page }) => { expect(errorsByPage.get(page)).toEqual([]); });
async function settled(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"]')].every(element => getComputedStyle(element).opacity === "1" && getComputedStyle(element).transform === "none"));
}
async function openFixture(page, scenario = "default") {
  await page.goto(`/import-fixture.html?scenario=${scenario}`);
  const dialog = page.getByRole("dialog", { name: "添加系列", exact: true });
  await expect(dialog).toBeVisible();
  await settled(page);
  return dialog;
}
async function visibleHit(locator) {
  expect(await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.x >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1
      && (target === element || element.contains(target));
  })).toBe(true);
}
async function noOverflow(dialog) {
  expect(await dialog.evaluate(root => [root, ...root.querySelectorAll("[data-workspace-import-scroller], [data-workspace-import-selection-list], .workspace-import-selection-toolbar, .workspace-import-selection-footer, .workspace-import-file-paths, .workspace-import-error, strong")]
    .filter(element => element.scrollWidth > element.clientWidth + 1)
    .map(element => ({ class: element.className, width: element.clientWidth, scroll: element.scrollWidth })))).toEqual([]);
}
async function localSelection(page, dialog) {
  await dialog.getByRole("button", { name: /未选择文件/ }).click();
  await expect(dialog.getByRole("list", { name: "已选择的媒体文件路径" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "系列名称", exact: true }).fill("分布式通信与验证课程");
  await dialog.getByRole("button", { name: "导入", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  await expect(selection).toBeVisible();
  await settled(page);
  return selection;
}
for (const size of [{ width: 1440, height: 1000 }, { width: 390, height: 700 }, { width: 320, height: 568 }, { width: 1100, height: 440 }]) {
  test(`local and linked import preserve choices with readable actions at ${size.width}x${size.height}`, async ({ page }, testInfo) => {
    await page.setViewportSize(size);
    const dialog = await openFixture(page);
    for (const name of ["本地媒体", "外部来源", "取消", "导入"]) await visibleHit(dialog.getByRole("button", { name, exact: true }));
    await page.screenshot({ path: testInfo.outputPath("local.png") });
    const selection = await localSelection(page, dialog);
    await expect(selection.getByRole("checkbox")).toHaveCount(4);
    await noOverflow(selection);
    await selection.getByRole("checkbox").last().scrollIntoViewIfNeeded();
    for (const name of ["全选", "全不选", "取消", "导入所选视频"]) await visibleHit(selection.getByRole("button", { name, exact: true }));
    await visibleHit(selection.getByRole("textbox", { name: "搜索待导入视频" }));
    await selection.getByRole("textbox", { name: "搜索待导入视频" }).fill("02-");
    await expect(selection.getByRole("checkbox")).toHaveCount(1);
    await expect(selection.getByRole("status")).toContainText("3 个已选视频不在当前搜索结果中，确认后也会导入。");
    await selection.getByRole("button", { name: "全不选", exact: true }).click();
    await expect(selection.locator(".workspace-import-selection-count")).toHaveText("已选 0 / 4 个视频");
    await expect(selection.getByRole("button", { name: "导入所选视频" })).toBeDisabled();
    await selection.getByRole("button", { name: "全选", exact: true }).click();
    await expect(selection.locator(".workspace-import-selection-count")).toHaveText("已选 4 / 4 个视频");
    await selection.getByRole("checkbox").click();
    await expect(selection.locator(".workspace-import-selection-count")).toHaveText("已选 3 / 4 个视频");
    await page.screenshot({ path: testInfo.outputPath("filtered.png") });
    await selection.getByRole("button", { name: "导入所选视频" }).click();
    await expect(dialog.getByText("共 3 个视频 · 已导入")).toBeVisible();
    const commits = await page.evaluate(() => window.__importFixture.calls().filter(call => call.operation === "importLocal"));
    const paths = await page.evaluate(() => window.__importFixture.paths);
    expect(commits).toEqual([{ operation: "importLocal", args: { title: "分布式通信与验证课程", paths: [paths[0], paths[2], paths[3]], storageMode: "hardlink" } }]);
    await noOverflow(dialog);
    await dialog.getByRole("button", { name: "继续添加" }).click();
    await dialog.getByRole("button", { name: "外部来源", exact: true }).click();
    const link = dialog.getByRole("textbox", { name: "来源链接" });
    await link.fill("https://www.bilibili.com/video/BVtest");
    await dialog.locator("[data-workspace-import-scroller]").evaluate(element => { element.scrollTop = 0; });
    await noOverflow(dialog);
    for (const name of ["Bilibili", "YouTube", "抖音", "ChaoXing"]) await visibleHit(dialog.getByRole("button", { name, exact: true }));
    await page.screenshot({ path: testInfo.outputPath("external.png") });
    await dialog.getByRole("button", { name: "解析", exact: true }).click();
    await expect(selection).toBeVisible();
    await expect(selection.getByRole("textbox", { name: "搜索待导入视频" })).toHaveValue("");
    await selection.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "解析", exact: true })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "解析", exact: true })).toBeFocused();
    const requests = await page.evaluate(() => window.__importFixture.calls());
    expect(requests.filter(call => call.operation === "fetchJson" && call.method === "DELETE")).toEqual([expect.objectContaining({ path: "/api/import/previews/fixture-preview" })]);
    expect(requests.filter(call => call.operation === "resolveSeries")).toEqual([]);
  });
}

test("long parse failures scroll into view and retain the original link for retry", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = await openFixture(page, "error");
  await dialog.getByRole("button", { name: "外部来源", exact: true }).click();
  const link = dialog.getByRole("textbox", { name: "来源链接" });
  await link.fill("https://www.bilibili.com/video/BVtest");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("诊断结尾：本次没有提交导入。");
  expect(await dialog.locator("[data-workspace-import-scroller]").evaluate(element => element.scrollTop)).toBe(0);
  expect(await alert.boundingBox()).toEqual(expect.objectContaining({ y: expect.any(Number) }));
  await noOverflow(dialog);
  const details = alert.getByRole("region", { name: "错误详情（可滚动）" });
  const fullError = await page.evaluate(() => window.__importFixture.longError);
  expect(await details.textContent()).toBe(fullError);
  const closeError = alert.getByRole("button", { name: "关闭错误提示" });
  expect((await closeError.boundingBox()).height).toBeGreaterThanOrEqual(40);
  await visibleHit(closeError);
  await visibleHit(dialog.getByRole("button", { name: "Bilibili", exact: true }));
  await visibleHit(link);
  await details.focus();
  await page.keyboard.press("End");
  await expect.poll(() => details.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await visibleHit(closeError);
  await expect.poll(() => details.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1);
  await visibleHit(dialog.getByRole("button", { name: "解析", exact: true }));
  await page.screenshot({ path: testInfo.outputPath("parse-failure.png") });
  await page.evaluate(() => window.__importFixture.setPreviewError(false));
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  await expect(selection).toBeVisible();
  await selection.getByRole("button", { name: "导入所选视频" }).click();
  await expect(dialog.getByText("共 4 个视频 · 已导入")).toBeVisible();
  expect(await page.evaluate(() => window.__importFixture.calls().filter(call => call.operation === "resolveSeries"))).toEqual([
    { operation: "resolveSeries", args: { provider: "bilibili", url: "https://www.bilibili.com/video/BVtest", selection: { token: "fixture-preview", selectedVideoIds: ["lesson-1", "lesson-2", "lesson-3", "lesson-4"] } } },
  ]);
});

test("a short selection list stays keyboard navigable and pending commit cannot be submitted twice", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = await openFixture(page, "pending");
  const selection = await localSelection(page, dialog);
  await selection.getByRole("textbox", { name: "搜索待导入视频" }).focus();
  await page.keyboard.press("Tab");
  await expect(selection.getByRole("button", { name: "全选", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(selection.getByRole("button", { name: "全不选", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(selection.getByRole("checkbox").first()).toBeFocused();
  await page.keyboard.press("Space");
  await expect(selection.getByRole("checkbox").first()).toHaveAttribute("aria-checked", "false");
  await selection.getByRole("button", { name: "导入所选视频" }).click();
  await expect(selection).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "本地媒体", exact: true })).toBeDisabled();
  await expect(dialog.getByText(/关闭窗口不会撤销已提交的导入/)).toBeVisible();
  await visibleHit(dialog.getByRole("button", { name: "关闭窗口", exact: true }));
  expect(await page.evaluate(() => window.__importFixture.calls().filter(call => call.operation === "importLocal").length)).toBe(1);
  await dialog.getByRole("button", { name: "关闭窗口", exact: true }).click();
  await page.evaluate(() => window.__importFixture.releaseCommit());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开导入" })).toBeFocused();
});

test("many long files, cross-disk storage and full course lists remain reachable", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 600 });
  let dialog = await openFixture(page, "many");
  const selection = await localSelection(page, dialog);
  await expect(selection.getByRole("checkbox")).toHaveCount(28);
  await selection.getByRole("checkbox").last().scrollIntoViewIfNeeded();
  await visibleHit(selection.getByRole("textbox", { name: "搜索待导入视频" }));
  await visibleHit(selection.getByRole("button", { name: "导入所选视频" }));
  await noOverflow(selection);
  await page.screenshot({ path: testInfo.outputPath("many-files.png") });
  await page.keyboard.press("Escape");
  await expect(selection).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "导入", exact: true })).toBeFocused();
  dialog = await openFixture(page, "cross-disk");
  await dialog.getByRole("button", { name: /未选择文件/ }).click();
  await expect(dialog.getByRole("button", { name: "媒体存储方式" })).toContainText("外部引用");
  await dialog.getByRole("button", { name: "媒体存储方式" }).click();
  const option = page.getByRole("option", { name: /^复制/ });
  await option.click();
  await expect(dialog.getByText("复制到应用 Blob 存储，原文件保留")).toBeVisible();
  await dialog.getByRole("button", { name: "外部来源", exact: true }).click();
  await dialog.getByRole("button", { name: "ChaoXing", exact: true }).click();
  const courses = dialog.getByRole("group", { name: "可导入的超星课程" }).getByRole("button");
  await expect(courses).toHaveCount(14);
  await courses.last().scrollIntoViewIfNeeded();
  await visibleHit(dialog.getByRole("button", { name: "本地媒体", exact: true }));
  await visibleHit(dialog.getByRole("button", { name: "导入课程", exact: true }));
  await courses.last().click();
  await expect(courses.last()).toHaveAttribute("aria-pressed", "true");
  await noOverflow(dialog);
  await page.screenshot({ path: testInfo.outputPath("chaoxing-selected.png") });
  expect(await page.evaluate(() => window.__importFixture.calls().filter(call => ["importLocal", "resolveSeries", "importCourse"].includes(call.operation)))).toEqual([]);
});
