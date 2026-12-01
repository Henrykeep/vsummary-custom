import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeWorkspaceSearchQuery } from "./workspaceSearchApi";

const emptyResult = () => ({ results: [], total: 0, has_more: false });

export function useWorkspaceSearch({ api, open = true, scopeKey = "", pageSize = 20, debounceMs = 250, initialQuery = "", initialPage = 1 }) {
  const [criteria, setCriteria] = useState(() => ({ api, scopeKey, query: String(initialQuery),
    page: Number.isInteger(initialPage) && initialPage >= 1 && initialPage <= 100000 ? initialPage : 1,
    revision: 0, immediate: true }));
  const [state, setState] = useState({ api, scopeKey, result: emptyResult(), status: "idle", error: "" });
  const sequence = useRef(0);
  const controller = useRef(null);
  const timer = useRef(null);
  const owner = useRef({ api, scopeKey, open });
  owner.current = { api, scopeKey, open };
  const available = typeof api?.searchWorkspace === "function";
  const currentCriteria = criteria.api === api && criteria.scopeKey === scopeKey;
  const query = currentCriteria ? criteria.query : "";
  const page = currentCriteria ? criteria.page : 1;
  const visibleState = open && state.api === api && state.scopeKey === scopeKey ? state : null;
  const result = visibleState?.result ?? emptyResult();
  const status = visibleState?.status ?? "idle";

  const invalidate = useCallback(() => {
    sequence.current += 1;
    controller.current?.abort();
    controller.current = null;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => {
    if (!open) {
      invalidate();
      setCriteria({ api, scopeKey, query: "", page: 1, revision: 0, immediate: false });
      setState({ api, scopeKey, result: emptyResult(), status: "idle", error: "" });
    }
  }, [api, scopeKey, open, invalidate]);

  useEffect(() => {
    invalidate();
    const requestedQuery = normalizeWorkspaceSearchQuery(query);
    if (!open || !available || !requestedQuery) {
      setState({ api, scopeKey, result: emptyResult(), status: "idle", error: "" });
      return undefined;
    }
    const requestSequence = sequence.current;
    const abortController = new AbortController();
    controller.current = abortController;
    const isCurrent = () => sequence.current === requestSequence && !abortController.signal.aborted
      && owner.current.api === api && owner.current.scopeKey === scopeKey && owner.current.open;
    setState({ api, scopeKey, result: emptyResult(), status: "loading", error: "" });

    async function execute() {
      timer.current = null;
      if (!isCurrent()) return;
      try {
        const response = await api.searchWorkspace({ query: requestedQuery, page, pageSize, signal: abortController.signal });
        if (!isCurrent()) return;
        if (response?.query !== requestedQuery || response?.page !== page || !Array.isArray(response?.results)) {
          throw new Error("检索响应已过期，未显示旧结果，请重新搜索。");
        }
        setState({ api, scopeKey, result: response, status: "success", error: "" });
      } catch (failure) {
        if (!isCurrent() || failure?.name === "AbortError") return;
        setState({ api, scopeKey, result: emptyResult(), status: "error",
          error: failure?.message || "检索暂时失败，请保留关键词后重试。" });
      } finally {
        if (controller.current === abortController) controller.current = null;
      }
    }

    if (criteria.immediate || debounceMs <= 0) void execute();
    else timer.current = setTimeout(() => { void execute(); }, debounceMs);
    return invalidate;
  }, [api, scopeKey, open, available, query, page, criteria.revision, criteria.immediate, pageSize, debounceMs, invalidate]);

  function changeCriteria(change, { immediate = true } = {}) {
    invalidate();
    setState({ api, scopeKey, result: emptyResult(), status: "idle", error: "" });
    if (!owner.current.open) {
      setCriteria({ api, scopeKey, query: "", page: 1, revision: 0, immediate: false });
      return;
    }
    setCriteria((previous) => ({ api, scopeKey, query, page, revision: previous.revision + 1, immediate, ...change }));
  }

  function clear() {
    changeCriteria({ query: "", page: 1 }, { immediate: false });
  }

  function cancel() {
    invalidate();
    setState({ api, scopeKey, result: emptyResult(), status: "cancelled", error: "" });
  }

  return {
    ...result, query, page, pageSize, available, status, loading: status === "loading", error: visibleState?.error ?? "",
    setQuery: (value) => changeCriteria({ query: value, page: 1 }, { immediate: false }),
    run: () => changeCriteria({ page: 1 }), clear, cancel,
    previousPage: () => { if (page > 1 && status !== "loading") changeCriteria({ page: page - 1 }); },
    nextPage: () => { if (result.has_more && status !== "loading") changeCriteria({ page: page + 1 }); },
  };
}
