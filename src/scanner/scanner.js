const fs = require("node:fs/promises");
const fscb = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { isSensitiveWindowsPath } = require("../main/quarantine-safety");
const candidateSpace = require("../renderer/candidate-space");
const codes = require("../shared/codes");
const { classifyFile, classifyFolder, cacheChildLayout, directoryProtection, directoryContentRestriction, entryNames, protectedContext, statIdentity } = require("./cleanup-context");
const { createHardLinkLedger, exactFolder, isReliableFileSystem, needsBigIntStat } = require("./hardlinks");
const { EngineError } = require("./engines/contract");
const { createNodeEngine } = require("./engines/node-engine");
const { createNativeEngine } = require("./engines/native-engine");

let paused = false;
let cancelled = false;
let config = null;
let lastProgressAt = 0;
// The engine that enumerates files in this attempt (engines/contract.js).
let engine = null;

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
// Paths without access are listed individually up to this limit (the same
// limit as the elevated recheck). `skipped` keeps the exact total; the
// report is incomplete when skipped > skippedPaths.length. The limit only
// affects this list: classification, protections and totals do not use it.
const MAX_SKIPPED_PATH_DETAILS = 500;

// Everything an attempt accumulates. A scan that changes engine starts again
// from a new state: results of two engines are never combined.
const createState = () => ({
  files: 0,
  directories: 0,
  skipped: 0,
  skippedPaths: new Map(),
  mappedBytes: 0,
  // Bytes allocated on the volume, each file once (native engine only).
  allocatedBytes: 0,
  cloudFiles: 0,
  candidates: [],
  largeFolders: [],
  duplicateBuckets: new Map(),
  duplicateHashSkipped: 0,
  currentPath: "",
  currentRoot: "",
  // Hard link accounting (measurementVersion 2), created in start().
  hardLinks: null,
  candidateRunId: ""
});
let state = createState();

function nowIso() {
  return new Date().toISOString();
}

function post(type, payload) {
  if (process.send) process.send({ type, payload });
}

function skippedReason(error) {
  const code = String(error?.code || "").trim();
  if (code) return code;
  const message = String(error?.message || "").trim();
  return message || "UNKNOWN";
}

function recordSkippedPath(itemPath, error) {
  state.skipped += 1;
  const normalizedPath = String(itemPath || "").trim();
  if (!normalizedPath) return;
  const key = normalizedPath.toLowerCase();
  if (!state.skippedPaths.has(key) && state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) return;
  state.skippedPaths.set(key, {
    path: normalizedPath,
    reason: skippedReason(error)
  });
}

function toLowerPath(value) {
  return String(value || "").toLowerCase();
}

function isSensitive(itemPath) {
  return isSensitiveWindowsPath(itemPath);
}

function isIgnored(itemPath) {
  return config.ignoredPaths.length > 0 && config.ignoredPaths.some((ignored) => isInsideRoot(itemPath, ignored));
}

function isInsideSyncRoot(itemPath) {
  const key = candidateSpace.pathKey(itemPath);
  return config.syncRoots.some((root) => key === root || key.startsWith(`${root}\\`));
}

// Mirrors the quarantine policy: without a confirmed app inventory, folders
// inside AppData cannot be told apart from data of installed apps.
function inventoryRestriction(dirPath) {
  return config.appInventoryReliable !== true && /[\\/]appdata[\\/]/i.test(dirPath) ? "inventoryUnavailable" : "";
}

function isInsideRoot(itemPath, rootPath) {
  const normalized = toLowerPath(path.resolve(itemPath));
  const root = toLowerPath(path.resolve(rootPath));
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return normalized === root || normalized.startsWith(prefix);
}

function scanRoots(rootPath) {
  const requested = (config.includedPaths || []).filter(Boolean);
  if (!requested.length) return [rootPath];
  const included = requested.filter((itemPath) => path.isAbsolute(itemPath) && isInsideRoot(itemPath, rootPath));
  if (!included.length) throw new Error("Nenhuma pasta incluída pertence ao volume selecionado.");
  return candidateSpace.removeCoveredItems(included.map((itemPath) => ({ path: itemPath, kind: "directory" }))).map((item) => item.path);
}

async function waitIfPaused() {
  while (paused && !cancelled) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (cancelled) throw new Error("Scan cancelado pelo usuario.");
}

function maybeProgress(force = false) {
  const now = Date.now();
  if (!force && now - lastProgressAt < 350) return;
  lastProgressAt = now;
  const progress = Math.min(96, 8 + Math.floor(Math.log10(state.files + state.directories + 10) * 18));
  post("progress", {
    progress,
    currentPath: state.currentPath,
    files: state.files,
    directories: state.directories,
    skipped: state.skipped,
    mappedBytes: state.mappedBytes,
    candidates: state.candidates.length
  });
}

// A file whose lstat reports more than one link (see hardlinks.js). Its id
// is read again with BigInt precision only when the Number id may have been
// rounded. Measurement only.
async function trackHardLink(dirPath, dirKey, entry, stat) {
  const name = entry.name;
  let bigStat = null;
  if (state.hardLinks.reliable && needsBigIntStat(stat)) {
    state.hardLinks.bigIntStatReads += 1;
    try {
      bigStat = await engine.exactStat(path.join(dirPath, name), entry, stat);
    } catch {
      bigStat = null;
    }
  }
  return state.hardLinks.ledger.add({ dir: dirPath, dirKey, name, root: state.currentRoot, stat, bigStat });
}

// Unique size of a folder item: its logical size minus the bytes of files
// whose winning link is in another folder (hardlinks.js). Logical size kept.
function withUniqueSize(item) {
  if (!item || item.kind === "file" || typeof item.size !== "number") return item;
  item.uniqueSize = Math.max(0, item.size - state.hardLinks.ledger.debit(item.path));
  for (const child of item.children || []) withUniqueSize(child);
  return item;
}

function addCandidate(candidate) {
  if (!candidate.path || candidate.size <= 0) return;
  state.candidates.push({
    id: `candidate-${state.candidateRunId}-${state.candidates.length}`,
    ...candidate
  });
}

// Each file is visited once per scan, so a digest of the full normalized path is
// unique within a report (a truncated path prefix was not).
function duplicateItemId(filePath) {
  return `dup-file-${crypto.createHash("sha256").update(candidateSpace.pathKey(filePath)).digest("hex").slice(0, 24)}`;
}

function trackDuplicateCandidate(filePath, stat) {
  const minSize = Number(config.duplicateFileSize || 50 * MB);
  if (stat.size < minSize || isSensitive(filePath)) return;
  const name = path.basename(filePath);
  const key = `${name.toLowerCase()}::${stat.size}`;
  const list = state.duplicateBuckets.get(key) || [];
  list.push({
    id: duplicateItemId(filePath),
    name,
    path: filePath,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    kind: "file",
    identity: statIdentity(stat)
  });
  state.duplicateBuckets.set(key, list);
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fscb.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => {
      if (cancelled) {
        stream.destroy(new Error("Scan cancelado pelo usuario."));
        return;
      }
      hash.update(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function duplicateGroupFromItems(items, index, { hashSuspended = false } = {}) {
  const sorted = [...items].sort((a, b) => new Date(b.modifiedAt || 0) - new Date(a.modifiedAt || 0));
  const size = sorted[0]?.size || 0;
  const contentHash = sorted[0]?.contentHash || "";
  const hashConfirmed = Boolean(contentHash);
  return {
    id: hashConfirmed
      ? `duplicate-hash-${index}-${contentHash.slice(0, 16)}`
      : `duplicate-${index}-${Buffer.from(`${sorted[0]?.name || ""}${size}`).toString("base64").slice(0, 12)}`,
    name: sorted[0]?.name || "Arquivo",
    size,
    copies: sorted.length,
    reviewableBytes: size * Math.max(0, sorted.length - 1),
    confidence: hashConfirmed ? "Hash confirmado" : "Possível duplicado",
    contentHash: hashConfirmed ? contentHash : "",
    algorithm: hashConfirmed ? "SHA-256" : "Nome e tamanho",
    reason: hashConfirmed
      ? "Arquivos com mesmo nome, mesmo tamanho e mesmo hash SHA-256. Ainda assim, o DiskSnoop não move nada automaticamente."
      : hashSuspended || (config?.verifyDuplicateHashes !== false && config?.syncRootsReliable !== true)
        ? "Arquivos com mesmo nome e tamanho encontrados em caminhos diferentes. A verificação por hash foi suspensa porque não foi possível confirmar quais pastas são sincronizadas com a nuvem. Compare o conteúdo antes de mover qualquer cópia."
        : "Arquivos com mesmo nome e tamanho encontrados em caminhos diferentes. Ative a verificação por hash ou compare o conteúdo antes de mover qualquer cópia.",
    items: sorted
  };
}

async function duplicateGroups() {
  const candidateGroups = [...state.duplicateBuckets.values()]
    .filter((items) => items.length > 1)
    .sort((a, b) => (b[0]?.size || 0) * b.length - (a[0]?.size || 0) * a.length)
    .slice(0, 250);

  // Reading a cloud-only placeholder downloads it. When the sync folders could
  // not be identified, no file content is read at all.
  if (config.verifyDuplicateHashes === false || config.syncRootsReliable !== true) {
    return candidateGroups
      .map((items, index) => duplicateGroupFromItems(items, index, { hashSuspended: config.verifyDuplicateHashes !== false }))
      .sort((a, b) => b.reviewableBytes - a.reviewableBytes)
      .slice(0, 250);
  }

  const groups = [];
  let processed = 0;
  for (const items of candidateGroups) {
    await waitIfPaused();
    processed += 1;
    // Files in a sync folder are never read: that would download placeholders.
    if (items.some((item) => isInsideSyncRoot(item.path) || protectedContext(item.path) === "cloudSync")) {
      groups.push(duplicateGroupFromItems(items, processed, { hashSuspended: true }));
      continue;
    }
    const byHash = new Map();
    for (const item of items) {
      await waitIfPaused();
      state.currentPath = item.path;
      maybeProgress(true);
      try {
        const contentHash = await hashFile(item.path);
        const hashedItem = { ...item, contentHash };
        const list = byHash.get(contentHash) || [];
        list.push(hashedItem);
        byHash.set(contentHash, list);
      } catch {
        state.duplicateHashSkipped += 1;
      }
    }

    for (const [contentHash, hashedItems] of byHash.entries()) {
      if (hashedItems.length < 2) continue;
      groups.push(duplicateGroupFromItems(hashedItems, processed));
    }
  }

  return groups
    .sort((a, b) => b.reviewableBytes - a.reviewableBytes)
    .slice(0, 250);
}

function summarizeChild(record, child) {
  record.children.push({ name: child.name, path: child.path, size: child.size, type: child.type });
  record.children.sort((a, b) => b.size - a.size);
  if (record.children.length > 8) record.children.length = 8;
}

function removeRedundantChildCandidates(candidates) {
  return candidateSpace.removeCoveredItems(candidates, (parent, child) => (
    parent.type === child.type
      && candidateSpace.riskLevel(parent) === candidateSpace.riskLevel(child)
      && parent.reasonCode === child.reasonCode
  ));
}

function fileCandidate(filePath, stat, restriction) {
  if (stat.size < Math.min(10 * MB, config.largeFileSize)) return;
  const details = classifyFile(filePath, stat, config);
  if (!details) return;
  addCandidate({
    ...details,
    name: path.basename(filePath),
    path: filePath,
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    kind: "file",
    identity: statIdentity(stat),
    isLargeFile: stat.size >= config.largeFileSize,
    ...(restriction && { riskLevel: "protected", restrictionCode: restriction })
  });
}

async function scanDir(dirPath, directoryStat, parentNames, inheritedRestriction = "", depth = 0) {
  if (paused || cancelled) await waitIfPaused();
  if (isIgnored(dirPath)) return null;

  state.directories += 1;
  state.currentPath = dirPath;
  maybeProgress();

  const record = {
    name: path.basename(dirPath) || dirPath,
    path: dirPath,
    size: 0,
    files: 0,
    type: codes.LEGACY_TYPE.directory,
    modifiedAt: null,
    children: [],
    risk: isSensitive(dirPath) ? codes.LEGACY_RISK.protected : codes.LEGACY_RISK.review,
    identity: statIdentity(directoryStat),
    restriction: inheritedRestriction
  };

  let entries;
  try {
    entries = await engine.readFolder(dirPath, depth);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    recordSkippedPath(dirPath, error);
    record.restriction ||= "unverified";
    return record;
  }
  const names = entryNames(entries);
  let cacheChildren;
  const pathRestriction = inheritedRestriction
    || (isInsideSyncRoot(dirPath) ? "cloudSync" : "")
    || (config.installedRoots.has(candidateSpace.pathKey(dirPath)) ? "application" : directoryProtection(dirPath, names));
  record.restriction = pathRestriction || directoryContentRestriction(dirPath, names) || inventoryRestriction(dirPath);
  const dependencyRoot = record.name.toLowerCase() === "node_modules";
  // Path key of this folder, computed at its first hard-linked file.
  let dirKey = "";
  // Latest change of the contents (ms); a Date only in the finished record.
  let modifiedMs = null;
  const prefix = dirPath.endsWith("\\") ? dirPath : `${dirPath}\\`;

  for (const entry of entries) {
    if (paused || cancelled) await waitIfPaused();
    const fullPath = prefix + entry.name;
    state.currentPath = fullPath;

    let stat;
    try {
      stat = engine.stat(fullPath, entry);
      if (stat instanceof Promise) stat = await stat;
    } catch (error) {
      if (error instanceof EngineError) throw error;
      recordSkippedPath(fullPath, error);
      record.restriction ||= "unverified";
      continue;
    }
    if (stat.isSymbolicLink()) {
      if (await engine.isMountedVolume(fullPath, entry)) recordSkippedPath(fullPath, { code: "MOUNTED_VOLUME" });
      record.restriction ||= "linkedContent";
      continue;
    }

    if (stat.isDirectory()) {
      // Listing a folder that is only in the cloud would make the provider
      // fetch it: it is reported as not read.
      if (stat.remoteList) {
        recordSkippedPath(fullPath, { code: "CLOUD_ONLY" });
        record.restriction ||= "unverified";
        continue;
      }
      const child = await scanDir(fullPath, stat, names, pathRestriction || (stat.cloud ? "cloudSync" : ""), depth + 1);
      if (!child) {
        record.restriction ||= "unverified";
        continue;
      }
      if (child.restriction) record.restriction ||= "protectedDescendant";
      if (child.cacheLayout !== undefined) (cacheChildren ||= Object.create(null))[entry.name.toLowerCase()] = child.cacheLayout;
      record.size += child.size;
      record.files += child.files;
      if (child.modifiedAt && (modifiedMs === null || child.modifiedAt.getTime() > modifiedMs)) modifiedMs = child.modifiedAt.getTime();
      summarizeChild(record, child);
      continue;
    }

    if (!stat.isFile()) {
      record.restriction ||= "unverified";
      continue;
    }
    if (isIgnored(fullPath)) {
      record.restriction ||= "unverified";
      continue;
    }
    state.files += 1;
    state.mappedBytes += stat.size;
    let counted = "";
    if (stat.nlink > 1) counted = await trackHardLink(dirPath, (dirKey ||= candidateSpace.pathKey(dirPath)), entry, stat);
    if (engine.measuresAllocated && counted !== "deduplicated") state.allocatedBytes += stat.allocated;
    if (stat.cloud) state.cloudFiles += 1;
    record.size += stat.size;
    record.files += 1;
    if (modifiedMs === null || stat.mtimeMs > modifiedMs) modifiedMs = stat.mtimeMs;
    const canBeProtectedFile = /\.(?:exe|msi|sys)$|^(?:bootmgr|bootnxt|ntuser\.dat|usrclass\.dat)/i.test(entry.name);
    const fileRestriction = stat.nlink !== 1 ? "linkedContent"
      : stat.cloud ? "cloudSync"
      : pathRestriction || (dependencyRoot ? "installedDependency" : canBeProtectedFile ? protectedContext(fullPath) : "");
    if (fileRestriction) record.restriction ||= fileRestriction === "linkedContent" ? fileRestriction : "protectedDescendant";
    if (!fileRestriction) trackDuplicateCandidate(fullPath, stat);
    fileCandidate(fullPath, stat, fileRestriction);
    maybeProgress();
  }

  if (modifiedMs !== null) record.modifiedAt = new Date(Math.round(modifiedMs));
  const modifiedAt = record.modifiedAt ? record.modifiedAt.toISOString() : null;
  record.cacheLayout = cacheChildLayout(record.name.toLowerCase(), entries, cacheChildren);
  const details = classifyFolder(record.path, config, {
    names,
    parentNames,
    entries,
    children: cacheChildren || {},
    modifiedAt: record.modifiedAt,
    protectedReason: pathRestriction
  });
  if (record.size >= config.largeFolderSize) {
    state.largeFolders.push(buildLargeFolderItem(record, state.largeFolders.length, modifiedAt, details));
  }
  const recognizedCache = details?.type === "Caches" && !["unknownCache", "npmRoot"].includes(details.reasonCode);
  const minSize = recognizedCache || details?.type === "Componentes" ? 10 * MB : 50 * MB;
  if (details && (record.size >= minSize || details.type === "Projetos dev")) {
    addCandidate({
      ...details,
      name: record.name,
      path: record.path,
      size: record.size,
      files: record.files,
      modifiedAt,
      kind: "directory",
      identity: record.identity,
      ...(record.restriction && { riskLevel: "protected", restrictionCode: record.restriction }),
      children: record.children
    });
  }

  return record;
}

function buildLargeFolderItem(record, index = 0, modifiedAt = null, details = null) {
  const sensitive = isSensitive(record?.path);
  return {
    id: `folder-${index}-${Buffer.from(record.path).toString("base64").slice(0, 14)}`,
    name: record.name,
    path: record.path,
    size: record.size,
    files: record.files,
    modifiedAt: modifiedAt || (record.modifiedAt instanceof Date ? record.modifiedAt.toISOString() : record.modifiedAt || null),
    risk: sensitive ? codes.LEGACY_RISK.protected : record.risk,
    security: sensitive ? codes.LEGACY_RISK.protected : codes.LEGACY_RISK.review,
    kind: "directory",
    identity: record.identity,
    ...(details && { riskLevel: details.riskLevel }),
    ...(record.restriction && { riskLevel: "protected", restrictionCode: record.restriction }),
    reason: sensitive
      ? "Componente protegido mostrado apenas para transparência de uso do disco."
      : "Pasta acima do limite configurado para pastas grandes.",
    children: record.children || []
  };
}

async function inspectScanRoot(rootPath) {
  const stat = await fs.lstat(rootPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("A raiz do scan precisa ser uma pasta real.");
  }
  if (candidateSpace.pathKey(await fs.realpath(rootPath)) !== candidateSpace.pathKey(rootPath)) {
    throw new Error("A raiz do scan aponta para outro local.");
  }
  await engine.openRoot(rootPath, stat);
  let parent = path.dirname(rootPath);
  if (parent === rootPath) return scanDir(rootPath, stat);

  let parentNames;
  let restriction = "";
  for (let current = parent; current !== path.dirname(current); current = path.dirname(current)) {
    const parentStat = await fs.lstat(current);
    if (parentStat.isSymbolicLink()) throw new Error("A raiz do scan passa por um link ou junction.");
    const names = entryNames(await fs.readdir(current, { withFileTypes: true }));
    if (current === parent) parentNames = names;
    restriction ||= config.installedRoots.has(candidateSpace.pathKey(current)) ? "application" : directoryProtection(current, names);
  }
  return scanDir(rootPath, stat, parentNames, restriction);
}

async function start(payload) {
  config = {
    ...payload.settings,
    ignoredPaths: payload.settings.ignoredPaths || [],
    includedPaths: payload.settings.includedPaths || [],
    installedRoots: new Set((payload.settings.installedRoots || []).map(candidateSpace.pathKey)),
    syncRoots: (payload.settings.syncRoots || []).map(candidateSpace.pathKey).filter(Boolean),
    syncRootsReliable: payload.settings.syncRootsReliable === true,
    appInventoryReliable: payload.settings.appInventoryReliable === true
  };
  const startedAt = nowIso();
  post("progress", { progress: 2, currentPath: payload.root, files: 0, directories: 0, skipped: 0, mappedBytes: 0, candidates: 0 });
  const requested = payload.engine || { mode: "compatibility" };
  let fallbackReason = "";
  try {
    if (requested.mode !== "compatibility" && requested.path) {
      try {
        engine = createNativeEngine({ enginePath: requested.path, ignoredPaths: config.ignoredPaths, ...(requested.threads && { threads: requested.threads }) });
        await runScan(payload, startedAt, { requested: requested.mode, used: "native", fallbackReason: "" });
        return;
      } catch (error) {
        if (!(error instanceof EngineError) || cancelled) throw error;
        fallbackReason = error.code;
        console.error("Native engine failed, starting again with the compatibility engine:", error.code, error.message);
      } finally {
        engine.dispose();
      }
    }
    engine = createNodeEngine();
    await runScan(payload, startedAt, { requested: requested.mode, used: "node", fallbackReason: fallbackReason || requested.reason || "" });
  } catch (error) {
    post("error", { error: error.message });
  }
}

// One complete attempt with the current engine, from an empty state.
async function runScan(payload, startedAt, engineUse) {
  state = createState();
  state.candidateRunId = crypto.randomBytes(8).toString("hex");
  const identityReliable = isReliableFileSystem(payload.drive?.fileSystem);
  state.hardLinks = {
    reliable: identityReliable,
    bigIntStatReads: 0,
    ledger: createHardLinkLedger({ reliable: identityReliable, reason: identityReliable ? "" : "fileSystem" })
  };
  const roots = scanRoots(payload.root);
  const rootSummaries = [];
  for (const rootPath of roots) {
    state.currentPath = rootPath;
    state.currentRoot = exactFolder(rootPath);
    maybeProgress(true);
    try {
      const summary = await inspectScanRoot(rootPath);
      if (summary) {
        await engine.finishRoot();
        rootSummaries.push(summary);
      }
    } catch (error) {
      if (cancelled || error instanceof EngineError) throw error;
      recordSkippedPath(rootPath, error);
    } finally {
      engine.closeRoot();
    }
  }
  state.largeFolders.sort((a, b) => b.size - a.size);
  state.largeFolders.forEach(withUniqueSize);
  state.candidates.forEach(withUniqueSize);
  rootSummaries.forEach(withUniqueSize);
  state.candidates = removeRedundantChildCandidates(state.candidates);
  state.candidates.sort((a, b) => Number(a.riskLevel === "protected") - Number(b.riskLevel === "protected") || b.size - a.size);
  const result = {
    cleanupVersion: candidateSpace.CLEANUP_CONTEXT_VERSION,
    id: `${Date.now()}`,
    drive: payload.drive,
    root: payload.root,
    startedAt,
    finishedAt: nowIso(),
    files: state.files,
    directories: state.directories,
    skipped: state.skipped,
    skippedPaths: [...state.skippedPaths.values()],
    mappedBytes: state.mappedBytes,
    // Since 1.15 (F6). mappedBytes stays the logical size (every path),
    // as in measurement version 1.
    measurementVersion: codes.MEASUREMENT_VERSION,
    measurement: {
      logicalBytes: state.mappedBytes,
      uniqueBytes: state.mappedBytes - state.hardLinks.ledger.excludedBytes,
      // exact | partial (some linked paths counted per path) | notDeduplicated.
      uniqueBytesStatus: state.hardLinks.ledger.uniqueBytesStatus(),
      hardLinkBytesExcluded: state.hardLinks.ledger.excludedBytes,
      // Space the files take on the volume (clusters, NTFS compression and
      // sparse files; cloud-only files take none), each identity once.
      allocatedBytes: engine.measuresAllocated ? state.allocatedBytes : null,
      allocatedBytesStatus: engine.measuresAllocated ? state.hardLinks.ledger.uniqueBytesStatus() : "notMeasured",
      ...(engine.measuresAllocated && { cloudFiles: state.cloudFiles }),
      engine: { ...engineUse, ...(engine.usage() && { helper: engine.usage() }) },
      folderAttribution: "smallestPath",
      hardLinks: { ...state.hardLinks.ledger.summary(), bigIntStatReads: state.hardLinks.bigIntStatReads }
    },
    rootSummary: rootSummaries[0] || null,
    scanRoots: roots,
    largeFolders: state.largeFolders.slice(0, 500),
    candidates: state.candidates.slice(0, 1000),
    duplicateGroups: await duplicateGroups(),
    duplicateHashSkipped: state.duplicateHashSkipped,
    duplicateHashDisabled: config.verifyDuplicateHashes === false ? "settings" : config.syncRootsReliable !== true ? "syncDetectionUnavailable" : "",
    syncRootsReliable: config.syncRootsReliable,
    appInventoryReliable: config.appInventoryReliable
  };
  post("progress", { progress: 100, currentPath: payload.root, files: state.files, directories: state.directories, skipped: state.skipped, mappedBytes: state.mappedBytes, candidates: state.candidates.length });
  if (process.send) process.send({ type: "done", result });
}

process.on("message", (message) => {
  if (!message || !message.type) return;
  if (message.type === "start") start(message.payload);
  if (message.type === "pause") paused = true;
  if (message.type === "resume") paused = false;
  if (message.type === "cancel") {
    cancelled = true;
    engine?.dispose();
    post("error", { error: "Scan cancelado." });
    setTimeout(() => process.exit(0), 20);
  }
});

module.exports = {
  buildLargeFolderItem,
  duplicateItemId,
  removeRedundantChildCandidates,
  recordSkippedPath,
  isInsideRoot,
  skippedReason,
  MAX_SKIPPED_PATH_DETAILS
};
