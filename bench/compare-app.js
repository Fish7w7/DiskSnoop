"use strict";

// Compares two app-bench.js reports (bench/out/app-<label>.json) and their
// screenshots: boot, memory per process type, scan CPU, scan in the app,
// render per tab (no-op renders that change nothing count as 0 recreated),
// and a pixel comparison of the screenshots (threshold 0).
//
//   node bench/compare-app.js <base-label> <label>

const fs = require("node:fs");
const path = require("node:path");
const common = require("./lib/common");
const png = require("./lib/png");

const [baseLabel, label] = process.argv.slice(2);
if (!baseLabel || !label) throw new Error("usage: node bench/compare-app.js <base-label> <label>");
const load = (name) => JSON.parse(fs.readFileSync(path.join(common.OUT_ROOT, `app-${name}.json`), "utf8"));
const a = load(baseLabel);
const b = load(label);
const fmt = (value, digits = 1) => (value == null ? "—" : Number(value).toFixed(digits));
const pct = (x, y) => (x == null || y == null || !x ? "" : `${y >= x ? "+" : ""}${(((y - x) / x) * 100).toFixed(1)}%`);
const rows = [];
const row = (name, x, y, unit = "") => {
  rows.push({ name, base: x, value: y, unit });
  console.log(`${name.padEnd(44)} ${fmt(x).padStart(10)}${unit} ${fmt(y).padStart(10)}${unit} ${pct(x, y).padStart(8)}`);
};

console.log(`${"Medida".padEnd(44)} ${baseLabel.padStart(12)} ${label.padStart(12)}`);
for (const key of ["bootWelcome", "bootRestored"]) {
  if (!a[key] || !b[key]) continue;
  row(`${key} wall (mediana)`, a[key].wallMs.median, b[key].wallMs.median, "ms");
  row(`${key} wall (p90)`, a[key].wallMs.p90, b[key].wallMs.p90, "ms");
  row(`${key} na página (mediana)`, a[key].readyInPageMs.median, b[key].readyInPageMs.median, "ms");
}
for (const phase of ["idle", "duringScan", "afterScan"]) {
  row(`WS ${phase} total (mediana)`, a.metrics[phase].workingSetMB.median, b.metrics[phase].workingSetMB.median, "MB");
  for (const type of ["Browser", "Tab", "GPU"]) {
    row(`WS ${phase} ${type}`, a.metrics[phase].workingSetMBByType[type]?.median, b.metrics[phase].workingSetMBByType[type]?.median, "MB");
  }
  if (a.metrics[phase].cpuPercentAllProcesses) row(`CPU % ${phase} (mediana)`, a.metrics[phase].cpuPercentAllProcesses.median, b.metrics[phase].cpuPercentAllProcesses.median, "%");
}
for (const type of ["Browser", "Tab", "GPU"]) row(`pico WS ${type}`, a.metrics.peakWorkingSetKBByType[type] / 1024, b.metrics.peakWorkingSetKBByType[type] / 1024, "MB");
row("CPU do scan, processos Electron", a.metrics.scanCpu.totalMs, b.metrics.scanCpu.totalMs, "ms");
for (const type of ["Browser", "Tab", "GPU"]) row(`CPU do scan ${type}`, a.metrics.scanCpu.byTypeMs[type], b.metrics.scanCpu.byTypeMs[type], "ms");
row("scan no app: clique → relatório", a.scanInApp.wallMs, b.scanInApp.wallMs, "ms");
row("scan no app: duração informada pelo scanner", a.scanInApp.scannerReportedMs, b.scanInApp.scannerReportedMs, "ms");
const sameResult = JSON.stringify({ ...a.scanInApp.result, durationMs: 0 }) === JSON.stringify({ ...b.scanInApp.result, durationMs: 0 });
console.log(`resultado do scan igual: ${sameResult}`);

const tabs = {};
for (const language of ["renderPtBR", "renderEnUS"]) {
  for (const tab of Object.keys(a[language])) {
    const x = a[language][tab];
    const y = b[language][tab];
    tabs[`${language}.${tab}`] = { render: [x.renderMs.median, y.renderMs.median], noop: [x.noopRenderMs.median, y.noopRenderMs.median], dom: [x.domElements, y.domElements], recreated: [x.elementsRecreatedByNoopRender, y.elementsRecreatedByNoopRender] };
    console.log(`  ${language} ${tab.padEnd(11)} render ${fmt(x.renderMs.median)} → ${fmt(y.renderMs.median)} | no-op ${fmt(x.noopRenderMs.median)} → ${fmt(y.noopRenderMs.median)} | DOM ${x.domElements} → ${y.domElements} | recriados ${x.elementsRecreatedByNoopRender} → ${y.elementsRecreatedByNoopRender}`);
  }
}

let screens = null;
if (a.screenshots && b.screenshots) {
  const byFile = new Map(a.screenshots.manifest.map((item) => [item.file, item]));
  const diffs = [];
  let identical = 0;
  for (const item of b.screenshots.manifest) {
    const base = byFile.get(item.file);
    if (base && base.sha256 === item.sha256) {
      identical += 1;
      continue;
    }
    const result = png.compare(fs.readFileSync(path.join(common.REPO_ROOT, a.screenshots.dir, item.file)), fs.readFileSync(path.join(common.REPO_ROOT, b.screenshots.dir, item.file)), 0);
    diffs.push({ file: item.file, ...result });
  }
  screens = { total: b.screenshots.manifest.length, identical, diffs, noise: [a.screenshots.noise, b.screenshots.noise].map((list) => Math.max(...list.map((item) => item.ratio || 0))) };
  console.log(`capturas: ${screens.total}, ${identical} idênticas, ${diffs.length} diferentes; ruído máximo ${screens.noise.join(" / ")}`);
  for (const item of diffs) console.log(`  ${item.file}: ${item.differentPixels} px (${(item.ratio * 100).toFixed(3)}%), delta máx ${item.maxDelta}`);
}
const outFile = path.join(common.OUT_ROOT, `app-compare-${baseLabel}-${label}.json`);
common.writeJson(outFile, { base: baseLabel, label, rows, sameScanResult: sameResult, tabs, screens });
console.log(`Saved ${outFile}`);
