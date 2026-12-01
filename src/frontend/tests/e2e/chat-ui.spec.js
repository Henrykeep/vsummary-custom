import { test, expect } from "@playwright/test";

async function openFixture(page, mode, width, { layout = "panel", dark = false } = {}) {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
  const issues = [];
  page.on("pageerror", (error) => issues.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://127.0.0.1:4174" || url.pathname.startsWith("/api/")) {
      issues.push(`Unexpected fixture request: ${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(`/chat-fixture.html?mode=${mode}&layout=${layout}${dark ? "&dark" : ""}`);
  await page.getByRole("textbox", { name: "对话消息" }).waitFor();
  return { issues, panel: page.locator("main .workspace-chat-panel") };
}

async function expectNoOverflow(page, panel) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
}

async function actionable(button, { minHeight = 40 } = {}) {
  await expect(button).toBeVisible();
  expect(await button.evaluate((element, height) => {
    const rect = element.getBoundingClientRect();
    return rect.height >= height && rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
      && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }, minHeight)).toBe(true);
}

for (const width of [1440, 390, 320]) {
  test(`chat empty state keeps session identity, draft and direct send visible ${width}`, async ({ page }, testInfo) => {
    const { issues, panel } = await openFixture(page, "empty", width);
    const trigger = panel.getByRole("button", { name: "展开对话管理", exact: true });
    await expect(trigger).toContainText("节点发现与通信条件的课堂讨论");
    await actionable(trigger);
    await actionable(panel.getByRole("button", { name: "新建话题", exact: true }));
    await expect(panel.getByRole("heading", { name: "向课程提问" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`chat-empty-${width}.png`) });
    await panel.getByRole("button", { name: "给我总结一下这个视频的核心结论", exact: true }).click();
    const input = panel.getByRole("textbox", { name: "对话消息" });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("给我总结一下这个视频的核心结论");
    await input.fill("未发送草稿\n保留段落");
    await trigger.click();
    const menu = page.getByRole("menu", { name: "对话管理", exact: true });
    await expect(menu.getByRole("menuitemradio")).toHaveCount(18);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await expect(menu.getByRole("menuitemradio").last()).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath(`chat-sessions-${width}.png`) });
    await page.keyboard.press("Enter");
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText("分布式发现、服务质量策略与可靠性测试的长篇讨论记录");
    await expect(input).toHaveValue("未发送草稿\n保留段落");
    await input.focus();
    await page.keyboard.press("Shift+Enter");
    expect(await page.evaluate(() => window.chatFixture.submissions)).toEqual([]);
    await page.keyboard.press("Tab");
    const send = panel.getByRole("button", { name: "发送消息", exact: true });
    await expect(send).toBeFocused();
    await expect(send).toHaveText("发送");
    await actionable(send);
    expect(await send.evaluate((element) => element.getBoundingClientRect().height)).toBe(40);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.chatFixture.submissions)).toEqual(["未发送草稿\n保留段落"]);
    await expect(input).toHaveValue("");
    await expectNoOverflow(page, panel);
    expect(issues).toEqual([]);
  });

  test(`chat long replies expose full-width text, navigation and citations ${width}`, async ({ page }, testInfo) => {
    const { issues, panel } = await openFixture(page, "long", width);
    const answer = panel.locator('[data-chat-message-id="answer-9"]');
    await expect(answer.getByRole("heading", { name: "发现与传输的区别" })).toBeVisible();
    await answer.scrollIntoViewIfNeeded();
    const bounds = await answer.boundingBox();
    const body = await answer.locator(".markdown-body").first().boundingBox();
    expect(Math.abs(body.x - bounds.x)).toBeLessThan(1);
    const copy = answer.getByRole("button", { name: "复制", exact: true });
    await actionable(copy);
    const nav = panel.getByRole("navigation", { name: "对话快速跳转（使用上下方向键切换）", exact: true });
    if (width < 860) {
      const navBounds = await nav.boundingBox();
      const historyBounds = await panel.locator("[data-chat-history]").boundingBox();
      expect(navBounds.y + navBounds.height).toBeLessThanOrEqual(historyBounds.y + 1);
    }
    await page.screenshot({ path: testInfo.outputPath(`chat-long-${width}.png`) });
    const jump = nav.getByRole("button").first();
    await jump.focus();
    await page.keyboard.press("End");
    await expect(nav.getByRole("button").last()).toBeFocused();
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("button", { name: "回到最新", exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "回到最新", exact: true }).click();
    await answer.locator(".citation-marker").first().click();
    expect(await page.evaluate(() => window.chatFixture.references.length)).toBe(1);
    await expectNoOverflow(page, panel);
    expect(issues).toEqual([]);
  });
}

test("chat streaming and recovery keep accurate status and usable controls in a narrow pane", async ({ page }, testInfo) => {
  const { issues, panel } = await openFixture(page, "streaming", 1440, { layout: "split" });
  await expect(panel.getByRole("status").filter({ hasText: "正在回答…" })).toHaveText("正在回答…");
  await expect(panel.getByText("正在思考…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.chatFixture.appendStream());
  await expect(panel.locator('[data-chat-message-id="answer-0"]')).toContainText("继续核对主题");
  await expect(panel.getByRole("textbox", { name: "对话消息" })).toBeDisabled();
  const stop = panel.getByRole("button", { name: "中断对话", exact: true });
  await expect(stop).toHaveText("停止");
  await actionable(stop);
  expect(await stop.evaluate((element) => element.getBoundingClientRect().height)).toBe(40);
  await page.screenshot({ path: testInfo.outputPath("chat-streaming-split-1440.png") });
  await stop.click();
  expect(await page.evaluate(() => window.chatFixture.cancel)).toBe(1);
  await expect(panel.getByRole("textbox", { name: "对话消息" })).toBeEnabled();
  await expectNoOverflow(page, panel);
  expect(issues).toEqual([]);
});

test("chat wait and history recovery stay explicit without inventing a streaming answer", async ({ page }, testInfo) => {
  let fixture = await openFixture(page, "waiting", 390);
  await expect(fixture.panel.getByRole("status").filter({ hasText: "正在思考…" })).toHaveText("正在思考…");
  await expect(fixture.panel.getByText("正在回答…", { exact: true })).toHaveCount(0);
  await actionable(fixture.panel.getByRole("button", { name: "中断对话", exact: true }));
  await page.screenshot({ path: testInfo.outputPath("chat-waiting-390.png") });
  expect(fixture.issues).toEqual([]);
  fixture = await openFixture(page, "recovering", 390);
  await expect(fixture.panel.getByRole("status").filter({ hasText: "正在读取对话记录…" })).toHaveText("正在读取对话记录…");
  await expect(fixture.panel.getByRole("heading", { name: "向课程提问" })).toHaveCount(0);
  await expect(fixture.panel.getByRole("textbox", { name: "对话消息" })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("chat-recovery-390.png") });
  expect(fixture.issues).toEqual([]);
});

test("chat errors preserve draft and show direct retry actions on a small screen", async ({ page }, testInfo) => {
  const { issues, panel } = await openFixture(page, "errors", 320, { dark: true });
  const input = panel.getByRole("textbox", { name: "对话消息" });
  await expect(input).toHaveValue("尚未发送的笔记问题");
  for (const name of ["重试会话同步", "重新读取历史"]) await actionable(panel.getByRole("button", { name, exact: true }));
  await page.screenshot({ path: testInfo.outputPath("chat-errors-dark-320.png") });
  await panel.getByRole("button", { name: "重试会话同步", exact: true }).click();
  await panel.getByRole("button", { name: "重新读取历史", exact: true }).click();
  await expect(input).toHaveValue("尚未发送的笔记问题");
  expect(await page.evaluate(() => window.chatFixture.retries)).toEqual(["directory", "recovery"]);
  expect(await page.evaluate(() => window.chatFixture.submissions)).toEqual([]);
  await expectNoOverflow(page, panel);
  expect(issues).toEqual([]);
});

for (const width of [1440, 390, 320]) {
  test(`chat drawer jumps only its own history when the same conversation is already open ${width}`, async ({ page }, testInfo) => {
    const { issues, panel } = await openFixture(page, "long", width);
    const input = panel.getByRole("textbox", { name: "对话消息" });
    await input.fill("两处共享的未发送草稿");
    const mainHistory = panel.locator("[data-chat-history]");
    await panel.locator('[data-chat-message-id="answer-9"]').waitFor();
    const open = page.getByRole("button", { name: "打开对话抽屉", exact: true });
    await open.click();
    const drawer = page.getByRole("dialog", { name: "分析助手", exact: true });
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#workspace-chat-drawer")).transform === "none");
    const history = drawer.locator("[data-chat-history]");
    const sessionBounds = await drawer.locator(".workspace-chat-session-bar").boundingBox();
    const navigationBounds = await drawer.locator(".workspace-chat-jump-nav").boundingBox();
    const historyBounds = await history.boundingBox();
    expect(navigationBounds.y).toBeGreaterThanOrEqual(sessionBounds.y + sessionBounds.height - 1);
    expect(navigationBounds.y + navigationBounds.height).toBeLessThanOrEqual(historyBounds.y + 1);
    expect(await drawer.locator(".workspace-chat-jump-nav").evaluate(element => ({
      position: getComputedStyle(element).position, transform: getComputedStyle(element).transform,
    }))).toEqual({ position: "relative", transform: "none" });
    await drawer.locator('[data-chat-message-id="answer-9"]').waitFor();
    await expect.poll(() => history.evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
    const mainScroll = await mainHistory.evaluate(element => element.scrollTop);
    const firstJump = drawer.locator("[data-conversation-jump-item]").first();
    expect(await firstJump.evaluate(element => element.closest(".workspace-chat-panel").contains(document.getElementById(element.getAttribute("aria-controls"))))).toBe(true);
    expect(await page.locator("[data-chat-message-id]").evaluateAll(elements => new Set(elements.map(element => element.id)).size === elements.length)).toBe(true);
    await firstJump.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => history.evaluate(element => {
      const target = element.querySelector('[data-chat-message-id="question-0"]');
      return Math.abs(target.getBoundingClientRect().top - element.getBoundingClientRect().top);
    })).toBeLessThan(2);
    expect(await mainHistory.evaluate(element => element.scrollTop)).toBe(mainScroll);
    await expect(firstJump).toBeFocused();
    await expect(drawer.getByRole("textbox", { name: "对话消息" })).toHaveValue("两处共享的未发送草稿");
    await page.screenshot({ path: testInfo.outputPath(`chat-drawer-own-jump-${width}.png`) });
    await drawer.getByRole("button", { name: "回到最新", exact: true }).click();
    await expect.poll(() => history.evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
    expect(await mainHistory.evaluate(element => element.scrollTop)).toBe(mainScroll);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(open).toBeFocused();
    const mainJump = panel.locator("[data-conversation-jump-item]").first();
    await mainJump.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => mainHistory.evaluate(element => {
      const target = element.querySelector('[data-chat-message-id="question-0"]');
      return Math.abs(target.getBoundingClientRect().top - element.getBoundingClientRect().top);
    })).toBeLessThan(2);
    await expect(input).toHaveValue("两处共享的未发送草稿");
    expect(await page.evaluate(() => window.chatFixture.submissions)).toEqual([]);
    await expectNoOverflow(page, panel);
    expect(issues).toEqual([]);
  });

  test(`chat drawer preserves inner menu Escape and restores original focus ${width}`, async ({ page }, testInfo) => {
    const { issues } = await openFixture(page, "empty", width);
    const open = page.getByRole("button", { name: "打开对话抽屉", exact: true });
    await open.click();
    const drawer = page.getByRole("dialog", { name: "分析助手", exact: true });
    await expect(drawer).toContainText("第一课：节点发现与数据传输的适用边界");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#workspace-chat-drawer")).transform === "none");
    const close = drawer.getByRole("button", { name: "关闭对话", exact: true });
    await actionable(close);
    const sessions = drawer.getByRole("button", { name: "展开对话管理", exact: true });
    await sessions.click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "对话管理" })).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(sessions).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath(`chat-drawer-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(open).toBeFocused();
    expect(issues).toEqual([]);
  });
}
