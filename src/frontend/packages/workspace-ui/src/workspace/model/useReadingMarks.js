import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createReadingMarksApi, normalizeReadingMarkFilters, normalizeReadingStudyPack } from "./readingMarksApi";

const EMPTY_FILTERS = { courseId: "", kind: "", sourceKind: "", q: "" };
const emptyPage = (loading = false) => ({ items: [], scope: null, total: 0, page: 1, hasMore: false,
  facets: { series: [], sources: [] }, loading, error: "" });
const scopeMatches = (first, second) => first?.workspace_id === second?.workspace_id && first?.actor_id === second?.actor_id;

export function useReadingMarks({ api: workspaceApi, seriesId = null, videoId = null, enabled = true, scopeKey = "",
  exportStudyPack, exportAvailable = false }) {
  const api = useMemo(() => createReadingMarksApi(workspaceApi), [workspaceApi]);
  const [selection, setSelection] = useState(EMPTY_FILTERS);
  const filters = useMemo(() => normalizeReadingMarkFilters({ series_id: seriesId || selection.courseId || null, video_id: videoId,
    kind: selection.kind || null, source_kind: selection.sourceKind || null, q: selection.q }), [seriesId, videoId, selection]);
  const identity = JSON.stringify([scopeKey, filters, enabled]);
  const [state, setState] = useState(emptyPage);
  const [removing, setRemoving] = useState(null);
  const [exportState, setExportState] = useState({ pending: false, result: null, error: "" });
  const current = useRef({ identity, api });
  current.current = { identity, api };
  const revision = useRef(0);
  const readRequest = useRef(null);
  const deleteRequest = useRef(null);
  const exportRequest = useRef(null);
  const activeState = state.identity === identity && state.api === api ? state : emptyPage(enabled);
  const active = useRef(activeState);
  active.current = activeState;
  const canExport = enabled && exportAvailable === true && typeof exportStudyPack === "function";
  const exportHost = useRef({ callback: exportStudyPack, available: canExport });
  exportHost.current = { callback: exportStudyPack, available: canExport };
  const visibleExport = canExport && exportState.identity === identity && exportState.api === api
    && exportState.callback === exportStudyPack && scopeMatches(exportState.scope, activeState.scope) ? exportState : { pending: false, result: null, error: "" };
  const isCurrent = useCallback((owner) => owner.identity === current.current.identity && owner.api === current.current.api, []);

  const clearExport = useCallback(() => {
    exportRequest.current?.controller.abort();
    exportRequest.current = null;
    setExportState({ pending: false, result: null, error: "" });
  }, []);

  const refresh = useCallback(async (page = 1, append = false, { throughPage = page, expectedScope = null, deletion = null } = {}) => {
    if (!enabled || deleteRequest.current && deleteRequest.current !== deletion || !isCurrent({ identity, api })) return false;
    readRequest.current?.controller.abort();
    clearExport();
    const owner = deletion || { identity, api, controller: new AbortController() };
    owner.token = ++revision.current;
    readRequest.current = owner;
    setState((previous) => ({ ...(previous.identity === identity && previous.api === api ? previous : emptyPage()),
      identity, api, loading: true, error: "" }));
    try {
      const items = [];
      let result;
      for (let requestedPage = page; requestedPage <= throughPage; requestedPage += 1) {
        result = await api.list({ ...filters, page: requestedPage, page_size: 20 }, { signal: owner.controller.signal });
        if (!isCurrent(owner) || owner.token !== revision.current || owner.controller.signal.aborted) return false;
        if (expectedScope && !scopeMatches(result.scope, expectedScope)) throw new Error("当前账号已变化，请重新读取列表；不会把删除前的摘录带入新账号。");
        if (deletion && (result.page !== requestedPage || result.page_size !== 20)) throw new Error("删除后的列表分页尚未核对，请重新读取后继续加载。");
        items.push(...result.items);
        if (!result.has_more) break;
      }
      setState((previous) => {
        const combined = append && previous.identity === identity && previous.api === api && scopeMatches(previous.scope, result.scope)
          ? [...previous.items, ...items] : items;
        return { identity, api, items: [...new Map(combined.map((mark) => [mark.id, mark])).values()], scope: result.scope,
          facets: result.facets, total: result.total, page: result.page, hasMore: result.has_more, loading: false, error: "" };
      });
      return true;
    } catch (failure) {
      if (isCurrent(owner) && owner.token === revision.current && !owner.controller.signal.aborted) setState((previous) => ({ ...previous, loading: false,
        error: `${deletion ? "摘录已删除，但列表尚未重新读取：" : ""}${failure instanceof Error ? failure.message : "读取摘录与书签失败，请重试。"}` }));
      return false;
    } finally {
      if (readRequest.current === owner) readRequest.current = null;
    }
  }, [api, clearExport, enabled, filters, identity, isCurrent]);

  useEffect(() => { setSelection(EMPTY_FILTERS); }, [scopeKey, seriesId, videoId]);

  useEffect(() => {
    revision.current += 1;
    deleteRequest.current?.controller.abort();
    deleteRequest.current = null;
    setRemoving(null);
    setState({ ...emptyPage(enabled), identity, api });
    void refresh();
    return () => {
      revision.current += 1;
      readRequest.current?.controller.abort();
      deleteRequest.current?.controller.abort();
      exportRequest.current?.controller.abort();
      exportRequest.current = null;
    };
  }, [api, enabled, identity, refresh]);

  useEffect(() => { clearExport(); }, [canExport, exportStudyPack, clearExport]);

  const remove = async (mark) => {
    const page = active.current;
    if (!enabled || !page.scope || !scopeMatches(page.scope, activeState.scope) || page.loading || deleteRequest.current || !isCurrent({ identity, api })
      || !page.items.some((entry) => entry.id === mark.id && entry.series_id === mark.series_id && entry.video_id === mark.video_id)) return false;
    clearExport();
    const owner = { identity, api, token: revision.current, controller: new AbortController() };
    deleteRequest.current = owner;
    setRemoving({ identity, api, id: mark.id });
    try {
      const result = await api.remove(mark, page.scope, { signal: owner.controller.signal });
      if (!isCurrent(owner) || owner.token !== revision.current || owner.controller.signal.aborted) return false;
      if (!scopeMatches(result.scope, page.scope)) throw new Error("当前账号已变化，请重新读取列表；不会在新账号删除旧摘录。");
      const decrement = (items, matches) => items.map((entry) => matches(entry) ? { ...entry, total: entry.total - 1 } : entry).filter((entry) => entry.total > 0);
      setState((previous) => ({ ...previous, items: previous.items.filter((entry) => entry.id !== mark.id), total: Math.max(0, previous.total - 1),
        facets: { series: decrement(previous.facets.series, (entry) => entry.series_id === mark.series_id),
          sources: decrement(previous.facets.sources, (entry) => entry.source_kind === mark.reference.source_kind) }, error: "" }));
      // Deletion shifts offsets, so refill the loaded range before pagination resumes.
      await refresh(1, false, { throughPage: page.page, expectedScope: page.scope, deletion: owner });
      return isCurrent(owner) && owner.token === revision.current && !owner.controller.signal.aborted;
    } catch (failure) {
      if (isCurrent(owner) && owner.token === revision.current && !owner.controller.signal.aborted) setState((previous) => ({ ...previous,
        error: failure instanceof Error ? failure.message : "尚未确认删除结果，请重新读取后重试。" }));
      return false;
    } finally {
      if (deleteRequest.current === owner) {
        deleteRequest.current = null;
        setRemoving(null);
      }
    }
  };

  const exportAll = async () => {
    const page = active.current;
    if (!canExport || !exportHost.current.available || exportHost.current.callback !== exportStudyPack || !page.scope || !scopeMatches(page.scope, activeState.scope) || page.loading || page.error
      || deleteRequest.current || exportRequest.current || !isCurrent({ identity, api })) return false;
    const owner = { identity, api, callback: exportStudyPack, scope: page.scope, controller: new AbortController() };
    exportRequest.current = owner;
    setExportState({ ...owner, pending: true, result: null, error: "" });
    try {
      const response = await exportStudyPack({ expected_workspace_id: page.scope.workspace_id, expected_actor_id: page.scope.actor_id,
        filters }, { signal: owner.controller.signal });
      if (exportRequest.current !== owner || !isCurrent(owner) || owner.controller.signal.aborted || !exportHost.current.available
        || exportHost.current.callback !== exportStudyPack || !scopeMatches(page.scope, active.current.scope)) return false;
      const normalized = normalizeReadingStudyPack(response, { scope: page.scope, filters });
      setExportState({ ...owner, pending: false, result: normalized.export, error: "" });
      return true;
    } catch (failure) {
      if (exportRequest.current === owner && isCurrent(owner) && !owner.controller.signal.aborted) setExportState({ ...owner, pending: false, result: null,
        error: failure instanceof Error ? failure.message : "学习包未能完整保存，请重试；原摘录未改动。" });
      return false;
    } finally {
      if (exportRequest.current === owner) exportRequest.current = null;
    }
  };

  const cancelExport = () => {
    const owner = exportRequest.current;
    if (!owner) return;
    owner.controller.abort();
    exportRequest.current = null;
    if (isCurrent(owner)) setExportState({ ...owner, pending: false, result: null,
      error: "已取消导出请求；未确认的新路径不会展示，原摘录未改动。" });
  };
  const setFilter = (key, value) => setSelection((previous) => ({ ...previous, [key]: value }));
  return { ...activeState, identity, filters, kind: selection.kind, setKind: (value) => setFilter("kind", value),
    courseId: filters.series_id ?? "", setCourseId: (value) => setFilter("courseId", value), sourceKind: selection.sourceKind,
    setSourceKind: (value) => setFilter("sourceKind", value), q: filters.q, setQuery: (value) => setFilter("q", value.trim()),
    resetFilters: () => setSelection(EMPTY_FILTERS),
    removing: removing?.identity === identity && removing.api === api ? removing.id : null,
    canExport, exportPending: visibleExport.pending, exportResult: visibleExport.result, exportError: visibleExport.error, exportAll, cancelExport,
    refresh: () => refresh(), loadMore: () => activeState.loading || activeState.error ? false : refresh(activeState.page + 1, true), remove };
}
