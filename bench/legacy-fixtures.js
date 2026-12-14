"use strict";

// Data compatibility baseline.
//
//   node bench/legacy-fixtures.js generate   (writes tests/fixtures/legacy/)
//   node bench/legacy-fixtures.js golden     (records what 1.14.1 reads)
//
// generate: runs the real scanner of each released version (v1.10.0 to
// v1.14.1, extracted from the git tags into tmp/bench) over the synthetic
// corpus. The results are the scan snapshots those versions wrote, with the
// corpus folder replaced by a placeholder. Quarantine records cover every
// format and status written since the first versions (see quarantine.json).
//
// golden: seeds an isolated userData with those files, starts the current app
// (1.14.1 for the baseline) and records what it reads back through its own
// IPC (history, quarantine after the startup reconciliation, each snapshot)
// and what it rewrites on disk. Later versions must read the same data the
// same way, except for documented measurement changes.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const common = require("./lib/common");
const harness = require("./lib/app-harness");
const { runScanner } = require("./lib/scanner-run");

const TAGS = ["v1.10.0", "v1.11.0", "v1.12.0", "v1.13.0", "v1.14.0", "v1.14.1"];
const FIXTURES = path.join(common.REPO_ROOT, "tests", "fixtures", "legacy");
const corpusDir = path.join(common.BENCH_ROOT, "corpus-s115-x1");
const args = common.parseArgs(process.argv.slice(3), { label: "baseline-1.14.1" });
const appDir = path.resolve(args.app || common.REPO_ROOT);

// Replaces every occurrence of a folder (as it appears inside JSON strings)
// with a placeholder, and back.
function swap(value, from, to) {
  const escapedFrom = JSON.stringify(from).slice(1, -1);
  const escapedTo = JSON.stringify(to).slice(1, -1);
  return JSON.parse(JSON.stringify(value).split(escapedFrom).join(escapedTo));
}

function extractTag(tag) {
  const dir = path.join(common.BENCH_ROOT, "versions", tag);
  common.resetOwnedDir(dir);
  const archive = path.join(dir, "src.tar");
  execFileSync("git", ["archive", "--format=tar", "-o", archive, tag, "src"], { cwd: common.REPO_ROOT });
  // Relative path: GNU tar reads "D:..." as a remote host.
  execFileSync("tar", ["-xf", "src.tar"], { cwd: dir });
  return path.join(dir, "src", "scanner", "scanner.js");
}

async function generate() {
  if (!fs.existsSync(`${corpusDir}.manifest.json`)) throw new Error("Corpus missing: run node bench/scanner-bench.js --regenerate first.");
  fs.mkdirSync(path.join(FIXTURES, "scans"), { recursive: true });
  for (const tag of TAGS) {
    const scannerPath = extractTag(tag);
    const run = await runScanner({ scannerPath, root: corpusDir, keepResult: true });
    const result = swap(run.result, corpusDir, "{{CORPUS}}");
    common.writeJson(path.join(FIXTURES, "scans", `${tag}.json`), result);
    console.log(`${tag}: ${result.files} files, ${result.candidates.length} candidates, ${result.duplicateGroups.length} duplicate groups, cleanupVersion ${result.cleanupVersion ?? "-"}`);
  }
}

// History entry with the fields every version since 1.10 writes.
function historyEntry(result, extra = {}) {
  const candidateSpace = require(path.join(appDir, "src", "renderer", "candidate-space.js"));
  return {
    id: result.id,
    date: result.finishedAt,
    drive: result.drive?.letter || "D:",
    candidates: result.candidates.length,
    duplicates: result.duplicateGroups?.length || 0,
    skipped: result.skipped || 0,
    reviewable: candidateSpace.uniqueBytes(result.candidates.filter(candidateSpace.isReviewable)),
    duplicateReviewable: (result.duplicateGroups || []).reduce((sum, group) => sum + (group.reviewableBytes || 0), 0),
    usedBefore: 500 * 1024 ** 3,
    freeBefore: 431 * 1024 ** 3,
    usedAfter: 500 * 1024 ** 3,
    freeAfter: 431 * 1024 ** 3,
    durationMs: Date.parse(result.finishedAt) - Date.parse(result.startedAt),
    movedToQuarantine: 0,
    restoredFromQuarantine: 0,
    permanentlyDeleted: 0,
    ...extra
  };
}

// Creates the quarantine files listed in the fixture and resolves its
// placeholders, including file identities computed with the app's own
// statIdentity (they depend on the files created here).
function materializeQuarantine(fixture, places) {
  const { statIdentity } = require(path.join(appDir, "src", "scanner", "cleanup-context.js"));
  const resolve = (value) => value.replace("{{QUARANTINE}}", places.quarantine).replace("{{ORIGINALS}}", places.originals);
  for (const [relative, spec] of Object.entries(fixture.layout)) {
    const target = resolve(relative);
    common.assertBenchPath(target);
    if (spec.kind === "dir") {
      fs.mkdirSync(path.join(target, "conteudo"), { recursive: true });
      fs.writeFileSync(path.join(target, "conteudo", "a.txt"), Buffer.alloc(spec.size, 3));
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.alloc(spec.size, 5));
    }
  }
  const records = swap(swap(fixture.records, "{{QUARANTINE}}", places.quarantine), "{{ORIGINALS}}", places.originals);
  return JSON.parse(JSON.stringify(records), (key, value) => {
    if (typeof value === "string" && value.startsWith("{{IDENTITY:")) {
      const file = resolve(value.slice("{{IDENTITY:".length, -2));
      return statIdentity(fs.lstatSync(file));
    }
    return value;
  });
}

async function golden() {
  const scans = TAGS.map((tag) => ({ tag, result: swap(JSON.parse(fs.readFileSync(path.join(FIXTURES, "scans", `${tag}.json`), "utf8")), "{{CORPUS}}", corpusDir) }));
  const quarantineFixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, "quarantine.json"), "utf8"));
  const workDir = path.join(common.BENCH_ROOT, `legacy-${args.label}`);
  common.resetOwnedDir(workDir);
  const appDataRoot = path.join(workDir, "appdata");
  const userData = harness.userDataDir(appDataRoot, appDir);
  const places = { quarantine: path.join(userData, "Quarantine"), originals: path.join(workDir, "originals") };
  fs.mkdirSync(places.originals, { recursive: true });
  // Newest first, as the app stores them. The oldest entry omits two optional
  // fields (duplicateReviewable and durationMs) to check that a partial or
  // hand-edited entry is tolerated. Every version since 1.8 writes both.
  const ordered = [...scans].reverse();
  const history = ordered.map(({ tag, result }) => {
    const entry = historyEntry(result);
    if (tag === "v1.10.0") {
      delete entry.duplicateReviewable;
      delete entry.durationMs;
    }
    return entry;
  });
  const snapshots = ordered.map(({ result }) => ({ id: result.id, date: result.finishedAt, drive: result.drive?.letter || "D:", result }));
  const quarantine = materializeQuarantine(quarantineFixture, places);
  harness.seedFiles(userData, {
    "settings.json": harness.benchSettings({ quarantinePath: "" }),
    "history.json": history,
    "scan-snapshots.json": snapshots,
    "quarantine.json": quarantine
  });

  const { app, page } = await harness.launch({ appDir, appDataRoot });
  await harness.waitReady(page);
  const read = await page.evaluate(async (ids) => {
    const api = window.diskScope;
    const loaded = {};
    for (const id of ids) loaded[id] = await api.loadScanSnapshot(id);
    return { history: await api.listHistory(), quarantine: await api.listQuarantine(), snapshots: loaded };
  }, snapshots.map((item) => item.id));
  await app.close();

  const candidateSpace = require(path.join(appDir, "src", "renderer", "candidate-space.js"));
  const placeholders = (value) => swap(swap(swap(value, places.quarantine, "{{QUARANTINE}}"), places.originals, "{{ORIGINALS}}"), corpusDir, "{{CORPUS}}");
  const report = {
    kind: "legacy-golden",
    label: args.label,
    code: common.codeIdentity(appDir),
    environment: common.environment(),
    scans: scans.map(({ tag, result }) => {
      const loaded = read.snapshots[result.id];
      if (!loaded) return { tag, loaded: false };
      const normalized = candidateSpace.ensureUniqueItemIds(JSON.parse(JSON.stringify(loaded)));
      const duplicateIds = normalized.duplicateGroups.flatMap((group) => (group.items || []).map((item) => item.id));
      const originalDuplicateIds = loaded.duplicateGroups.flatMap((group) => (group.items || []).map((item) => item.id));
      return {
        tag,
        loaded: true,
        cleanupVersion: loaded.cleanupVersion ?? null,
        measurementVersion: loaded.measurementVersion ?? null,
        files: loaded.files,
        directories: loaded.directories,
        mappedBytes: loaded.mappedBytes,
        candidates: loaded.candidates.length,
        reviewableBytes: candidateSpace.uniqueBytes(normalized.candidates.filter(candidateSpace.isReviewable)),
        largeFolders: loaded.largeFolders.length,
        duplicateGroups: loaded.duplicateGroups.length,
        duplicateItems: duplicateIds.length,
        duplicateIdsUniqueAsStored: new Set(originalDuplicateIds).size === originalDuplicateIds.length,
        duplicateIdsUniqueAfterLoad: new Set(duplicateIds).size === duplicateIds.length,
        riskValues: [...new Set(loaded.candidates.map((item) => item.risk))].sort()
      };
    }),
    history: placeholders(read.history),
    quarantineAsRead: placeholders(read.quarantine),
    quarantineOnDiskAfterStart: placeholders(JSON.parse(fs.readFileSync(path.join(userData, "quarantine.json"), "utf8"))),
    historyFileUnchanged: fs.readFileSync(path.join(userData, "history.json"), "utf8") === JSON.stringify(history, null, 2),
    snapshotsFileUnchanged: fs.readFileSync(path.join(userData, "scan-snapshots.json"), "utf8") === JSON.stringify(snapshots, null, 2)
  };
  // Identities depend on the files created for this run; keep only whether
  // they were present.
  const stripIdentity = (records) => records.map((record) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, /identity$/i.test(key) && value && typeof value === "object" ? "<identity>" : value])));
  report.quarantineAsRead = stripIdentity(report.quarantineAsRead);
  report.quarantineOnDiskAfterStart = stripIdentity(report.quarantineOnDiskAfterStart);
  const outFile = path.join(FIXTURES, `golden-${args.label.replace(/^baseline-/, "")}.json`);
  common.writeJson(outFile, report);
  console.log(`Saved ${outFile}`);
  for (const scan of report.scans) console.log(`${scan.tag}: files ${scan.files}, bytes ${scan.mappedBytes}, candidates ${scan.candidates}, duplicate IDs unique as stored: ${scan.duplicateIdsUniqueAsStored}`);
  console.log(`quarantine statuses after start: ${report.quarantineAsRead.map((record) => `${record.id}=${record.status}`).join(", ")}`);
}

const command = process.argv[2];
(command === "generate" ? generate() : command === "golden" ? golden() : Promise.reject(new Error("Usage: node bench/legacy-fixtures.js generate|golden")))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
