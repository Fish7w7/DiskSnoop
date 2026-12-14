"use strict";

// Scanner benchmark: runs the real DiskSnoop scanner (src/scanner/scanner.js,
// unmodified) over a target folder, the way the app does it (forked with
// Electron's Node runtime), and records wall time, CPU time and peak memory.
//
//   node bench/scanner-bench.js [--target corpus|<absolute folder>] [--runs 5]
//                               [--warmup 1] [--app <app dir>] [--regenerate]
//                               [--seed 115] [--scale 1] [--label name]
//
// Only metadata is read, except files over the duplicate threshold, which the
// scanner hashes (read-only). Nothing is written outside tmp/bench and
// bench/out.

const fs = require("node:fs");
const path = require("node:path");
const common = require("./lib/common");
const { generateCorpus, measureTree } = require("./lib/corpus");
const { runScanner, SCAN_SETTINGS } = require("./lib/scanner-run");

const args = common.parseArgs(process.argv.slice(2), { target: "corpus", runs: "5", warmup: "1", seed: "115", scale: "1" });
const appDir = path.resolve(args.app || common.REPO_ROOT);
const corpusDir = path.join(common.BENCH_ROOT, `corpus-s${args.seed}-x${args.scale}`);

function runScan(root) {
  return runScanner({ scannerPath: path.join(appDir, "src", "scanner", "scanner.js"), root });
}

async function main() {
  const isCorpus = args.target === "corpus";
  const root = isCorpus ? corpusDir : path.resolve(args.target);
  let corpus = null;
  if (isCorpus) {
    const manifestFile = path.join(corpusDir, "..", `${path.basename(corpusDir)}.manifest.json`);
    if (args.regenerate || !fs.existsSync(manifestFile)) {
      const started = Date.now();
      const generated = generateCorpus(corpusDir, { seed: Number(args.seed), scale: Number(args.scale) });
      const measured = await measureTree(corpusDir);
      corpus = { ...generated, generationMs: Date.now() - started, measured };
      common.writeJson(manifestFile, corpus);
      console.log(`Corpus generated in ${corpus.generationMs} ms: ${measured.files} files, ${measured.directories} folders.`);
    } else {
      corpus = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    }
  }

  const runs = [];
  const total = Number(args.warmup) + Number(args.runs);
  for (let index = 0; index < total; index += 1) {
    const run = await runScan(root);
    const warmup = index < Number(args.warmup);
    runs.push({ ...run, warmup });
    console.log(`${warmup ? "warm-up" : `run ${index - Number(args.warmup) + 1}`}: ${Math.round(run.wallMs)} ms, CPU ${Math.round(run.cpuMs)} ms, peak WS ${Math.round(run.peakWorkingSetBytes / 1024 ** 2)} MB, ${run.files} files`);
  }
  const measured = runs.filter((run) => !run.warmup);
  const pick = (key) => common.summarize(measured.map((run) => run[key]));
  const report = {
    kind: "scanner",
    cache: "warm",
    label: args.label || (isCorpus ? "corpus" : root),
    target: isCorpus ? { corpus: path.basename(corpusDir), seed: Number(args.seed), scale: Number(args.scale) } : { path: root },
    environment: common.environment(),
    code: common.codeIdentity(appDir),
    settings: SCAN_SETTINGS,
    corpus,
    summary: {
      wallMs: pick("wallMs"),
      cpuMs: pick("cpuMs"),
      userCpuMs: pick("userCpuMs"),
      systemCpuMs: pick("systemCpuMs"),
      peakWorkingSetMB: common.summarize(measured.map((run) => run.peakWorkingSetBytes / 1024 ** 2)),
      sampledPeakHeapUsedMB: common.summarize(measured.map((run) => run.sampledPeakHeapUsedBytes / 1024 ** 2)),
      entriesPerSecond: pick("entriesPerSecond"),
      resultJsonKB: common.summarize(measured.map((run) => run.resultJsonBytes / 1024))
    },
    // Accuracy against the corpus manifest is computed by bench/report.js.
    runs
  };
  const outFile = path.join(common.OUT_ROOT, `scanner-${report.label.replace(/[^\w.-]+/g, "_")}.json`);
  common.writeJson(outFile, report);
  console.log(`Saved ${outFile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
