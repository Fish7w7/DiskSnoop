"use strict";

// Source of a released version, taken from its git tag (not a simulation of
// it): `git archive <tag> src package.json`, extracted once into
// tmp/legacy/<tag>. Its main.js runs in the same VM harness as the current one
// and resolves node_modules from the repository.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "../..");

function legacySource(tag = "v1.14.1") {
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "--verify", `${tag}^{commit}`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    throw new Error(`Tag ${tag} not found. Fetch tags (git fetch --tags) to run the compatibility tests.`);
  }
  const dir = path.join(ROOT, "tmp", "legacy", tag);
  const marker = path.join(dir, ".commit");
  const mainFile = path.join(dir, "src", "main", "main.js");
  if (fs.existsSync(mainFile) && fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === commit) return { dir, mainFile, commit };
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, "source.zip");
  // From the top of the repository: this copy of the tests may run from a
  // subfolder of it (scripts/mutation-check.js copies them into tmp/).
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: ROOT, encoding: "utf8" }).trim();
  execFileSync("git", ["archive", "--format=zip", "-o", archive, commit, "src", "package.json"], { cwd: top, stdio: "ignore" });
  // Windows' own tar (bsdtar) reads zip; another tar first on PATH may not.
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", archive, "-C", dir], { stdio: "ignore" });
  fs.rmSync(archive, { force: true });
  fs.writeFileSync(marker, commit);
  return { dir, mainFile, commit };
}

module.exports = { legacySource };
