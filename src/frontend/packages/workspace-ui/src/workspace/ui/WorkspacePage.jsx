import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BookMarked, CalendarClock, Captions, Check, ClipboardCheck, Link2, ListTodo, LoaderCircle, MessageSquareText, RefreshCw, Search, X } from "lucide-react";
import { WorkspaceVideoScopePane } from "./WorkspaceVideoScopePane";

import { WorkspaceToolbar } from "./WorkspaceToolbar";
import { WorkspaceVideoPlayer } from "./WorkspaceVideoPlayer";
import { WorkspaceLearningDock, WorkspaceLearningHeader } from "./WorkspaceLearningHeader";



import { loadWorkspacePresentation, persistWorkspacePresentation, resolveFocusTool } from "./workspacePresentation";
import { activateStudioPanel, addStudioPanelTab, canEqualizeStudioPanels, equalizeStudioPanels, getVideoStudyPanelPair, getVisibleStudioPanelIds, isVideoStudyReadingTool } from "./workspacePanelNavigation";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits } from "./shared/useWorkspaceNavigationGuard";


import { WorkspaceConfirmDialog } from "./shared/WorkspaceConfirmDialog";
import { WorkspaceRenameDialog } from "./shared/WorkspaceRenameDialog";
import { motion, AnimatePresence } from "framer-motion";
import { useFocusTrap } from "../../shared/lib/useFocusTrap";
import { matchesCompactSplitViewport, matchesNarrowViewport, useCompactSplitViewport, useNarrowViewport, usePhoneViewport } from "../../shared/lib/useNarrowViewport";
import { WorkspaceErrorBoundary } from "./WorkspaceErrorBoundary";
import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";
import { WorkspaceBackButton } from "./shared/WorkspaceBackButton";
import { WorkspaceExportMenu } from "./shared/WorkspaceToolHeader";
import { DEFAULT_SUBTITLE_STYLE } from "../model/subtitleStyle";
import { clampChatDrawerWidth, clampSidebarWidth, createPanelId, getPanelType, getStudioPanelIds, isPanelAllowedForScope, loadWorkspaceLayout, persistWorkspaceLayout, removeStudioPanel, splitStudioPanel, STUDIO_PANEL_TYPES, WORKSPACE_LAYOUT_LIMITS } from "./workspaceLayout";
import { buildWorkspaceToolExportActions } from "./workspaceToolExports";
import { resolveToolMeta } from "./workspaceToolMeta";
import { isPlaygroundSeries } from "../model/workspaceControllerConstants";
import { useLearningProgress } from "../model/useLearningProgress";
// WorkspaceLearningProgress is lazy-loaded below.
import { WorkspaceDialog } from "./shared/WorkspaceDialog";
import { findSavedNavigationTarget, savedReadingMarkNavigation, savedSearchNavigation, savedTaskNavigation } from "../model/savedContentNavigation";
// readingMarksApi is imported dynamically on demand in prepareReadingQuestion.
import { readingQuestionDraft } from "../model/readingQuestionDraft";
import { buildShareableWorkspaceLocation, normalizeStrictPracticeEntry } from "../model/workspaceLocation";
import { useWorkspaceLocationNavigation } from "../model/useWorkspaceLocationNavigation";
import { WorkspaceNavigationScope } from "./shared/WorkspaceNavigationScope";
import { DEFAULT_AI_SUMMARY_TEMPLATE, isAiSummaryTemplateSelectable } from "../model/aiSummaryTemplates";
import { useReadingLayoutMode } from "../model/readingLayoutMode";
import { ReadingLayoutOutlineContext, useWideStudioViewport, WorkspaceReadingLayoutSwitcher, WorkspaceStudyCompanionRail } from "./shared/WorkspaceReadingLayoutSwitcher";

const WorkspaceTaskCenter = lazy(() => import("./views/WorkspaceTaskCenter").then(module => ({ default: module.WorkspaceTaskCenter })));
const WorkspaceReviewQueue = lazy(() => import("./views/WorkspaceReviewQueue").then(module => ({ default: module.WorkspaceReviewQueue })));
const WorkspaceSearchDialog = lazy(() => import("./WorkspaceSearchDialog").then(module => ({ default: module.WorkspaceSearchDialog })));
const WorkspaceReadingMarksDialog = lazy(() => import("./views/WorkspaceReadingMarksDialog").then(module => ({ default: module.WorkspaceReadingMarksDialog })));
const WorkspaceSearchSourcePreview = lazy(() => import("./WorkspaceSearchSourcePreview").then(module => ({ default: module.WorkspaceSearchSourcePreview })));
const WorkspacePracticeIssueInbox = lazy(() => import("./views/WorkspacePracticeIssueInbox").then(module => ({ default: module.WorkspacePracticeIssueInbox })));
const WorkspaceLearningEvidenceTimeline = lazy(() => import("./views/WorkspaceLearningEvidenceTimeline").then(module => ({ default: module.WorkspaceLearningEvidenceTimeline })));
const WorkspaceStudioPanels = lazy(() => import("./WorkspaceStudioPanels").then(module => ({ default: module.WorkspaceStudioPanels })));
const ChatDrawer = lazy(() => import("./ChatDrawer").then(module => ({ default: module.ChatDrawer })));
const WorkspaceChatPanel = lazy(() => import("./WorkspaceChatPanel").then(module => ({ default: module.WorkspaceChatPanel })));
const WorkspaceLibraryPanel = lazy(() => import("./WorkspaceLibraryPanel").then(module => ({ default: module.WorkspaceLibraryPanel })));
const WorkspaceNativeSubtitleSettings = lazy(() => import("./WorkspaceNativeSubtitleSettings").then(module => ({ default: module.WorkspaceNativeSubtitleSettings })));
const WorkspaceLearningProgress = lazy(() => import("./shared/WorkspaceLearningProgress").then(module => ({ default: module.WorkspaceLearningProgress })));

const LIBRARY_SHORTCUTS = [
  { dialog: "search", method: "searchWorkspace", label: "搜索全文", icon: Search },
  { dialog: "reviews", method: "loadReviewQueue", label: "复习安排", icon: CalendarClock },
  { dialog: "marks", method: "fetchJson", label: "摘录与书签", icon: BookMarked },
  { dialog: "issues", method: "loadPracticeIssueInbox", label: "练习疑问", icon: MessageSquareText },
  { dialog: "evidence", method: "loadLearningEvidenceTimeline", label: "学习证据", icon: ClipboardCheck },
  { dialog: "tasks", method: "loadJobs", label: "下载与生成任务", icon: ListTodo },
];

const WorkspaceLibraryHomePane = lazy(() =>
  import("./WorkspaceLibraryHomePane").then((module) => ({
    default: module.WorkspaceLibraryHomePane,
  })),
);


const WorkspaceGenerationOverlay = lazy(() =>
  import("./WorkspaceGenerationOverlay").then((module) => ({
    default: module.WorkspaceGenerationOverlay,
  })),
);

function focusPaneAnchor(panelId, selector, { root = null, isCurrent = null } = {}) {
  if (typeof window === "undefined") {
    return;
  }
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (isCurrent && !isCurrent() || root && !root.isConnected) return;
      const content = root ?? document;
      const headers = [...content.querySelectorAll("[data-workspace-panel-header]")];
      const panes = [...content.querySelectorAll("[data-workspace-pane-id]")];
      const header = headers.find((element) => element.dataset.workspacePanelHeader === panelId);
      const pane = panes.find((element) => element.dataset.workspacePaneId === panelId);
      const target = header?.querySelector(selector) ?? pane?.querySelector(selector);
      target?.focus({ preventScroll: false });
    });
  });
}

export function WorkspacePage({ page, panels = {}, toolbarExtras = null, toolbarTrailing = null, toolbarButtons, brand, sidebarHeader = null, sidebarFooter = null }) {
  const {Settings: SettingsPanel, Usage: UsagePanel, Import: ImportPanel} = panels;
  const {api,host,setReaderOwner}=useWorkspaceRuntime();
  const mediaPreviewEnabled = host.features?.mediaPreview !== false;
  const { shell, chat, generation, actions } = page;
  const [savedNavigationError, setSavedNavigationError] = useState("");
  const visibleError = shell.state.error || generation.videoDownloadError || savedNavigationError;
  const {
    state,
    ui,
    library,
    tools,
    summary,
    mindmap,
    seriesMindmap,
    seriesMindmapAvailable,
    seriesOverviewSummariesByVideoId,
    knowledgeCards,
    knowledgeCardsGenerating,
    knowledgeCardsFeedback,
    notes,
    activeSeries,
    selectedVideo,
    selectedNode,
    previewUrl,
    playerSeekRequest,
    citationFocus,
    selectedContextType,
  } = shell;
  const [summaryTemplatesByScope, setSummaryTemplatesByScope] = useState({});
  const summaryTemplateScope = selectedContextType === "video" && activeSeries?.id && selectedVideo?.id
    ? JSON.stringify([library?.workspace?.id ?? "", activeSeries.id, selectedVideo.id]) : null;
  const aiSummaryTemplate = summaryTemplatesByScope[summaryTemplateScope] ?? DEFAULT_AI_SUMMARY_TEMPLATE;
  const changeAiSummaryTemplate = (template) => {
    if (summaryTemplateScope === null || !isAiSummaryTemplateSelectable(template)) return;
    setSummaryTemplatesByScope((current) => ({ ...current, [summaryTemplateScope]: template }));
  };
  const isNarrow = useNarrowViewport();
  const isPhone = usePhoneViewport();
  const isCompactSplit = useCompactSplitViewport();
  const learning = useLearningProgress({ api, storage: state.preferenceStorage ?? host.storage, workspaceId: library?.workspace?.id,
    seriesId: selectedContextType === "video" ? activeSeries?.id : null,
    videoId: selectedContextType === "video" ? selectedVideo?.id : null,
    resourceRevision: `${selectedVideo?.updatedAt ?? ""}:${shell.aiSummary?.updatedAt ?? ""}` });
  const readerOwner = useMemo(() => library?.workspace?.id && learning.owner?.workspace_id === library.workspace.id
    && typeof learning.owner?.actor_id === "string" && learning.owner.actor_id.trim()
    ? { workspace_id: library.workspace.id, actor_id: learning.owner.actor_id } : null,
  [library?.workspace?.id, learning.owner?.workspace_id, learning.owner?.actor_id]);
  const navigationScopeId = useId();
  const navigationStorage = state.preferenceStorage ?? host.storage;
  const navigationIdentity = useMemo(() => ({ api, storage: navigationStorage, practiceStorage: host.storage, owner: readerOwner, workspaceId: library?.workspace?.id }),
    [api, navigationStorage, host.storage, readerOwner, library?.workspace?.id]);
  useLayoutEffect(() => {
    setReaderOwner?.(readerOwner);
    return () => setReaderOwner?.(null);
  }, [readerOwner, setReaderOwner]);
  const [resumeNavigationError, setResumeNavigationError] = useState("");
  const [presentation, setPresentation] = useState(() => loadWorkspacePresentation(state.preferenceStorage));
  const useOverlaySidebar = isNarrow || (presentation.mode === "split" && isCompactSplit);
  // Split study gives the two panes the available screen; the course list stays
  // one click away and can still be opened deliberately.
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => !matchesNarrowViewport()
    && loadWorkspacePresentation(state.preferenceStorage).mode !== "split");
  const activeVideoId = selectedContextType === "video" ? selectedVideo?.id ?? null : null;
  useEffect(() => {
    if (useOverlaySidebar && activeVideoId) setIsSidebarOpen(false);
  }, [useOverlaySidebar, activeVideoId]);
  const studioScope = selectedContextType === "series" ? "series" : "video";
  const [layoutsByScope, setLayoutsByScope] = useState(() => Object.fromEntries(["video", "series"].map(scope => {
    const saved = loadWorkspaceLayout(scope, state.preferenceStorage);
    return [scope, { ...saved, studioLayout: presentation.mode === "split" && saved.studioLayout?.direction === "row"
      ? equalizeStudioPanels(saved.studioLayout) : saved.studioLayout }];
  })));
  const readingLayoutStorage = state.preferenceStorage ?? host.storage ?? null;
  const [readingLayout, setReadingLayout] = useReadingLayoutMode(readingLayoutStorage);
  const wideStudioViewport = useWideStudioViewport();
  const [studioOutlineEl, setStudioOutlineEl] = useState(null);
  const [hasStudioOutline, setHasStudioOutline] = useState(false);
  const focusMode = presentation.mode === "focus";
  const activeReadingLayout = focusMode ? readingLayout : "compact";
  const showStudioCompanion = focusMode && readingLayout === "studio" && wideStudioViewport;
  const readingOutlineContextValue = useMemo(() => ({
    layout: activeReadingLayout,
    storage: readingLayoutStorage,
    studioOutlineEl: showStudioCompanion ? studioOutlineEl : null,
    hasStudioOutline,
    setHasStudioOutline,
  }), [activeReadingLayout, readingLayoutStorage, showStudioCompanion, studioOutlineEl, hasStudioOutline]);
  const focusPanelId = `focus::${studioScope}`;
  const focusTool = resolveFocusTool(presentation, studioScope, mediaPreviewEnabled);
  const readingFooterHasProgress = focusMode && selectedContextType === "video" && Boolean(selectedVideo)
    && ((focusTool === "ai-summary" && Boolean(shell.aiSummary)) || (focusTool === "overview" && Boolean(summary)));
  const splitProgressNeedsAttention = !focusMode && (learning.current?.error || learning.current?.storageError || learning.current?.conflict);
  const savedLayout = layoutsByScope[studioScope];
  const splitLayout = mediaPreviewEnabled ? savedLayout : {...savedLayout, panelTools: {
    ...savedLayout.panelTools,
    ...Object.fromEntries(getStudioPanelIds(savedLayout.studioLayout)
      .filter(id => (savedLayout.panelTools[id] ?? getPanelType(id)) === 'preview')
      .map(id => [id, 'overview'])),
  }};
  const layout = focusMode ? { ...savedLayout, studioLayout: focusPanelId, panelTools: { [focusPanelId]: focusTool } } : splitLayout;
  const setLayout = (updater) => setLayoutsByScope((current) => ({
    ...current,
    [studioScope]: typeof updater === "function" ? updater(current[studioScope]) : updater,
  }));
  const [splitFocusedPanel, setFocusedPanel] = useState(null);
  const splitPanelIds = isNarrow ? getStudioPanelIds(splitLayout.studioLayout) : getVisibleStudioPanelIds(splitLayout.studioLayout);
  const focusedPanel = focusMode ? focusPanelId : splitPanelIds.includes(splitFocusedPanel) ? splitFocusedPanel : splitPanelIds[0];
  const activeTool = layout.panelTools[focusedPanel] ?? getPanelType(focusedPanel);
  const [citationReturn, setCitationReturn] = useState(null);
  const [overviewReadingReturn, setOverviewReadingReturn] = useState(null);
  const handledCitationRef = useRef(null);
  const [pendingCitationSeek, setPendingCitationSeek] = useState(null);
  const handledCitationSeekRef = useRef(null);
  const citationSeekRevisionRef = useRef(0);
  const [importModalState, setImportModalState] = useState(null);
  const [utilityDialog, setUtilityDialog] = useState(null);
  const [pendingSavedNavigation, setPendingSavedNavigation] = useState(null);
  const [practiceEntry, setPracticeEntry] = useState(null);
  const [selectedNoteLocation, setSelectedNoteLocation] = useState(null);
  const [selectedPracticeRecordLocation, setSelectedPracticeRecordLocation] = useState(null);
  const activePracticeSetRef = useRef(null);
  const [locationCopied, setLocationCopied] = useState(false);
  const copyResetTimerRef = useRef(null);
  const [readingTarget, setReadingTarget] = useState(null);
  const [readingGuide, setReadingGuide] = useState(null);
  const [savedContentReturn, setSavedContentReturn] = useState(null);
  const [lastSearch, setLastSearch] = useState(null);
  const [searchSeed, setSearchSeed] = useState(null);
  const [searchSourcePreview, setSearchSourcePreview] = useState(null);
  const [lastIssueInbox, setLastIssueInbox] = useState(null);
  const [issueInboxSeed, setIssueInboxSeed] = useState(null);
  const [lastLearningEvidence, setLastLearningEvidence] = useState(null);
  const [learningEvidenceSeed, setLearningEvidenceSeed] = useState(null);
  const utilityReturnFocusRef = useRef(null);
  const sourcePreviewReturnFocusRef = useRef(null);
  const readingQuestionScopeRef = useRef(null);
  readingQuestionScopeRef.current = { api, workspaceId: library?.workspace?.id, seriesId: activeSeries?.id,
    videoId: selectedVideo?.id, selectedContextType, chat, owner: learning.owner };
  const savedNavigationRevisionRef = useRef(0);
  // A host can resume an import the user started before signing in (Cloud keeps the pasted link).
  useEffect(() => {
    const pending = host.takePendingImport?.();
    if (pending) setImportModalState(pending);
  }, [host]);
  const linkStart = host.onboarding?.linkStart ? {
    onStart: (url) => setImportModalState({ mode: "link", url, autoStart: true }),
    onUpload: () => setImportModalState({ mode: "series", kind: "upload" }),
    onUploadFiles: (files) => setImportModalState({ mode: "series", kind: "upload", files }),
    hint: host.onboarding.hint ?? null,
    extra: host.onboarding.extra ?? null,
  } : null;
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deletePending, setDeletePending] = useState(false);
  const [pendingRename, setPendingRename] = useState(null);
  const [renamePending, setRenamePending] = useState(false);
  const [playbackTime, setPlaybackTime] = useState(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewPlaybackRate, setPreviewPlaybackRate] = useState(1);
  const [previewSubtitlesEnabled, setPreviewSubtitlesEnabled] = useState(false);
  const [previewSubtitleStyle, setPreviewSubtitleStyle] = useState(DEFAULT_SUBTITLE_STYLE);
  const [followOverviewPlayback, setFollowOverviewPlayback] = useState(false);
  const chatDrawerTriggerRef = useRef(null);
  const playbackPositionsRef = useRef(new Map());
  const consumedSeekRequestsRef = useRef(new Map());
  const containerRef = useRef(null);
  const [pendingNavigation, setPendingNavigation] = useState(null);
  const previousNavigationIdentity = useRef(navigationIdentity);
  useLayoutEffect(() => {
    if (previousNavigationIdentity.current === navigationIdentity) return;
    previousNavigationIdentity.current = navigationIdentity;
    setPendingNavigation(null);
    setPracticeEntry(null);
    setSelectedNoteLocation(null);
    setSelectedPracticeRecordLocation(null);
    activePracticeSetRef.current = null;
    setLocationCopied(false);
    setLastIssueInbox(null);
    setIssueInboxSeed(null);
    setSavedContentReturn(null);
    setPendingSavedNavigation(null);
    setSearchSourcePreview(null);
    setReadingGuide(null);
    setCitationReturn(null);
    setOverviewReadingReturn(null);
    setReadingTarget(null);
    setPreviewPlaybackRate(1);
  }, [navigationIdentity]);
  const settingsModalRef = useRef(null);
  const usageModalRef = useRef(null);
  // Engage focus trap on open modals so keyboard users stay inside
  // (WCAG 2.4.3 Focus Order) and focus returns to the trigger on close.
  const { isTopmost: isTopmostSettings, layer: settingsLayer } = useFocusTrap(settingsModalRef, state.settingsPanelOpen, { focusFirstField: false });
  const { isTopmost: isTopmostUsage, layer: usageLayer } = useFocusTrap(usageModalRef, state.usagePageOpen, { focusFirstField: false });
  const isPlaygroundHome = isPlaygroundSeries(activeSeries) && !selectedVideo;
  const chatScopeActive = selectedContextType === "series" || selectedContextType === "video";
  const chatDrawerOpen = chatScopeActive && chat.drawerOpen;
  const [chatDrawerMounted, setChatDrawerMounted] = useState(false);
  useEffect(() => {
    if (chatDrawerOpen && !chatDrawerMounted) setChatDrawerMounted(true);
  }, [chatDrawerOpen, chatDrawerMounted]);
  const currentPracticeEntry = practiceEntry?.identity === navigationIdentity ? practiceEntry : null;
  const currentNoteLocation = selectedNoteLocation?.identity === navigationIdentity
    && selectedNoteLocation.seriesId === activeSeries?.id
    && selectedNoteLocation.videoId === selectedVideo?.id ? selectedNoteLocation : null;
  const currentPracticeRecordLocation = selectedPracticeRecordLocation?.identity === navigationIdentity
    && selectedPracticeRecordLocation.seriesId === activeSeries?.id
    && selectedPracticeRecordLocation.videoId === selectedVideo?.id ? selectedPracticeRecordLocation : null;
  const navigationContext = useMemo(() => ({ identity: navigationIdentity, library, selectedContextType, seriesId: activeSeries?.id,
    videoId: selectedVideo?.id, tool: activeTool, panel: focusedPanel, mode: presentation.mode, dialog: utilityDialog,
    drawer: chatDrawerOpen, practiceEntry: currentPracticeEntry, noteId: currentNoteLocation?.noteId ?? null,
    practiceRecordId: currentPracticeRecordLocation?.setId ?? null, readingTarget }),
  [navigationIdentity, library, selectedContextType, activeSeries?.id, selectedVideo?.id, activeTool, focusedPanel,
    presentation.mode, utilityDialog, chatDrawerOpen, currentPracticeEntry, currentNoteLocation?.noteId,
    currentPracticeRecordLocation?.setId, readingTarget]);
  const navigationContextRef = useRef(navigationContext);
  navigationContextRef.current = navigationContext;
  const hasRightPane = Boolean(activeSeries);
  const currentAsrModel = generation.fasterWhisperModels?.find((model) => model.id === ui.asrModelQuality) ?? null;
  const summaryLocked = selectedContextType === "series"
    ? !(activeSeries?.videos ?? []).some((video) => video.processed)
    : selectedContextType === "video" && selectedVideo?.processed !== true;
  const chatPanelProps = {
    workspaceTitle: library?.workspace?.title,
    activeSeries,
    selectedVideo,
    selectedContextType,
    tools,
    chatMessages: chat.messages,
    chatSessions: chat.sessions,
    activeSessionId: chat.activeSessionId,
    chatPending: chat.pending,
    summaryLocked,
    contextUsage: chat.contextUsage,
    contextUsageLoading: chat.contextUsageLoading,
    ragModels: generation.ragModels,
    knowledgeMemorySnapshot: state.knowledgeMemorySnapshot,
    draft: chat.draft ?? "",
    onDraftChange: chat.changeDraft,
    chatRecoveryLoading: chat.recoveryLoading,
    draftError: chat.draftError,
    directoryError: chat.directoryError,
    recoveryError: chat.recoveryError,
    requestError: chat.requestError,
    onRetryDirectory: chat.retryDirectory,
    onRetryRecovery: chat.retryRecovery,
    onSelectChatSession: chat.selectChatSession,
    onStartNewChat: chat.startNewChat,
    onOpenSeekReference: openChatSeekReference,
    onOpenCitationSeek: openChatCitationSeekReference,
    onOpenCitationReference: openChatCitationReference,
    onOpenSettings: () => actions.openSettingsPanel("network"),
    onSubmitChat: chat.submit,
    onCancelChat: chat.cancel,
  };
  const navigationPage = { ...page, chat: { ...chat, openCitationReference: (reference) => requestNavigation(() => chat.openCitationReference?.(reference)) }, actions: { ...actions,
    selectVideo: (...args) => requestNavigation(() => actions.selectVideo(...args)),
    focusNode: (...args) => requestNavigation(() => actions.focusNode(...args)),
    openPracticeIssueEntry: entry => openSavedContent({ seriesId: entry.seriesId, videoId: entry.videoId, toolId: "practice", practiceEntry: entry }),
  } };

  function requestNavigation(action, { discardConfirmed = false, expectedContext = navigationContext, commitOnly = false } = {}) {
    const captured = expectedContext;
    const guardedAction = (authorization = {}) => {
      if (navigationContextRef.current !== captured) {
        setSavedNavigationError("账号、接口或学习位置已变化，原来的导航没有执行。请重新打开当前记录。");
        return false;
      }
      return action({ discardConfirmed: authorization.discardConfirmed === true || discardConfirmed });
    };
    if (navigationContextRef.current !== captured) return guardedAction() !== false;
    if (hasPendingWorkspaceEdits(containerRef.current)) {
      setPendingNavigation({ blocked: true, context: captured });
      return false;
    } else if (!discardConfirmed && hasUnsavedWorkspaceEdits(containerRef.current)) {
      if (commitOnly) {
        setPendingNavigation({ blocked: true, changed: true, context: captured });
        return false;
      }
      setPendingNavigation({ action: guardedAction, blocked: false, context: captured });
      return false;
    } else {
      return guardedAction() !== false;
    }
  }

  function openUtilityDialog(kind, restoreSearch = false) {
    utilityReturnFocusRef.current = document.activeElement;
    setSavedNavigationError("");
    if (kind === "search") setSearchSeed(restoreSearch && lastSearch?.api === api && lastSearch?.workspaceId === library?.workspace?.id ? lastSearch : null);
    if (kind === "issues") setIssueInboxSeed(restoreSearch && lastIssueInbox?.identity === navigationIdentity ? lastIssueInbox.session : null);
    if (kind === "evidence") setLearningEvidenceSeed(restoreSearch && lastLearningEvidence?.identity === navigationIdentity ? lastLearningEvidence.session : null);
    if (chatDrawerOpen) chat.closeDrawer();
    setUtilityDialog(kind);
  }

  const firstReadingCourse = (library?.series ?? []).find(series => series.videos?.some(video => video.processed))
    ?? (library?.series ?? []).find(series => series.videos?.length);
  const firstReadingVideo = firstReadingCourse?.videos.find(video => video.processed) ?? firstReadingCourse?.videos[0];
  const readingStartLabel = selectedVideo ? "去本课，带我保存一次" : firstReadingVideo ? `去「${firstReadingVideo.title}」试试` : ImportPanel ? "添加第一节课" : "去课程库，添加一节课";
  const practiceStartCourse = selectedVideo ? activeSeries
    : activeSeries?.videos?.some(video => video.processed) ? activeSeries : firstReadingCourse;
  const practiceStartVideo = selectedVideo ?? practiceStartCourse?.videos?.find(video => video.processed) ?? practiceStartCourse?.videos?.[0];
  const practiceStartLabel = practiceStartVideo
    ? selectedVideo ? selectedVideo.processed ? "去本课练习" : "先准备本课内容"
      : practiceStartVideo.processed ? `去「${practiceStartVideo.title}」练习` : `先准备「${practiceStartVideo.title}」`
    : ImportPanel ? "添加第一节课" : "去课程库，添加一节课";

  function startLearningFromUtility() {
    return requestNavigation(() => {
      setUtilityDialog(null);
      setSavedContentReturn(null);
      if (ImportPanel) setImportModalState({ mode: "series" });
      else actions.enterLibraryHome?.();
    });
  }

  function startPracticeFromUtility() {
    if (!practiceStartVideo || !practiceStartCourse) return startLearningFromUtility();
    return openSavedContent({ seriesId: practiceStartCourse.id, videoId: practiceStartVideo.id,
      toolId: practiceStartVideo.processed ? "practice" : "overview" });
  }

  function startReadingFromMarks() {
    if (selectedVideo && activeSeries) {
      const hasSummary = Boolean(shell.aiSummary?.content?.trim());
      const hasOverview = Boolean(summary?.core_problem?.trim() || summary?.key_takeaways?.some(point => typeof point === "string" && point.trim())
        || summary?.chapters?.some(chapter => chapter.summary?.trim() || chapter.key_points?.some(point => typeof point === "string" && point.trim()) || chapter.transcript_segments?.length));
      const toolId = activeTool === "notes" ? "notes" : activeTool === "overview" && hasOverview ? "overview"
        : hasSummary ? "ai-summary" : "overview";
      if (toolId === activeTool) {
        setUtilityDialog(null);
        setReadingGuide({ identity: navigationIdentity, seriesId: activeSeries.id, videoId: selectedVideo.id, toolId, revision: ++savedNavigationRevisionRef.current });
        return true;
      }
      return openSavedContent({ seriesId: activeSeries.id, videoId: selectedVideo.id, toolId, startReadingGuide: true });
    }
    if (firstReadingVideo) return openSavedContent({ seriesId: firstReadingCourse.id, videoId: firstReadingVideo.id, toolId: "overview", startReadingGuide: true });
    return requestNavigation(() => {
      setUtilityDialog(null);
      if (ImportPanel) setImportModalState({ mode: "series" });
      else actions.enterLibraryHome?.();
    });
  }

  async function prepareReadingQuestion(selection) {
    const initial = readingQuestionScopeRef.current;
    const matches = current => current.api === initial.api && current.workspaceId === selection.scope?.workspace_id
      && current.selectedContextType === "video" && current.seriesId === selection.seriesId && current.videoId === selection.videoId
      && current.chat.activeSessionId === initial.chat.activeSessionId
      && (!current.owner || current.owner.actor_id === selection.scope?.actor_id);
    if (!matches(initial) || !initial.chat.activeSessionId || typeof initial.chat.changeDraft !== "function"
      || typeof initial.chat.openDrawer !== "function") throw new Error("选段不属于当前课节或对话，请重新选择；没有发送给 AI。");
    if (initial.chat.pending || initial.chat.recoveryLoading || initial.chat.recoveryError || initial.chat.directoryError)
      throw new Error("当前对话仍在处理或恢复，请确认对话就绪后再准备问题。");
    const { createReadingMarksApi } = await import("../model/readingMarksApi");
    const confirmed = await createReadingMarksApi(initial.api).source(selection.seriesId, selection.videoId, selection.sourceKind, selection.noteId,
      selection.sourceKind === "transcript" ? { startSeconds: selection.startSeconds, endSeconds: selection.endSeconds } : {});
    const current = readingQuestionScopeRef.current;
    if (!matches(current) || confirmed.scope.workspace_id !== selection.scope.workspace_id || confirmed.scope.actor_id !== selection.scope.actor_id)
      throw new Error("账号、课节或对话已切换，选段没有写进其他对话。");
    if (confirmed.source.source_version !== selection.sourceVersion || confirmed.source.content_version !== selection.contentVersion
      || (selection.sourceKind === "transcript" ? confirmed.source.selected_content_version : confirmed.source.content_version) !== selection.displayedContentVersion)
      throw new Error("正文已更新，请重新读取后再选择；没有把旧内容标为新来源。");
    if (current.chat.pending || current.chat.recoveryLoading || current.chat.recoveryError || current.chat.directoryError)
      throw new Error("当前对话状态已变化，请稍后重试；原草稿仍保留。");
    const draft = readingQuestionDraft(current.chat.draft, selection, { seriesTitle: activeSeries?.title, videoTitle: selectedVideo?.title });
    const saved = current.chat.changeDraft(draft);
    current.chat.openDrawer();
    if (saved === false) throw new Error("选段已加入当前页面的草稿，但浏览器保存未成功。请勿刷新；重试不会重复添加同一选段。");
    return true;
  }

  function openSearchSourcePreview(target) {
    if (!target?.searchResult || target.seriesId !== activeSeries?.id || target.videoId !== selectedVideo?.id
      || !target.searchQuery || typeof api.loadWorkspaceSearchSourcePreview !== "function") return false;
    sourcePreviewReturnFocusRef.current = document.activeElement;
    setSearchSourcePreview({ api, scope: citationScopeKey, target });
    return true;
  }

  useEffect(() => {
    if (!api.searchWorkspace || state.settingsPanelOpen || state.usagePageOpen || importModalState || utilityDialog) return;
    const openSearch = event => {
      if (!event.defaultPrevented && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openUtilityDialog("search");
      }
    };
    document.addEventListener("keydown", openSearch);
    return () => document.removeEventListener("keydown", openSearch);
  }, [api, state.settingsPanelOpen, state.usagePageOpen, importModalState, utilityDialog, chatDrawerOpen]);

  useEffect(() => {
    if (!useOverlaySidebar || !isSidebarOpen) return undefined;
    const closeSidebarOnEscape = (event) => {
      if (
        event.key !== "Escape"
        || event.defaultPrevented
        || state.settingsPanelOpen
        || state.usagePageOpen
        || chatDrawerOpen
        || importModalState
        || utilityDialog
        || pendingDelete
        || pendingRename
        || pendingNavigation
      ) {
        return;
      }
      event.preventDefault();
      setIsSidebarOpen(false);
    };
    window.addEventListener("keydown", closeSidebarOnEscape);
    return () => window.removeEventListener("keydown", closeSidebarOnEscape);
  }, [useOverlaySidebar, isSidebarOpen, state.settingsPanelOpen, state.usagePageOpen, chatDrawerOpen, importModalState, utilityDialog, pendingDelete, pendingRename, pendingNavigation]);

  function openSavedContent(candidate, { skipGuard = false, isCurrent = null } = {}) {
    const execute = () => {
      if (isCurrent && !isCurrent()) {
        setSavedNavigationError("核对清单或筛选已变化，原来的打开操作没有执行。请重新选择当前记录。");
        return false;
      }
      let normalizedEntry = candidate.practiceEntry;
      if (normalizedEntry?.strict) {
        try {
          normalizedEntry = normalizeStrictPracticeEntry(normalizedEntry, readerOwner);
          if (normalizedEntry.seriesId !== candidate.seriesId || normalizedEntry.videoId !== candidate.videoId) throw new Error("核对记录与课节编号不一致，请重新读取清单。");
        } catch (failure) {
          setSavedNavigationError(failure.message || "当前账号无法确认这条原记录，请重新打开清单。");
          return false;
        }
      }
      const found = findSavedNavigationTarget(library, candidate);
      if (!found) {
        setUtilityDialog(null);
        setSavedNavigationError("这份资料暂不在当前课程库，可能已被删除或移动。请刷新课程列表后确认；没有发起生成。 ");
        void actions.refreshLibrary?.();
        return false;
      }
      const target = { ...candidate, seriesId: found.series.id };
      const scope = target.videoId ? "video" : "series";
      const toolId = isPanelAllowedForScope(target.toolId, scope) ? target.toolId : scope === "video" ? "overview" : "series-overview";
      const revision = ++savedNavigationRevisionRef.current;
      const targetScope = `${scope}:${target.seriesId}:${target.videoId ?? ""}`;
      setSavedContentReturn(utilityDialog ? { dialog: utilityDialog, scope: targetScope, identity: navigationIdentity } : null);
      setUtilityDialog(null);
      setImportModalState(null);
      setCitationReturn(null);
      setOverviewReadingReturn(null);
      setSavedNavigationError("");
      setPracticeEntry(normalizedEntry ? { ...normalizedEntry, seriesId: target.seriesId, videoId: target.videoId, revision, identity: navigationIdentity } : null);
      setSelectedNoteLocation(toolId === "notes" && target.videoId && target.readingReference?.noteId
        ? { identity: navigationIdentity, seriesId: target.seriesId, videoId: target.videoId, noteId: target.readingReference.noteId } : null);
      setSelectedPracticeRecordLocation(toolId === "practice" && target.videoId && !normalizedEntry?.strict && target.practiceRecordId
        ? { identity: navigationIdentity, seriesId: target.seriesId, videoId: target.videoId, setId: target.practiceRecordId } : null);
      setReadingTarget(target.readingReference ? { ...target.readingReference, seriesId: target.seriesId, videoId: target.videoId, toolId, revision } : null);
      setReadingGuide(target.startReadingGuide ? { identity: navigationIdentity, seriesId: target.seriesId, videoId: target.videoId, toolId, revision } : null);
      setPendingSavedNavigation(target.reference ? { target: { ...target, toolId, revision }, fromScope: citationScopeKey } : null);
      setPresentation(current => ({ ...current, tools: { ...current.tools, [scope]: toolId } }));
      let targetPanel = `focus::${scope}`;
      if (!focusMode) {
        const scopeLayout = layoutsByScope[scope];
        const panelIds = getStudioPanelIds(scopeLayout.studioLayout);
        targetPanel = panelIds.find(panelId => (scopeLayout.panelTools[panelId] ?? getPanelType(panelId)) === toolId)
          ?? panelIds[0] ?? createPanelId(toolId);
        setLayoutsByScope(current => ({ ...current, [scope]: { ...current[scope],
          studioLayout: activateStudioPanel(current[scope].studioLayout, targetPanel) ?? targetPanel,
          panelTools: { ...current[scope].panelTools, [targetPanel]: toolId } } }));
        setFocusedPanel(targetPanel);
        if (matchesCompactSplitViewport()) {
          setIsSidebarOpen(false);
        }
      }
      if (target.videoId) actions.selectVideo(target.seriesId, target.videoId);
      else actions.selectSeries(target.seriesId);
      if (isNarrow) setIsSidebarOpen(false);
      focusPaneAnchor(targetPanel, "[data-workspace-pane-title]", { root: containerRef.current, isCurrent: () => {
        const current = navigationContextRef.current;
        return current.identity === navigationIdentity && current.dialog === null && current.seriesId === target.seriesId
          && (current.videoId ?? null) === (target.videoId ?? null) && current.tool === toolId
          && (!normalizedEntry || current.practiceEntry?.revision === revision);
      } });
      return true;
    };
    return skipGuard ? execute() : requestNavigation(execute);
  }

  function openEvidenceContent(candidate, session, { isCurrent = null } = {}) {
    if (!readerOwner || session.scope?.workspace_id !== readerOwner.workspace_id || session.scope?.actor_id !== readerOwner.actor_id) {
      throw new Error("账号已变化，请重新读取学习证据；没有打开其他账号的记录。");
    }
    setLastLearningEvidence({ identity: navigationIdentity, session });
    return openSavedContent(candidate, { isCurrent });
  }

  function openIssueContent(candidate, session, { isCurrent = null } = {}) {
    if (!readerOwner || session.scope?.workspace_id !== readerOwner.workspace_id || session.scope?.actor_id !== readerOwner.actor_id) {
      throw new Error("账号已变化，请重新读取练习疑问；没有打开其他账号的记录。");
    }
    setLastIssueInbox({ identity: navigationIdentity, session });
    return openSavedContent(candidate, { isCurrent });
  }

  function updateFocusTool(toolId, scope = studioScope) {
    setPresentation((current) => ({ ...current, tools: { ...current.tools, [scope]: toolId } }));
  }

  function changePresentationMode(mode) {
    if (mode === presentation.mode) return;
    requestNavigation(() => {
      setCitationReturn(null);
      setOverviewReadingReturn(null);
      let targetPanel = focusPanelId;
      if (mode === "split") {
        const panelIds = getStudioPanelIds(splitLayout.studioLayout);
        const existingPanel = panelIds.find(id => (splitLayout.panelTools[id] ?? getPanelType(id)) === activeTool);
        targetPanel = existingPanel ?? createPanelId(activeTool);
        const studyPair = getVideoStudyPanelPair(splitLayout.studioLayout, splitLayout.panelTools);
        const target = studyPair && activeTool !== "preview" ? studyPair.readingPanelId
          : panelIds.includes(splitFocusedPanel) ? splitFocusedPanel
          : getVisibleStudioPanelIds(splitLayout.studioLayout)[0] ?? panelIds[0];
        const singlePanel = typeof splitLayout.studioLayout === "string" ? splitLayout.studioLayout : null;
        const singleTool = splitLayout.panelTools[singlePanel] ?? getPanelType(singlePanel);
        const pairSinglePanel = mediaPreviewEnabled && studioScope === "video" && singlePanel
          && (activeTool === "preview" || isVideoStudyReadingTool(activeTool))
          && (singleTool === "preview" || isVideoStudyReadingTool(singleTool));
        const companion = pairSinglePanel ? createPanelId(activeTool === "preview" ? "ai-summary" : "preview") : null;
        setLayout(current => {
          let studioLayout = existingPanel ? activateStudioPanel(current.studioLayout, existingPanel)
            : target ? addStudioPanelTab(current.studioLayout, target, targetPanel) : targetPanel;
          if (pairSinglePanel && current.studioLayout === singlePanel) {
            const videoPanel = activeTool === "preview" ? targetPanel : singleTool === "preview" ? singlePanel : companion;
            const readingPanel = activeTool === "preview" ? isVideoStudyReadingTool(singleTool) ? singlePanel : companion
              : singleTool === "preview" ? targetPanel : studioLayout;
            studioLayout = { type: "split", direction: "row", children: [videoPanel, readingPanel] };
          }
          return { ...current, studioLayout: studioLayout?.direction === "row" ? equalizeStudioPanels(studioLayout) : studioLayout,
            panelTools: existingPanel ? current.panelTools : { ...current.panelTools, [targetPanel]: activeTool } };
        });
        setFocusedPanel(targetPanel);
        setIsSidebarOpen(false);
      }
      setPresentation((current) => ({ ...current, mode, tools: { ...current.tools, [studioScope]: activeTool } }));
      focusPaneAnchor(targetPanel, "[data-workspace-pane-title]");
    });
  }

  useEffect(() => {
    persistWorkspacePresentation(presentation, state.preferenceStorage);
  }, [presentation, state.preferenceStorage]);

  useEffect(() => {
    persistWorkspaceLayout(layoutsByScope.video, "video", state.preferenceStorage);
    persistWorkspaceLayout(layoutsByScope.series, "series", state.preferenceStorage);
  }, [layoutsByScope]);

  const selectedVideoKey = activeSeries && selectedVideo
    ? `${activeSeries.id}/${selectedVideo.id}`
    : null;
  const citationScopeKey = `${selectedContextType}:${activeSeries?.id ?? ""}:${selectedVideo?.id ?? ""}`;
  const currentSavedContentReturn = savedContentReturn?.identity === navigationIdentity ? savedContentReturn : null;
  const locationTarget = useMemo(() => utilityDialog === "issues" ? { kind: "issues" } : utilityDialog === "evidence" ? { kind: "evidence" }
    : !activeSeries ? { kind: "library" }
    : { kind: "content", seriesId: activeSeries.id, videoId: selectedContextType === "video" ? selectedVideo?.id ?? null : null,
      toolId: activeTool === "preview" && !mediaPreviewEnabled ? "overview" : activeTool,
      ...(activeTool === "notes" && currentNoteLocation?.noteId ? { noteId: currentNoteLocation.noteId } : {}),
      ...(activeTool === "practice" && currentPracticeEntry?.strict && currentPracticeEntry.seriesId === activeSeries.id
        && currentPracticeEntry.videoId === selectedVideo?.id
        ? { practiceEntry: currentPracticeEntry }
        : activeTool === "practice" && currentPracticeRecordLocation?.setId
          ? { practiceRecordId: currentPracticeRecordLocation.setId } : {}) },
  [utilityDialog, activeSeries?.id, selectedVideo?.id, selectedContextType, activeTool, currentNoteLocation?.noteId,
    currentPracticeEntry, currentPracticeRecordLocation?.setId, mediaPreviewEnabled]);
  useWorkspaceLocationNavigation({ target: locationTarget, ready: Boolean(library), privateReady: Boolean(readerOwner), identity: navigationIdentity, context: navigationContext,
    namespace: navigationScopeId, requestNavigation, onError: setSavedNavigationError, applyLocation: target => {
      if (target.kind === "issues") { openUtilityDialog("issues", true); return true; }
      if (target.kind === "evidence") { openUtilityDialog("evidence", true); return true; }
      if (target.kind === "library") {
        setUtilityDialog(null);
        setPracticeEntry(null);
        setSelectedNoteLocation(null);
        setSelectedPracticeRecordLocation(null);
        setReadingTarget(null);
        setSavedContentReturn(null);
        actions.enterLibraryHome?.();
        return true;
      }
      let entry = target.practiceEntry;
      if (entry) {
        try { entry = normalizeStrictPracticeEntry(entry, readerOwner, { requireScope: false }); }
        catch (failure) { setSavedNavigationError(failure.message); return false; }
      }
      const notesReadingReference = target.toolId === "notes" && target.videoId
        ? (target.noteId
          ? { sourceKind: "manual_note", noteId: target.noteId, fromLocation: true }
          : { sourceKind: "manual_note", clearNote: true, fromLocation: true })
        : null;
      return openSavedContent({
        ...target,
        practiceEntry: entry,
        practiceRecordId: target.practiceRecordId ?? null,
        ...(notesReadingReference ? { readingReference: notesReadingReference } : {}),
      }, { skipGuard: true });
    } });

  useEffect(() => () => window.clearTimeout(copyResetTimerRef.current), []);

  useEffect(() => {
    setLocationCopied(false);
    setCitationReturn(null);
    setOverviewReadingReturn(null);
    if (practiceEntry && `${selectedContextType}:${practiceEntry.seriesId}:${practiceEntry.videoId}` !== citationScopeKey) setPracticeEntry(null);
    if (selectedNoteLocation && `${selectedContextType}:${selectedNoteLocation.seriesId}:${selectedNoteLocation.videoId}` !== citationScopeKey) setSelectedNoteLocation(null);
    if (selectedPracticeRecordLocation && `${selectedContextType}:${selectedPracticeRecordLocation.seriesId}:${selectedPracticeRecordLocation.videoId}` !== citationScopeKey) setSelectedPracticeRecordLocation(null);
    if (activePracticeSetRef.current && `${selectedContextType}:${activePracticeSetRef.current.seriesId}:${activePracticeSetRef.current.videoId}` !== citationScopeKey) activePracticeSetRef.current = null;
    if (readingTarget && `${selectedContextType}:${readingTarget.seriesId}:${readingTarget.videoId ?? ""}` !== citationScopeKey) setReadingTarget(null);
    if (savedContentReturn && savedContentReturn.scope !== citationScopeKey) setSavedContentReturn(null);
    setSearchSourcePreview(null);
  }, [citationScopeKey]);

  async function copyCurrentLocationLink() {
    const shareTarget = locationTarget.kind === "content"
      && locationTarget.toolId === "practice"
      && !locationTarget.practiceEntry
      && !locationTarget.practiceRecordId
      && activePracticeSetRef.current?.identity === navigationIdentity
      && activePracticeSetRef.current.seriesId === locationTarget.seriesId
      && activePracticeSetRef.current.videoId === locationTarget.videoId
      && activePracticeSetRef.current.setId
      ? { ...locationTarget, practiceRecordId: activePracticeSetRef.current.setId }
      : locationTarget;
    try {
      const href = buildShareableWorkspaceLocation(window.location.href, shareTarget);
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(href);
      else throw new Error("当前浏览器环境不支持自动复制链接，请直接从地址栏复制。");
      setSavedNavigationError("");
      setLocationCopied(true);
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => setLocationCopied(false), 2000);
    } catch (failure) {
      setSavedNavigationError(failure instanceof Error ? failure.message : "复制学习链接失败，请直接从地址栏复制。");
    }
  }

  useEffect(() => {
    if (!pendingSavedNavigation) return;
    const { target, fromScope } = pendingSavedNavigation;
    const targetScope = `video:${target.seriesId}:${target.videoId}`;
    if (citationScopeKey === targetScope) {
      chat.openCitationReference?.({ ...target.reference, sourcePanelId: focusedPanel });
      setPendingSavedNavigation(null);
    } else if (citationScopeKey !== fromScope) setPendingSavedNavigation(null);
  }, [pendingSavedNavigation, citationScopeKey, chat.openCitationReference, focusedPanel]);

  function openReferenceTool(targetTool, referenceSourcePanelId, readingReturn = null, recordReturn = true) {
    const panelIds = getStudioPanelIds(layout.studioLayout);
    const sourcePanelId = panelIds.includes(referenceSourcePanelId) ? referenceSourcePanelId
      : panelIds.includes(focusedPanel) ? focusedPanel : panelIds[0];
    const sourceTool = sourcePanelId ? layout.panelTools[sourcePanelId] ?? getPanelType(sourcePanelId) : "studio";
    const existingPanelId = panelIds.find((panelId) => (layout.panelTools[panelId] ?? getPanelType(panelId)) === targetTool);
    const targetPanelId = existingPanelId ?? sourcePanelId ?? createPanelId(targetTool);
    if (recordReturn && (sourceTool !== targetTool || chatDrawerOpen)) {
      const parent = citationReturn?.identity === navigationIdentity && citationReturn.scope === citationScopeKey
        && citationReturn.targetPanelId === sourcePanelId && citationReturn.targetTool === sourceTool
        && (citationReturn.depth ?? 1) < 4 ? citationReturn : null;
      setCitationReturn({ identity: navigationIdentity, scope: citationScopeKey, targetPanelId, targetTool,
        sourcePanelId: sourcePanelId ?? targetPanelId, sourceTool, replaced: !existingPanelId, drawer: chatDrawerOpen,
        readingReturn: sourceTool === "overview" ? readingReturn : null, parent, depth: (parent?.depth ?? 0) + 1 });
    } else if (!recordReturn) setCitationReturn(null);
    setOverviewReadingReturn(null);
    if (focusMode) updateFocusTool(targetTool);
    else setLayout((current) => ({
      ...current,
      studioLayout: activateStudioPanel(current.studioLayout, targetPanelId) ?? targetPanelId,
      panelTools: { ...current.panelTools, [targetPanelId]: targetTool },
    }));
    setFocusedPanel(targetPanelId);
    if (chatDrawerOpen) chat.closeDrawer();
    focusPaneAnchor(targetPanelId, "[data-workspace-pane-title]", { root: containerRef.current,
      isCurrent: () => navigationContextRef.current.identity === navigationIdentity
        && navigationContextRef.current.seriesId === activeSeries?.id && navigationContextRef.current.videoId === selectedVideo?.id
        && navigationContextRef.current.tool === targetTool && navigationContextRef.current.panel === targetPanelId });
  }

  useEffect(() => {
    if (!activeSeries || !citationFocus || handledCitationRef.current === citationFocus) return;
    handledCitationRef.current = citationFocus;
    if (!Number.isFinite(citationFocus.seconds) && !citationFocus.chapterId) return;
    openReferenceTool(studioScope === "series" ? "series-overview" : "overview", citationFocus.sourcePanelId);
  }, [citationFocus, citationScopeKey]);

  useEffect(() => {
    if (!pendingCitationSeek) return;
    if (pendingCitationSeek.identity !== navigationIdentity) {
      setPendingCitationSeek(null);
      return;
    }
    const atOrigin = citationScopeKey === pendingCitationSeek.originScope;
    const atTarget = citationScopeKey === pendingCitationSeek.targetScope;
    if (!atOrigin && !atTarget) {
      setPendingCitationSeek(null);
      return;
    }
    if (!atTarget || handledCitationSeekRef.current === pendingCitationSeek.requestId) return;
    const availablePreview = tools?.preview?.previewUrl ?? previewUrl;
    if (tools && (tools.preview?.available === false || !availablePreview)) {
      setPendingCitationSeek(null);
      return;
    }
    if (!availablePreview) return;

    handledCitationSeekRef.current = pendingCitationSeek.requestId;
    const { reference, sourcePanelId } = pendingCitationSeek;
    const { readingReturn, seriesId: _seriesId, videoId: _videoId, ...seekReference } = reference;
    chat.openSeekReference?.({
      ...seekReference,
      seriesId: pendingCitationSeek.seriesId,
      videoId: pendingCitationSeek.videoId,
    });
    openReferenceTool("preview", sourcePanelId, readingReturn, false);
    setPendingCitationSeek(null);
  }, [pendingCitationSeek, navigationIdentity, citationScopeKey, tools, previewUrl, chat.openSeekReference]);

  useEffect(() => {
    setPlaybackTime(null);
    setPreviewPlaying(false);
    setFollowOverviewPlayback(false);
  }, [selectedVideoKey]);

  useEffect(() => {
    setPreviewSubtitlesEnabled(Boolean(tools?.preview?.subtitleUrl));
  }, [selectedVideoKey, tools?.preview?.subtitleUrl]);

  function beginResize(startEvent) {
    startEvent.preventDefault();
    startEvent.stopPropagation();

    const container = containerRef.current;
    if (!container) {
      return;
    }

    const startX = startEvent.clientX;
    const startSidebarWidth = layout.sidebarWidth;
    const containerWidth = container.getBoundingClientRect().width;

    function handlePointerMove(event) {
      const deltaX = event.clientX - startX;
      setLayout((current) => ({
        ...current,
        sidebarWidth: clampSidebarWidth({
          proposedWidth: startSidebarWidth + deltaX,
          containerWidth,
          hasRightPane,
        }),
      }));
    }

    function handlePointerUp() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
  }

  function handleResizeKeyDown(event) {
    const containerWidth = containerRef.current?.getBoundingClientRect().width ?? 0;
    if (!containerWidth) {
      return;
    }
    const proposedWidth = event.key === "ArrowLeft"
      ? layout.sidebarWidth - 32
      : event.key === "ArrowRight"
        ? layout.sidebarWidth + 32
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? containerWidth
            : null;
    if (proposedWidth == null) {
      return;
    }
    event.preventDefault();
    setLayout((current) => ({
      ...current,
      sidebarWidth: clampSidebarWidth({
        proposedWidth,
        containerWidth,
        hasRightPane,
      }),
    }));
  }

  function openStudioPanel(toolId, direction = "row", targetPanelId = focusedPanel) {
    if ((!mediaPreviewEnabled && toolId === 'preview') || !STUDIO_PANEL_TYPES.has(toolId) || !isPanelAllowedForScope(toolId, studioScope)) {
      return;
    }
    const existingPanel = toolId === "studio" ? null : getStudioPanelIds(layout.studioLayout).find((panelId) => (
      (layout.panelTools[panelId] ?? getPanelType(panelId)) === toolId
    ));
    if (existingPanel) {
      setLayout((current) => ({ ...current, studioLayout: activateStudioPanel(current.studioLayout, existingPanel) }));
      setFocusedPanel(existingPanel);
      return;
    }
    const panelId = createPanelId(toolId);
    setLayout((current) => {
      const resolvedTargetPanelId = targetPanelId ?? getStudioPanelIds(current.studioLayout)[0] ?? null;
      return {
        ...current,
        studioLayout: current.studioLayout && resolvedTargetPanelId
          ? splitStudioPanel(current.studioLayout, resolvedTargetPanelId, panelId, direction)
          : panelId,
        panelTools: { ...current.panelTools, [panelId]: toolId },
      };
    });
    setFocusedPanel(panelId);
  }

  function openChatCitationReference(reference, sourcePanelId = null) {
    requestNavigation(() => chat.openCitationReference({ ...reference, ...(sourcePanelId ? { sourcePanelId } : {}) }));
  }

  function openChatSeekReference(reference, sourcePanelId = null) {
    if (!reference || !Number.isFinite(reference.seconds)) return;
    requestNavigation(() => {
      const { readingReturn, ...seekReference } = reference;
      const canPlayVideo = mediaPreviewEnabled && studioScope === "video" && selectedVideo?.sourceType !== "audio"
        && selectedVideo?.status !== "source_missing" && tools?.preview?.available !== false && Boolean(tools?.preview?.previewUrl ?? previewUrl);
      if (canPlayVideo) {
        chat.openSeekReference?.(seekReference);
        openReferenceTool("preview", sourcePanelId, readingReturn);
      } else {
        chat.openCitationReference?.({ ...seekReference, ...(sourcePanelId ? { sourcePanelId } : {}) });
      }
    });
  }

  function openChatCitationSeekReference(reference, sourcePanelId = null) {
    if (!reference || !Number.isFinite(reference.seconds) || reference.seconds < 0 || !mediaPreviewEnabled) return;
    requestNavigation(() => {
      const target = findSavedNavigationTarget(library, {
        seriesId: reference.seriesId || activeSeries?.id,
        videoId: reference.videoId || selectedVideo?.id,
      });
      if (!target?.series?.id || !target?.video?.id || target.video.status === "source_missing"
        || target.video.sourceType === "audio") return;
      const isCurrentTarget = selectedContextType === "video" && activeSeries?.id === target.series.id
        && selectedVideo?.id === target.video.id;
      if (isCurrentTarget && (tools?.preview?.available === false
        || !(tools?.preview?.previewUrl ?? previewUrl))) return;
      const targetScope = `video:${target.series.id}:${target.video.id}`;
      const requestId = `${++citationSeekRevisionRef.current}-${targetScope}-${reference.seconds}`;
      setPendingCitationSeek({
        identity: navigationIdentity,
        requestId,
        originScope: citationScopeKey,
        targetScope,
        seriesId: target.series.id,
        videoId: target.video.id,
        reference: {
          ...reference,
          seriesId: target.series.id,
          videoId: target.video.id,
        },
        sourcePanelId,
      });
      if (selectedContextType !== "video"
        || activeSeries?.id !== target.series.id
        || selectedVideo?.id !== target.video.id) {
        actions.selectVideo(target.series.id, target.video.id);
      }
    });
  }

  function setPanelTool(panelId, toolId) {
    if ((!mediaPreviewEnabled && toolId === 'preview') || !STUDIO_PANEL_TYPES.has(toolId) || !isPanelAllowedForScope(toolId, studioScope)) return;
    if (panelId && (layout.panelTools[panelId] ?? getPanelType(panelId)) === toolId) return;
    requestNavigation(() => {
      learning.current?.markTool(toolId);
      setSavedContentReturn(null);
      setReadingTarget(null);
      if (toolId !== "notes") setSelectedNoteLocation(null);
      if (toolId !== "practice") {
        setPracticeEntry(null);
        setSelectedPracticeRecordLocation(null);
        activePracticeSetRef.current = null;
      }
      const targetPanelId = panelId ?? createPanelId(toolId);
      setCitationReturn(null);
      setOverviewReadingReturn(null);
      if (focusMode) updateFocusTool(toolId);
      else setLayout((current) => ({
        ...current,
        studioLayout: activateStudioPanel(current.studioLayout, targetPanelId) ?? targetPanelId,
        panelTools: { ...current.panelTools, [targetPanelId]: toolId },
      }));
      setFocusedPanel(targetPanelId);
      focusPaneAnchor(targetPanelId, toolId === "studio" ? "[data-workspace-tool-index-heading]" : "[data-workspace-pane-title]");
    });
  }

  function selectLearningTool(toolId) {
    const visibleLayout = isNarrow ? activateStudioPanel(layout.studioLayout, focusedPanel) : layout.studioLayout;
    const studyPair = focusMode ? null : getVideoStudyPanelPair(visibleLayout, layout.panelTools);
    const panelId = studyPair ? toolId === "preview" ? studyPair.videoPanelId : studyPair.readingPanelId : focusedPanel;
    if (!focusMode && panelId !== focusedPanel && (layout.panelTools[panelId] ?? getPanelType(panelId)) === toolId) {
      requestNavigation(() => {
        setFocusedPanel(panelId);
        focusPaneAnchor(panelId, "[data-workspace-pane-title]");
      });
      return;
    }
    setPanelTool(panelId, toolId);
  }

  function resumeLearning(record) {
    const course = library?.series?.find((series) => series.id === record.series_id);
    if (!course?.videos?.some((video) => video.id === record.video_id)) {
      setResumeNavigationError("上次学习的课节暂不在当前书架，请刷新后再继续。");
      void learning.refreshResume?.();
      void actions.refreshLibrary?.();
      return;
    }
    requestNavigation(() => {
      setResumeNavigationError("");
      const toolId = record.last_tool === "preview" && !mediaPreviewEnabled ? "overview" : record.last_tool;
      const targetTool = isPanelAllowedForScope(toolId, "video") ? toolId : "ai-summary";
      setPresentation((current) => ({ ...current, tools: { ...current.tools, video: targetTool } }));
      let targetPanel = "focus::video";
      if (!focusMode) {
        const videoLayout = layoutsByScope.video;
        const panelIds = getStudioPanelIds(videoLayout.studioLayout);
        targetPanel = panelIds.find((panelId) => (videoLayout.panelTools[panelId] ?? getPanelType(panelId)) === targetTool)
          ?? panelIds[0] ?? createPanelId(targetTool);
        setLayoutsByScope((current) => ({ ...current, video: { ...current.video,
          studioLayout: activateStudioPanel(current.video.studioLayout, targetPanel) ?? targetPanel,
          panelTools: { ...current.video.panelTools, [targetPanel]: targetTool } } }));
        setFocusedPanel(targetPanel);
        if (matchesCompactSplitViewport()) {
          setIsSidebarOpen(false);
        }
      }
      actions.selectVideo(record.series_id, record.video_id);
      if (isNarrow) setIsSidebarOpen(false);
      focusPaneAnchor(targetPanel, "[data-workspace-pane-title]");
    });
  }

  function openVideoTool(videoId, toolId) {
    if (!activeSeries || !isPanelAllowedForScope(toolId, "video")) {
      return;
    }
    requestNavigation(() => openVideoToolUnchecked(videoId, toolId));
  }

  function openVideoToolUnchecked(videoId, toolId) {
    if (focusMode) {
      updateFocusTool(toolId, "video");
      actions.selectVideo(activeSeries.id, videoId);
      focusPaneAnchor("focus::video", "[data-workspace-pane-title]");
      return;
    }
    const videoLayout = layoutsByScope.video;
    const panelIds = getStudioPanelIds(videoLayout.studioLayout);
    const existingPanelId = panelIds.find((panelId) => (
      (videoLayout.panelTools[panelId] ?? getPanelType(panelId)) === toolId
    ));
    const targetPanelId = existingPanelId ?? panelIds[0] ?? createPanelId(toolId);

    setLayoutsByScope((current) => {
      const currentVideoLayout = current.video;
      const currentPanelIds = getStudioPanelIds(currentVideoLayout.studioLayout);
      const currentExistingPanelId = currentPanelIds.find((panelId) => (
        (currentVideoLayout.panelTools[panelId] ?? getPanelType(panelId)) === toolId
      ));
      const panelId = currentExistingPanelId ?? currentPanelIds[0] ?? targetPanelId;
      return {
        ...current,
        video: {
          ...currentVideoLayout,
          studioLayout: activateStudioPanel(currentVideoLayout.studioLayout, panelId) ?? panelId,
          panelTools: {
            ...currentVideoLayout.panelTools,
            [panelId]: toolId,
          },
        },
      };
    });
    setFocusedPanel(targetPanelId);
    actions.selectVideo(activeSeries.id, videoId);
    focusPaneAnchor(targetPanelId, "[data-workspace-pane-title]");
  }

  function closeStudioPanel(panelId) {
    setLayout((current) => {
      const panelTools = { ...current.panelTools };
      delete panelTools[panelId];
      return {
        ...current,
        studioLayout: removeStudioPanel(current.studioLayout, panelId, studioScope, panelTools),
        panelTools,
      };
    });
    setFocusedPanel((current) => current === panelId ? null : current);
  }

  function changeStudioLayout(studioLayout) {
    const previousVisible = getVisibleStudioPanelIds(savedLayout.studioLayout);
    const nextVisible = getVisibleStudioPanelIds(studioLayout);
    const activatedPanel = nextVisible.find((panelId) => !previousVisible.includes(panelId));
    setLayout((current) => ({ ...current, studioLayout }));
    setFocusedPanel((current) => activatedPanel ?? (nextVisible.includes(current) ? current : nextVisible[0]));
  }

  function updateChatDrawerWidth(proposedWidth) {
    setLayout((current) => ({
      ...current,
      chatDrawerWidth: clampChatDrawerWidth({ proposedWidth, viewportWidth: window.innerWidth }),
    }));
  }

  function renderVideoPlayerPane() {
    if (selectedVideo) {
      if (selectedVideo.status === "source_missing") {
        return (
          <div className="flex h-full items-center justify-center p-8">
            <WorkspaceStateBlock
              title="媒体链接已丢失"
              description="请在左侧点击“链接媒体”，文件选择框会打开原始文件所在目录。"
              dashed
            />
          </div>
        );
      }
      return (
        <div className="workspace-preview-body flex h-full min-h-0 flex-col p-3">

          <WorkspaceVideoPlayer
            videoSource={(tools?.preview?.previewUrl ?? previewUrl) ? api.resourceUrl(tools?.preview?.previewUrl ?? previewUrl) : undefined}
            subtitleSource={tools?.preview?.subtitleUrl ?? null}
            playerSeekRequest={consumedSeekRequestsRef.current.get(selectedVideoKey) === playerSeekRequest ? null : playerSeekRequest}
            videoSourceType={selectedVideo?.sourceType}
            playbackRate={previewPlaybackRate}
            onPlaybackRateChange={setPreviewPlaybackRate}
            onUserSeek={seconds => {
              if (selectedVideoKey) playbackPositionsRef.current.set(selectedVideoKey, seconds);
              learning.current?.trackPlayback(seconds);
            }}
            resumeSeconds={learning.enabled ? learning.current?.ready ? learning.current.progress.position_seconds : null
              : selectedVideoKey ? playbackPositionsRef.current.get(selectedVideoKey) ?? null : null}
            resumeRevision={learning.current?.restoreRevision ?? 0}
            resumeScopeKey={`${learning.owner?.workspace_id ?? ""}:${learning.owner?.actor_id ?? ""}`}
            onSeekApplied={(request, seconds) => {
              if (selectedVideoKey) {
                consumedSeekRequestsRef.current.set(selectedVideoKey, request);
                playbackPositionsRef.current.set(selectedVideoKey, seconds);
              }
              learning.current?.trackPlayback(seconds);
            }}
            onTimeUpdate={(seconds) => {
              setPlaybackTime(seconds);
              if (selectedVideoKey && Number.isFinite(seconds) && seconds >= 0) {
                playbackPositionsRef.current.set(selectedVideoKey, seconds);
              }
              if (previewPlaying) learning.current?.trackPlayback(seconds);
            }}
            onPlaybackEnded={() => {
              if (selectedVideoKey) {
                if (learning.enabled) {
                  const seconds = playbackPositionsRef.current.get(selectedVideoKey);
                  if (Number.isFinite(seconds)) learning.current?.trackPlayback(seconds);
                } else playbackPositionsRef.current.delete(selectedVideoKey);
              }
            }}
            subtitlesEnabled={previewSubtitlesEnabled}
            onSubtitlesEnabledChange={setPreviewSubtitlesEnabled}
            subtitleStyle={previewSubtitleStyle}
            onSubtitleStyleChange={setPreviewSubtitleStyle}
            onPlaybackStateChange={setPreviewPlaying}
            followOverviewPlayback={followOverviewPlayback}
            onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
          />
        </div>
      );
    }
    return (
      <div className="flex h-full items-center justify-center p-8">
        <WorkspaceStateBlock
          title="选择视频以开始预览"
          description="在左侧选一个视频，这里会显示播放器。"
          dashed
        />
      </div>
    );
  }

  function renderStudioPanel(panelId, fallbackToolId) {
    const toolId = layout.panelTools[panelId] ?? fallbackToolId;
    if (toolId === "preview") {
      return renderVideoPlayerPane();
    }
    if (toolId === "ai-chat") {
      return <Suspense fallback={<WorkspaceSidePaneLoadingState title="正在载入分析助手" />}><WorkspaceChatPanel {...chatPanelProps} onOpenCitationReference={(reference) => openChatCitationReference(reference, panelId)} onOpenSeekReference={(reference) => openChatSeekReference(reference, panelId)} /></Suspense>;
    }
    if (toolId === "practice") {
      const entry = currentPracticeEntry?.seriesId === activeSeries?.id && currentPracticeEntry?.videoId === selectedVideo?.id ? currentPracticeEntry : null;
      return <WorkspaceVideoScopePane page={navigationPage} learning={learning.current} practiceEntry={entry}
        linkedPracticeRecordId={entry?.strict ? null : currentPracticeRecordLocation?.setId ?? null}
        onSelectedPracticeRecordChange={(setId) => {
          if (!activeSeries?.id || !selectedVideo?.id) return;
          setSelectedPracticeRecordLocation(setId ? { identity: navigationIdentity, seriesId: activeSeries.id, videoId: selectedVideo.id, setId } : null);
        }}
        onActivePracticeRecordChange={(setId) => {
          activePracticeSetRef.current = activeSeries?.id && selectedVideo?.id && setId
            ? { identity: navigationIdentity, seriesId: activeSeries.id, videoId: selectedVideo.id, setId } : null;
        }}
        onDismissMissingPracticeRecord={() => setSelectedPracticeRecordLocation(null)}
        onOpenCitationSeek={reference => openChatCitationSeekReference(reference, panelId)}
        sourcePanelId={panelId} panelToolId={toolId} onPanelSelectTool={(nextTool) => setPanelTool(panelId, nextTool)} onOpenPracticeVideo={(videoId) => openVideoTool(videoId, "practice")} embeddedInStudioPanel />;
    }
    if (toolId === "series-overview" || toolId === "series-mindmap") {
      return <WorkspaceVideoScopePane page={navigationPage} learning={learning.current} onOpenCitationSeek={reference => openChatCitationSeekReference(reference, panelId)} sourcePanelId={panelId} panelToolId={toolId} onPanelSelectTool={(nextTool) => setPanelTool(panelId, nextTool)} onOpenVideoSummary={(videoId) => openVideoTool(videoId, "ai-summary")} embeddedInStudioPanel />;
    }
    const target = readingTarget?.seriesId === activeSeries?.id && readingTarget?.videoId === selectedVideo?.id && readingTarget?.toolId === toolId ? readingTarget : null;
    const returnTarget = overviewReadingReturn?.identity === navigationIdentity && overviewReadingReturn.scope === citationScopeKey
      && overviewReadingReturn.panelId === panelId && toolId === "overview" ? overviewReadingReturn : null;
    return <WorkspaceVideoScopePane page={navigationPage} learning={learning.current} readingTarget={target}
      onSelectedNoteChange={toolId === "notes" ? (noteId) => {
        if (!activeSeries?.id || !selectedVideo?.id) return;
        setSelectedNoteLocation(noteId ? { identity: navigationIdentity, seriesId: activeSeries.id, videoId: selectedVideo.id, noteId } : null);
        if (!noteId) setReadingTarget((current) => current?.sourceKind === "manual_note" ? null : current);
      } : null}
      onDismissMissingNote={toolId === "notes" ? () => {
        setSelectedNoteLocation(null);
        setReadingTarget((current) => current?.sourceKind === "manual_note" ? null : current);
      } : null}
      readingReturn={returnTarget}
      onReadingReturnConsumed={consumed => setOverviewReadingReturn(current => current === consumed ? null : current)}
      aiSummaryTemplate={aiSummaryTemplate} onAiSummaryTemplateChange={changeAiSummaryTemplate}
      showLearningProgress={readingFooterHasProgress && toolId === focusTool}
      readingGuideRequest={readingGuide?.identity === navigationIdentity && readingGuide.seriesId === activeSeries?.id
        && readingGuide.videoId === selectedVideo?.id && readingGuide.toolId === toolId ? readingGuide : null}
      onPrepareQuestion={prepareReadingQuestion} onOpenReadingMarks={() => openUtilityDialog("marks")}
      onOpenReadingReference={reference => openSavedContent(savedReadingMarkNavigation(reference))}
      onOpenSearchSourcePreview={() => openSearchSourcePreview(target)}
      onOpenSeekReference={reference => openChatSeekReference(reference, panelId)}
      onOpenCitationSeek={reference => openChatCitationSeekReference(reference, panelId)}
      sourcePanelId={panelId} panelToolId={toolId} onPanelSelectTool={(nextTool) => setPanelTool(panelId, nextTool)} embeddedInStudioPanel playbackTime={playbackTime} followOverviewPlayback={followOverviewPlayback} onFollowOverviewPlaybackChange={setFollowOverviewPlayback} />;
  }

  function panelExportActions(toolId) {
    if (toolId === "studio" || toolId === "ai-chat") return [];
    return buildWorkspaceToolExportActions({ resourceUrl:api.resourceUrl,allowedExports:host.exportOptions,
      activeSeries,
      notes,
      summary,
      mindmap,
      seriesMindmap,
      toolId,
      selectedVideo,
      tools,
    });
  }

  function panelSubtitleSettings() {
    if (!tools?.preview?.subtitleUrl) return null;
    return {
      subtitlesEnabled: previewSubtitlesEnabled,
      onSubtitlesEnabledChange: setPreviewSubtitlesEnabled,
      followOverviewPlayback,
      onFollowOverviewPlaybackChange: setFollowOverviewPlayback,
      style: previewSubtitleStyle,
      onStyleChange: setPreviewSubtitleStyle,
    };
  }

  function renderPanelActions(panelId, toolId, compact = true) {
    const exportActions = panelExportActions(toolId);
    if (toolId === "preview") {
      return (
        <>
          {exportActions.length ? <WorkspaceExportMenu compact={compact} exportActions={exportActions} /> : null}
          {tools?.preview?.subtitleUrl ? (
            <Suspense fallback={null}><WorkspaceNativeSubtitleSettings {...panelSubtitleSettings()} /></Suspense>
          ) : null}
        </>
      );
    }
    if (toolId === "studio" || toolId === "ai-chat") {
      return null;
    }
    return exportActions.length ? <WorkspaceExportMenu compact={compact} exportActions={exportActions} /> : null;
  }

  function renderPanelTrailingActions(panelId, toolId) {
    if (toolId !== "preview") {
      return null;
    }
    return (
      <AnimatePresence initial={false}>
        {previewPlaying && tools?.overview?.generated === true ? (
          <motion.div
            initial={{ opacity: 0, x: 6, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 6, scale: 0.96 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            <button
              type="button"
              onClick={() => openChatCitationReference({ seconds: Number.isFinite(playbackTime) ? playbackTime : 0 }, panelId)}
              className="workspace-learning-jump-transcript inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:hover:bg-accent/15"
            >
              <Captions size={14} aria-hidden="true" />
              查看当前逐字稿
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    );
  }

  function renderPanelLeadingActions(panelId, toolId) {
    if (toolId === "studio") {
      return null;
    }
    if (currentSavedContentReturn?.scope === citationScopeKey) {
      const label = { reviews: "复习安排", search: "搜索结果", tasks: "下载与生成任务", marks: "摘录与书签", issues: "练习疑问", evidence: "学习证据" }[currentSavedContentReturn.dialog];
      return <WorkspaceBackButton onClick={() => requestNavigation(() => openUtilityDialog(currentSavedContentReturn.dialog, true))} label={`返回${label}`} visibleLabel={label} compactLabel={label} variant="breadcrumb" className="workspace-back-button--context-return" />;
    }
    if (citationReturn?.identity === navigationIdentity && citationReturn.scope === citationScopeKey && citationReturn.targetPanelId === panelId
      && citationReturn.targetTool === toolId) {
      const returnLabel = citationReturn.drawer ? "分析助手" : citationReturn.sourceTool === "ai-chat" ? "AI 对话" : resolveToolMeta(citationReturn.sourceTool).label;
      return <WorkspaceBackButton onClick={() => requestNavigation(() => {
        const panelIds = getStudioPanelIds(layout.studioLayout);
        const sourceTool = layout.panelTools[citationReturn.sourcePanelId] ?? getPanelType(citationReturn.sourcePanelId);
        if (!panelIds.includes(citationReturn.sourcePanelId) || !citationReturn.replaced && sourceTool !== citationReturn.sourceTool) {
          setCitationReturn(null);
          return;
        }
        if (citationReturn.replaced) {
          if (focusMode) updateFocusTool(citationReturn.sourceTool);
          else setLayout((current) => ({ ...current, panelTools: { ...current.panelTools, [panelId]: citationReturn.sourceTool } }));
        }
        if (!focusMode) setLayout((current) => ({ ...current, studioLayout: activateStudioPanel(current.studioLayout, citationReturn.sourcePanelId) }));
        setFocusedPanel(citationReturn.sourcePanelId);
        if (citationReturn.drawer) chat.openDrawer();
        const returnIntent = citationReturn.readingReturn;
        if (returnIntent && summary && returnIntent.content === JSON.stringify(summary)) {
          setReadingTarget(null);
          setFollowOverviewPlayback(false);
          setOverviewReadingReturn({ ...returnIntent, identity: navigationIdentity, scope: citationScopeKey,
            panelId: citationReturn.sourcePanelId, revision: ++savedNavigationRevisionRef.current });
        } else {
          setOverviewReadingReturn(null);
          focusPaneAnchor(citationReturn.sourcePanelId, "[data-workspace-pane-title]", { root: containerRef.current,
            isCurrent: () => navigationContextRef.current.identity === navigationIdentity
              && navigationContextRef.current.seriesId === activeSeries?.id && navigationContextRef.current.videoId === selectedVideo?.id });
        }
        setCitationReturn(citationReturn.parent ?? null);
      })} label={`返回${returnLabel}`} visibleLabel={returnLabel} compactLabel={returnLabel} variant="breadcrumb" className="workspace-back-button--context-return" />;
    }
    if (focusMode) return null;
    const parentLabel = studioScope === "series" ? "系列工具" : "视频工具";
    return (
      <WorkspaceBackButton
        onClick={() => setPanelTool(panelId, "studio")}
        label={`返回${parentLabel}`}
        variant="breadcrumb"
        visibleLabel={parentLabel}
        compactLabel={studioScope === "series" ? "系列" : "视频"}
      />
    );
  }

  if (state.loading && !summary) {
    const waitingForBackend = !state.backendReady;
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-transparent">
        <div className="workspace-panel max-w-md rounded-3xl border p-8 text-center">
          <h1 className="mb-3 text-2xl font-bold text-strong">
            {waitingForBackend ? "正在启动服务..." : "正在载入知识工作台"}
          </h1>
          <p className="text-subtle">
            {waitingForBackend
              ? "正在等待后端服务响应，请稍等...."
              : "正在扫描 `videos/` 目录并构建当前工作区。"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <WorkspaceNavigationScope value={navigationScopeId}><div ref={containerRef} data-workspace-navigation-scope={navigationScopeId} data-workspace-mode={presentation.mode} className="workspace-app-shell relative flex h-dvh w-full overflow-hidden bg-canvas text-strong transition-colors">
      {/* Left Sidebar: the open series' videos. The home page is a full-width grid of series instead. */}
      {activeSeries ? (<>
      {useOverlaySidebar && isSidebarOpen ? (
        <div
          aria-hidden="true"
          data-workspace-sidebar-backdrop
          onClick={() => setIsSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/25 backdrop-blur-[2px] transition-opacity"
        />
      ) : null}
      <aside
        style={
          isSidebarOpen && !useOverlaySidebar
            ? { width: `${layout.sidebarWidth}px` }
            : undefined
        }
        className={`workspace-sidebar-surface flex shrink-0 flex-col overflow-hidden bg-canvas ${
          useOverlaySidebar
            ? `absolute inset-y-0 left-0 z-40 w-full sm:w-[340px] sm:max-w-[85vw] sm:border-r sm:border-line sm:shadow-[0_18px_60px_rgba(0,0,0,0.18)] transition-transform duration-300 ease-in-out ${isSidebarOpen ? "translate-x-0" : "-translate-x-full pointer-events-none"}`
            : `relative z-10 transition-all duration-300 ease-in-out ${isSidebarOpen ? "opacity-100" : "w-0 opacity-0 m-0"}`
        }`}
        inert={!isSidebarOpen || chatDrawerOpen ? true : undefined}
      >
        {useOverlaySidebar ? (
          <button
            type="button"
            onClick={() => setIsSidebarOpen(false)}
            aria-label="收起列表"
            className="workspace-sidebar-close absolute right-3 top-3 z-20 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-muted text-faint transition-colors hover:bg-soft hover:text-strong"
          >
            <X size={18} />
          </button>
        ) : null}
        {sidebarHeader && <div className="shrink-0">{sidebarHeader}</div>}
        <div className="min-h-0 flex flex-1 flex-col">
          {(
            <Suspense fallback={<WorkspaceSidePaneLoadingState title="正在载入课程目录" />}>
            <WorkspaceLibraryPanel
              activeSeries={activeSeries}
              summary={summary}
              aiSummaryTemplate={aiSummaryTemplate}
              onAiSummaryTemplateChange={changeAiSummaryTemplate}
              indexSnapshot={state.knowledgeMemorySnapshot}
              selectedContextType={selectedContextType}
              selectedVideo={selectedVideo}
              isGeneratingSelectedVideo={generation.isGeneratingSummary}
              isGeneratingSeries={generation.isGeneratingSeries}
              seriesGenerationQueue={generation.seriesGenerationQueue}
              downloadingVideoKey={generation.downloadingVideoKey}
              onEnterLibraryHome={() => requestNavigation(actions.enterLibraryHome)}
              onSelectSeriesContext={() => requestNavigation(() => {
                actions.selectSeriesContext();
                if (useOverlaySidebar) setIsSidebarOpen(false);
              })}
              onSelectVideo={(...args) => requestNavigation(() => {
                actions.selectVideo(...args);
                if (useOverlaySidebar) setIsSidebarOpen(false);
              })}
              onGenerateVideo={actions.generateVideo}
              onProcessLinkedVideo={actions.processLinkedVideo}
              processingMode={shell.processingMode}
              onChangeProcessingMode={host.features?.sourceRegeneration === false ? null : actions.changeProcessingMode}
              allowSourceRegeneration={host.features?.sourceRegeneration !== false}
              summaryStyleInFooter={host.features?.summaryStyleAtConfirmation !== true}
              onRelinkVideo={actions.relinkVideo}
              onGenerateSeries={actions.generateSeries}
              onCancelGeneration={host.features?.generationCancellation === false ? null : actions.cancelGeneration}
              onDownloadVideo={actions.downloadVideo}
              onAddPlaygroundVideo={() => setImportModalState({ mode: "playground" })}
              onAddSeriesVideo={() => {
                if (!activeSeries) {
                  return;
                }
                setImportModalState({
                  mode: "series-video",
                  targetSeriesId: activeSeries.id,
                  targetSeriesTitle: activeSeries.title,
                });
              }}
              onDeleteSeries={actions.deleteSeries}
              onRequestRenameSeries={() => {
                if (activeSeries) {
                  setPendingRename({ kind: "series", title: activeSeries.title, entityLabel: "系列名称" });
                }
              }}
              onRequestDeleteSeries={() => {
                if (!activeSeries) {
                  return;
                }
                setPendingDelete({
                  kind: "series",
                  title: "删除整个系列？",
                  description: `将删除“${activeSeries.title}”及其所有视频与产物。该操作不可撤销。`,
                });
              }}
              onRequestDeleteCurrentVideo={() => {
                if (!selectedVideo) {
                  return;
                }
                setPendingDelete({
                  kind: "video",
                  title: "删除当前视频？",
                  description: `将删除“${selectedVideo.title}”及其相关产物。该操作不可撤销。`,
                });
              }}
              onRequestBulkDelete={(videoIds) => {
                const targets = Array.isArray(videoIds) ? [...new Set(videoIds)] : [];
                if (targets.length === 0) {
                  return;
                }
                setPendingDelete({
                  kind: "videos",
                  videoIds: targets,
                  title: `删除 ${targets.length} 个视频？`,
                  description: "将删除所选视频及其相关产物。该操作不可撤销。",
                });
              }}
              onRequestRenameCurrentVideo={() => {
                if (selectedVideo) {
                  setPendingRename({ kind: "video", title: selectedVideo.title, entityLabel: "视频名称" });
                }
              }}
              downloadProgress={generation.videoDownloadProgress}
              downloadError={generation.videoDownloadError}
              downloadErrorKey={generation.videoDownloadErrorKey}
              currentAsrModel={currentAsrModel}
              ragModels={generation.ragModels}
              onOpenSettings={() => actions.openSettingsPanel("ai")}
            />
            </Suspense>
          )}
        </div>
        {sidebarFooter && <div className="shrink-0 border-t border-line/70 px-4 py-3">{sidebarFooter}</div>}
      </aside>
      {!useOverlaySidebar && isSidebarOpen ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整来源列表宽度"
          aria-valuemin={WORKSPACE_LAYOUT_LIMITS.sidebarMinWidth}
          aria-valuenow={Math.round(layout.sidebarWidth)}
          aria-valuetext={`${Math.round(layout.sidebarWidth)} 像素`}
          inert={chatDrawerOpen ? true : undefined}
          onPointerDown={beginResize}
          onKeyDown={handleResizeKeyDown}
          className="workspace-sidebar-resizer group relative z-30 -mx-1.5 hidden w-3 shrink-0 cursor-col-resize touch-none outline-none md:block"
        >
          <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-accent group-focus-visible:w-0.5 group-focus-visible:bg-accent" />
        </div>
      ) : null}
      </>) : null}

      {/* Main Studio Area */}
      <main
        className="workspace-main-surface relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-canvas"
        inert={chatDrawerOpen ? true : undefined}
      >
        <WorkspaceToolbar
          brand={brand}
          toolbarExtras={toolbarExtras}
          toolbarTrailing={toolbarTrailing}
          toolbarButtons={toolbarButtons}
          settingsOpen={state.settingsPanelOpen}
          activeSeries={activeSeries}
          onEnterLibraryHome={() => requestNavigation(actions.enterLibraryHome)}
          onToggleSettingsPanel={SettingsPanel ? actions.toggleSettingsPanel : null}
          onOpenUsagePage={UsagePanel ? actions.openUsagePage : null}
          onOpenUpdate={() => actions.openSettingsPanel("update")}
          onOpenSearch={api.searchWorkspace ? () => openUtilityDialog("search") : null}
          onOpenTasks={api.loadJobs ? () => openUtilityDialog("tasks") : null}
          onOpenReviews={api.loadReviewQueue ? () => openUtilityDialog("reviews") : null}
          onOpenReadingMarks={api.fetchJson ? () => openUtilityDialog("marks") : null}
          onOpenPracticeIssues={api.loadPracticeIssueInbox ? () => openUtilityDialog("issues", true) : null}
          onOpenLearningEvidence={api.loadLearningEvidenceTimeline ? () => openUtilityDialog("evidence", true) : null}
          isSidebarOpen={isSidebarOpen}
          onToggleSidebar={activeSeries ? () => setIsSidebarOpen(!isSidebarOpen) : null}
          onToggleChatDrawer={chatScopeActive ? chat.toggleDrawer : null}
          chatDrawerOpen={chatDrawerOpen}
          assistantButtonRef={chatDrawerTriggerRef}
        />

        {visibleError && (
          <div role="alert" className="relative z-20 mx-4 mt-3 flex flex-shrink-0 items-start justify-between gap-4 rounded-[16px] border border-danger-border/70 bg-danger-subtle px-4 py-3 text-sm text-danger md:mx-5">
            <div className="min-w-0 flex-1 break-words">
              {visibleError}
            </div>
            {typeof actions.clearError === "function" ? (
              <button
                type="button"
                onClick={() => { setSavedNavigationError(""); actions.clearError(); }}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-danger-muted transition-colors hover:bg-danger-subtle hover:text-danger"
                title="关闭错误提示"
                aria-label="关闭错误提示"
              >
                <X size={16} />
              </button>
            ) : null}
          </div>
        )}

        <WorkspaceKnowledgeMemoryStatusBar
          snapshot={state.knowledgeMemorySnapshot}
          hasGeneratedContent={Boolean(library?.series?.some((series) => series.videos?.some((video) => video.processed)))}
        />

        <div className="flex-1 min-h-0 relative overflow-hidden bg-transparent">
          {!activeSeries ? (
            <AnimatePresence mode="wait">
              <Suspense fallback={<WorkspaceSidePaneLoadingState title="正在载入工作区首页" />}>
                <WorkspaceLibraryHomePane
                  library={library}
                  learningResume={learning.resume}
                  learningResumeLoading={learning.resumeLoading}
                  learningResumeError={resumeNavigationError || learning.resumeError}
                  onResumeLearning={resumeLearning}
                  onRetryLearningResume={learning.refreshResume}
                  learningTools={LIBRARY_SHORTCUTS.some(({ method }) => api[method]) ? <nav aria-label="学习资料工具" className="workspace-library-shortcuts">
                    {LIBRARY_SHORTCUTS.filter(({ method }) => api[method]).map(({ dialog, label, icon: Icon }) =>
                      <button key={dialog} type="button" onClick={() => openUtilityDialog(dialog, dialog === "issues" || dialog === "evidence")}>
                        <Icon size={16} strokeWidth={1.65} aria-hidden="true" />{label}
                      </button>)}
                  </nav> : null}
                  onSelectVideo={(seriesId, videoId) => {
                    actions.selectVideo(seriesId, videoId);
                    if (useOverlaySidebar) setIsSidebarOpen(false);
                  }}
                  onSelectSeries={(seriesId) => {
                    actions.selectSeries(seriesId);
                    if (useOverlaySidebar) setIsSidebarOpen(false);
                  }}
                  onAddSeries={() => setImportModalState({ mode: "series" })}
                  onRefreshLibrary={actions.refreshLibrary}
                  onRequestBulkDelete={(seriesIds) => {
                    if (seriesIds.length === 0) {
                      return;
                    }
                    setPendingDelete({
                      kind: "series-batch",
                      seriesIds,
                      title: `删除 ${seriesIds.length} 个系列？`,
                      description: "将删除所选系列、其中的全部视频及产物。该操作不可撤销。",
                    });
                  }}
                  linkStart={linkStart}
                  showPlayground={host.features?.playground !== false}
                  inboxComingSoon={host.features?.bilibiliExtension === "coming-soon"}
                />
              </Suspense>
            </AnimatePresence>
          ) : isPlaygroundHome ? (
            <div className="flex h-full items-center justify-center p-8"><WorkspaceStateBlock title="选择一个视频开始分析" dashed /></div>
          ) : (
            <WorkspaceErrorBoundary
              title="课程页面加载遇到问题"
              resetKey={`${activeSeries.id}:${selectedVideo?.id ?? ""}:${activeTool}`}
              onReset={() => actions.enterLibraryHome?.()}
            >
            <div className="workspace-learning-stage">
            <div className="workspace-learning-sheet" data-workspace-mode={presentation.mode} data-reading-layout={focusMode ? readingLayout : "compact"}>
              {focusMode ? <WorkspaceLearningHeader
                activeSeries={activeSeries} selectedVideo={selectedVideo} scope={studioScope}
                mode={presentation.mode} toolId={activeTool} panelId={focusPanelId}
                progress={selectedContextType === "video"
                  && !readingFooterHasProgress
                  ? <Suspense fallback={null}><WorkspaceLearningProgress variant="inline" learning={learning.current} onReloadContent={actions.retryVideoContent} /></Suspense>
                  : null}
                layoutControl={focusMode ? <WorkspaceReadingLayoutSwitcher value={readingLayout} onChange={setReadingLayout} /> : null}
                readingLayout={focusMode ? readingLayout : "compact"}
                showNavigation={false}
                showModes={false}
                mediaPreviewEnabled={mediaPreviewEnabled}
                onSelectTool={selectLearningTool}
                onModeChange={changePresentationMode}
                leadingActions={focusMode ? renderPanelLeadingActions(focusPanelId, focusTool) : null}
                actions={focusMode ? renderPanelActions(focusPanelId, focusTool, false) : null}
                trailingActions={focusMode ? (
                  <>
                    {renderPanelTrailingActions(focusPanelId, focusTool)}
                    <button
                      type="button"
                      onClick={() => void copyCurrentLocationLink()}
                      aria-label="复制当前学习位置链接"
                      title="复制当前学习位置链接"
                      className="workspace-learning-copy-link inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-subtle transition-colors duration-150 hover:bg-sunken hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      {locationCopied ? <Check size={14} strokeWidth={1.7} aria-hidden="true" /> : <Link2 size={14} strokeWidth={1.7} aria-hidden="true" />}
                      <span>{locationCopied ? "已复制" : "复制链接"}</span>
                    </button>
                  </>
                ) : null}
              /> : <h1 className="sr-only">{selectedVideo?.title || activeSeries?.title || "课程学习"}</h1>}
              {splitProgressNeedsAttention && selectedContextType === "video" ? <div className="workspace-learning-split-progress">
                <Suspense fallback={null}><WorkspaceLearningProgress variant="inline" learning={learning.current} onReloadContent={actions.retryVideoContent} /></Suspense>
              </div> : null}
              <ReadingLayoutOutlineContext.Provider value={readingOutlineContextValue}>
              <div className="workspace-learning-body">
                {focusMode ? (
                  <>
                    <div id="workspace-learning-content" role="tabpanel" aria-labelledby={`learning-tab-${focusTool}`} data-workspace-pane-id={focusPanelId} data-learning-tool={focusTool} className="workspace-focus-content h-full min-h-0 overflow-hidden">
                      {renderStudioPanel(focusPanelId, focusTool)}
                    </div>
                    {showStudioCompanion ? (
                      <WorkspaceStudyCompanionRail
                        scope={studioScope}
                        toolId={focusTool}
                        mediaPreviewEnabled={mediaPreviewEnabled}
                        onSelectTool={selectLearningTool}
                        outlineSlotRef={setStudioOutlineEl}
                        hasOutline={hasStudioOutline}
                        showTools={false}
                      />
                    ) : null}
                  </>
                ) : (
                  <div id="workspace-learning-content" role="tabpanel" aria-labelledby={`learning-tab-${activeTool}`} className="workspace-learning-split h-full min-h-0">
                    <Suspense fallback={<WorkspaceSidePaneLoadingState title="正在载入分栏工作区" />}>
                    <WorkspaceStudioPanels
                      narrow={isNarrow}
                      layout={layout.studioLayout}
                      panelTools={layout.panelTools}
                      focusedPanel={focusedPanel}
                      onFocus={(panelId) => isNarrow ? requestNavigation(() => setFocusedPanel(panelId)) : setFocusedPanel(panelId)}
                      onClose={(panelId) => requestNavigation(() => closeStudioPanel(panelId))}
                      onSplit={(panelId, direction) => requestNavigation(() => openStudioPanel("studio", direction, panelId))}
                      onAddPanel={() => requestNavigation(() => openStudioPanel("studio", "row", null))}
                      onLayoutChange={changeStudioLayout}
                      onRequestNavigation={requestNavigation}
                      renderPanel={renderStudioPanel}
                      renderPanelActions={renderPanelActions}
                      renderPanelLeadingActions={renderPanelLeadingActions}
                      renderPanelTrailingActions={renderPanelTrailingActions}
                      contextLabel={studioScope === "series" ? "系列工具" : "视频工具"}
                    />
                    </Suspense>
                  </div>
                )}
                <WorkspaceLearningDock scope={studioScope} toolId={activeTool} mediaPreviewEnabled={mediaPreviewEnabled}
                  onSelectTool={selectLearningTool} mode={presentation.mode} onModeChange={changePresentationMode}
                  storage={state.preferenceStorage ?? host.storage}
                  progress={!focusMode && !splitProgressNeedsAttention && selectedContextType === "video"
                    ? <Suspense fallback={null}><WorkspaceLearningProgress variant="inline" learning={learning.current} onReloadContent={actions.retryVideoContent} /></Suspense> : null}
                  onEqualize={!focusMode && canEqualizeStudioPanels(layout.studioLayout)
                    ? () => {
                      const equalize = () => setLayout(current => ({ ...current, studioLayout: equalizeStudioPanels(current.studioLayout) }));
                      if (layout.studioLayout.direction === "row") equalize();
                      else requestNavigation(equalize);
                    } : null} />
              </div>
              </ReadingLayoutOutlineContext.Provider>
            </div>
          </div>
          </WorkspaceErrorBoundary>
          )}

          {/* Loading Overlay when generating AI Summary */}
          <AnimatePresence>
            {activeSeries && generation.showOverlay && generation.snapshot && (
              <Suspense fallback={null}>
                <WorkspaceGenerationOverlay
                  generationProgress={generation.progress}
                  generationSnapshot={generation.snapshot}
                  mode={shell.processingMode}
                  title={shell.processingMode === "transcript" ? "正在获取字幕" : generation.isGeneratingSeries ? "正在处理整个系列" : "正在生成 AI 概括"}
                  onCancel={host.features?.generationCancellation === false ? null : actions.cancelGeneration}
                  cancelLabel={generation.isGeneratingSeries ? "取消整个系列" : "取消本次生成"}
                />
              </Suspense>
            )}
          </AnimatePresence>
        </div>

        <WorkspaceConfirmDialog
          open={Boolean(pendingNavigation)}
          title={pendingNavigation?.changed ? "刚刚出现了新的编辑" : pendingNavigation?.blocked ? "内容正在保存" : "离开未保存的编辑？"}
          description={pendingNavigation?.changed ? "返回过程中内容发生了新的修改，已保留当前页面。请先保存或处理草稿，再重新返回。" : pendingNavigation?.blocked ? "保存正在进行，或原提交的受理结果尚未确认。请先等待或检查原提交，避免丢失正在写入的内容。" : "当前概括、笔记、练习或核对理由还有未可靠保存的修改。留在这里保存，或明确放弃修改后离开。"}
          confirmLabel={pendingNavigation?.blocked ? "我知道了" : "放弃修改并离开"}
          cancelLabel="留在当前页面"
          onCancel={() => setPendingNavigation(null)}
          onConfirm={() => {
            if (!pendingNavigation?.blocked && pendingNavigation?.context === navigationContextRef.current && !hasPendingWorkspaceEdits(containerRef.current)) pendingNavigation?.action?.({ discardConfirmed: true });
            setPendingNavigation(null);
          }}
        />
      </main>

      {/* Settings Overlay */}
      <AnimatePresence>
        {state.settingsPanelOpen && SettingsPanel && (
          <motion.div
            ref={settingsModalRef}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            role="dialog"
            aria-modal="true"
            aria-label="界面设置"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented && isTopmostSettings()) {
                event.preventDefault();
                event.stopPropagation();
                actions.closeSettingsPanel();
              }
            }}
            style={{ zIndex: settingsLayer }}
            className="fixed inset-0 z-50 bg-black/20 backdrop-blur-md flex justify-center items-center p-4 md:p-8"
          >
            <Suspense fallback={<WorkspaceModalLoadingState />}>
              <SettingsPanel page={page} />
            </Suspense>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Usage Overlay */}
      <AnimatePresence>
        {state.usagePageOpen && UsagePanel && (
          <motion.div
            ref={usageModalRef}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            role="dialog"
            aria-modal="true"
            aria-label="API 用量统计"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented && isTopmostUsage()) {
                event.preventDefault();
                event.stopPropagation();
                actions.closeUsagePage();
              }
            }}
            style={{ zIndex: usageLayer }}
            className="fixed inset-0 z-50 bg-black/20 backdrop-blur-md flex justify-center items-center p-4 md:p-8"
          >
            <Suspense fallback={<WorkspaceModalLoadingState />}>
              <UsagePanel page={page} />
            </Suspense>
          </motion.div>
        )}
      </AnimatePresence>

      {chatScopeActive && (chatDrawerOpen || chatDrawerMounted) ? <Suspense fallback={null}><ChatDrawer
        isOpen={chat.drawerOpen}
        onClose={chat.closeDrawer}
        restoreFocusRef={chatDrawerTriggerRef}
        fullWidth={isPhone}
        width={layout.chatDrawerWidth}
        onWidthChange={updateChatDrawerWidth}
        {...chatPanelProps}
      /> </Suspense> : null}

      {importModalState && ImportPanel && (
        <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开导入" onClose={() => setImportModalState(null)} />}><ImportPanel request={importModalState} page={page} onClose={() => setImportModalState(null)}
          onOpenImportedContent={target => openSavedContent({ ...target, toolId: target.toolId ?? (target.videoId ? "overview" : "series-overview") })} /></Suspense>
      )}

      {utilityDialog === "tasks" ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开下载与生成任务" onClose={() => setUtilityDialog(null)} />}><WorkspaceTaskCenter open library={library}
        onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef}
        onStartLearning={startLearningFromUtility} startLearningLabel={ImportPanel ? "添加视频" : "去课程库"}
        onOpenResource={resource => openSavedContent(savedTaskNavigation(resource, mediaPreviewEnabled))}
        onOpenSettings={tab => { setUtilityDialog(null); actions.openSettingsPanel(tab); }} /></Suspense> : null}
      {utilityDialog === "reviews" ? <WorkspaceDialog open title="复习安排" onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef}
        className="max-w-4xl" bodyClassName="mt-0"><Suspense fallback={<WorkspaceSidePaneLoadingState title="正在读取复习安排" />}>
          <WorkspaceReviewQueue scope={readerOwner} onOpenPractice={target => openSavedContent({ ...target, toolId: "practice", practiceEntry: target })}
            onStartPractice={startPracticeFromUtility} startPracticeLabel={practiceStartLabel}
            onOpenCitationReference={reference => openSavedContent({ seriesId: reference.seriesId, videoId: reference.videoId, toolId: "overview", reference })} />
        </Suspense></WorkspaceDialog> : null}
      {utilityDialog === "search" ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开全文搜索" onClose={() => setUtilityDialog(null)} />}><WorkspaceSearchDialog open api={api}
        scopeKey={library?.workspace?.id}
        initialQuery={searchSeed?.query ?? ""} initialPage={searchSeed?.page ?? 1}
        onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef}
        onSelect={(result, criteria) => {
          if (criteria) setLastSearch({ ...criteria, api, workspaceId: library?.workspace?.id });
          return openSavedContent(savedSearchNavigation(result, criteria?.query ?? searchSeed?.query ?? ""));
        }} /></Suspense> : null}
      {utilityDialog === "marks" ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开摘录与书签" onClose={() => setUtilityDialog(null)} />}>
        <WorkspaceReadingMarksDialog key={`${library?.workspace?.id}:${learning.owner?.actor_id ?? "unconfirmed"}:${activeSeries?.id ?? ""}:${selectedVideo?.id ?? ""}`} open
          scopeKey={`${library?.workspace?.id}:${learning.owner?.actor_id ?? "unconfirmed"}`}
          onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef}
          onStartReading={startReadingFromMarks} startReadingLabel={readingStartLabel}
          onOpenReference={reference => openSavedContent(savedReadingMarkNavigation(reference))} />
      </Suspense> : null}
      {utilityDialog === "issues" ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开练习疑问" onClose={() => setUtilityDialog(null)} />}>
        <WorkspacePracticeIssueInbox key={`${navigationScopeId}:${readerOwner?.workspace_id ?? ""}:${readerOwner?.actor_id ?? "unconfirmed"}`} open api={api}
          owner={readerOwner} storage={navigationStorage} library={library} initialSession={issueInboxSeed}
          onStartPractice={startPracticeFromUtility} startPracticeLabel={practiceStartLabel}
          onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef} onOpenIssue={openIssueContent} />
      </Suspense> : null}
      {utilityDialog === "evidence" ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在打开学习证据" onClose={() => setUtilityDialog(null)} />}>
        <WorkspaceLearningEvidenceTimeline key={`${navigationScopeId}:${readerOwner?.workspace_id ?? ""}:${readerOwner?.actor_id ?? "unconfirmed"}`} open api={api}
          owner={readerOwner} library={library} initialSession={learningEvidenceSeed}
          onStartPractice={startPracticeFromUtility} startPracticeLabel={practiceStartLabel}
          onClose={() => setUtilityDialog(null)} returnFocusRef={utilityReturnFocusRef} onOpenEvidence={openEvidenceContent} />
      </Suspense> : null}
      {searchSourcePreview?.api === api && searchSourcePreview.scope === citationScopeKey ? <Suspense fallback={<WorkspaceLazyDialogLoadingState title="正在读取保存原文" onClose={() => setSearchSourcePreview(null)} />}>
        <WorkspaceSearchSourcePreview open api={api} scopeKey={`${library?.workspace?.id}:${citationScopeKey}`}
          result={searchSourcePreview.target.searchResult} query={searchSourcePreview.target.searchQuery}
          onClose={() => setSearchSourcePreview(null)} returnFocusRef={sourcePreviewReturnFocusRef} />
      </Suspense> : null}

      <WorkspaceConfirmDialog
        open={pendingDelete != null}
        title={pendingDelete?.title ?? ""}
        description={pendingDelete?.description ?? ""}
        confirmLabel="确认删除"
        destructive
        pending={deletePending}
        onCancel={() => {
          if (!deletePending) {
            setPendingDelete(null);
          }
        }}
        onConfirm={async () => {
          if (!pendingDelete || deletePending) {
            return;
          }
          setDeletePending(true);
          try {
            if (pendingDelete.kind === "series") {
              await actions.deleteSeries?.();
            } else if (pendingDelete.kind === "video") {
              await actions.deleteCurrentVideo?.();
            } else if (pendingDelete.kind === "videos") {
              await actions.deleteVideos?.(pendingDelete.videoIds);
            } else if (pendingDelete.kind === "series-batch") {
              await actions.deleteSeriesByIds?.(pendingDelete.seriesIds);
            }
            setPendingDelete(null);
          } finally {
            setDeletePending(false);
          }
        }}
      />
      <WorkspaceRenameDialog
        open={pendingRename != null}
        entityLabel={pendingRename?.entityLabel ?? ""}
        initialTitle={pendingRename?.title ?? ""}
        pending={renamePending}
        onCancel={() => {
          if (!renamePending) setPendingRename(null);
        }}
        onConfirm={async (title) => {
          if (!pendingRename || renamePending) return;
          setRenamePending(true);
          try {
            if (pendingRename.kind === "series") {
              await actions.renameSeries?.(title);
            } else {
              await actions.renameCurrentVideo?.(title);
            }
            setPendingRename(null);
          } finally {
            setRenamePending(false);
          }
        }}
      />
    </div></WorkspaceNavigationScope>
  );
}

function WorkspaceKnowledgeMemoryStatusBar({ snapshot, hasGeneratedContent }) {
  const { api } = useWorkspaceRuntime();
  const [dismissedSnapshotKey, setDismissedSnapshotKey] = useState(null);
  const [rebuildPending, setRebuildPending] = useState(false);
  const [rebuildError, setRebuildError] = useState(null);
  useEffect(() => {
    if (snapshot?.status === "running" || snapshot?.indexState === "ready") setRebuildPending(false);
  }, [snapshot]);
  const isRunning = snapshot?.status === "running";
  // Nothing generated means nothing to search yet: a "missing index" then is not the user's problem.
  if (!snapshot || (snapshot.indexState === "ready" && !isRunning) || (!hasGeneratedContent && !isRunning)) {
    return null;
  }
  const snapshotKey = `${snapshot.indexState}:${snapshot.status}:${snapshot.requestedRevision}:${snapshot.sequence ?? 0}`;
  if (dismissedSnapshotKey === snapshotKey) {
    return null;
  }
  const isFailed = snapshot.status === "failed" || snapshot.indexState === "failed";
  const progressText = isRunning && typeof snapshot.progress === "number" ? ` · ${Math.round(snapshot.progress)}%` : "";
  const message = isRunning
    ? `正在更新检索${progressText}`
    : isFailed
      ? `检索更新失败${rebuildError ?? snapshot.indexError ?? snapshot.error ? `：${rebuildError ?? snapshot.indexError ?? snapshot.error}` : ""}`
      : snapshot.indexState === "unknown"
        ? "暂时无法确认检索状态"
        : "有新内容还没加入检索，AI 对话可能找不到它们";
  const canRebuild = !isRunning && snapshot.indexState !== "unknown";
  const rebuildIndex = async () => {
    setRebuildPending(true);
    setRebuildError(null);
    try {
      await api.fetchJson("/api/workspace/index/refresh", { method: "POST" });
    } catch (error) {
      setRebuildPending(false);
      setRebuildError(error instanceof Error ? error.message : "提交失败");
    }
  };

  return (
    <div role="status" className={`mx-6 mt-3 flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs ${isFailed ? "border-danger/40 bg-danger-subtle text-danger" : "border-line bg-muted text-subtle"}`}>
      {isRunning ? (
        <LoaderCircle size={14} className="shrink-0 animate-spin text-accent" />
      ) : (
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isFailed ? "bg-danger" : "bg-warning"}`} />
      )}
      <p className="min-w-0 flex-1 break-words">{message}</p>
      {canRebuild ? (
        <button type="button" onClick={rebuildIndex} disabled={rebuildPending}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-semibold text-accent hover:bg-accent/10 disabled:opacity-50">
          <RefreshCw size={12} className={rebuildPending ? "animate-spin" : ""} />
          {isFailed ? "重试" : "更新"}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => setDismissedSnapshotKey(snapshotKey)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md opacity-60 transition-colors hover:bg-black/5 hover:opacity-100 dark:hover:bg-soft"
        aria-label="关闭提示"
      >
        <X size={14} />
      </button>
    </div>
  );
}

function WorkspaceSidePaneLoadingState({ title }) {
  return (
    <section className="flex-1 min-w-[320px] h-full overflow-y-auto relative z-10 border-l border-line/80 transition-all">
      <div className="flex h-full items-center justify-center p-8">
        <WorkspaceStateBlock title={title} loading />
      </div>
    </section>
  );
}

function WorkspaceModalLoadingState() {
  return (
    <div className="workspace-panel flex w-full max-w-xl items-center justify-center rounded-4xl border p-10">
      <WorkspaceStateBlock
        title="正在载入设置面板"
        loading
      />
    </div>
  );
}

function WorkspaceLazyDialogLoadingState({ title, onClose }) {
  return <WorkspaceDialog open title={title} onClose={onClose}><WorkspaceStateBlock title="正在载入面板…" loading /></WorkspaceDialog>;
}
