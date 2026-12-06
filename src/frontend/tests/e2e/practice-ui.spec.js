import { test, expect } from "@playwright/test";
import path from "node:path";

async function expectPracticeRecords(page) {
  await expect(page.getByRole("combobox", { name: "选择练习记录", exact: true })).toBeVisible();
}

for (const width of [320, 390, 640, 1440]) {
  test(`practice help stays within its reading column and restores keyboard focus at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 });
    await page.goto("/practice-fixture.html?mode=result");
    const trigger = page.getByRole("button", { name: "练习说明与 AI 使用", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("region", { name: "练习说明与 AI 使用", exact: true });
    await expect(panel).toBeVisible();
    const bounds = await panel.boundingBox();
    const column = await page.locator(".workspace-practice").boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(Math.max(0, column.x) - 1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(Math.min(width, column.x + column.width) + 9);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(panel.getByText(/练习反馈用于辅助复习/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

for (const width of [390, 640]) {
  test(`practice help can be read to its final line in a short ${width}px window`, async ({ page }) => {
    await page.setViewportSize({ width, height: 360 });
    await page.goto("/practice-fixture.html?mode=result");
    const trigger = page.getByRole("button", { name: "练习说明与 AI 使用", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("region", { name: "练习说明与 AI 使用", exact: true });
    const lastParagraph = panel.locator("p").last();
    await lastParagraph.scrollIntoViewIfNeeded();
    const finalLine = await lastParagraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = [...range.getClientRects()].at(-1);
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, visible: element.contains(hit), left: rect.left, right: rect.right };
    });
    expect(finalLine.visible).toBe(true);
    expect(finalLine.y).toBeGreaterThan(56);
    expect(finalLine.y).toBeLessThan(360);
    expect(finalLine.left).toBeGreaterThanOrEqual(0);
    expect(finalLine.right).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

for (const width of [320, 640, 1440]) {
  test(`setup exposes its controls and keeps generation stable with an invalid range at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 });
    await page.goto("/practice-fixture.html?mode=mixed-empty");
    const settings = page.getByRole("region", { name: "出题设置", exact: true });
    const generate = settings.getByRole("button", { name: "生成练习题", exact: true });
    const help = settings.getByRole("button", { name: "出题与评分说明", exact: true });
    const position = () => generate.evaluate((button) => {
      const frame = button.closest('section[aria-label="出题设置"]').getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return { x: rect.x - frame.x, y: rect.y - frame.y, width: rect.width };
    });
    await expect(generate).toBeEnabled();
    const before = await position();
    await help.focus();
    await page.keyboard.press("Enter");
    const after = await position();
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
    const details = settings.getByRole("region", { name: "出题与评分说明", exact: true });
    const panelBox = await details.boundingBox();
    const generateBox = await generate.boundingBox();
    const helpBox = await help.boundingBox();
    expect(panelBox.y).toBeGreaterThanOrEqual(Math.max(generateBox.y + generateBox.height, helpBox.y + helpBox.height));
    await page.keyboard.press("Escape");
    await expect(help).toBeFocused();
    await expect(details).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(generate).toBeFocused();

    await expect(settings.getByRole("combobox", { name: "难度", exact: true })).toBeVisible();
    await settings.getByRole("checkbox", { name: "只练习一段视频", exact: true }).check();
    const start = settings.getByRole("spinbutton", { name: "开始时间（秒）", exact: true });
    const end = settings.getByRole("spinbutton", { name: "结束时间（秒）", exact: true });
    await start.fill("300");
    await end.fill("200");
    await expect(generate).toBeDisabled();
    await expect(start).toHaveAttribute("aria-invalid", "true");
    await expect(end).toHaveAttribute("aria-invalid", "true");
    await expect(end).toHaveAccessibleDescription(/结束时间需要大于开始时间/);
    await expect(start).toBeVisible();
    await expect(settings.getByRole("alert")).toContainText("结束时间需要大于开始时间。");
    await start.fill("100");
    await expect(generate).toBeEnabled();
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await expect(end).not.toHaveAttribute("aria-invalid", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length)).toBe(0);
  });
}

for (const width of [320, 390, 640]) {
  test(`three feedback categories retain readable single-line labels at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 });
    await page.goto("/practice-fixture.html?mode=mixed-review");
    const categories = page.locator(".practice-feedback-filters button[aria-pressed]");
    await expect(categories).toHaveCount(3);
    const boxes = await categories.evaluateAll((buttons) => buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      const label = button.querySelector("p span");
      const textRange = document.createRange();
      textRange.selectNodeContents(label);
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, lines: textRange.getClientRects().length,
        fits: button.scrollWidth <= button.clientWidth };
    }));
    for (const box of boxes) {
      expect(box.lines).toBe(1);
      expect(box.fits).toBe(true);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
    for (let index = 1; index < boxes.length; index += 1) {
      const previous = boxes[index - 1];
      const current = boxes[index];
      const sameRow = Math.abs(previous.y - current.y) <= 1;
      if (sameRow) expect(current.x).toBeGreaterThanOrEqual(previous.x + previous.width);
      else expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height);
    }
    await categories.nth(1).focus();
    await page.keyboard.press("Enter");
    await expect(categories.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "第 3 题反馈 · 多选题", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

for (const viewport of [{ width: 1440, height: 1100 }, { width: 390, height: 844 }]) {
  test(`review layout ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/practice-fixture.html?mode=result");
    await expect(page.getByRole("heading", { name: "练习回顾" })).toBeVisible();
    await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
    await expect(page.getByText("参考得分 24 / 30")).toBeVisible();
    await page.getByText("参考回答", { exact: true }).first().click();
    const width = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, viewport: window.innerWidth }));
    expect(width.content).toBeLessThanOrEqual(width.viewport);
    const screenshot = path.resolve(`../../.cache/ui-ref/practice-review-${viewport.width}.png`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: screenshot, fullPage: true });
    await page.getByRole("button", { name: "本次要点完整 1 保留已经讲清的思路与依据" }).click();
    await expect(page.getByText("同一个节点可以同时发布和订阅消息吗？请给出一个具体场景。")).toBeVisible();
    await expect(page.getByText("为什么 ROS 2 不再依赖中心化的 Master？这会怎样改变节点之间的通信？")).not.toBeVisible();
    await page.getByRole("button", { name: "跳到第 1 题" }).click();
    await expect(page.getByText("为什么 ROS 2 不再依赖中心化的 Master？这会怎样改变节点之间的通信？")).toBeVisible();
  });
}

for (const width of [320, 390, 1440]) {
  test(`review records share one full-width area while question navigation stays beside feedback at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/practice-fixture.html?mode=long-title");
    const record = page.getByRole("combobox", { name: "选择练习记录", exact: true });
    const records = page.locator(".practice-records");
    const summary = page.getByRole("region", { name: "评阅结果", exact: true });
    const navigation = page.getByRole("region", { name: "练习导航", exact: true });
    const firstQuestion = page.getByRole("article", { name: "第 1 题反馈 · 简答题", exact: true });
    await expect(summary).toBeVisible();
    await expect(records).toBeVisible();
    await expectPracticeRecords(page);
    const recordsBox = await records.boundingBox();
    const summaryBox = await summary.boundingBox();
    const navigationBox = await navigation.boundingBox();
    const questionBox = await firstQuestion.boundingBox();
    expect(recordsBox.y + recordsBox.height).toBeLessThanOrEqual(summaryBox.y);
    expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(navigationBox.y);
    const toolsBox = await page.locator(".practice-review-tools").boundingBox();
    expect(navigationBox.y).toBeGreaterThanOrEqual(toolsBox.y);
    expect(Math.abs(questionBox.y - toolsBox.y - toolsBox.height)).toBeLessThanOrEqual(1);

    const historyToggle = records.getByRole("button", { name: "作答记录 · 1", exact: true });
    await historyToggle.focus();
    await page.keyboard.press("Enter");
    const history = records.getByRole("region", { name: "作答记录 · 1", exact: true });
    const attempt = history.getByRole("combobox", { name: "选择作答记录", exact: true });
    await page.keyboard.press("Tab");
    await expect(attempt).toBeFocused();
    const expandedBox = await history.boundingBox();
    const fullRecordsBox = await records.boundingBox();
    const recordControls = await records.locator("button:visible").evaluateAll((buttons) => buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { bottom: rect.bottom };
    }));
    const panelInsets = await records.evaluate((element) => ({ left: parseFloat(getComputedStyle(element).paddingLeft), right: parseFloat(getComputedStyle(element).paddingRight) }));
    expect(Math.abs(expandedBox.x - fullRecordsBox.x - panelInsets.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(expandedBox.width - fullRecordsBox.width + panelInsets.left + panelInsets.right)).toBeLessThanOrEqual(1);
    expect(expandedBox.y).toBeGreaterThanOrEqual(Math.max(...recordControls.map((button) => button.bottom)));
    expect(await attempt.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const selectedRecord = await record.inputValue();
    const selectedAttempt = await attempt.inputValue();
    await page.getByRole("button", { name: "换一组题", exact: true }).click();
    await expect(historyToggle).toBeHidden();
    await expect(history).toBeHidden();
    await page.getByRole("button", { name: "返回练习回顾", exact: true }).click();
    await expectPracticeRecords(page);
    await expect(historyToggle).toHaveAttribute("aria-expanded", "true");
    await expect(history).toBeVisible();
    await expect(record).toHaveValue(selectedRecord);
    await expect(attempt).toHaveValue(selectedAttempt);
    await attempt.focus();
    await page.keyboard.press("Escape");
    await expect(historyToggle).toBeFocused();
    await expect(historyToggle).toHaveAttribute("aria-expanded", "false");

    await page.getByRole("button", { name: "本次要点完整 1 保留已经讲清的思路与依据" }).click();
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(navigation.getByRole("heading", { name: "要点完整的题目", exact: true })).toBeVisible();
    await navigation.getByRole("button", { name: "跳到第 1 题", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("article")).toHaveCount(3);
    await expect(firstQuestion).toBeFocused();
    await expect(navigation.getByRole("heading", { name: "逐题回顾", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });

  test(`review actions are visible together and follow a natural keyboard order at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/practice-fixture.html?mode=stale");
    const nextSteps = page.getByRole("region", { name: "按本次反馈选择下一步", exact: true });
    const primary = nextSteps.getByRole("button", { name: "核对反馈", exact: true });
    const again = nextSteps.getByRole("button", { name: "再答一次", exact: true });
    const newSet = nextSteps.getByRole("button", { name: "换一组题", exact: true });
    await expect(primary).toBeVisible();
    await expect(again).toBeVisible();
    await expect(newSet).toBeVisible();
    await primary.focus();
    await page.keyboard.press("Tab");
    await expect(again).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(newSet).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(again).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(primary).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

test("long practice titles stay contained on desktop and narrow feedback layouts", async ({ page }) => {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/practice-fixture.html?mode=long-title");
    await expect(page.getByRole("heading", { name: "练习回顾" })).toBeVisible();
    await expectPracticeRecords(page);
    const record = page.getByRole("combobox", { name: "选择练习记录", exact: true });
    await expect(record.locator('option[value="set-1"]')).toContainText("综合练习");
    const layout = await page.evaluate(() => {
      const select = document.querySelector('select[aria-label="选择练习记录"]');
      const title = [...document.querySelectorAll(".workspace-practice h3")]
        .find((element) => element.textContent.includes("综合练习"));
      const rect = select?.getBoundingClientRect();
      return {
        documentOverflow: document.documentElement.scrollWidth > window.innerWidth,
        selectWidth: rect?.width ?? 0,
        selectLeft: rect?.left ?? 0,
        selectRight: rect?.right ?? 0,
        titleOverflow: Boolean(title && title.scrollWidth > title.clientWidth),
      };
    });
    expect(layout.documentOverflow).toBe(false);
    expect(layout.titleOverflow).toBe(false);
    expect(layout.selectWidth).toBeGreaterThanOrEqual(width === 320 ? 210 : 280);
    expect(layout.selectLeft).toBeGreaterThanOrEqual(0);
    expect(layout.selectRight).toBeLessThanOrEqual(width);
  }
});

test("unbroken technical record titles wrap within the footer at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/practice-fixture.html?mode=unbroken-title");
  const title = page.getByRole("heading", { name: /^ROS2_DistributedDiscovery/, level: 3 });
  await expect(title).toBeVisible();
  const layout = await title.evaluate((element) => ({
    overflow: element.scrollWidth > element.clientWidth,
    pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
  }));
  expect(layout).toEqual({ overflow: false, pageOverflow: false });
  const remove = page.getByRole("button", { name: "删除这组练习", exact: true });
  await expect(remove).toBeVisible();
  await remove.scrollIntoViewIfNeeded();
  const bounds = await remove.boundingBox();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
});

for (const width of [1440, 390, 320]) {
  test(`creating the next set keeps one clear focus at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/practice-fixture.html?mode=result");
    await expect(page.getByRole("heading", { name: "练习回顾" })).toBeVisible();
    await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
    await expect(page.getByRole("button", { name: "换题练习", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "换一组题", exact: true }).click();
    await expect(page.getByRole("heading", { name: "创建新练习" })).toBeVisible();
    await expect(page.getByRole("region", { name: "评阅结果" })).toHaveCount(0);
    const returnPractice = page.getByRole("button", { name: "返回练习回顾", exact: true });
    await expect(returnPractice).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("region", { name: "出题设置" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/practice-next-set-${width}.png`), fullPage: true, animations: "disabled" });
    await returnPractice.click();
    await expect(page.getByRole("heading", { name: "练习回顾" })).toBeVisible();
    await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) {
  test(`keyboard next-set navigation preserves open feedback and restores focus at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/practice-fixture.html?mode=result");
    const firstQuestion = page.getByRole("article", { name: "第 1 题反馈 · 简答题", exact: true });
    const reference = firstQuestion.getByRole("button", { name: "参考回答", exact: true });
    await reference.click();
    await expect(reference).toHaveAttribute("aria-expanded", "true");
    const nextSet = page.getByRole("button", { name: "换一组题", exact: true });
    await nextSet.focus();
    await page.keyboard.press("Enter");
    const settings = page.getByRole("region", { name: "出题设置", exact: true });
    await expect(settings).toBeFocused();
    await expect(settings).toBeInViewport();
    await expect(firstQuestion).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("combobox", { name: "难度", exact: true })).toBeFocused();
    const back = page.getByRole("button", { name: "返回练习回顾", exact: true });
    await back.focus();
    await page.keyboard.press("Enter");
    await expect(nextSet).toBeFocused();
    await expect(nextSet).toBeInViewport();
    await expect(reference).toHaveAttribute("aria-expanded", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

test("selecting a record from setup opens that record and preserves its separate answer draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=records");
  await page.getByRole("button", { name: "换一组题", exact: true }).click();
  await expectPracticeRecords(page);
  await page.getByRole("combobox", { name: "选择练习记录", exact: true }).selectOption("set-2");
  await expect(page.getByRole("region", { name: "出题设置", exact: true })).toHaveCount(0);
  await expect(page.getByText("传感器数据允许丢帧时，该如何选择 QoS？", { exact: true })).toBeVisible();
  const answer = page.getByRole("textbox", { name: "第 1 题的回答", exact: true });
  await answer.fill("允许丢帧时使用 best effort，避免旧帧积压。");
  await page.getByRole("button", { name: "换题练习", exact: true }).click();
  await page.getByRole("button", { name: "返回当前练习", exact: true }).click();
  await expect(answer).toHaveValue("允许丢帧时使用 best effort，避免旧帧积压。");
  await expectPracticeRecords(page);
  await page.getByRole("combobox", { name: "选择练习记录", exact: true }).selectOption("set-1");
  await expect(page.getByRole("heading", { name: "练习回顾", exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "选择练习记录", exact: true }).selectOption("set-2");
  await expect(answer).toHaveValue("允许丢帧时使用 best effort，避免旧帧积压。");
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
});

test("answering and source navigation stay usable without paid calls", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("/practice-fixture.html?mode=result");
  await page.getByRole("button", { name: "回看出处 · 2:22" }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "已定位原文 142 秒" })).toBeVisible();
  await page.getByRole("button", { name: "再答一次" }).click();
  const answer = page.getByRole("textbox", { name: "第 1 题的回答" });
  await answer.fill("DDS 负责分布式发现，节点不再依赖单一的 Master。");
  await expect(page.getByText("已作答 1 / 3 题")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "已定位原文" })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-answer-1024.png"), fullPage: true });
});

test("history changes reset the feedback filter and empty categories explain how to restore questions", async ({ page }) => {
  await page.goto("/practice-fixture.html?mode=history");
  await page.getByRole("button", { name: "本次要点完整 1 保留已经讲清的思路与依据" }).click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expectPracticeRecords(page);
  await page.getByRole("button", { name: "作答记录 · 2" }).click();
  await page.getByRole("combobox", { name: "选择作答记录", exact: true }).selectOption("attempt-2");
  await expect(page.getByRole("article")).toHaveCount(3);
  const emptyCategory = page.getByRole("button", { name: "本次要点完整 0 保留已经讲清的思路与依据" });
  await expect(emptyCategory).toHaveAttribute("aria-pressed", "false");
  await emptyCategory.click();
  await expect(page.getByRole("status").filter({ hasText: "这一分类暂无题目" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.getByRole("button", { name: "显示全部", exact: true }).click();
  await expect(page.getByRole("article")).toHaveCount(3);
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
});

test("keyboard question navigation focuses the answer and exposes its completion status", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=answer");
  const navigation = page.getByRole("button", { name: "跳到第 2 题", exact: true });
  await expect(navigation).toHaveAccessibleDescription("未作答");
  await navigation.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article", { name: "第 2 题 · 简答题", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  const answer = page.getByRole("textbox", { name: "第 2 题的回答", exact: true });
  await expect(answer).toBeFocused();
  await page.keyboard.type("键盘可以直接继续作答");
  await expect(navigation).toHaveAccessibleDescription("已作答");
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
});

test("ten question navigation wraps without clipping keyboard targets on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=many-answer");
  const navigation = page.getByRole("navigation", { name: "题号导航", exact: true });
  await expect(navigation.getByRole("button")).toHaveCount(10);
  const targets = await navigation.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    return { top: box.top, left: box.left, right: box.right, height: box.height };
  }));
  expect(new Set(targets.map((target) => Math.round(target.top))).size).toBeGreaterThan(1);
  for (const target of targets) {
    expect(target.left).toBeGreaterThanOrEqual(0);
    expect(target.right).toBeLessThanOrEqual(390);
    expect(target.height).toBeGreaterThanOrEqual(40);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const last = page.getByRole("button", { name: "跳到第 10 题", exact: true });
  await last.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("article", { name: "第 10 题 · 简答题", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  const answer = page.getByRole("textbox", { name: "第 10 题的回答", exact: true });
  await expect(answer).toBeFocused();
  await answer.fill("键盘作答不会被题号导航遮住。");
  await expect(last).toHaveAccessibleDescription("已作答");
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
});

test("refined feedback reads in one column before and after opening its reference", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/practice-fixture.html?mode=result");
  const question = page.getByRole("article", { name: "第 1 题反馈 · 简答题", exact: true });
  const answer = question.getByText("你的回答", { exact: true }).locator("..");
  const reference = question.getByRole("button", { name: "参考回答", exact: true }).locator("..");
  const answerBox = await answer.boundingBox();
  const referenceBox = await reference.boundingBox();
  expect(referenceBox.y).toBeGreaterThan(answerBox.y + answerBox.height);
  expect(Math.abs(referenceBox.x - answerBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(referenceBox.width - answerBox.width)).toBeLessThanOrEqual(1);
  await question.getByRole("button", { name: "参考回答", exact: true }).click();
  await expect(question.getByText("ROS 2 借助 DDS 的分布式发现", { exact: false })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/refinement-feedback-1440.png"), fullPage: true, animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await question.getByRole("button", { name: "查看出处 · 1 处", exact: true }).click();
  const source = question.getByRole("list", { name: "引用片段", exact: true });
  await expect(source).toBeVisible();
  expect(await source.locator(".practice-source-time").evaluate((label) => parseFloat(getComputedStyle(label).fontSize))).toBeGreaterThanOrEqual(12);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/refinement-feedback-390.png"), fullPage: true, animations: "disabled" });
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
});

test.describe("submission times in a local browser timezone", () => {
  test.use({ timezoneId: "Asia/Shanghai" });
  test("renders trusted task allocation time locally and labels old API time as unverified", async ({ page }) => {
    await page.goto("/practice-fixture.html?mode=time");
    await expectPracticeRecords(page);
    await page.getByRole("button", { name: "作答记录 · 1" }).click();
    const history = page.getByRole("combobox", { name: "选择作答记录", exact: true });
    await expect(history.locator('option[value="attempt-1"]')).toHaveText("2026/11/20 11:04:05 · 24/30");
    await expect(history).toHaveAccessibleDescription("时间按服务器创建任务编号的时刻记录，以本机时区显示，并非评阅完成时间。");
    await page.goto("/practice-fixture.html?mode=result");
    await expectPracticeRecords(page);
    await page.getByRole("button", { name: "作答记录 · 1" }).click();
    await expect(history.locator('option[value="attempt-1"]')).toHaveText("作答 1 · 时间待核验 · 24/30");
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
});

for (const width of [390, 1024]) {
  test(`viewport controls unobstructed ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/practice-fixture.html?mode=answer");
    await expect(page.getByRole("textbox", { name: "第 1 题的回答" })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/practice-answer-top-${width}.png`) });
    await page.getByRole("textbox", { name: "第 1 题的回答" }).fill("这是独立的无网络验收作答。");
    const submit = page.getByRole("button", { name: "提交并查看反馈" });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeVisible();
    const unobstructed = await submit.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    expect(unobstructed).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/practice-answer-submit-${width}.png`) });
  });
}

test("mixed choices support native keyboard navigation, draft reload and canonical submission", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=mixed-result");
  await page.getByRole("button", { name: "再答一次", exact: true }).click();
  const single = page.getByRole("group", { name: "第 1 题的回答（单选题）", exact: true });
  const multiple = page.getByRole("group", { name: "第 3 题的回答（多选题）", exact: true });
  const firstRadio = single.getByRole("radio", { name: "A. 依赖唯一的中心 Master", exact: true });
  await firstRadio.focus();
  await page.keyboard.press("Space");
  await expect(firstRadio).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(single.getByRole("radio", { name: "B. 使用 DDS 分布式发现节点", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "清除第 1 题的选择", exact: true }).click();
  await expect(single.locator("input:checked")).toHaveCount(0);
  await single.getByRole("radio", { name: "B. 使用 DDS 分布式发现节点", exact: true }).check();
  const lastOption = multiple.getByRole("checkbox", { name: "C. 同一节点可以发布并订阅消息", exact: true });
  await lastOption.focus();
  await page.keyboard.press("Space");
  await expect(lastOption).toBeChecked();
  await multiple.getByRole("checkbox", { name: "A. 依赖唯一的中心 Master", exact: true }).check();
  await page.getByRole("textbox", { name: "第 2 题的回答", exact: true }).fill("我的混合练习草稿");
  await expect(page.getByText("已作答 3 / 3 题", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "选项反馈", exact: true })).toHaveCount(0);
  await expectPracticeRecords(page);
  await page.getByRole("button", { name: "作答记录 · 1" }).click();
  await page.getByRole("combobox", { name: "选择作答记录", exact: true }).selectOption("attempt-1");
  await expect(page.getByRole("region", { name: "评阅结果", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "继续草稿", exact: true }).click();
  await page.reload();
  await expect(single.getByRole("radio", { name: "B. 使用 DDS 分布式发现节点", exact: true })).toBeChecked();
  await expect(lastOption).toBeChecked();
  await expect(multiple.getByRole("checkbox", { name: "A. 依赖唯一的中心 Master", exact: true })).toBeChecked();
  await expect(page.getByRole("textbox", { name: "第 2 题的回答", exact: true })).toHaveValue("我的混合练习草稿");
  await expect(page.getByText(/多选必须全部选对/)).toBeVisible();
  await single.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-mixed-answer-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.practiceFixture.submissions.length)).toBe(1);
  expect(await page.evaluate(() => window.practiceFixture.submissions[0].answers)).toEqual([
    { question_id: "question-1", answer: "B" }, { question_id: "question-2", answer: "我的混合练习草稿" }, { question_id: "question-3", answer: "A,C" },
  ]);
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length)).toBe(0);
});

test("mixed historical feedback lists selected, wrong and omitted options with source navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=mixed-result");
  const feedback = page.getByRole("region", { name: "选项反馈", exact: true }).nth(1);
  await expect(feedback.getByText("选对", { exact: true })).toBeVisible();
  await expect(feedback.getByText("选错", { exact: true })).toBeVisible();
  await expect(feedback.getByText("漏选", { exact: true })).toBeVisible();
  await expect(feedback.getByText(/正确选项：B、C/)).toBeVisible();
  await feedback.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-mixed-feedback-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "回看出处 · 2:22", exact: true }).last().click();
  await expect(page.getByRole("status").filter({ hasText: "已定位原文 142 秒" })).toBeVisible();
  expect(await page.evaluate(() => window.practiceFixture.submissions.length)).toBe(0);
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length)).toBe(0);
});

test("mixed stale and per-question review feedback uses neutral badges", async ({ page }) => {
  await page.goto("/practice-fixture.html?mode=mixed-stale");
  await expect(page.getByRole("region", { name: "选项反馈", exact: true })).toHaveCount(2);
  await expect(page.getByRole("region", { name: "选项反馈", exact: true }).getByText(/正确选项/)).toHaveCount(0);
  for (const label of ["选对", "选错", "漏选"]) await expect(page.getByText(label, { exact: true })).toHaveCount(0);
  await page.goto("/practice-fixture.html?mode=mixed-review");
  const feedback = page.getByRole("region", { name: "选项反馈", exact: true });
  await expect(feedback.first().getByText(/正确选项：B/)).toBeVisible();
  await expect(feedback.nth(1).getByText(/判定待复核/)).toBeVisible();
  await expect(feedback.nth(1).getByText("选错", { exact: true })).toHaveCount(0);
});

test("mixed generation settings explain the type plan and never silently remove the last type", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/practice-fixture.html?mode=mixed-empty");
  await page.getByRole("button", { name: "出题与评分说明", exact: true }).click();
  await expect(page.getByText(/2 道单选题 · 2 道简答题 · 1 道多选题/)).toBeVisible();
  await page.getByRole("checkbox", { name: "简答题", exact: true }).uncheck();
  await page.getByRole("checkbox", { name: "多选题", exact: true }).uncheck();
  await expect(page.getByRole("checkbox", { name: "单选题", exact: true })).toBeDisabled();
  await expect(page.getByText(/选择题生成后会校验答案与出处/)).toBeVisible();
  expect(await page.evaluate(() => window.practiceFixture.generationRequests.length)).toBe(0);
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.practiceFixture.generationRequests.length)).toBe(1);
  expect(await page.evaluate(() => window.practiceFixture.generationRequests[0].question_types)).toEqual(["single_choice"]);
});

test("dark compact view and stale-source warning remain readable", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto("/practice-fixture.html?mode=stale&dark=1");
  await page.getByRole("button", { name: "课程内容已更新", exact: true }).click();
  await expect(page.getByText(/这份练习使用的课程内容已更新/)).toBeVisible();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-dark-700.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

for (const width of [390, 1440]) {
  test(`failed 0-question practice set renders clear recovery without 0/0 progress at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/practice-fixture.html?mode=failed");
    await expect(page.getByRole("heading", { name: "出题未完成", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "练习导航", exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("选择题独立复核未通过");
    await expect(page.getByRole("heading", { name: "这组练习未能成功生成题目", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: "调整设置并重新出题", exact: true }).click();
    await expect(page.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "选择练习记录", exact: true }).selectOption("set-2");
    await expect(page.getByRole("heading", { name: "试着讲清楚", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "第 1 题的回答", exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.practiceFixture.generationRequests.length + window.practiceFixture.submissions.length)).toBe(0);
  });
}

for (const scenario of [
  { mode: "first-failed", statusKind: "alert", message: "模型校验未通过，未保存题目", count: "7" },
  { mode: "first-cancelled", statusKind: "status", message: "这次出题已取消", count: "6" },
]) {
  test(`first-time ${scenario.mode} generation clears pending lock, preserves settings, and retries cleanly`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(`/practice-fixture.html?mode=${scenario.mode}`);
    const settings = page.getByRole("region", { name: "出题设置", exact: true });
    await expect(settings).toBeVisible();
    await settings.getByRole("combobox", { name: "题数", exact: true }).selectOption(scenario.count);
    const generate = settings.getByRole("button", { name: "生成练习题", exact: true });
    await generate.click();

    if (scenario.statusKind === "alert") {
      await expect(page.getByRole("alert")).toContainText(scenario.message);
    } else {
      await expect(page.getByRole("status").filter({ hasText: scenario.message })).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
    await expect(page.getByRole("status", { name: "恢复已提交结果", exact: true })).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(settings.getByRole("combobox", { name: "题数", exact: true })).toHaveValue(scenario.count);
    await expect(generate).toBeEnabled();
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("vsummary.practice.pending")))).toEqual([]);

    await generate.click();
    await expect(page.getByRole("heading", { name: "试着讲清楚", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "第 1 题的回答", exact: true })).toBeVisible();
    await expect(page.getByText("为什么 ROS 2 不再依赖中心化的 Master？这会怎样改变节点之间的通信？", { exact: true })).toBeVisible();
    const requests = await page.evaluate(() => window.practiceFixture.generationRequests);
    expect(requests).toHaveLength(2);
    expect(requests[0].request_id).not.toBe(requests[1].request_id);
    expect(requests[1].question_count).toBe(Number(scenario.count));
    expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("vsummary.practice.pending")))).toEqual([]);
  });
}

test("cancelled generation with no persisted set does not mis-select an older set and retries into the new set", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto("/practice-fixture.html?mode=cancelled-with-older");
  await expect(page.getByText("传感器数据允许丢帧时，该如何选择 QoS？", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "换题练习", exact: true }).click();
  const settings = page.getByRole("region", { name: "出题设置", exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole("combobox", { name: "题数", exact: true }).selectOption("6");
  const generate = settings.getByRole("button", { name: "生成一组新题", exact: true });
  await generate.click();

  await expect(page.getByRole("status").filter({ hasText: "这次出题已取消" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("status", { name: "恢复已提交结果", exact: true })).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(settings.getByRole("combobox", { name: "题数", exact: true })).toHaveValue("6");
  await expect(page.getByRole("combobox", { name: "选择练习记录", exact: true })).toHaveValue("set-2");
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("vsummary.practice.pending")))).toEqual([]);

  await generate.click();
  await expect(page.getByRole("heading", { name: "试着讲清楚", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "选择练习记录", exact: true })).toHaveValue("set-1");
  await expect(page.getByText("为什么 ROS 2 不再依赖中心化的 Master？这会怎样改变节点之间的通信？", { exact: true })).toBeVisible();
  const requests = await page.evaluate(() => window.practiceFixture.generationRequests);
  expect(requests).toHaveLength(2);
  expect(requests[0].request_id).not.toBe(requests[1].request_id);
  expect(requests[1].question_count).toBe(6);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("vsummary.practice.pending")))).toEqual([]);
});

for (const width of [390, 1024]) {
  test(`storage placement and explicit cleanup preview ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 });
    await page.goto("/storage-fixture.html");
    await expect(page.getByRole("heading", { name: "存储与缓存" })).toBeVisible();
    await expect(page.getByText("应用程序与依赖", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: "预览可清理文件" }).click();
    await expect(page.getByRole("button", { name: "确认清理" })).toBeDisabled();
    await page.getByText("查看完整清单", { exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/storage-${width}.png`), fullPage: true });
  });
}
