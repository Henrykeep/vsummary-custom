import { test, expect } from "@playwright/test";
import path from "node:path";

const FIXTURE_ORIGIN = "http://127.0.0.1:4176";
const SCREENSHOT_RUN = process.env.RETENTION_SCREENSHOT_RUN ?? "r3";
if (!/^(?:r|edge-r)\d+$/.test(SCREENSHOT_RUN) || SCREENSHOT_RUN.trim() !== SCREENSHOT_RUN) {
  throw new Error("RETENTION_SCREENSHOT_RUN 只能使用 r 加数字或 edge-r 加数字，不允许路径分隔符。");
}
const SCREENSHOT_ROOT = path.join(path.resolve("D:/event/vsummary/.cache/ui-ref/cookie-retention-20261122/browser"), SCREENSHOT_RUN);
const audits = new WeakMap();
const PRIMARY_LABELS = ["先核对需要复核的题目", "换个情景再解释", "安排下次练习", "再答一次"];

test.use({ timezoneId: "Asia/Shanghai" });

function staticFixtureResource(url) {
  return url.origin === FIXTURE_ORIGIN && !/^\/(?:api|mcp)(?:\/|$)/.test(url.pathname)
    && (url.pathname === "/retention-fixture.html" || url.pathname === "/@vite/client"
      || url.pathname === "/@react-refresh" || url.pathname.startsWith("/@id/")
      || /\.(?:[cm]?[jt]sx?|css|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf|map)$/.test(url.pathname));
}

test.beforeEach(async ({ page, context }) => {
  const audit = { denied: [], errors: [] };
  audits.set(page, audit);
  page.on("pageerror", (error) => audit.errors.push(error.message));
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "GET" && staticFixtureResource(new URL(request.url()))) {
      await route.continue();
      return;
    }
    audit.denied.push({ method: request.method(), url: request.url() });
    await route.abort("blockedbyclient");
  });
});

test.afterEach(async ({ page }) => {
  const audit = audits.get(page);
  expect(audit?.denied ?? [], "Only local fixture assets may use the network").toEqual([]);
  expect(audit?.errors ?? [], "The synthetic fixture must not leave unhandled browser errors").toEqual([]);
});

async function fixtureState(page) {
  return page.evaluate(() => window.__retentionFixture.state());
}

async function fixtureCalls(page, operation) {
  return page.evaluate((selected) => window.__retentionFixture.calls().filter((call) => !selected || call.operation === selected), operation);
}

async function callCount(page, operation) {
  return (await fixtureCalls(page, operation)).length;
}

async function command(page, name, args = {}) {
  return page.evaluate(({ commandName, commandArgs }) => window.__retentionFixture.command(commandName, commandArgs), {
    commandName: name, commandArgs: args,
  });
}

async function boot(page, scenario, viewport = { width: 390, height: 844 }) {
  await page.setViewportSize(viewport);
  await page.goto(`${FIXTURE_ORIGIN}/retention-fixture.html?scenario=${encodeURIComponent(scenario)}`);
  await expect.poll(() => page.evaluate(() => typeof window.__retentionFixture?.state)).toBe("function");
  if (scenario.startsWith("primary-")) {
    await expect(page.getByRole("region", { name: "按本次反馈选择下一步", exact: true })).toBeVisible();
  } else {
    await expect(queuePanel(page)).toBeVisible();
    await expect(queuePanel(page).getByRole("heading", { name: "复习怎么开始", exact: true })).toBeVisible();
    await expect(queuePanel(page).getByRole("button", { name: "如何使用", exact: true })).toBeVisible();
    await expect.poll(() => callCount(page, "loadReviewQueue")).toBeGreaterThan(0);
    await expect(queuePanel(page).getByRole("button", { name: "重新读取", exact: true })).toBeEnabled();
  }
  return fixtureState(page);
}

function queuePanel(page) {
  return page.getByRole("region", { name: "跨课程复习队列", exact: true });
}

function firstRow(page) {
  return queuePanel(page).getByRole("article").first();
}

async function openDisclosure(scope, label) {
  const trigger = scope.getByRole("button", { name: label, exact: true });
  if (await trigger.getAttribute("aria-expanded") !== "true") await trigger.click();
  const panel = scope.getByRole("region", { name: label, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

async function openRecall(row) {
  await openDisclosure(row, "不看解释，先回忆一次");
  const panel = row.getByRole("region", { name: "不看解释先回忆", exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

async function originalAnswer(panel) {
  return panel.getByRole("heading", { name: "安排时提交的原始回答", exact: true }).locator("..").locator("p").textContent();
}

async function assertNoAiOrSubmission(page) {
  for (const operation of ["generateVideoPractice", "generatePracticeVariants", "submitPracticeAttempt"]) {
    expect(await callCount(page, operation), operation).toBe(0);
  }
  expect((await fixtureState(page)).aiCalls).toBe(0);
}

async function assertNoReviewWrites(page) {
  for (const operation of ["addReviewItem", "scheduleReviewItem", "removeReviewItem"]) {
    expect(await callCount(page, operation), operation).toBe(0);
  }
}

async function assertNoExplanationReads(page) {
  expect(await callCount(page, "loadPracticeSet")).toBe(0);
  expect(await callCount(page, "loadPracticeAttempt")).toBe(0);
}

async function assertNoHorizontalOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  let message = `Horizontal layout dimensions: ${JSON.stringify(dimensions)}`;
  if (dimensions.document > dimensions.viewport || dimensions.body > dimensions.viewport) {
    const diagnostic = await page.evaluate(() => {
      const viewport = window.innerWidth;
      const visible = Array.from(document.body.querySelectorAll("*")).filter((element) => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return element.getClientRects().length > 0 && bounds.width > 0 && bounds.height > 0
          && style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse";
      });
      const describe = (element) => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { tag: element.tagName.toLowerCase(), id: element.id, className: element.getAttribute("class") ?? "",
          ariaLabel: element.getAttribute("aria-label"),
          text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
          left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, width: bounds.width, height: bounds.height,
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
          overflowX: style.overflowX, whiteSpace: style.whiteSpace, display: style.display,
          minWidth: style.minWidth, maxWidth: style.maxWidth, wordBreak: style.wordBreak, overflowWrap: style.overflowWrap };
      };
      const withAncestors = (element) => {
        const ancestors = [];
        let ancestor = element.parentElement;
        while (ancestor && ancestors.length < 6) {
          ancestors.push(describe(ancestor));
          ancestor = ancestor.parentElement;
        }
        return { ...describe(element), ancestors };
      };
      const outsideViewport = visible.filter((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.left < 0 || bounds.right > viewport;
      });
      const internalOverflow = visible.filter((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth);
      return { url: location.href, capturedAt: new Date().toISOString(), viewport, visibleElementCount: visible.length,
        document: describe(document.documentElement), body: describe(document.body),
        outsideViewport: outsideViewport.map(withAncestors), internalOverflow: internalOverflow.map(withAncestors) };
    });
    try {
      await test.info().attach("layout-overflow-full-page.png", {
        body: await page.screenshot({ fullPage: true, animations: "disabled", timeout: 5000 }), contentType: "image/png",
      });
    } catch (error) {
      diagnostic.screenshotError = error.message;
    }
    await test.info().attach("layout-overflow.json", {
      body: Buffer.from(JSON.stringify({ measuredDimensions: dimensions, ...diagnostic }, null, 2)), contentType: "application/json",
    });
    message = `Horizontal overflow ${JSON.stringify(dimensions)}; ${diagnostic.outsideViewport.length} visible elements cross the viewport and ${diagnostic.internalOverflow.length} have internal overflow. See layout-overflow.json and layout-overflow-full-page.png.`;
  }
  expect(dimensions.document, message).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.body, message).toBeLessThanOrEqual(dimensions.viewport);
}

async function screenshot(page, name) {
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body.scrollHeight));
  if (height <= 12000) {
    await page.screenshot({ path: path.join(SCREENSHOT_ROOT, `${name}.png`), fullPage: true, animations: "disabled" });
    return;
  }
  await page.screenshot({ path: path.join(SCREENSHOT_ROOT, `${name}.png`), fullPage: false, animations: "disabled" });
  const blocks = [
    { suffix: "feedback", locator: page.getByRole("heading", { name: "当时保存的反馈", exact: true }).locator("..") },
    { suffix: "reference", locator: page.getByRole("region", { name: "对照参考解释", exact: true }) },
    { suffix: "next-step", locator: page.getByRole("region", { name: "按本次反馈选择下一步", exact: true }) },
  ];
  try {
    for (const block of blocks) {
      const count = await block.locator.count();
      for (let index = 0; index < count; index += 1) {
        const target = block.locator.nth(index);
        if (!await target.isVisible()) continue;
        const suffix = `${block.suffix}${count > 1 ? `-${index + 1}` : ""}`;
        await target.screenshot({ path: path.join(SCREENSHOT_ROOT, `${name}-${suffix}.png`), animations: "disabled" });
      }
    }
    await page.evaluate(() => window.scrollTo({
      top: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight), left: 0, behavior: "instant",
    }));
    await page.screenshot({ path: path.join(SCREENSHOT_ROOT, `${name}-bottom.png`), fullPage: false, animations: "disabled" });
  } finally {
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
  }
}

async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function refreshQueue(page) {
  const before = await callCount(page, "loadReviewQueue");
  const refresh = queuePanel(page).getByRole("button", { name: "重新读取", exact: true });
  await refresh.click();
  await expect.poll(() => callCount(page, "loadReviewQueue")).toBe(before + 1);
  await expect(refresh).toBeEnabled();
}

async function waitForBindingRow(page, state) {
  await expect(firstRow(page)).toHaveAccessibleName(new RegExp(`账号 ${state.owner} · API ${state.api}`));
  await expect(queuePanel(page).getByRole("button", { name: "重新读取", exact: true })).toBeEnabled();
}

for (const layout of [
  { width: 320, height: 780, theme: "light" },
  { width: 390, height: 844, theme: "light" },
  { width: 1440, height: 1100, theme: "light" },
  { width: 390, height: 844, theme: "dark" },
]) {
  test(`saved recall renders long answers, code and math at ${layout.width} ${layout.theme}`, async ({ page }) => {
    const state = await boot(page, "recall", { width: layout.width, height: layout.height });
    await command(page, "theme", { value: layout.theme });
    const panel = await openRecall(firstRow(page));
    await panel.getByRole("textbox", { name: "本次回忆的回答", exact: true }).fill("我先独立解释，再与保存的记录逐项核对。");
    await panel.getByRole("button", { name: "写好了，查看保存的解释", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "安排时提交的原始回答", exact: true })).toBeVisible();
    expect(await originalAnswer(panel)).toBe(state.originalAnswer);
    expect(state.originalAnswer.length).toBeGreaterThan(10000);
    await openDisclosure(panel, "对照参考解释");
    await expect(panel.locator("pre code").first()).toBeVisible();
    await expect(panel.locator(".katex").first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await screenshot(page, `retention-recall-${layout.width}-${layout.theme}`);
    await assertNoReviewWrites(page);
    await assertNoAiOrSubmission(page);
  });
}

test("recall reads nothing before an explicit answer and preserves drafts, focus and cached comparison", async ({ page }) => {
  const state = await boot(page, "recall");
  const row = firstRow(page);
  const trigger = row.getByRole("button", { name: "不看解释，先回忆一次", exact: true });
  await expect(row.getByRole("region", { name: "不看解释先回忆", exact: true })).toHaveCount(0);
  await assertNoExplanationReads(page);
  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = row.getByRole("region", { name: "不看解释先回忆", exact: true });
  const answer = panel.getByRole("textbox", { name: "本次回忆的回答", exact: true });
  const reveal = panel.getByRole("button", { name: "写好了，查看保存的解释", exact: true });
  await expect(reveal).toBeDisabled();
  await reveal.evaluate((button) => button.click());
  await answer.fill("   ");
  await expect(reveal).toBeDisabled();
  await assertNoExplanationReads(page);
  const draft = "我自己的回忆草稿，不替代安排时提交的原回答。";
  await answer.fill(draft);
  await answer.focus();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  await expect(panel).not.toBeVisible();
  await assertNoExplanationReads(page);
  await page.keyboard.press("Enter");
  await expect(answer).toHaveValue(draft);
  await reveal.click();
  await expect(panel.getByRole("heading", { name: "安排时提交的原始回答", exact: true })).toBeVisible();
  const item = state.items[0];
  const setReads = await fixtureCalls(page, "loadPracticeSet");
  const attemptReads = await fixtureCalls(page, "loadPracticeAttempt");
  expect(setReads).toHaveLength(1);
  expect(attemptReads).toHaveLength(1);
  expect(setReads[0].args).toEqual([item.series_id, item.video_id, item.set_id]);
  expect(attemptReads[0].args).toEqual([item.series_id, item.video_id, item.set_id, item.origin_attempt_id]);
  expect(await originalAnswer(panel)).toBe(state.originalAnswer);
  await answer.focus();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(answer).toHaveValue(draft);
  expect(await originalAnswer(panel)).toBe(state.originalAnswer);
  await panel.getByRole("button", { name: "已展开保存的解释", exact: true }).click();
  expect(await callCount(page, "loadPracticeSet")).toBe(1);
  expect(await callCount(page, "loadPracticeAttempt")).toBe(1);
  await assertNoReviewWrites(page);
  await assertNoAiOrSubmission(page);
});

for (const width of [320, 390]) {
  test(`choice recall uses native keyboard controls and isolates each question draft at ${width}`, async ({ page }) => {
    const state = await boot(page, "choices", { width, height: 844 });
    await expect(queuePanel(page).getByRole("article")).toHaveCount(3);
    const position = (type) => state.items.findIndex((item) => item.question.type === type);
    const shortRow = queuePanel(page).getByRole("article").nth(position("short_answer"));
    const singleRow = queuePanel(page).getByRole("article").nth(position("single_choice"));
    const multipleRow = queuePanel(page).getByRole("article").nth(position("multiple_choice"));
    const shortPanel = await openRecall(shortRow);
    await shortPanel.getByRole("textbox", { name: "本次回忆的回答", exact: true }).fill("简答回忆与选择题草稿分别保留。");
    const singlePanel = await openRecall(singleRow);
    const single = singlePanel.getByRole("group", { name: "本次回忆的回答（单选题）", exact: true });
    await single.getByRole("radio").first().focus();
    await page.keyboard.press("Space");
    await expect(single.getByRole("radio").first()).toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(single.getByRole("radio").nth(1)).toBeChecked();
    await expect(single.locator("input:checked")).toHaveCount(1);
    const multiplePanel = await openRecall(multipleRow);
    const multiple = multiplePanel.getByRole("group", { name: "本次回忆的回答（多选题）", exact: true });
    await multiple.getByRole("checkbox").nth(2).focus();
    await page.keyboard.press("Space");
    await multiple.getByRole("checkbox").first().check();
    await expect(multiple.locator("input:checked")).toHaveCount(2);
    await multiple.getByRole("checkbox").nth(2).focus();
    await page.keyboard.press("Escape");
    const multipleTrigger = multipleRow.getByRole("button", { name: "不看解释，先回忆一次", exact: true });
    await expect(multipleTrigger).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(multiple.getByRole("checkbox").first()).toBeChecked();
    await expect(multiple.getByRole("checkbox").nth(2)).toBeChecked();
    await singlePanel.getByRole("button", { name: "清除第 1 题的选择", exact: true }).click();
    await expect(single.locator("input:checked")).toHaveCount(0);
    await expect(multiple.locator("input:checked")).toHaveCount(2);
    await expect(shortPanel.getByRole("textbox", { name: "本次回忆的回答", exact: true })).toHaveValue("简答回忆与选择题草稿分别保留。");
    await assertNoExplanationReads(page);
    await assertNoHorizontalOverflow(page);
    await screenshot(page, `retention-choice-drafts-${width}`);
    await assertNoReviewWrites(page);
    await assertNoAiOrSubmission(page);
  });
}

test("a lost POST response is recovered by one explicit GET without another mutation", async ({ page }) => {
  const original = await boot(page, "lost-response");
  await queuePanel(page).getByRole("button", { name: "过几天再练", exact: true }).click();
  await expect(firstRow(page)).toBeVisible();
  const controls = await openDisclosure(firstRow(page), "选择下次练习时间");
  const input = controls.getByLabel("下次复习时间（本地时区）", { exact: true });
  await input.fill("2026-12-08T09:00");
  await command(page, "loseNextWrite", { operation: "addReviewItem" });
  const save = controls.getByRole("button", { name: "确认安排下次练习", exact: true });
  await save.click();
  await expect.poll(() => callCount(page, "addReviewItem")).toBe(1);
  await expect(queuePanel(page).getByText(/保存结果未确认/)).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(input).toHaveValue("2026-12-08T09:00");
  await assertNoHorizontalOverflow(page);
  await screenshot(page, "retention-lost-response-uncertain-390");
  await save.evaluate((button) => { button.click(); button.click(); });
  expect(await callCount(page, "addReviewItem")).toBe(1);
  const committed = await fixtureState(page);
  expect(committed.items[0].queued).toBe(true);
  expect(committed.items[0].purpose).toBe("retention");
  const reads = await callCount(page, "loadReviewQueue");
  await command(page, "holdNext", { operation: "loadReviewQueue", token: "lost-response-recovery" });
  await queuePanel(page).getByRole("button", { name: "重新读取", exact: true }).click();
  await expect.poll(() => (fixtureState(page)).then((state) => state.heldTokens)).toContain("lost-response-recovery");
  await expect(input).toBeDisabled();
  await expect(save).toBeDisabled();
  await command(page, "release", { token: "lost-response-recovery" });
  await expect(queuePanel(page).getByRole("button", { name: "重新读取", exact: true })).toBeEnabled();
  expect(await callCount(page, "loadReviewQueue")).toBe(reads + 1);
  expect(await callCount(page, "addReviewItem")).toBe(1);
  expect(await callCount(page, "scheduleReviewItem")).toBe(0);
  await expect(firstRow(page).getByRole("button", { name: "不看解释，先回忆一次", exact: true })).toBeVisible();
  await expect(queuePanel(page).getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  const recovered = await fixtureState(page);
  expect(recovered.items[0].origin_attempt_id).toBe(original.items[0].attempt_id);
  expect(recovered.items[0].schedule_source_version).toBe(original.items[0].source_version);
  expect(recovered.set).toEqual(original.set);
  expect(recovered.attempt).toEqual(original.attempt);
  await assertNoAiOrSubmission(page);
});

test("date-only edits preserve an old baseline and only explicit confirmation converts its purpose", async ({ page }) => {
  const original = await boot(page, "schedule");
  const item = original.items[0];
  expect(item.purpose).toBe("remediation");
  expect(item.schedule_active).toBe(false);
  expect(item.origin_attempt_id).not.toBe(item.attempt_id);
  const dateControls = await openDisclosure(firstRow(page), "调整原复习安排");
  await dateControls.getByLabel("下次复习时间（本地时区）", { exact: true }).fill("2026-12-02T09:00");
  await dateControls.getByRole("button", { name: "保存安排", exact: true }).click();
  await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(1);
  await expect(queuePanel(page).getByRole("button", { name: "重新读取", exact: true })).toBeEnabled();
  const dateWrite = (await fixtureCalls(page, "scheduleReviewItem"))[0];
  expect(dateWrite.args).toEqual([item.id, { due_at: "2026-12-02T01:00:00.000Z", expected_version: item.version,
    expected_workspace_id: original.scope.workspace_id, expected_actor_id: original.scope.actor_id }]);
  const dated = await fixtureState(page);
  expect(dated.items[0]).toMatchObject({ purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
    schedule_source_version: item.schedule_source_version, source_version: item.source_version, schedule_active: false });
  const retentionControls = await openDisclosure(firstRow(page), "按这次作答重新安排");
  await retentionControls.getByLabel("下次复习时间（本地时区）", { exact: true }).fill("2026-12-08T09:00");
  await retentionControls.getByRole("button", { name: "确认安排下次练习", exact: true }).click();
  await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(2);
  const retentionWrite = (await fixtureCalls(page, "scheduleReviewItem"))[1];
  expect(retentionWrite.args).toEqual([item.id, { due_at: "2026-12-08T01:00:00.000Z", expected_version: dated.items[0].version,
    expected_workspace_id: original.scope.workspace_id, expected_actor_id: original.scope.actor_id,
    purpose: "retention", attempt_id: dated.items[0].attempt_id }]);
  const converted = await fixtureState(page);
  expect(converted.items[0]).toMatchObject({ purpose: "retention", origin_attempt_id: dated.items[0].attempt_id,
    schedule_source_version: dated.items[0].source_version, schedule_active: true, version: dated.items[0].version + 1 });
  expect(converted.set).toEqual(original.set);
  expect(converted.attempt).toEqual(original.attempt);
  await expect(queuePanel(page).getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  expect(await callCount(page, "addReviewItem")).toBe(0);
  await assertNoAiOrSubmission(page);
});

test("a concurrent date edit retains the input and retries only after explicit CAS comparison", async ({ page }) => {
  const original = await boot(page, "schedule");
  const item = original.items[0];
  const controls = await openDisclosure(firstRow(page), "调整原复习安排");
  const input = controls.getByLabel("下次复习时间（本地时区）", { exact: true });
  await input.fill("2026-12-08T09:00");
  await command(page, "bumpSchedule", { questionId: item.question_id });
  const changed = await fixtureState(page);
  await controls.getByRole("button", { name: "保存安排", exact: true }).click();
  await expect(controls.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("2026-12-08T09:00");
  await expect(controls.getByRole("button", { name: "保存安排", exact: true })).toBeDisabled();
  expect(await callCount(page, "scheduleReviewItem")).toBe(1);
  expect((await fixtureCalls(page, "scheduleReviewItem"))[0].args[1].expected_version).toBe(item.version);
  await assertNoHorizontalOverflow(page);
  await screenshot(page, "retention-date-conflict-390");
  await controls.getByRole("button", { name: "确认改为我填写的时间", exact: true }).click();
  await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(2);
  const confirmed = (await fixtureCalls(page, "scheduleReviewItem"))[1];
  expect(confirmed.args[1]).toEqual({ due_at: "2026-12-08T01:00:00.000Z", expected_version: changed.items[0].version,
    expected_workspace_id: original.scope.workspace_id, expected_actor_id: original.scope.actor_id });
  const saved = await fixtureState(page);
  expect(saved.items[0]).toMatchObject({ purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
    schedule_source_version: item.schedule_source_version, version: changed.items[0].version + 1 });
  await assertNoAiOrSubmission(page);
});

test("a new reliable weak answer converts a paused retention reminder only on explicit confirmation", async ({ page }) => {
  const original = await boot(page, "recall");
  await command(page, "setLatest", { name: "B", status: "weak" });
  await refreshQueue(page);
  const changed = await fixtureState(page);
  expect(changed.items[0]).toMatchObject({ purpose: "retention", schedule_active: false,
    origin_attempt_id: original.items[0].origin_attempt_id, attempt_id: original.ids.attemptB, assessment_status: "weak" });
  const controls = await openDisclosure(firstRow(page), "按这次反馈安排巩固练习");
  await controls.getByLabel("下次复习时间（本地时区）", { exact: true }).fill("2026-12-08T09:00");
  await assertNoReviewWrites(page);
  await controls.getByRole("button", { name: "确认安排巩固练习", exact: true }).click();
  await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(1);
  expect((await fixtureCalls(page, "scheduleReviewItem"))[0].args[1]).toEqual({ due_at: "2026-12-08T01:00:00.000Z",
    purpose: "remediation", attempt_id: original.ids.attemptB, expected_version: changed.items[0].version,
    expected_workspace_id: original.scope.workspace_id, expected_actor_id: original.scope.actor_id });
  const saved = await fixtureState(page);
  expect(saved.items[0]).toMatchObject({ purpose: "remediation", origin_attempt_id: original.ids.attemptB,
    schedule_source_version: original.items[0].schedule_source_version, source_version: original.items[0].source_version,
    schedule_active: true, version: changed.items[0].version + 1 });
  expect(saved.set.questions).toEqual(original.set.questions);
  expect(saved.set.attempts.map((attempt) => attempt.id)).toContain(original.ids.attemptA);
  await expect(queuePanel(page).getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  await assertNoAiOrSubmission(page);
});

for (const change of ["latest", "source"]) {
  test(`a dirty retention date never silently rebinds when the ${change} changes`, async ({ page }) => {
    const original = await boot(page, "schedule");
    const controls = await openDisclosure(firstRow(page), "按这次作答重新安排");
    const input = controls.getByLabel("下次复习时间（本地时区）", { exact: true });
    await input.fill("2026-12-08T09:00");
    if (change === "latest") {
      await command(page, "setLatest", { name: original.latestAttemptId === original.ids.attemptA ? "B" : "A", status: "consolidated" });
    } else {
      await command(page, "setSource", { version: 2 });
    }
    await refreshQueue(page);
    const changed = await fixtureState(page);
    if (change === "latest") expect(changed.items[0].attempt_id).not.toBe(original.items[0].attempt_id);
    else expect(changed.items[0].source_version).toBe(2);
    if (change === "source") {
      await expect(controls).not.toBeVisible();
      await expect(firstRow(page).getByRole("button", { name: "按这次作答重新安排", exact: true })).toHaveCount(0);
      await expect(firstRow(page).getByText("来源已更新", { exact: true })).toBeVisible();
      expect(changed.items[0]).toMatchObject({ assessment_status: "stale", retention_eligible: false, schedule_active: false,
        purpose: original.items[0].purpose, origin_attempt_id: original.items[0].origin_attempt_id,
        schedule_source_version: original.items[0].schedule_source_version, due_at: original.items[0].due_at });
      expect(changed.set.source_version).toBe(original.set.source_version);
      expect(changed.attempt.answers).toEqual(original.attempt.answers);
      await assertNoReviewWrites(page);
      await assertNoAiOrSubmission(page);
      return;
    }
    await expect(input).toHaveValue("2026-12-08T09:00");
    await expect(controls.getByText(/作答或课程内容已更新，不会自动改用其他作答/)).toBeVisible();
    await expect(controls.getByRole("button", { name: "确认安排下次练习", exact: true })).toBeDisabled();
    await expect(controls.getByRole("button", { name: "确认采用这次作答和时间", exact: true })).toBeDisabled();
    await assertNoReviewWrites(page);
    await controls.getByRole("button", { name: "保留已保存的安排", exact: true }).click();
    await assertNoReviewWrites(page);
    await input.fill("2026-12-09T09:00");
    await controls.getByRole("button", { name: "确认安排下次练习", exact: true }).click();
    await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(1);
    const written = (await fixtureCalls(page, "scheduleReviewItem"))[0];
    expect(written.args[1]).toMatchObject({ purpose: "retention", attempt_id: changed.items[0].attempt_id,
      expected_version: changed.items[0].version, due_at: "2026-12-09T01:00:00.000Z" });
    const saved = await fixtureState(page);
    expect(saved.items[0]).toMatchObject({ origin_attempt_id: changed.items[0].attempt_id,
      schedule_source_version: changed.items[0].source_version, source_version: changed.items[0].source_version });
    await assertNoAiOrSubmission(page);
  });
}

for (const binding of ["api", "owner"]) {
  test(`a late saved explanation cannot revive through ${binding} A to B to A`, async ({ page }) => {
    const original = await boot(page, "recall");
    let panel = await openRecall(firstRow(page));
    await panel.getByRole("textbox", { name: "本次回忆的回答", exact: true }).fill("旧 A 请求发出时的独立回忆。");
    const token = `${binding}-old-A-explanation`;
    await command(page, "holdNext", { operation: "loadPracticeAttempt", token });
    await panel.getByRole("button", { name: "写好了，查看保存的解释", exact: true }).click();
    await expect.poll(() => fixtureState(page).then((state) => state.heldTokens)).toContain(token);
    const operation = binding === "api" ? "setApi" : "setOwner";
    const intermediateState = await command(page, operation, { name: "B" });
    await expect.poll(() => fixtureState(page).then((state) => state[binding])).toBe("B");
    await waitForBindingRow(page, intermediateState);
    panel = await openRecall(firstRow(page));
    const intermediate = panel.getByRole("textbox", { name: "本次回忆的回答", exact: true });
    if (binding === "owner") await expect(intermediate).toHaveValue("");
    await intermediate.fill("B 的草稿不会让旧 A 响应生效。");
    const restoredState = await command(page, operation, { name: "A" });
    await expect.poll(() => fixtureState(page).then((state) => state[binding])).toBe("A");
    await waitForBindingRow(page, restoredState);
    panel = await openRecall(firstRow(page));
    const current = panel.getByRole("textbox", { name: "本次回忆的回答", exact: true });
    if (binding === "owner") await expect(current).toHaveValue("旧 A 请求发出时的独立回忆。");
    await current.fill("重新进入 A 后，以这份当前草稿为准。");
    await command(page, "release", { token });
    await settle(page);
    await expect(current).toHaveValue("重新进入 A 后，以这份当前草稿为准。");
    await expect(panel.getByRole("heading", { name: "安排时提交的原始回答", exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "写好了，查看保存的解释", exact: true })).toBeEnabled();
    expect(await callCount(page, "loadPracticeSet")).toBe(1);
    expect(await callCount(page, "loadPracticeAttempt")).toBe(1);
    await panel.getByRole("button", { name: "写好了，查看保存的解释", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "安排时提交的原始回答", exact: true })).toBeVisible();
    expect(await originalAnswer(panel)).toBe(original.originalAnswer);
    expect(await callCount(page, "loadPracticeSet")).toBe(2);
    expect(await callCount(page, "loadPracticeAttempt")).toBe(2);
    await assertNoReviewWrites(page);
    await assertNoAiOrSubmission(page);
  });
}

test("an old queue GET cannot restore a stale CAS baseline after API A to B to A", async ({ page }) => {
  const original = await boot(page, "schedule");
  await command(page, "holdNext", { operation: "loadReviewQueue", token: "old-A-queue" });
  await queuePanel(page).getByRole("button", { name: "重新读取", exact: true }).click();
  await expect.poll(() => fixtureState(page).then((state) => state.heldTokens)).toContain("old-A-queue");
  await command(page, "bumpSchedule", { questionId: original.items[0].question_id });
  const changed = await fixtureState(page);
  await waitForBindingRow(page, await command(page, "setApi", { name: "B" }));
  await waitForBindingRow(page, await command(page, "setApi", { name: "A" }));
  await command(page, "release", { token: "old-A-queue" });
  await settle(page);
  const controls = await openDisclosure(firstRow(page), "调整原复习安排");
  await controls.getByLabel("下次复习时间（本地时区）", { exact: true }).fill("2026-12-10T09:00");
  await controls.getByRole("button", { name: "保存安排", exact: true }).click();
  await expect.poll(() => callCount(page, "scheduleReviewItem")).toBe(1);
  expect((await fixtureCalls(page, "scheduleReviewItem"))[0].args[1].expected_version).toBe(changed.items[0].version);
  await expect(controls.getByRole("alert")).toHaveCount(0);
  await assertNoAiOrSubmission(page);
});

for (const scenario of [
  { name: "primary-review", primary: "先核对需要复核的题目" },
  { name: "primary-weak", primary: "换个情景再解释" },
  { name: "primary-complete", primary: "安排下次练习" },
  { name: "primary-unanswered", primary: "再答一次" },
]) {
  test(`${scenario.name} offers one appropriate primary action and lazy next-step panels`, async ({ page }) => {
    await boot(page, scenario.name, { width: 320, height: 844 });
    const next = page.getByRole("region", { name: "按本次反馈选择下一步", exact: true });
    const primary = next.getByRole("button", { name: scenario.primary, exact: true });
    await expect(primary).toBeVisible();
    await expect(next.locator("button.bg-inverse")).toHaveCount(1);
    await expect(next.getByRole("button")).toHaveCount(2);
    for (const label of PRIMARY_LABELS.filter((label) => label !== scenario.primary)) {
      await expect(next.getByRole("button", { name: label, exact: true })).toHaveCount(0);
    }
    expect(await callCount(page, "loadReviewQueue")).toBe(0);
    expect(await callCount(page, "loadPracticeReviewFocus")).toBe(0);
    await assertNoHorizontalOverflow(page);
    await screenshot(page, `retention-${scenario.name}-320`);
    await primary.click();
    if (scenario.name === "primary-weak" || scenario.name === "primary-complete") {
      const operation = scenario.name === "primary-weak" ? "loadPracticeReviewFocus" : "loadReviewQueue";
      await expect.poll(() => callCount(page, operation)).toBe(1);
      await expect(primary).toHaveAttribute("aria-expanded", "true");
      await primary.click();
      await expect(primary).toHaveAttribute("aria-expanded", "false");
      await primary.click();
      await expect(primary).toHaveAttribute("aria-expanded", "true");
      expect(await callCount(page, operation)).toBe(1);
      await settle(page);
      await assertNoHorizontalOverflow(page);
      await screenshot(page, `retention-${scenario.name}-expanded-320`);
    } else if (scenario.name === "primary-review") {
      await expect(page.getByRole("article").first()).toBeFocused();
    } else {
      await expect(page.getByRole("textbox", { name: "第 1 题的回答", exact: true })).toBeVisible();
    }
    await assertNoReviewWrites(page);
    await assertNoAiOrSubmission(page);
  });
}

test("explicit synthetic variant generation records one request but never executes a model", async ({ page }) => {
  const state = await boot(page, "primary-weak");
  await page.getByRole("region", { name: "按本次反馈选择下一步", exact: true })
    .getByRole("button", { name: "换个情景再解释", exact: true }).click();
  await expect.poll(() => callCount(page, "loadPracticeReviewFocus")).toBe(1);
  const generate = page.getByRole("button", { name: "生成所选薄弱点的变式练习（AI）", exact: true });
  await expect(generate).toBeDisabled();
  await page.getByRole("checkbox").first().check();
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect.poll(() => callCount(page, "generatePracticeVariants")).toBe(1);
  const generated = (await fixtureCalls(page, "generatePracticeVariants"))[0];
  expect(generated.args.slice(0, 2)).toEqual([state.ids.series, state.ids.video]);
  expect(generated.args[2]).toMatchObject({ origin_set_id: state.ids.set, origin_attempt_id: state.attempt.id,
    focus_points: [{ question_id: state.ids.short, point_id: "condition" }],
    question_count: 3, question_types: ["short_answer"], difficulty: "intermediate" });
  expect((await fixtureState(page)).aiCalls).toBe(0);
  expect(await callCount(page, "generateVideoPractice")).toBe(0);
  expect(await callCount(page, "submitPracticeAttempt")).toBe(0);
  await assertNoReviewWrites(page);
});
