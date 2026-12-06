import { Suspense, lazy, useEffect, useId, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { popScaleVariant, blurVariant } from "@alpha03123/vsummary-workspace-ui";
import { Settings2, Cpu, Key, FileText, X, LoaderCircle, Download, Check, RefreshCw, HardDrive, BookOpen, Archive } from "lucide-react";
import {
  WorkspaceProviderSelect,
  WorkspaceSegmentedControl,
  WorkspaceMultiSelect,
  WorkspaceSelect,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
  WorkspaceDialog,
  UI_STYLE_PRESETS,
  useUiStyle,
} from "@alpha03123/vsummary-workspace-ui";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "../model/modelDownloadMessages";
import { MAX_VISUAL_INPUT_IMAGES, clampVisualInputImages } from "../model/workspaceSettingLimits";
import { WorkspaceLegacyMigrationPanel } from "./WorkspaceLegacyMigrationPanel";
import { WorkspaceStoragePanel } from "./WorkspaceStoragePanel";
import { ModelDownloadLocation, ModelDownloadState } from "./ModelDownloadProgress";
import "./workspaceSettings.css";

const WorkspaceBackupWizard = lazy(() => import("./WorkspaceBackupWizard").then((module) => ({ default: module.WorkspaceBackupWizard })));

const SETTINGS_TABS = [
  { id: "general", label: "常规与显示", shortLabel: "常规显示", description: "外观、阅读和交互偏好", icon: Settings2 },
  { id: "reading", label: "阅读", description: "当前账号的正文字号、行间距与行宽", icon: BookOpen },
  { id: "ai", label: "AI 总结能力", shortLabel: "AI 总结", description: "控制总结流程与本机模型", icon: Cpu },
  { id: "rag", label: "对话管理", description: "回答偏好、检索与证据设置", icon: FileText },
  { id: "keys", label: "模型供应商", shortLabel: "供应商", description: "连接模型服务，管理授权与能力", icon: Key },
  { id: "network", label: "下载管理", description: "下载来源、本地模型与完整性校验", icon: Download },
  { id: "storage", label: "存储与缓存", shortLabel: "存储缓存", description: "核对磁盘、数据目录与可安全清理的缓存", icon: HardDrive },
  { id: "backup", label: "备份与恢复", shortLabel: "备份恢复", description: "完整备份只读预检向导与独立演练恢复预览", icon: Archive },
  { id: "update", label: "应用更新", description: "应用版本、增量更新与旧数据迁移", icon: RefreshCw },
];

const WEB_SEARCH_ENGINE_OPTIONS = [
  { id: "auto", label: "自动路由（推荐）" },
  { id: "exa", label: "Exa" },
  { id: "tavily", label: "Tavily" },
  { id: "bing", label: "Bing RSS（免 Key）" },
  { id: "native", label: "模型原生（需供应商支持）" },
];

function SettingHint({ summary, detail }) {
  return <><span className="block">{summary}</span><span className="mt-1 block text-[11px] leading-relaxed text-faint">{detail}</span></>;
}

function SettingsSection({ title, description, children }) {
  const identity = useId();
  return <section className="workspace-settings-section" aria-labelledby={identity}>
    <header className="workspace-settings-section-heading">
      <h4 id={identity}>{title}</h4>
      {description ? <p>{description}</p> : null}
    </header>
    <div className="workspace-settings-section-fields">{children}</div>
  </section>;
}

export function WorkspaceSettingsPanel({
  ui,
  initialTab = "general",
  readerPreferencesPanel = null,
  fasterWhisperModels,
  fasterWhisperModelsLoading,
  fasterWhisperModelsError = "",
  ragModels = [],
  ragModelsLoading = false,
  ragModelsError = "",
  downloadingRagModelKey = null,
  downloadingModelId,
  modelDownloadsById = {},
  modelDownloadStatus = null,
  modelDownloadProgress,
  modelDownloadErrorModelId = null,
  modelDownloadError = null,
  onChangeSetting,
  onOpenUsagePage,
  onSaveProviderSettings,
  onSelectProviderModel,
  onDiscoverProviderModels,
  onSaveApiKey,
  onSaveAsrSettings,
  onSaveWebSearchSettings,
  onRevealAsrApiKey,
  onTestAsrConnection,
  onRevealOpenaiApiKey,
  onTestProviderConnection,
  onDownloadFasterWhisperModel,
  onCancelFasterWhisperModelDownload,
  onDownloadRagModel,
  onCancelRagModelDownload,
  onCheckApplicationUpdate,
  onScheduleApplicationUpdate,
  onSelectLegacyMigrationSource,
  onInspectLegacyMigration,
  onCreateLegacyMigrationRun,
  onStartLegacyMigrationRun,
  onLoadLegacyMigrationRun,
  onLoadLatestLegacyMigrationRun,
  onCancelLegacyMigrationRun,
  onResetSettings,
  onClose,
}) {
  const reduceMotion = useReducedMotion();
  const [uiStyle, setUiStyle] = useUiStyle();
  const previewDark =
    ui.theme === "dark" ||
    (ui.theme === "system" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [activeTab, setActiveTab] = useState(() => SETTINGS_TABS.some((tab) => tab.id === initialTab) ? initialTab : "general");
  const contentRef = useRef(null);
  const tabRefs = useRef({});
  const panelIdentity = useId();
  const activeCategory = SETTINGS_TABS.find((tab) => tab.id === activeTab);
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [confirmDownloadModelId, setConfirmDownloadModelId] = useState(null);
  const [showApiKeyValue, setShowApiKeyValue] = useState(false);
  const [showAsrApiKeyValue, setShowAsrApiKeyValue] = useState(false);
  const [apiKeyRevealLoading, setApiKeyRevealLoading] = useState(false);
  const [asrApiKeyRevealLoading, setAsrApiKeyRevealLoading] = useState(false);
  const [providerTest, setProviderTest] = useState({ status: "idle", message: "" });
  const [asrTest, setAsrTest] = useState({ status: "idle", message: "" });
  const [detectedProviderModels, setDetectedProviderModels] = useState([]);
  const [providerModelDiscovery, setProviderModelDiscovery] = useState("idle");
  const [providerModelDiscoveryError, setProviderModelDiscoveryError] = useState("");
  const [applicationUpdate, setApplicationUpdate] = useState({ status: "checking", detail: "正在检查应用版本...", data: null });
  const [showUpdateConfirm, setShowUpdateConfirm] = useState(false);
  const [restartCountdown, setRestartCountdown] = useState(null);
  const isOllamaProvider = ui.llmProvider === "ollama";
  const hasApiKey = ui.hasOpenaiApiKey;
  const draftApiKey = ui.openaiApiKey.trim();
  const apiKeyDisplayValue = draftApiKey
    ? (showApiKeyValue ? draftApiKey : ui.openaiApiKeyMasked || "待保存的新密钥")
    : ui.openaiApiKeyMasked;
  const apiKeyStatus = draftApiKey || ui.openaiApiKeyMasked;
  const currentAsrProvider = ["faster_whisper", "whisper_cpp", "aliyun_bailian"].includes(ui.asrProvider)
    ? ui.asrProvider
    : "faster_whisper";
  const asrCloudModel = ui.asrCloudModel || "paraformer-v2";
  const asrBaseUrl = ui.asrBaseUrl || "https://dashscope.aliyuncs.com";
  const draftAsrApiKey = (ui.asrApiKey || "").trim();
  const asrApiKeyMasked = ui.asrApiKeyMasked || "";
  const asrApiKeyDisplayValue = draftAsrApiKey
    ? (showAsrApiKeyValue ? draftAsrApiKey : asrApiKeyMasked || "待保存的新密钥")
    : asrApiKeyMasked;
  const asrApiKeyStatus = draftAsrApiKey || asrApiKeyMasked;
  const draftTavilyApiKey = (ui.tavilyApiKey || "").trim();
  const tavilyApiKeyMasked = ui.tavilyApiKeyMasked || "";
  const draftExaApiKey = (ui.exaApiKey || "").trim();
  const exaApiKeyMasked = ui.exaApiKeyMasked || "";
  const webSearchEngine = ["auto", "exa", "tavily", "bing", "native"].includes(ui.webSearchEngine)
    ? ui.webSearchEngine
    : "auto";
  const showExaSettings = webSearchEngine === "auto" || webSearchEngine === "exa";
  const showTavilySettings = webSearchEngine === "auto" || webSearchEngine === "tavily";
  const webSearchEngineDescription = {
    auto: "默认顺序：Exa → Tavily → Bing RSS → 模型原生；任一通道不可用时自动切换，避免联网搜索瘫痪。",
    exa: "优先使用 Exa；未配置 Key 或请求失败时自动回落 Tavily、Bing RSS 和模型原生。",
    tavily: "优先使用 Tavily；未配置 Key 或请求失败时自动回落 Bing RSS 和模型原生。",
    bing: "使用公开 Bing RSS，不需要 API Key；响应速度和稳定性略低于 Tavily。",
    native: "使用模型供应商原生 web_search_options；不支持时会自动回落 Bing RSS。",
  }[webSearchEngine];
  const runtimeCapabilities = ui.runtimeCapabilities;
  const fasterWhisperAvailable = runtimeCapabilities?.fasterWhisperAvailable !== false;
  const gpuEmbeddingAvailable = runtimeCapabilities?.gpuEmbeddingAvailable !== false;
  const unavailableReason = runtimeCapabilities?.unavailableReason || "当前运行环境不支持 NVIDIA CUDA 加速。";
  const rerankerModel = ragModels.find((model) => model.key === "reranker") ?? null;
  const rerankerNeedsDownload = rerankerModel != null && !rerankerModel.downloaded;
  const isRerankerDownloading = (
    rerankerModel?.status === "running" ||
    rerankerModel?.status === "cancelling" ||
    downloadingRagModelKey === "reranker"
  );
  const effectiveRerankEnabled = !rerankerNeedsDownload && ui.ragRerankEnabled;
  const visualInputOptions = [
    { id: "none", label: "关闭" },
    {
      id: "evidence",
      label: "标准",
      disabled: !ui.aiSummaryMultimodalEnabled,
      disabledReason: "需先开启 AI 概括多模态以生成画面证据。",
    },
    {
      id: "frames",
      label: "精细",
    },
  ];
  const providerModelOptions = [...new Set([...detectedProviderModels, ui.openaiModel].filter(Boolean))]
    .map((model) => ({ id: model, label: model }));
  const isProviderModelSelectActive = providerModelDiscovery === "ready";
  useEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
    tabRefs.current[activeTab]?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "auto" });
  }, [activeTab]);

  const selectCategory = (categoryId) => {
    setConfirmDownloadModelId(null);
    setActiveTab(categoryId);
  };

  const handleCategoryKeyDown = (event, categoryId) => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === categoryId);
    let nextIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (currentIndex + 1) % SETTINGS_TABS.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = SETTINGS_TABS.length - 1;
    else return;
    event.preventDefault();
    const nextCategory = SETTINGS_TABS[nextIndex];
    selectCategory(nextCategory.id);
    tabRefs.current[nextCategory.id]?.focus();
  };
  const saveProviderSettingsOnEnter = (event) => {
    if (event.key !== "Enter" || typeof onSaveProviderSettings !== "function") {
      return;
    }
    event.preventDefault();
    onSaveProviderSettings();
  };
  const handleProviderModelDiscovery = async () => {
    if (isProviderModelSelectActive) {
      setProviderModelDiscovery("idle");
      setDetectedProviderModels([]);
      setProviderModelDiscoveryError("");
      return;
    }
    if (typeof onDiscoverProviderModels !== "function") {
      return;
    }
    setProviderModelDiscovery("loading");
    setProviderModelDiscoveryError("");
    try {
      const models = await onDiscoverProviderModels();
      setDetectedProviderModels(models);
      setProviderModelDiscovery("ready");
    } catch (error) {
      setProviderModelDiscovery("idle");
      setProviderModelDiscoveryError(error instanceof Error ? error.message : "模型探测失败");
    }
  };
  const providerOptions = [
    { id: "openai", label: "openai", group: "官方", description: "OpenAI 官方 API；大多数中转站也兼容" },
    { id: "anthropic", label: "anthropic", group: "官方", description: "Anthropic Claude 官方 API" },
    { id: "gemini", label: "gemini", group: "官方", description: "Google Gemini 官方 API" },
    { id: "deepseek", label: "deepseek", group: "官方", description: "DeepSeek 官方 API" },
    { id: "xai", label: "xai", group: "官方", description: "xAI Grok 官方 API" },
    { id: "mistral", label: "mistral", group: "官方", description: "Mistral AI 官方 API" },
    { id: "volcengine", label: "volcengine (字节)", group: "官方", description: "火山引擎豆包官方通道" },
    { id: "azure", label: "azure", group: "平台", description: "Azure OpenAI，微软云托管通道" },
    { id: "vertex_ai", label: "vertex_ai", group: "平台", description: "Google Cloud Vertex AI，谷歌云托管通道" },
    { id: "bedrock", label: "bedrock", group: "平台", description: "AWS Bedrock，亚马逊云托管模型平台" },
    { id: "groq", label: "groq", group: "平台", description: "Groq 高速推理平台" },
    { id: "perplexity", label: "perplexity", group: "平台", description: "Perplexity AI 搜索增强平台，支持联网搜索" },
    { id: "openrouter", label: "openrouter", group: "平台", description: "OpenRouter 模型路由平台，支持数百个模型" },
    { id: "ollama", label: "ollama", group: "本地", description: "本地运行，Ollama 默认接口" },
    { id: "lm_studio", label: "lm_studio", group: "本地", description: "本地运行，LM Studio 内置服务器" },
  ];

  const checkApplicationUpdate = async () => {
    if (typeof onCheckApplicationUpdate !== "function") {
      return;
    }
    setApplicationUpdate((current) => ({ ...current, status: "checking", detail: "正在检查应用版本..." }));
    try {
      const data = await onCheckApplicationUpdate();
      setApplicationUpdate({ status: data.installationKind === "source" ? "source" : data.updateAvailable ? "available" : "current", detail: data.message, data });
    } catch (error) {
      setApplicationUpdate({ status: "failed", detail: error instanceof Error ? error.message : "检查更新失败", data: null });
    }
  };

  useEffect(() => {
    void checkApplicationUpdate();
  }, []);

  useEffect(() => {
    if (!Number.isInteger(restartCountdown) || restartCountdown <= 0) {
      return undefined;
    }
    const timer = window.setTimeout(() => setRestartCountdown((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [restartCountdown]);

  const confirmApplicationUpdate = async () => {
    if (typeof onScheduleApplicationUpdate !== "function") {
      return;
    }
    setShowUpdateConfirm(false);
    setApplicationUpdate((current) => ({ ...current, status: "applying", detail: "正在准备更新文件..." }));
    try {
      const result = await onScheduleApplicationUpdate();
      setRestartCountdown(result.restartAfterSeconds);
      setApplicationUpdate((current) => ({
        ...current,
        status: "completed",
        detail: `更新文件已准备，${result.restartAfterSeconds}s 后重启应用。`,
        data: { ...current.data, latestVersion: result.targetVersion },
      }));
    } catch (error) {
      setApplicationUpdate((current) => ({ ...current, status: "failed", detail: error instanceof Error ? error.message : "更新安排失败" }));
    }
  };

  return (
    <motion.section
      variants={reduceMotion ? undefined : popScaleVariant}
      initial={reduceMotion ? false : "initial"}
      animate={reduceMotion ? { opacity: 1, scale: 1 } : "animate"}
      exit={reduceMotion ? { opacity: 1 } : "exit"}
      transition={reduceMotion ? { duration: 0 } : undefined}
      className="workspace-settings-shell workspace-settings-local workspace-elevated-panel pointer-events-auto flex w-full max-w-4xl overflow-hidden rounded-xl border border-line bg-surface"
      aria-label="界面设置"
    >
      {/* Sidebar */}
      <div className="workspace-settings-sidebar relative z-20 flex w-[224px] shrink-0 flex-col border-r border-line/80 bg-canvas p-4">
        <div className="workspace-settings-brand mb-5 mt-1 px-2.5">
          <h2 style={{ fontFamily: "var(--font-editorial)" }} className="text-[21px] font-semibold tracking-[-0.02em] text-strong">设置</h2>
        </div>
        <nav className="workspace-settings-tabs flex flex-1 flex-col gap-0.5" aria-label="设置分类">
          {SETTINGS_TABS.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(element) => { tabRefs.current[tab.id] = element; }}
                type="button"
                onClick={() => selectCategory(tab.id)}
                onKeyDown={(event) => handleCategoryKeyDown(event, tab.id)}
                aria-pressed={isActive}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                aria-controls={`${panelIdentity}-content`}
                tabIndex={isActive ? 0 : -1}
                className={`workspace-settings-tab relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${isActive
                  ? "bg-accent/10 text-accent"
                  : "text-subtle hover:bg-soft/75 hover:text-strong"
                  }`}
              >
                <Icon size={15} aria-hidden="true" strokeWidth={isActive ? 1.9 : 1.65} className={isActive ? "text-accent" : "text-faint"} />
                <span className="workspace-settings-category-full">{tab.label}</span>
                <span className="workspace-settings-category-short">{tab.shortLabel ?? tab.label}</span>
              </button>
            )
          })}
        </nav>
      </div>

      {/* Main Content Area */}
      <div className="workspace-settings-main flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
        <header className="workspace-settings-header flex shrink-0 items-start justify-between gap-4 border-b border-line/70 px-6 py-5 md:px-9">
          <div className="min-w-0">
            <h3 id={`${panelIdentity}-heading`} style={{ fontFamily: "var(--font-editorial)" }} className="text-[24px] font-semibold tracking-[-0.02em] text-strong">{activeCategory.label}</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-subtle">{activeCategory.description}</p>
          </div>
          <button
            type="button"
            className="workspace-settings-close inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-line/80 bg-surface/80 text-subtle transition-colors hover:bg-surface hover:text-strong"
            onClick={onClose}
            aria-label="关闭面板"
          >
            <X size={18} />
          </button>
        </header>

        <div ref={contentRef} id={`${panelIdentity}-content`} data-workspace-settings-scroller role="region" aria-labelledby={`${panelIdentity}-heading`} className="workspace-settings-content flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        <div className="workspace-settings-body max-w-3xl px-6 py-6 md:px-9">
          <motion.div
            key={activeTab}
            variants={reduceMotion ? undefined : blurVariant}
            initial={reduceMotion ? false : "initial"}
            animate={reduceMotion ? { opacity: 1, filter: "none" } : "animate"}
            transition={reduceMotion ? { duration: 0 } : undefined}
            className="flex flex-col gap-5"
          >
            {activeTab === "reading" && (readerPreferencesPanel ?? <p className="text-sm text-subtle">当前连接暂不提供工作区阅读设置。</p>)}
            {activeTab === "storage" && <WorkspaceStoragePanel showHeader={false} onOpenBackupWizard={() => setActiveTab("backup")} />}
            {activeTab === "backup" && (
              <Suspense fallback={<p role="status" className="text-sm text-subtle">正在加载备份与恢复向导…</p>}>
                <WorkspaceBackupWizard />
              </Suspense>
            )}
            {activeTab === "general" && (
              <>
                <WorkspaceSettingRow
                  title="界面风格"
                  layout="stacked"
                  description="选择整体设计语言与配色体系，切换后立即生效并仅保存在当前浏览器。"
                >
                  <div className="workspace-style-gallery" role="group" aria-label="界面风格">
                    {UI_STYLE_PRESETS.map((preset) => {
                      const active = uiStyle === preset.id;
                      const swatch = previewDark ? preset.dark : preset.light;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={active}
                          data-style-preset={preset.id}
                          onClick={() => setUiStyle(preset.id)}
                          className={active ? "workspace-style-card is-active" : "workspace-style-card"}
                          style={{
                            "--preset-canvas": swatch.canvas,
                            "--preset-surface": swatch.surface,
                            "--preset-sunken": swatch.sunken,
                            "--preset-accent": swatch.accent,
                            "--preset-ink": swatch.ink,
                            "--preset-line": swatch.line,
                          }}
                        >
                          <span className="workspace-style-preview" aria-hidden="true">
                            <span className="workspace-style-preview-sidebar">
                              <span className="workspace-style-preview-dot" />
                              <span className="workspace-style-preview-nav is-active" />
                              <span className="workspace-style-preview-nav" />
                              <span className="workspace-style-preview-nav is-short" />
                            </span>
                            <span className="workspace-style-preview-main">
                              <span className="workspace-style-preview-bar">
                                <span className="workspace-style-preview-title" />
                                <span className="workspace-style-preview-pill" />
                              </span>
                              <span className="workspace-style-preview-cards">
                                <span className="workspace-style-preview-card">
                                  <span className="workspace-style-preview-line is-strong" />
                                  <span className="workspace-style-preview-line" />
                                </span>
                                <span className="workspace-style-preview-card">
                                  <span className="workspace-style-preview-line is-strong" />
                                  <span className="workspace-style-preview-line" />
                                </span>
                              </span>
                            </span>
                          </span>
                          <span className="workspace-style-meta">
                            <span className="workspace-style-header">
                              <span className="workspace-style-name">{preset.name}</span>
                              <span className="workspace-style-tag">{preset.english}</span>
                              <span className="workspace-style-check" aria-hidden="true">
                                <Check size={12} strokeWidth={2.75} />
                              </span>
                            </span>
                            <span className="workspace-style-desc">{preset.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </WorkspaceSettingRow>

                {/* Theme Setting */}
                <WorkspaceSettingRow
                  title="深色模式"
                  description="选择浅色、深色，或跟随系统。"
                >
                  <WorkspaceSegmentedControl
                    value={ui.theme}
                    options={[
                      { id: "system", label: "跟随系统" },
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("theme", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="显示关键收获"
                  layout="inline"
                  description="在章节后展示 AI 归纳的核心要点，可从原文页顶部直接跳转。"
                >
                  <WorkspaceToggleSwitch
                    ariaLabel="显示关键收获"
                    checked={ui.showTakeaways}
                    onChange={(value) => onChangeSetting("showTakeaways", value)}
                  />
                </WorkspaceSettingRow>

              </>
            )}

            {activeTab === "ai" && (
              <>
                <WorkspaceSettingRow
                  title="自动生成"
                  description="AI 整理逐字稿完成后自动生成导图或知识卡片。"
                  contentClassName="2xl:w-[340px] 2xl:flex-none"
                >
                  <WorkspaceMultiSelect
                    values={ui.autoGenerateArtifacts}
                    options={[
                      { id: "mindmap", label: "思维导图" },
                      { id: "knowledge_cards", label: "知识卡片" },
                    ]}
                    onChange={(nextValues) => onChangeSetting("autoGenerateArtifacts", nextValues)}
                  />
                </WorkspaceSettingRow>

                <SettingsSection title="语音转写" description="选择识别方式、模型与字幕处理选项。">
                <WorkspaceSettingRow
                  title="语音识别供应商"
                  layout="stacked"
                  description={
                    !fasterWhisperAvailable && currentAsrProvider === "faster_whisper"
                      ? `${unavailableReason} 请改用 whisper.cpp 或阿里云百炼。`
                      : currentAsrProvider === "aliyun_bailian"
                        ? "云端极速转写，无需依赖本地显卡或下载模型，开箱即用。"
                        : currentAsrProvider === "whisper_cpp"
                          ? "适用于 Mac (Metal)、AMD 显卡或纯 CPU 环境的本地引擎，跨平台兼容性好且资源占用低。"
                          : "基于 NVIDIA 显卡 (CUDA) 的高性能本地识别，数据完全保存在本机，速度与精度兼备（首次需下载模型）。"
                  }
                >
                  <WorkspaceSegmentedControl
                    className="workspace-settings-asr-options"
                    value={currentAsrProvider}
                    options={[
                      {
                        id: "faster_whisper",
                        label: "本地 faster-whisper",
                        disabled: !fasterWhisperAvailable,
                        disabledReason: unavailableReason,
                      },
                      { id: "whisper_cpp", label: "本地 whisper.cpp" },
                      { id: "aliyun_bailian", label: "阿里云百炼" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("asrProvider", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="AI 字幕预处理"
                  layout="inline"
                  description="识别完成后，结合视频标题与上下文校正专业术语、英文缩写和近音错词。会多消耗模型调用；判断不确定时保留原文，可随时关闭。"
                >
                  <WorkspaceToggleSwitch
                    ariaLabel="AI 字幕预处理"
                    checked={ui.transcriptEnhancementEnabled !== false}
                    onChange={(value) => onChangeSetting("transcriptEnhancementEnabled", value)}
                  />
                </WorkspaceSettingRow>

                {currentAsrProvider !== "aliyun_bailian" && (
                  <>
                    {currentAsrProvider === "faster_whisper" && (
                      <WorkspaceSettingRow
                        title="转写模式"
                        description="平衡语音转写的解码速度与文本识别准确率。"
                      >
                        <WorkspaceSegmentedControl
                          value={ui.transcriptionMode}
                          options={[
                            { id: "fast", label: "极速" },
                            { id: "balanced", label: "平衡" },
                            { id: "accurate", label: "高精度(建议)" },
                          ]}
                          onChange={(nextValue) => onChangeSetting("transcriptionMode", nextValue)}
                        />
                      </WorkspaceSettingRow>
                    )}

                    <WorkspaceSettingRow
                      title="语音模型质量"
                      layout="stacked"
                      description="选择本地识别模型规格，模型越大识别精度越高。"
                    >
                      <div className="w-full flex flex-col gap-3">
                        {fasterWhisperModelsError ? (
                          <p role="status" className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                            {fasterWhisperModelsError}
                          </p>
                        ) : null}
                        {fasterWhisperModelsLoading && !fasterWhisperModels.length ? (
                          <div className="flex items-center gap-2 text-sm text-subtle">
                            <LoaderCircle size={16} className="animate-spin" />
                            正在读取模型状态...
                          </div>
                        ) : !fasterWhisperModels.length && !fasterWhisperModelsError ? (
                          <p className="workspace-settings-empty-state" role="status">当前没有可用的本地语音模型，请重新打开设置读取模型列表。</p>
                        ) : (
                          fasterWhisperModels.map((model) => {
                            const needsConfirm = confirmDownloadModelId === model.id;
                            const isCurrent = ui.asrModelQuality === model.id;
                            const modelDownload = modelDownloadsById?.[model.id] ?? null;
                            const isCancelling =
                              modelDownload?.status === "cancelling" ||
                              model.status === "cancelling" ||
                              (downloadingModelId === model.id && modelDownloadStatus === "cancelling");
                            const isDownloading = !isCancelling && (
                              modelDownload?.status === "running" ||
                              model.status === "running" ||
                              (downloadingModelId === model.id && modelDownloadStatus === "running"));
                            const downloadFailed = !model.downloaded && (
                              modelDownload?.status === "failed" ||
                              model.status === "failed" ||
                              (modelDownloadErrorModelId === model.id && Boolean(modelDownloadError)));
                            const downloadProgress =
                              typeof modelDownload?.progress === "number"
                                ? modelDownload.progress
                                : downloadingModelId === model.id
                                  ? modelDownloadProgress
                                  : model.progress;
                            const downloadDetail = modelDownload?.detail ?? model.detail;
                            const isReady = model.downloaded === true;
                            return (
                              <div
                                key={model.id}
                                className={`rounded-xl border p-4 transition-colors ${downloadFailed
                                  ? "border-danger-border bg-danger-subtle/70"
                                  : isCurrent
                                    ? "border-accent/35 bg-accent/[0.05]"
                                    : "border-line"
                                  }`}
                              >
                                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <strong className="min-w-0 break-words text-sm font-bold text-strong">{model.label}</strong>
                                      {model.recommended ? (
                                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-bold text-accent">
                                          推荐
                                        </span>
                                      ) : null}
                                    </div>
                                    <ModelDownloadState
                                      progress={downloadProgress}
                                      downloading={isDownloading}
                                      cancelling={isCancelling}
                                      ready={isReady}
                                      failed={downloadFailed}
                                      readyText="本地模型已校验"
                                      idleText={isCurrent ? "当前默认模型，需先下载" : "尚未下载"}
                                      label={`${model.label} 下载进度`}
                                    />
                                    {downloadDetail ? <p className="mt-2 break-words text-xs leading-relaxed text-subtle">{downloadDetail}</p> : null}
                                    <ModelDownloadLocation path={model.local_path} />
                                    {downloadFailed ? (
                                      <p role="alert" className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
                                        {modelDownload?.error || model.error || (modelDownloadErrorModelId === model.id ? modelDownloadError : null) || MODEL_DOWNLOAD_FAILED_MESSAGE}
                                      </p>
                                    ) : null}
                                  </div>
                                  {isCancelling ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
                                    >
                                      取消中
                                    </button>
                                  ) : isDownloading ? (
                                    <button
                                      type="button"
                                      onClick={() => onCancelFasterWhisperModelDownload?.(model.id)}
                                      className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
                                    >
                                      取消下载
                                    </button>
                                  ) : isCurrent && isReady ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
                                    >
                                      使用中
                                    </button>
                                  ) : isReady ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDownloadModelId(null);
                                        onChangeSetting("asrModelQuality", model.id);
                                      }}
                                      className="rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent hover:bg-accent/90 transition-colors"
                                    >
                                      使用
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (downloadFailed || needsConfirm) {
                                          setConfirmDownloadModelId(null);
                                          onDownloadFasterWhisperModel(model.id);
                                          return;
                                        }
                                        setConfirmDownloadModelId(model.id);
                                      }}
                                      className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-colors ${needsConfirm
                                        ? "border border-warning-border text-warning hover:bg-warning/15"
                                        : "bg-inverse text-on-inverse hover:bg-inverse/90"
                                        }`}
                                    >
                                      <Download size={14} />
                                      {downloadFailed ? "重试下载" : needsConfirm ? "确认下载?" : (isCurrent ? "下载并使用" : "下载")}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </WorkspaceSettingRow>
                  </>
                )}

                {currentAsrProvider === "aliyun_bailian" && (
                  <WorkspaceSettingRow
                    title="阿里云百炼 ASR"
                    layout="stacked"
                    description="云端转写配置。API Key 只保存到本机 .env，不写入 settings.toml。"
                    contentClassName="2xl:flex-1"
                  >
                    <div className="w-full rounded-2xl border border-line bg-surface p-4">
                      <div className="grid gap-4">
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">模型</span>
                          <WorkspaceSelect
                            ariaLabel="阿里云百炼模型"
                            value={asrCloudModel}
                            options={[
                              { id: "paraformer-v2", label: "paraformer-v2" },
                            ]}
                            onChange={(nextValue) => onChangeSetting("asrCloudModel", nextValue)}
                            className="w-full"
                          />
                        </label>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">API 地址</span>
                          <WorkspaceTextInput
                            aria-label="阿里云百炼 API 地址"
                            value={asrBaseUrl}
                            onChange={(nextValue) => onChangeSetting("asrBaseUrl", nextValue)}
                            onBlur={() => onSaveAsrSettings?.()}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                onSaveAsrSettings?.();
                              }
                            }}
                            placeholder="https://dashscope.aliyuncs.com"
                            className="w-full"
                          />
                        </label>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">API Key</span>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <WorkspaceTextInput
                              aria-label="阿里云百炼 API Key"
                              value={ui.asrApiKey || ""}
                              onChange={(nextValue) => onChangeSetting("asrApiKey", nextValue)}
                              onBlur={() => onSaveAsrSettings?.()}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  onSaveAsrSettings?.();
                                }
                              }}
                              placeholder={ui.hasAsrApiKey ? "已保存" : "填写 DASHSCOPE_API_KEY"}
                              className="w-full"
                              type={showAsrApiKeyValue ? "text" : "password"}
                            />
                            <button
                              type="button"
                              disabled={asrApiKeyRevealLoading || !asrApiKeyStatus}
                              onClick={async () => {
                                if (!showAsrApiKeyValue && !draftAsrApiKey && ui.hasAsrApiKey) {
                                  setAsrApiKeyRevealLoading(true);
                                  const revealed = await onRevealAsrApiKey?.();
                                  setAsrApiKeyRevealLoading(false);
                                  if (!revealed) {
                                    return;
                                  }
                                }
                                setShowAsrApiKeyValue((value) => !value);
                              }}
                              className="rounded-xl border border-line px-3 py-2 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {asrApiKeyRevealLoading ? "读取中" : showAsrApiKeyValue ? "隐藏" : "显示"}
                            </button>
                            <button
                              type="button"
                              onClick={() => onSaveAsrSettings?.()}
                              className="rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90"
                            >
                              保存
                            </button>
                          </div>
                        </label>
                        {asrApiKeyStatus ? <p className="break-all text-xs leading-relaxed text-subtle [overflow-wrap:anywhere]">当前状态：{asrApiKeyDisplayValue}</p> : null}
                        <div>
                          <button
                            type="button"
                            disabled={asrTest.status === "testing"}
                            onClick={async () => {
                              if (typeof onTestAsrConnection !== "function") {
                                return;
                              }
                              setAsrTest({ status: "testing", message: "正在测试 ASR 连接..." });
                              const result = await onTestAsrConnection();
                              setAsrTest({
                                status: result?.ok ? "success" : "failed",
                                message: result?.message ?? "ASR 连接测试失败",
                              });
                            }}
                            className="w-full rounded-xl bg-inverse px-4 py-2.5 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {asrTest.status === "testing" ? "测试中..." : "测试 ASR 连接"}
                          </button>
                          {asrTest.message ? (
                            <div
                              className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${asrTest.status === "success"
                                ? "border-success-border bg-success-subtle text-success"
                                : asrTest.status === "failed"
                                  ? "border-danger-border bg-danger-subtle text-danger"
                                  : "border-line bg-muted text-subtle"
                                }`}
                            >
                              <span className="min-w-0 flex-1">{asrTest.message}</span>
                              <button
                                type="button"
                                onClick={() => setAsrTest({ status: "idle", message: "" })}
                                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-surface/70 hover:opacity-100"
                                title="关闭测试结果"
                                aria-label="关闭测试结果"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </WorkspaceSettingRow>
                )}
                </SettingsSection>

                <SettingsSection title="画面与配图" description="分别控制逐字稿、概括和学习资料的图像输入。">
                <WorkspaceSettingRow
                  title="逐字稿配图"
                  description={<SettingHint summary="每章配一张回看截图。" detail="不改变正文详略，也不让 AI 读图。" />}
                >
                  <WorkspaceSegmentedControl
                    value={ui.chapterVisualMode}
                    options={[
                      { id: "off", label: "不生成" },
                      { id: "screenshots", label: "生成截图" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("chapterVisualMode", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="AI 概括配图"
                  description={<SettingHint summary="在概括正文插入回看截图。" detail="与 AI 读图独立；更多配图不等于更多解释。" />}
                >
                  <WorkspaceSegmentedControl
                    value={ui.noteVisualMode}
                    options={[
                      { id: "off", label: "关闭" },
                      { id: "screenshots", label: "自动配图" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("noteVisualMode", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="AI 概括多模态"
                  layout="inline"
                  description={<SettingHint summary="结合画面与完整原文理解课程。" detail="需视觉模型；抽样而非逐帧，小字可能无法识别。" />}
                >
                  <WorkspaceToggleSwitch
                    ariaLabel="AI 概括多模态"
                    checked={ui.aiSummaryMultimodalEnabled}
                    onChange={(value) => onChangeSetting("aiSummaryMultimodalEnabled", value)}
                  />
                </WorkspaceSettingRow>

                  {ui.aiSummaryMultimodalEnabled && (
                    <WorkspaceSettingRow
                      title="画面采样组数"
                      description={<SettingHint summary={`1–${MAX_VISUAL_INPUT_IMAGES} 组，默认 10；每组最多 9 帧。`} detail="20 组最多 180 帧，重复画面会去重。采样越多越耗时、用量越高；不控制文字详略。" />}
                    >
                      <WorkspaceTextInput
                        value={String(ui.maxVisualInputImages)}
                        onChange={(nextValue) => onChangeSetting("maxVisualInputImages", clampVisualInputImages(nextValue))}
                        placeholder="10"
                        className="w-full sm:w-[180px]"
                        type="number"
                        min={1}
                        max={MAX_VISUAL_INPUT_IMAGES}
                        step={1}
                        inputMode="numeric"
                      />
                    </WorkspaceSettingRow>
                  )}
                  <WorkspaceSettingRow
                    title="AI 概括配图上限"
                    description={<SettingHint summary="正文自动截图上限，默认 10。" detail="不强制插满；不影响 AI 读图或字数，手动插图不限。" />}
                  >
                    <WorkspaceTextInput
                      value={String(ui.noteMaxImages)}
                      onChange={(nextValue) => onChangeSetting("noteMaxImages", Number.parseInt(nextValue, 10) || 1)}
                      className="w-full sm:w-[180px]"
                      type="number"
                    />
                  </WorkspaceSettingRow>
                  <WorkspaceSettingRow
                    title="思维导图多模态输入"
                    description={<SettingHint summary="标准复用已有证据；精细重新读图。" detail="精细需视觉模型，通常更慢。生成均计用量，不控制文字详略。" />}
                  >
                    <WorkspaceSegmentedControl
                      value={ui.mindmapVisualInput}
                      options={visualInputOptions}
                      onChange={(nextValue) => onChangeSetting("mindmapVisualInput", nextValue)}
                    />
                  </WorkspaceSettingRow>
                  <WorkspaceSettingRow
                    title="知识卡片多模态输入"
                    description={<SettingHint summary="标准复用已有证据；精细重新读图。" detail="精细需视觉模型，以补充图表和代码。生成均计用量，不控制卡片字数。" />}
                  >
                    <WorkspaceSegmentedControl
                      value={ui.cardsVisualInput}
                      options={visualInputOptions}
                      onChange={(nextValue) => onChangeSetting("cardsVisualInput", nextValue)}
                    />
                  </WorkspaceSettingRow>
                </SettingsSection>
                <SettingsSection title="处理性能" description="根据设备与模型服务的并发能力设置。">
                  <WorkspaceSettingRow
                    title="视频并行处理数"
                    description={<SettingHint summary="同时处理的视频数，不影响内容详略。" detail="过高可能触发限流，反而降低单任务速度。" />}
                  >
                    <WorkspaceTextInput
                      value={String(ui.videoGenerationConcurrency)}
                      onChange={(nextValue) => onChangeSetting("videoGenerationConcurrency", Number.parseInt(nextValue, 10) || 1)}
                      placeholder="1"
                      className="w-full sm:w-[180px]"
                      type="number"
                    />
                  </WorkspaceSettingRow>
                </SettingsSection>

              </>
            )}

            {activeTab === "rag" && (
              <>
                <SettingsSection title="回答偏好" description="设置对话长度、模型上下文和个人提示词。">
                <WorkspaceSettingRow
                  title="回复长度"
                  description={<SettingHint summary="仅控制 AI 对话回答的详略。" detail="不影响概括、导读、思维导图或卡片；概括请在生成时选择写法。" />}
                >
                  <WorkspaceSegmentedControl
                    value={ui.answerDetailLevel}
                    options={[
                      { id: "short", label: "短" },
                      { id: "medium", label: "中" },
                      { id: "long", label: "长" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("answerDetailLevel", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="上下文大小"
                  description={<SettingHint summary="模型单次的输入与输出容量。" detail="按供应商真实窗口填写；调大不会自动写得更细。" />}
                >
                  <WorkspaceTextInput
                    value={String(ui.windowTokens)}
                    onChange={(nextValue) => onChangeSetting("windowTokens", Number.parseInt(nextValue, 10) || 1)}
                    placeholder="1000000"
                    className="w-full sm:w-[180px]"
                    type="number"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="用户提示词"
                  layout="stacked"
                  description="自定义修改对话输出偏好"
                  contentClassName="2xl:flex-1"
                >
                  <textarea
                    aria-label="用户提示词"
                    value={ui.talkCustomPrompt}
                    onChange={(event) => onChangeSetting("talkCustomPrompt", event.target.value)}
                    placeholder="如：回答时先给结论，再用表格对比关键概念。"
                    rows={5}
                    className="block w-full min-w-0 resize-y rounded-xl border border-line bg-surface px-4 py-2.5 text-sm leading-6 text-strong outline-none focus:border-accent"
                  />
                </WorkspaceSettingRow>

                </SettingsSection>
                <SettingsSection title="检索与证据" description="控制检索使用的硬件、重排序和引用数量。">
                  <WorkspaceSettingRow
                    title="检索硬件引擎"
                    description="选择向量检索的硬件计算引擎（CPU / GPU / 自动）。"
                  >
                    <WorkspaceSegmentedControl
                      value={ui.ragEmbeddingDevice}
                      options={[
                        { id: "cpu", label: "CPU" },
                        { id: "gpu", label: "GPU", disabled: !gpuEmbeddingAvailable, disabledReason: unavailableReason },
                        { id: "auto", label: "自动" },
                      ]}
                      onChange={(nextValue) => onChangeSetting("ragEmbeddingDevice", nextValue)}
                    />
                  </WorkspaceSettingRow>

                  <WorkspaceSettingRow
                    title="开启 RAG 重排序模型"
                    layout="inline"
                    description={rerankerNeedsDownload ? "重排序模型尚未下载，下载前不能开启 reranking。" : "开启后将对检索到的资料进行二次精细筛选，提高回答准确度（响应时间略增）。"}
                  >
                    <div className="flex flex-col items-end gap-2">
                      <WorkspaceToggleSwitch
                        ariaLabel="开启 RAG 重排序模型"
                        checked={effectiveRerankEnabled}
                        disabled={rerankerNeedsDownload}
                        onChange={(value) => onChangeSetting("ragRerankEnabled", value)}
                      />
                      {rerankerNeedsDownload ? (
                        <button type="button" onClick={() => onDownloadRagModel("reranker")} disabled={isRerankerDownloading} className="inline-flex items-center gap-2 rounded-xl bg-inverse px-3 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50">
                          <Download size={14} /> 下载重排序模型
                        </button>
                      ) : null}
                    </div>
                  </WorkspaceSettingRow>

                  <WorkspaceSettingRow
                    title="RAG 证据数量"
                    description={effectiveRerankEnabled ? `参考资料的引用数量。将从初步检索到的 ${ui.ragMaxHits * 4} 条候选段落中，精选最相关的 ${ui.ragMaxHits} 条作为回答依据。` : `参考资料的引用数量。当前直接从检索结果中选取 ${ui.ragMaxHits} 条作为回答依据。`}
                  >
                    <WorkspaceTextInput value={String(ui.ragMaxHits)} onChange={(nextValue) => onChangeSetting("ragMaxHits", Number.parseInt(nextValue, 10) || 1)} placeholder="5" className="w-full sm:w-[180px]" type="number" />
                  </WorkspaceSettingRow>
                </SettingsSection>
              </>
            )}

            {activeTab === "keys" && (
              <>
                <SettingsSection title="模型连接" description="配置模型服务地址、授权及连接测试。">
                <WorkspaceSettingRow
                  title="模型协议"
                  description="选择模型服务商对接协议（第三方中转接口通常选择 openai）。"
                >
                  <WorkspaceProviderSelect
                    value={ui.llmProvider}
                    options={providerOptions}
                    onChange={(nextValue) => onChangeSetting("llmProvider", nextValue)}
                    className="w-full sm:w-[280px]"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="API 根地址"
                  description="自定义服务商的 API 基础 URL（留空则默认使用官方地址）。"
                >
                  <div className="w-full sm:w-[340px]">
                    <WorkspaceTextInput
                      value={ui.openaiBaseUrl}
                      onChange={(nextValue) => onChangeSetting("openaiBaseUrl", nextValue)}
                      onBlur={onSaveProviderSettings}
                      onKeyDown={saveProviderSettingsOnEnter}
                      placeholder="默认指向官方地址"
                      className="w-full"
                    />
                  </div>
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="模型名称"
                  description="可探测当前可用模型并选择，或手动填写模型ID。"
                >
                  <div className="flex w-full flex-col gap-2 sm:w-[340px] sm:flex-row sm:items-center">
                    {isProviderModelSelectActive ? (
                      <WorkspaceProviderSelect
                        value={ui.openaiModel}
                        options={providerModelOptions}
                        onChange={(nextValue) => {
                          if (typeof onSelectProviderModel === "function") {
                            onSelectProviderModel(nextValue);
                            return;
                          }
                          onChangeSetting("openaiModel", nextValue);
                        }}
                        className="w-full min-w-0 flex-1"
                        hideGroupLabels
                        ariaLabel="模型名称"
                      />
                    ) : (
                      <WorkspaceTextInput
                        value={ui.openaiModel}
                        onChange={(nextValue) => onChangeSetting("openaiModel", nextValue)}
                        onBlur={onSaveProviderSettings}
                        onKeyDown={saveProviderSettingsOnEnter}
                        placeholder="gpt-5.4"
                        className="w-full min-w-0 flex-1"
                      />
                    )}
                    <button
                      type="button"
                      onClick={handleProviderModelDiscovery}
                      disabled={providerModelDiscovery === "loading" || typeof onDiscoverProviderModels !== "function"}
                      aria-label={isProviderModelSelectActive ? "改为手动填写模型" : "探测模型"}
                      title={isProviderModelSelectActive ? "改为手动填写模型" : "探测模型"}
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-line px-3 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {providerModelDiscovery === "loading" ? (
                        <LoaderCircle size={15} className="animate-spin" />
                      ) : isProviderModelSelectActive ? (
                        <Check size={16} aria-hidden="true" />
                      ) : (
                        "探测模型"
                      )}
                    </button>
                  </div>
                  {providerModelDiscoveryError ? (
                    <p className="mt-2 text-xs font-semibold text-danger">{providerModelDiscoveryError}</p>
                  ) : null}
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="思考强度"
                  description="控制模型的思考深度"
                >
                  <WorkspaceSegmentedControl
                    value={ui.reasoningEffort}
                    options={[
                      { id: "none", label: "无" },
                      { id: "low", label: "低" },
                      { id: "medium", label: "中" },
                      { id: "high", label: "高" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("reasoningEffort", nextValue)}
                  />
                </WorkspaceSettingRow>

                {!isOllamaProvider ? (
                  <WorkspaceSettingRow
                    title="API Key"
                    layout="stacked"
                    description="访问大语言模型服务所需的授权 API 密钥。"
                    contentClassName="2xl:w-full 2xl:flex-1 2xl:shrink"
                  >
                    <div className="w-full min-w-0 max-w-full rounded-2xl border border-line bg-surface px-4 py-3">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className={`text-sm font-semibold ${hasApiKey ? "text-success" : "text-subtle"}`}>
                            {hasApiKey ? "已配置" : "未配置"}
                          </p>
                          {apiKeyStatus ? (
                            <p className="mt-1 max-w-full break-all text-xs text-subtle [overflow-wrap:anywhere]">
                              当前状态：{apiKeyDisplayValue}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (showApiKeyValue) {
                              setShowApiKeyValue(false);
                              return;
                            }
                            if (!draftApiKey && typeof onRevealOpenaiApiKey === "function") {
                              setApiKeyRevealLoading(true);
                              const revealedKey = await onRevealOpenaiApiKey();
                              setApiKeyRevealLoading(false);
                              if (!revealedKey) {
                                return;
                              }
                            }
                            setShowApiKeyValue(true);
                          }}
                          disabled={!apiKeyStatus || apiKeyRevealLoading}
                          className="w-full rounded-xl border border-line px-3 py-2 text-xs font-bold text-subtle transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                        >
                          {apiKeyRevealLoading ? "读取中..." : showApiKeyValue ? "隐藏" : "显示"}
                        </button>
                      </div>
                      {showApiKeyValue ? (
                        <textarea
                          aria-label="API Key"
                          value={ui.openaiApiKey}
                          onChange={(event) => onChangeSetting("openaiApiKey", event.target.value)}
                          placeholder={hasApiKey ? "输入新 Key 以覆盖现有配置" : "sk-..."}
                          rows={3}
                          className="mt-3 block w-full min-w-0 max-w-full resize-none overflow-y-auto break-all rounded-xl border border-line bg-surface px-4 py-2.5 font-mono text-sm leading-6 text-strong outline-none [overflow-wrap:anywhere] focus:border-accent"
                        />
                      ) : (
                        <WorkspaceTextInput
                          aria-label="API Key"
                          type="password"
                          value={ui.openaiApiKey}
                          onChange={(nextValue) => onChangeSetting("openaiApiKey", nextValue)}
                          placeholder={hasApiKey ? "输入新 Key 以覆盖现有配置" : "sk-..."}
                          className="mt-3 w-full min-w-0 dark:bg-sunken"
                        />
                      )}
                      <div className="mt-3 flex justify-end">
                        <button
                          type="button"
                          onClick={onSaveApiKey}
                          disabled={!ui.openaiApiKey.trim()}
                          className="w-full rounded-xl bg-inverse px-4 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                        >
                          保存 Key
                        </button>
                      </div>
                    </div>
                  </WorkspaceSettingRow>
                ) : null}

                <WorkspaceSettingRow
                  title="连接测试"
                  description="发起一次模型请求"
                >
                  <div className="w-full sm:w-[340px]">
                    <button
                      type="button"
                      onClick={async () => {
                        if (typeof onTestProviderConnection !== "function") {
                          return;
                        }
                        setProviderTest({ status: "testing", message: "正在测试模型连接..." });
                        const result = await onTestProviderConnection();
                        setProviderTest({
                          status: result?.ok ? "success" : "failed",
                          message: result?.message ?? "模型连接测试失败",
                        });
                      }}
                      disabled={providerTest.status === "testing"}
                      className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {providerTest.status === "testing" ? "测试中..." : "测试"}
                    </button>
                    {providerTest.message ? (
                      <div
                        className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${providerTest.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : providerTest.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                          }`}
                      >
                        <span className="min-w-0 flex-1">{providerTest.message}</span>
                        <button
                          type="button"
                          onClick={() => setProviderTest({ status: "idle", message: "" })}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-surface/70 hover:opacity-100"
                          title="关闭测试结果"
                          aria-label="关闭测试结果"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </WorkspaceSettingRow>

                </SettingsSection>
                <SettingsSection title="联网搜索" description="配置搜索来源及其访问授权。">
                <WorkspaceSettingRow
                  title="联网搜索"
                  layout="inline"
                  description="开启后，Agent 仅在本地内容缺失或你明确要求联网时才会使用联网搜索。自动路由不依赖单一模型供应商的搜索能力。"
                >
                  <WorkspaceToggleSwitch
                    ariaLabel="联网搜索"
                    checked={ui.webSearchEnabled}
                    onChange={(value) => onChangeSetting("webSearchEnabled", value)}
                  />
                </WorkspaceSettingRow>

                {ui.webSearchEnabled && (
                  <WorkspaceSettingRow
                    title="搜索来源"
                    description={webSearchEngineDescription}
                  >
                    <WorkspaceSelect
                      value={webSearchEngine}
                      onChange={(nextValue) => onChangeSetting("webSearchEngine", nextValue)}
                      options={WEB_SEARCH_ENGINE_OPTIONS}
                      ariaLabel="搜索来源"
                      className="w-full sm:w-[340px]"
                    />
                  </WorkspaceSettingRow>
                )}

                {ui.webSearchEnabled && showExaSettings && (
                  <WorkspaceSettingRow
                    title="Exa API Key"
                    description="可选。填写后 Exa 作为首选搜索，并在失败时自动切换 Tavily、Bing RSS 与模型原生。"
                  >
                    <div className="w-full sm:w-[340px]">
                      <WorkspaceTextInput
                        value={ui.exaApiKey || ""}
                        onChange={(nextValue) => onChangeSetting("exaApiKey", nextValue)}
                        onBlur={() => onSaveWebSearchSettings?.()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            onSaveWebSearchSettings?.();
                          }
                        }}
                        type="password"
                        placeholder={ui.hasExaApiKey ? `已保存 ${exaApiKeyMasked || "Exa Key"}` : "粘贴 Exa API Key"}
                        ariaLabel="Exa API Key"
                        className="w-full"
                      />
                      <p className={`mt-2 text-[11px] font-semibold ${draftExaApiKey || ui.hasExaApiKey ? "text-success" : "text-subtle"}`}>
                        {draftExaApiKey
                          ? "正在编辑新 Key，按 Enter 或移出输入框保存。"
                          : ui.hasExaApiKey
                            ? "已配置 Exa Key；留空保存不会覆盖现有密钥。"
                            : "未配置 Exa Key，自动路由会从 Tavily 或 Bing RSS 开始。"}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                        Exa Key 只存本机 .env，前端不会回显原文。
                      </p>
                    </div>
                  </WorkspaceSettingRow>
                )}

                {ui.webSearchEnabled && showTavilySettings && (
                  <WorkspaceSettingRow
                    title="Tavily API Key"
                    description="可选。填写后 Tavily 作为首选搜索；留空则自动使用 Bing RSS。密钥保存在本机 .env，不会写入配置文件。"
                  >
                    <div className="w-full sm:w-[340px]">
                      <WorkspaceTextInput
                        value={ui.tavilyApiKey || ""}
                        onChange={(nextValue) => onChangeSetting("tavilyApiKey", nextValue)}
                        onBlur={() => onSaveWebSearchSettings?.()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            onSaveWebSearchSettings?.();
                          }
                        }}
                        type="password"
                        placeholder={ui.hasTavilyApiKey ? `已保存 ${tavilyApiKeyMasked || "Tavily Key"}` : "粘贴 tvly-... 开头的 API Key"}
                        ariaLabel="Tavily API Key"
                        className="w-full"
                      />
                      <p className={`mt-2 text-[11px] font-semibold ${draftTavilyApiKey || ui.hasTavilyApiKey ? "text-success" : "text-subtle"}`}>
                        {draftTavilyApiKey
                          ? "正在编辑新 Key，按 Enter 或移出输入框保存。"
                          : ui.hasTavilyApiKey
                            ? "已配置 Tavily Key；留空保存不会覆盖现有密钥。"
                            : "未配置 Tavily Key，当前会自动使用 Bing RSS。"}
                      </p>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                        在 tavily.com 注册后可获得免费额度；Key 只存本机，前端不会回显原文。
                      </p>
                    </div>
                  </WorkspaceSettingRow>
                )}

                </SettingsSection>
                <WorkspaceSettingRow
                  title="API 用量统计"
                  description="查看真实 token 用量、供应商与模型分布。"
                >
                  <button
                    type="button"
                    onClick={onOpenUsagePage}
                    className="px-4 py-2.5 rounded-xl text-sm font-bold bg-accent text-on-accent shadow-sm hover:bg-accent-hover transition-colors"
                  >
                    打开用量统计
                  </button>
                </WorkspaceSettingRow>
              </>
            )}

            {activeTab === "network" && (
              <>
                <WorkspaceSettingRow
                  title="HuggingFace 镜像地址"
                  description="模型下载镜像地址。留空后保存将使用 HuggingFace 官方源。"
                >
                  <WorkspaceTextInput
                    value={ui.hfEndpoint}
                    onChange={(nextValue) => onChangeSetting("hfEndpoint", nextValue)}
                    onBlur={onSaveProviderSettings}
                    onKeyDown={saveProviderSettingsOnEnter}
                    placeholder="https://huggingface.co"
                    className="w-full sm:w-[340px]"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="RAG 检索模型"
                  layout="stacked"
                  description="系列对话需要嵌入模型；重排模型用于提高检索相关性，可在「对话管理」中启用。下载完成不等于已启用。"
                >
                  <div className="w-full flex flex-col gap-3">
                    {ragModelsError ? (
                      <p role="alert" className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-semibold text-danger">
                        {ragModelsError}
                      </p>
                    ) : null}
                    {ragModelsLoading && !ragModels.length ? (
                      <div className="flex items-center gap-2 text-sm text-subtle">
                        <LoaderCircle size={16} className="animate-spin" />
                        正在读取 RAG 模型状态...
                      </div>
                    ) : !ragModels.length && !ragModelsError ? (
                      <p className="workspace-settings-empty-state" role="status">当前没有可用的检索模型，请重新打开设置读取模型列表。</p>
                    ) : (
                      ragModels.map((model) => {
                        const isCancelling = model.status === "cancelling";
                        const isDownloading = !isCancelling && (
                          model.status === "running" || downloadingRagModelKey === model.key
                        );
                        const downloadFailed = !model.downloaded && model.status === "failed";
                        return (
                          <div
                            key={model.key}
                            className={`rounded-2xl border p-4 transition-colors ${downloadFailed
                              ? "border-danger-border bg-danger-subtle/70"
                              : model.downloaded
                                ? "border-accent/30 bg-info-subtle dark:bg-info-subtle"
                                : "border-line"
                              }`}
                          >
                            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <strong className="break-words text-sm font-bold text-strong">{model.label}</strong>
                                <ModelDownloadState
                                  progress={model.progress}
                                  downloading={isDownloading}
                                  cancelling={isCancelling}
                                  ready={model.downloaded === true}
                                  failed={downloadFailed}
                                  label={`${model.label} 下载进度`}
                                />
                                {model.detail ? <p className="mt-2 break-words text-xs leading-relaxed text-subtle">{model.detail}</p> : null}
                                <ModelDownloadLocation path={model.local_path} />
                                {downloadFailed ? (
                                  <p role="alert" className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
                                    {model.error || MODEL_DOWNLOAD_FAILED_MESSAGE}
                                  </p>
                                ) : null}
                              </div>
                              {isCancelling ? (
                                <button
                                  type="button"
                                  disabled
                                  className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
                                >
                                  取消中
                                </button>
                              ) : isDownloading ? (
                                <button
                                  type="button"
                                  onClick={() => onCancelRagModelDownload?.(model.key)}
                                  className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
                                >
                                  取消下载
                                </button>
                              ) : model.downloaded ? (
                                <button
                                  type="button"
                                  disabled
                                  className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
                                >
                                  已就绪
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onDownloadRagModel(model.key)}
                                  disabled={isDownloading}
                                  className="inline-flex items-center gap-2 rounded-xl bg-inverse px-3 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Download size={14} />
                                  {downloadFailed ? "重试下载" : "下载"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </WorkspaceSettingRow>
              </>
            )}

            {activeTab === "update" && (
              <>
                <WorkspaceSettingRow title="当前版本" description={applicationUpdate.status === "available" ? "可通过增量更新" : applicationUpdate.detail}>
                  <span className={`inline-flex rounded-lg border px-3 py-2 text-sm font-bold ${applicationUpdate.status === "available" ? "border-accent/30 bg-accent/10 text-accent dark:border-accent/40 dark:bg-accent/15" : applicationUpdate.status === "completed" ? "border-success/30 bg-success/10 text-success" : "border-line bg-soft text-subtle"}`}>
                    {applicationUpdate.data?.currentVersion ?? "v.Source"}
                    {applicationUpdate.status !== "source" && applicationUpdate.data?.variant ? ` · ${applicationUpdate.data.variant.toUpperCase()}` : ""}
                  </span>
                </WorkspaceSettingRow>

                {applicationUpdate.status === "source" ? null : (
                  <WorkspaceSettingRow title="检查更新" description={applicationUpdate.data?.latestVersion ? `最新版本：${applicationUpdate.data.latestVersion}` : "检查最新发布版本。"}>
                    <button
                      type="button"
                      onClick={() => void checkApplicationUpdate()}
                      disabled={applicationUpdate.status === "checking" || applicationUpdate.status === "applying" || applicationUpdate.status === "completed"}
                      className="inline-flex items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 py-2.5 text-sm font-bold text-body transition-colors hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {applicationUpdate.status === "checking" ? <LoaderCircle size={16} className="animate-spin" /> : <RefreshCw size={16} />}
                      检查更新
                    </button>
                  </WorkspaceSettingRow>
                )}

                {applicationUpdate.status === "available" && applicationUpdate.data?.canApply ? (
                  <WorkspaceSettingRow title={`发现 ${applicationUpdate.data.latestVersion}`} description="可通过增量更新。">
                    <button type="button" onClick={() => setShowUpdateConfirm(true)} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90">
                      <Download size={16} /> 更新
                    </button>
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "available" && applicationUpdate.data?.requiresFullPackage ? (
                  <WorkspaceSettingRow title="需要完整安装包" description={applicationUpdate.detail}>
                    {applicationUpdate.data.fullPackageUrl ? (
                      <a href={applicationUpdate.data.fullPackageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90"><Download size={16} /> 下载完整包</a>
                    ) : null}
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "applying" ? (
                  <WorkspaceSettingRow title="正在准备更新" description="正在下载并校验更新文件，完成后会自动开始重启倒计时。">
                    <span className="inline-flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-sm font-bold text-accent dark:border-accent/40 dark:bg-accent/15">
                      <LoaderCircle size={16} className="animate-spin" /> 正在准备
                    </span>
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "completed" ? (
                  <WorkspaceSettingRow title="更新准备完成" description={restartCountdown != null && restartCountdown > 0 ? `${restartCountdown}s 后自动重启应用。` : "正在重启应用..."}>
                    <span className="inline-flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-4 py-2.5 text-sm font-bold text-success"><Check size={16} /> 已安排重启</span>
                  </WorkspaceSettingRow>
                ) : null}
                <WorkspaceLegacyMigrationPanel
                  onSelectSource={onSelectLegacyMigrationSource}
                  onInspect={onInspectLegacyMigration}
                  onCreateRun={onCreateLegacyMigrationRun}
                  onStartRun={onStartLegacyMigrationRun}
                  onLoadRun={onLoadLegacyMigrationRun}
                  onLoadLatestRun={onLoadLatestLegacyMigrationRun}
                  onCancelRun={onCancelLegacyMigrationRun}
                />
              </>
            )}

          </motion.div>
          {activeTab !== "reading" && activeTab !== "backup" ? <footer className="workspace-settings-reset flex items-center justify-between gap-4">
            <p className="text-xs leading-relaxed text-faint">恢复工作区偏好，不改动模型供应商配置。</p>
            <button
              type="button"
              className="workspace-settings-reset-button shrink-0 rounded-lg text-[13px] font-medium text-subtle transition-colors hover:bg-danger-subtle hover:text-danger"
              onClick={() => setShowResetConfirm(true)}
            >
              恢复默认设置
            </button>
          </footer> : null}
        </div>
        </div>
      </div>

      <WorkspaceDialog
        open={showResetConfirm}
        title="恢复默认设置？"
        description={<>此操作将恢复工作区默认设置，并立即覆盖真实的 <code className="rounded bg-soft px-1 py-0.5 text-body">settings.toml</code>。<code>.env</code> 中的模型供应商配置不会被改动。确定继续？</>}
        className="workspace-settings-confirm border-line bg-surface"
        showClose={false}
        onClose={() => setShowResetConfirm(false)}
        footer={<>
          <button type="button" onClick={() => setShowResetConfirm(false)} className="min-h-11 flex-1 rounded-xl bg-soft px-4 py-2.5 text-[13px] font-medium text-subtle transition-colors hover:bg-softer">取消</button>
          <button type="button" onClick={() => { onResetSettings(); setShowResetConfirm(false); }} className="btn-danger min-h-11 flex-1 rounded-xl px-4 py-2.5 text-[13px] font-semibold transition-colors">确认恢复</button>
        </>}
      />
      <WorkspaceDialog
        open={showUpdateConfirm}
        title="确认更新？"
        description="请确保没有正在处理的任务再更新。系统会先准备更新文件，完成后开始短倒计时并自动重启。"
        className="workspace-settings-confirm border-line bg-surface"
        showClose={false}
        onClose={() => setShowUpdateConfirm(false)}
        footer={<>
          <button type="button" onClick={() => setShowUpdateConfirm(false)} className="min-h-11 flex-1 rounded-xl bg-soft px-4 py-2.5 text-[13px] font-medium text-subtle transition-colors hover:bg-softer">取消</button>
          <button type="button" onClick={() => void confirmApplicationUpdate()} className="min-h-11 flex-1 rounded-xl bg-inverse px-4 py-2.5 text-[13px] font-semibold text-on-inverse transition-colors hover:bg-inverse/90">确认更新</button>
        </>}
      />
    </motion.section>
  );
}
