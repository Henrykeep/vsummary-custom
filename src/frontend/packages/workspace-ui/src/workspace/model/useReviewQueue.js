import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readerScopeKey } from "./readerPreferencesApi";
import { normalizeReviewQueue, normalizeReviewRemoval, normalizeReviewSchedule, reviewPurpose } from "./reviewApi";

const DEFAULT_FILTERS = { view: "queue", due: "all", series_id: "", offset: 0 };
function empty(binding) {
  return { binding, items: [], courses: [], total: 0, has_more: false, filters: binding.defaultFilters,
    loading: false, error: "", notice: "", pending: [], conflicts: {}, uncertain: {}, resetDraftRevision: {},
    scopeConfirmed: false, scopeBlocked: false, undo: null, focusRequest: null };
}

function sameScheduleIdentity(item, saved) {
  return Boolean(item && saved && item.set_id === saved.set_id && item.question_id === saved.question_id
    && item.queued && item.id === saved.id);
}

function savedSchedule(item, scope) {
  return { scope, id: item.id, set_id: item.set_id, question_id: item.question_id, version: item.version, due_at: item.due_at,
    ...(item.purpose === undefined ? {} : { purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
      source_version: item.schedule_source_version, schedule_active: item.schedule_active }) };
}

export function useReviewQueue({ api, scope, pageSize = 20, initialFilters = DEFAULT_FILTERS }) {
  const scopeKey = readerScopeKey(scope);
  const initialFilterKey = JSON.stringify({ ...DEFAULT_FILTERS, ...initialFilters });
  const binding = useMemo(() => ({ api, scopeKey, scope: scopeKey
    ? { workspace_id: scope.workspace_id, actor_id: scope.actor_id } : null,
    defaultFilters: JSON.parse(initialFilterKey) }), [api, scopeKey, initialFilterKey]);
  const [state, setState] = useState(() => empty(binding));
  const snapshot = useRef(state);
  const identity = useRef(binding);
  const sequence = useRef(0);
  const mutations = useRef(new Set());
  const acknowledged = useRef(new Map());
  const navigation = useRef(null);
  const focusRevision = useRef(0);
  const mounted = useRef(true);
  identity.current = binding;
  const available = typeof api?.loadReviewQueue === "function";
  const live = useCallback(() => mounted.current && identity.current === binding, [binding]);
  const commit = useCallback((update) => {
    if (!live()) return;
    const previous = snapshot.current.binding === binding ? snapshot.current : empty(binding);
    const next = typeof update === "function" ? update(previous) : update;
    snapshot.current = next;
    setState(next);
  }, [binding, live]);

  const clearScope = useCallback(() => {
    sequence.current += 1;
    mutations.current = new Set();
    acknowledged.current = new Map();
    navigation.current = null;
    commit({ ...empty(binding), scopeBlocked: true,
      error: "账号已变化，已隐藏上一账号的记录。请重新确认账号后再查看。" });
  }, [binding, commit]);

  const refresh = useCallback(async () => {
    if (!live() || !available || !binding.scope) return false;
    const version = ++sequence.current;
    const requestedFilters = snapshot.current.binding === binding ? snapshot.current.filters : binding.defaultFilters;
    commit((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const response = normalizeReviewQueue(await api.loadReviewQueue({ ...requestedFilters, limit: pageSize }), binding.scope, requestedFilters);
      if (!live() || version !== sequence.current || requestedFilters !== snapshot.current.filters) return false;
      if (response.items.some((item) => item.queued && (item.version < (acknowledged.current.get(item.id) ?? 0)
        || sameScheduleIdentity(item, snapshot.current.conflicts[item.key]?.current)
          && item.version < snapshot.current.conflicts[item.key].current.version))) {
        throw new Error("读取结果尚未更新，已保留刚保存的安排。请稍后重新读取。");
      }
      const nextNavigation = navigation.current?.filters === requestedFilters ? navigation.current : null;
      navigation.current = null;
      commit((previous) => {
        const conflicts = { ...previous.conflicts };
        for (const item of response.items) {
          const conflict = conflicts[item.key];
          if (item.queued && sameScheduleIdentity(item, conflict?.current) && item.version >= conflict.current.version) {
            conflicts[item.key] = { ...conflict, current: savedSchedule(item, binding.scope) };
          }
        }
        return { ...previous, ...response, conflicts, loading: false, scopeConfirmed: true, scopeBlocked: false,
          uncertain: {}, notice: Object.keys(previous.uncertain).length ? "已读到当前安排，没有重复保存。上次未确认的改期不能撤销。" : previous.notice,
          focusRequest: nextNavigation && response.items[0] ? { key: response.items[0].key, revision: ++focusRevision.current } : previous.focusRequest };
      });
      if (requestedFilters.offset > 0 && requestedFilters.offset >= response.total) {
        commit((previous) => ({ ...previous, filters: { ...previous.filters,
          offset: Math.max(0, Math.floor(Math.max(0, response.total - 1) / pageSize) * pageSize) } }));
      }
      return true;
    } catch (failure) {
      if (!live() || version !== sequence.current) return false;
      if (failure.code === "review_scope_changed") clearScope();
      else commit((previous) => ({ ...previous, loading: false, error: failure.message || "复习队列暂时无法读取；已显示的安排仍保留。" }));
      return false;
    }
  }, [api, available, binding, clearScope, commit, live, pageSize]);

  useEffect(() => {
    mounted.current = true;
    mutations.current = new Set();
    acknowledged.current = new Map();
    navigation.current = null;
    commit(empty(binding));
    return () => { mounted.current = false; sequence.current += 1; navigation.current = null; };
  }, [binding, commit]);
  const displayed = state.binding === binding ? state : empty(binding);
  const filterKey = JSON.stringify(displayed.filters);
  useEffect(() => { void refresh(); }, [refresh, filterKey]);

  const changeFilters = useCallback((change, nextNavigation = false) => {
    if (!live()) return;
    sequence.current += 1;
    const filters = { ...snapshot.current.filters, offset: 0, ...change };
    navigation.current = nextNavigation ? { binding, filters } : null;
    commit((previous) => ({ ...previous, filters, focusRequest: null, notice: "" }));
  }, [binding, commit, live]);

  const patchItem = useCallback((item, receipt) => {
    acknowledged.current.set(receipt.id, receipt.version);
    const { source_version: scheduleSourceVersion, ...changes } = receipt;
    commit((previous) => ({ ...previous, items: previous.items.map((entry) => entry.key === item.key
      ? { ...entry, ...changes, ...(scheduleSourceVersion === undefined ? {} : { schedule_source_version: scheduleSourceVersion }),
        queued: true, is_due: new Date(receipt.due_at).getTime() <= Date.now()
          && (receipt.schedule_active ?? entry.assessment_status === "weak") } : entry) }));
  }, [commit]);

  const mutate = useCallback(async (item, type, dueAt, reapply = false) => {
    const current = snapshot.current;
    if (!live() || current.binding !== binding || !current.scopeConfirmed || current.scopeBlocked
      || current.loading || mutations.current.has(item.key) || current.uncertain[item.key] || current.conflicts[item.key] && !reapply) return false;
    const activeMutations = mutations.current;
    activeMutations.add(item.key);
    sequence.current += 1;
    const expected = { expected_workspace_id: binding.scope.workspace_id, expected_actor_id: binding.scope.actor_id };
    const retention = type === "retain";
    const rebinding = retention || type === "remediate";
    const purpose = retention ? "retention" : "remediation";
    if (rebinding && ((retention ? item.retention_eligible !== true || item.assessment_status !== "consolidated" : item.assessment_status !== "weak")
      || typeof item.attempt_id !== "string" || !item.attempt_id
      || !Number.isSafeInteger(item.source_version) || item.source_version < 1)) {
      activeMutations.delete(item.key);
      commit((previous) => ({ ...previous, error: "请先重新读取并核对最新反馈，再安排练习。不会自动采用待复核或旧作答。" }));
      return false;
    }
    const baseline = item.purpose === undefined && !rebinding ? null : {
      purpose: rebinding ? purpose : type === "add" ? "remediation" : reviewPurpose(item),
      origin_attempt_id: rebinding || type === "add" ? item.attempt_id : item.origin_attempt_id,
      source_version: rebinding || type === "add" ? item.source_version : item.schedule_source_version,
    };
    commit((previous) => ({ ...previous, pending: [...activeMutations], error: "", notice: "", undo: null }));
    try {
      const response = type === "add" ? await api.addReviewItem({ set_id: item.set_id, question_id: item.question_id,
        attempt_id: item.attempt_id, ...expected }) : type === "remove" ? await api.removeReviewItem(item.id, item.version, binding.scope)
        : rebinding && !item.queued ? await api.addReviewItem({ set_id: item.set_id, question_id: item.question_id,
          purpose, attempt_id: item.attempt_id, due_at: dueAt, ...expected })
          : await api.scheduleReviewItem(item.id, { due_at: dueAt, expected_version: item.version, ...expected,
            ...(rebinding ? { purpose, attempt_id: item.attempt_id } : {}) });
      if (!live() || mutations.current !== activeMutations) return false;
      const receipt = type === "remove" ? normalizeReviewRemoval(response, item, binding.scope)
        : normalizeReviewSchedule(response, item, binding.scope, baseline);
      if (type === "schedule" || type === "undo" || rebinding && item.queued) {
        if (receipt.version !== item.version + 1 || new Date(receipt.due_at).getTime() !== new Date(dueAt).getTime()) {
          throw new Error("保存结果与这次操作不一致，请重新读取核对；不会自动重复保存。");
        }
      }
      if (type === "remove") {
        commit((previous) => ({ ...previous, items: previous.items.filter((entry) => entry.id !== item.id),
          total: Math.max(0, previous.total - 1) }));
      } else patchItem(item, receipt);
      commit((previous) => {
        const conflicts = { ...previous.conflicts };
        delete conflicts[item.key];
        return { ...previous, conflicts, undo: type === "schedule" ? { item: { ...item, ...receipt,
          source_version: item.source_version, schedule_source_version: receipt.source_version ?? item.schedule_source_version },
          previousDueAt: item.due_at, confirmedDueAt: receipt.due_at } : null,
          notice: type === "undo" ? "已恢复原来的时间，作答和学习状态未改变。"
            : type === "schedule" ? "时间已更新，可撤销这次改期。" : type === "remove" ? "已移出复习安排，原作答仍保留。移出后不能撤销。"
              : retention ? receipt.schedule_active ? "已安排下次练习，原作答仍保留。可继续改期或移出安排。"
                : "已找到这次作答原有的安排，但提醒已暂停。请先查看最新反馈；没有改用其他作答，也没有标记学会。"
                : type === "remediate" ? "已按这次反馈安排巩固练习，原作答仍保留。可继续改期或移出安排。" : "已确认加入复习队列。" };
      });
      await refresh();
      return true;
    } catch (failure) {
      if (!live() || mutations.current !== activeMutations) return false;
      if (failure.code === "review_scope_changed") clearScope();
      else if (failure.code === "review_version_conflict") {
        try {
          const currentReceipt = normalizeReviewSchedule(failure.detail?.current, item, binding.scope);
          commit((previous) => ({ ...previous, undo: null, conflicts: { ...previous.conflicts,
            [item.key]: { current: currentReceipt, operation: type, proposedDueAt: dueAt,
              candidate: !item.queued && (type === "add" || rebinding)
                ? previous.items.find(entry => entry.key === item.key && !entry.queued && entry.id == null
                  && entry.set_id === item.set_id && entry.question_id === item.question_id
                  && entry.attempt_id === item.attempt_id && entry.source_version === item.source_version) ?? null : null,
              proposedAttemptId: rebinding ? item.attempt_id : null,
              proposedSourceVersion: rebinding ? item.source_version : null,
              message: failure.message || "另一窗口已修改安排，请先比较。" } },
            error: "" }));
        } catch (invalid) {
          if (invalid.code === "review_scope_changed") clearScope();
          else commit((previous) => ({ ...previous, undo: null, error: "当前安排无法确认，请重新读取后检查；原输入仍保留。" }));
        }
      } else {
        const uncertain = !Number.isInteger(failure.status) || failure.status >= 500;
        commit((previous) => ({ ...previous, undo: null, error: failure.message || "复习安排尚未确认，请重新读取后检查。",
          uncertain: uncertain ? { ...previous.uncertain, [item.key]: { operation: type, proposedDueAt: dueAt } } : previous.uncertain,
          notice: uncertain ? "保存结果未确认。请重新读取核对；不会自动重复保存，也不能撤销这次未确认操作。" : "没有覆盖当前安排。请重新读取后再操作。" }));
      }
      return false;
    } finally {
      activeMutations.delete(item.key);
      if (live() && mutations.current === activeMutations) commit((previous) => ({ ...previous, pending: [...activeMutations] }));
    }
  }, [api, binding, clearScope, commit, live, patchItem, refresh]);

  const useCurrent = useCallback((item) => {
    const current = snapshot.current;
    const conflict = current.conflicts[item.key];
    if (!live() || current.binding !== binding || current.loading || current.scopeBlocked || !current.scopeConfirmed
      || current.uncertain[item.key] || mutations.current.has(item.key) || !conflict) return false;
    const latest = current.items.find(entry => entry.key === item.key && entry.set_id === item.set_id && entry.question_id === item.question_id);
    const initialCandidate = latest && latest === conflict.candidate && !latest.queued && latest.id == null
      && latest.set_id === conflict.current.set_id && latest.question_id === conflict.current.question_id;
    if ((!sameScheduleIdentity(latest, conflict.current) && !initialCandidate) || item.id && latest.id !== item.id) {
      commit(previous => ({ ...previous, notice: "这条复习安排已变更或移出当前列表。请重新打开复习安排后比较，原输入仍保留。" }));
      return false;
    }
    const saved = latest.queued && latest.version >= conflict.current.version ? savedSchedule(latest, binding.scope) : conflict.current;
    patchItem(latest, saved);
    commit((previous) => {
      const conflicts = { ...previous.conflicts };
      delete conflicts[item.key];
      return { ...previous, conflicts, resetDraftRevision: { ...previous.resetDraftRevision,
        [item.key]: (previous.resetDraftRevision[item.key] ?? 0) + 1 }, notice: "已恢复为保存的安排，没有提交修改。" };
    });
    return true;
  }, [binding, commit, live, patchItem]);

  const nextQuestion = useCallback((item) => {
    const current = snapshot.current;
    if (!live() || current.binding !== binding || current.loading || current.scopeBlocked || !current.scopeConfirmed) return false;
    const position = current.items.findIndex((entry) => entry.key === item.key);
    if (position < 0) return false;
    if (current.items[position + 1]) {
      commit((previous) => ({ ...previous, focusRequest: { key: current.items[position + 1].key, revision: ++focusRevision.current },
        notice: "已定位下一题。跳转不表示已掌握，也没有提交作答或调用 AI。" }));
      return true;
    }
    if (current.has_more) {
      changeFilters({ offset: current.filters.offset + pageSize }, true);
      return true;
    }
    commit((previous) => ({ ...previous, notice: "已到当前筛选的最后一题；没有改变学习记录。" }));
    return false;
  }, [binding, changeFilters, commit, live, pageSize]);

  const reapplyBaseline = useCallback((item, dueAt, type) => {
    const conflict = snapshot.current.conflicts[item.key];
    const current = conflict?.current;
    if (conflict?.proposedAttemptId && conflict.proposedAttemptId !== item.attempt_id
      || conflict?.proposedSourceVersion && conflict.proposedSourceVersion !== item.source_version) {
      commit((previous) => ({ ...previous, notice: "作答或课程内容已更新，不会自动改用其他作答。先保留已保存的安排，再查看新反馈并确认是否重新安排。" }));
      return Promise.resolve(false);
    }
    return mutate(current ? { ...item, ...current, source_version: item.source_version,
      schedule_source_version: current.source_version, attempt_id: conflict?.proposedAttemptId ?? item.attempt_id } : item, type, dueAt, true);
  }, [commit, mutate]);

  return { ...displayed, available, scope: binding.scope, refresh, changeFilters, nextQuestion, useCurrent,
    add: (item) => mutate(item, "add"), schedule: (item, dueAt) => mutate(item, "schedule", dueAt),
    retain: (item, dueAt) => mutate(item, "retain", dueAt),
    remediate: (item, dueAt) => mutate(item, "remediate", dueAt),
    reapplyRetention: (item, dueAt) => reapplyBaseline(item, dueAt, "retain"),
    reapplyRemediation: (item, dueAt) => reapplyBaseline(item, dueAt, "remediate"),
    reapply: (item, dueAt) => {
      const current = snapshot.current.conflicts[item.key]?.current;
      return mutate(current ? { ...item, ...current, source_version: item.source_version,
        schedule_source_version: current.source_version ?? item.schedule_source_version } : item, "schedule", dueAt, true);
    },
    remove: (item) => mutate(item, "remove"), undoLastSchedule: () => {
      const undo = snapshot.current.undo;
      return undo ? mutate(undo.item, "undo", undo.previousDueAt) : Promise.resolve(false);
    },
    previousPage: () => changeFilters({ offset: Math.max(0, displayed.filters.offset - pageSize) }),
    nextPage: () => changeFilters({ offset: displayed.filters.offset + pageSize }) };
}
