const settingsWritesByDispatch = new WeakMap();
const PROVIDER_PUBLIC_SETTING_KEYS = ['llmProvider', 'openaiBaseUrl', 'openaiModel', 'hfEndpoint', 'hasOpenaiApiKey', 'openaiApiKeyMasked'];
const WORKSPACE_SETTING_KEYS = ['theme', 'showTakeaways', 'transcriptEnhancementEnabled', 'asrProvider', 'asrModelQuality',
  'transcriptionMode', 'asrCloudModel', 'asrBaseUrl', 'hasAsrApiKey', 'asrApiKeyMasked', 'ragEmbeddingDevice', 'ragMaxHits',
  'ragRerankEnabled', 'webSearchEnabled', 'webSearchEngine', 'hasExaApiKey', 'exaApiKeyMasked',
  'hasTavilyApiKey', 'tavilyApiKeyMasked',
  'windowTokens', 'answerDetailLevel', 'reasoningEffort', 'talkCustomPrompt',
  'videoGenerationConcurrency', 'chapterVisualMode', 'maxVisualInputImages', 'noteVisualMode', 'aiSummaryMultimodalEnabled',
  'mindmapVisualInput', 'cardsVisualInput', 'noteMaxImages', 'autoGenerateArtifacts', 'chaoxingRequestDelaySeconds',
  'chaoxingInitCourseDelaySeconds', 'runtimeCapabilities'];

function settingsWritesFor(dispatch) {
  let writes = settingsWritesByDispatch.get(dispatch);
  if (!writes) {
    writes = {
      snapshot: { revision: 0, pending: 0, workspaceFailed: false, providerFailed: false, providerConfirmedSettings: null,
        providerAcceptedApiKeyDraft: null, providerConfirmedDrafts: {}, workspaceConfirmedDrafts: {} },
      latest: {},
      tails: {},
      listeners: new Set(),
      initialDraft: {},
      drafts: {},
    };
    settingsWritesByDispatch.set(dispatch, writes);
  }
  return writes;
}

function advanceSettingsWrites(writes, changes) {
  writes.snapshot = { ...writes.snapshot, ...changes, revision: writes.snapshot.revision + 1 };
  for (const listener of writes.listeners) listener();
}

export function getSettingsWriteState(dispatch) {
  return settingsWritesFor(dispatch).snapshot;
}

export function subscribeSettingsWrites(dispatch, listener) {
  const writes = settingsWritesFor(dispatch);
  writes.listeners.add(listener);
  return () => writes.listeners.delete(listener);
}

export function getProviderApiKeyDraftToken(dispatch) {
  return getSettingsDraftToken(dispatch, 'openaiApiKey');
}

export function getSettingsDraftToken(dispatch, key) {
  const writes = settingsWritesFor(dispatch);
  return writes.drafts[key] ?? writes.initialDraft;
}

export function getSettingsDraftState(dispatch) {
  return settingsWritesFor(dispatch).drafts;
}

export function markSettingsDraft(dispatch, key) {
  const writes = settingsWritesFor(dispatch);
  writes.drafts = { ...writes.drafts, [key]: {} };
}

export async function runSettingsWrite(dispatch, kind, write, {
  acceptedSecret = false,
  acceptedSecretKeys = [],
} = {}) {
  const writes = settingsWritesFor(dispatch);
  const token = {};
  const settingKeys = kind === 'provider' ? PROVIDER_PUBLIC_SETTING_KEYS : WORKSPACE_SETTING_KEYS;
  const secretKeys = kind === 'provider' ? ['openaiApiKey'] : ['asrApiKey', 'exaApiKey', 'tavilyApiKey'];
  const acceptedSecrets = new Set(acceptedSecretKeys);
  if (acceptedSecret) {
    for (const secretKey of secretKeys) acceptedSecrets.add(secretKey);
  }
  const draftTokens = Object.fromEntries([...settingKeys, ...secretKeys].map(key => [key, getSettingsDraftToken(dispatch, key)]));
  writes.latest[kind] = token;
  advanceSettingsWrites(writes, { pending: writes.snapshot.pending + 1 });
  let succeeded = false;
  let savedSettings;
  try {
    // Capture intent and drafts before queuing; a newer edit must not become the older RPC's acknowledged draft.
    const request = (writes.tails[kind] ?? Promise.resolve()).then(write);
    writes.tails[kind] = request.then(() => undefined, () => undefined);
    savedSettings = await request;
    succeeded = true;
    if (writes.latest[kind] !== token) return null;
    const admitted = Object.fromEntries(settingKeys.filter(key => Object.hasOwn(savedSettings ?? {}, key)
      && savedSettings[key] !== undefined && getSettingsDraftToken(dispatch, key) === draftTokens[key])
      .map(key => [key, savedSettings[key]]));
    if (acceptedSecrets.size > 0) {
      for (const secretKey of acceptedSecrets) {
        if (!secretKeys.includes(secretKey)) continue;
        if (getSettingsDraftToken(dispatch, secretKey) === draftTokens[secretKey]) admitted[secretKey] = '';
      }
    }
    return admitted;
  } catch (error) {
    if (writes.latest[kind] !== token) return null;
    throw error;
  } finally {
    // Event identity advances even for a same-content acknowledgement, a rejection, or a synchronous throw.
    const failedKey = `${kind}Failed`;
    advanceSettingsWrites(writes, {
      pending: writes.snapshot.pending - 1,
      [failedKey]: writes.latest[kind] === token ? !succeeded : writes.snapshot[failedKey],
      ...(kind === 'provider' && succeeded && writes.latest[kind] === token ? {
        providerConfirmedSettings: Object.fromEntries(PROVIDER_PUBLIC_SETTING_KEYS
          .filter(key => Object.hasOwn(savedSettings ?? {}, key)).map(key => [key, savedSettings[key]])),
        providerAcceptedApiKeyDraft: acceptedSecrets.has('openaiApiKey') ? draftTokens.openaiApiKey : null,
      } : {}),
      ...(succeeded && writes.latest[kind] === token ? {
        [`${kind}ConfirmedDrafts`]: Object.fromEntries([...settingKeys.filter(key => Object.hasOwn(savedSettings ?? {}, key)),
          ...secretKeys.filter(key => acceptedSecrets.has(key))].map(key => [key, draftTokens[key]])),
      } : {}),
    });
  }
}
