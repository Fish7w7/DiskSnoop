"use strict";

// Choice of the scan engine and the native query of the drives.
//
//   automatic      native engine on local NTFS volumes, until it fails once
//                  in this session; otherwise the compatibility engine
//   native         always tries the native engine
//   compatibility  Node's fs only
//
// In every mode a native engine that fails is replaced by the compatibility
// engine, which starts the scan again from the beginning (scanner.js).

const path = require("node:path");
const { execFile } = require("node:child_process");
const { ENGINE_FILE, verifyEngineBinary } = require("../scanner/engines/engine-binary");

const ENGINE_MODES = ["automatic", "native", "compatibility"];
const VOLUMES_TIMEOUT_MS = 5000;

function normalizeEngineMode(value) {
  return ENGINE_MODES.includes(value) ? value : "automatic";
}

// Packaged: resources\engine\. In development: engine\bin\.
function engineFilePath({ isPackaged, resourcesPath, appRoot }) {
  return isPackaged ? path.join(resourcesPath, "engine", ENGINE_FILE) : path.join(appRoot, "engine", "bin", ENGINE_FILE);
}

function selectEngine({ mode, fileSystem, failedBefore = false, enginePath, arch = process.arch, platform = process.platform }) {
  const selected = normalizeEngineMode(mode);
  if (selected === "compatibility") return { mode: selected };
  if (platform !== "win32" || arch !== "x64") return { mode: selected, reason: "ENGINE_PLATFORM" };
  if (selected === "automatic" && failedBefore) return { mode: selected, reason: "ENGINE_FAILED_BEFORE" };
  if (selected === "automatic" && String(fileSystem || "").toUpperCase() !== "NTFS") return { mode: selected, reason: "ENGINE_FILE_SYSTEM" };
  return { mode: selected, path: enginePath };
}

// "C:\tNTFS\ttotal\tfree\tname" per fixed drive, as `--volumes` prints it.
function parseVolumes(output) {
  return String(output || "").split("\n").filter(Boolean).map((line) => {
    const [letter, fileSystem, total, free, ...name] = line.split("\t");
    const size = Number(total);
    const available = Number(free);
    if (!/^[A-Z]:$/.test(letter) || !Number.isFinite(size) || !Number.isFinite(available) || size < available) throw new Error("Invalid volume list.");
    return { letter, name: name.join("\t"), type: "Unknown", total: size, free: available, used: size - available, fileSystem };
  });
}

async function listVolumes(enginePath, { verify = verifyEngineBinary, run = execFile } = {}) {
  await verify(enginePath);
  const output = await new Promise((resolve, reject) => {
    run(enginePath, ["--volumes"], {
      cwd: path.dirname(enginePath),
      env: { SystemRoot: process.env.SystemRoot || "C:\\Windows" },
      encoding: "utf8",
      timeout: VOLUMES_TIMEOUT_MS,
      windowsHide: true
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  const volumes = parseVolumes(output);
  if (!volumes.length) throw new Error("No volumes.");
  return volumes;
}

module.exports = { engineFilePath, listVolumes, normalizeEngineMode, parseVolumes, selectEngine };
