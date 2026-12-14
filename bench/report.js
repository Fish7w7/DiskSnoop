"use strict";

// Builds the compact summary committed with a baseline report, from the raw
// results in bench/out/ (which stay out of Git).
//
//   node bench/report.js [--label baseline-1.14.1] [--out docs/benchmarks/data/baseline-1.14.1.json]

const fs = require("node:fs");
const path = require("node:path");
const common = require("./lib/common");

const args = common.parseArgs(process.argv.slice(2), { label: "baseline-1.14.1" });
const outFile = path.resolve(args.out || path.join(common.REPO_ROOT, "docs", "benchmarks", "data", `${args.label}.json`));
const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);

const scannerCorpus = read(path.join(common.OUT_ROOT, "scanner-corpus.json"));
const scannerWindows = read(path.join(common.OUT_ROOT, "scanner-windows.json"));
const app = read(path.join(common.OUT_ROOT, `app-${args.label}.json`));
const manifest = read(path.join(common.BENCH_ROOT, "corpus-s115-x1.manifest.json"));

const compactScanner = (report) => report && {
  label: report.label,
  cache: report.cache,
  code: report.code,
  environment: report.environment,
  summary: report.summary,
  runs: report.runs.map(({ warmup, wallMs, cpuMs, userCpuMs, systemCpuMs, peakWorkingSetBytes, files, directories, skipped, mappedBytes, candidates, duplicateGroups }) => ({ warmup, wallMs, cpuMs, userCpuMs, systemCpuMs, peakWorkingSetBytes, files, directories, skipped, mappedBytes, candidates, duplicateGroups }))
};

const summary = {
  label: args.label,
  generatedAt: new Date().toISOString(),
  corpus: manifest && { generatorVersion: manifest.generatorVersion, seed: manifest.seed, scale: manifest.scale, measured: manifest.measured },
  scanner: { corpus: compactScanner(scannerCorpus), windows: compactScanner(scannerWindows) },
  accuracy: scannerCorpus && manifest && {
    filesMatch: scannerCorpus.runs.every((run) => run.files === manifest.measured.files),
    directoriesMatch: scannerCorpus.runs.every((run) => run.directories === manifest.measured.directories + 1),
    mappedBytes: scannerCorpus.runs[1].mappedBytes,
    logicalBytes: manifest.measured.logicalBytes,
    uniqueBytes: manifest.measured.uniqueBytes,
    hardLinkOvercountBytes: scannerCorpus.runs[1].mappedBytes - manifest.measured.uniqueBytes
  },
  app: app && {
    code: app.code,
    environment: app.environment,
    windowContentSize: app.windowContentSize,
    bootWelcome: { wallMs: app.bootWelcome.wallMs, readyInPageMs: app.bootWelcome.readyInPageMs },
    bootRestored: { wallMs: app.bootRestored.wallMs, readyInPageMs: app.bootRestored.readyInPageMs },
    metrics: app.metrics,
    scanInApp: app.scanInApp,
    renderPtBR: app.renderPtBR,
    renderEnUS: app.renderEnUS,
    screenshots: app.screenshots && {
      count: app.screenshots.count,
      devicePixelRatio: app.screenshots.devicePixelRatio,
      noise: app.screenshots.noise,
      manifest: app.screenshots.manifest
    }
  }
};

common.writeJson(outFile, summary);
console.log(`Saved ${outFile} (${Math.round(fs.statSync(outFile).size / 1024)} KB)`);
