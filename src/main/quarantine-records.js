"use strict";

// Quarantine records in the 1.15 format, and how older records are read
// (F4). quarantine.json stays an array, and every record keeps the fields
// 1.14.1 reads, so either version can open the file the other one wrote.
//
// Format 2 adds, to each record:
//   v             2
//   state         canonical state (src/shared/codes.js)
//   statusAtWrite the `status` this version wrote with that state
//   kind          "file" or "directory", when the legacy `type` says which
// and keeps `status` as the Portuguese text 1.14.1 compares against.
//
// Nothing here touches the disk. normalizeList only decides what the stored
// fields say; the quarantine sync in main.js checks the decision against the
// file system (verifyTransition) before anything becomes actionable.

const crypto = require("node:crypto");
const path = require("node:path");
const codes = require("../shared/codes");

const FORMAT_VERSION = 2;
const { QUARANTINE_STATES: STATES, LEGACY_STATUS } = codes;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function setState(record, state) {
  record.state = state;
  if (state !== STATES.CONFLICT) {
    record.status = LEGACY_STATUS[state];
    delete record.conflict;
  }
  return record;
}

// Marks a record as a conflict. Its `status` and every other field stay as
// they are: nothing is rewritten from a guess.
function markConflict(record, reason, previousState = null) {
  const earlier = isPlainObject(record.conflict) ? record.conflict : null;
  record.state = STATES.CONFLICT;
  record.conflict = {
    reason,
    previousState: previousState ?? earlier?.previousState ?? null,
    observedStatus: record.status ?? null,
    detectedAt: earlier?.reason === reason && earlier.detectedAt ? earlier.detectedAt : new Date().toISOString()
  };
  return record;
}

// An entry that is not an object cannot hold a state. It is kept, whole, in
// a conflict record, so it is neither lost nor acted on.
function wrapInvalidEntry(entry, index) {
  const digest = crypto.createHash("sha256").update(`${index}:${JSON.stringify(entry) ?? String(entry)}`).digest("hex").slice(0, 16);
  return markConflict({ id: `invalid-${digest}`, name: "", originalPath: "", quarantinePath: "", invalidEntry: entry === undefined ? null : entry }, "invalid-record");
}

// What the stored fields say about one record:
//   { record, verify, from }  verify: state the disk must confirm before it
//                             is accepted (a change made by an older version)
// The record itself gets `state` (and, for conflicts, `conflict`).
function classify(source) {
  const record = { ...source };
  const observed = codes.stateFromStatus(record.status);
  const hasState = record.state !== undefined;
  if (!hasState) {
    // Written by 1.14.1 or earlier, or rewritten without the new fields.
    if (observed) return { record: setState(record, observed), legacy: true };
    return { record: markConflict(record, "unknown-status") };
  }
  if (!codes.isQuarantineState(record.state)) return { record: markConflict(record, "unknown-state") };
  if (record.state === STATES.CONFLICT) return { record, resolve: true };
  if (record.status === record.statusAtWrite) {
    // Untouched since this version wrote it, if the two fields agree.
    if (observed === record.state) return { record };
    return { record: markConflict(record, "inconsistent-record", record.state) };
  }
  // An older version changed `status` and left `state` behind. Only a change
  // 1.14.1 makes on its own is considered, and only after the disk confirms
  // it; until then the record is not actionable.
  if (observed && codes.isLegacyTransition(record.state, observed)) {
    const from = record.state;
    return { record: markConflict(record, "awaiting-verification", from), verify: observed, from };
  }
  return { record: markConflict(record, "status-changed", record.state) };
}

// Unique ids, exactly as 1.14.1 assigns them, so both versions give a record
// the same id. Existing ids are kept as they are (numbers included).
function stableId(record) {
  const source = path.normalize(record.quarantinePath || `${record.originalPath || ""}|${record.name || ""}|${record.movedAt || ""}`).toLowerCase();
  return `quarantine-${crypto.createHash("sha1").update(source).digest("hex").slice(0, 20)}`;
}

function ensureUniqueIds(records) {
  const seen = new Set();
  let changed = false;
  for (const record of records) {
    const currentId = String(record.id || "");
    if (!currentId || seen.has(currentId)) {
      record.id = stableId(record);
      changed = true;
    }
    while (seen.has(record.id)) {
      record.id = `${stableId(record)}-${seen.size}`;
      changed = true;
    }
    seen.add(record.id);
  }
  return changed;
}

// Reads stored records. Never drops an entry. Returns the records (with
// `state`), the checks the disk still has to make, and whether anything
// differs from what is stored (so the caller knows a write is due).
function normalizeList(stored) {
  if (!Array.isArray(stored)) throw new TypeError("quarantine records must be an array");
  const checks = new Map();
  const issues = [];
  const records = stored.map((entry, index) => {
    if (!isPlainObject(entry)) {
      issues.push({ index, reason: "invalid-record" });
      return wrapInvalidEntry(entry, index);
    }
    const result = classify(entry);
    if (result.verify || result.resolve) checks.set(result.record, result);
    if (result.record.state === STATES.CONFLICT && !result.verify) issues.push({ index, id: result.record.id, reason: result.record.conflict.reason });
    return result.record;
  });
  const idsChanged = ensureUniqueIds(records);
  const changed = idsChanged || records.some((record, index) => !isPlainObject(stored[index]) || !sameStored(stored[index], record));
  return { records, checks, issues, changed };
}

// The record as written to quarantine.json.
function toStored(record) {
  const stored = { ...record };
  if (stored.state !== STATES.CONFLICT) {
    stored.status = LEGACY_STATUS[stored.state];
    delete stored.conflict;
  }
  if (stored.kind === undefined) {
    const kind = codes.itemKind(stored);
    if (kind) stored.kind = kind;
  }
  stored.v = Math.max(FORMAT_VERSION, Number(stored.v) || 0);
  stored.statusAtWrite = stored.status;
  return stored;
}

// classify() copies records shallowly: a nested value it did not replace is
// the same object, and one it replaced (a new `conflict`) is not. So a
// key-by-key comparison says whether a write is due, without serializing
// every record on every read. Key order does not matter.
function sameStored(stored, record) {
  const next = toStored(record);
  const keys = Object.keys(next);
  return keys.length === Object.keys(stored).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(stored, key) && Object.is(stored[key], next[key]));
}

// True when the file holds anything this version has not written itself
// (records of an older version, or changed by one). Writing the new format
// over it is preceded by a backup copy of the file.
function hasLegacyContent(stored) {
  if (!Array.isArray(stored)) return true;
  return stored.some((entry) => !isPlainObject(entry)
    || !(Number(entry.v) >= FORMAT_VERSION)
    || entry.status !== entry.statusAtWrite);
}

// Evidence on disk for a state an older version set. `target` is the lstat
// of quarantinePath (null when absent). `matchesIdentity(stat, identity)`
// compares with a recorded identity. Returns true only when the disk agrees.
function verifyTransition(record, to, target, matchesIdentity) {
  switch (to) {
    case STATES.QUARANTINED:
      if (!target || target.isSymbolicLink()) return false;
      // 1.14.1 records quarantineIdentity when a move completes.
      return !record.quarantineIdentity || matchesIdentity(target, record.quarantineIdentity);
    case STATES.RESTORED:
    case STATES.DELETED:
    case STATES.MISSING:
      // These states say the item left the quarantine folder.
      return !target;
    default:
      return false;
  }
}

module.exports = {
  classify,
  hasLegacyContent,
  markConflict,
  normalizeList,
  setState,
  toStored,
  verifyTransition
};
