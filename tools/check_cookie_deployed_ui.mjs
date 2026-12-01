import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "../src/frontend/node_modules/playwright-core/index.mjs";

const origin = "http://127.0.0.1:4173";
const seriesId = "01M7N9SDTAZRBK69ES7QMD7SHC";
const videoId = "01M7N9SDVFK6PZXQD5CPSV3PMC";
const output = path.resolve("D:/event/vsummary/.cache/ui-ref/cookie-deployed-20261122");
const evidencePath = "D:/event/vsummary/.cache/tests/cookie-deployed-ui-20261122.json";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const pageErrors = [];
const blockedWrites = [];
const placeholderRequests = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
await page.route("**/*", async (route) => {
  const request = route.request();
  const address = new URL(request.url());
  if (address.origin !== origin) return route.abort();
  if (!["GET", "HEAD"].includes(request.method())
      && !["/api/agent/session/recover", "/api/agent/context/usage"].includes(address.pathname)) {
    blockedWrites.push(`${request.method()} ${address.pathname}`);
    return route.abort();
  }
  if (decodeURIComponent(address.pathname).includes("此处不插入图片标记")) placeholderRequests.push(address.pathname);
  return route.continue();
});
try {
  await page.goto(`${origin}/?series=${seriesId}&video=${videoId}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "AI 概括", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("heading", { name: /DDS/ }).first().waitFor({ state: "visible" });
  await page.locator(".workspace-document h2").first().waitFor({ state: "visible" });
  await page.getByText("此处不插入图片标记", { exact: false }).count().then((count) => assert.equal(count, 0));
  const images = await page.locator("img[src]").evaluateAll((elements) => elements.map((image) => ({ src: image.getAttribute("src"), alt: image.alt })));
  assert.equal(images.some((image) => image.src.includes("此处不插入图片标记")), false);
  assert.equal(images.some((image) => ["ROS 2 架构示意", "命令行 QoS 演示"].includes(image.alt)), false);
  assert.equal(await page.locator(".workspace-document h2").count() > 0, true);
  const desktopScreenshot = path.join(output, "dds-summary-1440.png");
  await page.screenshot({ path: desktopScreenshot, animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const mobileScreenshot = path.join(output, "dds-summary-390.png");
  await page.screenshot({ path: mobileScreenshot, animations: "disabled" });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const search = page.getByRole("searchbox", { name: "搜索系列或视频", exact: true });
  await search.waitFor({ state: "visible" });
  await search.fill("DDS");
  await page.getByRole("button", { name: /DDS/ }).first().waitFor({ state: "visible" });
  const searchScreenshot = path.join(output, "dds-search-390.png");
  await page.screenshot({ path: searchScreenshot, animations: "disabled" });
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(blockedWrites, []);
  assert.deepEqual(placeholderRequests, []);
  const evidence = { observedAt: new Date().toISOString(), origin, seriesId, videoId,
    desktopScreenshot, mobileScreenshot, searchScreenshot, pageErrors, blockedWrites, placeholderRequests,
    realSummaryPreserved: true, searchFindsLesson: true, noHorizontalOverflow: true };
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await context.close();
  await browser.close();
}
