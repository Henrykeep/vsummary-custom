import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createLocalWorkspaceApi } from "../../src/frontend/src/local-features/api/localWorkspaceApi";
import { defaultLocalUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiSettings";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";
import {
  getSettingsWriteState,
  markSettingsDraft,
  runSettingsWrite,
} from "../../src/frontend/src/local-features/workspace/model/settingsWriteLifecycle";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";

function settingsPayload(overrides = {}) {
  return {
    theme: "light",
    show_takeaways: true,
    transcript_enhancement_enabled: true,
    asr_provider: "faster_whisper",
    asr_model_quality: "large-v3-turbo",
    transcription_mode: "fast",
    asr_cloud_model: "paraformer-v2",
    asr_base_url: "https://dashscope.aliyuncs.com",
    has_asr_api_key: false,
    asr_api_key_masked: "",
    rag_embedding_device: "cpu",
    rag_max_hits: 5,
    rag_rerank_enabled: true,
    web_search_enabled: true,
    web_search_engine: "auto",
    has_exa_api_key: true,
    exa_api_key_masked: "exa-••••saved",
    has_tavily_api_key: true,
    tavily_api_key_masked: "tvly-••••saved",
    window_tokens: 1000000,
    answer_detail_level: "medium",
    reasoning_effort: "none",
    talk_custom_prompt: "",
    video_generation_concurrency: 1,
    chapter_visual_mode: "screenshots",
    max_visual_input_images: 10,
    note_visual_mode: "off",
    ai_summary_multimodal_enabled: false,
    mindmap_visual_input: "none",
    cards_visual_input: "none",
    note_max_images: 10,
    auto_generate_artifacts: [],
    chaoxing_request_delay_seconds: 0.2,
    chaoxing_init_course_delay_seconds: 0.3,
    runtime_capabilities: null,
    ...overrides,
  };
}

describe("web search provider settings", () => {
  it("places Exa before Tavily and shows both API keys in automatic routing", () => {
    render(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings, webSearchEnabled: true }}
        initialTab="keys"
        fasterWhisperModels={[]}
      />,
    );

    const select = screen.getByRole("combobox", { name: "搜索来源", exact: true });
    const labels = within(select).getAllByRole("option").map((option) => option.textContent);
    expect(labels.slice(0, 4)).toEqual([
      "自动路由（推荐）",
      "Exa",
      "Tavily",
      "Bing RSS（免 Key）",
    ]);
    expect(screen.getByLabelText("Exa API Key", { exact: true })).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Tavily API Key", { exact: true })).toHaveAttribute("type", "password");
  });

  it("accepts the legacy litellm name but renders it as model-native search", () => {
    expect(normalizeUiSettings({
      ...defaultLocalUiSettings,
      webSearchEngine: "litellm",
    }).webSearchEngine).toBe("native");
  });

  it("shows only the selected provider key while retaining automatic fallback", () => {
    const { rerender } = render(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings, webSearchEnabled: true, webSearchEngine: "exa" }}
        initialTab="keys"
        fasterWhisperModels={[]}
      />,
    );
    expect(screen.getByLabelText("Exa API Key", { exact: true })).toBeInTheDocument();
    expect(screen.queryByLabelText("Tavily API Key", { exact: true })).not.toBeInTheDocument();

    rerender(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings, webSearchEnabled: true, webSearchEngine: "tavily" }}
        initialTab="keys"
        fasterWhisperModels={[]}
      />,
    );
    expect(screen.queryByLabelText("Exa API Key", { exact: true })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Tavily API Key", { exact: true })).toBeInTheDocument();
  });

  it("keeps a typed Exa key in the password draft and saves only on blur", () => {
    const onChangeSetting = vi.fn();
    const onSaveWebSearchSettings = vi.fn();
    render(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings, webSearchEnabled: true, webSearchEngine: "exa" }}
        initialTab="keys"
        fasterWhisperModels={[]}
        onChangeSetting={onChangeSetting}
        onSaveWebSearchSettings={onSaveWebSearchSettings}
      />,
    );

    const field = screen.getByLabelText("Exa API Key", { exact: true });
    fireEvent.change(field, { target: { value: "exa-private-draft" } });
    expect(onChangeSetting).toHaveBeenLastCalledWith("exaApiKey", "exa-private-draft");
    expect(onSaveWebSearchSettings).not.toHaveBeenCalled();
    expect(screen.queryByText("exa-private-draft", { exact: true })).toBeNull();

    fireEvent.blur(field);
    expect(onSaveWebSearchSettings).toHaveBeenCalledTimes(1);
  });

  it("keeps Exa and Tavily secrets behind explicit save options and maps masked status", async () => {
    const fetchJson = vi.fn()
      .mockResolvedValueOnce(settingsPayload())
      .mockResolvedValueOnce(settingsPayload());
    const api = createLocalWorkspaceApi({ fetchJson });

    const loaded = await api.loadWorkspaceSettings();
    expect(loaded).toMatchObject({
      webSearchEngine: "auto",
      hasExaApiKey: true,
      exaApiKeyMasked: "exa-••••saved",
      exaApiKey: "",
      hasTavilyApiKey: true,
      tavilyApiKeyMasked: "tvly-••••saved",
      tavilyApiKey: "",
    });

    const normalized = normalizeUiSettings({
      ...defaultLocalUiSettings,
      webSearchEngine: "exa",
      exaApiKey: "exa-draft",
      tavilyApiKey: "tvly-draft",
    });
    await api.updateWorkspaceSettings(normalized, {
      includeExaApiKey: true,
      includeTavilyApiKey: true,
    });
    const requestBody = JSON.parse(fetchJson.mock.calls[1][1].body);
    expect(requestBody).toMatchObject({
      web_search_engine: "exa",
      exa_api_key: "exa-draft",
      tavily_api_key: "tvly-draft",
    });
  });

  it("does not send provider keys during ordinary workspace setting writes", async () => {
    const fetchJson = vi.fn().mockResolvedValueOnce(settingsPayload());
    const api = createLocalWorkspaceApi({ fetchJson });

    await api.updateWorkspaceSettings({
      ...defaultLocalUiSettings,
      webSearchEnabled: true,
      exaApiKey: "exa-draft",
      tavilyApiKey: "tvly-draft",
    });
    const requestBody = JSON.parse(fetchJson.mock.calls[0][1].body);
    expect(requestBody).not.toHaveProperty("exa_api_key");
    expect(requestBody).not.toHaveProperty("tavily_api_key");
  });

  it("confirms only the secret keys that this write actually submitted", async () => {
    const dispatch = {};
    markSettingsDraft(dispatch, "asrApiKey");
    markSettingsDraft(dispatch, "exaApiKey");
    markSettingsDraft(dispatch, "tavilyApiKey");

    await runSettingsWrite(
      dispatch,
      "workspace",
      async () => ({ webSearchEngine: "exa" }),
      { acceptedSecretKeys: ["exaApiKey"] },
    );

    const confirmed = getSettingsWriteState(dispatch).workspaceConfirmedDrafts;
    expect(confirmed).toHaveProperty("exaApiKey");
    expect(confirmed).not.toHaveProperty("asrApiKey");
    expect(confirmed).not.toHaveProperty("tavilyApiKey");
  });
});
