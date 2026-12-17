"use strict";

// Launches the DiskSnoop app (development build, unmodified) with Playwright,
// always with an isolated userData inside tmp/bench (Chromium's
// --user-data-dir switch; Electron on Windows ignores the APPDATA variable).
// A pre-flight with a throwaway Electron app confirms the switch is honored
// before DiskSnoop starts, and the launched app is checked again, so the
// user's real DiskSnoop data is never read or written.

const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("@playwright/test");
const common = require("./common");

const WINDOW_SIZE = { width: 1366, height: 800 };

// Settings that keep the benchmark local: no update check or download.
function benchSettings(overrides = {}) {
  return {
    settingsVersion: 2,
    theme: "light",
    language: "pt-BR",
    update: { checkOnStartup: false, autoDownload: false, includeBeta: false, preferManual: false, ignoredVersion: "", remindAfter: "" },
    ...overrides
  };
}

function userDataDir(root) {
  return path.join(root, "userData");
}

function seedFiles(userData, files = {}) {
  common.assertBenchPath(userData);
  fs.mkdirSync(userData, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    const target = path.join(userData, name);
    common.assertBenchPath(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  }
}

// Pre-flight: before DiskSnoop runs at all, a throwaway Electron app confirms
// that --user-data-dir moves Electron's userData folder. Only then is
// DiskSnoop itself started with the same switch.
const preflighted = new Set();
function preflight(userData) {
  if (preflighted.has(userData)) return;
  const probeDir = path.join(common.BENCH_ROOT, "appdata-probe");
  common.resetOwnedDir(probeDir);
  fs.writeFileSync(path.join(probeDir, "package.json"), JSON.stringify({ name: "disksnoop-bench-probe", main: "main.js" }));
  fs.writeFileSync(path.join(probeDir, "main.js"), [
    "const { app } = require('electron');",
    "process.stdout.write(JSON.stringify({ userData: app.getPath('userData') }) + '\\n');",
    "app.exit(0);"
  ].join("\n"));
  const output = require("node:child_process").execFileSync(common.electronExecutable(), [probeDir, `--user-data-dir=${userData}`], {
    encoding: "utf8",
    timeout: 30000
  });
  const line = output.split(/\r?\n/).find((item) => item.startsWith("{"));
  const reported = line ? JSON.parse(line).userData : "";
  if (path.resolve(reported).toLowerCase() !== path.resolve(userData).toLowerCase()) {
    throw new Error(`Aborted: --user-data-dir not honored (userData = ${reported}).`);
  }
  preflighted.add(userData);
}

// executablePath: a packaged DiskSnoop.exe (win-unpacked) instead of the
// development app (electron.exe + appDir). env: variables added to the
// process environment (the tests use PORTABLE_EXECUTABLE_DIR).
async function launch({ appDir = common.REPO_ROOT, appDataRoot, size = WINDOW_SIZE, executablePath = "", env = null } = {}) {
  common.assertBenchPath(appDataRoot);
  const expectedUserData = userDataDir(appDataRoot);
  preflight(expectedUserData);
  const startedAt = Date.now();
  const app = await _electron.launch({
    executablePath: executablePath || common.electronExecutable(),
    args: executablePath ? [`--user-data-dir=${expectedUserData}`] : [appDir, `--user-data-dir=${expectedUserData}`],
    ...(env && { env: { ...process.env, ...env } }),
    timeout: 60000
  });
  const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));
  if (path.resolve(userData).toLowerCase() !== path.resolve(expectedUserData).toLowerCase()) {
    await app.close().catch(() => {});
    throw new Error(`Aborted: userData ${userData} is outside the isolated folder ${appDataRoot}.`);
  }
  const page = await app.firstWindow();
  if (size) {
    await app.evaluate(({ BrowserWindow }, bounds) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win.isMaximized()) win.unmaximize();
      win.setContentSize(bounds.width, bounds.height);
      win.center();
    }, size);
  }
  return { app, page, userData, startedAt };
}

// Ready = the boot screen was replaced by the welcome screen or the app shell.
async function waitReady(page, timeout = 30000) {
  await page.waitForFunction(() => !document.querySelector("#app .boot-screen") && Boolean(document.querySelector("#app .window")), null, { timeout, polling: 10 });
  return page.evaluate(() => performance.now());
}

async function appMetrics(app) {
  return app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((metric) => ({
    type: metric.type,
    pid: metric.pid,
    workingSetKB: metric.memory?.workingSetSize ?? null,
    peakWorkingSetKB: metric.memory?.peakWorkingSetSize ?? null,
    privateKB: metric.memory?.privateBytes ?? null,
    cpuPercent: metric.cpu?.percentCPUUsage ?? null,
    cumulativeCpuSeconds: metric.cpu?.cumulativeCPUUsage ?? null
  })));
}

module.exports = { WINDOW_SIZE, benchSettings, userDataDir, seedFiles, launch, waitReady, appMetrics };
