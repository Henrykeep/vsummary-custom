const CHAT_DRAFT_STORAGE_PREFIX = "video-include.chat-draft:";

export function chatDraftStorageKey(sessionId) {
  return `${CHAT_DRAFT_STORAGE_PREFIX}${encodeURIComponent(sessionId)}`;
}

export function readChatDraftRecord(storage, sessionId) {
  if (!sessionId) return null;
  const raw = storage?.getItem?.(chatDraftStorageKey(sessionId));
  if (!raw) return null;
  const record = JSON.parse(raw);
  if (record?.version !== 1 || typeof record.text !== "string" || typeof record.revision !== "string") {
    throw new Error("Invalid saved chat draft.");
  }
  return record;
}

export function writeChatDraftRecord(storage, sessionId, record) {
  if (!sessionId || typeof storage?.setItem !== "function") throw new Error("Chat draft storage is unavailable.");
  storage.setItem(chatDraftStorageKey(sessionId), JSON.stringify(record));
}
