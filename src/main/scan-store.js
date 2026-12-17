"use strict";

// Scan snapshots, one compressed file each (since 1.15):
//
//   <userData>/scans/index.json       what is stored (durable, see durable-store)
//   <userData>/scans/<name>.json.gz   one snapshot: {id, date, drive, result, ...}
//   <userData>/scans/removed.json     what was removed (clear, retention), kept
//                                     apart from the index (durable too)
//
// removed.json is written before the index whenever reports are removed. If
// the index (and its .bak) is lost, it is rebuilt from the snapshot files and
// removed.json still keeps removed reports from coming back from
// scan-snapshots.json. If removed.json is lost too, only reports of
// scan-snapshots.json dated after the loss are imported (lostAt).
//
// The file name comes from the id, never from the index: digits, lowercase
// letters, "_" and "-" (up to 64) are used as they are; any other id becomes
// "h.<sha256 of the id>". So no index content can point outside the folder.
//
// Writing a snapshot: JSON → gzip → "<name>-<uuid>.tmp" (new file, fsync) →
// rename → the file is read back, decompressed and compared (SHA-256) →
// only then the index lists it. A crash leaves either the old index or a
// snapshot the index does not list yet (adopted at the next start).
//
// Older versions keep scan-snapshots.json. It is never renamed or changed by
// the migration: its entries are copied here once (by id and SHA-256 of the
// entry), and entries added later by an older version are copied when the
// app returns. New scans are written only here.
//
// Every change (save, import, retention, clear, damage marks) runs in one
// queue. Files whose origin or integrity cannot be established are moved to
// scans/Recovery/, never deleted.

const fsPromises = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { promisify } = require("node:util");
const { createDurableStore, RENAME_DELAYS_MS, RETRYABLE_RENAME } = require("./durable-store");
const { AppError } = require("./app-error");

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const INDEX = "index.json";
const FORMAT = 1;
const RETENTION = 20;
const REMOVED = "removed.json";
const REMOVED_KEPT = 1000;
// Limits before anything is decompressed or parsed. A 1.14.1 report with
// many candidates is a few MB; these leave a wide margin and bound memory.
const LIMITS = Object.freeze({
  compressedBytes: 64 * 1024 * 1024,
  jsonBytes: 128 * 1024 * 1024,
  indexBytes: 4 * 1024 * 1024,
  legacyBytes: 512 * 1024 * 1024
});
const SAFE_ID = /^[0-9a-z_-]{1,64}$/;
const SNAPSHOT_FILE = /^(?:[0-9a-z_-]{1,64}|h\.[0-9a-f]{40})\.json\.gz$/;
const SNAPSHOT_TEMP = /^((?:[0-9a-z_-]{1,64}|h\.[0-9a-f]{40})\.json\.gz)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isId = (value) => (typeof value === "string" && value !== "" && value.length <= 300 && !value.includes("\0")) || Number.isFinite(value);
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function snapshotFileName(id) {
  const text = String(id);
  return `${SAFE_ID.test(text) ? text : `h.${sha256(text).slice(0, 40)}`}.json.gz`;
}

function isIndexEntry(entry) {
  return isPlainObject(entry) && isId(entry.id) && typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/.test(entry.sha256);
}

// Shape index.json must have to be used (and for a temporary to be promoted).
function isScanIndex(value) {
  return isPlainObject(value)
    && Number.isInteger(value.format) && value.format >= 1
    && Array.isArray(value.entries) && value.entries.every(isIndexEntry)
    && new Set(value.entries.map((entry) => String(entry.id))).size === value.entries.length;
}

function emptyIndex() {
  return { format: FORMAT, entries: [], legacy: { known: [] } };
}

// Shape removed.json must have.
function isRemovedRegister(value) {
  return isPlainObject(value)
    && Number.isInteger(value.format) && value.format >= 1
    && Array.isArray(value.removed) && value.removed.every((item) => isPlainObject(item) && isId(item.id) && typeof item.reason === "string");
}

function emptyRegister() {
  return { format: FORMAT, clearedAt: null, lostAt: null, removed: [] };
}

function time(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

// Newest first (date of the report), the order of the history.
function byDate(a, b) {
  return time(b.date) - time(a.date);
}

function sameText(a, b) {
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function createScanStore({
  userData,
  fs = fsPromises,
  onEvent = () => {},
  now = () => new Date(),
  // Ids that retention must keep (the latest history entry, which the
  // quarantine checks items against).
  protectedIds = async () => [],
  retention = RETENTION,
  limits = LIMITS,
  renameDelays = RENAME_DELAYS_MS,
  hooks = {},
  // The data folder's durable store (shared with the rest of the app).
  legacyStore = null
} = {}) {
  if (!userData) throw new Error("userData is required");
  const dir = path.join(userData, "scans");
  const recoveryDir = path.join(dir, "Recovery");
  const legacyFile = path.join(userData, "scan-snapshots.json");
  const hook = async (step, detail) => {
    if (hooks[step]) await hooks[step](detail);
  };
  let indexStore = null;
  let queue = Promise.resolve();
  let readyPromise = null;
  let index = null;
  let register = emptyRegister();
  // Index entries that the files on disk cannot serve (missing or damaged).
  const unavailable = new Set();

  function enqueue(task) {
    const run = queue.catch(() => {}).then(task);
    queue = run.catch(() => {});
    return run;
  }

  function store() {
    indexStore ||= createDurableStore({ dir, fs, onEvent, renameDelays, structure: { [INDEX]: isScanIndex, [REMOVED]: isRemovedRegister } });
    return indexStore;
  }

  // The folder must be a real folder inside the data folder: no link,
  // junction or other reparse point (on Windows a junction is reported as a
  // symbolic link by lstat).
  async function safeDir() {
    let stat = await fs.lstat(dir).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) {
      await fs.mkdir(dir, { recursive: true });
      stat = await fs.lstat(dir);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new AppError("scans.unsafeFolder");
    const [real, realParent] = await Promise.all([fs.realpath(dir), fs.realpath(userData)]);
    if (!sameText(real, path.join(realParent, "scans"))) throw new AppError("scans.unsafeFolder");
  }

  async function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(from, to);
        return;
      } catch (error) {
        if (!RETRYABLE_RENAME.has(error.code) || attempt >= renameDelays.length) throw error;
        await new Promise((resolve) => setTimeout(resolve, renameDelays[attempt]));
      }
    }
  }

  // Reads and checks one snapshot file. Returns {entry, sha256, raw} or
  // throws an error with .kind "missing" or "damaged". "as": the snapshot
  // name the content must belong to (a temporary has its own name).
  async function readSnapshotFile(fileName, { id, sha, as = fileName } = {}) {
    const file = path.join(dir, fileName);
    const fail = (kind, message, cause) => Object.assign(new Error(message, { cause }), { kind });
    let stat;
    try {
      stat = await fs.lstat(file);
    } catch (error) {
      if (error.code === "ENOENT") throw fail("missing", `${fileName} is missing`, error);
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw fail("damaged", `${fileName} is not a regular file`);
    if (stat.size > limits.compressedBytes) throw fail("damaged", `${fileName} is larger than the limit`);
    let raw;
    try {
      raw = await fs.readFile(file);
    } catch (error) {
      if (error.code === "ENOENT") throw fail("missing", `${fileName} is missing`, error);
      throw error;
    }
    let json;
    try {
      json = await gunzip(raw, { maxOutputLength: limits.jsonBytes });
    } catch (error) {
      throw fail("damaged", `${fileName} could not be decompressed`, error);
    }
    const digest = sha256(json);
    if (sha && digest !== sha) throw fail("damaged", `${fileName} does not match the index`);
    let entry;
    try {
      entry = JSON.parse(json.toString("utf8"));
    } catch (error) {
      throw fail("damaged", `${fileName} is not valid JSON`, error);
    }
    if (!isPlainObject(entry) || !isId(entry.id) || !isPlainObject(entry.result)) throw fail("damaged", `${fileName} is not a snapshot`);
    if (id !== undefined && String(entry.id) !== String(id)) throw fail("damaged", `${fileName} holds another id`);
    if (snapshotFileName(entry.id) !== as) throw fail("damaged", `${fileName} does not match its id`);
    return { entry, sha256: digest, raw };
  }

  // Moves a file that cannot be used to scans/Recovery/ (never deletes it).
  async function moveToRecovery(fileName, reason) {
    const target = path.join(recoveryDir, `${fileName}.${crypto.randomUUID().slice(0, 8)}`);
    try {
      await fs.mkdir(recoveryDir, { recursive: true });
      await fs.rename(path.join(dir, fileName), target);
      onEvent({ type: "scan-file-preserved", file: fileName, reason, movedTo: target });
    } catch (error) {
      onEvent({ type: "scan-file-preserved", file: fileName, reason, movedTo: "", error: error.message });
    }
  }

  // Copy of a damaged snapshot still listed by the index (kept in place too).
  async function copyToRecovery(fileName, raw, reason) {
    const target = path.join(recoveryDir, `${fileName}.damaged-${sha256(raw).slice(0, 16)}`);
    try {
      await fs.mkdir(recoveryDir, { recursive: true });
      await fs.writeFile(target, raw, { flag: "wx" });
      onEvent({ type: "scan-file-copied", file: fileName, reason, copy: target });
    } catch (error) {
      if (error.code !== "EEXIST") onEvent({ type: "scan-file-copied", file: fileName, reason, copy: "", error: error.message });
    }
  }

  // Writes one snapshot file and checks it. Returns its index entry.
  // indexed: the index entry with the same id, if any.
  async function writeSnapshot(entry, origin, indexed = null) {
    const fileName = snapshotFileName(entry.id);
    const json = Buffer.from(JSON.stringify(entry), "utf8");
    if (json.length > limits.jsonBytes) throw new AppError("scans.tooLarge");
    const digest = sha256(json);
    if (indexed && indexed.sha256 !== digest) throw new AppError("scans.idConflict");
    const existing = await readSnapshotFile(fileName, { id: entry.id }).catch((error) => error);
    if (!(existing instanceof Error)) {
      if (existing.sha256 === digest) return indexEntry(entry, digest, existing.raw.length, origin);
      // Another snapshot with the same id is already stored: it is kept.
      throw new AppError("scans.idConflict");
    }
    if (existing.kind === "damaged") await moveToRecovery(fileName, "damaged file with the id of a snapshot being written");
    else if (existing.kind !== "missing") throw existing;
    const compressed = await gzip(json);
    await hook("afterCompress", entry.id);
    const temporary = path.join(dir, `${fileName}-${crypto.randomUUID()}.tmp`);
    let handle = null;
    try {
      handle = await fs.open(temporary, "wx");
      await handle.writeFile(compressed);
      await hook("afterTempWrite", entry.id);
      await handle.sync();
      await handle.close();
      handle = null;
      await renameWithRetry(temporary, path.join(dir, fileName));
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    await hook("afterRename", entry.id);
    // Only a file that reads back identical is listed.
    const check = await readSnapshotFile(fileName, { id: entry.id, sha: digest }).catch((error) => error);
    if (check instanceof Error) {
      await moveToRecovery(fileName, "written snapshot did not read back identical");
      throw check;
    }
    return indexEntry(entry, digest, compressed.length, origin);
  }

  function indexEntry(entry, digest, compressedBytes, origin) {
    const item = { id: entry.id, date: entry.date ?? entry.result?.finishedAt ?? null, drive: entry.drive ?? "", sha256: digest, bytes: compressedBytes, origin };
    if (entry.result?.id !== undefined && String(entry.result.id) !== String(entry.id)) item.resultId = entry.result.id;
    return item;
  }

  async function removeSnapshotFile(id) {
    await fs.rm(path.join(dir, snapshotFileName(id)), { force: true }).catch((error) => {
      onEvent({ type: "scan-file-remove-failed", id: String(id), error: error.message });
    });
  }

  // Keeps the newest entries (and the protected ones). Returns the dropped.
  async function applyRetention(entries) {
    const keep = new Set((await protectedIds().catch(() => [])).map(String));
    const sorted = [...entries].sort(byDate);
    const kept = [];
    const dropped = [];
    for (const entry of sorted) {
      if (kept.length < retention || keep.has(String(entry.id))) kept.push(entry);
      else dropped.push(entry);
    }
    return { kept, dropped };
  }

  async function writeIndex(next) {
    await store().writeJson(INDEX, next);
    index = next;
  }

  const removedIds = () => new Set(register.removed.map((item) => String(item.id)));

  // Records removed reports in removed.json (before the index drops them).
  async function recordRemoved(entries, reason, extra = {}) {
    const at = now().toISOString();
    const items = entries.map((entry) => ({ id: entry.id, sha256: entry.sha256, date: entry.date ?? null, reason, at }));
    const next = { ...register, ...extra, removed: [...items, ...register.removed].slice(0, REMOVED_KEPT) };
    await store().writeJson(REMOVED, next);
    register = next;
    await hook("afterRemovedRecorded", reason);
  }

  // removed.json as it is, or (when it was lost) a new one with lostAt.
  async function readRegister(indexState) {
    const result = await store().read(REMOVED, { allowBackup: true, validate: isRemovedRegister });
    if (result.exists && !result.corrupt) return { value: result.value };
    // Missing on a first start: nothing was ever removed.
    if (!result.exists && indexState.fresh) return { value: emptyRegister(), create: true };
    // Unreadable, or missing while an index existed: what was removed is
    // unknown. Reports of scan-snapshots.json from before now are not imported.
    onEvent({ type: "scan-removed-register-lost", reason: result.exists ? "unreadable" : "missing" });
    return { value: { ...emptyRegister(), lostAt: now().toISOString() }, create: true };
  }

  async function readIndex() {
    const stat = await fs.stat(path.join(dir, INDEX)).catch(() => null);
    if (stat && stat.size > limits.indexBytes) {
      onEvent({ type: "scan-index-too-large", bytes: stat.size });
      await moveToRecovery(INDEX, "index larger than the limit");
      return { rebuilt: true };
    }
    const result = await store().read(INDEX, { allowBackup: true, validate: isScanIndex });
    if (!result.exists) return { fresh: true };
    if (result.corrupt) {
      // Both the index and its .bak are unusable (copies are in Recovery/).
      // The index is rebuilt from the snapshot files themselves.
      onEvent({ type: "scan-index-rebuilt", reason: "unreadable index" });
      return { rebuilt: true };
    }
    return { value: result.value };
  }

  // Leftovers of interrupted snapshot writes.
  async function sweepTemporaries(names) {
    for (const name of names) {
      const match = name.match(SNAPSHOT_TEMP);
      if (!match) continue;
      const target = match[1];
      const temporary = await readSnapshotFile(name, { as: target }).catch((error) => error);
      const content = temporary instanceof Error ? null : temporary;
      const current = await readSnapshotFile(target).catch((error) => error);
      if (content && current instanceof Error && current.kind === "missing") {
        // Complete write whose rename never happened: it becomes the file
        // and is adopted like any snapshot the index does not list yet.
        await fs.rename(path.join(dir, name), path.join(dir, target));
        onEvent({ type: "scan-temporary-promoted", file: name, target });
      } else if (content && !(current instanceof Error) && current.sha256 === content.sha256) {
        await fs.rm(path.join(dir, name), { force: true });
        onEvent({ type: "scan-temporary-removed", file: name, reason: "same content as the stored snapshot" });
      } else {
        await moveToRecovery(name, content ? "complete write that differs from the stored snapshot" : "incomplete write");
      }
    }
  }

  // Copies entries of scan-snapshots.json that this store does not know yet.
  async function importLegacy(next, changes) {
    const stat = await fs.stat(legacyFile).catch(() => null);
    const marker = stat ? { size: stat.size, mtimeMs: stat.mtimeMs } : null;
    const seen = next.legacy || { known: [] };
    if (!marker) {
      next.legacy = { known: [] };
      return;
    }
    if (seen.size === marker.size && seen.mtimeMs === marker.mtimeMs) return;
    if (marker.size > limits.legacyBytes) {
      onEvent({ type: "scan-legacy-skipped", reason: "larger than the limit", bytes: marker.size });
      return;
    }
    // Read through the data folder's store: an unreadable file is copied to
    // Recovery/ and its .bak is used, as for any data file. Nothing is
    // written to it here.
    const result = await (legacyStore || createDurableStore({ dir: userData, fs, onEvent })).read("scan-snapshots.json", { allowBackup: true, validate: Array.isArray });
    if (!result.exists || result.corrupt) {
      onEvent({ type: "scan-legacy-skipped", reason: result.corrupt ? "unreadable" : "missing" });
      return;
    }
    const known = new Set((seen.known || []).map((item) => `${item.id}\u0000${item.sha256}`));
    const removedNow = removedIds();
    const clearedAt = time(register.clearedAt);
    const lostAt = time(register.lostAt);
    const conflicted = new Map();
    const byId = new Map(next.entries.map((entry) => [String(entry.id), entry]));
    const nextKnown = [];
    const candidates = [];
    // The first entry with an id wins inside scan-snapshots.json too.
    const firstInFile = new Map();
    for (const item of result.value) {
      if (!isPlainObject(item) || !isId(item.id) || !isPlainObject(item.result)) {
        // Not a report: left in scan-snapshots.json, not copied.
        changes.invalidLegacy += 1;
        continue;
      }
      const digest = sha256(Buffer.from(JSON.stringify(item), "utf8"));
      nextKnown.push({ id: item.id, sha256: digest });
      const first = firstInFile.get(String(item.id));
      if (first !== undefined) {
        if (first !== digest) {
          onEvent({ type: "scan-legacy-conflict", id: String(item.id), kept: "first entry" });
          changes.conflicts += 1;
          conflicted.set(String(item.id), digest);
        }
        continue;
      }
      firstInFile.set(String(item.id), digest);
      if (known.has(`${item.id}\u0000${digest}`)) continue;
      const date = item.date ?? item.result?.finishedAt;
      if (removedNow.has(String(item.id)) || (register.clearedAt && time(date) <= clearedAt) || (register.lostAt && time(date) <= lostAt)) continue;
      const stored = byId.get(String(item.id));
      if (stored) {
        if (stored.sha256 !== digest) {
          // The older version holds a different report with an id already
          // stored here: the stored one stays; the other remains in
          // scan-snapshots.json, untouched.
          onEvent({ type: "scan-legacy-conflict", id: String(item.id), kept: "scans/" });
          changes.conflicts += 1;
          conflicted.set(String(item.id), digest);
        }
        continue;
      }
      candidates.push({ item, digest });
    }
    // Only entries that retention would keep are written.
    const proposed = [...next.entries, ...candidates.map(({ item, digest }) => ({ ...indexEntry(item, digest, 0, "legacy"), candidate: true }))];
    const { kept } = await applyRetention(proposed);
    const keptIds = new Set(kept.filter((entry) => entry.candidate).map((entry) => String(entry.id)));
    for (const { item } of candidates) {
      if (!keptIds.has(String(item.id))) continue;
      const entry = await writeSnapshot(item, "legacy");
      next.entries.push(entry);
      byId.set(String(entry.id), entry);
      changes.imported += 1;
      await hook("afterImport", item.id);
    }
    // Another report with the same id exists in scan-snapshots.json: the one
    // kept here can still be opened, but the quarantine does not check items
    // against it (see load({ verified })).
    next.entries = next.entries.map((entry) => {
      const other = conflicted.get(String(entry.id));
      return other && !entry.conflict ? { ...entry, conflict: { otherSha256: other, detectedAt: now().toISOString() } } : entry;
    });
    next.legacy = { ...marker, known: nextKnown };
    changes.legacyChecked = true;
  }

  async function prepare() {
    await safeDir();
    // Interrupted writes of the index itself (durable-store rules).
    await store().sweepTemporaryFiles();
    const names = (await fs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name);
    await sweepTemporaries(names);
    const loaded = await readIndex();
    const next = loaded.value ? structuredClone(loaded.value) : emptyIndex();
    if (next.format > FORMAT) {
      // Written by a newer version: used as it is, never rewritten.
      index = next;
      onEvent({ type: "scan-index-newer", format: next.format });
      return;
    }
    next.legacy ||= { known: [] };
    const registerState = await readRegister(loaded);
    register = registerState.value;
    if (registerState.create) await store().writeJson(REMOVED, register);
    const changes = { adopted: 0, imported: 0, conflicts: 0, invalidLegacy: 0, completedClear: 0, preserved: 0, legacyChecked: false };
    const removedNow = removedIds();
    const removeAfterWrite = [];
    // Recorded as removed, but the index was not updated yet: completed.
    const pendingRemoval = next.entries.filter((entry) => removedNow.has(String(entry.id)));
    next.entries = next.entries.filter((entry) => !removedNow.has(String(entry.id)));
    removeAfterWrite.push(...pendingRemoval.map((entry) => entry.id));
    changes.completedClear += pendingRemoval.length;
    const listed = new Set([...next.entries, ...pendingRemoval].map((entry) => snapshotFileName(entry.id)));
    const files = (await fs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() && SNAPSHOT_FILE.test(entry.name)).map((entry) => entry.name);
    for (const name of files) {
      if (listed.has(name)) continue;
      const snapshot = await readSnapshotFile(name).catch((error) => error);
      if (snapshot instanceof Error) {
        if (snapshot.kind === "missing") continue;
        await moveToRecovery(name, `snapshot not in the index and unusable: ${snapshot.message}`);
        changes.preserved += 1;
        continue;
      }
      if (removedNow.has(String(snapshot.entry.id))) {
        // Removed (clear or retention); interrupted before this file.
        removeAfterWrite.push(snapshot.entry.id);
        changes.completedClear += 1;
        continue;
      }
      // Written completely, but the index was not updated (or was rebuilt).
      next.entries.push(indexEntry(snapshot.entry, snapshot.sha256, snapshot.raw.length, "adopted"));
      changes.adopted += 1;
    }
    await importLegacy(next, changes);
    const { kept, dropped } = await applyRetention(next.entries);
    next.entries = kept;
    if (dropped.length) await recordRemoved(dropped, "retention");
    const changed = !loaded.value || changes.adopted || changes.imported || changes.legacyChecked || dropped.length || pendingRemoval.length;
    if (changed && !(loaded.value && JSON.stringify(loaded.value) === JSON.stringify(next))) await writeIndex(next);
    else index = next;
    for (const id of [...removeAfterWrite, ...dropped.map((entry) => entry.id)]) await removeSnapshotFile(id);
    const present = new Set((await fs.readdir(dir)).filter((name) => SNAPSHOT_FILE.test(name)));
    for (const entry of index.entries) {
      if (!present.has(snapshotFileName(entry.id))) unavailable.add(String(entry.id));
    }
    if (changes.adopted || changes.imported || changes.conflicts || changes.completedClear || changes.preserved || dropped.length || loaded.rebuilt) {
      onEvent({ type: "scan-store-prepared", ...changes, dropped: dropped.length, rebuilt: Boolean(loaded.rebuilt), fresh: Boolean(loaded.fresh) });
    }
  }

  // Runs once (again after a failure): sweep, index, adoption, import.
  function ready() {
    readyPromise ||= enqueue(prepare).catch((error) => {
      readyPromise = null;
      throw error;
    });
    return readyPromise;
  }

  function assertWritable() {
    if (index.format > FORMAT) throw new AppError("scans.newerFormat");
  }

  // Stores the snapshot of a finished scan.
  async function save(result) {
    await ready();
    return enqueue(async () => {
      assertWritable();
      await safeDir();
      const snapshot = { id: result.id, date: result.finishedAt, drive: result.drive?.letter || "", result };
      const indexed = index.entries.find((item) => String(item.id) === String(snapshot.id)) || null;
      const entry = await writeSnapshot(snapshot, "scan", indexed);
      if (indexed) return entry;
      await hook("beforeIndex", entry.id);
      if (removedIds().has(String(entry.id))) {
        // Stored again after being removed: no longer a removed report.
        const next = { ...register, removed: register.removed.filter((item) => String(item.id) !== String(entry.id)) };
        await store().writeJson(REMOVED, next);
        register = next;
      }
      const { kept, dropped } = await applyRetention([entry, ...index.entries]);
      if (dropped.length) await recordRemoved(dropped, "retention");
      await writeIndex({ ...index, entries: kept });
      unavailable.delete(String(entry.id));
      for (const item of dropped) await removeSnapshotFile(item.id);
      return entry;
    });
  }

  function findEntry(id) {
    return index.entries.find((entry) => String(entry.id) === String(id))
      || index.entries.find((entry) => entry.resultId !== undefined && String(entry.resultId) === String(id))
      || null;
  }

  // The stored snapshot ({id, date, drive, result, ...}) or null. verified:
  // for safety checks (the quarantine), a report whose id has another report
  // in scan-snapshots.json is not used, since the two versions disagree.
  async function load(id, { verified = false } = {}) {
    await ready();
    const entry = findEntry(id);
    if (!entry) return null;
    if (verified && entry.conflict) {
      onEvent({ type: "scan-snapshot-conflict-refused", id: String(entry.id) });
      return null;
    }
    const fileName = snapshotFileName(entry.id);
    try {
      const snapshot = await readSnapshotFile(fileName, { id: entry.id, sha: entry.sha256 });
      unavailable.delete(String(entry.id));
      return snapshot.entry;
    } catch (error) {
      if (!error.kind) throw error;
      unavailable.add(String(entry.id));
      if (error.kind === "damaged") {
        const raw = await fs.readFile(path.join(dir, fileName)).catch(() => null);
        if (raw) await copyToRecovery(fileName, raw, error.message);
      }
      onEvent({ type: "scan-snapshot-unavailable", id: String(entry.id), kind: error.kind, reason: error.message });
      return null;
    }
  }

  // What the history needs: which reports can be opened.
  async function list() {
    await ready();
    return index.entries.map((entry) => ({ id: entry.id, resultId: entry.resultId, date: entry.date, drive: entry.drive, available: !unavailable.has(String(entry.id)), conflict: Boolean(entry.conflict) }));
  }

  // Clears every stored snapshot (the user's "Clear history"). removed.json
  // is written first (cleared ids and clearedAt), then the index: an
  // interrupted clear is completed at the next start, and the cleared reports
  // are never imported again, even if the index is lost.
  async function clear() {
    await ready();
    return enqueue(async () => {
      assertWritable();
      await safeDir();
      const ids = index.entries.map((entry) => entry.id);
      await recordRemoved(index.entries, "cleared", { clearedAt: now().toISOString() });
      await writeIndex({ ...index, entries: [] });
      await hook("afterClearIndex");
      for (const id of ids) await removeSnapshotFile(id);
      // The backup holds the cleared entries.
      await fs.rm(path.join(dir, `${INDEX}.bak`), { force: true });
      unavailable.clear();
    });
  }

  function flush() {
    return queue.then(() => (indexStore ? indexStore.flush() : undefined));
  }

  return { ready, save, load, list, clear, flush, dir };
}

module.exports = { createScanStore, snapshotFileName };
