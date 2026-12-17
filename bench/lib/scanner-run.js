"use strict";

// Runs a DiskSnoop scanner (any version) through scanner-host.js with
// Electron's Node runtime, as the app forks it.

const path = require("node:path");
const { fork } = require("node:child_process");
const common = require("./common");

// Default settings of DiskSnoop 1.14.1 (main.js defaultSettings), with the
// protection checks reported as reliable so duplicate hashing runs as it
// does on a normal machine. No installed apps and no sync folders.
const SCAN_SETTINGS = {
  largeFileSize: 1024 ** 3,
  largeFolderSize: 2 * 1024 ** 3,
  duplicateFileSize: 50 * 1024 ** 2,
  verifyDuplicateHashes: true,
  oldFileDays: 90,
  detectNodeModules: true,
  detectBuildCaches: true,
  detectOldInstallers: true,
  detectOldDownloads: true,
  detectOldArchives: true,
  detectLogsAndTemps: true,
  ignoredPaths: [],
  includedPaths: [],
  installedRoots: [],
  syncRoots: [],
  syncRootsReliable: true,
  appInventoryReliable: true
};

// fileSystem: what the app reads from Win32_LogicalDisk for the volume. The
// F6 scanner identifies hard links only on NTFS; older scanners ignore it.
function runScanner({ scannerPath, root, keepResult = false, fileSystem = "NTFS", settings = {}, includedPaths, preload = "", exposeGc = false }) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, "scanner-host.js"), [], {
      execPath: common.electronExecutable(),
      // Node options of the parent (such as node --test's) are not Electron's.
      execArgv: exposeGc ? ["--expose-gc"] : [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", BENCH_SCANNER: scannerPath, BENCH_PRELOAD: preload },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      windowsHide: true
    });
    let metrics = null;
    let stderr = "";
    let startedAt = 0;
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("message", (message) => {
      if (message?.type === "bench-metrics") metrics = message.payload;
      if (message?.type === "error") reject(new Error(`Scanner error: ${message.payload?.error}`));
      if (message?.type === "done") {
        const wallMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const result = message.result;
        child.disconnect();
        resolve({
          wallMs,
          ...metrics,
          cpuMs: metrics ? metrics.userCpuMs + metrics.systemCpuMs : null,
          files: result.files,
          directories: result.directories,
          skipped: result.skipped,
          mappedBytes: result.mappedBytes,
          measurementVersion: result.measurementVersion || 1,
          measurement: result.measurement || null,
          candidates: result.candidates.length,
          largeFolders: result.largeFolders.length,
          duplicateGroups: result.duplicateGroups.length,
          entriesPerSecond: (result.files + result.directories) / (wallMs / 1000),
          ...(keepResult && { result })
        });
      }
    });
    child.on("exit", (code) => {
      if (code && code !== 0) reject(new Error(`Scanner exited with ${code}: ${stderr.slice(0, 500)}`));
    });
    child.on("error", reject);
    startedAt = process.hrtime.bigint();
    const runSettings = { ...SCAN_SETTINGS, ...settings, ...(includedPaths && { includedPaths }) };
    child.send({ type: "start", payload: { drive: { letter: path.parse(root).root.slice(0, 2), fileSystem }, root, settings: runSettings } });
  });
}

module.exports = { runScanner, SCAN_SETTINGS };
