import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createLearningProgressApi } from "./learningProgressApi";
import { createLearningProgressController } from "./learningProgressController";

const EMPTY = { owner: null, resume: null, resumeLoading: false, resumeError: "", storageError: "", entries: {} };
const noSubscribe = () => () => {};
const emptySnapshot = () => EMPTY;

export function useLearningProgress({ api, storage, workspaceId, seriesId, videoId, resourceRevision }) {
  const enabled = Boolean(workspaceId && typeof api?.fetchJson === "function");
  const controller = useMemo(() => enabled ? createLearningProgressController({ api: createLearningProgressApi(api), storage, workspaceId }) : null,
    [api, storage, workspaceId, enabled]);
  const snapshot = useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getSnapshot ?? emptySnapshot, controller?.getSnapshot ?? emptySnapshot);
  const selection = useRef(null);

  useEffect(() => {
    if (!controller) return;
    controller.activate();
    void controller.refreshResume();
    const online = () => void controller.reconnect();
    const hidden = () => {
      if (document.visibilityState === "hidden") void controller.flushAll({ keepalive: true });
      else void controller.refreshResume();
    };
    const leaving = () => void controller.flushAll({ keepalive: true });
    window.addEventListener("online", online);
    window.addEventListener("pagehide", leaving);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("pagehide", leaving);
      document.removeEventListener("visibilitychange", hidden);
      void controller.flushAll({ keepalive: true });
      controller.dispose();
      if (selection.current?.controller === controller) selection.current = null;
    };
  }, [controller]);

  useEffect(() => {
    if (!controller) {
      selection.current = null;
      return;
    }
    const previous = selection.current?.controller === controller ? selection.current : null;
    const ownerChanged = previous?.owner && snapshot.owner
      && (previous.owner.workspace_id !== snapshot.owner.workspace_id || previous.owner.actor_id !== snapshot.owner.actor_id);
    if (seriesId && videoId && (!previous || previous.seriesId !== seriesId || previous.videoId !== videoId
      || previous.resourceRevision !== resourceRevision || ownerChanged)) void controller.load(seriesId, videoId);
    else if (!seriesId && !videoId && (previous?.seriesId || previous?.videoId)) void controller.refreshResume();
    selection.current = { controller, seriesId, videoId, resourceRevision,
      owner: snapshot.owner ? { workspace_id: snapshot.owner.workspace_id, actor_id: snapshot.owner.actor_id } : null };
  }, [controller, seriesId, videoId, resourceRevision, snapshot.owner?.workspace_id, snapshot.owner?.actor_id]);

  useEffect(() => {
    return () => { if (controller && seriesId && videoId) void controller.flush(seriesId, videoId); };
  }, [controller, seriesId, videoId]);

  const change = useCallback((patch) => controller?.change(seriesId, videoId, patch), [controller, seriesId, videoId]);
  const entry = snapshot.entries[`${seriesId}/${videoId}`] ?? null;
  const current = useMemo(() => enabled && seriesId && videoId ? {
    enabled, scope: snapshot.owner, binding: controller, seriesId, videoId, progress: entry?.progress ?? null, ready: Boolean(entry?.progress && !entry.loading),
    loading: entry?.loading ?? true, saving: entry?.saving ?? false, pending: entry?.pending ?? false,
    error: entry?.error ?? "", conflict: entry?.conflict ?? null, pendingFields: entry?.pendingFields ?? {},
    storageError: snapshot.storageError, restoreRevision: entry?.restoreRevision ?? 0,
    change, save: () => controller.flush(seriesId, videoId), retry: () => controller.retry(seriesId, videoId),
    resolveConflict: (choice) => controller.resolveConflict(seriesId, videoId, choice),
    trackReading: (tool, position) => change({ reading: { [tool]: position }, last_tool: tool }),
    trackPlayback: (seconds) => change({ position_seconds: seconds, last_tool: "preview" }),
    markTool: (tool) => change({ last_tool: tool }),
    setCompleted: (completed) => change({ completed }),
  } : null, [enabled, seriesId, videoId, controller, entry, snapshot.storageError, snapshot.owner, change]);
  return { enabled, current, owner: snapshot.owner, resume: snapshot.resume, resumeLoading: snapshot.resumeLoading, resumeError: snapshot.resumeError,
    storageError: snapshot.storageError, refreshResume: controller?.refreshResume };
}
