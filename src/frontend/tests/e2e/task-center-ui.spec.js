import { test, expect } from "@playwright/test";

const errorsByPage = new WeakMap();
test.beforeEach(async ({ page }) => {
  const errors = [];
  errorsByPage.set(page, errors);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => { errors.push(`Unexpected service request: ${route.request().method()} ${route.request().url()}`); return route.abort(); });
});
test.afterEach(async ({ page }) => {
  expect(errorsByPage.get(page)).toEqual([]);
});

async function openFixture(page, scenario = "populated") {
  await page.goto(`/task-center-fixture.html?scenario=${scenario}`);
  const dialog = page.getByRole("dialog", { name: "下载与生成任务", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("正在读取任务…")).toHaveCount(0);
  await page.waitForFunction(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return dialog && getComputedStyle(dialog).opacity === "1" && getComputedStyle(dialog).transform === "none";
  });
  return dialog;
}

async function assertNoOverflow(dialog) {
  const overflowing = await dialog.evaluate(element => [element, ...element.querySelectorAll(".workspace-task-scroll, article, h4, .workspace-task-failure")]
    .filter(item => item.scrollWidth > item.clientWidth + 1)
    .map(item => ({ className: item.className, width: item.clientWidth, scrollWidth: item.scrollWidth })));
  expect(overflowing).toEqual([]);
}

async function assertHitTarget(locator) {
  await locator.scrollIntoViewIfNeeded();
  expect(await locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return rect.height >= 36 && (target === element || element.contains(target));
  })).toBe(true);
}

for (const width of [1440, 390, 320]) {
  test(`task filters, stage progress and long failure stay readable at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width > 640 ? 1000 : 844 });
    const dialog = await openFixture(page);
    const articles = dialog.locator("article");
    await expect(articles).toHaveCount(4);
    await expect(dialog.getByRole("progressbar")).toHaveCount(1);
    await expect(dialog.getByRole("progressbar")).toHaveAttribute("value", "55");
    await expect(dialog.getByText("本阶段 55%")).toBeVisible();
    await expect(dialog.getByText(/本阶段 75%/)).toHaveCount(0);
    await expect(articles.nth(1).locator(".workspace-task-stage").getByText("等待可用的转写进程")).toBeVisible();
    for (const label of ["进行中", "需要处理", "最近完成", "刷新"]) {
      const button = dialog.getByRole("button", { name: label, exact: true });
      await assertHitTarget(button);
      expect(await button.evaluate(element => element.getBoundingClientRect().height)).toBeLessThanOrEqual(44);
    }
    await assertNoOverflow(dialog);
    await page.screenshot({ path: testInfo.outputPath(`active-${width}.png`) });

    // The filter remains reachable after a long task list is scrolled.
    await articles.last().getByRole("button", { name: "取消", exact: true }).scrollIntoViewIfNeeded();
    await assertHitTarget(dialog.getByRole("button", { name: "需要处理", exact: true }));
    await dialog.getByRole("button", { name: "需要处理", exact: true }).click();
    await expect(articles).toHaveCount(2);
    expect(await dialog.locator(".workspace-task-scroll").evaluate(element => element.scrollTop)).toBe(0);
    const failure = articles.first().locator(".workspace-task-failure");
    const fullDetail = await page.evaluate(() => window.__taskCenterFixture.failureDetail);
    expect(await failure.locator("p").last().textContent()).toBe(fullDetail);
    await assertNoOverflow(dialog);
    await assertHitTarget(articles.first().getByRole("button", { name: "回到原课程" }));
    await page.screenshot({ path: testInfo.outputPath(`attention-${width}.png`) });
    await failure.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element.lastElementChild); range.collapse(false); const rect = range.getBoundingClientRect(); element.closest(".workspace-task-scroll").scrollBy({ top: rect.bottom - innerHeight + 140 }); });
    expect(await failure.locator("p").last().evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);

    await dialog.getByRole("button", { name: "最近完成", exact: true }).click();
    await expect(articles).toHaveCount(2);
    expect(await dialog.locator(".workspace-task-scroll").evaluate(element => element.scrollTop)).toBe(0);
    await expect(dialog.getByRole("button", { name: "打开结果" })).toHaveCount(2);
    await dialog.getByRole("button", { name: "打开结果" }).first().click();
    expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "openResource"))).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ videoId: "video-1", task: expect.objectContaining({ job_id: "complete-job" }) }) }),
    ]);
    await assertNoOverflow(dialog);
    await page.screenshot({ path: testInfo.outputPath(`completed-${width}.png`) });
    expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "cancelDurableJob"))).toEqual([]);
  });
}

test("keyboard reaches direct actions, cancel remains confirmed, and Escape restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openFixture(page);
  const firstTask = dialog.locator("article").first();
  const openCourse = firstTask.getByRole("button", { name: "回到原课程" });
  await openCourse.focus();
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "openResource").length)).toBe(1);
  await page.keyboard.press("Tab");
  await expect(firstTask.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "取消这项任务？", exact: true });
  await expect(confirmation).toBeVisible();
  expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "cancelDurableJob"))).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(firstTask.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await confirmation.getByRole("button", { name: "请求取消" }).click();
  await expect(firstTask.getByText("正在取消", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "cancelDurableJob"))).toEqual([{ operation: "cancelDurableJob", id: "download-job" }]);
  await expect(firstTask.getByRole("button", { name: "取消", exact: true })).toHaveCount(0);
  await firstTask.getByRole("button", { name: "任务详情" }).focus();
  await page.keyboard.press("Enter");
  await expect(firstTask.getByText("download-job")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(firstTask.getByRole("button", { name: "任务详情" })).toBeFocused();
  await expect(firstTask.getByText("download-job")).not.toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开任务中心" })).toBeFocused();
});

test("empty and read-error states keep clear direct actions on a 320px screen", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 700 });
  let dialog = await openFixture(page, "empty");
  await expect(dialog.getByText("当前没有进行中的任务")).toBeVisible();
  await assertHitTarget(dialog.getByRole("button", { name: "去课程库添加视频" }));
  await assertHitTarget(dialog.getByRole("button", { name: "查看最近完成" }));
  await dialog.getByRole("button", { name: "去课程库添加视频" }).click();
  expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation === "startLearning").length)).toBe(1);
  await assertNoOverflow(dialog);
  await page.screenshot({ path: testInfo.outputPath("empty-320.png") });
  await dialog.getByRole("button", { name: "查看最近完成" }).click();
  await expect(dialog.getByText("暂无完成记录")).toBeVisible();

  dialog = await openFixture(page, "error");
  await expect(dialog.getByRole("alert")).toContainText("任务服务暂时无法连接");
  await expect(dialog.getByText("共 0 项")).toHaveCount(0);
  await assertHitTarget(dialog.getByRole("button", { name: "重新读取" }));
  await page.evaluate(() => window.__taskCenterFixture.setReadFailure(false));
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(dialog.locator("article")).toHaveCount(4);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => window.__taskCenterFixture.calls().filter(call => call.operation !== "loadJobs"))).toEqual([]);
});
