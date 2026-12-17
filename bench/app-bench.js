"use strict";

// App benchmark (development build, unmodified source, isolated userData):
//   1. boot time, welcome screen and restored report (warm), N launches each;
//   2. memory and CPU per Electron process at idle, during and after a real
//      scan of the synthetic corpus (app.getAppMetrics());
//   3. time to render and paint each tab, DOM size, and the cost of a no-op
//      render(), in both languages;
//   4. reference screenshots: 5 themes x 2 languages x 10 tabs, plus a repeat
//      of two combinations to measure the screenshot noise floor.
//
//   node bench/app-bench.js [--app <dir>] [--label baseline-1.14.1]
//                           [--boots 5] [--rounds 5] [--skip-screens]
//                           [--ui-only] [--translation]
//
// --ui-only: only the interface (scan in the app, render per tab, screenshots),
// without boot runs and memory sampling. --translation (F7 of 1.15): cost of
// the rendered-text translator on the DOM of each tab, the walker of 1.14.1
// against translateTree, on clones of the same DOM (needs translateTree).
//
// Requires the corpus from `node bench/scanner-bench.js --regenerate`.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const common = require("./lib/common");
const harness = require("./lib/app-harness");
const png = require("./lib/png");

const args = common.parseArgs(process.argv.slice(2), { label: "baseline-1.14.1", boots: "5", rounds: "5" });
// --boot-only: boot runs (welcome and restored report) and the scan they
// need, without metrics sampling, render timing or screenshots.
const bootOnly = Boolean(args["boot-only"]);
const uiOnly = Boolean(args["ui-only"]);
const appDir = path.resolve(args.app || common.REPO_ROOT);
const corpusDir = path.join(common.BENCH_ROOT, "corpus-s115-x1");
const workDir = path.join(common.BENCH_ROOT, `app-${args.label}`);
const appDataRoot = path.join(workDir, "appdata");
const screensDir = path.join(common.OUT_ROOT, "screens", args.label);
const TABS = ["overview", "folders", "files", "candidates", "duplicates", "leftovers", "quarantine", "history", "updates", "settings"];
const THEMES = ["light", "dark", "paper", "graphite", "system"];
const LANGUAGES = ["pt-BR", "en-US"];
const MB = 1024 * 1024;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function settingsFor(theme, language) {
  return harness.benchSettings({
    theme,
    language,
    includedPaths: [corpusDir],
    // Smallest values the Settings tab offers, so the corpus has large items.
    largeFileSize: 250 * MB,
    largeFolderSize: 500 * MB
  });
}

// Three quarantine records in the 1.14.1 format, with real files in the
// isolated quarantine folder, so the Quarantine tab has content.
function seedQuarantine(userData) {
  const root = path.join(userData, "Quarantine");
  const records = [];
  const samples = [
    { name: "instalador-antigo.exe", size: 2048, status: "Em quarentena" },
    { name: "relatorio-2023.pdf", size: 4096, status: "Em quarentena" },
    { name: "cache-antigo.tmp", size: 1024, status: "Restaurado" }
  ];
  samples.forEach((sample, index) => {
    // Quarantined items are direct children of the root: <id>-<name>.
    const quarantinePath = path.join(root, `bench-${index}-${sample.name}`);
    common.assertBenchPath(quarantinePath);
    if (sample.status === "Em quarentena") {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(quarantinePath, Buffer.alloc(sample.size, index + 1));
    }
    records.push({
      id: `bench-${index}`,
      name: sample.name,
      originalPath: path.join(corpusDir, "Restaurados", sample.name),
      quarantinePath,
      quarantineRoot: root,
      size: sample.size,
      movedAt: new Date(Date.UTC(2026, 10, 20 + index)).toISOString(),
      status: sample.status,
      type: "Arquivo",
      scanId: ""
    });
  });
  return records;
}

function sumMetrics(samples) {
  const byType = {};
  const totals = samples.map((sample) => sample.reduce((sum, metric) => {
    byType[metric.type] ||= [];
    return sum + (metric.workingSetKB || 0);
  }, 0) / 1024);
  for (const type of Object.keys(byType)) {
    byType[type] = common.summarize(samples.map((sample) => sample.filter((metric) => metric.type === type).reduce((sum, metric) => sum + (metric.workingSetKB || 0), 0) / 1024));
  }
  const cpu = samples.map((sample) => sample.reduce((sum, metric) => sum + (metric.cpuPercent || 0), 0));
  return { workingSetMB: common.summarize(totals), workingSetMBByType: byType, cpuPercentAllProcesses: common.summarize(cpu), samples: samples.length };
}

function cumulativeCpuDelta(before, after) {
  const start = new Map(before.map((metric) => [metric.pid, metric]));
  const byType = {};
  let total = 0;
  for (const metric of after) {
    const previous = start.get(metric.pid);
    if (metric.cumulativeCpuSeconds == null) return null;
    const delta = metric.cumulativeCpuSeconds - (previous?.cumulativeCpuSeconds || 0);
    byType[metric.type] = (byType[metric.type] || 0) + delta * 1000;
    total += delta * 1000;
  }
  return { totalMs: total, byTypeMs: byType };
}

async function sampleMetrics(app, count, intervalMs) {
  const samples = [];
  for (let index = 0; index < count; index += 1) {
    samples.push(await harness.appMetrics(app));
    await sleep(intervalMs);
  }
  return samples;
}

// Clicks a tab and measures the time until its DOM is in place (rendered)
// and until two animation frames later (painted).
async function measureTab(page, tab) {
  return page.evaluate(async (target) => {
    const app = document.querySelector("#app");
    const isActive = () => document.querySelector(".nav-item.active")?.dataset.tab === target;
    const started = performance.now();
    const rendered = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Tab ${target} did not render`)), 15000);
      const observer = new MutationObserver(() => {
        if (!isActive()) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve(performance.now());
      });
      observer.observe(app, { childList: true, subtree: true });
    });
    document.querySelector(`.nav-item[data-tab="${target}"]`).click();
    const renderedAt = await rendered;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      tab: target,
      renderMs: renderedAt - started,
      paintMs: performance.now() - started,
      domElements: app.querySelectorAll("*").length
    };
  }, tab);
}

// Re-render with nothing changed, triggered only through the interface:
// clicking the tab that is already active re-renders it with the same state.
// Measures the time until the DOM is replaced and how many elements that
// re-render rebuilds. (The F1 baseline called window.render() directly; the
// renderer bundle no longer exposes it, so references are regenerated from
// the v1.14.1 tag with this method.) Since F8 a re-render of Settings, History
// and Update may change nothing: with no mutation in 1.5 s, renderMs is null
// and nothing was recreated (bench/tabs-bench.js measures those tabs).
async function measureNoopRender(page) {
  return page.evaluate(async () => {
    const app = document.querySelector("#app");
    const active = document.querySelector(".nav-item.active");
    let added = 0;
    const countAdded = (records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) added += 1 + node.querySelectorAll("*").length;
        }
      }
    };
    const started = performance.now();
    const done = new Promise((resolve) => {
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, 1500);
      const observer = new MutationObserver((records) => {
        countAdded(records);
        observer.disconnect();
        clearTimeout(timer);
        resolve(performance.now());
      });
      observer.observe(app, { childList: true, subtree: true });
    });
    active.click();
    const renderedAt = await done;
    return { renderMs: renderedAt === null ? null : renderedAt - started, elementsRecreated: added, domElements: app.querySelectorAll("*").length };
  });
}

// The DOM of each tab in pt-BR (untranslated), cloned and translated to
// en-US twice per round: by the walker of 1.14.1 (every text node, then every
// placeholder and title) and by translateTree (F7: skips translate="no").
async function translationCost(page, rounds) {
  const perTab = {};
  for (const tab of TABS) {
    await measureTab(page, tab);
    perTab[tab] = await page.evaluate((count) => {
      const i18n = window.diskSnoopI18n;
      const source = document.querySelector("#app");
      function legacy(root) {
        const counts = { texts: 0, translated: 0 };
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
          const original = node.nodeValue || "";
          const trimmed = original.trim();
          if (!trimmed) continue;
          counts.texts += 1;
          const translated = i18n.translateRenderedText("en-US", trimmed);
          if (!translated) continue;
          counts.translated += 1;
          const leading = original.match(/^\s*/)?.[0] || "";
          const trailing = original.match(/\s*$/)?.[0] || "";
          node.nodeValue = `${leading}${translated}${trailing}`;
        }
        root.querySelectorAll("input[placeholder], textarea[placeholder]").forEach((field) => {
          const translated = i18n.translatePlaceholder("en-US", field.getAttribute("placeholder"));
          if (translated) field.setAttribute("placeholder", translated);
        });
        root.querySelectorAll("[title]").forEach((element) => {
          const translated = i18n.translateRenderedText("en-US", element.getAttribute("title"));
          if (translated) element.setAttribute("title", translated);
        });
        return counts;
      }
      const result = { legacyMs: [], treeMs: [], legacy: null, tree: null, markedElements: source.querySelectorAll('[translate="no"]').length };
      for (let round = 0; round < count + 1; round += 1) {
        const a = source.cloneNode(true);
        let started = performance.now();
        const legacyCounts = legacy(a);
        const legacyMs = performance.now() - started;
        const b = source.cloneNode(true);
        started = performance.now();
        const treeCounts = i18n.translateTree("en-US", b);
        const treeMs = performance.now() - started;
        if (round === 0) continue;
        result.legacyMs.push(legacyMs);
        result.treeMs.push(treeMs);
        result.legacy = legacyCounts;
        result.tree = treeCounts;
      }
      return result;
    }, rounds);
  }
  return { method: "pt-BR DOM of each tab, cloned; 1 warm-up and N rounds; median", perTab: Object.fromEntries(Object.entries(perTab).map(([tab, item]) => [tab, { ...item, legacyMedianMs: common.median(item.legacyMs), treeMedianMs: common.median(item.treeMs) }])) };
}

async function renderTiming(page, rounds) {
  const perTab = Object.fromEntries(TABS.map((tab) => [tab, { renderMs: [], paintMs: [], domElements: 0, noopRenderMs: [], elementsRecreated: 0 }]));
  // Warm-up round, not recorded.
  for (const tab of [...TABS.slice(1), TABS[0]]) await measureTab(page, tab);
  for (let round = 0; round < rounds; round += 1) {
    for (const tab of [...TABS.slice(1), TABS[0]]) {
      const result = await measureTab(page, tab);
      perTab[tab].renderMs.push(result.renderMs);
      perTab[tab].paintMs.push(result.paintMs);
      perTab[tab].domElements = result.domElements;
      const noop = await measureNoopRender(page);
      perTab[tab].noopRenderMs.push(noop.renderMs);
      perTab[tab].elementsRecreated = noop.elementsRecreated;
    }
  }
  return Object.fromEntries(Object.entries(perTab).map(([tab, data]) => [tab, {
    renderMs: common.summarize(data.renderMs),
    paintMs: common.summarize(data.paintMs),
    noopRenderMs: common.summarize(data.noopRenderMs),
    domElements: data.domElements,
    elementsRecreatedByNoopRender: data.elementsRecreated
  }]));
}

async function bootRuns(count, settings, userData) {
  const runs = [];
  for (let index = 0; index < count; index += 1) {
    harness.seedFiles(userData, { "settings.json": settings });
    const session = await harness.launch({ appDir, appDataRoot });
    const readyInPageMs = await harness.waitReady(session.page);
    runs.push({ wallMs: Date.now() - session.startedAt, readyInPageMs, phases: await bootPhases(session) });
    await session.app.close();
  }
  return {
    wallMs: common.summarize(runs.map((run) => run.wallMs)),
    readyInPageMs: common.summarize(runs.map((run) => run.readyInPageMs)),
    phases: Object.fromEntries(["main", "html", "data"].map((key) => [key, common.summarize(runs.map((run) => run.phases?.[key]))])),
    runs
  };
}

// Where boot time goes (for the report; nothing here changes the app):
//   main: main process start -> renderer navigation start
//   html: navigation start -> index.html parsed (DOMContentLoaded)
//   data: DOMContentLoaded -> app ready (initial IPC data + first render)
// plus the time of each initial IPC call, measured again after boot (warm).
async function bootPhases(session) {
  const mainCreatedAt = await session.app.evaluate(() => process.getCreationTime());
  return session.page.evaluate(async (mainCreated) => {
    const navigation = performance.getEntriesByType("navigation")[0];
    const bundle = performance.getEntriesByType("resource").find((entry) => entry.name.endsWith("renderer.bundle.js"));
    const ready = performance.now();
    const ipc = {};
    for (const name of ["getSettings", "listDrives", "listQuarantine", "listHistory", "appPaths"]) {
      const started = performance.now();
      await window.diskScope[name]();
      ipc[name] = performance.now() - started;
    }
    return {
      main: performance.timeOrigin - mainCreated,
      html: navigation.domContentLoadedEventEnd,
      bundleLoaded: bundle ? bundle.responseEnd : null,
      data: ready - navigation.domContentLoadedEventEnd,
      ipcWarm: ipc
    };
  }, mainCreatedAt);
}

async function screenshots(language, theme, dir, userData) {
  harness.seedFiles(userData, { "settings.json": settingsFor(theme, language) });
  const session = await harness.launch({ appDir, appDataRoot });
  await harness.waitReady(session.page);
  await session.page.evaluate(() => document.fonts.ready);
  const files = [];
  for (const tab of TABS) {
    await measureTab(session.page, tab);
    await sleep(150);
    const file = path.join(dir, `${language}-${theme}-${tab}.png`);
    await session.page.screenshot({ path: file, animations: "disabled", caret: "hide" });
    files.push(file);
  }
  const dpr = await session.page.evaluate(() => window.devicePixelRatio);
  await session.app.close();
  return { files, dpr };
}

async function main() {
  if (!fs.existsSync(`${corpusDir}.manifest.json`)) throw new Error("Corpus missing: run node bench/scanner-bench.js --regenerate first.");
  common.resetOwnedDir(workDir);
  fs.mkdirSync(appDataRoot, { recursive: true });
  const userData = harness.userDataDir(appDataRoot, appDir);
  const report = { kind: "app", label: args.label, cache: "warm", environment: common.environment(), code: common.codeIdentity(appDir), windowContentSize: harness.WINDOW_SIZE };

  // 1a. Boot to the welcome screen (no report yet).
  if (!uiOnly) {
    report.bootWelcome = await bootRuns(Number(args.boots), settingsFor("light", "pt-BR"), userData);
    console.log(`boot (welcome): median ${Math.round(report.bootWelcome.wallMs.median)} ms`);
  }

  // 2. Idle, scan and after-scan metrics, then render timing in pt-BR.
  harness.seedFiles(userData, { "settings.json": settingsFor("light", "pt-BR"), "quarantine.json": seedQuarantine(userData) });
  {
    const { app, page } = await harness.launch({ appDir, appDataRoot });
    await harness.waitReady(page);
    if (!bootOnly && !uiOnly) await sleep(3000);
    const idle = bootOnly || uiOnly ? [] : await sampleMetrics(app, 10, 500);
    const before = await harness.appMetrics(app);
    const scanStarted = Date.now();
    const driveLetter = path.parse(corpusDir).root.slice(0, 2).toUpperCase();
    // Same path as a user: welcome screen -> disks -> "Analyze" on the drive.
    await page.click('[data-action="show-disks"]');
    await page.click(`[data-action="start-scan"][data-drive="${driveLetter}"]`);
    const during = [];
    while (!(await page.evaluate(() => Boolean(document.querySelector(".nav-item[data-tab]"))))) {
      during.push(await harness.appMetrics(app));
      if (Date.now() - scanStarted > 600000) throw new Error("Scan did not finish in 10 minutes");
      await sleep(250);
    }
    const scanWallMs = Date.now() - scanStarted;
    const afterScanMetrics = await harness.appMetrics(app);
    if (!bootOnly && !uiOnly) await sleep(3000);
    const after = bootOnly || uiOnly ? [] : await sampleMetrics(app, 10, 500);
    const scanSummary = await page.evaluate(() => {
      const cached = JSON.parse(localStorage.getItem("disksnoop:lastScan") || "null");
      return cached && { files: cached.files, directories: cached.directories, mappedBytes: cached.mappedBytes, candidates: cached.candidates.length, largeFolders: cached.largeFolders.length, duplicateGroups: cached.duplicateGroups.length, durationMs: Date.parse(cached.finishedAt) - Date.parse(cached.startedAt) };
    });
    report.metrics = {
      idle: sumMetrics(idle),
      duringScan: sumMetrics(during),
      afterScan: sumMetrics(after),
      peakWorkingSetKBByType: afterScanMetrics.reduce((map, metric) => ({ ...map, [metric.type]: Math.max(map[metric.type] || 0, metric.peakWorkingSetKB || 0) }), {}),
      scanCpu: cumulativeCpuDelta(before, afterScanMetrics),
      note: "Electron processes only. The scanner child process is measured by scanner-bench.js."
    };
    report.scanInApp = { wallMs: scanWallMs, scannerReportedMs: scanSummary?.durationMs, result: scanSummary };
    console.log(`scan in app: ${scanWallMs} ms (scanner ${scanSummary?.durationMs} ms)`);
    if (!bootOnly) report.renderPtBR = await renderTiming(page, Number(args.rounds));
    if (args.translation) report.translation = await translationCost(page, Number(args.rounds));
    await app.close();
  }

  // 1b. Boot with the restored report (returning user).
  if (!uiOnly) {
    report.bootRestored = await bootRuns(Number(args.boots), settingsFor("light", "pt-BR"), userData);
    console.log(`boot (restored): median ${Math.round(report.bootRestored.wallMs.median)} ms`);
  }

  // 3. Render timing in en-US.
  if (!bootOnly) {
    harness.seedFiles(userData, { "settings.json": settingsFor("light", "en-US") });
    const { app, page } = await harness.launch({ appDir, appDataRoot });
    await harness.waitReady(page);
    report.renderEnUS = await renderTiming(page, Number(args.rounds));
    await app.close();
  }

  // 4. Screenshots and noise floor.
  if (!args["skip-screens"] && !bootOnly) {
    fs.rmSync(screensDir, { recursive: true, force: true });
    fs.mkdirSync(screensDir, { recursive: true });
    const manifest = [];
    let dpr = null;
    for (const language of LANGUAGES) {
      for (const theme of THEMES) {
        const shot = await screenshots(language, theme, screensDir, userData);
        dpr = shot.dpr;
        for (const file of shot.files) {
          const buffer = fs.readFileSync(file);
          const image = png.decode(buffer);
          manifest.push({ file: path.basename(file), width: image.width, height: image.height, sha256: crypto.createHash("sha256").update(buffer).digest("hex") });
        }
      }
    }
    const repeatDir = path.join(screensDir, "repeat");
    fs.mkdirSync(repeatDir, { recursive: true });
    const noise = [];
    for (const [language, theme] of [["pt-BR", "light"], ["en-US", "dark"]]) {
      const shot = await screenshots(language, theme, repeatDir, userData);
      for (const file of shot.files) {
        const original = path.join(screensDir, path.basename(file));
        noise.push({ file: path.basename(file), ...png.compare(fs.readFileSync(original), fs.readFileSync(file), 0) });
      }
    }
    report.screenshots = { count: manifest.length, devicePixelRatio: dpr, dir: path.relative(common.REPO_ROOT, screensDir), manifest, noise };
    console.log(`screenshots: ${manifest.length}, noise max ratio ${Math.max(...noise.map((item) => item.ratio || 0))}`);
  }

  if (bootOnly) report.bootOnly = true;
  if (uiOnly) report.uiOnly = true;
  const outFile = path.join(common.OUT_ROOT, `app-${args.label}.json`);
  common.writeJson(outFile, report);
  console.log(`Saved ${outFile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
