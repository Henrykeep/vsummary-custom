import { useCallback, useEffect, useRef, useState } from "react";
import { readChatDraftRecord, writeChatDraftRecord } from "./chatDrafts";

const DRAFT_STORAGE_WARNING = "草稿未能保存到浏览器，内容仍保留在当前页面。请勿刷新，恢复浏览器存储后继续编辑。";

export function useChatDrafts(storage, sessionId) {
  const recordsRef = useRef(new Map());
  const storageRef = useRef(storage);
  const revisionRef = useRef(0);
  const errorRef = useRef("");
  const [, setRevision] = useState(0);
  const [error, setError] = useState("");
  if (storageRef.current !== storage) {
    recordsRef.current.clear();
    errorRef.current = "";
    storageRef.current = storage;
  }

  const loadRecord = useCallback((targetSessionId) => {
    if (!targetSessionId || storageRef.current !== storage) return null;
    if (!recordsRef.current.has(targetSessionId)) {
      try {
        recordsRef.current.set(targetSessionId, readChatDraftRecord(storage, targetSessionId));
      } catch {
        recordsRef.current.set(targetSessionId, null);
        errorRef.current = DRAFT_STORAGE_WARNING;
      }
    }
    return recordsRef.current.get(targetSessionId);
  }, [storage]);

  const record = loadRecord(sessionId);
  useEffect(() => setError(errorRef.current), [sessionId, storage]);

  const saveRecord = useCallback((targetSessionId, text) => {
    if (!targetSessionId || storageRef.current !== storage) return false;
    const nextRecord = { version: 1, text,
      revision: `${Date.now()}-${++revisionRef.current}-${globalThis.crypto?.randomUUID?.() ?? "draft"}` };
    recordsRef.current.set(targetSessionId, nextRecord);
    let saved = true;
    try {
      writeChatDraftRecord(storage, targetSessionId, nextRecord);
      errorRef.current = "";
    } catch {
      saved = false;
      errorRef.current = DRAFT_STORAGE_WARNING;
    }
    setError(errorRef.current);
    setRevision((current) => current + 1);
    return saved;
  }, [storage]);

  const captureSubmission = useCallback((targetSessionId, message) => {
    const draft = loadRecord(targetSessionId);
    return draft?.text.trim() === message.trim() ? { ...draft } : null;
  }, [loadRecord]);

  const completeSubmission = useCallback((targetSessionId, submitted) => {
    if (!submitted || storageRef.current !== storage) return false;
    const current = loadRecord(targetSessionId);
    if (current?.revision !== submitted.revision || current.text !== submitted.text) return false;
    try {
      const saved = readChatDraftRecord(storage, targetSessionId);
      if (saved && (saved.revision !== submitted.revision || saved.text !== submitted.text)) {
        recordsRef.current.set(targetSessionId, saved);
        setRevision((revision) => revision + 1);
        return false;
      }
    } catch {
      errorRef.current = DRAFT_STORAGE_WARNING;
      setError(errorRef.current);
      return false;
    }
    return saveRecord(targetSessionId, "");
  }, [loadRecord, saveRecord, storage]);

  return {
    draft: record?.text ?? "",
    error,
    setDraft: (text) => saveRecord(sessionId, text),
    setDraftForSession: saveRecord,
    captureSubmission,
    completeSubmission,
    removeSessionDraft: (targetSessionId) => saveRecord(targetSessionId, ""),
  };
}
