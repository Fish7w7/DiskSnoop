"use strict";

// Durable JSON files in the DiskSnoop data folder.
//
// Writing a file (writeJson):
//   1. The new content is serialized first: if that fails, nothing on disk
//      changes.
//   2. It is written to "<name>-<uuid>.tmp" (a new file, never an existing
//      one) and flushed with fsync (FlushFileBuffers on Windows) before the
//      file is closed.
//   3. The current file, if valid, is kept as "<name>.bak" (a hard link: no
//      data is copied; a copy where links are not supported).
//   4. The temporary file replaces "<name>" with one rename. Renames refused
//      because Windows or an antivirus holds the file (EPERM, EACCES, EBUSY)
//      are retried for a few seconds.
// If any step fails, "<name>" keeps its previous content and the temporary
// file is removed. A crash at any step leaves "<name>" either with the old or
// the new content, plus maybe a temporary file, which the next start
// classifies (sweepTemporaryFiles).
//
// fsync is not an absolute guarantee: a disk or controller that acknowledges
// writes it has not stored can still lose them on power loss. Windows does
// not let Node flush a folder, so the rename itself relies on NTFS metadata
// journaling.
//
// Writes to one file are serialized in this process. Read-modify-write
// sequences use update(), which runs inside the same queue, so concurrent
// updates are not lost. Only the process that holds the single-instance lock
// uses this store.
//
// Reading: a file that exists but cannot be parsed is copied to
// "Recovery/" before anything can overwrite it, and the reader falls back to
// "<name>.bak" when the caller allows it.

const fsPromises = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const RETRYABLE_RENAME = new Set(["EPERM", "EACCES", "EBUSY"]);

// Structure each managed file must have before a temporary can become it.
// Valid JSON is not enough: a temporary is only promoted when it is what the
// app itself would have written.
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isRecordList = (value) => Array.isArray(value) && value.every(isPlainObject);
const STRUCTURE = {
  "settings.json": isPlainObject,
  "update-state.json": isPlainObject,
  "window-state.json": isPlainObject,
  "history.json": isRecordList,
  "scan-snapshots.json": isRecordList,
  // Every record needs a unique id and the path of the stored item. The
  // original path can be empty: items found in the quarantine folder without
  // a record are listed with originalPath "" (no restore, only deletion).
  "quarantine.json": (value) => isRecordList(value)
    && value.every((record) => ((typeof record.id === "string" && record.id !== "") || Number.isFinite(record.id)) && typeof record.originalPath === "string" && typeof record.quarantinePath === "string" && record.quarantinePath !== "")
    && new Set(value.map((record) => record.id)).size === value.length
};
const RENAME_DELAYS_MS = [20, 40, 80, 160, 320, 640, 1000, 1000];
const RECOVERY_DIR = "Recovery";
// Temporary names this store gives the files it manages (the keys of
// STRUCTURE by default). The same pattern was used by 1.14.x, so its
// leftovers are recognized too.
const TEMP_PATTERN = /^(.+\.json)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.tmp$/i;
const HANDOFF_PATTERN = /^recheck-(?:request|result)-[0-9a-f-]+\.json$/i;
const HANDOFF_MAX_AGE_MS = 10 * 60 * 1000;

class CorruptFileError extends Error {
  constructor(fileName, cause) {
    super(`${fileName} could not be parsed`, { cause });
    this.code = "EDISKSNOOP_CORRUPT";
    this.fileName = fileName;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stableText(value) {
  return JSON.stringify(value, null, 2);
}

// structure: the files this store manages and the shape each must have to be
// promoted from a temporary (default: the files of the data folder).
function createDurableStore({ dir, fs = fsPromises, syncFs = fsSync, hooks = {}, onEvent = () => {}, renameDelays = RENAME_DELAYS_MS, now = () => new Date(), structure = STRUCTURE } = {}) {
  if (!dir) throw new Error("dir is required");
  const managedFiles = new Set(Object.keys(structure));
  const queues = new Map();
  const syncGenerations = new Map();
  // Temporary files of writes in progress in this process: never swept.
  const inFlight = new Set();
  const filePath = (name) => path.join(dir, name);
  const hook = async (step, name) => {
    if (hooks[step]) await hooks[step](name);
  };

  function enqueue(name, task) {
    const previous = queues.get(name) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    const tail = run.catch(() => {});
    queues.set(name, tail);
    tail.then(() => {
      if (queues.get(name) === tail) queues.delete(name);
    });
    return run;
  }

  async function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(from, to);
        return attempt;
      } catch (error) {
        if (!RETRYABLE_RENAME.has(error.code) || attempt >= renameDelays.length) throw error;
        await delay(renameDelays[attempt]);
      }
    }
  }

  async function parseFile(name) {
    let raw;
    try {
      raw = await fs.readFile(filePath(name), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { exists: false };
      throw error;
    }
    try {
      if (!raw.trim()) throw new Error("empty file");
      return { exists: true, value: JSON.parse(raw), raw };
    } catch (error) {
      return { exists: true, corrupt: new CorruptFileError(name, error), raw };
    }
  }

  // Keeps a copy of an unreadable file, once per content, before it can be
  // replaced. Returns the copy's path, or "" if it could not be made.
  async function preserveCorrupt(name, raw) {
    const digest = crypto.createHash("sha256").update(raw ?? "").digest("hex").slice(0, 16);
    const target = path.join(dir, RECOVERY_DIR, `${name}.corrupt-${digest}`);
    try {
      await fs.mkdir(path.join(dir, RECOVERY_DIR), { recursive: true });
      await fs.copyFile(filePath(name), target, fsSync.constants.COPYFILE_EXCL);
      onEvent({ type: "corrupt-file-preserved", file: name, copy: target });
    } catch (error) {
      if (error.code !== "EEXIST") {
        onEvent({ type: "corrupt-file-copy-failed", file: name, error: error.message });
        return "";
      }
    }
    return target;
  }

  // Reads "<name>". allowBackup: when "<name>" is unreadable, use
  // "<name>.bak" if it is valid. validate: extra shape check.
  async function read(name, { allowBackup = true, validate = () => true } = {}) {
    const main = await parseFile(name);
    if (!main.exists) return { exists: false };
    if (!main.corrupt && validate(main.value)) return { exists: true, value: main.value, source: "file" };
    const corrupt = main.corrupt || new CorruptFileError(name, new Error("unexpected format"));
    const copy = await preserveCorrupt(name, main.raw);
    if (allowBackup) {
      const backup = await parseFile(`${name}.bak`);
      if (backup.exists && !backup.corrupt && validate(backup.value)) {
        onEvent({ type: "restored-from-backup", file: name, corruptCopy: copy });
        return { exists: true, value: backup.value, source: "backup", corruptCopy: copy };
      }
    }
    onEvent({ type: "unreadable-file", file: name, corruptCopy: copy });
    return { exists: true, corrupt, corruptCopy: copy };
  }

  async function readJson(name, fallback, options) {
    const result = await read(name, options);
    return result.exists && !result.corrupt ? result.value : fallback;
  }

  async function keepBackup(name) {
    const current = filePath(name);
    const backup = filePath(`${name}.bak`);
    try {
      const parsed = await parseFile(name);
      // Only a valid file becomes the backup; a corrupt one is in Recovery/.
      if (!parsed.exists || parsed.corrupt) return;
      await fs.rm(backup, { force: true });
      try {
        await fs.link(current, backup);
      } catch (error) {
        if (error.code === "EEXIST") throw error;
        await fs.copyFile(current, backup);
      }
    } catch (error) {
      // The write itself is still safe; only the extra copy is missing.
      onEvent({ type: "backup-failed", file: name, error: error.message });
    }
  }

  async function writeNow(name, value, { backup = true } = {}) {
    const text = stableText(value);
    if (text === undefined) throw new TypeError(`${name}: value is not serializable`);
    const generation = syncGenerations.get(name) || 0;
    await fs.mkdir(dir, { recursive: true });
    const temporary = filePath(`${name}-${crypto.randomUUID()}.tmp`);
    let handle = null;
    inFlight.add(path.basename(temporary).toLowerCase());
    try {
      handle = await fs.open(temporary, "wx");
      await handle.writeFile(text, "utf8");
      await hook("afterTempWrite", name);
      await handle.sync();
      await handle.close();
      handle = null;
      await hook("afterTempSync", name);
      if ((syncGenerations.get(name) || 0) !== generation) {
        // A synchronous final save (writeJsonSync) superseded this write.
        await fs.rm(temporary, { force: true });
        return value;
      }
      if (backup) await keepBackup(name);
      await hook("afterBackup", name);
      const retries = await renameWithRetry(temporary, filePath(name));
      if (retries) onEvent({ type: "rename-retried", file: name, retries });
      await hook("afterRename", name);
      return value;
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    } finally {
      inFlight.delete(path.basename(temporary).toLowerCase());
    }
  }

  function writeJson(name, value, options) {
    return enqueue(name, () => writeNow(name, value, options));
  }

  // Read-modify-write inside the file's queue. mutate(current) returns the
  // new value; returning undefined leaves the file unchanged.
  function update(name, mutate, { fallback, ...readOptions } = {}) {
    return enqueue(name, async () => {
      const current = await read(name, readOptions);
      if (current.corrupt) throw current.corrupt;
      const base = current.exists ? current.value : typeof fallback === "function" ? fallback() : fallback;
      const next = await mutate(base);
      if (next === undefined) return base;
      await writeNow(name, next);
      return next;
    });
  }

  // For the final save while the app closes, when async work may not finish.
  // Same steps, synchronous; a pending asynchronous write of the same file
  // will not replace it.
  function writeJsonSync(name, value) {
    const text = stableText(value);
    syncGenerations.set(name, (syncGenerations.get(name) || 0) + 1);
    syncFs.mkdirSync(dir, { recursive: true });
    const temporary = filePath(`${name}-${crypto.randomUUID()}.tmp`);
    try {
      const fd = syncFs.openSync(temporary, "wx");
      try {
        syncFs.writeFileSync(fd, text, "utf8");
        syncFs.fsyncSync(fd);
      } finally {
        syncFs.closeSync(fd);
      }
      syncFs.renameSync(temporary, filePath(name));
    } catch (error) {
      try {
        syncFs.rmSync(temporary, { force: true });
      } catch (cleanupError) {
        onEvent({ type: "temporary-cleanup-failed", file: name, error: cleanupError.message });
      }
      throw error;
    }
    return value;
  }

  // Waits for queued writes (all files, or one).
  async function flush(name) {
    const pending = name ? [queues.get(name)] : [...queues.values()];
    await Promise.all(pending.filter(Boolean));
  }

  async function moveToRecovery(name, reason) {
    const target = path.join(dir, RECOVERY_DIR, name);
    try {
      await fs.mkdir(path.join(dir, RECOVERY_DIR), { recursive: true });
      await fs.rename(filePath(name), target);
      onEvent({ type: "temporary-preserved", file: name, reason, movedTo: target });
      return "preserved";
    } catch (error) {
      onEvent({ type: "temporary-preserved", file: name, reason, movedTo: "", error: error.message });
      return "kept";
    }
  }

  // Classifies leftovers of interrupted writes. Run once at startup, before
  // any write, in the process that holds the single-instance lock. Files that
  // do not match DiskSnoop's exact names are never touched.
  async function sweepTemporaryFiles({ updatesDir = "", downloadInProgress = false } = {}) {
    const report = [];
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return report;
      throw error;
    }
    // Newest first: when a file is missing, its newest complete temporary
    // becomes the file (see classifyTemporary).
    const modified = new Map();
    for (const entry of entries) {
      if (entry.isFile() && TEMP_PATTERN.test(entry.name)) modified.set(entry.name, (await fs.stat(filePath(entry.name)).catch(() => null))?.mtimeMs || 0);
    }
    entries.sort((a, b) => (modified.get(b.name) || 0) - (modified.get(a.name) || 0));
    // Missing files for which a temporary was already examined: only the
    // newest complete temporary may become the file, never an older one.
    const examined = new Set();
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const match = entry.name.match(TEMP_PATTERN);
      if (match && managedFiles.has(match[1].toLowerCase()) && !inFlight.has(entry.name.toLowerCase())) {
        report.push({ file: entry.name, ...(await classifyTemporary(entry.name, match[1], examined)) });
        continue;
      }
      if (HANDOFF_PATTERN.test(entry.name)) {
        // Elevated recheck request/result: only lists of paths to measure,
        // never needed to recover anything. Recent ones may still be in use.
        const stat = await fs.stat(filePath(entry.name)).catch(() => null);
        if (stat && now().getTime() - stat.mtimeMs > HANDOFF_MAX_AGE_MS) {
          await fs.rm(filePath(entry.name), { force: true });
          report.push({ file: entry.name, action: "removed", reason: "stale elevated recheck handoff" });
        } else {
          report.push({ file: entry.name, action: "kept", reason: "recent elevated recheck handoff" });
        }
      }
    }
    if (updatesDir && !downloadInProgress) {
      const downloads = await fs.readdir(updatesDir, { withFileTypes: true }).catch(() => []);
      for (const entry of downloads) {
        if (!entry.isFile() || !/\.download$/i.test(entry.name)) continue;
        // An update download that never finished: unverified, so it is never
        // opened; the update is downloaded again when needed.
        await fs.rm(path.join(updatesDir, entry.name), { force: true });
        report.push({ file: path.join(path.basename(updatesDir), entry.name), action: "removed", reason: "unfinished, unverified update download" });
      }
    }
    for (const item of report) {
      if (item.action === "removed") onEvent({ type: "temporary-removed", file: item.file, reason: item.reason });
    }
    return report;
  }

  async function classifyTemporary(name, target, examined = new Set()) {
    const temporary = await parseFile(name);
    const current = await parseFile(target);
    const targetUsable = current.exists && !current.corrupt;
    if (temporary.corrupt) {
      // Interrupted before the content was complete: it was never the
      // committed file, so it holds nothing the app relied on.
      if (targetUsable) {
        await fs.rm(filePath(name), { force: true });
        return { action: "removed", reason: "incomplete write; the file it was replacing is intact" };
      }
      return { action: await moveToRecovery(name, "incomplete write and the file it was replacing is missing or unreadable"), reason: "ambiguous" };
    }
    if (!current.exists) {
      // The first write of this file never completed its rename: the
      // complete temporary is the only copy of that data, so it becomes the
      // file, if it has the file's structure and no newer temporary of the
      // same file was found. Quarantine records then go through the usual
      // reconciliation (pending moves are checked against the disk).
      const key = target.toLowerCase();
      const newest = !examined.has(key);
      examined.add(key);
      const structured = (structure[key] || (() => false))(temporary.value);
      if (!newest || !structured) {
        return { action: await moveToRecovery(name, newest ? "complete write of a missing file, but its structure is not valid" : "an older write of a missing file; a newer one was examined first"), reason: "ambiguous" };
      }
      await fs.rename(filePath(name), filePath(target));
      onEvent({ type: "temporary-promoted", file: name, target });
      return { action: "promoted", reason: "complete write of a file that did not exist yet" };
    }
    if (targetUsable && current.raw === temporary.raw) {
      await fs.rm(filePath(name), { force: true });
      return { action: "removed", reason: "same content as the committed file" };
    }
    if (target.toLowerCase() !== "quarantine.json" && targetUsable) {
      const [tempStat, targetStat] = await Promise.all([fs.stat(filePath(name)), fs.stat(filePath(target))]);
      if (tempStat.mtimeMs < targetStat.mtimeMs) {
        await fs.rm(filePath(name), { force: true });
        return { action: "removed", reason: "older than a later successful write" };
      }
    }
    // A complete write that never replaced the file. Quarantine records are
    // always kept; other files too when it is not clearly superseded.
    return { action: await moveToRecovery(name, "complete write that was never committed"), reason: "ambiguous" };
  }

  // Lasting copy of "<name>" as it is now, in Recovery/<name>.<label>-<hash>
  // (one per content), flushed to disk before returning. Used before a file
  // is first rewritten in a new format. Throws if the copy cannot be made;
  // returns "" when the file does not exist.
  function preserveCopy(name, label) {
    return enqueue(name, async () => {
      let raw;
      try {
        raw = await fs.readFile(filePath(name));
      } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
      }
      const digest = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
      const target = path.join(dir, RECOVERY_DIR, `${name}.${label}-${digest}`);
      await fs.mkdir(path.join(dir, RECOVERY_DIR), { recursive: true });
      const temporary = `${target}.${crypto.randomUUID()}.partial`;
      try {
        const handle = await fs.open(temporary, "wx");
        try {
          await handle.writeFile(raw);
          await handle.sync();
        } finally {
          await handle.close();
        }
        // An existing copy with this hash holds the same content: keep it.
        await fs.link(temporary, target).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
      } finally {
        await fs.rm(temporary, { force: true });
      }
      const copy = await fs.readFile(target);
      if (!copy.equals(raw)) throw new Error(`copy of ${name} does not match`);
      onEvent({ type: "copy-preserved", file: name, copy: target });
      return target;
    });
  }

  return { read, readJson, writeJson, writeJsonSync, update, flush, sweepTemporaryFiles, preserveCopy, filePath, RECOVERY_DIR };
}

module.exports = { createDurableStore, RENAME_DELAYS_MS, RETRYABLE_RENAME };
