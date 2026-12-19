"use strict";

// Native engine: reads the folder listings that disksnoop-engine.exe sends
// (engine/src/main.rs; protocol in docs/MOTOR-NATIVO.md). One process per
// scan root. The process is read-only and sends folders in the order the
// scanner asks for them, so each request is normally answered by the next
// frame; nothing is sent back to it after the first request.

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EngineError } = require("./contract");
const { verifyEngineBinary } = require("./engine-binary");

const PROTOCOL = 1;
const HEADER_BYTES = 8;
const FOLDER_HEADER_BYTES = 24;
const ENTRY_BYTES = 80;
const MAX_FRAME_BYTES = 1024 * 1024 * 1024;
// Received and not yet used: above it the pipe is paused, and the engine in
// turn stops reading ahead.
const MAX_QUEUED_BYTES = 1024 * 1024;
// The engine sends a heartbeat every second while it waits for the disk.
const SILENCE_TIMEOUT_MS = 30000;
// Most of the cost is Windows answering one query per file. Above 4 threads
// the scan is little faster and uses more CPU than the compatibility engine
// (docs/benchmarks/2026-12-18-motor-nativo.md).
const DEFAULT_THREADS = Math.min(4, Math.max(1, os.availableParallelism() - 1));
const YIELD_AFTER_MS = 20;
const FRAME = { hello: 1, folder: 2, heartbeat: 3, end: 4, fatal: 5 };
const KIND = { link: 1, directory: 2, file: 4, cloud: 16, remote: 32 };
const ATTRIBUTE_DIRECTORY = 0x10;
const ATTRIBUTE_REPARSE = 0x400;
const TAG_MOUNT_POINT = 0xa0000003;

// Windows errors with the codes Node's fs uses for them, so that reports say
// the same with both engines.
const ERROR_CODES = new Map([
  [2, "ENOENT"], [3, "ENOENT"], [5, "EPERM"], [19, "EROFS"], [21, "EBUSY"], [23, "EIO"], [32, "EBUSY"], [33, "EBUSY"],
  [38, "EOF"], [55, "EIO"], [87, "EINVAL"], [123, "ENOENT"], [161, "ENOENT"], [206, "ENAMETOOLONG"], [267, "ENOENT"],
  [1117, "EIO"], [1392, "EIO"], [1393, "EIO"], [1920, "EACCES"], [1921, "ELOOP"]
]);

function pathError(code) {
  const error = new Error(ERROR_CODES.get(code) || `WIN32_${code}`);
  error.code = error.message;
  return error;
}

class NativeStat {
  constructor(entry, dev) {
    const { f64, u32 } = entry.folder;
    const at = entry.at;
    this.dev = dev;
    this.size = entry.kind & KIND.directory ? 0 : f64[at];
    this.allocated = f64[at + 1];
    this.ino = f64[at + 2];
    this.mtimeMs = f64[at + 3];
    this.ctimeMs = f64[at + 4];
    this.birthtimeMs = f64[at + 5];
    this.nlink = u32[at * 2 + 16];
    this.kind = entry.kind;
  }

  get mtime() { return new Date(Math.round(this.mtimeMs)); }
  get cloud() { return (this.kind & KIND.cloud) !== 0; }
  get remoteList() { return (this.kind & KIND.remote) !== 0 && this.isDirectory(); }
  isSymbolicLink() { return (this.kind & KIND.link) !== 0; }
  isDirectory() { return (this.kind & KIND.directory) !== 0; }
  isFile() { return (this.kind & KIND.file) !== 0; }
}

class NativeEntry {
  constructor(folder, at, name) {
    this.folder = folder;
    this.at = at;
    this.name = name;
  }

  get kind() { return this.folder.u32[this.at * 2 + 14]; }
  get listed() { return this.folder.u32[this.at * 2 + 15]; }
  get error() { return this.folder.u32[this.at * 2 + 17]; }
  isDirectory() { return (this.listed & (ATTRIBUTE_DIRECTORY | ATTRIBUTE_REPARSE)) === ATTRIBUTE_DIRECTORY; }
  isFile() { return (this.listed & (ATTRIBUTE_DIRECTORY | ATTRIBUTE_REPARSE)) === 0; }
  exactId() { return new BigUint64Array(this.folder.buffer, (this.at + 6) * 8, 1)[0]; }
}

// A folder frame: header (6 x u32), entries (ENTRY_BYTES each), names
// (UTF-16: the folder's own name, then every entry's).
function parseFolder(buffer) {
  if (buffer.byteLength < FOLDER_HEADER_BYTES || buffer.byteLength % 2) throw new EngineError("ENGINE_PROTOCOL", "folder frame too short");
  const aligned = buffer.byteLength - (buffer.byteLength % 8);
  const u32 = new Uint32Array(buffer, 0, aligned / 4);
  const f64 = new Float64Array(buffer, 0, aligned / 8);
  const [depth, error, count, ownUnits, nameUnits] = u32;
  const namesAt = FOLDER_HEADER_BYTES + count * ENTRY_BYTES;
  if (namesAt + nameUnits * 2 !== buffer.byteLength) throw new EngineError("ENGINE_PROTOCOL", "folder frame length");
  const names = Buffer.from(buffer, namesAt, nameUnits * 2).toString("utf16le");
  const folder = { buffer, u32, f64, depth, error, name: names.slice(0, ownUnits), entries: new Array(count) };
  let nameAt = ownUnits;
  for (let index = 0; index < count; index += 1) {
    const at = 3 + index * (ENTRY_BYTES / 8);
    const end = nameAt + u32[at * 2 + 19];
    if (end === nameAt || end > nameUnits) throw new EngineError("ENGINE_PROTOCOL", "entry name");
    folder.entries[index] = new NativeEntry(folder, at, names.slice(nameAt, end));
    nameAt = end;
  }
  if (nameAt !== nameUnits) throw new EngineError("ENGINE_PROTOCOL", "entry names");
  return folder;
}

function encodeRequest({ root, ignoredPaths, threads }) {
  const texts = [root, ...ignoredPaths].map((text) => Buffer.from(text, "utf16le"));
  const parts = [Buffer.alloc(8)];
  parts[0].writeUInt32LE(threads, 0);
  parts[0].writeUInt32LE(texts.length, 4);
  for (const text of texts) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(text.length / 2);
    parts.push(length, text);
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write("DSEQ", 0, "latin1");
  header.writeUInt32LE(PROTOCOL, 4);
  header.writeUInt32LE(body.length, 8);
  return Buffer.concat([header, body]);
}

// Splits the byte stream into frames. Each payload gets its own aligned
// buffer, read in place afterwards.
function createFrameReader(onFrame) {
  const header = Buffer.alloc(HEADER_BYTES);
  let headerFilled = 0;
  let payload = null;
  let payloadFilled = 0;
  return (chunk) => {
    let at = 0;
    while (at < chunk.length || (payload && payloadFilled === payload.length)) {
      if (!payload) {
        const take = Math.min(HEADER_BYTES - headerFilled, chunk.length - at);
        chunk.copy(header, headerFilled, at, at + take);
        headerFilled += take;
        at += take;
        if (headerFilled < HEADER_BYTES) return;
        const length = header.readUInt32LE(0);
        if (length > MAX_FRAME_BYTES) throw new EngineError("ENGINE_PROTOCOL", "frame length");
        payload = Buffer.from(new ArrayBuffer(length));
        payloadFilled = 0;
      }
      const take = Math.min(payload.length - payloadFilled, chunk.length - at);
      chunk.copy(payload, payloadFilled, at, at + take);
      payloadFilled += take;
      at += take;
      if (payloadFilled < payload.length) return;
      const complete = payload;
      payload = null;
      headerFilled = 0;
      onFrame(header.readUInt32LE(4), complete);
    }
  };
}

function createNativeEngine({ enginePath, ignoredPaths = [], threads = DEFAULT_THREADS, verify = verifyEngineBinary, silenceTimeoutMs = SILENCE_TIMEOUT_MS }) {
  let child = null;
  let dev = 0;
  let queue = [];
  let queuedBytes = 0;
  let ended = false;
  let failure = null;
  let waiting = null;
  let silence = null;
  let lastYield = 0;
  const usage = { cpuMs: 0, peakWorkingSetBytes: 0 };

  function wake() {
    const resume = waiting;
    waiting = null;
    resume?.();
  }

  function fail(error) {
    failure ||= error instanceof EngineError ? error : new EngineError("ENGINE_FAILED", error?.message);
    wake();
  }

  function onFrame(kind, payload, greeted) {
    if (kind === FRAME.fatal) throw new EngineError("ENGINE_FATAL", payload.toString("utf8").slice(0, 300));
    if (kind === FRAME.hello) {
      if (payload.length < 4 || payload.readUInt32LE(0) !== PROTOCOL) throw new EngineError("ENGINE_PROTOCOL", "protocol version");
      greeted.done = true;
      return;
    }
    if (!greeted.done) throw new EngineError("ENGINE_PROTOCOL", "no greeting");
    if (kind === FRAME.heartbeat) return;
    if (kind === FRAME.end) {
      if (payload.length !== 24) throw new EngineError("ENGINE_PROTOCOL", "end frame");
      usage.cpuMs += payload.readDoubleLE(8);
      usage.peakWorkingSetBytes = Math.max(usage.peakWorkingSetBytes, payload.readDoubleLE(16));
      ended = true;
      return;
    }
    if (kind !== FRAME.folder || ended) throw new EngineError("ENGINE_PROTOCOL", `frame ${kind}`);
    queue.push(payload.buffer);
    queuedBytes += payload.length;
  }

  function stop() {
    clearTimeout(silence);
    const running = child;
    child = null;
    queue = [];
    queuedBytes = 0;
    if (!running) return;
    running.stdout.removeAllListeners("data");
    // The listener stays: a killed process may still emit "error".
    running.stdout.destroy();
    running.stdin.destroy();
    running.kill();
  }

  // The next folder, or null after the last one.
  async function nextFolder() {
    while (!queue.length) {
      if (failure) throw failure;
      if (ended) return null;
      const arrived = new Promise((resolve) => { waiting = resolve; });
      child?.stdout.resume();
      // Restarted by every chunk, heartbeats included.
      silence = setTimeout(() => fail(new EngineError("ENGINE_TIMEOUT")), silenceTimeoutMs);
      await arrived;
      clearTimeout(silence);
    }
    const buffer = queue.shift();
    queuedBytes -= buffer.byteLength;
    if (queuedBytes < MAX_QUEUED_BYTES / 2 && child?.stdout.isPaused()) child.stdout.resume();
    return parseFolder(buffer);
  }

  return {
    name: "native",
    measuresAllocated: true,

    async openRoot(rootPath, rootStat) {
      stop();
      ended = false;
      failure = null;
      // The walk never leaves the volume (links and mount points are not
      // followed), so every entry has the device number of the root.
      dev = rootStat.dev;
      // A root that is itself a mounted volume would be listed as the empty
      // folder under it: the compatibility engine reads it.
      const parent = path.dirname(rootPath);
      if (parent !== rootPath && (await fs.lstat(parent)).dev !== dev) throw new EngineError("ENGINE_MOUNTED_ROOT");
      await verify(enginePath);
      const process_ = spawn(enginePath, [], {
        cwd: path.dirname(enginePath),
        env: { SystemRoot: process.env.SystemRoot || "C:\\Windows" },
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true
      });
      child = process_;
      const greeted = { done: false };
      const read = createFrameReader((kind, payload) => onFrame(kind, payload, greeted));
      process_.on("error", (error) => { if (child === process_) fail(new EngineError("ENGINE_START", error.message)); });
      // "close": after every byte of stdout was delivered.
      process_.on("close", (code) => {
        if (child === process_ && !ended) fail(new EngineError("ENGINE_EXIT", `exit code ${code}`));
        if (child === process_) wake();
      });
      process_.stdin.on("error", () => {});
      process_.stdout.on("error", () => {});
      process_.stdout.on("data", (chunk) => {
        if (child !== process_ || failure) return;
        try {
          read(chunk);
        } catch (error) {
          fail(error);
          return;
        }
        if (queuedBytes > MAX_QUEUED_BYTES) process_.stdout.pause();
        silence?.refresh();
        if (queue.length || ended) wake();
      });
      // stdin stays open: closing it cancels the engine, so it also ends if
      // this process dies.
      process_.stdin.write(encodeRequest({ root: rootPath, ignoredPaths, threads }));
    },

    async readFolder(dirPath, depth) {
      // Buffered frames are answered without touching the event loop, which
      // also delivers cancel and pause: give it a turn now and then.
      if (Date.now() - lastYield > YIELD_AFTER_MS) {
        await new Promise(setImmediate);
        lastYield = Date.now();
      }
      const name = dirPath.slice(dirPath.lastIndexOf("\\") + 1);
      for (;;) {
        const folder = await nextFolder();
        if (!folder || folder.depth < depth) throw new EngineError("ENGINE_PROTOCOL", "folder order");
        // Folders the scanner skipped (ignored paths) and their subfolders.
        if (folder.depth > depth || folder.name !== name) continue;
        if (folder.error) throw pathError(folder.error);
        return folder.entries;
      }
    },

    stat(_fullPath, entry) {
      if (entry.error) throw pathError(entry.error);
      return new NativeStat(entry, dev);
    },

    exactStat: (_fullPath, entry, stat) => ({ dev: BigInt(dev), ino: entry.exactId(), size: BigInt(stat.size), nlink: BigInt(stat.nlink) }),
    // Junctions and mounted volumes have the same tag. readlink answers only
    // for a junction and refuses a volume name, without opening the volume.
    async isMountedVolume(fullPath, entry) {
      if (entry.folder.u32[entry.at * 2 + 18] !== TAG_MOUNT_POINT) return false;
      return fs.readlink(fullPath).then(() => false, (error) => error.code === "EINVAL");
    },

    // Only skipped folders may be left; the end frame proves that the engine
    // read the whole tree.
    async finishRoot() {
      while (await nextFolder());
    },
    closeRoot: stop,
    usage: () => usage,
    dispose: stop
  };
}

module.exports = { createFrameReader, createNativeEngine, encodeRequest, parseFolder };
