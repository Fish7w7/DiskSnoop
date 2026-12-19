"use strict";

// Compares the two scan engines end to end (the same scanner, aggregation
// and classification) over one folder, alternating them, and checks that
// both give the same report.
//
//   node bench/engine-compare.js --target <folder> [--runs 5] [--warmup 1]
//                                [--threads n] [--label name]

const path = require("node:path");
const common = require("./lib/common");
const { runScanner, totals } = require("./lib/scanner-run");
const { differences } = require("./lib/report-diff");

const args = common.parseArgs(process.argv.slice(2), { runs: "5", warmup: "1" });

async function main() {
  const root = path.resolve(args.target || path.join(common.BENCH_ROOT, "corpus-s115-x1"));
  const scannerPath = path.join(common.REPO_ROOT, "src", "scanner", "scanner.js");
  const engines = { node: undefined, native: { mode: "native", ...(args.threads && { threads: Number(args.threads) }) } };
  const runs = { node: [], native: [] };
  const last = {};
  const warmup = Number(args.warmup);
  for (let index = 0; index < warmup + Number(args.runs); index += 1) {
    for (const name of index % 2 ? ["native", "node"] : ["node", "native"]) {
      const run = await runScanner({ scannerPath, root, engine: engines[name], keepResult: true });
      const used = run.measurement.engine;
      if (used.used !== name) throw new Error(`Expected ${name}, ran ${used.used} (${used.fallbackReason})`);
      last[name] = run.result;
      const total = totals(run);
      if (index >= warmup) runs[name].push(total);
      console.log(`${index < warmup ? "warm-up" : `run ${index - warmup + 1}`} ${name.padEnd(6)} ${Math.round(total.wallMs)} ms, CPU ${Math.round(total.cpuMs)} ms, scanner ${Math.round(total.scannerMB)} MB + helper ${Math.round(total.helperMB)} MB, ${run.files} files, ${run.directories} folders`);
    }
  }
  const summary = {};
  for (const name of ["node", "native"]) {
    summary[name] = Object.fromEntries(Object.keys(runs[name][0]).map((key) => [key, common.summarize(runs[name].map((run) => run[key]))]));
  }
  const diff = differences(last.node, last.native);
  const report = { kind: "engine-compare", cache: "warm", root, environment: common.environment(), code: common.codeIdentity(common.REPO_ROOT), files: last.native.files, directories: last.native.directories, skipped: last.native.skipped, measurement: last.native.measurement, summary, differences: diff, runs };
  const file = path.join(common.OUT_ROOT, `engine-${(args.label || path.basename(root)).replace(/[^\w.-]+/g, "_")}.json`);
  common.writeJson(file, report);
  for (const key of Object.keys(summary.node)) console.log(`${key.padEnd(17)} node ${summary.node[key].median.toFixed(0).padStart(8)}  native ${summary.native[key].median.toFixed(0).padStart(8)}  (${(summary.native[key].median / summary.node[key].median * 100).toFixed(0)}%)`);
  console.log(diff.length ? `Differences (${diff.length}):\n${diff.slice(0, 25).join("\n")}` : "Reports are identical.");
  console.log(`Saved ${file}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
