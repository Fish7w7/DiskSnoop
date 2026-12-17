"use strict";

// Scan snapshots: the single scan-snapshots.json (1.14.1, written with the
// F3 durability) against scans/index.json + scans/<id>.json.gz (F5).
//
// For each report size and number of stored reports, every operation runs in
// its own Node process (so its peak memory, maxRSS, is its own), on files in
// tmp/bench/scan-storage, warm cache:
//
//   save      store one new report (the store is already open)
//               old: read + parse the whole file, add, serialize, durable write
//               new: gzip, temporary + fsync, rename, read back and compare,
//                    durable write of the index
//   read      open one report (the oldest stored)
//   index     open the store and list what can be opened (new only; startup)
//   history   what the History tab needed: history.json + every snapshot
//             (old) or history.json + the index (new)
//   migrate   first start of 1.15: copy of every report of the old file
//
// Reports are synthetic, built from the 1.14.1 fixture with N candidates and
// unique paths. Nothing here measures the scanner.
//
//   node bench/scan-storage.js [--runs 7] [--sizes 40,2000,10000] [--counts 5,20]

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const common = require("./lib/common");

const args = common.parseArgs(process.argv.slice(2), { runs: "7", sizes: "40,2000,10000", counts: "5,20", child: "" });
const DIR = path.join(common.BENCH_ROOT, "scan-storage");
const FIXTURE = path.join(common.REPO_ROOT, "tests", "fixtures", "legacy", "scans", "v1.14.1.json");

function report(id, date, candidates) {
  const base = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  const items = Array.from({ length: candidates }, (_, index) => {
    const source = base.candidates[index % base.candidates.length];
    const dir = `C:\\Users\\bench\\AppData\\Local\\Folder${index % 97}\\Sub${index % 13}`;
    return { ...source, id: `candidate-${id}-${index}`, path: `${dir}\\file-${index}-${source.name}`, size: (source.size || 1000) + index, modifiedAt: new Date(Date.parse(date) - index * 1000).toISOString() };
  });
  return { ...base, id, startedAt: date, finishedAt: date, candidates: items };
}

function entry(result) {
  return { id: result.id, date: result.finishedAt, drive: result.drive?.letter || "", result };
}

const iso = (n) => new Date(Date.UTC(2026, 11, 1) + n * 60000).toISOString();
const userData = (size, count) => path.join(DIR, `s${size}-n${count}`);

// ---- Child: one operation, prints {ms, maxRSS} ---------------------------------

async function child(op, dir, size, count, run) {
  const { createDurableStore } = require("../src/main/durable-store");
  const { createScanStore } = require("../src/main/scan-store");
  const legacy = () => createDurableStore({ dir });
  const oldest = String(1000);
  let task;
  if (op === "old-save") {
    const result = report(String(5000 + run), iso(5000 + run), size);
    const store = legacy();
    task = () => store.update("scan-snapshots.json", (list) => [entry(result), ...list].slice(0, 20), { fallback: () => [], allowBackup: true, validate: Array.isArray });
  } else if (op === "new-save") {
    // Other ids than old-save: its reports reach the index through the copy
    // of scan-snapshots.json when the store opens (not timed).
    const result = report(String(7000 + run), iso(7000 + run), size);
    const store = createScanStore({ userData: dir });
    await store.ready();
    task = () => store.save(result);
  } else if (op === "old-read") {
    const store = legacy();
    task = async () => (await store.readJson("scan-snapshots.json", [])).find((item) => String(item.id) === oldest);
  } else if (op === "new-read") {
    const store = createScanStore({ userData: dir });
    await store.ready();
    task = () => store.load(oldest);
  } else if (op === "new-index") {
    task = () => createScanStore({ userData: dir }).list();
  } else if (op === "old-history") {
    const store = legacy();
    task = () => Promise.all([store.readJson("history.json", []), store.readJson("scan-snapshots.json", [])]);
  } else if (op === "new-history") {
    const store = legacy();
    task = () => Promise.all([store.readJson("history.json", []), createScanStore({ userData: dir }).list()]);
  } else if (op === "migrate") {
    task = () => createScanStore({ userData: dir }).ready();
  } else if (op === "noop") {
    task = async () => {};
  }
  const before = process.resourceUsage().maxRSS;
  const started = process.hrtime.bigint();
  const value = await task();
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (op.endsWith("read") && (!value || String(value.id) !== oldest)) throw new Error(`${op}: report not found`);
  process.stdout.write(`${JSON.stringify({ ms, maxRSS: process.resourceUsage().maxRSS, before })}\n`);
}

// ---- Parent ------------------------------------------------------------------

function measure(op, dir, size, count, runs, prepare = () => {}) {
  const samples = [];
  for (let run = 0; run < runs + 1; run += 1) {
    prepare();
    const result = spawnSync(process.execPath, [__filename, "--child", op, "--dir", dir, "--size", String(size), "--count", String(count), "--run", String(run)], { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`${op} failed: ${result.stderr}`);
    // The first run warms the cache and is discarded.
    if (run > 0) samples.push(JSON.parse(result.stdout.trim().split("\n").pop()));
  }
  return { ms: common.summarize(samples.map((item) => item.ms)), maxRSSMB: common.summarize(samples.map((item) => item.maxRSS / 1024)) };
}

function dirBytes(dir, filter = () => true) {
  let total = 0;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isFile() && filter(name)) total += stat.size;
  }
  return total;
}

async function setup(size, count) {
  const dir = userData(size, count);
  fs.mkdirSync(dir, { recursive: true });
  const entries = Array.from({ length: count }, (_, n) => entry(report(String(1000 + n), iso(n), size))).reverse();
  const text = JSON.stringify(entries, null, 2);
  fs.writeFileSync(path.join(dir, "scan-snapshots.json"), text);
  fs.writeFileSync(path.join(dir, "history.json"), JSON.stringify(entries.map((item) => ({ id: item.id, date: item.date, drive: "C:" })), null, 2));
  const { createScanStore } = require("../src/main/scan-store");
  await createScanStore({ userData: dir }).ready();
  const jsonBytes = entries.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0);
  return {
    dir,
    legacyBytes: Buffer.byteLength(text),
    jsonBytes,
    gzBytes: dirBytes(path.join(dir, "scans"), (name) => name.endsWith(".json.gz")),
    indexBytes: fs.statSync(path.join(dir, "scans", "index.json")).size
  };
}

async function main() {
  if (args.child) return child(args.child, args.dir, Number(args.size), Number(args.count), Number(args.run));
  const runs = Number(args.runs);
  common.resetOwnedDir(DIR);
  const rows = [];
  const baseline = measure("noop", DIR, 0, 0, 3);
  console.log(`baseline process: maxRSS ${baseline.maxRSSMB.median.toFixed(1)} MB`);
  for (const size of args.sizes.split(",").map(Number)) {
    for (const count of args.counts.split(",").map(Number)) {
      const info = await setup(size, count);
      const row = { candidates: size, stored: count, ...info, dir: undefined };
      row.compressionRatio = info.jsonBytes / info.gzBytes;
      // Reads first; saves change the stored set (steady state: retention
      // keeps it at 20, and a 5-report store grows by `runs` reports).
      row.oldRead = measure("old-read", info.dir, size, count, runs);
      row.newRead = measure("new-read", info.dir, size, count, runs);
      row.newIndex = measure("new-index", info.dir, size, count, runs);
      row.oldHistory = measure("old-history", info.dir, size, count, runs);
      row.newHistory = measure("new-history", info.dir, size, count, runs);
      row.oldSave = measure("old-save", info.dir, size, count, runs);
      row.newSave = measure("new-save", info.dir, size, count, runs);
      const migrateDir = `${info.dir}-migrate`;
      fs.mkdirSync(migrateDir, { recursive: true });
      fs.copyFileSync(path.join(info.dir, "history.json"), path.join(migrateDir, "history.json"));
      const legacyEntries = Array.from({ length: count }, (_, n) => entry(report(String(1000 + n), iso(n), size))).reverse();
      fs.writeFileSync(path.join(migrateDir, "scan-snapshots.json"), JSON.stringify(legacyEntries, null, 2));
      row.migrate = measure("migrate", migrateDir, size, count, Math.max(3, Math.floor(runs / 2)), () => fs.rmSync(path.join(migrateDir, "scans"), { recursive: true, force: true }));
      fs.rmSync(migrateDir, { recursive: true, force: true });
      fs.rmSync(info.dir, { recursive: true, force: true });
      rows.push(row);
      const fmt = (stats) => `${stats.ms.median.toFixed(1)} ms / ${stats.maxRSSMB.median.toFixed(0)} MB`;
      console.log(`${String(size).padStart(5)} cand. x ${String(count).padStart(2)} | old ${(info.legacyBytes / 1048576).toFixed(2)} MB, new ${((info.gzBytes + info.indexBytes) / 1048576).toFixed(2)} MB (x${row.compressionRatio.toFixed(1)}) | read ${fmt(row.oldRead)} -> ${fmt(row.newRead)} | history ${fmt(row.oldHistory)} -> ${fmt(row.newHistory)} | index ${fmt(row.newIndex)} | save ${fmt(row.oldSave)} -> ${fmt(row.newSave)} | migrate ${fmt(row.migrate)}`);
    }
  }
  common.resetOwnedDir(DIR);
  const out = path.join(common.OUT_ROOT, "scan-storage.json");
  common.writeJson(out, { kind: "scan-storage", environment: common.environment(), dir: DIR, runs, baselineMaxRSSMB: baseline.maxRSSMB, rows });
  console.log(`Saved ${path.relative(common.REPO_ROOT, out)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
