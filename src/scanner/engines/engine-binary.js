"use strict";

// Origin and integrity of disksnoop-engine.exe. The executable has no
// Authenticode signature (docs/ASSINATURA-DIGITAL.md), so it is trusted only
// when it is the regular file in the app's own folder whose size and SHA-256
// were written into the app package when it was built. Checked immediately
// before every start.

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { EngineError } = require("./contract");

const ENGINE_FILE = "disksnoop-engine.exe";
const MAX_ENGINE_BYTES = 16 * 1024 * 1024;

// engine-manifest.json is written by scripts/build-engine.js. Without it
// (engine not built) there is no native engine.
function readManifest() {
  try {
    return require("./engine-manifest.json");
  } catch {
    return null;
  }
}

async function verifyEngineBinary(enginePath, manifest = readManifest()) {
  if (!manifest || !/^[a-f0-9]{64}$/.test(manifest.sha256 || "")) throw new EngineError("ENGINE_NOT_BUILT");
  if (!path.isAbsolute(String(enginePath || "")) || path.basename(enginePath) !== ENGINE_FILE) throw new EngineError("ENGINE_PATH");
  let content;
  try {
    const stat = await fs.lstat(enginePath);
    if (!stat.isFile() || stat.size !== manifest.bytes || stat.size > MAX_ENGINE_BYTES) throw new EngineError("ENGINE_INTEGRITY");
    content = await fs.readFile(enginePath);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError("ENGINE_MISSING", error.message);
  }
  if (crypto.createHash("sha256").update(content).digest("hex") !== manifest.sha256) throw new EngineError("ENGINE_INTEGRITY");
  return manifest;
}

module.exports = { ENGINE_FILE, readManifest, verifyEngineBinary };
