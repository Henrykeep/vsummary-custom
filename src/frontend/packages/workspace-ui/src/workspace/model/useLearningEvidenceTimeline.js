import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizePracticeIssueScope } from "./practiceIssues";
import { practiceIssueTimestamp } from "./practiceIssueInbox";
import {
  compareLearningEvidencePositions,
  normalizeLearningEvidencePage,
  normalizeLearningEvidenceQuery,
} from "./learningEvidenceTimeline";

const emptyPage = () => ({ items: [], has_more: false, next_cursor: null });
const initialFilters = () => ({ state: "all" });

function normalizeAnchor(value) {
  if (value === null || value === undefined) return null;
  if (typeof value.target_id !== "string" || !value.target_id) {
    throw new Error("学习证据的分页锚点不完整，请重新加载。");
  }
  return {
    target_id: value.target_id,
    first_seen_at: practiceIssueTimestamp(value.first_seen_at),
  };
}

function queryFor(scope, filters, limit, cursor = null) {
  const selected = Object.fromEntries(
    Object.entries(filters ?? {}).filter(([, value]) => value !== "" && value !== null && value !== undefined),
  );
  return normalizeLearningEvidenceQuery({
    ...selected,
    expected_workspace_id: scope.workspace_id,
    expected_actor_id: scope.actor_id,
    limit,
    ...(cursor ? { cursor } : {}),
  });
}

function filtersFrom(query) {
  return Object.fromEntries(
    Object.entries(query).filter(([key]) => !["expected_workspace_id", "expected_actor_id", "limit", "cursor"].includes(key)),
  );
}

function restoreCriteria(binding, limit, session) {
  const defaults = {
    binding,
    filters: initialFilters(),
    cursor: null,
    anchor: null,
    trail: [],
    page: 1,
    revision: 0,
    error: "",
  };
  if (!binding.scope || !session) return defaults;
  try {
    normalizePracticeIssueScope(session.scope, binding.scope);
    const query = queryFor(binding.scope, session.filters, limit, session.cursor);
    if (!Number.isSafeInteger(session.page) || session.page < 1
      || !Array.isArray(session.trail) || session.trail.length !== session.page - 1) {
      throw new Error("学习证据的返回位置不完整，请重新加载第一页。");
    }
    const trail = session.trail.map((entry, index) => {
      queryFor(binding.scope, session.filters, limit, entry.cursor);
      const anchor = normalizeAnchor(entry.anchor);
      if (index === 0 ? entry.cursor !== null || anchor !== null : !entry.cursor || anchor === null) {
        throw new Error("学习证据的分页历史不完整，请重新加载第一页。");
      }
      return { cursor: entry.cursor, anchor };
    });
    const anchor = normalizeAnchor(session.anchor);
    if (session.page === 1 ? session.cursor !== null || anchor !== null : !query.cursor || anchor === null) {
      throw new Error("学习证据的返回位置不完整，请重新加载第一页。");
    }
    return {
      ...defaults,
      filters: filtersFrom(query),
      cursor: query.cursor ?? null,
      anchor,
      trail,
      page: session.page,
    };
  } catch (failure) {
    return { ...defaults, error: failure.message || "学习证据的返回位置无法确认，请重新加载。" };
  }
}

export function useLearningEvidenceTimeline({ api, owner, open = true, initialSession = null, pageSize = 20 }) {
  let scope = null;
  try {
    scope = normalizePracticeIssueScope(owner);
  } catch {
    scope = null;
  }
  const scopeKey = scope ? JSON.stringify([scope.workspace_id, scope.actor_id]) : "";
  const binding = useMemo(() => ({ api, open, scope }), [api, open, scopeKey, initialSession, pageSize]);
  const restored = useMemo(() => restoreCriteria(binding, pageSize, initialSession), [binding, pageSize, initialSession]);
  const [criteria, setCriteria] = useState(restored);
  const [state, setState] = useState({
    binding,
    criteria: restored,
    page: emptyPage(),
    status: "idle",
    error: "",
    cursorInvalid: false,
    backendUnavailable: false,
  });
  const current = criteria.binding === binding ? criteria : restored;
  const viewIdentity = useMemo(() => ({ binding, criteria: current }), [binding, current]);
  const identity = useRef(binding);
  const currentView = useRef(viewIdentity);
  const mounted = useRef(false);
  const sequence = useRef(0);
  const controller = useRef(null);
  identity.current = binding;
  currentView.current = viewIdentity;

  const supported = typeof api?.loadLearningEvidenceTimeline === "function";
  const enabled = open && supported && Boolean(binding.scope);
  const visible = state.binding === binding && state.criteria === current && open ? state : null;
  const page = visible?.page ?? emptyPage();

  const invalidate = useCallback(() => {
    sequence.current += 1;
    controller.current?.abort();
    controller.current = null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      invalidate();
    };
  }, [invalidate]);

  useEffect(() => {
    invalidate();
    if (!enabled || current.error) {
      setState({
        binding,
        criteria: current,
        page: emptyPage(),
        status: current.error ? "error" : "idle",
        error: current.error,
        cursorInvalid: Boolean(current.error),
        backendUnavailable: false,
      });
      return undefined;
    }
    const requested = queryFor(binding.scope, current.filters, pageSize, current.cursor);
    const requestSequence = sequence.current;
    const abortController = new AbortController();
    controller.current = abortController;
    const isCurrent = () =>
      mounted.current
      && identity.current === binding
      && currentView.current === viewIdentity
      && sequence.current === requestSequence
      && !abortController.signal.aborted;

    setState({
      binding,
      criteria: current,
      page: emptyPage(),
      status: "loading",
      error: "",
      cursorInvalid: false,
      backendUnavailable: false,
    });

    void (async () => {
      try {
        const raw = await api.loadLearningEvidenceTimeline(requested, { signal: abortController.signal });
        if (!isCurrent()) return;
        const response = normalizeLearningEvidencePage(raw, requested);
        if (current.anchor && response.items.length
          && compareLearningEvidencePositions(current.anchor, response.items[0]) >= 0) {
          const failure = new Error("后续分页没有位于原知识目标之后，请重新加载第一页；未混入重复记录。");
          failure.code = "learning_evidence_cursor_invalid";
          throw failure;
        }
        setState({
          binding,
          criteria: current,
          page: response,
          status: "success",
          error: "",
          cursorInvalid: false,
          backendUnavailable: false,
        });
      } catch (failure) {
        if (!isCurrent() || failure.name === "AbortError") return;
        const backendUnavailable = failure.status === 404 || failure.status === 503;
        const unavailableMessage = backendUnavailable
          ? "当前服务的学习证据时间线接口尚未启用或未完成部署；已有练习、摘录与核对记录仍安全保留。"
          : "";
        setState({
          binding,
          criteria: current,
          page: emptyPage(),
          status: "error",
          error: unavailableMessage || failure.message || "学习证据暂时无法读取，请稍后重试。",
          cursorInvalid: failure.code === "learning_evidence_cursor_invalid"
            || failure.code === "learning_evidence_scope_changed"
            || failure.status === 409,
          backendUnavailable,
        });
      } finally {
        if (controller.current === abortController) controller.current = null;
      }
    })();

    return invalidate;
  }, [api, binding, current, viewIdentity, enabled, pageSize, invalidate]);

  function changeCriteria(update) {
    if (!mounted.current || identity.current !== binding || currentView.current !== viewIdentity || !enabled) return false;
    invalidate();
    const next = { ...current, ...update, binding, revision: current.revision + 1, error: "" };
    setState({
      binding,
      criteria: next,
      page: emptyPage(),
      status: "idle",
      error: "",
      cursorInvalid: false,
      backendUnavailable: false,
    });
    setCriteria(next);
    return true;
  }

  function setFilters(filters) {
    if (!binding.scope) return false;
    const query = queryFor(binding.scope, filters, pageSize);
    return changeCriteria({
      filters: filtersFrom(query),
      cursor: null,
      anchor: null,
      trail: [],
      page: 1,
    });
  }

  function nextPage() {
    if (visible?.status !== "success" || !page.has_more || !page.items.length) return false;
    return changeCriteria({
      cursor: page.next_cursor,
      anchor: normalizeAnchor(page.items.at(-1)),
      trail: [...current.trail, { cursor: current.cursor, anchor: current.anchor }],
      page: current.page + 1,
    });
  }

  function previousPage() {
    if (!current.trail.length || visible?.status === "loading") return false;
    const target = current.trail.at(-1);
    return changeCriteria({
      ...target,
      trail: current.trail.slice(0, -1),
      page: current.page - 1,
    });
  }

  return {
    supported,
    confirmed: Boolean(binding.scope),
    scope: binding.scope,
    binding,
    viewIdentity,
    items: page.items,
    filters: current.filters,
    page: current.page,
    hasMore: page.has_more,
    loading: enabled && (!visible || visible.status === "loading" || visible.status === "idle"),
    status: visible?.status ?? "idle",
    error: visible?.error ?? "",
    cursorInvalid: visible?.cursorInvalid ?? false,
    backendUnavailable: visible?.backendUnavailable ?? false,
    setFilters,
    nextPage,
    previousPage,
    reload: () => changeCriteria({ cursor: null, anchor: null, trail: [], page: 1 }),
    refresh: () => changeCriteria({}),
    getSession: () => {
      if (!mounted.current || !enabled || identity.current !== binding || currentView.current !== viewIdentity) {
        throw new Error("账号、接口或学习证据列表已变化，旧返回位置未被使用；请重新打开当前记录。");
      }
      return {
        scope: binding.scope,
        filters: current.filters,
        cursor: current.cursor,
        anchor: current.anchor,
        trail: current.trail,
        page: current.page,
      };
    },
  };
}
