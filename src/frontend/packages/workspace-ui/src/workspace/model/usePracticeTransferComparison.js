import { useCallback, useEffect, useRef, useState } from "react";
import { describePracticeTransferComparison, getPracticeTransferOrigin, practiceTransferScopeKey } from "./practiceTransferComparison";

function readFailure(failure) {
  if (failure?.status === 401 || failure?.status === 403) return "当前账号或权限无法读取原作答。恢复登录或权限后可以重新读取；不会另起生成或评阅任务。";
  if (failure?.status === 404) return "原练习或那次作答已删除，或当前不可访问。当前变式和草稿仍保留，不会自动创建替代记录。";
  return "原作答暂时读取失败，可以重新读取保存记录；不会重新出题或评阅。";
}

export function usePracticeTransferComparison({ api, seriesId, videoId, practiceSet, attempt, owner }) {
  const identity = useRef(null);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const pending = useRef(null);
  const [state, setState] = useState(null);
  const ownerKey = practiceTransferScopeKey(owner);
  if (!identity.current || identity.current.api !== api || identity.current.seriesId !== seriesId
    || identity.current.videoId !== videoId || identity.current.practiceSet !== practiceSet || identity.current.attempt !== attempt
    || identity.current.ownerKey !== ownerKey) {
    sequence.current += 1;
    identity.current = { api, seriesId, videoId, practiceSet, attempt, ownerKey,
      owner: ownerKey ? { workspace_id: owner.workspace_id, actor_id: owner.actor_id } : null };
    pending.current = null;
  }
  const scope = identity.current;
  const request = getPracticeTransferOrigin(practiceSet, attempt, scope.owner);
  const supported = typeof api?.loadPracticeSet === "function" && typeof api?.loadPracticeAttempt === "function";
  const canLoad = supported && Boolean(request) && typeof seriesId === "string" && Boolean(seriesId.trim())
    && typeof videoId === "string" && Boolean(videoId.trim());
  const current = state?.scope === scope ? state : null;
  const localComparison = describePracticeTransferComparison({ practiceSet, attempt, seriesId, videoId, owner: scope.owner });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current += 1; pending.current = null; };
  }, [scope]);

  const load = useCallback(async () => {
    if (!canLoad || !mounted.current || identity.current !== scope || pending.current?.scope === scope) return false;
    const operation = { scope, version: ++sequence.current };
    pending.current = operation;
    setState({ scope, status: "loading", comparison: localComparison, error: "" });
    const isCurrent = () => mounted.current && identity.current === scope && sequence.current === operation.version;
    try {
      // Reading the exact saved origin must never select another set or mutate drafts.
      const [originSet, originAttempt] = await Promise.all([
        api.loadPracticeSet(seriesId, videoId, request.setId),
        api.loadPracticeAttempt(seriesId, videoId, request.setId, request.attemptId),
      ]);
      if (!isCurrent()) return false;
      const comparison = describePracticeTransferComparison({ practiceSet, attempt, originSet, originAttempt, seriesId, videoId, owner: scope.owner });
      const valid = comparison?.state === "ready" || comparison?.state === "historical";
      setState({ scope, status: valid ? "ready" : "error", comparison, error: valid ? "" : comparison?.reason || "原作答关联暂无法核对，请重新读取。" });
      return valid;
    } catch (failure) {
      if (isCurrent()) setState({ scope, status: "error", comparison: localComparison, error: readFailure(failure) });
      return false;
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  }, [scope, api, seriesId, videoId, practiceSet, attempt, canLoad]);

  return { supported, canLoad, status: current?.status ?? "idle", comparison: current?.comparison ?? localComparison,
    error: current?.error ?? "", load };
}
