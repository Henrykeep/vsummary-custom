export function createLocalImportActions({state,dispatch,api,coreApi,contentActions}){
const localWorkspaceApi=api;
const {loadJob,subscribeDurableJobProgress,toProgressSnapshot}=coreApi;
const {reloadWorkspaceLibrary}=contentActions;
const errorMessage=(error,fallback)=>error instanceof Error?error.message:fallback;
async function onSelectLocalMedia() {
    try {
      return await localWorkspaceApi.selectLocalMedia();
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "选择本机媒体失败" });
      throw error;
    }
  }
async function onRelinkVideo() {
    if (!state.selectedSeriesId || !state.selectedVideoId) {
      return;
    }
    try {
      const result = await localWorkspaceApi.relinkExternalVideo(state.selectedSeriesId, state.selectedVideoId);
      if (result.relinked) {
        await reloadWorkspaceLibrary();
      }
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "重新链接媒体失败" });
    }
  }
async function onImportLocalSeries(seriesTitle, sourcePaths, storageMode) {
    try {
      const rawSeries = await localWorkspaceApi.importLocalSeries(seriesTitle, sourcePaths, storageMode);
      await reloadWorkspaceLibrary();
      return rawSeries;
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "导入本地系列失败" });
      throw error;
    }
  }
async function onInitExternalCookie(provider, options = {}) {
    try {
      return await localWorkspaceApi.initExternalCookie(provider, options);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "获取平台 Cookie 失败" });
      throw error;
    }
  }
async function onLoadChaoxingStatus() {
    try {
      return await localWorkspaceApi.loadChaoxingStatus();
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "读取超星状态失败" });
      throw error;
    }
  }
async function onInitChaoxing(options = {}) {
    try {
      return await localWorkspaceApi.initChaoxing(options);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw error;
      }
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "超星初始化失败" });
      throw error;
    }
  }
async function onCancelChaoxingInit() {
    try {
      await localWorkspaceApi.cancelChaoxingInit();
    } catch {
      // 取消是清理动作，失败时不覆盖用户当前操作反馈。
    }
  }
async function onLoadChaoxingCourses() {
    try {
      return await localWorkspaceApi.loadChaoxingCourses();
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "读取超星课程失败" });
      throw error;
    }
  }
async function onImportChaoxingCourse(courseKey, onProgress = null, options = {}) {
    try {
      return await new Promise((resolve, reject) => {
        const signal = options.signal;
        let task = null;
        let unsubscribe = null;
        let subscriptionClosed = false;
        let aborted = signal?.aborted === true;
        let settled = false;
        let terminal = false;
        let cancelSent = false;
        let latestSequence = null;
        let snapshotVersion = 0;
        let recovering = false;
        let polling = false;
        let recoveryTimer = null;

        function cleanup(keepAbortListener = false) {
          subscriptionClosed = true;
          recovering = false;
          clearTimeout(recoveryTimer);
          recoveryTimer = null;
          const close = unsubscribe;
          unsubscribe = null;
          if (!keepAbortListener) signal?.removeEventListener("abort", abort);
          if (close) {
            try { close(); } catch { /* 清理失败不能让等待结果的 Promise 永久挂起。 */ }
          }
        }

        function finish(error, result) {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else resolve(result);
        }

        function requestCancellation() {
          if (!task?.jobId || cancelSent || terminal) return;
          cancelSent = true;
          const cancelTask = options.cancelTask ?? onCancelChaoxingImport;
          Promise.resolve().then(() => cancelTask(task.jobId)).catch(() => {});
        }

        function abort() {
          if (settled) return;
          aborted = true;
          requestCancellation();
          // Abort 只结束界面等待；真实后台任务仍必须凭 job_id 请求取消。
          finish(new DOMException("已停止等待导入结果；后台取消结果以任务状态为准。", "AbortError"));
        }

        function recoveryError(error) {
          const detail = error instanceof Error ? error.message : "任务状态接口不可用";
          return new Error(`无法同步超星导入任务状态：${detail}。后台任务可能仍在继续，请先检查课程列表，不要重复导入。`);
        }

        function isTerminalStatus(status) {
          return ["completed", "succeeded", "failed", "cancelled"].includes(status);
        }

        function startRecovery() {
          if (recovering || settled || terminal || aborted) return;
          if (typeof loadJob !== "function" || typeof toProgressSnapshot !== "function") {
            finish(recoveryError());
            return;
          }
          recovering = true;
          void Promise.resolve().then(pollRecovery);
        }

        async function pollRecovery() {
          if (!recovering || polling || settled || terminal || aborted) return;
          polling = true;
          clearTimeout(recoveryTimer);
          recoveryTimer = null;
          const requestedVersion = snapshotVersion;
          try {
            const rawSnapshot = await loadJob(task.jobId);
            if (settled || terminal || aborted) return;
            if (!rawSnapshot || !["queued", "running", "retrying", "cancelling", "waiting_children", "succeeded", "completed", "failed", "cancelled"].includes(rawSnapshot.status)
              || !(rawSnapshot.job_id ?? rawSnapshot.jobId)) {
              finish(recoveryError(new Error("任务状态响应无效")));
              return;
            }
            if ((rawSnapshot.job_id ?? rawSnapshot.jobId) !== task.jobId) return;
            // GET 只确认任务状态；没有实时进度时，不编造百分比或事件序号。
            const snapshot = {
              ...toProgressSnapshot({
                ...rawSnapshot,
                progress: rawSnapshot.job_progress ?? rawSnapshot.jobProgress ?? rawSnapshot.progress ?? rawSnapshot.stage_progress,
                detail: rawSnapshot.detail ?? rawSnapshot.failure_detail ?? (rawSnapshot.status === "cancelled" ? "后台已确认取消超星导入。" : "正在通过任务状态接口同步，实时进度暂不可用。"),
                error: rawSnapshot.error ?? (rawSnapshot.status === "failed" ? rawSnapshot.failure_detail : null),
              }),
              sequence: rawSnapshot.sequence ?? null,
            };
            if (snapshotVersion !== requestedVersion && !Number.isInteger(snapshot.sequence) && !isTerminalStatus(snapshot.status)) return;
            receive(snapshot);
          } catch (error) {
            if (settled || terminal || aborted) return;
            if (error?.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
              finish(recoveryError(error));
              return;
            }
            if (snapshotVersion === requestedVersion) receive({
              jobId: task.jobId,
              status: "running",
              stage: "reconnecting",
              progress: null,
              detail: "任务状态暂时无法读取，正在重试同步；不会重复提交导入。",
              error: null,
              connectionLost: true,
            });
          } finally {
            polling = false;
            if (recovering && !settled && !terminal && !aborted) recoveryTimer = setTimeout(pollRecovery, 4000);
          }
        }

        function receive(snapshot) {
          if (settled || terminal || aborted) return;
          try {
            const snapshotJobId = snapshot.jobId ?? snapshot.job_id;
            if (snapshotJobId && snapshotJobId !== task.jobId) return;
            if (snapshot.connectionLost) startRecovery();
            if (settled || terminal || aborted) return;
            if (Number.isInteger(snapshot.sequence)) {
              if (latestSequence !== null && snapshot.sequence < latestSequence) return;
              if (snapshot.sequence === latestSequence && !snapshot.connectionLost) return;
              latestSequence = snapshot.sequence;
            }
            snapshotVersion += 1;
            onProgress?.(snapshot);
            if (settled || aborted) return;
            if (snapshot.status === "completed" || snapshot.status === "succeeded") {
              terminal = true;
              cleanup(true);
              Promise.resolve().then(() => reloadWorkspaceLibrary()).then((library) => {
                const importedSeries = library?.series?.find((series) => series.id === task.seriesId);
                finish(null, importedSeries ?? { title: "超星课程", videoCount: null });
              }, (error) => finish(error));
            } else if (snapshot.status === "failed") {
              terminal = true;
              finish(new Error(snapshot.error || "导入超星课程失败"));
            } else if (snapshot.status === "cancelled") {
              terminal = true;
              finish(new DOMException(snapshot.detail || "超星课程导入已取消", "AbortError"));
            }
          } catch (error) {
            finish(error);
          }
        }

        signal?.addEventListener("abort", abort, { once: true });
        if (aborted) {
          abort();
          return;
        }

        let creation;
        try {
          creation = localWorkspaceApi.importChaoxingCourse(courseKey);
        } catch (error) {
          finish(error);
          return;
        }
        Promise.resolve(creation).then((createdTask) => {
          task = createdTask;
          if (!task?.jobId) throw new Error("超星导入任务未返回 job_id");
          if (aborted) {
            requestCancellation();
            return;
          }
          if (settled) return;
          options.onTaskStarted?.(task);
          if (signal?.aborted || aborted) {
            abort();
            return;
          }
          try {
            unsubscribe = subscribeDurableJobProgress(task.jobId, receive);
          } catch {
            startRecovery();
          }
          if (subscriptionClosed) {
            const close = unsubscribe;
            unsubscribe = null;
            try { close?.(); } catch { /* 同步终态也需要释放刚刚返回的订阅。 */ }
          }
        }).catch((error) => finish(error));
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "导入超星课程失败" });
      throw error;
    }
  }
async function onCancelChaoxingImport(jobId) {
    if (!jobId) {
      return;
    }
    try {
      return await localWorkspaceApi.cancelChaoxingImport(jobId);
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "取消超星课程导入失败" });
      throw error;
    }
  }
async function onImportLocalPlaygroundVideos(sourcePaths) {
    try {
      const rawVideos = await localWorkspaceApi.importLocalPlaygroundVideos(sourcePaths);
      const library = await reloadWorkspaceLibrary();
      const containingSeries = (library?.series ?? []).find((series) =>
        (series.videos ?? []).some((video) => video.id === rawVideos?.[0]?.id));
      return containingSeries?.id
        ? rawVideos.map((video) => ({ ...video, series_id: video.series_id ?? containingSeries.id }))
        : rawVideos;
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "导入 Playground 媒体失败" });
      throw error;
    }
  }
async function onImportSeriesVideos(seriesId, sourcePaths) {
    try {
      const rawVideos = await localWorkspaceApi.importLocalSeriesVideos(seriesId, sourcePaths);
      await reloadWorkspaceLibrary();
      return rawVideos?.map((video) => ({ ...video, series_id: video.series_id ?? seriesId })) ?? rawVideos;
    } catch (error) {
      dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "向系列导入媒体失败" });
      throw error;
    }
  }
return {onSelectLocalMedia,onRelinkVideo,onImportLocalSeries,onInitExternalCookie,onLoadChaoxingStatus,onInitChaoxing,onCancelChaoxingInit,onLoadChaoxingCourses,onImportChaoxingCourse,onCancelChaoxingImport,onImportLocalPlaygroundVideos,onImportSeriesVideos};
}
