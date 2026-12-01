import { useEffect, useMemo, useRef, useState } from "react";
import { X, Loader2, CheckCircle2, AlertCircle, Film, Search, Download, Sparkles, ArrowRight, RefreshCw } from "lucide-react";
import { motion } from "framer-motion";
import { DEFAULT_AI_SUMMARY_TEMPLATE,WorkspaceDialog,WorkspaceExpandableSelect,WorkspaceGenerationStylePicker,WorkspaceImportSelection,useWorkspaceRuntime } from "@alpha03123/vsummary-workspace-ui";
import "./workspaceImportModal.css";

export function WorkspaceImportModal({
  mode = "series",
  targetSeriesId = null,
  targetSeriesTitle = "",
  onClose,
  onOpenImportedContent,
  onDownloadImportedVideo,
  onGenerateImportedSummary,
  onResolveSeries,
  onResolveVideo,
  onInitExternalCookie,
  onLoadChaoxingStatus,
  onInitChaoxing,
  onCancelChaoxingInit,
  onCancelChaoxingImport,
  onLoadChaoxingCourses,
  onImportChaoxingCourse,
  onSelectLocalMedia,
  onImportLocalSeries,
  onImportSeriesVideos,
  onImportLocalPlaygroundVideos,
}) {
  const {api}=useWorkspaceRuntime();
  const [selection,setSelection]=useState(null);
  const selectionResolver=useRef(null);
  function chooseVideos(items, operation){
    if (!isCurrentOperation(operation)) return Promise.resolve(null);
    if (!items.length) throw new Error("没有找到可导入的视频，请检查来源内容。");
    if(items.length===1)return Promise.resolve(items.map(item=>item.id));
    setOperationPhase(operation, "selection");
    return new Promise(resolve=>{selectionResolver.current={operation,resolve};setSelection({sessionId:operation.id,items,ids:items.map(item=>item.id)});});
  }
  function finishSelection(ids){
    const request = selectionResolver.current;
    selectionResolver.current = null;
    setSelection(null);
    if (request && !ids) restoreSubmitFocusRef.current = true;
    request?.resolve(ids);
  }
  const [sourceType, setSourceType] = useState("local");
  const [externalProvider, setExternalProvider] = useState("bilibili");
  const [url, setUrl] = useState("");
  const [seriesTitle, setSeriesTitle] = useState("");
  const [sourcePaths, setSourcePaths] = useState([]);
  const [storageMode, setStorageMode] = useState("hardlink");
  const [storageModeCustomized, setStorageModeCustomized] = useState(false);
  const [hardlinkAvailable, setHardlinkAvailable] = useState(true);
  const [status, setStatus] = useState("idle");
  const [operationState, setOperationState] = useState(null);
  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [preview, setPreview] = useState(null);
  const [followUp, setFollowUp] = useState(null);
  const [chaoxingStatus, setChaoxingStatus] = useState(null);
  const [chaoxingCourses, setChaoxingCourses] = useState([]);
  const [chaoxingCourseSearch, setChaoxingCourseSearch] = useState("");
  const [selectedChaoxingCourseKey, setSelectedChaoxingCourseKey] = useState("");
  const [chaoxingLoading, setChaoxingLoading] = useState(false);
  const [externalCookieLoading, setExternalCookieLoading] = useState(false);
  const [externalCookieConfigured, setExternalCookieConfigured] = useState(false);
  const [chaoxingImportProgress, setChaoxingImportProgress] = useState(null);
  const loadChaoxingStatusRef = useRef(onLoadChaoxingStatus);
  const loadChaoxingCoursesRef = useRef(onLoadChaoxingCourses);
  const cancelChaoxingInitRef = useRef(onCancelChaoxingInit);
  const cancelChaoxingImportRef = useRef(onCancelChaoxingImport);
  const activeOperationRef = useRef(null);
  const operationCounterRef = useRef(0);
  const submitRef = useRef(null);
  const bodyRef = useRef(null);
  const restoreSubmitFocusRef = useRef(false);
  const mountedRef = useRef(true);
  const followUpTokenRef = useRef(0);
  const followUpAbortRef = useRef(null);
  const pending = status === "loading" || status === "selecting";

  const isSeriesCreation = mode === "series";
  const isSeriesVideo = mode === "series-video";
  const title = isSeriesCreation
    ? "添加系列"
    : isSeriesVideo
      ? `添加视频到 ${targetSeriesTitle || "当前系列"}`
      : "添加 Playground 媒体";
  const actionLabel = "导入";
  const chaoxingEnabledForMode = isSeriesCreation;
  const normalizedChaoxingCourseSearch = chaoxingCourseSearch.trim().toLowerCase();
  const filteredChaoxingCourses = useMemo(() => {
    if (!normalizedChaoxingCourseSearch) {
      return chaoxingCourses;
    }
    return chaoxingCourses.filter((course) => {
      const haystacks = [course.title, course.teacher, course.openTime]
        .filter((value) => typeof value === "string")
        .map((value) => value.toLowerCase());
      return haystacks.some((value) => value.includes(normalizedChaoxingCourseSearch));
    });
  }, [chaoxingCourses, normalizedChaoxingCourseSearch]);
  const selectedFileSummary = useMemo(() => {
    if (!sourcePaths.length) {
      return "未选择文件";
    }
    if (sourcePaths.length === 1) {
      return sourcePaths[0].split(/[\\/]/).pop() || sourcePaths[0];
    }
    return `已选择 ${sourcePaths.length} 个文件`;
  }, [sourcePaths]);

  const hasLocalMedia = sourcePaths.length > 0;
  const hardlinkUnavailable = hasLocalMedia && !hardlinkAvailable;
  const storageOptions = [
    {
      id: "hardlink",
      label: "硬链接",
      description: "同一分区共享文件内容；修改源文件也会影响库中视频",
      disabled: status === "loading" || status === "selecting" || hardlinkUnavailable,
      disabledReason: hardlinkUnavailable ? "所选文件与 Blob 存储不在同一磁盘分区。" : undefined,
    },
    {
      id: "external_reference",
      label: "外部引用",
      description: "不复制文件，只记录原位置；移动或删除源文件后需要重新关联",
      disabled: status === "loading" || status === "selecting",
    },
    {
      id: "copy",
      label: "复制",
      description: "复制到应用 Blob 存储，原文件保留",
      disabled: status === "loading" || status === "selecting",
    },
  ];
  const selectedStorageDescription = storageOptions.find((option) => option.id === storageMode)?.description;

  useEffect(() => {
    loadChaoxingStatusRef.current = onLoadChaoxingStatus;
    loadChaoxingCoursesRef.current = onLoadChaoxingCourses;
    cancelChaoxingInitRef.current = onCancelChaoxingInit;
    cancelChaoxingImportRef.current = onCancelChaoxingImport;
  }, [onLoadChaoxingStatus, onLoadChaoxingCourses, onCancelChaoxingInit, onCancelChaoxingImport]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      followUpTokenRef.current += 1;
      followUpAbortRef.current = null;
      selectionResolver.current?.resolve(null);
      selectionResolver.current = null;
      cancelOperation(activeOperationRef.current);
    };
  }, []);

  useEffect(() => {
    if (!selection && !pending && restoreSubmitFocusRef.current) {
      restoreSubmitFocusRef.current = false;
      submitRef.current?.focus();
    }
  }, [selection, pending]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [sourceType, externalProvider, status === "error", status === "success"]);

  useEffect(() => {
    setExternalCookieConfigured(false);
  }, [externalProvider]);

  useEffect(() => {
    if (sourceType !== "external" || externalProvider !== "chaoxing" || !chaoxingEnabledForMode) {
      return;
    }
    const loadStatus = loadChaoxingStatusRef.current;
    const loadCourses = loadChaoxingCoursesRef.current;
    if (!loadStatus) {
      return;
    }
    const operation = startOperation("chaoxing-status");
    if (!operation) return;
    setChaoxingLoading(true);
    (async () => {
      try {
        const nextStatus = await loadStatus();
        if (!isCurrentOperation(operation)) return;
        setChaoxingStatus(nextStatus);
        if (nextStatus.initialized && loadCourses) {
          const courses = await loadCourses();
          if (!isCurrentOperation(operation)) return;
          setChaoxingCourses(courses);
          setSelectedChaoxingCourseKey((current) => courses.some(course=>course.courseKey===current) ? current : courses[0]?.courseKey || "");
        }
        completeOperation(operation);
      } catch (error) {
        failOperation(operation, error, "读取超星状态失败");
      } finally {
        if (mountedRef.current && !activeOperationRef.current) setChaoxingLoading(false);
      }
    })();
    return () => {
      if (activeOperationRef.current === operation) {
        cancelOperation(operation);
        activeOperationRef.current = null;
      }
    };
  }, [sourceType, externalProvider, chaoxingEnabledForMode]);

  async function handleInitChaoxing() {
    if (!onInitChaoxing || !onLoadChaoxingCourses) {
      return;
    }
    const operation = startOperation("chaoxing-init");
    if (!operation) return;
    operation.initStarted = true;
    setChaoxingLoading(true);
    try {
      const nextStatus = await onInitChaoxing({ signal: operation.controller.signal });
      if (!isCurrentOperation(operation)) return;
      setChaoxingStatus(nextStatus);
      setOperationPhase(operation, "chaoxing-courses");
      const courses = nextStatus.initialized ? await onLoadChaoxingCourses() : [];
      if (!isCurrentOperation(operation)) return;
      setChaoxingCourses(courses);
      setSelectedChaoxingCourseKey(courses[0]?.courseKey || "");
      completeOperation(operation);
    } catch (error) {
      failOperation(operation, error, "超星初始化失败");
    } finally {
      if (mountedRef.current && !activeOperationRef.current) setChaoxingLoading(false);
    }
  }

  async function handleInitExternalCookie() {
    if (!onInitExternalCookie) {
      return;
    }
    const operation = startOperation("cookie");
    if (!operation) return;
    setExternalCookieLoading(true);
    try {
      const result = await onInitExternalCookie(operation.provider, { signal: operation.controller.signal });
      if (!isCurrentOperation(operation)) return;
      setExternalCookieConfigured(result.configured === true);
      completeOperation(operation);
    } catch (error) {
      failOperation(operation, error, "获取平台 Cookie 失败");
    } finally {
      if (mountedRef.current && !activeOperationRef.current) setExternalCookieLoading(false);
    }
  }

  function startOperation(kind) {
    if (activeOperationRef.current) return null;
    const operation = {
      id: ++operationCounterRef.current,
      kind,
      phase: kind,
      sourceType,
      provider: externalProvider,
      controller: new AbortController(),
      cancelled: false,
      committed: false,
      task: null,
    };
    activeOperationRef.current = operation;
    setStatus(kind === "local-select" ? "selecting" : "loading");
    setOperationState({ id: operation.id, kind, phase: kind, provider: operation.provider, committed: false });
    setErrorMsg("");
    setNotice("");
    setPreview(null);
    setChaoxingImportProgress(null);
    return operation;
  }

  function isCurrentOperation(operation) {
    return mountedRef.current && activeOperationRef.current === operation && !operation.cancelled;
  }

  function setOperationPhase(operation, phase, committed = operation.committed) {
    if (!isCurrentOperation(operation)) return;
    operation.phase = phase;
    operation.committed = committed;
    setOperationState({ id: operation.id, kind: operation.kind, phase, provider: operation.provider, committed });
  }

  function completeOperation(operation, nextStatus = "idle") {
    if (!isCurrentOperation(operation)) return;
    activeOperationRef.current = null;
    setOperationState(null);
    setStatus(nextStatus);
  }

  function failOperation(operation, error, fallback) {
    if (!isCurrentOperation(operation)) return;
    if (error?.name === "AbortError") {
      completeOperation(operation);
      setNotice(error.message || "这次操作已取消，可以重新选择内容。");
      return;
    }
    setErrorMsg(error instanceof Error ? error.message : fallback);
    if (operation.phase === "finishing") setNotice("后台导入已完成，但课程列表暂时未能同步。请刷新列表，不要重复导入。");
    else if (operation.committed) setNotice("导入请求已经提交，错误提示不代表后台未执行。请先查看课程列表，避免重复导入。");
    completeOperation(operation, "error");
  }

  function discardPreview(operation) {
    if (!operation.previewToken || operation.committed || operation.previewDiscarded) return Promise.resolve();
    if (!operation.previewCleanup) {
      operation.previewCleanup = Promise.resolve().then(() => api.fetchJson(`/api/import/previews/${encodeURIComponent(operation.previewToken)}`, { method: "DELETE" })).then(() => {
        operation.previewDiscarded = true;
      });
    }
    return operation.previewCleanup;
  }

  function cancelOperationTask(operation, jobId) {
    if (!jobId || operation.cancelSent) return operation.cancelPromise ?? Promise.resolve();
    operation.cancelSent = true;
    operation.cancelPromise = Promise.resolve().then(() => cancelChaoxingImportRef.current?.(jobId));
    operation.cancelPromise.catch(() => {});
    return operation.cancelPromise;
  }

  function cancelOperation(operation) {
    if (!operation || operation.cancelled) return;
    operation.cancelled = true;
    operation.controller.abort();
    if (operation.kind === "chaoxing-init" && operation.initStarted && !operation.initCancelSent) {
      operation.initCancelSent = true;
      Promise.resolve().then(() => cancelChaoxingInitRef.current?.()).catch(() => {});
    }
    if (operation.phase === "chaoxing-import") cancelOperationTask(operation, operation.task?.jobId);
    discardPreview(operation).catch(() => {});
  }

  function handleClose() {
    finishSelection(null);
    cancelOperation(activeOperationRef.current);
    activeOperationRef.current = null;
    onClose();
  }

  function resetFeedback() {
    followUpTokenRef.current += 1;
    followUpAbortRef.current = null;
    setStatus("idle");
    setErrorMsg("");
    setNotice("");
    setPreview(null);
    setFollowUp(null);
    setChaoxingImportProgress(null);
  }

  function handleSourceTypeChange(nextSourceType) {
    if (activeOperationRef.current) return;
    resetFeedback();
    setSourceType(nextSourceType);
  }

  function handleExternalProviderChange(nextProvider) {
    if (activeOperationRef.current) return;
    resetFeedback();
    setExternalProvider(nextProvider);
  }

  async function handleSelectLocalMedia() {
    if (!onSelectLocalMedia) {
      return;
    }
    const operation = startOperation("local-select");
    if (!operation) return;
    try {
      const selection = await onSelectLocalMedia();
      if (isCurrentOperation(operation)) {
        setSourcePaths(selection.sourcePaths);
        setHardlinkAvailable(selection.hardlinkAvailable);
        if (selection.sourcePaths.length) {
          if (!selection.hardlinkAvailable && storageMode === "hardlink") {
            setStorageMode("external_reference");
          } else if (!storageModeCustomized) {
            setStorageMode(selection.hardlinkAvailable ? "hardlink" : "external_reference");
          }
        }
        completeOperation(operation);
      }
    } catch (error) {
      failOperation(operation, error, "选择媒体文件失败");
    }
  }

  function handleStorageModeChange(nextStorageMode) {
    if (activeOperationRef.current) return;
    setStorageMode(nextStorageMode);
    setStorageModeCustomized(true);
  }

  async function handleSubmit() {
    if (submitDisabled || status === "success") return;
    const operation = startOperation("import");
    if (!operation) return;
    try {
      let result;
      let importedCount = sourcePaths.length;
      if (operation.sourceType === "external") {
        if (operation.provider === "chaoxing") {
          if (!selectedChaoxingCourseKey || !onImportChaoxingCourse) {
            completeOperation(operation);
            return;
          }
          setOperationPhase(operation, "chaoxing-create");
          result = await onImportChaoxingCourse(selectedChaoxingCourseKey, (snapshot) => {
            if (!isCurrentOperation(operation)) return;
            setChaoxingImportProgress(snapshot);
            setOperationPhase(operation, snapshot.status === "completed" || snapshot.status === "succeeded" ? "finishing" : "chaoxing-import");
          }, {
            signal: operation.controller.signal,
            cancelTask: (jobId) => cancelOperationTask(operation, jobId),
            onTaskStarted: (task) => {
              operation.task = task;
              if (operation.cancelled || !mountedRef.current) {
                cancelOperationTask(operation, task.jobId);
                return;
              }
              setOperationPhase(operation, "chaoxing-import");
            },
          });
        } else {
          const trimmed = url.trim();
          if (!trimmed) {
            completeOperation(operation);
            return;
          }
          if (isSeriesCreation) {
            setOperationPhase(operation, "preview");
            const plan = await api.fetchJson('/api/import/linked/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: operation.provider, url: trimmed, title: seriesTitle.trim() }) });
            operation.previewToken = plan.token;
            if (!isCurrentOperation(operation)) {
              await discardPreview(operation);
              return;
            }
            const ids = await chooseVideos(plan.items, operation);
            if (!ids || !isCurrentOperation(operation)) {
              setOperationPhase(operation, "preview-cleanup");
              await discardPreview(operation);
              completeOperation(operation);
              return;
            }
            importedCount = ids.length;
            setOperationPhase(operation, "committing", true);
            result = await onResolveSeries(operation.provider, trimmed, { token: plan.token, selectedVideoIds: ids });
          } else {
            importedCount = 1;
            setOperationPhase(operation, "committing", true);
            result = await onResolveVideo(operation.provider, trimmed, isSeriesVideo ? targetSeriesId : null);
          }
        }
      } else {
        if (!hasLocalMedia) {
          completeOperation(operation);
          return;
        }
        const paths = await chooseVideos(sourcePaths.map(path => ({ id: path, title: path.split(/[\\/]/).pop() || path })), operation);
        if (!paths || !isCurrentOperation(operation)) {
          completeOperation(operation);
          return;
        }
        importedCount = paths.length;
        setOperationPhase(operation, "committing", true);
        result = isSeriesCreation
            ? await onImportLocalSeries(seriesTitle.trim(), paths, storageMode)
            : isSeriesVideo
              ? await onImportSeriesVideos(targetSeriesId, paths)
              : await onImportLocalPlaygroundVideos(paths);
      }
      if (!isCurrentOperation(operation)) return;
      if (!result) { completeOperation(operation); return; }
      const firstVideo = Array.isArray(result) ? result[0] : result.videos?.[0] ?? result;
      const resolvedSeriesId = isSeriesCreation
        ? result.id ?? result.series_id ?? result.seriesId
        : targetSeriesId ?? firstVideo?.series_id ?? firstVideo?.seriesId ?? result?.series_id ?? result?.seriesId ?? null;
      const needsDownload = sourceType === "external" && Boolean(
        firstVideo?.is_linked
        || firstVideo?.isLinked
        || firstVideo?.status === "linked"
        || result?.is_linked
      );
      setPreview({
        title: isSeriesCreation ? result.title : (isSeriesVideo ? (targetSeriesTitle || "当前系列") : result.title ?? "Playground"),
        videoCount: Array.isArray(result) ? result.length : result.videoCount === null ? null : result.videos?.length ?? importedCount,
        target: isSeriesCreation ? { seriesId: result.id ?? result.series_id ?? result.seriesId }
          : { seriesId: targetSeriesId ?? firstVideo?.series_id ?? firstVideo?.seriesId ?? null, videoId: firstVideo?.id },
      });
      completeOperation(operation, "success");
      if (importedCount === 1 && firstVideo?.id && resolvedSeriesId
        && (onDownloadImportedVideo || onGenerateImportedSummary)) {
        beginImportedFollowUp({
          seriesId: resolvedSeriesId,
          videoId: firstVideo.id,
          title: firstVideo.title || (isSeriesCreation ? result.title : (targetSeriesTitle || "这节课")),
        }, needsDownload);
      }
    } catch (error) {
      if (!operation.committed) {
        try { await discardPreview(operation); } catch { /* 原始错误保留，避免用清理失败覆盖实际导入反馈。 */ }
      }
      failOperation(operation, error, "导入失败，请检查输入内容");
    }
  }

  function beginImportedFollowUp(target, needsDownload) {
    followUpTokenRef.current += 1;
    followUpAbortRef.current = null;
    setFollowUp({
      phase: needsDownload && onDownloadImportedVideo ? "downloading" : "style",
      target,
      needsDownload: Boolean(needsDownload && onDownloadImportedVideo),
      template: DEFAULT_AI_SUMMARY_TEMPLATE,
      progress: null,
      detail: "",
      error: "",
      outcome: "",
      connectionLost: false,
      refreshWarning: "",
    });
    if (needsDownload && onDownloadImportedVideo) {
      void runImportedDownload(target);
    }
  }

  function runImportedDownload(target) {
    if (!onDownloadImportedVideo) {
      setFollowUp((current) => current ? { ...current, phase: "style", progress: 100 } : current);
      return;
    }
    const token = ++followUpTokenRef.current;
    const controller = new AbortController();
    followUpAbortRef.current = controller;
    setFollowUp((current) => current ? {
      ...current,
      phase: "downloading",
      progress: null,
      detail: "已提交下载任务，正在连接进度。",
      error: "",
      outcome: "",
      connectionLost: false,
      refreshWarning: "",
    } : current);

    Promise.resolve(onDownloadImportedVideo({
      seriesId: target.seriesId,
      videoId: target.videoId,
      signal: controller.signal,
      onProgress: (snapshot) => {
        if (!mountedRef.current || token !== followUpTokenRef.current) return;
        const rawProgress = snapshot?.stageProgress ?? snapshot?.progress;
        const progress = typeof rawProgress === "number" && Number.isFinite(rawProgress)
          ? Math.round(Math.max(0, Math.min(100, rawProgress)))
          : null;
        setFollowUp((current) => {
          if (!current || current.target?.videoId !== target.videoId) return current;
          return {
            ...current,
            phase: current.phase === "cancelling" ? "cancelling" : "downloading",
            progress: progress == null ? current.progress : Math.max(current.progress ?? 0, progress),
            detail: snapshot?.detail || current.detail,
            connectionLost: snapshot?.connectionLost === true,
          };
        });
      },
    })).then((result) => {
      if (!mountedRef.current || token !== followUpTokenRef.current) return;
      followUpAbortRef.current = null;
      if (result?.status === "cancelled") {
        setFollowUp((current) => current ? {
          ...current,
          phase: "error",
          failedPhase: "download",
          progress: null,
          error: "下载已停止。视频仍保留在课程中，可以重试下载或稍后继续。",
        } : current);
        return;
      }
      setFollowUp((current) => current ? {
        ...current,
        phase: "style",
        progress: 100,
        detail: "视频已下载完成。",
        connectionLost: false,
        refreshWarning: result?.refreshWarning || "",
      } : current);
    }).catch((error) => {
      if (!mountedRef.current || token !== followUpTokenRef.current) return;
      followUpAbortRef.current = null;
      setFollowUp((current) => current ? {
        ...current,
        phase: "error",
        failedPhase: "download",
        error: error?.name === "AbortError"
          ? "下载已停止。视频仍保留在课程中，可以重试下载或稍后继续。"
          : error instanceof Error ? error.message : "视频下载失败，请重试。",
      } : current);
    });
  }

  function handleCancelFollowUpDownload() {
    const controller = followUpAbortRef.current;
    if (!controller) return;
    setFollowUp((current) => current ? {
      ...current,
      phase: "cancelling",
      detail: "正在请求停止下载；已下载的部分会保留用于继续。",
    } : current);
    controller.abort();
  }

  function runImportedGeneration(template = followUp?.template ?? DEFAULT_AI_SUMMARY_TEMPLATE) {
    if (!followUp?.target || !onGenerateImportedSummary) return;
    const token = ++followUpTokenRef.current;
    setFollowUp((current) => current ? {
      ...current,
      phase: "generating",
      template,
      error: "",
      outcome: "",
    } : current);
    Promise.resolve(onGenerateImportedSummary({
      seriesId: followUp.target.seriesId,
      videoId: followUp.target.videoId,
      template,
    })).then((result) => {
      if (!mountedRef.current || token !== followUpTokenRef.current) return;
      if (result?.status === "invalid" || result?.status === "failed") {
        setFollowUp((current) => current ? {
          ...current,
          phase: "error",
          failedPhase: "generation",
          error: result.message || "生成请求未能提交，请稍后重试。",
        } : current);
        return;
      }
      const outcome = result?.status === "existing"
        ? "已找到这个视频现有的生成记录，不会重复提交。可以打开视频继续查看。"
        : result?.status === "paused"
          ? result.message || "生成请求待确认，已保留原请求与恢复记录；请打开视频先检查原任务，不要重复生成。"
          : "AI 概括任务已提交。可以关闭窗口，任务会在后台继续。";
      setFollowUp((current) => current ? {
        ...current,
        phase: "done",
        outcome,
        outcomeTone: result?.status === "submitted" ? "success" : "warning",
        resultStatus: result?.status ?? "submitted",
      } : current);
    }).catch((error) => {
      if (!mountedRef.current || token !== followUpTokenRef.current) return;
      setFollowUp((current) => current ? {
        ...current,
        phase: "error",
        failedPhase: "generation",
        error: error instanceof Error ? error.message : "提交生成请求失败，请检查任务状态后再试。",
      } : current);
    });
  }

  function retryFollowUp() {
    if (!followUp?.target) return;
    if (followUp.failedPhase === "generation") runImportedGeneration(followUp.template);
    else runImportedDownload(followUp.target);
  }

  function selectImportedTemplate(template) {
    if (!followUp || followUp.phase === "generating") return;
    setFollowUp((current) => current ? { ...current, template } : current);
  }

  function renderImportedFollowUp() {
    if (!followUp) return null;
    const importedPhase = followUp.phase;
    const downloadActive = importedPhase === "downloading" || importedPhase === "cancelling";
    const progressAvailable = downloadActive
      && typeof followUp.progress === "number"
      && Number.isFinite(followUp.progress);
    const boundedProgress = progressAvailable
      ? Math.round(Math.max(0, Math.min(100, followUp.progress)))
      : null;
    const showStylePicker = importedPhase === "style" || importedPhase === "generating";
    const phaseTitle = importedPhase === "downloading"
      ? "正在下载视频"
      : importedPhase === "cancelling"
        ? "正在停止下载"
        : importedPhase === "style"
          ? "已准备好生成课程讲义"
          : importedPhase === "generating"
            ? "正在提交 AI 概括"
            : importedPhase === "done"
              ? (followUp.outcomeTone === "warning" ? "原任务需要确认" : "AI 概括已处理")
              : followUp.failedPhase === "generation"
                ? "生成请求未能提交"
                : "视频下载没有完成";
    const phaseDetail = importedPhase === "downloading" || importedPhase === "cancelling"
      ? followUp.detail || "下载在后台进行，进度会自动同步。"
      : importedPhase === "style"
        ? "视频已经进入学习空间。可直接生成完整讲义，也可选择快速回顾。"
        : importedPhase === "generating"
          ? "请求提交后任务会在后台继续；不会因为关闭聊天窗口而重复创建。"
          : importedPhase === "done"
            ? "本次导入流程已经完成，不需要再次提交生成。"
            : "";
    const PhaseIcon = importedPhase === "done"
      ? CheckCircle2
      : importedPhase === "error"
        ? AlertCircle
        : importedPhase === "downloading" || importedPhase === "cancelling"
          ? Download
          : Sparkles;
    const iconTone = importedPhase === "error"
      ? "border-danger-border bg-danger-subtle text-danger-muted"
      : importedPhase === "done" && followUp.outcomeTone === "warning"
        ? "border-warning-border bg-warning-subtle text-warning"
        : importedPhase === "done"
          ? "border-success-border bg-success-subtle text-success"
          : "border-line bg-muted text-body";

    return (
      <motion.section
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        aria-label="导入后续处理"
        className="overflow-hidden rounded-2xl border border-line bg-surface"
      >
        <div className="flex items-start gap-3 p-4">
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${iconTone}`} aria-hidden="true">
            {importedPhase === "generating"
              ? <Loader2 size={16} className="animate-spin" />
              : <PhaseIcon size={16} strokeWidth={1.8} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 text-sm font-semibold text-strong [overflow-wrap:anywhere]">{phaseTitle}</p>
              {boundedProgress !== null ? (
                <span className="shrink-0 rounded-full border border-line bg-muted px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-body">
                  {boundedProgress}%
                </span>
              ) : downloadActive ? (
                <span className="shrink-0 rounded-full border border-line bg-muted px-2 py-0.5 text-[10px] font-medium text-subtle">
                  {importedPhase === "cancelling" ? "正在停止" : "后台进行中"}
                </span>
              ) : null}
            </div>
            <p className="mt-1 whitespace-normal text-xs font-medium leading-relaxed text-subtle [overflow-wrap:anywhere]">
              {followUp.target?.title || preview?.title || "刚导入的视频"}
            </p>
            {phaseDetail ? <p className="mt-1 text-xs leading-relaxed text-faint">{phaseDetail}</p> : null}
            {downloadActive ? (
              <p className="mt-1 text-[11px] leading-relaxed text-faint">
                关闭窗口不会停止后台下载；只有“停止下载”会请求取消。
              </p>
            ) : null}
          </div>
        </div>

        {downloadActive ? (
          <div className="px-4 pb-4">
            {boundedProgress !== null ? (
              <div
                role="progressbar"
                aria-label="视频下载进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={boundedProgress}
                className="h-1.5 overflow-hidden rounded-full bg-softer"
              >
                <div
                  className="h-full rounded-full bg-inverse transition-[width] duration-300"
                  style={{ width: `${boundedProgress}%` }}
                />
              </div>
            ) : (
              <div className="h-1.5 overflow-hidden rounded-full bg-softer" aria-hidden="true">
                <div className="h-full w-1/3 animate-pulse rounded-full bg-line-strong" />
              </div>
            )}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 text-[11px] leading-relaxed text-subtle [overflow-wrap:anywhere]">
                {followUp.detail || "正在读取任务状态。"}
              </p>
              {followUp.connectionLost ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
                  <RefreshCw size={12} className="animate-spin" aria-hidden="true" />
                  正在恢复进度连接
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {followUp.refreshWarning ? (
          <div className="mx-4 mb-4 flex items-start gap-2 rounded-xl border border-warning-border bg-warning-subtle px-3 py-2.5">
            <RefreshCw size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-warning [overflow-wrap:anywhere]">
              {followUp.refreshWarning}
            </p>
          </div>
        ) : null}

        {showStylePicker ? (
          <div className="border-t border-line/80 bg-canvas/45 px-4 py-4">
            <WorkspaceGenerationStylePicker
              value={followUp.template}
              onChange={selectImportedTemplate}
              disabled={followUp.phase === "generating"}
            />
          </div>
        ) : null}

        {followUp.phase === "done" ? (
          <div className={`mx-4 mb-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 ${
            followUp.outcomeTone === "warning"
              ? "border-warning-border bg-warning-subtle text-warning"
              : "border-success-border bg-success-subtle text-success"
          }`}>
            {followUp.outcomeTone === "warning"
              ? <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              : <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}
            <p className="min-w-0 flex-1 text-[11px] font-medium leading-relaxed [overflow-wrap:anywhere]">
              {followUp.outcome}
            </p>
          </div>
        ) : null}

        {followUp.phase === "error" ? (
          <div className="mx-4 mb-4 flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2.5" role="alert">
            <AlertCircle size={14} className="mt-0.5 shrink-0 text-danger-muted" aria-hidden="true" />
            <p className="min-w-0 flex-1 text-[11px] font-medium leading-relaxed text-danger [overflow-wrap:anywhere]">
              {followUp.error}
            </p>
          </div>
        ) : null}
      </motion.section>
    );
  }

  function renderImportedFollowUpFooter() {
    if (!followUp) return null;
    const importedPhase = followUp.phase;
    if (importedPhase === "downloading") {
      return (
        <>
          <button type="button" onClick={handleCancelFollowUpDownload}
            className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-strong">
            停止下载
          </button>
          <button type="button" onClick={handleClose}
            className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-body transition-colors hover:bg-muted">
            关闭窗口，后台继续
          </button>
        </>
      );
    }
    if (importedPhase === "cancelling") {
      return (
        <>
          <span className="inline-flex items-center gap-2 px-2 text-xs font-medium text-subtle" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            正在停止下载
          </span>
          <button type="button" onClick={handleClose}
            className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-body transition-colors hover:bg-muted">
            关闭窗口
          </button>
        </>
      );
    }
    if (importedPhase === "style") {
      return (
        <>
          <button type="button" onClick={handleClose}
            className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-strong">
            暂不生成
          </button>
          <button type="button" onClick={() => runImportedGeneration(followUp.template)}
            className="inline-flex items-center gap-2 rounded-full bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse transition-opacity hover:opacity-90">
            <Sparkles size={15} aria-hidden="true" />
            开始生成概括
          </button>
        </>
      );
    }
    if (importedPhase === "generating") {
      return (
        <>
          <button type="button" onClick={handleClose}
            className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-strong">
            关闭窗口
          </button>
          <button type="button" disabled
            className="inline-flex cursor-not-allowed items-center gap-2 rounded-full bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse opacity-55">
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            正在提交
          </button>
        </>
      );
    }
    if (importedPhase === "done") {
      return (
        <>
          {onOpenImportedContent && followUp.target ? (
            <button type="button" onClick={() => onOpenImportedContent({ ...followUp.target, toolId: "ai-summary" })}
              className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-body transition-colors hover:bg-muted">
              {followUp.outcomeTone === "warning" ? "打开视频检查任务" : "打开刚导入的视频"}
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          ) : null}
          <button type="button" onClick={handleClose}
            className="rounded-full bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse transition-opacity hover:opacity-90">
            完成
          </button>
        </>
      );
    }
    return (
      <>
        <button type="button" onClick={handleClose}
          className="rounded-full border border-line bg-surface px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-strong">
          稍后处理
        </button>
        <button type="button" onClick={retryFollowUp}
          className="inline-flex items-center gap-2 rounded-full bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse transition-opacity hover:opacity-90">
          <RefreshCw size={15} aria-hidden="true" />
          {followUp.failedPhase === "generation" ? "检查并重试提交" : "重试下载"}
        </button>
      </>
    );
  }

  const submitDisabled = status === "loading" || status === "selecting" || (
    sourceType === "external"
      ? (externalProvider === "chaoxing" ? !selectedChaoxingCourseKey || !chaoxingStatus?.initialized : !url.trim())
      : (isSeriesCreation ? !seriesTitle.trim() || !hasLocalMedia : !hasLocalMedia)
  );
  const operationProvider = operationState?.provider === "youtube" ? "YouTube" : operationState?.provider === "douyin" ? "抖音" : "Bilibili";
  const phase = operationState?.phase;
  const stageTitle = {
    "local-select": "请选择媒体文件",
    "chaoxing-status": "正在读取超星登录状态",
    "chaoxing-init": "正在等待超星登录",
    "chaoxing-courses": "正在读取课程列表",
    cookie: `正在等待 ${operationProvider} 登录`,
    preview: `正在解析 ${operationProvider} 内容`,
    selection: "请确认要导入的视频",
    "preview-cleanup": "正在清理临时预览",
    "chaoxing-create": "正在创建超星导入任务",
    "chaoxing-import": "正在导入超星课程",
    finishing: "正在同步已导入课程",
    committing: "正在提交导入",
  }[phase] || "正在准备导入";
  const stageDescription = {
    "local-select": "文件选择器已打开。关闭这个窗口不会关闭系统文件选择器。",
    "chaoxing-status": "正在检查当前账号和可导入课程。",
    "chaoxing-init": "请在打开的浏览器中完成登录；取消会请求停止初始化。",
    "chaoxing-courses": "登录已完成，正在读取可导入的课程。",
    cookie: "关闭窗口只停止等待，不会关闭已经打开的登录浏览器。",
    preview: "解析完成后，可逐项选择要导入的视频。",
    selection: "尚未提交导入，可以返回修改来源。",
    "preview-cleanup": "本次没有提交导入，链接和课程设置会保留。",
    "chaoxing-create": "收到任务编号后会追踪进度。取消会发送停止请求，不保证任务已经停止。",
    "chaoxing-import": chaoxingImportProgress?.detail || "正在处理课程内容。取消只请求停止任务，不会删除已经导入的视频。",
    finishing: "后台任务已完成，正在更新课程列表。",
    committing: "关闭窗口不会撤销已提交的导入。处理可能继续，请先查看课程列表，不要重复提交。",
  }[phase];
  const progressValue = chaoxingImportProgress?.progress;
  const progressPercent = ["chaoxing-import", "finishing"].includes(phase) && typeof progressValue === "number" && Number.isFinite(progressValue)
    ? Math.round(Math.max(0, Math.min(100, progressValue))) : null;
  const closeLabel = status === "success" ? "完成" : !pending ? "取消"
    : operationState?.committed || ["cookie", "local-select", "finishing"].includes(phase) ? "关闭窗口"
      : operationState?.kind === "chaoxing-init" ? "取消登录"
        : ["chaoxing-create", "chaoxing-import"].includes(phase) ? "取消导入"
          : phase === "preview" ? "取消解析" : "取消";

  return (
    <><WorkspaceImportSelection open={Boolean(selection)} items={selection?.items??[]} selectedIds={selection?.ids??[]}
      sessionKey={selection?.sessionId} returnFocusRef={submitRef}
      onChange={ids=>setSelection(current=>current?({...current,ids}):current)} onConfirm={finishSelection} onClose={()=>finishSelection(null)}/>
      <WorkspaceDialog open title={title} description="将课程和视频加入你的学习空间。"
        onClose={handleClose} pending={pending} showClose={!pending} closeLabel="关闭导入窗口"
        className="workspace-import-modal flex max-w-xl max-h-[calc(100dvh-2rem)] flex-col overflow-hidden p-0"
        backdropClassName="workspace-import-backdrop"
        headerClassName="workspace-import-header shrink-0 border-b border-line px-6 py-5 pr-14 [&_h3]:[overflow-wrap:anywhere]"
        bodyClassName="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden"
        footerClassName="workspace-import-footer mt-0 shrink-0 flex-wrap items-center border-t border-line bg-canvas/50 px-6 py-4"
        footer={<>
          {status === "success" ? (
            followUp ? renderImportedFollowUpFooter() : (
              <>
                <button type="button" onClick={resetFeedback}
                  className="rounded-lg border border-line px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted">
                  继续添加
                </button>
                {onOpenImportedContent && (preview?.target?.seriesId || preview?.target?.videoId) ? (
                  <button type="button" onClick={() => onOpenImportedContent(preview.target)}
                    className="rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-medium text-body transition-colors hover:bg-muted">
                    打开{isSeriesCreation ? "刚导入的课程" : "刚导入的视频"}
                  </button>
                ) : null}
                <button type="button" onClick={handleClose}
                  className="rounded-lg bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse transition-opacity hover:opacity-90">
                  完成
                </button>
              </>
            )
          ) : (
            <>
              <button type="button" onClick={handleClose}
                className="rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-strong">
                {closeLabel}
              </button>
              <button ref={submitRef} type="button" onClick={handleSubmit} disabled={submitDisabled}
                className="inline-flex items-center gap-2 rounded-lg bg-inverse px-5 py-2.5 text-sm font-semibold text-on-inverse transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45">
                {pending && <Loader2 size={15} className="animate-spin" aria-hidden="true"/>}
                {sourceType === "external" ? (externalProvider === "chaoxing" ? "导入课程" : "解析") : actionLabel}
              </button>
            </>
          )}
        </>}>
          {status !== "success" ? <div className="workspace-import-sources" role="group" aria-label="媒体来源">
            <button type="button" onClick={() => handleSourceTypeChange("local")} disabled={pending} aria-pressed={sourceType === "local"}>本地媒体</button>
            <button type="button" onClick={() => handleSourceTypeChange("external")} disabled={pending} aria-pressed={sourceType === "external"}>外部来源</button>
          </div> : null}
          <div ref={bodyRef} data-workspace-import-scroller role="region" aria-label="导入设置" className="workspace-import-body flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5 sm:px-6">
            {status === "success" ? (
              <div className="space-y-4">
                {preview ? (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="flex items-center gap-3 rounded-xl border border-success-border bg-success-subtle p-3.5"
                  >
                    <CheckCircle2 size={18} className="shrink-0 text-success" />
                    <div className="min-w-0">
                      <p className="whitespace-normal text-sm font-semibold text-strong [overflow-wrap:anywhere]">{preview.title}</p>
                      <p className="mt-0.5 text-xs text-success">
                        {preview.videoCount === null ? "导入已完成，可在课程列表中查看。" : `共 ${preview.videoCount} 个视频 · 已导入`}
                      </p>
                    </div>
                  </motion.div>
                ) : null}
                {renderImportedFollowUp()}
                {notice ? <p role="status" aria-live="polite" className="text-xs leading-relaxed text-subtle [overflow-wrap:anywhere]">{notice}</p> : null}
              </div>
            ) : (
              <>
            {notice && <p role="status" aria-live="polite" className="text-xs leading-relaxed text-subtle [overflow-wrap:anywhere]">{notice}</p>}
            {status === "error" ? <div role="alert" className="workspace-import-error">
              <div className="workspace-import-error-header"><AlertCircle size={17} aria-hidden="true" />
                <p className="workspace-import-error-title">本次操作需要检查</p>
                <button type="button" onClick={() => { setStatus("idle"); setErrorMsg(""); }} title="关闭错误提示" aria-label="关闭错误提示"><X size={15} /></button>
              </div>
              <div role="region" aria-label="错误详情（可滚动）" tabIndex={0} className="workspace-import-error-details"><p>{errorMsg}</p></div>
            </div> : null}

            {sourceType === "local" ? <div className="workspace-import-files">
              <p className="workspace-import-field-label">选择媒体文件</p>
              <button type="button" onClick={handleSelectLocalMedia} disabled={pending} className="workspace-import-file-picker">
                <Film size={18} aria-hidden="true" />
                <span><strong>{selectedFileSummary}</strong><span>{hasLocalMedia ? "重新选择文件；导入前可逐项确认。" : "点击选择视频或音频，支持多选。"}</span></span>
              </button>
              {hasLocalMedia ? <ul tabIndex={0} aria-label="已选择的媒体文件路径" className="workspace-import-file-paths">{sourcePaths.map((path, index) => <li key={`${index}-${path}`}>{path}</li>)}</ul> : null}
            </div> : null}

            {sourceType === "external" ? (
              <div className="workspace-import-external space-y-4">
                <div>
                  <p className="workspace-import-field-label">选择平台</p>
                  <div className="workspace-import-platforms" role="group" aria-label="外部平台">
                    <button
                      type="button"
                      onClick={() => handleExternalProviderChange("bilibili")}
                      disabled={pending}
                      aria-pressed={externalProvider === "bilibili"}
                      className="workspace-import-platform"
                    >
                      Bilibili
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExternalProviderChange("youtube")}
                      disabled={pending}
                      aria-pressed={externalProvider === "youtube"}
                      className="workspace-import-platform"
                    >
                      YouTube
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExternalProviderChange("douyin")}
                      disabled={pending}
                      aria-pressed={externalProvider === "douyin"}
                      className="workspace-import-platform"
                    >
                      抖音
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExternalProviderChange("chaoxing")}
                      disabled={pending}
                      aria-pressed={externalProvider === "chaoxing"}
                      className="workspace-import-platform"
                    >
                      ChaoXing
                    </button>
                  </div>
                </div>
                {externalProvider !== "chaoxing" ? (
                  <>
                    <label className="workspace-import-link-field"><span className="workspace-import-field-label">
                      {isSeriesCreation
                        ? `${externalProvider === "youtube" ? "YouTube 播放列表" : externalProvider === "douyin" ? "抖音视频" : "Bilibili 系列 / 多 P"} URL`
                        : `${externalProvider === "youtube" ? "YouTube" : externalProvider === "douyin" ? "抖音" : "Bilibili"} 视频 URL`}
                    </span>
                    <input
                      type="url"
                      aria-label="来源链接"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder={externalProvider === "youtube"
                        ? (isSeriesCreation ? "https://www.youtube.com/playlist?..." : "https://www.youtube.com/watch?v=...")
                        : externalProvider === "douyin"
                          ? "https://www.douyin.com/video/..."
                          : (isSeriesCreation ? "https://www.bilibili.com/video/BV... 或合集链接" : "https://www.bilibili.com/video/BV...")}
                      disabled={status === "loading" || status === "selecting"}
                      className="w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm font-medium text-strong transition-all placeholder:text-ghost focus:border-accent/55 focus:outline-none focus:ring-2 focus:ring-accent/10 disabled:opacity-60"
                      autoFocus
                    />
                    <span className="workspace-import-field-help">{isSeriesCreation ? "解析后可逐项选择视频，确认后才会导入。" : "填写来源链接，解析并添加视频。"}</span></label>
                    {isSeriesCreation && <label className="block">
                      <span className="workspace-import-field-label">系列名称 <span className="workspace-import-optional">选填</span></span>
                      <input type="text" value={seriesTitle} onChange={event=>setSeriesTitle(event.target.value)}
                        aria-label="系列名称" placeholder="选填，留空使用原名称" disabled={pending}
                        className="w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm text-strong outline-none transition-colors focus:border-accent/55 focus:ring-2 focus:ring-accent/10"/>
                    </label>}
                    <div className="workspace-import-login">
                      <p>遇到登录限制时，先获取 Cookie 再解析。</p>
                      <div className="workspace-import-login-actions">
                      <button
                        type="button"
                        onClick={handleInitExternalCookie}
                        disabled={externalCookieLoading || status === "loading"}
                        className="workspace-import-login-button"
                      >
                        {externalCookieLoading ? <Loader2 size={14} className="animate-spin" /> : null}
                        {externalCookieLoading ? "等待登录..." : "获取 Cookie"}
                      </button>
                      {externalCookieConfigured ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-success">
                          <CheckCircle2 size={14} />
                          Cookie 已写入
                        </span>
                      ) : null}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="workspace-import-chaoxing">
                    {!chaoxingEnabledForMode ? (
                      <p className="text-sm font-semibold text-body">
                        超星按课程导入为系列，请从“添加系列”入口使用。
                      </p>
                    ) : chaoxingLoading ? (
                      <div className="flex items-center gap-2 text-sm font-semibold text-subtle">
                        <Loader2 size={16} className="animate-spin" />
                        课程列表准备中
                      </div>
                    ) : !chaoxingStatus?.initialized ? (
                      <div className="flex flex-col gap-3">
                        <div>
                          <p className="text-sm font-semibold text-strong">需要初始化超星登录</p>
                          <p className="mt-1 text-xs text-subtle">
                            点击后会打开浏览器，请在浏览器中完成学习通登录。
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleInitChaoxing}
                          disabled={pending || !onInitChaoxing}
                          className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-full bg-inverse px-4 py-2.5 text-xs font-semibold text-on-inverse hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {status === "loading" ? <Loader2 size={14} className="animate-spin" /> : null}
                          开始登录
                        </button>
                      </div>
                    ) : (
                      <div>
                        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-xs font-medium text-subtle">选择要导入的课程</p>
                          <button
                            type="button"
                            onClick={handleInitChaoxing}
                            disabled={pending}
                            className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-2 text-xs font-medium text-subtle transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {status === "loading" ? <Loader2 size={14} className="animate-spin" /> : null}
                            重新登录初始化
                          </button>
                        </div>
                        <div className="relative mb-3">
                          <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
                          <input
                            type="text"
                            aria-label="搜索课程或教师"
                            disabled={pending}
                            value={chaoxingCourseSearch}
                            onChange={(event) => setChaoxingCourseSearch(event.target.value)}
                            placeholder="搜索课程或教师"
                            className="w-full rounded-lg border border-line bg-surface px-9 py-2 pr-9 text-sm font-medium text-body outline-none transition-colors placeholder:text-ghost focus:border-accent/55 focus:ring-2 focus:ring-accent/10"
                          />
                          {chaoxingCourseSearch ? (
                            <button
                              type="button"
                              onClick={() => setChaoxingCourseSearch("")}
                              disabled={pending}
                              className="absolute right-2.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-faint transition-colors hover:bg-soft hover:text-body"
                              aria-label="清空课程搜索"
                              title="清空课程搜索"
                            >
                              <X size={14} />
                            </button>
                          ) : null}
                        </div>
                        <div className="workspace-import-course-list" role="group" aria-label="可导入的超星课程">
                          {filteredChaoxingCourses.length ? filteredChaoxingCourses.map((course) => (
                            <button
                              key={course.courseKey}
                              type="button"
                              onClick={() => setSelectedChaoxingCourseKey(course.courseKey)}
                              disabled={pending}
                              aria-pressed={selectedChaoxingCourseKey === course.courseKey}
                              className="workspace-import-course"
                            >
                              <p className="whitespace-normal text-sm font-semibold leading-relaxed text-strong [overflow-wrap:anywhere]">{course.title}</p>
                              <p className="mt-1 whitespace-normal text-xs text-subtle [overflow-wrap:anywhere]">
                                {[course.teacher, course.openTime].filter(Boolean).join(" · ") || "超星课程"}
                              </p>
                            </button>
                          )) : (
                            <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm font-medium text-subtle">
                              {chaoxingCourses.length ? "没有匹配的课程。" : "没有读取到可导入课程。"}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : isSeriesCreation ? (
              <div>
                <label className="workspace-import-field-label">
                  系列名称
                </label>
                <input
                  type="text"
                  aria-label="系列名称"
                  value={seriesTitle}
                  onChange={(event) => setSeriesTitle(event.target.value)}
                  placeholder="例如：Agent Frameworks"
                  disabled={pending}
                  className="w-full rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm font-medium text-strong transition-all placeholder:text-ghost focus:border-accent/55 focus:outline-none focus:ring-2 focus:ring-accent/10 disabled:opacity-60"
                />
                <div className="mt-4">
                  <p className="mb-1.5 text-xs font-medium text-subtle">媒体存储方式</p>
                  <WorkspaceExpandableSelect
                    value={storageMode}
                    options={storageOptions}
                    onChange={handleStorageModeChange}
                    disabled={pending}
                    ariaLabel="媒体存储方式"
                  />
                  <p className="workspace-import-field-help">{selectedStorageDescription}</p>
                  {hasLocalMedia && !hardlinkAvailable ? (
                    <p className="mt-2 text-xs font-medium text-warning">
                      {storageMode === "external_reference"
                        ? "所选文件与媒体存储不在同一分区，当前使用外部引用，不会复制源文件。"
                        : "所选文件与媒体存储不在同一分区，硬链接不可用；当前保留你选择的存储方式。"}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {pending ? (
              <motion.div
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                role="status"
                aria-live="polite"
                className="rounded-xl border border-line bg-muted p-3.5"
              >
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="min-w-0 text-sm font-semibold text-body [overflow-wrap:anywhere]">
                    {stageTitle}
                  </p>
                  {progressPercent !== null ? <p className="shrink-0 text-xs font-semibold tabular-nums text-body">{progressPercent}%</p> : <Loader2 size={15} className="shrink-0 animate-spin text-subtle" aria-hidden="true"/>}
                </div>
                {stageDescription && <p className="text-xs leading-relaxed text-subtle [overflow-wrap:anywhere]">{stageDescription}</p>}
                {progressPercent !== null && <div role="progressbar" aria-label={stageTitle} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} className="mt-3 h-1.5 overflow-hidden rounded-full bg-softer">
                  <div
                    className="h-full rounded-full bg-inverse transition-[width] duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>}
              </motion.div>
            ) : null}

              </>
            )}
          </div>

      </WorkspaceDialog></>
  );
}
