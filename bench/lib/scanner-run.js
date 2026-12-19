"use strict";

// Runs a DiskSnoop scanner (any version) through scanner-host.js with
// Electron's Node runtime, as the app forks it.

const path = require("node:path");
const { fork } = require("node:child_process");
const common = require("./common");
const { ENGINE_FILE } = require("../../scripts/build-engine");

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

// Right after npm ci (always, on a CI runner) Windows can keep the new
// electron.exe busy for a moment, and fork throws EBUSY. The app itself is not
// affected: it forks the scanner from its own running process.
async function forkHost(options) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fork(path.join(__dirname, "scanner-host.js"), [], options);
    } catch (error) {
      if (error.code !== "EBUSY" || attempt >= 8) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** Math.min(attempt, 4)));
    }
  }
}

// engine: { mode: "native" } (also path, threads) starts disksnoop-engine.exe;
// without it the scanner uses the compatibility engine (Node).
// fileSystem: what the app reads from Win32_LogicalDisk for the volume. The
// F6 scanner identifies hard links only on NTFS; older scanners ignore it.
async function runScanner({ scannerPath, root, keepResult = false, fileSystem = "NTFS", settings = {}, includedPaths, preload = "", exposeGc = false, engine, onChild }) {
  const child = await forkHost({
    execPath: common.electronExecutable(),
    // Node options of the parent (such as node --test's) are not Electron's.
    execArgv: exposeGc ? ["--expose-gc"] : [],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", BENCH_SCANNER: scannerPath, BENCH_PRELOAD: preload },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true
  });
  return new Promise((resolve, reject) => {
    let metrics = null;
    let stderr = "";
    let startedAt = 0;
    onChild?.(child);
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("message", (message) => {
      if (message?.type === "bench-metrics") metrics = message.payload;
      if (message?.type === "error") {
        reject(new Error(`Scanner error: ${message.payload?.error}`));
        // Otherwise the scanner keeps this process alive. With onChild, the
        // caller watches how the scanner ends by itself.
        if (!onChild && child.connected) child.disconnect();
      }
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
    child.send({ type: "start", payload: { drive: { letter: path.parse(root).root.slice(0, 2), fileSystem }, root, settings: runSettings, ...(engine && { engine: { path: ENGINE_FILE, ...engine } }) } });
  });
}

// Wall time, CPU and memory of the scan including the helper process.
function totals(run) {
  const helper = run.measurement?.engine?.helper || { cpuMs: 0, peakWorkingSetBytes: 0 };
  return { wallMs: run.wallMs, cpuMs: run.cpuMs + helper.cpuMs, scannerMB: run.peakWorkingSetBytes / 1024 ** 2, helperMB: helper.peakWorkingSetBytes / 1024 ** 2, entriesPerSecond: run.entriesPerSecond };
}

module.exports = { runScanner, totals, SCAN_SETTINGS };
