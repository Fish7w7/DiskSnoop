"use strict";

// F6 of 1.15: cost of the hard link accounting. Runs the scanner before F6
// (extracted from a git ref) and the current one alternately, under the same
// conditions, and checks the totals against the corpus recount.
//
//   node bench/hardlinks-bench.js [--base <git ref>] [--rounds 6]
//                                 [--target corpus|<absolute folder>]
//                                 [--no-hash] [--label name]
//   node bench/hardlinks-bench.js --ledger [--identities 100000]
//
// The first round of each scanner is a warm-up and is not counted. --no-hash
// turns the duplicate hashing off (it reads files of 50 MB or more), to see
// the cost of the walk alone. --ledger measures, in Electron's V8, the memory
// the ledger keeps per identity (WinSxS-like paths, 2 links per file).
// Only metadata is read, except the files the scanner hashes (read-only).
// Nothing is written outside tmp/bench and bench/out.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const common = require("./lib/common");
const { runScanner } = require("./lib/scanner-run");

const args = common.parseArgs(process.argv.slice(2), { base: "c52bb04", rounds: "6", target: "corpus", identities: "100000" });

function extractBase(ref) {
  const commit = execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], { cwd: common.REPO_ROOT, encoding: "utf8" }).trim();
  const dir = path.join(common.BENCH_ROOT, `scanner-${commit.slice(0, 12)}`);
  if (!fs.existsSync(path.join(dir, "src", "scanner", "scanner.js"))) {
    common.resetOwnedDir(dir);
    const archive = path.join(dir, "source.zip");
    execFileSync("git", ["archive", "--format=zip", "-o", archive, commit, "src", "package.json"], { cwd: common.REPO_ROOT, stdio: "ignore" });
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xf", archive, "-C", dir], { stdio: "ignore" });
    fs.rmSync(archive, { force: true });
  }
  return { commit, dir };
}

function ledgerMemory() {
  // Runs this file again in Electron's Node with --expose-gc.
  if (typeof global.gc !== "function") {
    const output = execFileSync(common.electronExecutable(), ["--expose-gc", __filename, "--ledger", "--identities", args.identities, "--child"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8"
    });
    const result = JSON.parse(output.trim().split("\n").pop());
    const file = path.join(common.OUT_ROOT, "hardlinks-ledger.json");
    common.writeJson(file, { kind: "hardlinks-ledger", environment: common.environment(), ...result });
    console.log(result);
    console.log(`Saved ${file}`);
    return;
  }
  const { createHardLinkLedger } = require("../src/scanner/hardlinks");
  const { pathKey } = require("../src/renderer/candidate-space");
  const count = Number(args.identities);
  const rootKey = pathKey("C:\\Windows");
  const system32 = pathKey("C:\\Windows\\System32");
  const dirs = [];
  for (let index = 0; index < count / 5; index += 1) dirs.push(pathKey(`C:\\Windows\\WinSxS\\amd64_microsoft-windows-component-${index.toString(16).padStart(8, "0")}_31bf3856ad364e35_10.0.26100.1_none_${index}`));
  global.gc();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const ledger = createHardLinkLedger({ reliable: true, pathKey });
  for (let index = 0; index < count; index += 1) {
    const stat = { dev: 0x5a3c1f22, ino: 2 ** 40 + index, size: 4096 + index, nlink: 2 };
    ledger.add({ dirKey: dirs[Math.floor(index / 5)], name: `component-file-${index}.dll`, rootKey, stat });
    ledger.add({ dirKey: system32, name: `component-file-${index}.dll`, rootKey, stat });
  }
  global.gc();
  global.gc();
  const retained = process.memoryUsage().heapUsed - before;
  const summary = ledger.summary();
  console.log(JSON.stringify({ identities: summary.trackedIdentities, foldersWithDebit: summary.foldersWithDebit, retainedHeapBytes: retained, bytesPerIdentity: Math.round(retained / count) }));
}

async function compare() {
  const base = extractBase(args.base);
  const isCorpus = args.target === "corpus";
  const root = isCorpus ? path.join(common.BENCH_ROOT, "corpus-s115-x1") : path.resolve(args.target);
  const manifestFile = path.join(common.BENCH_ROOT, "corpus-s115-x1.manifest.json");
  if (isCorpus && !fs.existsSync(manifestFile)) throw new Error("Generate the corpus first: node bench/scanner-bench.js --regenerate");
  const corpus = isCorpus ? JSON.parse(fs.readFileSync(manifestFile, "utf8")).measured : null;
  const scanners = { base: path.join(base.dir, "src", "scanner", "scanner.js"), f6: path.join(common.REPO_ROOT, "src", "scanner", "scanner.js") };
  const settings = args["no-hash"] ? { verifyDuplicateHashes: false } : {};
  const runs = { base: [], f6: [] };
  for (let round = 0; round <= Number(args.rounds); round += 1) {
    for (const [name, scannerPath] of Object.entries(scanners)) {
      const run = await runScanner({ scannerPath, root, settings });
      const row = {
        warmup: round === 0,
        wallMs: run.wallMs,
        cpuMs: run.cpuMs,
        peakWorkingSetMB: run.peakWorkingSetBytes / 1024 ** 2,
        sampledPeakHeapUsedMB: run.sampledPeakHeapUsedBytes / 1024 ** 2,
        entriesPerSecond: run.entriesPerSecond,
        files: run.files,
        directories: run.directories,
        skipped: run.skipped,
        mappedBytes: run.mappedBytes,
        measurement: run.measurement
      };
      runs[name].push(row);
      console.log(`${row.warmup ? "warm-up" : `round ${round}`} ${name}: ${Math.round(row.wallMs)} ms, CPU ${Math.round(row.cpuMs)} ms, peak WS ${row.peakWorkingSetMB.toFixed(1)} MB${row.measurement ? `, unique ${row.measurement.uniqueBytes}, identities ${row.measurement.hardLinks.trackedIdentities}` : ""}`);
    }
  }
  const summary = {};
  for (const [name, list] of Object.entries(runs)) {
    const measured = list.filter((run) => !run.warmup);
    const pick = (key) => common.summarize(measured.map((run) => run[key]));
    summary[name] = { wallMs: pick("wallMs"), cpuMs: pick("cpuMs"), peakWorkingSetMB: pick("peakWorkingSetMB"), sampledPeakHeapUsedMB: pick("sampledPeakHeapUsedMB"), entriesPerSecond: pick("entriesPerSecond") };
  }
  const last = runs.f6[runs.f6.length - 1];
  const accuracy = corpus && {
    files: [last.files, corpus.files],
    logicalBytes: [last.measurement.logicalBytes, corpus.logicalBytes],
    uniqueBytes: [last.measurement.uniqueBytes, corpus.uniqueBytes],
    hardLinkBytesExcluded: [last.measurement.hardLinkBytesExcluded, corpus.hardLinkExtraBytes],
    linkedFiles: [last.measurement.hardLinks.linkedFiles, corpus.linkedFiles],
    exact: last.measurement.uniqueBytes === corpus.uniqueBytes && last.measurement.logicalBytes === corpus.logicalBytes && last.files === corpus.files
  };
  const label = args.label || `${isCorpus ? "corpus" : "folder"}${args["no-hash"] ? "-nohash" : ""}`;
  const file = path.join(common.OUT_ROOT, `hardlinks-${label.replace(/[^\w.-]+/g, "_")}.json`);
  common.writeJson(file, { kind: "hardlinks", environment: common.environment(), base: { ref: args.base, commit: base.commit }, target: isCorpus ? "corpus-s115-x1" : root, settings, summary, accuracy, runs });
  for (const [name, item] of Object.entries(summary)) console.log(`${name}: wall ${Math.round(item.wallMs.median)} ms, CPU ${Math.round(item.cpuMs.median)} ms, peak WS ${item.peakWorkingSetMB.median.toFixed(1)} MB (${item.peakWorkingSetMB.min.toFixed(1)}–${item.peakWorkingSetMB.max.toFixed(1)}), heap ${item.sampledPeakHeapUsedMB.median.toFixed(2)} MB`);
  if (accuracy) console.log(`accuracy: ${accuracy.exact ? "exact" : "DIFFERENT"} (${JSON.stringify(accuracy)})`);
  console.log(`Saved ${file}`);
}

(args.ledger ? Promise.resolve().then(ledgerMemory) : compare()).catch((error) => {
  console.error(error);
  process.exit(1);
});
