"use strict";

// Integrated compatibility check with the two real apps (F9 of 1.15): the code
// of the v1.14.1 tag (a git worktree) and the candidate, both run by Electron
// with the SAME isolated --user-data-dir, in turn:
//
//   A. 1.14.1     scan, item to quarantine, theme and language set
//   B. candidate  everything from A kept; second scan, second item to quarantine
//   C. 1.14.1     both history entries, both quarantine records; restores the
//                 item quarantined by the candidate; third scan; theme changed
//   D. candidate  three reports available (the third imported from
//                 scan-snapshots.json), restores the item 1.14.1 quarantined,
//                 protected path refused, settings kept
//
// --update <exe>: then, in a fresh profile, 1.14.1 in Portable mode updates to
// <exe> (a candidate Portable built with version 1.15.0, outside release/)
// through a simulated GitHub (bench/lib/fake-github.js: no network): check,
// download, SHA-256 verification; the downloaded file is then started with the
// same profile and its data are checked over CDP.
//
//   node bench/compat-cycle.js [--old tmp/bench/wt-1.14.1] [--update <exe>]

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const { chromium } = require("@playwright/test");
const common = require("./lib/common");
const harness = require("./lib/app-harness");
const { simulateGitHub } = require("./lib/fake-github");

const args = common.parseArgs(process.argv.slice(2), { old: "tmp/bench/wt-1.14.1" });
const OLD = path.resolve(args.old);
const NEW = common.REPO_ROOT;
const MB = 1024 * 1024;
const results = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(stage, name, ok, detail = "") {
  results.push({ stage, name, ok: Boolean(ok), detail });
  console.log(`${ok ? "ok  " : "FAIL"} [${stage}] ${name}${detail ? ` (${detail})` : ""}`);
}

function fixture(root) {
  common.resetOwnedDir(root);
  const old = Date.UTC(2024, 0, 15) / 1000;
  // .tmp of 10 MB or more, 2 years old: classified as temporary files (cleanup-context.js).
  const files = { "Temp/sessao-antiga.tmp": 12 * MB, "Temp/dump-antigo.tmp": 11 * MB, "Temp/cache-velho.tmp": 13 * MB, "Documentos/a.txt": 1200, "Projeto/src/index.js": 2000 };
  for (const [relative, size] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.alloc(size, 7));
    fs.utimesSync(target, old, old);
  }
}

async function stage(name, appDir, appDataRoot, body, env = null) {
  const session = await harness.launch({ appDir, appDataRoot, env });
  const problems = [];
  session.page.on("pageerror", (error) => problems.push(error.message));
  try {
    await harness.waitReady(session.page, 60000);
    await body(session);
    check(name, "sem erros de página", problems.length === 0, problems.slice(0, 2).join(" | "));
  } finally {
    await session.app.close();
  }
}

// A scan through the interface: from the welcome screen (disks, then the
// drive) or from the report (New scan goes back to the disks, then the drive).
// Done when a report with a new id is saved.
async function scan(page, root) {
  const drive = path.parse(root).root.slice(0, 2).toUpperCase();
  const previous = await page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan") || "null")?.id ?? null);
  if (await page.locator(".nav-item[data-tab]").count()) {
    await page.click('[data-action="new-scan"]');
    await page.locator('[data-action="modal-confirm"]').click({ timeout: 2000 }).catch(() => {});
  } else {
    await page.click('[data-action="show-disks"]');
  }
  await page.click(`[data-action="start-scan"][data-drive="${drive}"]`);
  await page.waitForFunction((id) => {
    const report = JSON.parse(localStorage.getItem("disksnoop:lastScan") || "null");
    return report && report.id !== id && Boolean(document.querySelector(".nav-item[data-tab]"));
  }, previous, { timeout: 180000, polling: 100 });
  return page.evaluate(() => JSON.parse(localStorage.getItem("disksnoop:lastScan")));
}

const settingsFile = (userData) => JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
const api = (page, method, ...values) => page.evaluate(({ method: name, values: list }) => window.diskScope[name](...list), { method, values });

async function quarantine(page, scan, fileName) {
  const candidate = scan.candidates.find((item) => item.path.toLowerCase().endsWith(fileName));
  return api(page, "moveToQuarantine", { ...candidate, scanId: scan.id });
}

async function cycle() {
  const root = path.join(common.BENCH_ROOT, "compat-cycle");
  common.resetOwnedDir(root);
  const userData = harness.userDataDir(root);
  const data = path.join(common.BENCH_ROOT, "compat-cycle-fixture");
  fixture(data);
  harness.seedFiles(userData, { "settings.json": harness.benchSettings({ theme: "graphite", language: "en-US", includedPaths: [data] }) });
  const file = (name) => path.join(data, "Temp", name);
  const ids = {};

  await stage("A 1.14.1", OLD, root, async ({ page }) => {
    const report = await scan(page, data);
    ids.first = report.id;
    const moved = await quarantine(page, report, "sessao-antiga.tmp");
    ids.oldRecord = moved.id;
    check("A 1.14.1", "scan e item em quarentena", report.candidates.length >= 3 && !fs.existsSync(file("sessao-antiga.tmp")) && fs.existsSync(moved.quarantinePath), `${report.candidates.length} candidatos: ${report.candidates.map((item) => path.basename(item.path)).join(", ")}; registro ${moved.status}`);
  });

  await stage("B candidata", NEW, root, async ({ page }) => {
    const settings = settingsFile(userData);
    const shown = await page.evaluate(() => ({ lang: document.documentElement.lang, theme: document.documentElement.dataset.theme }));
    check("B candidata", "tema e idioma da 1.14.1 mantidos", settings.theme === "graphite" && settings.language === "en-US" && shown.lang === "en-US" && shown.theme === "graphite", JSON.stringify(shown));
    const history = await api(page, "listHistory");
    check("B candidata", "histórico da 1.14.1 com snapshot disponível", history.length === 1 && history[0].snapshotAvailable === true);
    const records = await api(page, "listQuarantine");
    const record = records.find((item) => item.id === ids.oldRecord);
    check("B candidata", "registro da 1.14.1 lido como em quarentena", record?.state === "quarantined", record?.state);
    const report = await scan(page, data);
    ids.second = report.id;
    const moved = await quarantine(page, report, "dump-antigo.tmp");
    ids.newRecord = moved.id;
    check("B candidata", "segundo scan em scans/ e segundo item em quarentena", fs.existsSync(path.join(userData, "scans", "index.json")) && !fs.existsSync(file("dump-antigo.tmp")));
    const snapshots = JSON.parse(fs.readFileSync(path.join(userData, "scan-snapshots.json"), "utf8"));
    check("B candidata", "scan-snapshots.json não recebe relatórios novos", snapshots.length === 1 && String(snapshots[0].id) === String(ids.first), `${snapshots.length} relatório(s)`);
  });

  await stage("C 1.14.1", OLD, root, async ({ page }) => {
    const history = await api(page, "listHistory");
    check("C 1.14.1", "os dois registros do histórico (o da candidata sem snapshot, decisão A4)", history.length === 2 && history.find((item) => String(item.id) === String(ids.first))?.snapshotAvailable === true, history.map((item) => item.snapshotAvailable).join(","));
    const records = await api(page, "listQuarantine");
    check("C 1.14.1", "os dois registros da quarentena visíveis", [ids.oldRecord, ids.newRecord].every((id) => records.some((item) => item.id === id)));
    await api(page, "restoreQuarantine", ids.newRecord);
    check("C 1.14.1", "restaura o item que a candidata pôs em quarentena", fs.statSync(file("dump-antigo.tmp")).size === 11 * MB);
    const report = await scan(page, data);
    ids.third = report.id;
    await api(page, "saveSettings", { ...settingsFile(userData), theme: "paper" });
  });

  await stage("D candidata", NEW, root, async ({ page }) => {
    const history = await api(page, "listHistory");
    check("D candidata", "três relatórios, todos disponíveis (o terceiro importado da 1.14.1)", history.length === 3 && history.every((item) => item.snapshotAvailable), history.map((item) => item.snapshotAvailable).join(","));
    const records = await api(page, "listQuarantine");
    const restoredByOld = records.find((item) => item.id === ids.newRecord);
    check("D candidata", "restauração feita pela 1.14.1 reconhecida", restoredByOld?.state === "restored", restoredByOld?.state);
    await api(page, "restoreQuarantine", ids.oldRecord);
    check("D candidata", "restaura o item que a 1.14.1 pôs em quarentena", fs.statSync(file("sessao-antiga.tmp")).size === 12 * MB);
    const report = JSON.parse(await page.evaluate(() => localStorage.getItem("disksnoop:lastScan")));
    const refused = await page.evaluate(async (item) => {
      try {
        await window.diskScope.moveToQuarantine(item);
        return "moved";
      } catch (error) {
        return error.message;
      }
    }, { ...report.candidates[0], path: "C:\\Windows\\notepad.exe", name: "notepad.exe", scanId: report.id });
    check("D candidata", "caminho protegido recusado", refused !== "moved" && fs.existsSync("C:\\Windows\\notepad.exe"), refused.slice(0, 80));
    const settings = settingsFile(userData);
    check("D candidata", "tema alterado na 1.14.1 e idioma mantidos", settings.theme === "paper" && settings.language === "en-US");
    await page.click('.nav-item[data-tab="history"]');
    await page.waitForSelector(".history-scan-card");
    check("D candidata", "aba Histórico (lit-html) mostra os três", (await page.locator(".history-scan-card").count()) === 3);
  });
}

async function update(exe) {
  const root = path.join(common.BENCH_ROOT, "compat-update");
  common.resetOwnedDir(root);
  const userData = harness.userDataDir(root);
  const data = path.join(common.BENCH_ROOT, "compat-update-fixture");
  fixture(data);
  harness.seedFiles(userData, { "settings.json": harness.benchSettings({ theme: "dark", language: "pt-BR", includedPaths: [data] }) });
  const version = "1.15.0";
  const name = `DiskSnoop-Portable-${version}-x64.exe`;
  const sha = crypto.createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
  const base = `https://github.com/Fish7w7/DiskSnoop/releases/download/v${version}`;
  const sums = `${sha}  ${name}\n`;
  const routes = {
    "https://api.github.com/repos/Fish7w7/DiskSnoop/releases": {
      body: JSON.stringify([{ id: 2, tag_name: `v${version}`, name: `DiskSnoop ${version}`, draft: false, prerelease: false, published_at: "2026-12-17T00:00:00Z", html_url: base, body: "## Novidades\n- Foundation Update", assets: [{ name, size: fs.statSync(exe).size, browser_download_url: `${base}/${name}` }, { name: "SHA256SUMS.txt", size: sums.length, browser_download_url: `${base}/SHA256SUMS.txt` }] }])
    },
    [`${base}/${name}`]: { status: 302, headers: { location: `https://objects.githubusercontent.com/release-asset/${name}` } },
    [`https://objects.githubusercontent.com/release-asset/${name}`]: { file: exe, chunks: 80 },
    [`${base}/SHA256SUMS.txt`]: { status: 302, headers: { location: "https://objects.githubusercontent.com/release-asset/SHA256SUMS.txt" } },
    "https://objects.githubusercontent.com/release-asset/SHA256SUMS.txt": { body: sums }
  };
  let downloaded = "";
  await stage("U 1.14.1 Portable", OLD, root, async ({ page, app }) => {
    const report = await scan(page, data);
    check("U 1.14.1 Portable", "scan antes da atualização", Boolean(report?.id));
    await simulateGitHub(app, routes);
    const checked = await api(page, "checkForUpdates", { manual: true });
    check("U 1.14.1 Portable", "1.15.0 disponível", checked.status === "available" && checked.latestVersion === version, `${checked.status} ${checked.latestVersion}`);
    await api(page, "downloadUpdate");
    let state = await api(page, "getUpdateState");
    for (let index = 0; index < 240 && state.status === "downloading"; index += 1) {
      await sleep(500);
      state = await api(page, "getUpdateState");
    }
    downloaded = state.downloaded?.path || "";
    const ok = state.status === "downloaded" && downloaded && crypto.createHash("sha256").update(fs.readFileSync(downloaded)).digest("hex") === sha;
    check("U 1.14.1 Portable", "download verificado pelo SHA256SUMS.txt", ok, state.status);
    const requested = await app.evaluate(() => globalThis.__simulatedGitHub.requested);
    check("U 1.14.1 Portable", "nenhuma requisição fora do GitHub simulado", requested.every((url) => Object.hasOwn(routes, url)), `${requested.length} requisições`);
  }, { PORTABLE_EXECUTABLE_DIR: root });

  if (!downloaded) return;
  // The downloaded 1.15.0 Portable, started with the same profile.
  const port = 9481;
  const child = spawn(downloaded, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], { stdio: "ignore" });
  let browser = null;
  try {
    const deadline = Date.now() + 120000;
    while (!browser && Date.now() < deadline) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
      if (!browser) await sleep(500);
    }
    let page = null;
    while (browser && !page && Date.now() < deadline) {
      page = browser.contexts().flatMap((context) => context.pages()).find((item) => new URL(item.url()).pathname.endsWith("/index.html")) || null;
      if (!page) await sleep(250);
    }
    if (!page) throw new Error("The downloaded 1.15.0 did not open");
    await harness.waitReady(page, 60000);
    const shown = await page.evaluate(() => new URLSearchParams(location.search).get("appVersion"));
    check("U 1.15.0 baixada", "versão 1.15.0 abre com o mesmo perfil", shown === version, shown);
    const history = await page.evaluate(() => window.diskScope.listHistory());
    const settings = settingsFile(userData);
    check("U 1.15.0 baixada", "histórico, snapshot e configurações mantidos", history.length === 1 && history[0].snapshotAvailable && settings.theme === "dark" && settings.language === "pt-BR");
    const state = await page.evaluate(() => window.diskScope.getUpdateState());
    check("U 1.15.0 baixada", "estado de atualização coerente na nova versão", state.currentVersion === version, `${state.status} ${state.currentVersion}`);
  } finally {
    await browser?.close().catch(() => {});
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  }
}

async function main() {
  if (!fs.existsSync(path.join(OLD, "src", "main", "main.js"))) throw new Error(`Missing the 1.14.1 code at ${OLD}`);
  await cycle();
  if (args.update) await update(path.resolve(args.update));
  common.writeJson(path.join(common.OUT_ROOT, "compat-cycle.json"), { date: new Date().toISOString(), old: OLD, update: args.update || null, results });
  const failed = results.filter((item) => !item.ok);
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
