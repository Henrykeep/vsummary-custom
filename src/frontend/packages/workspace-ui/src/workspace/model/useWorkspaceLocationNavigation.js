import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readWorkspaceLocation, workspaceLocationKey, writeWorkspaceLocation } from "./workspaceLocation";

let navigationInstance = 0;

function sessionNamespace(namespace) {
  return `${namespace}:${globalThis.performance?.timeOrigin ?? Date.now()}:${++navigationInstance}`;
}

function historyPosition(state, navigation) {
  const value = state?.cookieWorkspaceLocation;
  const registered = typeof value?.key === "string" ? navigation.positions.get(value.key) : null;
  return value?.namespace === navigation.namespace && registered?.namespace === value.namespace && registered.index === value.index
    ? registered : null;
}

function rememberPosition(navigation, position, method) {
  for (const [key, registered] of navigation.positions) {
    if (registered.index === position.index || method === "pushState" && registered.index > position.index) navigation.positions.delete(key);
  }
  navigation.positions.set(position.key, position);
}

function historyState(position) {
  const previous = window.history.state;
  return { ...(previous !== null && typeof previous === "object" && !Array.isArray(previous) ? previous : {}), cookieWorkspaceLocation: position };
}

export function useWorkspaceLocationNavigation({ target, ready, privateReady, identity, context = identity, namespace, requestNavigation, applyLocation, onError }) {
  const live = useRef(null);
  const epoch = useRef({ identity, context, identityVersion: 0, contextVersion: 0 });
  if (epoch.current.identity !== identity) { epoch.current.identity = identity; epoch.current.identityVersion += 1; }
  if (epoch.current.context !== context) { epoch.current.context = context; epoch.current.contextVersion += 1; }
  live.current = { target, ready, privateReady, identity, context, requestNavigation, applyLocation, onError,
    identityVersion: epoch.current.identityVersion, contextVersion: epoch.current.contextVersion };
  const history = useRef(null);
  if (!history.current) history.current = { initialized: false, cursor: null, sequence: 0, pending: null, flow: null,
    waiting: null, identity, baseNamespace: namespace, namespace: sessionNamespace(namespace), positions: new Map(), mounted: false };
  const [settled, setSettled] = useState(0);
  const apply = useRef(null);

  function captureGuard() {
    const current = live.current;
    return { identity: current.identity, context: current.context, identityVersion: current.identityVersion,
      contextVersion: current.contextVersion, namespace: history.current.namespace };
  }

  function matchesGuard(guard) {
    const current = live.current;
    return history.current.mounted
      && current.identity === guard.identity && current.context === guard.context
      && current.identityVersion === guard.identityVersion && current.contextVersion === guard.contextVersion
      && history.current.namespace === guard.namespace;
  }

  apply.current = (request, { discardConfirmed = false } = {}) => {
    const current = live.current;
    const guard = request.guard ?? captureGuard();
    const needsOwner = request.target?.practiceEntry || request.target?.kind === "issues" || request.target?.kind === "evidence";
    if (!current.ready || needsOwner && !current.privateReady) {
      history.current.waiting = { ...request, guard };
      return false;
    }
    const execute = () => {
      if (!matchesGuard(guard)) {
        if (history.current.mounted) live.current.onError("账号、接口或学习位置已切换，旧学习链接没有打开；请重新确认当前记录。");
        return false;
      }
      history.current.pending = { key: workspaceLocationKey(request.target), position: request.position, url: request.url, mode: request.mode };
      const result = live.current.applyLocation(request.target);
      if (result === false) history.current.pending = null;
      return result;
    };
    return current.requestNavigation(execute, { discardConfirmed, expectedContext: guard.context, commitOnly: request.mode === "pop" });
  };

  useLayoutEffect(() => {
    const state = history.current;
    state.mounted = true;
    return () => { state.mounted = false; };
  }, [namespace]);

  useEffect(() => {
    const state = history.current;
    if (state.baseNamespace !== namespace) {
      Object.assign(state, { initialized: false, cursor: null, sequence: 0, pending: null, flow: null, waiting: null,
        identity, baseNamespace: namespace, namespace: sessionNamespace(namespace), positions: new Map() });
    }
    if (state.identity !== identity) {
      state.identity = identity;
      state.pending = null;
      if (state.initialized) state.waiting = null;
    }
    if (!ready) return;
    if (!state.initialized) {
      try {
        const requested = readWorkspaceLocation(window.location.href);
        if (requested && (requested.practiceEntry || requested.kind === "issues" || requested.kind === "evidence") && !privateReady) return;
        state.initialized = true;
        if (requested) {
          apply.current({ target: requested, position: null, url: window.location.href, mode: "initial" });
          return;
        }
      } catch (failure) {
        state.initialized = true;
        onError(failure.message);
        return;
      }
    }
    if (state.waiting) {
      const requested = state.waiting;
      if (!matchesGuard(requested.guard)) { state.waiting = null; return; }
      if ((requested.target.practiceEntry || requested.target.kind === "issues" || requested.target.kind === "evidence") && !privateReady) return;
      state.waiting = null;
      apply.current(requested);
      return;
    }
    if (state.flow || state.pending && state.pending.key !== workspaceLocationKey(target)) return;
    const pending = state.pending;
    state.pending = null;
    if (pending?.mode === "pop" && pending.position) {
      state.cursor = { ...pending.position, url: pending.url, targetKey: pending.key };
      return;
    }
    const targetKey = workspaceLocationKey(target);
    if (state.cursor?.targetKey === targetKey) return;
    let url;
    try { url = writeWorkspaceLocation(pending?.url ?? window.location.href, target); }
    catch (failure) { onError(failure.message); return; }
    const method = !state.cursor || pending?.mode === "initial" ? "replaceState" : "pushState";
    const position = { namespace: state.namespace, index: state.cursor ? state.cursor.index + (method === "pushState" ? 1 : 0) : 0,
      key: `${state.namespace}:${++state.sequence}` };
    window.history[method](historyState(position), "", url);
    rememberPosition(state, position, method);
    state.cursor = { ...position, url: url.href, targetKey };
  }, [target, ready, privateReady, identity, namespace, onError, settled]);

  useEffect(() => {
    function restoreInPlace() {
      const state = history.current;
      if (!state.cursor) return;
      state.namespace = sessionNamespace(namespace);
      state.sequence = 1;
      state.positions.clear();
      const position = { namespace: state.namespace, index: 0, key: `${state.namespace}:1` };
      window.history.replaceState(historyState(position), "", state.cursor.url);
      rememberPosition(state, position, "replaceState");
      state.cursor = { ...state.cursor, ...position };
    }

    function restoreOrigin(previous, destination) {
      const state = history.current;
      if (destination && destination.namespace === previous.namespace && destination.index !== previous.index) {
        state.flow = { mode: "invalid-restoring", previous };
        window.history.go(previous.index - destination.index);
      } else restoreInPlace();
    }

    const navigate = event => {
      const state = history.current;
      const position = historyPosition(event.state, state);
      const url = window.location.href;
      const flow = state.flow;
      if (flow?.mode === "invalid-restoring" && position?.key === flow.previous.key) {
        state.flow = null;
        setSettled(value => value + 1);
        return;
      }
      if (flow?.mode === "restoring" && position?.key === flow.previous.key) {
        state.flow = null;
        if (!matchesGuard(flow.guard)) { setSettled(value => value + 1); return; }
        live.current.requestNavigation((authorization = {}) => {
          if (!matchesGuard(flow.guard) || state.cursor?.key !== flow.previous.key) return false;
          state.flow = { ...flow, mode: "accepting", discardConfirmed: authorization.discardConfirmed === true };
          window.history.go(flow.destination.index - flow.previous.index);
          return true;
        }, { expectedContext: flow.guard.context });
        return;
      }
      if (flow?.mode === "accepting" && position?.key === flow.destination.key) {
        state.flow = null;
        if (!matchesGuard(flow.guard)) {
          restoreOrigin(flow.previous, position);
          live.current.onError("账号、接口或学习位置已切换，原导航没有执行；请重新打开本人记录。");
          return;
        }
        // Recheck live pending saves after history.go; a prior discard cannot authorize a new write.
        const result = apply.current({ target: flow.target, position, url, mode: "pop", guard: flow.guard }, { discardConfirmed: flow.discardConfirmed });
        if (result === false) restoreOrigin(flow.previous, position);
        return;
      }
      if (flow) {
        state.flow = null;
        if (state.cursor) restoreOrigin(state.cursor, position);
        live.current.onError("连续切换打断了原来的导航，已恢复当前学习位置；请重新选择要打开的记录。");
        return;
      }
      let requested;
      try { requested = readWorkspaceLocation(url) ?? { kind: "library" }; }
      catch (failure) {
        live.current.onError(failure.message);
        if (state.cursor) restoreOrigin(state.cursor, position);
        return;
      }
      if (position && state.cursor && position.key !== state.cursor.key) {
        state.flow = { mode: "restoring", previous: state.cursor, destination: position, target: requested,
          guard: captureGuard() };
        // A pop moves the address first; restore it before asking whether the editor may leave.
        window.history.go(state.cursor.index - position.index);
        return;
      }
      if (state.cursor?.url === url && position?.key === state.cursor.key) return;
      if (state.cursor) restoreInPlace();
      apply.current({ target: requested, position, url, mode: "initial" });
    };
    window.addEventListener("popstate", navigate);
    return () => window.removeEventListener("popstate", navigate);
  }, [namespace]);
}
