"use strict";

// Builds disksnoop-engine.exe (engine/, Rust) and writes the manifest with
// its size and SHA-256 that the app checks before starting it.
//
//   node scripts/build-engine.js
//
// The Cargo target folder and the temporary files stay inside the project
// (tmp/), unless CARGO_TARGET_DIR is already set.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const ENGINE_DIR = path.join(ROOT, "engine");
const ENGINE_FILE = path.join(ENGINE_DIR, "bin", "disksnoop-engine.exe");
const MANIFEST_FILE = path.join(ROOT, "src", "scanner", "engines", "engine-manifest.json");
const TARGET = "x86_64-pc-windows-msvc";

function main() {
  const targetDir = process.env.CARGO_TARGET_DIR || path.join(ROOT, "tmp", "cargo-target");
  const temp = path.join(ROOT, "tmp", "cargo-temp");
  fs.mkdirSync(temp, { recursive: true });
  execFileSync("cargo", ["build", "--release", "--locked"], {
    cwd: ENGINE_DIR,
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: targetDir, TEMP: temp, TMP: temp }
  });
  fs.mkdirSync(path.dirname(ENGINE_FILE), { recursive: true });
  fs.copyFileSync(path.join(targetDir, TARGET, "release", "disksnoop-engine.exe"), ENGINE_FILE);
  const content = fs.readFileSync(ENGINE_FILE);
  const version = fs.readFileSync(path.join(ENGINE_DIR, "Cargo.toml"), "utf8").match(/^version = "([^"]+)"/m)[1];
  const manifest = { version, bytes: content.length, sha256: crypto.createHash("sha256").update(content).digest("hex") };
  fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Engine ${version}: ${manifest.bytes} bytes, sha256 ${manifest.sha256}`);
}

if (require.main === module) main();

module.exports = { ENGINE_FILE, MANIFEST_FILE };
