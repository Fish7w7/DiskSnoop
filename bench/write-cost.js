"use strict";

// Cost of the durable writes (F3) against the 1.14.1 method.
//
//   1.14.1: writeFile(<name>-<uuid>.tmp) + rename        (no fsync, no backup)
//   1.15:   durable-store.writeJson: temporary + fsync + backup link + rename
//
// Files of the sizes DiskSnoop writes: settings, quarantine records, history
// (50 entries) and scan snapshots (20 scans of the F1 corpus). Measured in a
// folder under tmp/bench (same disk as the repository).
//
//   node bench/write-cost.js [--runs 30] [--dir <folder>]

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const common = require("./lib/common");
const { createDurableStore } = require("../src/main/durable-store");

const args = common.parseArgs(process.argv.slice(2), { runs: "30", dir: path.join(common.BENCH_ROOT, "write-cost") });

function payloads() {
  const fixtures = path.join(common.REPO_ROOT, "tests", "fixtures", "legacy");
  const scan = JSON.parse(fs.readFileSync(path.join(fixtures, "scans", "v1.14.1.json"), "utf8"));
  const quarantine = JSON.parse(fs.readFileSync(path.join(fixtures, "quarantine.json"), "utf8"));
  const records = quarantine.records || quarantine;
  const history = Array.from({ length: 50 }, (_, index) => ({ id: `scan-${index}`, date: new Date(2026, 0, 1 + index).toISOString(), drive: "C:", candidates: 38, duplicates: 3, skipped: 0, reviewable: 123456789, usedBefore: 1, freeBefore: 2, usedAfter: 1, freeAfter: 2, durationMs: 5000, movedToQuarantine: 0, restoredFromQuarantine: 0, permanentlyDeleted: 0 }));
  return [
    { file: "settings.json", value: { settingsVersion: 1, theme: "dark", language: "pt-BR", ignoredPaths: [], includedPaths: [], update: { checkOnStartup: true } } },
    { file: "quarantine.json", value: Array.from({ length: 4 }, () => records).flat() },
    { file: "history.json", value: history },
    { file: "scan-snapshots.json", value: Array.from({ length: 20 }, (_, index) => ({ id: `scan-${index}`, date: scan.finishedAt, drive: "C:", result: scan })) }
  ];
}

async function legacyWrite(dir, file, value) {
  const temporary = path.join(dir, `${file}-${crypto.randomUUID()}.tmp`);
  await fsp.writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
  await fsp.rename(temporary, path.join(dir, file));
}

async function measure(runs, write) {
  const times = [];
  for (let index = 0; index < runs + 3; index += 1) {
    const started = process.hrtime.bigint();
    await write();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    if (index >= 3) times.push(ms);
  }
  return common.summarize(times);
}

async function main() {
  const dir = path.resolve(args.dir);
  common.resetOwnedDir(dir);
  const store = createDurableStore({ dir });
  const runs = Number(args.runs);
  const rows = [];
  for (const { file, value } of payloads()) {
    const bytes = Buffer.byteLength(JSON.stringify(value, null, 2));
    const legacy = await measure(runs, () => legacyWrite(dir, file, value));
    const durable = await measure(runs, () => store.writeJson(file, value));
    rows.push({ file, bytes, legacy, durable });
    console.log(`${file.padEnd(20)} ${(bytes / 1024).toFixed(1).padStart(8)} KB  1.14.1 ${legacy.median.toFixed(1)} ms (p90 ${legacy.p90.toFixed(1)})  1.15 ${durable.median.toFixed(1)} ms (p90 ${durable.p90.toFixed(1)})  +${(durable.median - legacy.median).toFixed(1)} ms`);
  }
  const out = path.join(common.OUT_ROOT, "write-cost.json");
  common.writeJson(out, { kind: "write-cost", environment: common.environment(), dir, runs, rows });
  console.log(`Saved ${path.relative(common.REPO_ROOT, out)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
