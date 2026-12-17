"use strict";

// Shared helpers for the DiskSnoop benchmarks. Everything here only reads the
// machine state, except the helpers that create or remove the benchmark's own
// folders, which refuse to touch anything outside BENCH_ROOT.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
// tmp/ is git-ignored. Every file the benchmarks create lives below it.
const BENCH_ROOT = path.join(REPO_ROOT, "tmp", "bench");
const OUT_ROOT = path.join(REPO_ROOT, "bench", "out");
const OWNER_MARKER = ".disksnoop-bench";

function isInside(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function assertBenchPath(target) {
  if (!isInside(target, BENCH_ROOT)) {
    throw new Error(`Refusing to touch a path outside ${BENCH_ROOT}: ${target}`);
  }
}

// Creates an empty folder owned by the benchmarks. An existing folder is only
// removed when it carries the owner marker written by a previous run.
function resetOwnedDir(target) {
  assertBenchPath(target);
  if (fs.existsSync(target)) {
    if (!fs.existsSync(path.join(target, OWNER_MARKER))) {
      throw new Error(`Refusing to remove ${target}: it was not created by the benchmarks.`);
    }
    fs.rmSync(target, { recursive: true, force: true });
  }
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, OWNER_MARKER), "Created by DiskSnoop bench. Safe to delete.\n");
  return target;
}

function median(values) {
  return percentile(values, 50);
}

// Nearest-rank percentile, so p90 of 5 samples is the largest one.
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

function summarize(values) {
  const clean = values.filter(Number.isFinite);
  return {
    n: clean.length,
    median: median(clean),
    p90: percentile(clean, 90),
    min: clean.length ? Math.min(...clean) : null,
    max: clean.length ? Math.max(...clean) : null
  };
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// Describes the code under test: the commit and whether src/ differs from the
// v1.14.1 tag (the baseline must be measured on unchanged application code).
function codeIdentity(appDir) {
  const sameRepo = path.resolve(appDir) === REPO_ROOT;
  const pkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
  const identity = { appDir, appVersion: pkg.version };
  if (sameRepo) {
    identity.commit = git(["rev-parse", "HEAD"]);
    identity.branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
    // Compares the working tree (committed or not) with the tag.
    try {
      execFileSync("git", ["diff", "--quiet", "v1.14.1", "--", "src"], { cwd: REPO_ROOT });
      identity.srcMatchesTag = true;
    } catch {
      identity.srcMatchesTag = false;
    }
  }
  return identity;
}

function environment() {
  const electronPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "node_modules", "electron", "package.json"), "utf8"));
  return {
    date: new Date().toISOString(),
    os: `${os.type()} ${os.release()}`,
    cpu: os.cpus()[0]?.model?.trim() || "",
    logicalCpus: os.cpus().length,
    totalMemoryGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    electron: electronPkg.version
  };
}

function electronExecutable() {
  const local = path.join(REPO_ROOT, "node_modules", "electron", "dist", "electron.exe");
  if (fs.existsSync(local)) return local;
  // A copy without node_modules (scripts/mutation-check.js, in tmp/): the
  // electron package exports the path of its executable.
  return require("electron");
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function parseArgs(argv, defaults = {}) {
  const args = { ...defaults };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) continue;
    const key = item.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      index += 1;
    }
  }
  return args;
}

module.exports = {
  REPO_ROOT,
  BENCH_ROOT,
  OUT_ROOT,
  OWNER_MARKER,
  assertBenchPath,
  resetOwnedDir,
  isInside,
  median,
  percentile,
  summarize,
  codeIdentity,
  environment,
  electronExecutable,
  writeJson,
  parseArgs
};
