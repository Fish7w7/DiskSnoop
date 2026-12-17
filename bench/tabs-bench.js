"use strict";

// Benchmark of the tabs migrated to lit-html in F8 of 1.15 (Settings, History
// and Update), for two copies of the code measured the same way:
//
//   1. tab render: from a click on the tab (coming from a legacy tab) until
//      the DOM changes (MutationObserver) and two frames later (paint);
//   2. no-op render (a click on the active tab): main-thread time (CDP
//      Performance: script + style + layout), mutations, elements added and
//      removed, and how many of the elements present before are still there;
//   3. partial updates: a checkbox and a section of Settings, and a whole
//      update download (progress) against a simulated GitHub;
//   4. navigation between legacy and migrated tabs;
//   5. renderer memory (after GC) and DOM counters (nodes, listeners) before
//      and after 300 renders and 20 navigation cycles;
//   6. bundle size;
//   7. screenshots of the 3 tabs, top and scrolled to the bottom, in the 5
//      themes and 2 languages (+ every Settings section in 2 combinations).
//
//   node bench/tabs-bench.js --app <dir> --label <name> [--rounds 15] [--skip-screens]
//   node bench/tabs-bench.js --compare <base-label>,<label>
//
// Isolated userData under tmp/bench/tabs-run, the same folder for every label
// (the data folder appears in Settings, so both runs show the same path; one
// run at a time). Screenshots use a fresh profile, without the update state
// the download measure leaves. No network (update server simulated in the
// main process, bench/lib/fake-github.js).

const fs = require("node:fs");
const path = require("node:path");
const common = require("./lib/common");
const harness = require("./lib/app-harness");
const png = require("./lib/png");
const { release, simulateGitHub } = require("./lib/fake-github");

const args = common.parseArgs(process.argv.slice(2), { rounds: "15" });
const MIGRATED = ["settings", "history", "updates"];
const THEMES = ["light", "dark", "paper", "graphite", "system"];
const LANGUAGES = ["pt-BR", "en-US"];
const SECTIONS = ["analysis", "quarantine", "scope", "shortcuts", "maintenance", "updates"];
const NAVIGATION = ["overview", "settings", "folders", "history", "quarantine", "updates", "candidates", "settings"];
const GB = 1024 * 1024 * 1024;
const LEGACY_SCAN = require("../tests/fixtures/legacy/scans/v1.14.1.json");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function seed(theme = "light", language = "pt-BR") {
  const history = Array.from({ length: 40 }, (_, index) => ({
    id: index === 0 ? String(LEGACY_SCAN.id) : `bench-${index}`,
    date: new Date(Date.UTC(2026, 10, 1 + index, 10)).toISOString(),
    drive: index % 3 ? "D:" : "C:",
    durationMs: 3000 + index * 50,
    freeBefore: (60 + index) * GB,
    freeAfter: (61 + index) * GB,
    candidates: 10 + index,
    duplicates: index % 4,
    skipped: index % 2,
    reviewable: (2 + (index % 5)) * GB,
    movedToQuarantine: (index % 3) * GB,
    restoredFromQuarantine: 0,
    permanentlyDeleted: 0
  })).reverse();
  return {
    "settings.json": harness.benchSettings({ theme, language, ignoredPaths: ["C:\\Dados\\Antigos", "D:\\Backups"] }),
    "history.json": history,
    "scan-snapshots.json": [{ id: String(LEGACY_SCAN.id), date: LEGACY_SCAN.finishedAt, drive: LEGACY_SCAN.drive, result: LEGACY_SCAN }]
  };
}

async function launch(appDir, appDataRoot, userData, theme, language) {
  harness.seedFiles(userData, seed(theme, language));
  // Portable: the update download goes through the verified download flow.
  const session = await harness.launch({ appDir, appDataRoot, env: { PORTABLE_EXECUTABLE_DIR: appDataRoot } });
  const { page } = session;
  await harness.waitReady(page);
  if (!(await page.evaluate(() => localStorage.getItem("disksnoop:lastScan")))) {
    await page.evaluate((scan) => localStorage.setItem("disksnoop:lastScan", JSON.stringify(scan)), LEGACY_SCAN);
    await page.reload();
    await harness.waitReady(page);
  }
  await page.waitForSelector(".nav-item[data-tab]");
  await page.evaluate(() => document.fonts.ready);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  return { ...session, cdp };
}

// Same method as app-bench.js measureTab.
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
    return { renderMs: renderedAt - started, paintMs: performance.now() - started, domElements: app.querySelectorAll("*").length };
  }, tab);
}

async function mainThreadMs(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const value = (name) => metrics.find((metric) => metric.name === name)?.value || 0;
  return (value("ScriptDuration") + value("RecalcStyleDuration") + value("LayoutDuration")) * 1000;
}

// Clicks `click` (a selector) and reports what changed in #app: the elements
// present before that are still connected, mutations, elements added and
// removed (with their descendants), and the main-thread time. `until`
// (optional selector): waits for it to match; then two frames and `settleMs`.
// (No eval in the page: its CSP forbids it.)
async function observe(page, cdp, click, { until = null, settleMs = 150 } = {}) {
  // Outside the measured window: marking the elements and the observer.
  await page.evaluate(() => {
    const app = document.querySelector("#app");
    const state = { marked: [...app.querySelectorAll("*")], navItems: [...document.querySelectorAll(".nav-item")], records: [], progress: new Set() };
    state.observer = new MutationObserver((list) => {
      state.records.push(...list);
      const fill = document.querySelector(".progress-fill");
      if (fill) state.progress.add(fill.getAttribute("style"));
    });
    state.observer.observe(app, { childList: true, subtree: true, attributes: true, characterData: true });
    window.__tabsBench = state;
  });
  const before = await mainThreadMs(cdp);
  const syncMs = await page.evaluate(async ({ click: selector, until: condition, settleMs: settle }) => {
    const started = performance.now();
    document.querySelector(selector).click();
    const elapsed = performance.now() - started;
    if (condition) {
      const deadline = performance.now() + 30000;
      while (!document.querySelector(condition)) {
        if (performance.now() > deadline) throw new Error(`Timed out: ${condition}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => setTimeout(resolve, settle));
    return elapsed;
  }, { click, until, settleMs });
  const mainThread = (await mainThreadMs(cdp)) - before;
  const result = await page.evaluate(() => {
    const { marked, navItems, records, progress, observer } = window.__tabsBench;
    records.push(...observer.takeRecords());
    observer.disconnect();
    delete window.__tabsBench;
    const elements = (key) => records.reduce((sum, record) => sum + [...record[key]].reduce((count, node) => count + (node.nodeType === 1 ? 1 + node.querySelectorAll("*").length : 0), 0), 0);
    return {
      elementsBefore: marked.length,
      kept: marked.filter((element) => element.isConnected).length,
      navItemsKept: navItems.every((item) => item.isConnected),
      mutations: records.length,
      attributeMutations: records.filter((record) => record.type === "attributes").length,
      added: elements("addedNodes"),
      removed: elements("removedNodes"),
      progressStates: progress.size
    };
  });
  return { syncMs, ...result, mainThreadMs: mainThread };
}

const clickActive = ".nav-item.active";

function summarizeRuns(runs) {
  const keys = Object.keys(runs[0]).filter((key) => typeof runs[0][key] === "number");
  return Object.fromEntries([
    ...keys.map((key) => [key, common.summarize(runs.map((run) => run[key]))]),
    ["navItemsKept", runs.every((run) => run.navItemsKept)]
  ]);
}

async function memory(app, cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = await cdp.send("Runtime.getHeapUsage");
  const counters = await cdp.send("Memory.getDOMCounters");
  const renderer = (await harness.appMetrics(app)).find((metric) => metric.type === "Tab");
  return { heapUsedMB: heap.usedSize / 1048576, heapTotalMB: heap.totalSize / 1048576, nodes: counters.nodes, jsEventListeners: counters.jsEventListeners, documents: counters.documents, rendererWorkingSetMB: renderer ? renderer.workingSetKB / 1024 : null };
}

async function measure(appDir, label, rounds) {
  const workDir = path.join(common.BENCH_ROOT, "tabs-run");
  common.resetOwnedDir(workDir);
  const appDataRoot = path.join(workDir, "appdata");
  fs.mkdirSync(appDataRoot, { recursive: true });
  const userData = harness.userDataDir(appDataRoot);
  // null before 1.15 (F2): the renderer had no bundle.
  const bundle = path.join(appDir, "src", "renderer", "dist", "renderer.bundle.js");
  const report = { kind: "tabs", label, rounds, environment: common.environment(), code: common.codeIdentity(appDir), windowContentSize: harness.WINDOW_SIZE, bundleBytes: fs.existsSync(bundle) ? fs.statSync(bundle).size : null };

  const { app, page, cdp } = await launch(appDir, appDataRoot, userData, "light", "pt-BR");
  try {
    // Warm-up, not recorded.
    for (const tab of NAVIGATION) await measureTab(page, tab);
    report.memoryStart = await memory(app, cdp);

    // 1 and 2: tab render and no-op render.
    report.tabs = {};
    for (const tab of MIGRATED) {
      const render = [];
      const noop = [];
      for (let round = 0; round < rounds; round += 1) {
        await measureTab(page, "overview");
        render.push(await measureTab(page, tab));
        noop.push(await observe(page, cdp, clickActive));
      }
      report.tabs[tab] = {
        renderMs: common.summarize(render.map((item) => item.renderMs)),
        paintMs: common.summarize(render.map((item) => item.paintMs)),
        domElements: render.at(-1).domElements,
        noop: summarizeRuns(noop)
      };
      console.log(`${tab}: render ${report.tabs[tab].renderMs.median.toFixed(1)} ms, no-op ${report.tabs[tab].noop.mainThreadMs.median.toFixed(2)} ms main thread, ${report.tabs[tab].noop.added.median} added / ${report.tabs[tab].noop.kept.median} of ${report.tabs[tab].noop.elementsBefore.median} kept`);
    }

    // 3a. Settings: a checkbox (saved, then rendered) and a section.
    await measureTab(page, "settings");
    await page.click('[data-action="settings-section"][data-section="analysis"]');
    const toggle = [];
    const section = [];
    for (let round = 0; round < rounds; round += 1) {
      // Saved (durable write), then rendered: a longer wait after the click.
      toggle.push(await observe(page, cdp, '[data-setting-toggle="detectOldArchives"]', { settleMs: 600 }));
      // To Appearance and back to Analysis (where the checkbox is).
      for (const next of ["appearance", "analysis"]) {
        section.push(await observe(page, cdp, `[data-action="settings-section"][data-section="${next}"]`, { until: `.settings-categories .active[data-section="${next}"]` }));
      }
    }
    // Wait for the last saves.
    await sleep(500);
    report.settingsCheckbox = summarizeRuns(toggle);
    report.settingsSection = summarizeRuns(section);

    // 3b. Update download (96 KB in 48 chunks, 12 ms apart).
    await measureTab(page, "updates");
    await simulateGitHub(app, release({}));
    await page.click('[data-action="update-check"]');
    await page.waitForSelector('[data-action="update-download"]', { timeout: 30000 });
    await sleep(300);
    report.updateDownload = await observe(page, cdp, '[data-action="update-download"]', { until: '[data-action="update-open-downloaded"]' });
    console.log(`download: ${report.updateDownload.progressStates} progress states, ${report.updateDownload.added} added, ${report.updateDownload.removed} removed, ${report.updateDownload.kept} of ${report.updateDownload.elementsBefore} kept`);

    // 4. Navigation cycles.
    const cycles = [];
    for (let round = 0; round < rounds; round += 1) {
      let total = 0;
      for (const tab of NAVIGATION) total += (await measureTab(page, tab)).paintMs;
      cycles.push(total);
    }
    report.navigationCycleMs = common.summarize(cycles);

    // 5. Memory after 300 no-op renders and 20 navigation cycles.
    report.memoryBeforeStress = await memory(app, cdp);
    for (const tab of MIGRATED) {
      await measureTab(page, tab);
      await page.evaluate(async () => {
        for (let index = 0; index < 100; index += 1) {
          document.querySelector(".nav-item.active").click();
          if (index % 10 === 9) await new Promise((resolve) => setTimeout(resolve, 20));
        }
      });
      await sleep(300);
    }
    for (let round = 0; round < 20; round += 1) for (const tab of NAVIGATION) await measureTab(page, tab);
    report.memoryAfterStress = await memory(app, cdp);
    console.log(`memory: ${report.memoryBeforeStress.heapUsedMB.toFixed(2)} -> ${report.memoryAfterStress.heapUsedMB.toFixed(2)} MB heap, listeners ${report.memoryBeforeStress.jsEventListeners} -> ${report.memoryAfterStress.jsEventListeners}`);
  } finally {
    await app.close();
  }

  // 7. Screenshots.
  if (!args["skip-screens"]) {
    const dir = path.join(common.OUT_ROOT, "screens", `tabs-${label}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const files = [];
    const screensRoot = path.join(workDir, "screens-appdata");
    common.resetOwnedDir(screensRoot);
    const screensUserData = harness.userDataDir(screensRoot);
    for (const language of LANGUAGES) {
      for (const theme of THEMES) {
        const session = await launch(appDir, screensRoot, screensUserData, theme, language);
        try {
          const shoot = async (name) => {
            await sleep(150);
            const top = path.join(dir, `${language}-${theme}-${name}.png`);
            await session.page.evaluate(() => { document.querySelector(".content").scrollTop = 0; });
            await sleep(100);
            await session.page.screenshot({ path: top, animations: "disabled", caret: "hide" });
            const bottom = path.join(dir, `${language}-${theme}-${name}-scrolled.png`);
            await session.page.evaluate(() => { const content = document.querySelector(".content"); content.scrollTop = content.scrollHeight; });
            await sleep(150);
            await session.page.screenshot({ path: bottom, animations: "disabled", caret: "hide" });
            files.push(top, bottom);
          };
          for (const tab of MIGRATED) {
            await measureTab(session.page, tab);
            await shoot(tab);
          }
          if ((language === "pt-BR" && theme === "light") || (language === "en-US" && theme === "dark")) {
            await measureTab(session.page, "settings");
            for (const name of SECTIONS) {
              await session.page.click(`[data-action="settings-section"][data-section="${name}"]`);
              await shoot(`settings-${name}`);
            }
          }
        } finally {
          await session.app.close();
        }
      }
    }
    report.screenshots = { count: files.length, dir: path.relative(common.REPO_ROOT, dir) };
    console.log(`screenshots: ${files.length}`);
  }

  const outFile = path.join(common.OUT_ROOT, `tabs-${label}.json`);
  common.writeJson(outFile, report);
  console.log(`Saved ${outFile}`);
}

// Pixel comparison of two runs' screenshots (threshold 0).
function compareScreens(baseLabel, label) {
  const baseDir = path.join(common.OUT_ROOT, "screens", `tabs-${baseLabel}`);
  const dir = path.join(common.OUT_ROOT, "screens", `tabs-${label}`);
  const results = fs.readdirSync(dir).filter((name) => name.endsWith(".png")).sort().map((name) => {
    const a = fs.readFileSync(path.join(baseDir, name));
    const b = fs.readFileSync(path.join(dir, name));
    return { file: name, identical: a.equals(b), ...(a.equals(b) ? {} : png.compare(a, b, 0)) };
  });
  const outFile = path.join(common.OUT_ROOT, `tabs-compare-${baseLabel}-${label}.json`);
  common.writeJson(outFile, results);
  const different = results.filter((item) => !item.identical);
  console.log(`${results.length} screenshots, ${results.length - different.length} byte-identical, ${different.length} differ`);
  for (const item of different) console.log(`  ${item.file}: ${item.sameSize ? `${item.differentPixels} px (${(item.ratio * 100).toFixed(3)}%), max delta ${item.maxDelta}` : "different size"}`);
  console.log(`Saved ${outFile}`);
}

if (args.compare) {
  const [baseLabel, label] = String(args.compare).split(",");
  compareScreens(baseLabel, label);
} else {
  if (!args.label) throw new Error("--label is required");
  measure(path.resolve(args.app || common.REPO_ROOT), args.label, Number(args.rounds)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
