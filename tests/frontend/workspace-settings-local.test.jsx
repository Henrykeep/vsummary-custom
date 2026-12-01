import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useReducedMotion } from "framer-motion";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { WorkspaceStoragePanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceStoragePanel";
import { defaultLocalUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiSettings";

vi.mock("framer-motion", async (importOriginal) => ({ ...await importOriginal(), useReducedMotion: vi.fn(() => false) }));

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockClear();
  vi.mocked(useReducedMotion).mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
});

afterEach(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else delete HTMLElement.prototype.scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderSettings(props = {}) {
  return render(<WorkspaceSettingsPanel ui={{ ...defaultLocalUiSettings }} fasterWhisperModels={[]} onLoadLatestLegacyMigrationRun={vi.fn().mockResolvedValue(null)} {...props} />);
}

function renderCloudAsrDraft(initialUi = {}) {
  const onChange = vi.fn();
  const onSave = vi.fn();
  const onReveal = vi.fn();
  function CloudAsrDraft() {
    const [ui, setUi] = useState({ ...defaultLocalUiSettings, asrProvider: "aliyun_bailian", ...initialUi });
    return <WorkspaceSettingsPanel ui={ui} initialTab="ai" fasterWhisperModels={[]}
      onChangeSetting={(key, value) => { onChange(key, value); setUi((current) => ({ ...current, [key]: value })); }}
      onSaveAsrSettings={() => onSave(ui.asrApiKey)} onRevealAsrApiKey={onReveal} />;
  }
  render(<CloudAsrDraft />);
  return { onChange, onSave, onReveal };
}

describe("local settings navigation", () => {
  it("names the selected category and scrolls an initially distant item into view", () => {
    renderSettings({ initialTab: "network" });
    const navigation = screen.getByRole("navigation", { name: "设置分类" });
    const current = within(navigation).getByRole("button", { name: "下载管理", exact: true });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveAttribute("tabindex", "0");
    expect(screen.getAllByRole("heading", { name: "下载管理", exact: true })).toHaveLength(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest", behavior: "auto" });
    expect(scrollIntoView.mock.contexts).toContain(current);
  });

  it("resets the reading position when switching away from a long category", () => {
    renderSettings({ initialTab: "ai" });
    const content = screen.getByRole("region", { name: "AI 总结能力", exact: true });
    content.scrollTop = 640;
    fireEvent.click(screen.getByRole("button", { name: "下载管理", exact: true }));
    expect(content.scrollTop).toBe(0);
    expect(content).toHaveAccessibleName("下载管理");
  });

  it("uses arrows, Home and End without leaving keyboard focus behind", () => {
    renderSettings();
    const navigation = screen.getByRole("navigation", { name: "设置分类" });
    const general = within(navigation).getByRole("button", { name: "常规与显示", exact: true });
    general.focus();
    fireEvent.keyDown(general, { key: "End" });
    const update = within(navigation).getByRole("button", { name: "应用更新", exact: true });
    expect(update).toHaveFocus();
    expect(update).toHaveAttribute("aria-current", "page");
    fireEvent.keyDown(update, { key: "ArrowRight" });
    expect(general).toHaveFocus();
    fireEvent.keyDown(general, { key: "ArrowDown" });
    const reading = within(navigation).getByRole("button", { name: "阅读", exact: true });
    expect(reading).toHaveFocus();
    fireEvent.keyDown(reading, { key: "ArrowDown" });
    const ai = within(navigation).getByRole("button", { name: "AI 总结能力", exact: true });
    expect(ai).toHaveFocus();
    fireEvent.keyDown(ai, { key: "Home" });
    expect(general).toHaveFocus();
    expect(within(navigation).getAllByRole("button").filter((button) => button.tabIndex === 0)).toHaveLength(1);
  });

  it("falls back to a valid category and keeps one explicit reset entry outside navigation", async () => {
    renderSettings({ initialTab: "missing-category" });
    await waitFor(() => expect(screen.getByRole("heading", { name: "常规与显示", exact: true })).toBeVisible());
    const navigation = screen.getByRole("navigation", { name: "设置分类" });
    expect(within(navigation).queryByRole("button", { name: "恢复默认设置", exact: true })).toBeNull();
    expect(screen.getAllByRole("button", { name: "恢复默认设置", exact: true })).toHaveLength(1);
  });

  it("keeps reader controls independent from the destructive global settings reset", async () => {
    const onResetSettings = vi.fn();
    renderSettings({ initialTab: "reading", readerPreferencesPanel: <p>当前账号的阅读设置</p>, onResetSettings });
    await waitFor(() => expect(screen.getByRole("heading", { name: "阅读", exact: true })).toBeVisible());
    await waitFor(() => expect(screen.getByText("当前账号的阅读设置")).toBeVisible());
    expect(screen.queryByRole("button", { name: "恢复默认设置", exact: true })).not.toBeInTheDocument();
    expect(onResetSettings).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "常规与显示", exact: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "恢复默认设置", exact: true })).toBeVisible());
  });
});

describe("local settings confirmations", () => {
  it("isolates reset Escape and preserves the destructive settings-only confirmation", async () => {
    const onResetSettings = vi.fn();
    const closeParent = vi.fn();
    render(<div role="dialog" aria-label="设置外层" onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented) closeParent();
    }}><WorkspaceSettingsPanel ui={{ ...defaultLocalUiSettings }} fasterWhisperModels={[]} onResetSettings={onResetSettings} /></div>);
    const trigger = screen.getByRole("button", { name: "恢复默认设置", exact: true });
    trigger.focus();
    fireEvent.click(trigger);
    const confirmation = screen.getByRole("dialog", { name: "恢复默认设置？", exact: true });
    await waitFor(() => expect(within(confirmation).getByText(/settings\.toml/)).toBeVisible());
    expect(within(confirmation).getByText(/模型供应商配置不会被改动/)).toBeVisible();
    expect(within(confirmation).getByRole("button", { name: "确认恢复", exact: true })).toHaveClass("btn-danger");
    fireEvent.keyDown(confirmation, { key: "Escape" });
    expect(closeParent).not.toHaveBeenCalled();
    expect(onResetSettings).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "恢复默认设置？", exact: true })).toBeNull());
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "确认恢复", exact: true }));
    expect(onResetSettings).toHaveBeenCalledExactlyOnceWith();
  });

  it("keeps update preparation behind its own confirmation", async () => {
    const onScheduleApplicationUpdate = vi.fn().mockResolvedValue({ restartAfterSeconds: 5, targetVersion: "v.Next" });
    renderSettings({
      initialTab: "update",
      onCheckApplicationUpdate: vi.fn().mockResolvedValue({ installationKind: "installed", updateAvailable: true, canApply: true, currentVersion: "v.Current", latestVersion: "v.Next", message: "存在更新" }),
      onScheduleApplicationUpdate,
    });
    fireEvent.click(await screen.findByRole("button", { name: "更新", exact: true }));
    const confirmation = screen.getByRole("dialog", { name: "确认更新？", exact: true });
    await waitFor(() => expect(within(confirmation).getByText(/自动重启/)).toBeVisible());
    fireEvent.click(within(confirmation).getByRole("button", { name: "取消", exact: true }));
    expect(onScheduleApplicationUpdate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "确认更新？", exact: true })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "更新", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "确认更新", exact: true }));
    await waitFor(() => expect(onScheduleApplicationUpdate).toHaveBeenCalledExactlyOnceWith());
    expect(await screen.findByText("已安排重启")).toBeVisible();
  });
});

describe("local settings integration boundaries", () => {
  it("keeps quality values and secret masking while using shared accessible field names", () => {
    const onSaveApiKey = vi.fn();
    renderSettings({ initialTab: "rag", ui: { ...defaultLocalUiSettings, openaiApiKey: "sk-private-draft", hasOpenaiApiKey: true, openaiApiKeyMasked: "sk-••••draft" }, onSaveApiKey });
    expect(screen.getByRole("spinbutton", { name: "上下文大小", exact: true })).toHaveValue(1000000);
    expect(screen.getByRole("textbox", { name: "用户提示词", exact: true })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "模型供应商", exact: true }));
    const secret = screen.getByLabelText("API Key", { exact: true });
    expect(secret).toHaveAttribute("type", "password");
    expect(secret).toHaveValue("sk-private-draft");
    expect(screen.queryByText("sk-private-draft", { exact: true })).toBeNull();
    expect(screen.getByRole("textbox", { name: "模型名称", exact: true })).toHaveValue(defaultLocalUiSettings.openaiModel);
    expect(within(screen.getByRole("group", { name: "思考强度", exact: true })).getByRole("button", { name: "无", pressed: true, exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存 Key", exact: true }));
    expect(onSaveApiKey).toHaveBeenCalledTimes(1);
  });

  it("clamps the multimodal image limit to the backend contract before saving", () => {
    const onChangeSetting = vi.fn();
    renderSettings({
      initialTab: "ai",
      ui: { ...defaultLocalUiSettings, aiSummaryMultimodalEnabled: true, maxVisualInputImages: 20 },
      onChangeSetting,
    });
    expect(screen.getByRole("region", { name: "画面与配图" })).toBeInTheDocument();
    const field = screen.getByRole("spinbutton", { name: "画面采样组数", exact: true });
    expect(field).toHaveAttribute("min", "1");
    expect(field).toHaveAttribute("max", "20");
    fireEvent.change(field, { target: { value: "24" } });
    expect(onChangeSetting).toHaveBeenLastCalledWith("maxVisualInputImages", 20);
  });

  it("keeps concise visual setting hints without conflating sampling, output images and prose detail", () => {
    renderSettings({ initialTab: "ai", ui: { ...defaultLocalUiSettings, aiSummaryMultimodalEnabled: true, maxVisualInputImages: 20 } });
    expect(screen.getByRole("region", { name: "画面与配图" })).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "画面采样组数", exact: true })).toHaveAccessibleDescription(/每组最多 9 帧.*20 组最多 180 帧.*不控制文字详略/);
    expect(screen.getByRole("spinbutton", { name: "AI 概括配图上限", exact: true })).toHaveAccessibleDescription(/不强制插满.*手动插图不限/);
    expect(screen.getByRole("group", { name: "知识卡片多模态输入", exact: true })).toHaveAccessibleDescription(/标准复用已有证据.*精细需视觉模型.*生成均计用量.*不控制卡片字数/);
    expect(screen.getByRole("button", { name: "AI 概括多模态", exact: true })).toHaveAccessibleDescription(/抽样而非逐帧/);
  });

  it("does not blur or animate category entry when reduced motion is requested", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    const { container } = renderSettings();
    expect(screen.getByRole("heading", { name: "常规与显示", exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "AI 总结能力", exact: true }));
    expect(screen.getByRole("heading", { name: "AI 总结能力", exact: true })).toBeVisible();
    const body = container.querySelector(".workspace-settings-body > div");
    expect(body.style.filter).not.toMatch(/blur/);
    expect(body.style.opacity).not.toBe("0");
  });

  it("keeps every local CSS rule scoped to settings or its dedicated confirmation", () => {
    const settingsStylesheet = readFileSync(resolve("src/local-features/workspace/ui/workspaceSettings.css"), "utf8");
    const selectors = Array.from(settingsStylesheet.matchAll(/^\s*(\.[^{}]+)\{/gm), (match) => match[1]).flatMap((rule) => rule.split(",").map((selector) => selector.trim()));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector.startsWith(".workspace-settings-local ") || selector.startsWith(".workspace-settings-shell.workspace-settings-local") || selector.startsWith(".workspace-settings-confirm.workspace-elevated-panel")).toBe(true);
  });
});

describe("cloud ASR password draft", () => {
  it.each([
    { name: "new credentials", hasAsrApiKey: false, asrApiKeyMasked: "" },
    { name: "an existing masked key", hasAsrApiKey: true, asrApiKeyMasked: "sk-••••saved" },
  ])("keeps each typed character in the real hidden draft with $name", ({ hasAsrApiKey, asrApiKeyMasked }) => {
    const { onChange, onSave } = renderCloudAsrDraft({ hasAsrApiKey, asrApiKeyMasked });
    const field = screen.getByLabelText("阿里云百炼 API Key", { exact: true });
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveValue("");
    const intendedDraft = "test-only-asr-draft";
    let typedDraft = "";
    for (const character of intendedDraft) {
      typedDraft += character;
      fireEvent.input(field, { target: { value: field.value + character } });
      expect(field).toHaveValue(typedDraft);
      expect(onChange).toHaveBeenLastCalledWith("asrApiKey", typedDraft);
    }
    expect(screen.queryByText(intendedDraft, { exact: true })).toBeNull();
    fireEvent.blur(field);
    expect(onSave).toHaveBeenCalledExactlyOnceWith(intendedDraft);
    expect(onSave.mock.calls[0][0]).not.toContain("待保存的新密钥");
    expect(onSave.mock.calls[0][0]).not.toContain("••••");
  });

  it("keeps an existing key mask read-only and never saves it as an untouched draft", () => {
    const { onChange, onSave } = renderCloudAsrDraft({ hasAsrApiKey: true, asrApiKeyMasked: "sk-••••saved" });
    const field = screen.getByLabelText("阿里云百炼 API Key", { exact: true });
    expect(field).toHaveValue("");
    expect(screen.getByText("当前状态：sk-••••saved", { exact: true })).toBeInTheDocument();
    fireEvent.blur(field);
    expect(onChange).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledExactlyOnceWith("");
  });

  it("preserves the draft through show, hide and the explicit save button", () => {
    const { onSave, onReveal } = renderCloudAsrDraft({ asrApiKey: "test-only-existing-draft", hasAsrApiKey: true, asrApiKeyMasked: "sk-••••saved" });
    const field = screen.getByLabelText("阿里云百炼 API Key", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "显示", exact: true }));
    expect(field).toHaveAttribute("type", "text");
    expect(field).toHaveValue("test-only-existing-draft");
    expect(onReveal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "隐藏", exact: true }));
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveValue("test-only-existing-draft");
    fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith("test-only-existing-draft");
  });
});

describe("local model progress presentation", () => {
  it.each([125, -5, Number.NaN, Number.POSITIVE_INFINITY])("keeps visible RAG percentages consistent with the bar for %s", async (progress) => {
    renderSettings({ initialTab: "network", ragModels: [{ key: "embedding", label: "嵌入模型", downloaded: false, status: "running", progress, detail: "下载 2 MiB/s · 文件 1/2", local_path: "D:\\models\\embedding" }] });
    const bar = screen.getByRole("progressbar", { name: "嵌入模型 下载进度", exact: true });
    if (Number.isFinite(progress)) {
      const normalized = Math.max(0, Math.min(100, progress));
      expect(bar).toHaveAttribute("aria-valuenow", String(normalized));
      expect(screen.getByRole("status")).toHaveTextContent(`${Math.round(normalized)}%`);
    } else {
      expect(bar).not.toHaveAttribute("aria-valuenow");
      expect(screen.getByRole("status")).toHaveTextContent("正在处理模型");
      expect(screen.queryByText(/NaN%|Infinity%/)).toBeNull();
    }
    await waitFor(() => expect(screen.getByText("下载 2 MiB/s · 文件 1/2", { exact: true })).toBeVisible());
    expect(screen.getByText("D:\\models\\embedding", { exact: true })).toBeVisible();
  });

  it("does not label indeterminate verification as ongoing file download", async () => {
    renderSettings({ initialTab: "ai", fasterWhisperModels: [{ id: "small", label: "Small", downloaded: false, status: "running", progress: null, detail: "正在校验已下载文件", local_path: "D:\\models\\small" }] });
    expect(screen.getByRole("status")).toHaveTextContent("正在处理模型");
    expect(screen.queryByText(/^正在下载/)).toBeNull();
    await waitFor(() => expect(screen.getByText("正在校验已下载文件", { exact: true })).toBeVisible());
    expect(screen.getByRole("button", { name: "取消下载", exact: true })).toBeEnabled();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });
});

describe("local storage disclosure", () => {
  it("replaces the browser triangle without bypassing explicit cleanup consent", async () => {
    const request = vi.fn(async (path) => ({ ok: true, json: async () => path.endsWith("cleanup-preview")
      ? { token: "preview-token", bytes: 12, files: [{ path: "D:/cache/checkpoint.json", bytes: 12 }] }
      : { locations: [], volumes: [], warnings: [] } }));
    vi.stubGlobal("fetch", request);
    const { container } = render(<WorkspaceStoragePanel />);
    const preview = await screen.findByRole("button", { name: "预览可清理文件", exact: true });
    await waitFor(() => expect(preview).toBeEnabled());
    fireEvent.click(preview);
    const trigger = await screen.findByRole("button", { name: "查看完整清单", exact: true });
    expect(container.querySelector("details, summary")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const cleanup = screen.getByRole("button", { name: "确认清理", exact: true });
    expect(cleanup).toBeDisabled();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("D:/cache/checkpoint.json · 12 B", { exact: true })).toBeVisible();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(cleanup).toBeDisabled();
    expect(request.mock.calls.some(([path]) => path === "/api/storage/cleanup")).toBe(false);
  });
});

describe("AI subtitle preprocessing", () => {
  it("is enabled by default and can be turned off from the ASR settings", () => {
    const onChangeSetting = vi.fn();
    renderSettings({ initialTab: "ai", onChangeSetting });

    const toggle = screen.getByRole("button", { name: "AI 字幕预处理", exact: true });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);

    expect(onChangeSetting).toHaveBeenCalledWith("transcriptEnhancementEnabled", false);
  });

  it("shows the persisted disabled state instead of forcing the feature back on", () => {
    renderSettings({
      initialTab: "ai",
      ui: { ...defaultLocalUiSettings, transcriptEnhancementEnabled: false },
    });

    expect(screen.getByRole("button", { name: "AI 字幕预处理", exact: true })).toHaveAttribute("aria-pressed", "false");
  });
});
