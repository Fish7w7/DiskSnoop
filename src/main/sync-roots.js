"use strict";

const path = require("node:path");
const { pathKey } = require("../renderer/candidate-space");

// Reads the folders registered with the Windows Cloud Files API (OneDrive,
// Dropbox, Google Drive, iCloud and others) plus OneDrive's own account list.
// Only registry values are read: no file inside a sync root is opened, because
// reading a cloud-only placeholder makes Windows download it.
const SYNC_ROOTS_SCRIPT = String.raw`
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$roots = New-Object System.Collections.Generic.List[object]
$errors = New-Object System.Collections.Generic.List[string]
$registryRead = $false
$manager = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager"
try {
  if (Test-Path -LiteralPath $manager) {
    foreach ($provider in @(Get-ChildItem -LiteralPath $manager -ErrorAction Stop)) {
      $userRoots = Join-Path $provider.PSPath "UserSyncRoots"
      if (-not (Test-Path -LiteralPath $userRoots)) { continue }
      $key = Get-Item -LiteralPath $userRoots -ErrorAction Stop
      foreach ($name in $key.GetValueNames()) {
        $value = [string]$key.GetValue($name)
        if ($value) { $roots.Add([PSCustomObject]@{ path = $value; provider = ($provider.PSChildName -split "!")[0]; source = "syncRootManager" }) }
      }
    }
  }
  $registryRead = $true
} catch {
  $errors.Add("syncRootManager: " + $_.Exception.Message)
}
$accounts = "HKCU:\Software\Microsoft\OneDrive\Accounts"
try {
  if (Test-Path -LiteralPath $accounts) {
    foreach ($account in @(Get-ChildItem -LiteralPath $accounts -ErrorAction Stop)) {
      $folder = [string](Get-ItemProperty -LiteralPath $account.PSPath -ErrorAction SilentlyContinue).UserFolder
      if ($folder) { $roots.Add([PSCustomObject]@{ path = $folder; provider = "OneDrive"; source = "oneDriveAccounts" }) }
    }
  }
} catch {
  $errors.Add("oneDriveAccounts: " + $_.Exception.Message)
}
[PSCustomObject]@{ registryRead = $registryRead; roots = $roots.ToArray(); errors = $errors.ToArray() } | ConvertTo-Json -Depth 4 -Compress
`;

const ENVIRONMENT_ROOTS = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"];

function normalizeRootPath(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.includes("\0") || !path.win32.isAbsolute(raw)) return "";
  const normalized = path.win32.normalize(raw);
  const root = path.win32.parse(normalized).root;
  // A whole drive registered as a sync root is kept as the drive root itself.
  return normalized.length > root.length ? normalized.replace(/[\\/]+$/, "") : root;
}

function environmentRoots(env = {}) {
  return ENVIRONMENT_ROOTS
    .map((name) => normalizeRootPath(env[name]))
    .filter(Boolean)
    .map((rootPath) => ({ path: rootPath, provider: "OneDrive", source: "environment" }));
}

function uniqueRoots(roots) {
  const byKey = new Map();
  for (const root of roots) {
    const rootPath = normalizeRootPath(root?.path);
    if (!rootPath) continue;
    const key = pathKey(rootPath);
    if (!byKey.has(key)) byKey.set(key, { path: rootPath, provider: String(root.provider || ""), source: String(root.source || "") });
  }
  return [...byKey.values()];
}

// A result is reliable only when the Cloud Files registry was read and every
// path decoded cleanly. Anything else must be treated as "unknown".
function parseSyncRootsOutput(output, env = {}) {
  const fromEnvironment = environmentRoots(env);
  let parsed;
  try {
    parsed = JSON.parse(String(output || ""));
  } catch {
    return { roots: uniqueRoots(fromEnvironment), reliable: false, errors: ["invalid-output"] };
  }
  const listed = Array.isArray(parsed?.roots) ? parsed.roots : parsed?.roots ? [parsed.roots] : [];
  const errors = (Array.isArray(parsed?.errors) ? parsed.errors : parsed?.errors ? [parsed.errors] : []).map(String);
  const garbled = listed.some((root) => /�/.test(String(root?.path || "")));
  const unusable = listed.some((root) => root?.path && !normalizeRootPath(root.path));
  return {
    roots: uniqueRoots([...listed, ...fromEnvironment]),
    reliable: parsed?.registryRead === true && !garbled && !unusable,
    errors: [...errors, ...(garbled ? ["garbled-path"] : []), ...(unusable ? ["unusable-path"] : [])]
  };
}

// "inside": the item is a sync root or lives in one.
// "contains": the item is a folder that holds a sync root.
function syncRootRelation(itemPath, roots = []) {
  const key = pathKey(itemPath);
  if (!key) return "";
  for (const root of roots) {
    const rootKey = pathKey(root?.path ?? root);
    if (!rootKey) continue;
    if (key === rootKey || key.startsWith(`${rootKey}\\`)) return "inside";
  }
  for (const root of roots) {
    const rootKey = pathKey(root?.path ?? root);
    if (rootKey && rootKey.startsWith(`${key}\\`)) return "contains";
  }
  return "";
}

function createSyncRootDetector({ runPowerShell, env = process.env, platform = process.platform, ttlMs = 30000, now = Date.now } = {}) {
  let cached = null;
  let cachedAt = 0;
  let pending = null;

  function unavailable(error) {
    return { roots: uniqueRoots(environmentRoots(env)), reliable: false, errors: [String(error || "unavailable")] };
  }

  async function detect({ force = false } = {}) {
    if (!force && cached && now() - cachedAt < ttlMs) return cached;
    if (pending) return pending;
    if (platform !== "win32" || typeof runPowerShell !== "function") {
      cached = unavailable("unsupported-platform");
      cachedAt = now();
      return cached;
    }
    pending = Promise.resolve()
      .then(() => runPowerShell(SYNC_ROOTS_SCRIPT, { timeout: 15000 }))
      .then((output) => parseSyncRootsOutput(output, env))
      .catch((error) => unavailable(error?.message || error))
      .then((result) => {
        cached = result;
        cachedAt = now();
        pending = null;
        return result;
      });
    return pending;
  }

  return {
    detect,
    // Before the first detection completes nothing is known: fail closed.
    current: () => cached || { roots: uniqueRoots(environmentRoots(env)), reliable: false, errors: ["not-detected"] }
  };
}

module.exports = {
  createSyncRootDetector,
  environmentRoots,
  normalizeRootPath,
  parseSyncRootsOutput,
  syncRootRelation
};
