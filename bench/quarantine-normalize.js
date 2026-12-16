"use strict";

// Cost of reading quarantine records in format 2 (F4) at several volumes.
//
//   parse        JSON.parse of the file as 1.14.1 wrote it (reference)
//   normalize    JSON.parse + normalizeList of 1.14.1 records (first read)
//   toStored     records.map(toStored): what is written back
//   parse2       JSON.parse of the file in format 2 (reference for steady)
//   steady       JSON.parse + normalizeList of format-2 records (every later
//                read)
//   migrate      the first write: copy of the old file to Recovery, then the
//                durable write of format 2 (F3), on disk under tmp/bench
//   write        a durable write of format 2 alone (any later save)
//
// Synthetic records built from the 1.14.1 fixture, with every status and
// unknown fields; ids unique. Measured in one process, warm.
//
//   node bench/quarantine-normalize.js [--runs 15] [--sizes 100,1000,10000,50000]

const fs = require("node:fs");
const path = require("node:path");
const common = require("./lib/common");
const { createDurableStore } = require("../src/main/durable-store");
const { normalizeList, toStored } = require("../src/main/quarantine-records");

const args = common.parseArgs(process.argv.slice(2), { runs: "15", sizes: "100,1000,10000,50000" });

function synthetic(count) {
  const fixture = JSON.parse(fs.readFileSync(path.join(common.REPO_ROOT, "tests", "fixtures", "legacy", "quarantine.json"), "utf8"));
  const base = (fixture.records || fixture).filter((record) => record.status !== "Status editado manualmente");
  return Array.from({ length: count }, (_, index) => {
    const source = base[index % base.length];
    return { ...source, id: `${source.id}-${index}`, name: `${index}-${source.name}`, quarantinePath: `${source.quarantinePath}-${index}`, extraFromAnotherVersion: index % 7 === 0 ? { note: "kept" } : undefined };
  });
}

function time(runs, task) {
  const times = [];
  for (let index = 0; index < runs + 2; index += 1) {
    const started = process.hrtime.bigint();
    task();
    if (index >= 2) times.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  return common.summarize(times);
}

async function timeAsync(runs, task) {
  const times = [];
  for (let index = 0; index < runs + 2; index += 1) {
    const started = process.hrtime.bigint();
    await task(index);
    if (index >= 2) times.push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  return common.summarize(times);
}

async function main() {
  const runs = Number(args.runs);
  const dir = path.join(common.BENCH_ROOT, "quarantine-normalize");
  common.resetOwnedDir(dir);
  const rows = [];
  for (const size of args.sizes.split(",").map(Number)) {
    const legacy = synthetic(size);
    const legacyText = JSON.stringify(legacy, null, 2);
    const parsed = () => JSON.parse(legacyText);
    const migrated = normalizeList(parsed()).records.map(toStored);
    const migratedText = JSON.stringify(migrated);
    // Fewer rounds where one round takes seconds.
    const rounds = size >= 10000 ? Math.max(5, Math.floor(runs / 3)) : runs;
    const row = {
      size,
      legacyBytes: Buffer.byteLength(legacyText),
      storedBytes: Buffer.byteLength(JSON.stringify(migrated, null, 2)),
      parse: time(rounds, parsed),
      normalize: time(rounds, () => normalizeList(parsed())),
      toStored: (() => { const { records } = normalizeList(parsed()); return time(rounds, () => records.map(toStored)); })(),
      parse2: time(rounds, () => JSON.parse(migratedText)),
      steady: time(rounds, () => normalizeList(JSON.parse(migratedText)))
    };
    const store = createDurableStore({ dir });
    row.migrate = await timeAsync(rounds, async () => {
      fs.writeFileSync(path.join(dir, "quarantine.json"), legacyText);
      fs.rmSync(path.join(dir, "Recovery"), { recursive: true, force: true });
      await store.preserveCopy("quarantine.json", "pre-v2");
      await store.writeJson("quarantine.json", migrated);
    });
    row.write = await timeAsync(rounds, () => store.writeJson("quarantine.json", migrated));
    rows.push(row);
    const fmt = (stats) => `${stats.median.toFixed(1)} (p90 ${stats.p90.toFixed(1)})`;
    console.log(`${String(size).padStart(6)} records ${(row.legacyBytes / 1048576).toFixed(2).padStart(6)} MB | parse ${fmt(row.parse)} | normalize ${fmt(row.normalize)} | toStored ${fmt(row.toStored)} | parse2 ${fmt(row.parse2)} | steady ${fmt(row.steady)} | migrate ${fmt(row.migrate)} | write ${fmt(row.write)} ms`);
  }
  common.resetOwnedDir(dir);
  const out = path.join(common.OUT_ROOT, "quarantine-normalize.json");
  common.writeJson(out, { kind: "quarantine-normalize", environment: common.environment(), dir, runs, rows });
  console.log(`Saved ${path.relative(common.REPO_ROOT, out)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
