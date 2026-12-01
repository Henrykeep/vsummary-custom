const TOOL_IDS = new Set(["ai-summary", "overview", "preview", "mindmap", "practice", "notes", "knowledge-cards", "ai-chat", "studio"]);
const READING_FIELDS = ["anchor_id", "anchor_label", "ordinal", "offset_ratio", "content_version"];
const MUTATION_FIELDS = new Set(["mutation_id", "expected_workspace_id", "expected_actor_id", "expected_version", "source_version",
  "position_seconds", "last_tool", "completed", "reading"]);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, maximum) => typeof value === "string" && Boolean(value.trim()) && Array.from(value).length <= maximum;
const sameKeys = (first, second) => Object.keys(first).length === Object.keys(second).length
  && Object.keys(first).every(key => own(second, key));

function invalid() {
  throw new Error("invalid pending learning record");
}

function validReadingPosition(value, withSourceVersion) {
  const fields = withSourceVersion ? [...READING_FIELDS, "source_version"] : READING_FIELDS;
  return record(value) && Object.keys(value).length === fields.length && fields.every(name => own(value, name))
    && text(value.anchor_id, 256) && typeof value.anchor_label === "string" && Array.from(value.anchor_label).length <= 512
    && text(value.content_version, 192) && /^[A-Za-z0-9:_-]+$/.test(value.content_version)
    && integer(value.ordinal) && value.ordinal <= 100000
    && Number.isFinite(value.offset_ratio) && value.offset_ratio >= 0 && value.offset_ratio <= 1
    && (!withSourceVersion || integer(value.source_version));
}

export function validLearningPendingField(name, value) {
  if (name === "position_seconds") return Number.isFinite(value) && value >= 0 && value <= 1728000;
  if (name === "last_tool") return TOOL_IDS.has(value);
  if (name === "completed") return typeof value === "boolean";
  if (!["reading.ai-summary", "reading.overview"].includes(name)) return false;
  return value === null || validReadingPosition(value, true);
}

function sameFieldValue(first, second) {
  if (!record(first) || !record(second)) return first === second;
  return sameKeys(first, second) && Object.keys(first).every(name => first[name] === second[name]);
}

function validRevisions(revisions, fields, sequence) {
  return record(revisions) && sameKeys(revisions, fields)
    && Object.values(revisions).every(revision => Number.isSafeInteger(revision) && revision > 0 && revision <= sequence);
}

function operationFields(operation, stored, owner) {
  if (!record(operation) || !record(operation.payload) || !record(operation.revisions)) invalid();
  const payload = operation.payload;
  if (Object.keys(payload).some(name => !MUTATION_FIELDS.has(name))
    || payload.expected_workspace_id !== owner.workspace_id || payload.expected_actor_id !== owner.actor_id
    || typeof payload.mutation_id !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(payload.mutation_id)
    || !integer(payload.expected_version) || payload.expected_version !== stored.baseVersion || !integer(payload.source_version)) invalid();
  const fields = {};
  for (const name of ["position_seconds", "last_tool", "completed"]) {
    if (!own(payload, name)) continue;
    if (!validLearningPendingField(name, payload[name])) invalid();
    fields[name] = payload[name];
  }
  if (own(payload, "reading")) {
    if (!record(payload.reading) || !Object.keys(payload.reading).length) invalid();
    for (const [tool, position] of Object.entries(payload.reading)) {
      if (!["ai-summary", "overview"].includes(tool) || position !== null && !validReadingPosition(position, false)) invalid();
      fields[`reading.${tool}`] = position === null ? null : { ...position, source_version: payload.source_version };
    }
  }
  if (!Object.keys(fields).length || !validRevisions(operation.revisions, fields, Number.MAX_SAFE_INTEGER)) invalid();
  return fields;
}

export function normalizeStoredLearningEntry(key, stored, owner) {
  if (!record(stored) || !text(stored.seriesId, 256) || !text(stored.videoId, 256) || key !== `${stored.seriesId}/${stored.videoId}`
    || !integer(stored.baseVersion) || !integer(stored.sequence) || !record(stored.pending)
    || Object.entries(stored.pending).some(([name, value]) => !validLearningPendingField(name, value))) invalid();
  if (stored.localStudiedAt != null && (typeof stored.localStudiedAt !== "string" || !Number.isFinite(Date.parse(stored.localStudiedAt)))) invalid();
  if (stored.conflict != null && (!record(stored.conflict) || !text(stored.conflict.code, 256)
    || !Array.isArray(stored.conflict.fields) || stored.conflict.fields.some(name => !text(name, 128)))) invalid();
  const sentFields = stored.inflight == null ? null : operationFields(stored.inflight, stored, owner);
  let sequence = stored.sequence;
  let revisions = stored.revisions;
  if (!own(stored, "revisions")) {
    if (sentFields) {
      if (!sameKeys(stored.pending, sentFields) || Object.entries(sentFields).some(([name, value]) => !sameFieldValue(stored.pending[name], value))) invalid();
      revisions = { ...stored.inflight.revisions };
      sequence = Math.max(sequence, ...Object.values(revisions));
    } else {
      revisions = {};
      for (const name of Object.keys(stored.pending).sort()) {
        if (sequence >= Number.MAX_SAFE_INTEGER) invalid();
        revisions[name] = ++sequence;
      }
    }
  }
  if (!validRevisions(revisions, stored.pending, sequence)) invalid();
  if (sentFields) {
    const sentRevisions = stored.inflight.revisions;
    const sentSequence = Math.max(...Object.values(sentRevisions));
    if (sentSequence > sequence || Object.entries(sentFields).some(([name, value]) => !own(stored.pending, name)
      || revisions[name] < sentRevisions[name] || revisions[name] === sentRevisions[name] && !sameFieldValue(stored.pending[name], value))
      || Object.keys(stored.pending).some(name => !own(sentFields, name) && revisions[name] <= sentSequence)) invalid();
  }
  return { ...stored, revisions, sequence };
}
