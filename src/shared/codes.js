// Language-independent codes shared by the main process, the scanner and the
// renderer (F4 of 1.15). Texts shown to the user come from the i18n files;
// the legacy Portuguese values below are only what older versions wrote and
// still read, kept for compatibility with 1.14.1 and earlier.
//
// Loaded with require() by main and scanner, and bundled into the renderer by
// esbuild, where it is also published as window.diskSnoopCodes.
(function initializeDiskSnoopCodes(root) {
  // Folds case, accents and spacing so legacy spellings compare equal
  // ("Excluído permanentemente" and "Excluido permanentemente").
  function fold(value) {
    return String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  // ---- Quarantine record states -------------------------------------------
  const QUARANTINE_STATES = Object.freeze({
    PENDING_MOVE: "pending-move",
    QUARANTINED: "quarantined",
    RESTORED: "restored",
    DELETED: "deleted",
    MISSING: "missing",
    // Unknown, contradictory or unverifiable: kept as it is, never acted on.
    CONFLICT: "conflict"
  });
  const STATE_SET = new Set(Object.values(QUARANTINE_STATES));

  // The `status` each state is written with: exactly what 1.14.1 writes and
  // compares against (it writes "Excluido" without the accent).
  const LEGACY_STATUS = Object.freeze({
    "pending-move": "Movimentação pendente",
    quarantined: "Em quarentena",
    restored: "Restaurado",
    deleted: "Excluido permanentemente",
    missing: "Arquivo ausente"
  });

  const STATUS_ALIASES = new Map([
    ...Object.entries(LEGACY_STATUS).map(([state, status]) => [fold(status), state]),
    // Spellings seen in records of older versions.
    [fold("Movimentacao pendente"), "pending-move"],
    [fold("Excluído permanentemente"), "deleted"]
  ]);

  // State named by a legacy `status`, or null when the text is unknown.
  function stateFromStatus(status) {
    return STATUS_ALIASES.get(fold(status)) || null;
  }

  function isQuarantineState(value) {
    return STATE_SET.has(value);
  }

  // Transitions 1.14.1 makes on its own (restore, delete, sync of missing or
  // pending items). A record whose `status` changed outside these is a
  // conflict.
  const LEGACY_TRANSITIONS = Object.freeze({
    quarantined: Object.freeze(["restored", "deleted", "missing"]),
    "pending-move": Object.freeze(["quarantined", "missing"]),
    missing: Object.freeze(["quarantined"])
  });

  function isLegacyTransition(from, to) {
    return from === to || Boolean(LEGACY_TRANSITIONS[from]?.includes(to));
  }

  // State of a record as the renderer receives it (main always sends
  // `state`; the fallback covers a report cached by an older version).
  function quarantineState(record) {
    if (isQuarantineState(record?.state)) return record.state;
    return stateFromStatus(record?.status) || QUARANTINE_STATES.CONFLICT;
  }

  // What each state allows. Everything else is refused.
  const QUARANTINE_ACTIONS = Object.freeze({
    restore: Object.freeze(["quarantined"]),
    deletePermanent: Object.freeze(["quarantined"]),
    forgetRecord: Object.freeze(["missing"]),
    // "Clean up records" keeps these; the rest are history entries.
    keepOnCleanup: Object.freeze(["quarantined", "pending-move", "conflict"])
  });

  function allows(action, state) {
    return Boolean(QUARANTINE_ACTIONS[action]?.includes(state));
  }

  // ---- Item kinds -----------------------------------------------------------
  const ITEM_KINDS = Object.freeze({ FILE: "file", DIRECTORY: "directory" });
  const LEGACY_TYPE = Object.freeze({ file: "Arquivo", directory: "Pasta" });
  const TYPE_ALIASES = new Map([
    [fold("Pasta"), "directory"],
    [fold("Arquivo"), "file"],
    [fold("Arquivos grandes"), "file"]
  ]);

  // "file", "directory" or null when neither field says.
  function itemKind(item) {
    if (item?.kind === "file" || item?.kind === "directory") return item.kind;
    return TYPE_ALIASES.get(fold(item?.type)) || null;
  }

  function isDirectory(item) {
    return itemKind(item) === "directory";
  }

  // ---- Risk levels ------------------------------------------------------------
  const RISK_LEVELS = Object.freeze({ LOW: "low", REVIEW: "review", HIGH: "high", PROTECTED: "protected" });
  const RISK_ORDER = Object.freeze({ low: 0, review: 1, high: 2, protected: 3 });
  // Texts older versions read in `risk` and `security` (still written).
  const LEGACY_RISK = Object.freeze({ protected: "Sensivel", review: "Verificar antes" });
  const PROTECTED_RISK_TEXT = new Set([fold(LEGACY_RISK.protected)]);

  // Canonical level. Legacy texts only ever raise the level to "protected";
  // any other legacy text stays "review" (never more lenient than 1.14.1).
  function riskLevel(item) {
    if (Object.hasOwn(RISK_ORDER, item?.riskLevel)) return item.riskLevel;
    if (PROTECTED_RISK_TEXT.has(fold(item?.risk)) || PROTECTED_RISK_TEXT.has(fold(item?.security))) return "protected";
    return "review";
  }

  // ---- Operation states -------------------------------------------------------
  // Quarantine operations in progress, as recorded on a record.
  const OPERATIONS = Object.freeze({ MOVE: "move", RESTORE: "restore", DELETE: "delete" });

  function pendingOperation(record) {
    if (quarantineState(record) === "pending-move") return "move";
    if (record?.deletionStartedAt) return "delete";
    return null;
  }

  const UPDATE_STATUSES = Object.freeze(["idle", "checking", "up-to-date", "available", "ignored", "downloading", "downloaded", "restart-required", "offline", "error"]);
  const RECHECK_STATUSES = Object.freeze(["completed", "cancelled", "timeout", "failed"]);

  // ---- Measurement method of a scan report -----------------------------------
  // 1: every path counted once per path (1.14.1 and earlier; also any report
  //    without the field). 2: hard links identified by dev + ino (F6 of
  //    1.15): logical sizes keep their meaning, and the report adds the
  //    unique bytes and the bytes counted more than once. Allocated space is
  //    not measured by the Node engine (null).
  const MEASUREMENT_VERSION = 2;

  function measurementVersion(result) {
    const value = result?.measurementVersion;
    return Number.isInteger(value) && value >= 1 ? value : 1;
  }

  // The hard link figures of a report, or null (version 1, or missing data).
  // Old reports are never reinterpreted.
  function hardLinkMeasurement(result) {
    if (measurementVersion(result) < 2) return null;
    const m = result?.measurement;
    const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
    if (!m || !finite(m.logicalBytes) || !finite(m.uniqueBytes) || !finite(m.hardLinkBytesExcluded)) return null;
    return {
      logicalBytes: m.logicalBytes,
      uniqueBytes: m.uniqueBytes,
      hardLinkBytesExcluded: m.hardLinkBytesExcluded,
      allocatedBytes: finite(m.allocatedBytes) ? m.allocatedBytes : null,
      identityReliable: m.hardLinks?.identityReliable === true,
      uniqueBytesStatus: uniqueBytesStatus(m),
      // Linked paths counted once per path because their identity was not
      // trusted (unavailable or changed during the scan).
      pathsWithoutIdentity: (m.hardLinks?.identityUnavailable || 0) + (m.hardLinks?.identityChanged || 0)
    };
  }

  // "exact" only when every linked path had a trusted identity and no bytes
  // were added without one (elevated recheck); "notDeduplicated" when the
  // volume gives no trusted identity; "partial" otherwise. Read from the
  // counters, never from a recorded status alone, and the worst one wins.
  function uniqueBytesStatus(m) {
    const order = ["exact", "partial", "notDeduplicated"];
    let status = m.hardLinks?.identityReliable === true ? "exact" : "notDeduplicated";
    if (status === "exact" && ((m.hardLinks?.identityUnavailable || 0) > 0 || (m.hardLinks?.identityChanged || 0) > 0 || (m.recheckedBytesWithoutIdentity || 0) > 0)) status = "partial";
    const recorded = order.includes(m.uniqueBytesStatus) ? m.uniqueBytesStatus : "exact";
    return order[Math.max(order.indexOf(status), order.indexOf(recorded))];
  }

  // How two reports compare. Logical sizes (candidates, folders, mapped
  // bytes) mean the same in versions 1 and 2, so the usual comparison stays
  // valid. Unique bytes compare only between two reports of version 2 whose
  // unique totals are exact. The bytes excluded for hard links are never a
  // change in disk space.
  function compareMeasurement(current, previous) {
    const now = measurementVersion(current);
    const before = measurementVersion(previous);
    const a = hardLinkMeasurement(current);
    const b = hardLinkMeasurement(previous);
    return {
      current: now,
      previous: before,
      sameMethod: now === before,
      uniqueComparable: Boolean(a && b && a.uniqueBytesStatus === "exact" && b.uniqueBytesStatus === "exact")
    };
  }

  // ---- Structured errors ------------------------------------------------------
  // Codes carried by IPC errors ({ ok: false, code, params, error }). The text
  // is "error.<code>" in the i18n files; a code is never shown to the user.
  const ERROR_CODES = Object.freeze([
    "unexpected",
    "records.unreadable",
    "records.legacyBackupFailed",
    "cloud.detectionUnavailable",
    "cloud.syncedItem",
    "volume.invalid",
    "report.outdated",
    "report.changed",
    "source.unverified",
    "source.installedApp",
    "source.protectedPath",
    "source.specialType",
    "source.redirectedPath",
    "source.protectedFolder",
    "source.protectedComponent",
    "source.protectedContent",
    "source.changed",
    "source.containsProtected",
    "source.typeChanged",
    "source.folderChanged",
    "quarantine.invalidItem",
    "quarantine.notFound",
    "quarantine.missingPath",
    "quarantine.copyMismatch",
    "quarantine.changedDuringRestore",
    "quarantine.notRestorable",
    "quarantine.notDeletable",
    "quarantine.conflict",
    "quarantine.deletionInterrupted",
    "quarantine.noOrigin",
    "quarantine.originUnconfirmed",
    "quarantine.sensitiveOrigin",
    "quarantine.protectedOrigin",
    "quarantine.internalPath",
    "quarantine.outsideRoot",
    "quarantine.link",
    "quarantine.crossVolumeFolder",
    "quarantine.crossVolumeType",
    "quarantine.redirected",
    "quarantine.destinationExists",
    "quarantine.needsWindow",
    "quarantine.notSameItem",
    "quarantine.deleteNotConfirmed",
    "quarantine.onlyMissing",
    "scan.busy",
    "history.scanRunning",
    "scans.unsafeFolder",
    "scans.idConflict",
    "scans.tooLarge",
    "scans.newerFormat",
    "path.missing",
    "path.invalid",
    "path.unreadable",
    "path.sizeUnavailable",
    "clipboard.invalid",
    "restorePoint.unsupported",
    "restorePoint.failed",
    "recheck.invalidList"
  ]);
  const ERROR_SET = new Set(ERROR_CODES);

  // How the renderer explains a failed move, by error code. Errors without a
  // code (from the file system) are still classified by their text.
  const MOVE_FAILURE_KIND = Object.freeze({
    "cloud.detectionUnavailable": "sync-unavailable",
    "cloud.syncedItem": "sync-protected",
    "report.outdated": "stale",
    "report.changed": "stale",
    "source.changed": "stale",
    "source.typeChanged": "stale",
    "source.folderChanged": "stale",
    "source.unverified": "protected",
    "source.installedApp": "protected",
    "source.protectedPath": "protected",
    "source.specialType": "protected",
    "source.redirectedPath": "protected",
    "source.protectedFolder": "protected",
    "source.protectedComponent": "protected",
    "source.protectedContent": "protected",
    "source.containsProtected": "protected",
    "quarantine.internalPath": "protected",
    "quarantine.link": "protected",
    "quarantine.crossVolumeFolder": "protected",
    "quarantine.crossVolumeType": "protected"
  });

  function isErrorCode(value) {
    return ERROR_SET.has(value);
  }

  // Replaces {name} with params.name; unknown names stay as written.
  function formatMessage(template, params = {}) {
    return String(template).replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(params, name) ? String(params[name]) : match));
  }

  const api = Object.freeze({
    fold,
    QUARANTINE_STATES,
    LEGACY_STATUS,
    LEGACY_TRANSITIONS,
    stateFromStatus,
    isQuarantineState,
    isLegacyTransition,
    quarantineState,
    QUARANTINE_ACTIONS,
    allows,
    ITEM_KINDS,
    LEGACY_TYPE,
    itemKind,
    isDirectory,
    RISK_LEVELS,
    RISK_ORDER,
    LEGACY_RISK,
    riskLevel,
    OPERATIONS,
    pendingOperation,
    UPDATE_STATUSES,
    RECHECK_STATUSES,
    MEASUREMENT_VERSION,
    measurementVersion,
    hardLinkMeasurement,
    compareMeasurement,
    ERROR_CODES,
    MOVE_FAILURE_KIND,
    isErrorCode,
    formatMessage
  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.diskSnoopCodes = api;
})(typeof window !== "undefined" ? window : null);
