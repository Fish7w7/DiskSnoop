"use strict";

// Audit log (JSON Lines) with rotation.
//
// Retention: "audit-log.jsonl" is the active file. When an entry would take
// it past maxBytes (5 MB), it becomes "audit-log.1.jsonl", the older ones
// shift to .2, .3, .4 and the oldest (.4) is deleted: at most maxFiles (5)
// files including the active one, about 25 MB. Entries are never edited.
//
// Appends are serialized in one queue. Each entry is written with a single
// write and flushed (fdatasync) before append() resolves with
// { persisted: true }; until then it is pending (pendingCount()). An entry
// that failed resolves with { persisted: false, error }. A crash can lose
// pending entries and leave the last line incomplete; the next append starts
// on a new line, so earlier entries stay readable. fsync is not an absolute
// guarantee against loss on power failure.
//
// If a rotation step fails (for example, a log file open in an editor),
// entries keep going to the active file, which may then pass the limit, and
// rotation is tried again on the next append.

const fsPromises = require("node:fs/promises");
const path = require("node:path");

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 5;
const MAX_ENTRY_BYTES = 64 * 1024;
const RENAME_DELAYS_MS = [20, 60, 150, 400];

function fileName(index) {
  return index === 0 ? "audit-log.jsonl" : `audit-log.${index}.jsonl`;
}

// One line, never more than MAX_ENTRY_BYTES: long strings are shortened.
function serialize(entry) {
  let line = JSON.stringify(entry);
  if (Buffer.byteLength(line) + 1 <= MAX_ENTRY_BYTES) return `${line}\n`;
  const shortened = {};
  for (const [key, value] of Object.entries(entry)) {
    shortened[key] = typeof value === "string" && value.length > 2048 ? `${value.slice(0, 2048)}…` : value;
  }
  shortened.truncated = true;
  line = JSON.stringify(shortened);
  if (Buffer.byteLength(line) + 1 > MAX_ENTRY_BYTES) {
    line = JSON.stringify({ timestamp: entry.timestamp, action: entry.action, truncated: true });
  }
  return `${line}\n`;
}

function createAuditLog({ dir, fs = fsPromises, maxBytes = MAX_BYTES, maxFiles = MAX_FILES, renameDelays = RENAME_DELAYS_MS } = {}) {
  if (!dir) throw new Error("dir is required");
  let queue = Promise.resolve();
  let pending = 0;
  let size = null;
  let checkedTail = false;
  const active = path.join(dir, fileName(0));

  async function rename(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(from, to);
        return;
      } catch (error) {
        if (error.code === "ENOENT") return;
        if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= renameDelays.length) throw error;
        await new Promise((resolve) => setTimeout(resolve, renameDelays[attempt]));
      }
    }
  }

  async function rotate() {
    await fs.rm(path.join(dir, fileName(maxFiles - 1)), { force: true });
    for (let index = maxFiles - 1; index >= 1; index -= 1) {
      await rename(path.join(dir, fileName(index - 1)), path.join(dir, fileName(index)));
    }
    size = 0;
    checkedTail = true;
  }

  async function write(line) {
    await fs.mkdir(dir, { recursive: true });
    if (size === null) {
      size = await fs.stat(active).then((stat) => stat.size, () => 0);
    }
    const bytes = Buffer.byteLength(line);
    let rotationError = null;
    if (size > 0 && size + bytes > maxBytes) {
      try {
        await rotate();
      } catch (error) {
        rotationError = error;
      }
    }
    let prefix = "";
    if (!checkedTail && size > 0) {
      // A previous crash may have left an incomplete last line.
      const handle = await fs.open(active, "r");
      try {
        const last = Buffer.alloc(1);
        await handle.read(last, 0, 1, size - 1);
        if (last[0] !== 0x0a) prefix = "\n";
      } finally {
        await handle.close();
      }
    }
    checkedTail = true;
    const handle = await fs.open(active, "a");
    try {
      const data = Buffer.from(prefix + line, "utf8");
      await handle.write(data, 0, data.length);
      await handle.datasync();
      size += data.length;
    } finally {
      await handle.close();
    }
    return rotationError;
  }

  function append(entry) {
    const line = serialize(entry);
    pending += 1;
    const result = queue.then(() => write(line)).then(
      (rotationError) => (rotationError ? { persisted: true, rotationError: rotationError.message } : { persisted: true }),
      (error) => {
        // Unknown size after a failure: stat again next time.
        size = null;
        return { persisted: false, error: error.message };
      }
    ).finally(() => {
      pending -= 1;
    });
    queue = result;
    return result;
  }

  return {
    append,
    pendingCount: () => pending,
    flush: () => queue.then(() => {}),
    files: () => Array.from({ length: maxFiles }, (_, index) => path.join(dir, fileName(index)))
  };
}

module.exports = { createAuditLog, fileName, MAX_BYTES, MAX_FILES, MAX_ENTRY_BYTES };
