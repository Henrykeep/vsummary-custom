import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildShareableWorkspaceLocation, readWorkspaceLocation, normalizeStrictPracticeEntry, workspaceLocationKey, writeWorkspaceLocation } from "@workspace/workspace/model/workspaceLocation";
import { useWorkspaceLocationNavigation } from "@workspace/workspace/model/useWorkspaceLocationNavigation";

const owner = { workspace_id: "workspace", actor_id: "actor" };
const identifiers = {
  set: "00000000-0000-4000-8000-000000000001",
  question: "00000000-0000-4000-8000-000000000002",
  attempt: "00000000-0000-4000-8000-000000000003",
  issue: "00000000-0000-4000-8000-000000000004",
};
const first = { kind: "content", seriesId: "course-a", videoId: "lesson-a", toolId: "overview" };
const second = { kind: "content", seriesId: "course-b", videoId: "lesson-b", toolId: "notes" };
const strict = { kind: "content", seriesId: "course-b", videoId: "lesson-b", toolId: "practice", practiceEntry: {
  strict: true, scope: owner, seriesId: "course-b", videoId: "lesson-b", setId: identifiers.set,
  questionId: identifiers.question, attemptId: null, sourceVersion: 7, issueId: identifiers.issue, mode: "history",
} };

function pop(position, target, { address } = {}) {
  const url = address ?? writeWorkspaceLocation(window.location.href, target).href;
  act(() => {
    window.history.replaceState(position ? { cookieWorkspaceLocation: position } : null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  });
}

function navigation(options = {}, renderOptions = {}) {
  const identity = {};
  const context = {};
  const applyLocation = vi.fn(() => true);
  const requestNavigation = vi.fn(action => action() !== false);
  const onError = vi.fn();
  const initial = { target: first, ready: true, privateReady: true, identity, context, namespace: "location-tests",
    applyLocation, requestNavigation, onError, ...options };
  const hook = renderHook(props => useWorkspaceLocationNavigation(props), { initialProps: initial, ...renderOptions });
  return { ...hook, props: initial, applyLocation, requestNavigation, onError,
    update: update => hook.rerender({ ...initial, ...update }) };
}

function twoEntries(options = {}) {
  const hook = navigation(options);
  const origin = window.history.state.cookieWorkspaceLocation;
  hook.update({ target: second });
  const current = window.history.state.cookieWorkspaceLocation;
  return { ...hook, origin, current };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.spyOn(window.history, "go").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("single learning URL contract", () => {
  it("keeps legacy course and lesson links and validates their tool scope", () => {
    expect(readWorkspaceLocation("/?series=course-a&video=lesson-a")).toEqual(first);
    expect(readWorkspaceLocation("/?series=course-a")).toEqual({ kind: "content", seriesId: "course-a", videoId: null, toolId: "series-overview" });
    expect(readWorkspaceLocation("/?unrelated=keep")).toBeNull();
    expect(() => readWorkspaceLocation("/?series=course-a&tool=notes")).toThrow();
    expect(() => readWorkspaceLocation("/?video=lesson-a")).toThrow();
  });

  it.each([null, identifiers.attempt])("round-trips an exact historical attempt %s without private text", attemptId => {
    const target = { ...strict, practiceEntry: { ...strict.practiceEntry, attemptId, reason: "私有理由", answers: { private: true } } };
    const url = writeWorkspaceLocation("/?unrelated=keep", target);
    expect(url.searchParams.get("unrelated")).toBe("keep");
    expect(url.href).not.toMatch(/actor|workspace|reason|answers|私有/);
    const parsed = readWorkspaceLocation(url);
    expect(parsed.practiceEntry).toEqual({ ...strict.practiceEntry, scope: undefined, attemptId });
    expect(normalizeStrictPracticeEntry(parsed.practiceEntry, owner, { requireScope: false })).toEqual({ ...strict.practiceEntry, attemptId });
  });

  it.each(["practice_set", "practice_question", "practice_attempt", "practice_source", "practice_issue", "practice_mode"])
    ("rejects a missing %s instead of opening a replacement lesson", field => {
      const url = writeWorkspaceLocation("/", strict);
      url.searchParams.delete(field);
      expect(() => readWorkspaceLocation(url)).toThrow();
    });

  it.each(["series", "video", "tool", "view", "practice_set", "practice_question", "practice_attempt", "practice_source", "practice_issue", "practice_mode"])
    ("rejects duplicate %s", field => {
      const url = writeWorkspaceLocation("/", strict);
      url.searchParams.append(field, url.searchParams.get(field) ?? "library");
      expect(() => readWorkspaceLocation(url)).toThrow();
    });

  it.each(["0", "01", "-1", "1.5", "9007199254740992"])("rejects source version %s", value => {
    const url = writeWorkspaceLocation("/", strict);
    url.searchParams.set("practice_source", value);
    expect(() => readWorkspaceLocation(url)).toThrow();
  });

  it("requires explicit null attempts and the authoritative owner in strict entries", () => {
    const { attemptId, ...incomplete } = strict.practiceEntry;
    expect(() => normalizeStrictPracticeEntry(incomplete, owner)).toThrow();
    expect(() => normalizeStrictPracticeEntry(strict.practiceEntry, { ...owner, actor_id: "other" })).toThrow();
    expect(() => normalizeStrictPracticeEntry(strict.practiceEntry, null)).toThrow();
    expect(() => writeWorkspaceLocation("/", { ...strict, videoId: "replacement" })).toThrow();
  });

  it("uses only identifiers for location equality and replaces old location fields", () => {
    expect(workspaceLocationKey(strict)).toBe(workspaceLocationKey({ ...strict, practiceEntry: { ...strict.practiceEntry, revision: 19 } }));
    expect(workspaceLocationKey(strict)).not.toBe(workspaceLocationKey({ ...strict, practiceEntry: { ...strict.practiceEntry, attemptId: identifiers.attempt } }));
    const url = writeWorkspaceLocation(writeWorkspaceLocation("/?unrelated=keep", strict), { kind: "issues" });
    expect(readWorkspaceLocation(url)).toEqual({ kind: "issues" });
    expect([...url.searchParams.keys()]).toEqual(["unrelated", "view"]);
  });

  it("round-trips shareable note and practice_record links and rejects invalid scope or mixing", () => {
    const noteTarget = { kind: "content", seriesId: "course-a", videoId: "lesson-a", toolId: "notes", noteId: "note-42" };
    const noteHref = buildShareableWorkspaceLocation("http://localhost/?unrelated=keep", noteTarget);
    expect(readWorkspaceLocation(noteHref)).toEqual(noteTarget);
    expect(new URL(noteHref).searchParams.get("unrelated")).toBe("keep");
    expect(workspaceLocationKey(noteTarget)).not.toBe(workspaceLocationKey({ ...noteTarget, noteId: "note-43" }));
    expect(workspaceLocationKey(noteTarget)).not.toBe(workspaceLocationKey({ kind: "content", seriesId: "course-a", videoId: "lesson-a", toolId: "notes" }));

    const practiceRecordTarget = { kind: "content", seriesId: "course-a", videoId: "lesson-a", toolId: "practice", practiceRecordId: identifiers.set };
    const practiceHref = buildShareableWorkspaceLocation(noteHref, practiceRecordTarget);
    expect(readWorkspaceLocation(practiceHref)).toEqual(practiceRecordTarget);
    expect(new URL(practiceHref).searchParams.has("note")).toBe(false);
    expect(workspaceLocationKey(practiceRecordTarget)).not.toBe(workspaceLocationKey({ kind: "content", seriesId: "course-a", videoId: "lesson-a", toolId: "practice" }));

    expect(() => readWorkspaceLocation("/?series=course-a&video=lesson-a&tool=overview&note=note-42")).toThrow();
    expect(() => readWorkspaceLocation("/?series=course-a&tool=notes&note=note-42")).toThrow();
    expect(() => readWorkspaceLocation("/?series=course-a&video=lesson-a&tool=notes&note=")).toThrow();
    expect(() => readWorkspaceLocation("/?series=course-a&video=lesson-a&tool=notes&note=has%20space")).toThrow();
    expect(() => readWorkspaceLocation(`/?series=course-a&video=lesson-a&tool=notes&note=a&note=b`)).toThrow();
    expect(() => readWorkspaceLocation(`/?series=course-a&video=lesson-a&tool=notes&note=n1&practice_record=${identifiers.set}`)).toThrow();
    expect(() => readWorkspaceLocation(`/?series=course-a&video=lesson-a&tool=overview&practice_record=${identifiers.set}`)).toThrow();
    expect(() => readWorkspaceLocation("/?series=course-a&video=lesson-a&tool=practice&practice_record=not-a-uuid")).toThrow();
    expect(() => readWorkspaceLocation(`/?series=course-a&video=lesson-a&tool=practice&practice_record=${identifiers.set}&practice_record=${identifiers.set}`)).toThrow();
    const mixedStrict = writeWorkspaceLocation("/", strict);
    mixedStrict.searchParams.set("practice_record", identifiers.set);
    expect(() => readWorkspaceLocation(mixedStrict)).toThrow();
    expect(() => readWorkspaceLocation(`/?view=library&note=note-42`)).toThrow();
    expect(() => readWorkspaceLocation(`/?view=practice-issues&practice_record=${identifiers.set}`)).toThrow();
  });
});

describe("browser navigation transaction", () => {
  it("initializes the current entry and commits a location once", () => {
    const replace = vi.spyOn(window.history, "replaceState");
    const push = vi.spyOn(window.history, "pushState");
    const hook = navigation();
    expect(replace).toHaveBeenCalledTimes(1);
    hook.update({ target: first });
    expect(replace).toHaveBeenCalledTimes(1);
    hook.update({ target: second });
    expect(push).toHaveBeenCalledTimes(1);
    expect(hook.applyLocation).not.toHaveBeenCalled();
  });

  it("waits for the real owner before consuming a private initial URL", () => {
    window.history.replaceState(null, "", writeWorkspaceLocation("/", strict));
    const hook = navigation({ privateReady: false });
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(window.history.state).toBeNull();
    hook.update({ privateReady: true });
    expect(hook.applyLocation).toHaveBeenCalledTimes(1);
    expect(hook.applyLocation.mock.calls[0][0]).toMatchObject({ practiceEntry: { attemptId: null, sourceVersion: 7 } });
    hook.update({ target: strict, privateReady: true });
    expect(window.history.state.cookieWorkspaceLocation.index).toBe(0);
    hook.update({ target: strict, privateReady: true });
    expect(hook.applyLocation).toHaveBeenCalledTimes(1);
  });

  it("does not consume a link before the library is available", () => {
    window.history.replaceState(null, "", "/?series=course-b&video=lesson-b&tool=notes");
    const hook = navigation({ ready: false });
    expect(hook.applyLocation).not.toHaveBeenCalled();
    hook.update({ ready: true });
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("restores the origin before confirmation, then applies the accepted pop exactly once", () => {
    const hook = twoEntries();
    pop(hook.origin, first);
    expect(window.history.go).toHaveBeenLastCalledWith(1);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    pop(hook.current, second);
    expect(window.history.go).toHaveBeenLastCalledWith(-1);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    pop(hook.origin, first);
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(first);
    hook.update({ target: first });
    expect(window.history.state.cookieWorkspaceLocation.key).toBe(hook.origin.key);
  });

  it("consumes an invalid restoration event without reapplying the current private entry", () => {
    const hook = twoEntries();
    const invalidUrl = "/?series=course-a&video=lesson-a&tool=practice&practice_source=1";
    pop(hook.origin, first, { address: invalidUrl });
    expect(hook.onError).toHaveBeenCalledTimes(1);
    expect(window.history.go).toHaveBeenLastCalledWith(1);
    pop(hook.current, second);
    expect(hook.requestNavigation).not.toHaveBeenCalled();
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(window.history.go).toHaveBeenCalledTimes(1);
  });

  it("rechecks pending saves at the actual pop commit after a dirty discard was accepted", () => {
    let pending = false;
    let confirm = null;
    const requestNavigation = vi.fn((action, options) => {
      if (pending) return false;
      if (!options?.discardConfirmed) { confirm = action; return false; }
      return action() !== false;
    });
    const hook = twoEntries({ requestNavigation });
    pop(hook.origin, first);
    pop(hook.current, second);
    expect(confirm).toBeTypeOf("function");
    act(() => confirm({ discardConfirmed: true }));
    pending = true;
    pop(hook.origin, first);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(requestNavigation).toHaveBeenCalledTimes(2);
    expect(window.history.go).toHaveBeenLastCalledWith(1);
    pop(hook.current, second);
    expect(hook.applyLocation).not.toHaveBeenCalled();
  });

  it("does not use a captured confirmation after identity A-to-B-to-A", () => {
    let confirm = null;
    const identityA = {};
    const requestNavigation = vi.fn(action => { confirm = action; return false; });
    const hook = twoEntries({ identity: identityA, requestNavigation });
    pop(hook.origin, first);
    pop(hook.current, second);
    hook.update({ target: second, identity: {} });
    hook.update({ target: second, identity: identityA });
    act(() => confirm());
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(window.history.go).toHaveBeenCalledTimes(1);
  });

  it("rejects a context replacement across the asynchronous history boundary", () => {
    const hook = twoEntries();
    pop(hook.origin, first);
    pop(hook.current, second);
    hook.update({ target: second, context: {} });
    pop(hook.origin, first);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(window.history.go).toHaveBeenLastCalledWith(1);
  });

  it("does not retain private location consumption when the target cannot be opened", () => {
    const applyLocation = vi.fn(() => false);
    window.history.replaceState(null, "", writeWorkspaceLocation("/", strict));
    const hook = navigation({ applyLocation });
    expect(applyLocation).toHaveBeenCalledTimes(1);
    hook.update({ target: second });
    expect(readWorkspaceLocation(window.location.href)).toEqual(second);
    expect(window.history.state.cookieWorkspaceLocation).toBeTruthy();
  });

  it.each(["foreign-namespace", "unknown-key", "wrong-index"])("does not guess a history distance from an unregistered %s", failure => {
    let confirm = null;
    const requestNavigation = vi.fn(action => { confirm = action; return false; });
    const hook = twoEntries({ requestNavigation });
    const invalid = failure === "foreign-namespace" ? { ...hook.origin, namespace: "another-mount" }
      : failure === "unknown-key" ? { ...hook.origin, key: "unregistered-key", index: 1000000 }
      : { ...hook.origin, index: 1000000 };
    pop(invalid, first);
    expect(window.history.go).not.toHaveBeenCalled();
    expect(readWorkspaceLocation(window.location.href)).toEqual(second);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(confirm).toBeTypeOf("function");
    act(() => confirm({ discardConfirmed: true }));
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(first);
    hook.update({ target: first });
    expect(readWorkspaceLocation(window.location.href)).toEqual(first);
    expect(window.history.state.cookieWorkspaceLocation.index).toBe(0);
  });

  it("keeps a blocked unknown entry at the current learning address without a hidden destination", () => {
    const requestNavigation = vi.fn(() => false);
    const hook = twoEntries({ requestNavigation });
    pop(null, strict);
    expect(window.history.go).not.toHaveBeenCalled();
    expect(readWorkspaceLocation(window.location.href)).toEqual(second);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    hook.update({ target: second });
    expect(readWorkspaceLocation(window.location.href)).toEqual(second);
  });

  it("invalidates a held initial confirmation after the hook unmounts", () => {
    let confirm = null;
    window.history.replaceState(null, "", writeWorkspaceLocation("/", strict));
    const hook = navigation({ requestNavigation: action => { confirm = action; return false; } });
    expect(confirm).toBeTypeOf("function");
    hook.unmount();
    act(() => confirm({ discardConfirmed: true }));
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(hook.onError).not.toHaveBeenCalled();
  });

  it("consumes a private initial route once under StrictMode and keeps one pop listener", () => {
    window.history.replaceState(null, "", writeWorkspaceLocation("/", strict));
    const hook = navigation({}, { wrapper: StrictMode });
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith({ ...strict, practiceEntry: { ...strict.practiceEntry, scope: undefined } });
    hook.update({ target: strict });
    const privatePosition = window.history.state.cookieWorkspaceLocation;
    hook.update({ target: second });
    const origin = window.history.state.cookieWorkspaceLocation;
    hook.applyLocation.mockClear();
    pop(privatePosition, strict);
    expect(window.history.go).toHaveBeenCalledTimes(1);
    pop(origin, second);
    expect(window.history.go).toHaveBeenCalledTimes(2);
    pop(privatePosition, strict);
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith({ ...strict, practiceEntry: { ...strict.practiceEntry, scope: undefined } });
  });

  it("accepts the current held initial confirmation under StrictMode without losing its private destination", () => {
    const confirmations = [];
    window.history.replaceState(null, "", writeWorkspaceLocation("/", strict));
    const hook = navigation({ requestNavigation: action => { confirmations.push(action); return false; } }, { wrapper: StrictMode });
    expect(confirmations).toHaveLength(1);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    act(() => confirmations.at(-1)({ discardConfirmed: true }));
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith({ ...strict, practiceEntry: { ...strict.practiceEntry, scope: undefined } });
    hook.update({ target: strict });
    expect(readWorkspaceLocation(window.location.href)).toMatchObject({ practiceEntry: { issueId: identifiers.issue, attemptId: null } });
    expect(hook.onError).not.toHaveBeenCalled();
  });

  it("preserves registered forward entries after an accepted back traversal", () => {
    const hook = twoEntries();
    pop(hook.origin, first);
    pop(hook.current, second);
    pop(hook.origin, first);
    hook.update({ target: first });
    window.history.go.mockClear();
    hook.applyLocation.mockClear();
    pop(hook.current, second);
    expect(window.history.go).toHaveBeenLastCalledWith(-1);
    pop(hook.origin, first);
    expect(window.history.go).toHaveBeenLastCalledWith(1);
    pop(hook.current, second);
    hook.update({ target: second });
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(second);
    expect(window.history.state.cookieWorkspaceLocation.key).toBe(hook.current.key);
  });

  it("does not trust a deleted forward entry after a new branch is pushed", () => {
    const hook = twoEntries();
    pop(hook.origin, first);
    pop(hook.current, second);
    pop(hook.origin, first);
    hook.update({ target: first });
    hook.update({ target: strict });
    window.history.go.mockClear();
    hook.applyLocation.mockClear();
    pop(hook.current, second);
    expect(window.history.go).not.toHaveBeenCalled();
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("restores the current position instead of getting stuck when another pop interrupts restoration", () => {
    const hook = twoEntries();
    const middle = hook.current;
    hook.update({ target: strict });
    const current = window.history.state.cookieWorkspaceLocation;
    pop(middle, second);
    expect(window.history.go).toHaveBeenLastCalledWith(1);
    pop(hook.origin, first);
    expect(window.history.go).toHaveBeenLastCalledWith(2);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    pop(current, strict);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    pop(middle, second);
    pop(current, strict);
    pop(middle, second);
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(second);
  });

  it("rejects newly dirty content at the actual pop without holding a stale destination confirmation", () => {
    let dirty = false;
    let staleConfirmation = null;
    const requestNavigation = vi.fn((action, options) => {
      if (dirty) {
        if (!options?.commitOnly) staleConfirmation = action;
        return false;
      }
      return action() !== false;
    });
    const hook = twoEntries({ requestNavigation });
    pop(hook.origin, first);
    pop(hook.current, second);
    dirty = true;
    pop(hook.origin, first);
    expect(hook.applyLocation).not.toHaveBeenCalled();
    expect(staleConfirmation).toBeNull();
    expect(requestNavigation.mock.lastCall[1]).toMatchObject({ commitOnly: true, discardConfirmed: false });
    expect(window.history.go).toHaveBeenLastCalledWith(1);
  });

  it("navigates back and forward across note list and note detail entries", () => {
    const noteDetail = { kind: "content", seriesId: "course-b", videoId: "lesson-b", toolId: "notes", noteId: "note-7" };
    const hook = twoEntries();
    const listPosition = hook.current;
    hook.update({ target: noteDetail });
    const detailPosition = window.history.state.cookieWorkspaceLocation;
    expect(readWorkspaceLocation(window.location.href)).toEqual(noteDetail);

    pop(listPosition, second);
    pop(detailPosition, noteDetail);
    pop(listPosition, second);
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(second);
    hook.update({ target: second });

    hook.applyLocation.mockClear();
    pop(detailPosition, noteDetail);
    pop(listPosition, second);
    pop(detailPosition, noteDetail);
    expect(hook.applyLocation).toHaveBeenCalledExactlyOnceWith(noteDetail);
  });
});
