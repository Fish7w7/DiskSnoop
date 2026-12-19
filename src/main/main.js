const { app, BrowserWindow, ipcMain: electronIpcMain, shell, dialog, clipboard, nativeTheme, nativeImage, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const fscb = require("node:fs");
const crypto = require("node:crypto");
const https = require("node:https");
const { execFile } = require("node:child_process");
const { fork } = require("node:child_process");
const { createInstalledAppsInventory } = require("./installed-apps");
const { createAuthenticodeVerifier } = require("./authenticode");
const { createDiskHealthService } = require("./disk-health");
const {
  createElevatedRechecker,
  measurePath,
  parseElevatedRecheckArgs,
  runElevatedWorker,
  validateHandoffPaths
} = require("./elevated-recheck");
const { resolveBootBackground, resolveBootThemePreference } = require("./boot-theme");
const { createDurableStore } = require("./durable-store");
const { createScanStore } = require("./scan-store");
const { engineFilePath, listVolumes, normalizeEngineMode, selectEngine } = require("./scan-engine");
const { createAuditLog } = require("./audit-log");
const { createTaskbarBadgeController } = require("./taskbar-badge");
const { isSupportedLanguage, resolveInitialLanguage } = require("./system-language");
const { createSyncRootDetector, syncRootRelation } = require("./sync-roots");
const {
  createSenderValidator,
  guardIpcMain,
  isBoundedString,
  isLocalPath,
  isPlainObject,
  isRecordId,
  sanitizeDrive,
  sanitizeSettingsPatch
} = require("./ipc-guard");
const {
  MAX_CHECKSUM_BYTES,
  MAX_REDIRECTS,
  findChecksumAsset,
  isAllowedUpdateUrl,
  sha256File,
  verifyDownloadedFile
} = require("./update-integrity");
const candidateSpace = require("../renderer/candidate-space");
const codes = require("../shared/codes");
const { AppError, ipcFailure, localizedError } = require("./app-error");
const { hasLegacyContent, markConflict, normalizeList, setState, toStored, verifyTransition } = require("./quarantine-records");
const { protectedContext, statIdentity } = require("../scanner/cleanup-context");
const {
  OBJECT_FIELDS,
  completeLinkedRestore,
  deletionState,
  discardInterruptedCopy,
  finishedRestore,
  matchesIdentity,
  treeFootprint
} = require("./quarantine-recovery");
const { verifiedReportItem, validateLiveSource, validateQuarantinedItem, validateRestoreDestination, assertCurrentIdentity, removeQuarantinedTree } = require("./quarantine-source");
const {
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  resolveWindowState
} = require("./window-state");
const {
  assertCanCrossVolumeMove,
  assertPermanentDeletionAllowed,
  assertNotInternalPath: assertNotInternalQuarantinePath,
  assertTrustedQuarantineRecord,
  isProtectedAppDataPath,
  isElevatedDeletionRisk,
  isSensitiveWindowsPath,
  pathProtection,
  quarantineFolderName,
  quarantineRecordRoot,
  sameOrInsidePath
} = require("./quarantine-safety");

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch {
  autoUpdater = null;
}

let mainWindow;
let activeScan = null;
let scanRevision = 0;
// The native engine failed in this session: "automatic" stops using it.
let nativeEngineFailed = false;
let protectedActionCount = 0;
let updateDownload = null;
let autoUpdaterConfigured = false;
let windowStateSaveTimer = null;

app.commandLine.appendSwitch("disable-features", "AutofillServerCommunication,AutofillEnableAccountWalletStorage");
app.setName("DiskSnoop");
app.setAppUserModelId("com.disksnoop.app");

const paths = {
  scanner: path.join(__dirname, "..", "scanner", "scanner.js"),
  renderer: path.join(__dirname, "..", "renderer", "index.html"),
  icon: path.join(__dirname, "..", "assets", "app-icon.ico"),
  badgeScanComplete: path.join(__dirname, "..", "assets", "badge-scan-complete.png"),
  engine: engineFilePath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appRoot: path.join(__dirname, "..", "..") })
};

// Every IPC channel goes through this sender check: only the main frame of
// DiskSnoop's window, showing the bundled index.html, is trusted.
const isTrustedSender = createSenderValidator({
  rendererPath: paths.renderer,
  getWebContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null)
});
const guardedIpcMain = guardIpcMain(electronIpcMain, isTrustedSender, {
  onRejected: (channel) => console.warn(`DiskSnoop rejected IPC from an untrusted sender: ${channel}`)
});
// A handler that throws an AppError reaches the renderer with the text in the
// user's language: Electron passes only the message of a thrown error.
const ipcMain = {
  handle: (channel, handler) => guardedIpcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...args);
    } catch (error) {
      throw localizedError(error, uiLanguage);
    }
  }),
  on: (channel, listener) => guardedIpcMain.on(channel, listener)
};

function dataFile(name) {
  return path.join(app.getPath("userData"), name);
}

function loadRendererLocale(locale) {
  try {
    const safeLocale = locale === "en-US" ? "en-US" : "pt-BR";
    const filePath = path.join(__dirname, "..", "renderer", "i18n", `${safeLocale}.json`);
    return JSON.parse(fscb.readFileSync(filePath, "utf8"));
  } catch {
    return { messages: {} };
  }
}

const taskbarBadge = createTaskbarBadgeController({
  nativeImage,
  iconPath: paths.badgeScanComplete,
  translate(locale, key) {
    return loadRendererLocale(locale)?.messages?.[key] || "";
  }
});

ipcMain.on("locale:load", (event, locale) => {
  event.returnValue = loadRendererLocale(locale);
});

const defaultSettings = {
  settingsVersion: 2,
  theme: "light",
  language: "en-US",
  appearance: {
    customAccent: null
  },
  largeFileSize: 1024 * 1024 * 1024,
  largeFolderSize: 2 * 1024 * 1024 * 1024,
  duplicateFileSize: 50 * 1024 * 1024,
  verifyDuplicateHashes: true,
  scanEngine: "automatic",
  oldFileDays: 90,
  detectNodeModules: true,
  detectBuildCaches: true,
  detectOldInstallers: true,
  detectOldDownloads: true,
  detectOldArchives: true,
  detectLogsAndTemps: true,
  ignoredPaths: [],
  includedPaths: [],
  quarantinePath: "",
  update: {
    checkOnStartup: true,
    autoDownload: true,
    includeBeta: false,
    preferManual: false,
    ignoredVersion: "",
    remindAfter: ""
  }
};

const updateConfig = {
  owner: "Fish7w7",
  repo: "DiskSnoop",
  releasesApi: "https://api.github.com/repos/Fish7w7/DiskSnoop/releases",
  releasesPage: "https://github.com/Fish7w7/DiskSnoop/releases"
};

// Local data files: atomic, flushed writes with a backup of the previous
// version, serialized per file (see durable-store.js). Created on first use,
// after --user-data-dir has been applied.
let durableStore = null;
let scanStoreInstance = null;
let auditLog = null;
const reportedStorageEvents = new Set();

function store() {
  durableStore ||= createDurableStore({ dir: app.getPath("userData"), fs, syncFs: fscb, onEvent: storageEvent });
  return durableStore;
}

function audit() {
  auditLog ||= createAuditLog({ dir: app.getPath("userData"), fs });
  return auditLog;
}

// Recoveries and preserved files are recorded once per session in the audit
// log; retried renames only in the console.
function storageEvent(event) {
  if (event.type === "rename-retried") {
    console.warn(`DiskSnoop: ${event.file} was locked; saved after ${event.retries} retries.`);
    return;
  }
  const key = JSON.stringify(event);
  if (reportedStorageEvents.has(key)) return;
  reportedStorageEvents.add(key);
  console.warn("DiskSnoop storage:", event);
  void appendAuditEntry("storage-recovery", event);
}

// Scan snapshots in scans/ (see scan-store.js). Retention always keeps the
// report of the latest history entry, which the quarantine checks items
// against.
function scanStore() {
  scanStoreInstance ||= createScanStore({
    userData: app.getPath("userData"),
    fs,
    legacyStore: store(),
    onEvent: storageEvent,
    protectedIds: async () => {
      const history = await readJson("history.json", []);
      return history[0]?.id !== undefined ? [history[0].id] : [];
    }
  });
  return scanStoreInstance;
}

async function readJson(fileName, fallback) {
  return store().readJson(fileName, fallback, { allowBackup: true });
}

// Record lists. quarantine.json is never replaced by its backup
// automatically: an unreadable file stops quarantine operations and is kept
// (and copied to Recovery/) as it is. History and scan snapshots fall back to
// their previous version.
async function readRecordList(fileName) {
  const result = await store().read(fileName, { allowBackup: fileName !== "quarantine.json", validate: Array.isArray });
  if (!result.exists) return [];
  if (result.corrupt) {
    throw new AppError("records.unreadable", {}, { cause: result.corrupt });
  }
  return result.value;
}

function writeJsonAtomically(fileName, value) {
  return store().writeJson(fileName, value);
}

// Read-modify-write of a record list, in the file's write queue.
function updateRecordList(fileName, mutate) {
  return store().update(fileName, mutate, { fallback: () => [], allowBackup: true, validate: Array.isArray });
}

function writeSettings(settings) {
  if (settings?.language) uiLanguage = settings.language;
  return writeJsonAtomically("settings.json", settings);
}

// Language of the error texts sent to the renderer; follows the settings.
let uiLanguage = "pt-BR";

// Resolves with { persisted: true } once the entry is flushed to disk, or
// { persisted: false, error } (see audit-log.js). Never throws.
async function appendAuditEntry(action, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    action,
    appVersion: app.getVersion(),
    ...details
  };
  const result = await audit().append(entry);
  if (!result.persisted) console.error("DiskSnoop audit log failure:", result.error);
  if (result.rotationError) console.error("DiskSnoop audit log rotation failure:", result.rotationError);
  return result;
}

async function getSettings() {
  const saved = await readJson("settings.json", {});
  const languageResolution = resolveInitialLanguage(
    saved.language,
    () => app.getPreferredSystemLanguages()[0],
    defaultSettings.language
  );
  const savedUpdate = saved.update || {};
  const shouldMigrateAutoDownload = saved.settingsVersion !== 2 && savedUpdate.autoDownload === false;
  const settings = {
    ...defaultSettings,
    ...saved,
    settingsVersion: defaultSettings.settingsVersion,
    theme: resolveBootThemePreference(saved.theme ?? defaultSettings.theme),
    scanEngine: normalizeEngineMode(saved.scanEngine),
    language: languageResolution.language,
    appearance: normalizeAppearance(saved.appearance),
    ignoredPaths: Array.isArray(saved.ignoredPaths) ? saved.ignoredPaths : defaultSettings.ignoredPaths,
    includedPaths: Array.isArray(saved.includedPaths) ? saved.includedPaths : defaultSettings.includedPaths,
    update: {
      ...defaultSettings.update,
      ...savedUpdate,
      autoDownload: shouldMigrateAutoDownload
        ? true
        : savedUpdate.autoDownload !== undefined
          ? Boolean(savedUpdate.autoDownload)
          : defaultSettings.update.autoDownload
    }
  };
  uiLanguage = settings.language;
  if (languageResolution.shouldPersist || (saved.theme && saved.theme !== settings.theme)) {
    await writeSettings(settings);
  }
  return settings;
}

function normalizeAppearance(appearance) {
  const customAccent = typeof appearance?.customAccent === "string" && /^#[0-9a-f]{6}$/i.test(appearance.customAccent)
    ? appearance.customAccent.toLowerCase()
    : null;
  return { customAccent };
}

function runPowerShell(script, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
      {
        windowsHide: true,
        timeout: options.timeout || 15000,
        maxBuffer: options.maxBuffer || 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

const installedAppsInventory = createInstalledAppsInventory({ runPowerShell });
const authenticodeVerifier = createAuthenticodeVerifier({ runPowerShell });
const diskHealthService = createDiskHealthService({ runPowerShell });
const recheckPathsElevated = createElevatedRechecker({ app, execFile });
const syncRootDetector = createSyncRootDetector({ runPowerShell });

function withTimeout(promise, timeoutMs, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), timeoutMs); })
  ]).finally(() => clearTimeout(timer));
}

// Conservative: an item is readable/movable only when the sync folders were
// identified and the item is neither inside nor around one of them.
async function assertOutsideSyncRoots(itemPath, { kind = "directory" } = {}) {
  const detection = await withTimeout(syncRootDetector.detect(), 15000, syncRootDetector.current());
  if (!detection.reliable) {
    throw new AppError("cloud.detectionUnavailable");
  }
  const relation = syncRootRelation(itemPath, detection.roots);
  if (relation === "inside" || (relation === "contains" && kind === "directory")) {
    throw new AppError("cloud.syncedItem");
  }
}

async function getDrives() {
  if (process.platform !== "win32") {
    const root = path.parse(app.getPath("home")).root;
    const stat = await fs.statfs(root);
    const total = stat.blocks * stat.bsize;
    const free = stat.bavail * stat.bsize;
    return [{ letter: root, name: "Sistema", type: "Unknown", total, free, used: total - free, fileSystem: "" }];
  }

  // A few milliseconds instead of about 2 s of PowerShell, which stays as the
  // alternative when the helper cannot be used.
  try {
    return await listVolumes(paths.engine);
  } catch (error) {
    console.warn("DiskSnoop lists the drives with PowerShell:", error.code || error.message);
  }

  const script = `
$items = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
  $letter = $_.DeviceID.TrimEnd(':')
  $media = "Unknown"
  try {
    $disk = Get-Partition -DriveLetter $letter -ErrorAction Stop | Get-Disk -ErrorAction Stop | Select-Object -First 1
    if ($disk.MediaType) { $media = $disk.MediaType.ToString() }
  } catch {}
  [PSCustomObject]@{
    letter = $_.DeviceID
    name = $_.VolumeName
    type = $media
    total = [Int64]$_.Size
    free = [Int64]$_.FreeSpace
    used = [Int64]($_.Size - $_.FreeSpace)
    fileSystem = $_.FileSystem
  }
}
$items | ConvertTo-Json -Depth 3
`;
  try {
    const output = await runPowerShell(script);
    if (!output) return fallbackWindowsDrives();
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return fallbackWindowsDrives();
  }
}

async function fallbackWindowsDrives() {
  const drives = [];
  for (let code = 67; code <= 90; code += 1) {
    const letter = `${String.fromCharCode(code)}:`;
    try {
      const stat = await fs.statfs(`${letter}\\`);
      const total = stat.blocks * stat.bsize;
      const free = stat.bavail * stat.bsize;
      if (total > 0) {
        drives.push({
          letter,
          name: "Disco local",
          type: "Unknown",
          total,
          free,
          used: total - free,
          fileSystem: ""
        });
      }
    } catch {
      continue;
    }
  }
  return drives;
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function normalizeDriveRoot(letter) {
  if (typeof letter !== "string" || !/^[a-z]:[\\/]?$/i.test(letter)) throw new AppError("volume.invalid");
  return `${letter.slice(0, 2)}\\`;
}

function friendlyFsError(error) {
  if (error?.code === "EBUSY" || error?.code === "ENOTEMPTY") {
    return new Error(`[${error.code}] Item em uso por outro processo.`);
  }
  if (error?.code === "EACCES" || error?.code === "EPERM") {
    return new Error(`[${error.code}] Acesso negado ao mover este item.`);
  }
  return error;
}

function assertNotInternalPath(sourcePath, quarantineRoot) {
  const userData = app.getPath("userData");
  const defaultQuarantine = normalizeQuarantineRoot("");
  assertNotInternalQuarantinePath(sourcePath, { userData, defaultQuarantine, quarantineRoot });
}

async function validateQuarantineSource(item, quarantineRoot) {
  const history = await readJson("history.json", []);
  if (activeScan || !item?.scanId || String(item.scanId) !== String(history[0]?.id)) {
    throw new AppError("report.outdated");
  }
  // A report whose id has a different copy in scan-snapshots.json is not
  // used to verify anything (see scan-store load({ verified })).
  const snapshot = await findScanSnapshot(item.scanId, { verified: true });
  const source = verifiedReportItem(snapshot?.result, item.path);
  if (!source) throw new AppError("source.unverified");
  assertNotInternalPath(source.path, quarantineRoot);
  await assertOutsideSyncRoots(source.path, { kind: source.kind });

  const inventory = await installedAppsInventory.load();
  const installed = installedLocations(inventory.apps).some((installLocation) => {
    return sameOrInsidePath(source.path, installLocation)
      || (source.kind === "directory" && sameOrInsidePath(installLocation, source.path));
  });
  if (installed || (source.kind === "directory" && /[\\/]appdata[\\/]/i.test(source.path) && !inventory.appxReliable)) {
    throw new AppError("source.installedApp");
  }
  return source;
}

function installedLocations(apps) {
  return apps.map(({ installLocation }) => String(installLocation || "").trim())
    .filter((location) => path.isAbsolute(location) && path.normalize(location) !== path.parse(location).root);
}

async function assertSafeQuarantineRecord(record) {
  if (!record?.quarantinePath) throw new AppError("quarantine.missingPath");
  const settings = await getSettings();
  const trustedRoots = [
    normalizeQuarantineRoot(settings.quarantinePath),
    normalizeQuarantineRoot(""),
    record.quarantineRoot
  ].filter(Boolean);
  assertTrustedQuarantineRecord(record, trustedRoots);
}

async function copyFileThenRemove(source, target, sourceStat) {
  let copiedStat;
  try {
    await fs.copyFile(source, target, fscb.constants.COPYFILE_EXCL);
    copiedStat = await fs.lstat(target);
    if (!copiedStat.isFile() || copiedStat.nlink !== 1 || copiedStat.size !== sourceStat.size) {
      throw new AppError("quarantine.copyMismatch");
    }
    await assertCurrentIdentity(source, sourceStat);
    await assertCurrentIdentity(target, copiedStat);
    await fs.unlink(source);
  } catch (error) {
    if (copiedStat) await assertCurrentIdentity(target, copiedStat).then(() => fs.unlink(target)).catch(() => {});
    throw friendlyFsError(error);
  }
}

async function movePath(source, target, sourceStat, { restoring = false } = {}) {
  await validateRestoreDestination(target);
  await assertCurrentIdentity(source, sourceStat);
  if (restoring && sourceStat.isFile()) {
    try {
      await fs.link(source, target);
    } catch (error) {
      if (!["EXDEV", "ENOTSUP", "EPERM", "ENOSYS"].includes(error.code)) throw friendlyFsError(error);
      return copyFileThenRemove(source, target, sourceStat);
    }
    const isOriginal = (stat) => stat.isFile() && stat.dev === sourceStat.dev && stat.ino === sourceStat.ino
      && stat.birthtimeMs === sourceStat.birthtimeMs && stat.size === sourceStat.size && stat.mtimeMs === sourceStat.mtimeMs;
    try {
      const [current, linked] = await Promise.all([fs.lstat(source), fs.lstat(target)]);
      if (!isOriginal(current) || !isOriginal(linked) || current.nlink !== 2 || linked.nlink !== 2) {
        throw new AppError("quarantine.changedDuringRestore");
      }
      await fs.unlink(source);
    } catch (error) {
      const retained = await fs.lstat(target).catch(() => null);
      if (retained && isOriginal(retained) && retained.nlink === 2) await fs.unlink(target).catch(() => {});
      throw friendlyFsError(error);
    }
    return;
  }
  try {
    await fs.rename(source, target);
  } catch (error) {
    if (error.code !== "EXDEV") throw friendlyFsError(error);
    await assertCurrentIdentity(source, sourceStat);
    assertCanCrossVolumeMove(sourceStat);
    await copyFileThenRemove(source, target, sourceStat);
  }
}

function normalizeQuarantineRoot(selectedPath) {
  const fallback = path.join(app.getPath("userData"), "Quarantine");
  const base = selectedPath || fallback;
  const normalized = path.normalize(base);
  const folderName = path.basename(normalized).toLowerCase();
  if (folderName === "quarantine" || folderName === "disksnoop quarantine") return normalized;
  return path.join(normalized, "Quarantine");
}

async function quarantineRoots(records = []) {
  const settings = await getSettings();
  const roots = new Set([
    normalizeQuarantineRoot(settings.quarantinePath),
    normalizeQuarantineRoot("")
  ]);
  for (const record of records) {
    const recordRoot = quarantineRecordRoot(record);
    if (recordRoot) roots.add(recordRoot);
  }
  return [...roots];
}

async function pathSize(targetPath) {
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink()) return 0;
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    const entries = await fs.readdir(targetPath, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      total += await pathSize(path.join(targetPath, entry.name));
    }
    return total;
  } catch {
    return 0;
  }
}

function recoveredQuarantineName(fileName) {
  return fileName.replace(/^\d{10,}-(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]+)-/i, "") || fileName;
}

// Same conditions as a normal restore: trusted quarantine folder and an
// original path the app is allowed to restore to.
async function restoreRecoveryAllowed(record) {
  if (!record.originalPath) return false;
  try {
    await assertSafeQuarantineRecord(record);
    assertNotInternalPath(record.originalPath, path.dirname(record.quarantinePath));
  } catch {
    return false;
  }
  return !(isSensitiveWindowsPath(record.originalPath) && !isProtectedAppDataPath(record.originalPath));
}

// Recovery steps never throw: a step that cannot be proven safe leaves the
// record as it is.
async function attemptRecovery(kind, record, step) {
  try {
    const done = await step();
    if (done) await appendAuditEntry("quarantine-recovery", { kind, originalPath: record.originalPath || "", quarantinePath: record.quarantinePath || "" }).catch(() => {});
    return done;
  } catch (error) {
    await appendAuditEntry("quarantine-recovery", { kind, result: "skipped", quarantinePath: record.quarantinePath || "", error: error.message }).catch(() => {});
    return false;
  }
}

// Records as stored, normalized in memory (quarantine-records.js). Nothing is
// written here: a write happens only when the sync below changes something.
async function listQuarantine() {
  return normalizeList(await readRecordList("quarantine.json"));
}

async function auditReconciliation(record, from, to, result) {
  await appendAuditEntry("quarantine-reconcile", { id: record.id, from, to, result, status: record.status ?? null, quarantinePath: record.quarantinePath || "" }).catch(() => {});
}

// Reads the records and brings them in line with the disk. Every decision
// that makes a record actionable is checked against the file system; what
// cannot be proven stays a conflict (never restored or deleted).
async function syncedQuarantine() {
  const { records, checks, issues, changed: normalizedChanged } = await listQuarantine();
  let changed = normalizedChanged;
  for (const issue of issues) {
    await appendAuditEntry("quarantine-record-conflict", issue).catch(() => {});
  }
  const knownPaths = new Set(records.map((record) => path.normalize(record.quarantinePath || "").toLowerCase()).filter(Boolean));
  const inspectEntry = async (itemPath) => {
    if (!itemPath) return null;
    try { return await fs.lstat(itemPath); }
    catch (error) { return error.code === "ENOENT" || error.code === "ENOTDIR" ? null : undefined; }
  };
  const STATES = codes.QUARANTINE_STATES;

  for (const record of [...records]) {
    if (record.quarantinePath && !record.quarantineRoot) {
      const root = path.dirname(record.quarantinePath);
      if (quarantineFolderName(root)) {
        record.quarantineRoot = root;
        changed = true;
      }
    }
    const target = await inspectEntry(record.quarantinePath);
    // The disk could not be read: the record keeps what it had and, if it
    // was waiting for a check, stays not actionable.
    if (target === undefined) continue;

    // A state set by an older version (status changed, state left behind),
    // or an earlier conflict that the disk may now settle.
    const check = checks.get(record);
    if (check) {
      const to = check.verify || codes.stateFromStatus(record.status);
      const from = check.from ?? record.conflict?.previousState ?? null;
      const provable = to && from && codes.isLegacyTransition(from, to)
        && verifyTransition(record, to, target, matchesIdentity);
      if (provable) {
        setState(record, to);
        changed = true;
        await auditReconciliation(record, from, to, "accepted");
      } else {
        if (check.verify) {
          markConflict(record, "disk-contradicts", from);
          changed = true;
          await auditReconciliation(record, from, to, "conflict");
        }
        continue;
      }
    }
    if (record.state === STATES.CONFLICT) continue;

    if (record.state === STATES.PENDING_MOVE) {
      const source = await inspectEntry(record.originalPath);
      if (source === undefined) continue;
      if (source && target) {
        // Cross-volume copy interrupted before the source was removed.
        if (await attemptRecovery("discard-interrupted-copy", record, async () =>
          discardInterruptedCopy(record, { allowed: () => restoreRecoveryAllowed(record) }))) {
          records.splice(records.indexOf(record), 1);
          changed = true;
        }
        continue;
      }
      if (source) records.splice(records.indexOf(record), 1);
      else if (target) {
        const identity = statIdentity(target);
        if (target.isSymbolicLink() || !record.sourceIdentity
          || !identity.every((value, index) => index === 4 || value === record.sourceIdentity[index])) continue;
        record.quarantineIdentity = identity;
        setState(record, STATES.QUARANTINED);
      }
      else {
        setState(record, STATES.MISSING);
        record.missingAt = new Date().toISOString();
      }
      changed = true;
      continue;
    }
    if (record.state === STATES.QUARANTINED && record.deletionStartedAt) {
      // Permanent deletion that was started and maybe interrupted.
      const deletion = await deletionState(record).catch(() => "partial");
      if (deletion === "done") {
        setState(record, STATES.DELETED);
        record.deletedAt = new Date().toISOString();
        record.recoveredDeletion = true;
        changed = true;
      } else if (deletion === "untouched") {
        delete record.deletionStartedAt;
        delete record.deletionIdentity;
        delete record.deletionFootprint;
        changed = true;
      }
      continue;
    }
    if (record.state === STATES.QUARANTINED && target && record.originalPath) {
      // Restore interrupted after the hard link: both names, same file.
      if (await attemptRecovery("complete-linked-restore", record, async () =>
        completeLinkedRestore(record, { allowed: () => restoreRecoveryAllowed(record) }))) {
        setState(record, STATES.RESTORED);
        record.restoredAt = new Date().toISOString();
        record.recoveredRestore = true;
        changed = true;
        continue;
      }
    }
    if (record.state === STATES.QUARANTINED && !target && await finishedRestore(record).catch(() => false)) {
      // The restore finished on disk; only the record was not saved.
      setState(record, STATES.RESTORED);
      record.restoredAt = new Date().toISOString();
      record.recoveredRestore = true;
      changed = true;
      continue;
    }
    if (target && record.state === STATES.MISSING) {
      // The item is back. It becomes actionable again only if it is the
      // same one that was moved (when its identity was recorded).
      if (target.isSymbolicLink() || (record.quarantineIdentity && !matchesIdentity(target, record.quarantineIdentity))) {
        markConflict(record, "disk-contradicts", STATES.MISSING);
        changed = true;
        await auditReconciliation(record, STATES.MISSING, STATES.QUARANTINED, "conflict");
        continue;
      }
      setState(record, STATES.QUARANTINED);
      delete record.deletedAt;
      delete record.restoredAt;
      delete record.missingAt;
      changed = true;
      continue;
    }
    if (target && (record.state === STATES.RESTORED || record.state === STATES.DELETED)) {
      // Restored or deleted, yet still in the quarantine folder: the record
      // and the disk disagree. Kept as it is and shown for review.
      markConflict(record, "item-still-in-quarantine", record.state);
      changed = true;
      await auditReconciliation(record, record.conflict.previousState, record.conflict.previousState, "conflict");
      continue;
    }
    if (record.state === STATES.QUARANTINED && !target) {
      setState(record, STATES.MISSING);
      record.missingAt = new Date().toISOString();
      changed = true;
    }
  }

  for (const root of await quarantineRoots(records)) {
    let entries = [];
    try {
      const stat = await fs.lstat(root);
      if (!stat.isDirectory() || stat.isSymbolicLink() || candidateSpace.pathKey(await fs.realpath(root)) !== candidateSpace.pathKey(root)) continue;
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(root, entry.name);
      const normalized = path.normalize(fullPath).toLowerCase();
      if (knownPaths.has(normalized)) continue;
      const stat = await fs.lstat(fullPath).catch(() => null);
      if (!stat || stat.isSymbolicLink()) continue;
      const id = `recovered-${Buffer.from(normalized).toString("base64url")}`;
      records.unshift(setState({
        id,
        name: recoveredQuarantineName(entry.name),
        originalPath: "",
        quarantinePath: fullPath,
        size: await pathSize(fullPath),
        movedAt: stat.mtime.toISOString(),
        type: entry.isDirectory() ? codes.LEGACY_TYPE.directory : codes.LEGACY_TYPE.file,
        kind: entry.isDirectory() ? codes.ITEM_KINDS.DIRECTORY : codes.ITEM_KINDS.FILE,
        recovered: true
      }, STATES.QUARANTINED));
      knownPaths.add(normalized);
      changed = true;
    }
  }

  if (changed) await saveQuarantine(records);
  return records.map(toStored);
}

// Writes the records in format 2. Before the first write over records of an
// older version (or changed by one), the file as it is gets a lasting copy in
// Recovery/ (one per content); if that copy cannot be made, nothing is
// written.
async function saveQuarantine(items) {
  const current = await store().read("quarantine.json", { allowBackup: false });
  if (current.exists && !current.corrupt && hasLegacyContent(current.value)) {
    try {
      await store().preserveCopy("quarantine.json", "pre-v2");
    } catch (error) {
      throw new AppError("records.legacyBackupFailed", {}, { cause: error });
    }
  }
  return writeJsonAtomically("quarantine.json", items.map(toStored));
}

function ipcOk(value) {
  return { ok: true, value };
}

function ipcError(error) {
  return ipcFailure(error, uiLanguage);
}

// New snapshots go only to scans/; scan-snapshots.json is left to older
// versions (no report is written in both formats).
async function saveScanSnapshot(result) {
  return scanStore().save(result);
}

// null when the report cannot be opened (the quarantine then refuses the
// move as unverified).
async function findScanSnapshot(id, options) {
  try {
    return await scanStore().load(id, options);
  } catch (error) {
    console.error("DiskSnoop scan snapshot unavailable:", error);
    return null;
  }
}

async function updateLatestHistory(patch) {
  let unchanged = null;
  const updated = await updateRecordList("history.json", (history) => {
    const next = patchHistory(history, patch);
    if (!next) unchanged = history;
    return next || undefined;
  });
  return unchanged || updated;
}

function patchHistory(history, patch) {
  if (!history.length) return null;
  const hasScanId = Object.prototype.hasOwnProperty.call(patch, "scanId");
  if (hasScanId && !patch.scanId) return null;
  const targetIndex = hasScanId
    ? history.findIndex((item) => String(item.id) === String(patch.scanId))
    : 0;
  if (targetIndex === -1) return null;
  const nextPatch = { ...patch };
  delete nextPatch.scanId;
  history[targetIndex] = {
    ...history[targetIndex],
    ...nextPatch,
    movedToQuarantine: (history[targetIndex].movedToQuarantine || 0) + (patch.movedToQuarantineDelta || 0),
    permanentlyDeleted: (history[targetIndex].permanentlyDeleted || 0) + (patch.permanentlyDeletedDelta || 0),
    restoredFromQuarantine: (history[targetIndex].restoredFromQuarantine || 0) + (patch.restoredFromQuarantineDelta || 0)
  };
  delete history[targetIndex].movedToQuarantineDelta;
  delete history[targetIndex].permanentlyDeletedDelta;
  delete history[targetIndex].restoredFromQuarantineDelta;
  return history.slice(0, 50);
}

function safeName(name) {
  return String(name || "item").replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 80);
}

function versionFromText(value) {
  const match = String(value || "").match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/);
  return match ? match[1] : "";
}

function parseVersion(value) {
  const clean = versionFromText(value);
  if (!clean) return null;
  const [core, prerelease = ""] = clean.split("-");
  const [major = 0, minor = 0, patch = 0] = core.split(".").map((part) => Number(part) || 0);
  return { major, minor, patch, prerelease, raw: clean };
}

function comparePrerelease(left, right) {
  if (!left && !right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] || "";
    const b = rightParts[index] || "";
    if (a === b) continue;
    const aNumber = /^\d+$/.test(a) ? Number(a) : NaN;
    const bNumber = /^\d+$/.test(b) ? Number(b) : NaN;
    if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return Math.sign(aNumber - bNumber);
    if (Number.isFinite(aNumber)) return -1;
    if (Number.isFinite(bNumber)) return 1;
    return a.localeCompare(b);
  }
  return 0;
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return Math.sign(a[key] - b[key]);
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

function appChannel(settings) {
  return settings?.update?.includeBeta || parseVersion(app.getVersion())?.prerelease ? "Beta" : "Estável";
}

function appBuildMode() {
  if (!app.isPackaged) return "Desenvolvimento";
  if (process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR) return "Portable";
  return "Instalado";
}

function canUseAutoUpdater(settings) {
  return Boolean(autoUpdater && appBuildMode() === "Instalado" && !settings?.update?.preferManual);
}

function isNetworkError(error) {
  return ["ENOTFOUND", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH"].includes(error?.code);
}

function updateStateBase(settings) {
  return {
    status: "idle",
    currentVersion: app.getVersion(),
    latestVersion: "",
    lastCheckAt: "",
    channel: appChannel(settings),
    buildMode: appBuildMode(),
    updateMode: canUseAutoUpdater(settings) ? "auto" : "assisted",
    autoUpdaterAvailable: Boolean(autoUpdater),
    releasesPage: updateConfig.releasesPage,
    release: null,
    asset: null,
    downloaded: null,
    progress: 0,
    error: "",
    ignoredVersion: settings?.update?.ignoredVersion || "",
    remindAfter: settings?.update?.remindAfter || ""
  };
}

async function getUpdateState() {
  const settings = await getSettings();
  const saved = await readJson("update-state.json", {});
  const next = {
    ...updateStateBase(settings),
    ...saved,
    currentVersion: app.getVersion(),
    channel: appChannel(settings),
    buildMode: appBuildMode(),
    updateMode: canUseAutoUpdater(settings) ? "auto" : "assisted",
    autoUpdaterAvailable: Boolean(autoUpdater),
    releasesPage: updateConfig.releasesPage,
    ignoredVersion: settings.update.ignoredVersion || saved.ignoredVersion || "",
    remindAfter: settings.update.remindAfter || saved.remindAfter || ""
  };
  const staleUpdateStatus = ["available", "downloaded", "restart-required", "ignored"].includes(next.status);
  if (next.latestVersion && staleUpdateStatus && compareVersions(next.latestVersion, app.getVersion()) <= 0) {
    return {
      ...next,
      status: "up-to-date",
      latestVersion: app.getVersion(),
      release: null,
      asset: null,
      downloaded: null,
      progress: 0,
      error: "",
      hiddenUntilReminder: false
    };
  }
  return next;
}

// Writes are serialized: download progress is saved without waiting, and an
// unordered read-modify-write could overwrite the final "downloaded" state
// (and with it the integrity record) with an older one.
let updateStateQueue = Promise.resolve();
function saveUpdateState(patch) {
  const task = updateStateQueue.then(async () => {
    const next = { ...(await getUpdateState()), ...patch };
    await writeJsonAtomically("update-state.json", next);
    send("update:state", next);
    return next;
  });
  updateStateQueue = task.catch(() => {});
  return task;
}

// Update traffic only goes to GitHub over HTTPS, with a bounded redirect chain.
function assertUpdateUrl(url) {
  if (!isAllowedUpdateUrl(url)) throw new Error("A atualização apontou para um endereço não permitido. Baixe manualmente pela página de releases.");
}

function requestText(url, { accept = "", maxBytes = 8 * 1024 * 1024, redirects = 0, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    try {
      assertUpdateUrl(url);
    } catch (error) {
      reject(error);
      return;
    }
    const request = https.get(url, {
      headers: { "User-Agent": "DiskSnoop", ...(accept && { Accept: accept }) },
      timeout
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        if (redirects >= MAX_REDIRECTS) {
          reject(new Error("Redirecionamentos demais ao consultar o GitHub."));
          return;
        }
        const next = new URL(response.headers.location, url).href;
        requestText(next, { accept, maxBytes, redirects: redirects + 1, timeout }).then(resolve, reject);
        return;
      }
      let raw = "";
      let received = 0;
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        received += Buffer.byteLength(chunk);
        if (received > maxBytes) {
          request.destroy(new Error("A resposta do GitHub excedeu o tamanho esperado."));
          return;
        }
        raw += chunk;
      });
      response.on("aborted", () => reject(new Error("A resposta do GitHub foi interrompida.")));
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`GitHub respondeu com status ${response.statusCode}.`));
          return;
        }
        resolve(raw);
      });
    });
    request.on("timeout", () => request.destroy(Object.assign(new Error("Tempo esgotado ao verificar atualizacao."), { code: "ETIMEDOUT" })));
    request.on("error", reject);
  });
}

async function requestJson(url) {
  const raw = await requestText(url, { accept: "application/vnd.github+json" });
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("A resposta de releases veio em formato invalido.");
  }
}

function selectWindowsAsset(release) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const scored = assets
    .filter((asset) => asset?.browser_download_url && asset?.name)
    .map((asset) => {
      const name = String(asset.name).toLowerCase();
      let score = 0;
      if (name.endsWith(".exe")) score += 80;
      if (name.endsWith(".msi")) score += 70;
      if (name.endsWith(".zip")) score += 35;
      if (name.includes("disksnoop")) score += 20;
      if (name.includes("win") || name.includes("windows")) score += 15;
      if (name.includes("x64") || name.includes("amd64")) score += 15;
      if (name.includes("blockmap") || name.includes("latest")) score -= 100;
      return { asset, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.asset || null;
}

function normalizeRelease(release) {
  const version = versionFromText(release?.tag_name || release?.name);
  return {
    id: release?.id || "",
    version,
    tag: release?.tag_name || version,
    name: release?.name || release?.tag_name || version,
    url: release?.html_url || updateConfig.releasesPage,
    publishedAt: release?.published_at || "",
    prerelease: Boolean(release?.prerelease),
    body: release?.body || "",
    asset: selectWindowsAsset(release),
    checksumAsset: findChecksumAsset(release?.assets)
  };
}

function normalizeReleaseNotes(notes) {
  if (!notes) return "";
  if (typeof notes === "string") return notes;
  if (Array.isArray(notes)) {
    return notes.map((item) => {
      if (typeof item === "string") return item;
      return item.note || item.notes || item.body || "";
    }).filter(Boolean).join("\n");
  }
  return notes.note || notes.notes || notes.body || "";
}

function installedUpdaterRelease(info = {}) {
  const version = versionFromText(info.version || info.tag || info.releaseName);
  return {
    id: version || info.releaseName || "",
    version,
    tag: info.tag || (version ? `v${version}` : ""),
    name: info.releaseName || (version ? `DiskSnoop ${version}` : "Nova versão"),
    url: updateConfig.releasesPage,
    publishedAt: info.releaseDate || "",
    prerelease: Boolean(parseVersion(version)?.prerelease),
    body: normalizeReleaseNotes(info.releaseNotes),
    asset: null
  };
}

function configureAutoUpdater(settings) {
  if (!autoUpdater || autoUpdaterConfigured) return;
  autoUpdaterConfigured = true;
  // O download automatico fica sob controle do DiskSnoop para respeitar scan/quarentena.
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = Boolean(settings?.update?.includeBeta);
  autoUpdater.allowDowngrade = false;

  autoUpdater.on("checking-for-update", () => {
    saveUpdateState({ status: "checking", progress: 0, error: "", lastCheckAt: new Date().toISOString() }).catch(() => {});
  });

  autoUpdater.on("update-available", async (info) => {
    const release = installedUpdaterRelease(info);
    await saveUpdateState({
      status: "available",
      latestVersion: release.version || info.version || "",
      release,
      asset: null,
      downloaded: null,
      progress: 0,
      error: "",
      hiddenUntilReminder: false,
      lastCheckAt: new Date().toISOString()
    }).catch(() => {});
    await maybeDownloadInstalledUpdateAutomatically().catch(() => {});
  });

  autoUpdater.on("update-not-available", () => {
    saveUpdateState({
      status: "up-to-date",
      latestVersion: app.getVersion(),
      release: null,
      asset: null,
      downloaded: null,
      progress: 0,
      error: "",
      hiddenUntilReminder: false,
      lastCheckAt: new Date().toISOString()
    }).catch(() => {});
  });

  autoUpdater.on("download-progress", (progress) => {
    saveUpdateState({
      status: "downloading",
      progress: Math.max(0, Math.min(99, Math.round(progress.percent || 0))),
      error: ""
    }).catch(() => {});
  });

  autoUpdater.on("update-downloaded", (info) => {
    const release = installedUpdaterRelease(info);
    saveUpdateState({
      status: "restart-required",
      latestVersion: release.version || info.version || "",
      release,
      progress: 100,
      downloaded: {
        name: release.name,
        downloadedAt: new Date().toISOString()
      },
      error: ""
    }).catch(() => {});
  });

  autoUpdater.on("error", (error) => {
    saveUpdateState({
      status: isNetworkError(error) ? "offline" : "error",
      progress: 0,
      error: error?.message || "Nao foi possivel atualizar pelo instalador.",
      hiddenUntilReminder: false,
      lastCheckAt: new Date().toISOString()
    }).catch(() => {});
  });
}

async function maybeDownloadInstalledUpdateAutomatically() {
  const settings = await getSettings();
  if (!canUseAutoUpdater(settings) || settings.update.autoDownload === false) return null;
  const state = await getUpdateState();
  if (state.status !== "available") return state;
  if (activeScan) {
    return saveUpdateState({ error: "Atualizacao encontrada. O download automatico ficou aguardando o scan terminar." });
  }
  if (protectedActionCount > 0) {
    return saveUpdateState({ error: "Atualizacao encontrada. O download automatico ficou aguardando a quarentena terminar." });
  }
  return downloadUpdate();
}

async function checkInstalledUpdater(settings) {
  if (!autoUpdater) throw new Error("electron-updater nao esta instalado neste build.");
  configureAutoUpdater(settings);
  autoUpdater.allowPrerelease = Boolean(settings.update.includeBeta);
  autoUpdater.autoDownload = false;
  await saveUpdateState({ status: "checking", progress: 0, error: "", lastCheckAt: new Date().toISOString() });
  try {
    await autoUpdater.checkForUpdates();
    return getUpdateState();
  } catch (error) {
    return saveUpdateState({
      status: isNetworkError(error) ? "offline" : "error",
      progress: 0,
      error: error?.message || "Nao foi possivel verificar atualizacao pelo instalador.",
      hiddenUntilReminder: false,
      lastCheckAt: new Date().toISOString()
    });
  }
}

function chooseLatestRelease(releases, settings) {
  const current = app.getVersion();
  return releases
    .filter((release) => !release.draft)
    .filter((release) => settings.update.includeBeta || !release.prerelease)
    .map(normalizeRelease)
    .filter((release) => release.version && compareVersions(release.version, current) > 0)
    .sort((a, b) => compareVersions(b.version, a.version) || new Date(b.publishedAt) - new Date(a.publishedAt))[0] || null;
}

async function checkForUpdates({ manual = false } = {}) {
  const settings = await getSettings();
  if (canUseAutoUpdater(settings)) return checkInstalledUpdater(settings);
  await saveUpdateState({ status: "checking", progress: 0, error: "", lastCheckAt: new Date().toISOString() });
  try {
    const releases = await requestJson(updateConfig.releasesApi);
    if (!Array.isArray(releases)) throw new Error("A resposta de releases veio em formato invalido.");
    const latest = chooseLatestRelease(releases, settings);
    if (!latest) {
      return saveUpdateState({
        status: "up-to-date",
        latestVersion: app.getVersion(),
        release: null,
        asset: null,
        downloaded: null,
        progress: 0,
        error: "",
        hiddenUntilReminder: false,
        lastCheckAt: new Date().toISOString()
      });
    }

    const ignored = settings.update.ignoredVersion && settings.update.ignoredVersion === latest.version;
    const reminded = settings.update.remindAfter && new Date(settings.update.remindAfter).getTime() > Date.now() && !manual;
    return saveUpdateState({
      status: ignored ? "ignored" : "available",
      latestVersion: latest.version,
      release: latest,
      asset: latest.asset ? {
        name: latest.asset.name,
        size: latest.asset.size || 0,
        url: latest.asset.browser_download_url,
        checksumName: latest.checksumAsset?.name || "",
        checksumUrl: latest.checksumAsset?.browser_download_url || ""
      } : null,
      downloaded: null,
      progress: 0,
      error: "",
      ignoredVersion: settings.update.ignoredVersion || "",
      remindAfter: settings.update.remindAfter || "",
      hiddenUntilReminder: reminded,
      lastCheckAt: new Date().toISOString()
    });
  } catch (error) {
    return saveUpdateState({
      status: isNetworkError(error) ? "offline" : "error",
      progress: 0,
      error: isNetworkError(error)
        ? "Sem conexao com a internet ou GitHub indisponivel no momento."
        : (error.message || "Nao foi possivel verificar atualizacao."),
      hiddenUntilReminder: false,
      lastCheckAt: new Date().toISOString()
    });
  }
}

function downloadFile(url, destination) {
  return new Promise((resolve, reject) => {
    const start = (targetUrl, redirects = 0) => {
      try {
        assertUpdateUrl(targetUrl);
      } catch (error) {
        reject(error);
        return;
      }
      const request = https.get(targetUrl, { headers: { "User-Agent": "DiskSnoop" }, timeout: 30000 }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          response.resume();
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error("Redirecionamentos demais durante o download."));
            return;
          }
          start(new URL(response.headers.location, targetUrl).href, redirects + 1);
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`Download respondeu com status ${response.statusCode}.`));
          return;
        }
        const total = Number(response.headers["content-length"] || 0);
        let received = 0;
        let lastProgress = 0;
        const stream = fscb.createWriteStream(destination);
        response.on("data", (chunk) => {
          received += chunk.length;
          if (total) {
            const progress = Math.max(1, Math.min(99, Math.round((received / total) * 100)));
            if (progress >= lastProgress + 2 || progress >= 99) {
              lastProgress = progress;
              saveUpdateState({ status: "downloading", progress }).catch(() => {});
            }
          }
        });
        response.on("aborted", () => {
          stream.destroy();
          reject(new Error("O download foi interrompido antes de terminar."));
        });
        response.pipe(stream);
        stream.on("finish", () => stream.close(resolve));
        stream.on("error", reject);
      });
      updateDownload = request;
      request.on("timeout", () => request.destroy(Object.assign(new Error("Tempo esgotado durante o download."), { code: "ETIMEDOUT" })));
      request.on("error", reject);
    };
    start(url);
  });
}

async function downloadUpdate() {
  if (activeScan) throw new Error("Finalize ou cancele o scan antes de baixar uma atualizacao.");
  if (protectedActionCount > 0) throw new Error("Aguarde a acao de quarentena terminar antes de baixar uma atualizacao.");
  const settings = await getSettings();
  if (canUseAutoUpdater(settings)) {
    configureAutoUpdater(settings);
    await saveUpdateState({ status: "downloading", progress: 0, error: "" });
    try {
      await autoUpdater.downloadUpdate();
      return getUpdateState();
    } catch (error) {
      return saveUpdateState({
        status: isNetworkError(error) ? "offline" : "error",
        progress: 0,
        error: error?.message || "O download pelo instalador foi interrompido."
      });
    }
  }
  const state = await getUpdateState();
  const asset = state.asset;
  if (!asset?.url) throw new Error("Esta release nao tem artefato de Windows disponivel. Abra a pagina de releases para baixar manualmente.");
  const updatesDir = path.join(app.getPath("userData"), "Updates");
  await fs.mkdir(updatesDir, { recursive: true });
  const fileName = `${state.latestVersion || "update"}-${safeName(asset.name)}`;
  const destination = path.join(updatesDir, fileName);
  const tempDestination = `${destination}.download`;
  await fs.rm(tempDestination, { force: true }).catch(() => {});
  await saveUpdateState({ status: "downloading", progress: 0, downloaded: null, error: "" });
  try {
    if (!asset.checksumUrl) {
      throw new Error("A release não publica o checksum SHA-256 deste arquivo. Por segurança, baixe a atualização manualmente pela página de releases.");
    }
    const checksumText = await requestText(asset.checksumUrl, { maxBytes: MAX_CHECKSUM_BYTES });
    await downloadFile(asset.url, tempDestination);
    // Integrity check only: it proves the file matches the release's checksum
    // list, not who published the release.
    const integrity = await verifyDownloadedFile({
      filePath: tempDestination,
      assetName: asset.name,
      expectedSize: asset.size,
      checksumText
    });
    await fs.rm(destination, { force: true });
    await fs.rename(tempDestination, destination);
    return saveUpdateState({
      status: "downloaded",
      progress: 100,
      downloaded: {
        path: destination,
        name: fileName,
        downloadedAt: new Date().toISOString(),
        integrity: { ...integrity, verifiedAt: new Date().toISOString() }
      },
      error: ""
    });
  } catch (error) {
    await fs.rm(tempDestination, { force: true }).catch(() => {});
    return saveUpdateState({
      status: isNetworkError(error) ? "offline" : "error",
      progress: 0,
      error: error.message || "O download foi interrompido."
    });
  } finally {
    updateDownload = null;
  }
}

async function installDownloadedUpdate() {
  const settings = await getSettings();
  if (!canUseAutoUpdater(settings)) throw new Error("Reinicio automatico esta disponivel apenas no canal instalado.");
  if (activeScan) throw new Error("Finalize ou cancele o scan antes de reiniciar para atualizar.");
  if (protectedActionCount > 0) throw new Error("Aguarde a acao de quarentena terminar antes de reiniciar para atualizar.");
  const updateState = await getUpdateState();
  if (updateState.status !== "restart-required") throw new Error("Nenhuma atualizacao baixada esta pronta para instalar.");
  autoUpdater.quitAndInstall(false, true);
  return { ok: true };
}

function currentWindowState(window) {
  if (!window || window.isDestroyed()) return null;
  const bounds = window.getNormalBounds();
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    maximized: window.isMaximized()
  };
}

function saveWindowState(window) {
  const state = currentWindowState(window);
  if (!state) return Promise.resolve();
  return store().writeJson("window-state.json", state, { backup: false }).catch((error) => {
    console.error("DiskSnoop window state save failure:", error);
  });
}

function scheduleWindowStateSave(window) {
  clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = null;
    void saveWindowState(window);
  }, 250);
}

function saveWindowStateBeforeClose(window) {
  clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = null;
  const state = currentWindowState(window);
  if (!state) return;
  try {
    store().writeJsonSync("window-state.json", state);
  } catch (error) {
    console.error("DiskSnoop window state final save failure:", error);
  }
}

async function createWindow() {
  const savedSettings = await getSettings();
  const savedWindowState = await readJson("window-state.json", {});
  const primaryDisplay = screen.getPrimaryDisplay();
  const displays = [primaryDisplay, ...screen.getAllDisplays().filter((display) => display.id !== primaryDisplay.id)];
  const initialWindowState = resolveWindowState(savedWindowState, displays);
  const bootTheme = resolveBootThemePreference(savedSettings.theme);
  const bootBackground = resolveBootBackground(bootTheme, nativeTheme.shouldUseDarkColors);
  mainWindow = new BrowserWindow({
    x: initialWindowState.x,
    y: initialWindowState.y,
    width: initialWindowState.width,
    height: initialWindowState.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    title: "DiskSnoop",
    frame: false,
    autoHideMenuBar: true,
    icon: paths.icon,
    backgroundColor: bootBackground,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: process.env.DISKSNOOP_DEVTOOLS === "1"
    }
  });
  mainWindow.setIcon(paths.icon);
  mainWindow.on("focus", () => {
    taskbarBadge.clear(mainWindow);
  });
  mainWindow.on("resize", () => scheduleWindowStateSave(mainWindow));
  mainWindow.on("move", () => scheduleWindowStateSave(mainWindow));
  mainWindow.on("maximize", () => scheduleWindowStateSave(mainWindow));
  mainWindow.on("unmaximize", () => scheduleWindowStateSave(mainWindow));
  mainWindow.on("close", () => saveWindowStateBeforeClose(mainWindow));
  mainWindow.on("closed", () => {
    clearTimeout(windowStateSaveTimer);
    windowStateSaveTimer = null;
    mainWindow = null;
  });
  mainWindow.once("ready-to-show", () => {
    if (!mainWindow?.isDestroyed()) {
      if (initialWindowState.maximized) mainWindow.maximize();
      mainWindow.show();
    }
  });

  await mainWindow.loadFile(paths.renderer, { query: { bootTheme, bootLanguage: savedSettings.language, appVersion: app.getVersion() } });
}

function isRendererUrl(url) {
  return isTrustedSender({
    sender: mainWindow?.webContents,
    senderFrame: { url, parent: null }
  });
}

// Applied to every web contents the app creates: the window may only show the
// bundled page; it never navigates, opens windows, embeds webviews or gets
// browser permissions (camera, notifications, geolocation...).
const hardenedSessions = new WeakSet();
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const contentSession = contents.session;
  if (contentSession && !hardenedSessions.has(contentSession)) {
    hardenedSessions.add(contentSession);
    contentSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    contentSession.setPermissionCheckHandler(() => false);
  }
});

const elevatedRecheckMode = parseElevatedRecheckArgs(process.argv);
// The elevated recheck is a separate, short-lived process of this same app; it
// must not compete for the single-instance lock held by the visible window.
const hasInstanceLock = elevatedRecheckMode ? true : app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  app.quit();
} else if (!elevatedRecheckMode) {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

if (!hasInstanceLock) {
  // A second instance only hands focus to the first one and exits.
} else if (elevatedRecheckMode) {
  app.whenReady().then(async () => {
    try {
      if (!validateHandoffPaths(elevatedRecheckMode.requestFile, elevatedRecheckMode.resultFile, app.getPath("userData"))) {
        throw new Error("Arquivos de handoff fora da pasta de dados do DiskSnoop.");
      }
      await runElevatedWorker(elevatedRecheckMode.requestFile, elevatedRecheckMode.resultFile);
      app.exit(0);
    } catch (error) {
      console.error("DiskSnoop elevated recheck failure:", error);
      app.exit(1);
    }
  });
} else {
  app.whenReady().then(async () => {
    await sweepTemporaryFiles();
    const window = createWindow();
    // Snapshot store: interrupted writes, index and the one-time copy of
    // scan-snapshots.json, without delaying the window.
    scanStore().ready().catch((error) => console.error("DiskSnoop scan store check failed:", error));
    return window;
  });
}

// Leftovers of interrupted writes, classified before anything is written.
// Only this process (the one holding the single-instance lock) writes the
// data folder, so no write of another DiskSnoop process can be in flight.
async function sweepTemporaryFiles() {
  try {
    // Removed and preserved files are reported through storageEvent.
    await store().sweepTemporaryFiles({ updatesDir: path.join(app.getPath("userData"), "Updates") });
  } catch (error) {
    console.error("DiskSnoop temporary file check failed:", error);
  }
}

// Pending data and audit writes get a short time to finish when the app
// quits normally.
let flushedBeforeQuit = false;
app.on("before-quit", (event) => {
  if (flushedBeforeQuit || (!durableStore && !auditLog && !scanStoreInstance)) return;
  flushedBeforeQuit = true;
  event.preventDefault();
  const pending = Promise.all([scanStoreInstance?.flush(), durableStore?.flush(), auditLog?.flush()]).catch(() => {});
  Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 3000))]).finally(() => app.quit());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (hasInstanceLock && !elevatedRecheckMode && BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle("drives:list", async () => getDrives());
ipcMain.handle("disk:health", async (_event, driveLetter) => diskHealthService.get(driveLetter));
ipcMain.handle("access:recheckElevated", async (_event, pathsToRecheck = []) => {
  try {
    if (!Array.isArray(pathsToRecheck)) throw new AppError("recheck.invalidList");
    return ipcOk(await recheckPathsElevated(pathsToRecheck.filter(isLocalPath)));
  } catch (error) {
    return ipcError(error);
  }
});
ipcMain.handle("window:minimize", async () => mainWindow?.minimize());
ipcMain.handle("window:maximizeToggle", async () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
    return false;
  }
  mainWindow.maximize();
  return true;
});
ipcMain.handle("window:close", async () => mainWindow?.close());
ipcMain.handle("taskbar:testBadge", async () => {
  if (app.isPackaged || !mainWindow || mainWindow.isDestroyed()) return false;
  const settings = await getSettings();
  const shown = taskbarBadge.showForTesting(mainWindow, settings.language);
  if (shown) mainWindow.minimize();
  return shown;
});
ipcMain.handle("settings:get", async () => getSettings());
// Values the main process computes for each scan; never accepted from the renderer.
const RESERVED_SETTING_KEYS = ["installedRoots", "syncRoots", "syncRootsReliable", "appInventoryReliable"];
let settingsSaveQueue = Promise.resolve();

function queueSettingsSave(save) {
  const result = settingsSaveQueue.then(save);
  settingsSaveQueue = result.catch(() => {});
  return result;
}

ipcMain.handle("settings:save", (_event, requestedSettings) => queueSettingsSave(async () => {
  const nextSettings = sanitizeSettingsPatch(requestedSettings, defaultSettings, RESERVED_SETTING_KEYS);
  if (Object.hasOwn(nextSettings, "quarantinePath") && nextSettings.quarantinePath && !isLocalPath(nextSettings.quarantinePath)) {
    delete nextSettings.quarantinePath;
  }
  const current = await getSettings();
  const settings = {
    ...current,
    ...nextSettings,
    language: isSupportedLanguage(nextSettings?.language) ? nextSettings.language : current.language,
    theme: resolveBootThemePreference(nextSettings?.theme ?? current.theme),
    scanEngine: normalizeEngineMode(nextSettings.scanEngine ?? current.scanEngine),
    appearance: normalizeAppearance(nextSettings?.appearance ?? current.appearance),
    update: {
      ...current.update,
      ...(nextSettings?.update || {})
    }
  };
  const saved = await writeSettings(settings);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(resolveBootBackground(saved.theme, nativeTheme.shouldUseDarkColors));
  }
  return saved;
}));
ipcMain.handle("settings:reset", () => queueSettingsSave(async () => {
  const { language } = await getSettings();
  const saved = await writeSettings({ ...defaultSettings, language });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(resolveBootBackground(saved.theme, nativeTheme.shouldUseDarkColors));
  }
  return saved;
}));
ipcMain.handle("history:list", async () => {
  const [history, snapshots] = await Promise.all([
    readJson("history.json", []),
    scanStore().list().catch((error) => {
      console.error("DiskSnoop scan store unavailable:", error);
      return [];
    })
  ]);
  const snapshotIds = new Set(snapshots.filter((item) => item.available).flatMap((item) => [String(item.id), item.resultId === undefined ? "" : String(item.resultId)].filter(Boolean)));
  return history.map((item) => ({
    ...item,
    snapshotAvailable: snapshotIds.has(String(item.id))
  }));
});
ipcMain.handle("history:clear", () => queueQuarantineAction(async () => {
  if (activeScan) throw new AppError("history.scanRunning");
  protectedActionCount += 1;
  try {
    // scans/ first (if its folder or index cannot be changed, nothing is):
    // its index records the cleared ids, so nothing cleared is imported again
    // from scan-snapshots.json, which is then emptied as 1.14.1 does.
    await scanStore().clear();
    await writeJsonAtomically("history.json", []);
    await writeJsonAtomically("scan-snapshots.json", []);
    // The backups hold the cleared entries: remove them so a later recovery
    // cannot bring the cleared history back.
    await Promise.all(["history.json.bak", "scan-snapshots.json.bak"].map((name) => fs.rm(dataFile(name), { force: true })));
    return [];
  } finally {
    protectedActionCount -= 1;
  }
}));
ipcMain.handle("scan:snapshot", async (_event, id) => {
  if (!isRecordId(String(id ?? ""))) return null;
  const snapshot = await findScanSnapshot(id);
  return snapshot?.result || null;
});
ipcMain.handle("app:paths", async () => {
  const userData = app.getPath("userData");
  const defaultQuarantine = path.join(userData, "Quarantine");
  await fs.mkdir(defaultQuarantine, { recursive: true });
  return {
    userData,
    defaultQuarantine,
    auditLog: dataFile("audit-log.jsonl"),
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    channel: parseVersion(app.getVersion())?.prerelease ? "Beta" : "Estável",
    buildMode: appBuildMode()
  };
});
ipcMain.handle("update:getState", async () => getUpdateState());
ipcMain.handle("update:check", async (_event, payload = {}) => checkForUpdates({ manual: Boolean(payload.manual) }));
ipcMain.handle("update:download", async () => downloadUpdate());
ipcMain.handle("update:installRestart", async () => installDownloadedUpdate());
ipcMain.handle("update:openReleases", async () => {
  await shell.openExternal(updateConfig.releasesPage);
  return { ok: true };
});
ipcMain.handle("update:openRelease", async () => {
  const updateState = await getUpdateState();
  await shell.openExternal(updateState.release?.url || updateConfig.releasesPage);
  return { ok: true };
});
ipcMain.handle("update:openDownloaded", async () => {
  const updateState = await getUpdateState();
  if (!updateState.downloaded?.path || !fscb.existsSync(updateState.downloaded.path)) {
    throw new Error("Arquivo baixado nao encontrado.");
  }
  // The executable is hashed again right before it runs, so a file replaced
  // after the download (or downloaded by 1.14.0 without a check) never opens.
  const integrity = updateState.downloaded.integrity;
  const updatesDir = path.join(app.getPath("userData"), "Updates");
  if (!integrity?.verified || !/^[a-f0-9]{64}$/.test(String(integrity.sha256 || ""))
    || !sameOrInsidePath(updateState.downloaded.path, updatesDir)
    || await sha256File(updateState.downloaded.path).catch(() => "") !== integrity.sha256) {
    throw new Error("Não foi possível confirmar a integridade do arquivo baixado. Baixe a atualização novamente.");
  }
  const result = await shell.openPath(updateState.downloaded.path);
  return result ? { ok: false, error: result } : { ok: true };
});
ipcMain.handle("update:showDownloaded", async () => {
  const updateState = await getUpdateState();
  if (!updateState.downloaded?.path || !fscb.existsSync(updateState.downloaded.path)) {
    throw new Error("Arquivo baixado nao encontrado.");
  }
  shell.showItemInFolder(updateState.downloaded.path);
  return { ok: true };
});
ipcMain.handle("update:ignoreVersion", () => queueSettingsSave(async () => {
  const updateState = await getUpdateState();
  if (!updateState.latestVersion) throw new Error("Nenhuma versao disponivel para ignorar.");
  const settings = await getSettings();
  settings.update.ignoredVersion = updateState.latestVersion;
  await writeSettings(settings);
  return saveUpdateState({ status: "ignored", ignoredVersion: updateState.latestVersion, hiddenUntilReminder: false });
}));
ipcMain.handle("update:rememberLater", () => queueSettingsSave(async () => {
  const settings = await getSettings();
  settings.update.remindAfter = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await writeSettings(settings);
  return saveUpdateState({ remindAfter: settings.update.remindAfter, hiddenUntilReminder: true });
}));
ipcMain.handle("quarantine:list", () => queueQuarantineAction(syncedQuarantine));

ipcMain.handle("path:listContents", async (_event, targetPath) => {
  if (!targetPath) return ipcError(new AppError("path.missing"));
  if (!isLocalPath(targetPath)) return ipcError(new AppError("path.invalid"));
  try {
    let listPath = targetPath;
    const targetStat = await fs.lstat(targetPath);
    if (targetStat.isFile()) listPath = path.dirname(targetPath);
    const entries = await fs.readdir(listPath, { withFileTypes: true });
    const items = await Promise.all(entries.slice(0, 300).map(async (entry) => {
      const itemPath = path.join(listPath, entry.name);
      try {
        const stat = await fs.lstat(itemPath);
        return {
          name: entry.name,
          path: itemPath,
          type: entry.isDirectory() ? codes.LEGACY_TYPE.directory : codes.LEGACY_TYPE.file,
          kind: entry.isDirectory() ? codes.ITEM_KINDS.DIRECTORY : codes.ITEM_KINDS.FILE,
          size: stat.isFile() ? stat.size : 0,
          modifiedAt: stat.mtime.toISOString()
        };
      } catch {
        return {
          name: entry.name,
          path: itemPath,
          type: entry.isDirectory() ? codes.LEGACY_TYPE.directory : codes.LEGACY_TYPE.file,
          kind: entry.isDirectory() ? codes.ITEM_KINDS.DIRECTORY : codes.ITEM_KINDS.FILE,
          size: 0,
          modifiedAt: null
        };
      }
    }));
    return items;
  } catch (error) {
    const reason = error?.code || error?.message || "UNKNOWN";
    return ipcError(new AppError("path.unreadable", { reason }));
  }
});

ipcMain.handle("path:measureSize", async (_event, targetPath) => {
  if (!targetPath) return ipcError(new AppError("path.missing"));
  if (!isLocalPath(targetPath)) return ipcError(new AppError("path.invalid"));
  const result = await measurePath(targetPath);
  if (!result.accessible) return ipcError(new AppError("path.sizeUnavailable", { reason: result.error || "UNKNOWN" }));
  return ipcOk(result);
});

ipcMain.handle("path:existsMany", async (_event, targetPaths = []) => {
  const paths = Array.isArray(targetPaths) ? targetPaths : [];
  const unique = [...new Set(paths.map((item) => String(item || "")).filter(Boolean))].slice(0, 2500);
  return Object.fromEntries(unique.map((itemPath) => [itemPath, isLocalPath(itemPath) && fscb.existsSync(itemPath)]));
});

// Malformed paths are answered with the conservative value ("protected").
ipcMain.on("path:isProtected", (event, targetPath) => {
  event.returnValue = !isLocalPath(targetPath) || isSensitiveWindowsPath(targetPath);
});

ipcMain.on("path:protection", (event, targetPath) => {
  event.returnValue = isLocalPath(targetPath)
    ? pathProtection(targetPath)
    : { protected: true, code: "invalid-path", label: "Componente protegido", reason: "Caminho fora do formato esperado." };
});

ipcMain.on("path:deletionRisk", (event, targetPath) => {
  event.returnValue = !isLocalPath(targetPath) || isElevatedDeletionRisk({ originalPath: targetPath });
});

ipcMain.handle("apps:listInstalled", async () => installedAppsInventory.load());

ipcMain.handle("clipboard:writeText", async (_event, text) => {
  try {
    if (typeof text !== "string" || text.length > 4 * 1024 * 1024) throw new AppError("clipboard.invalid");
    clipboard.writeText(text);
    return ipcOk(true);
  } catch (error) {
    return ipcError(error);
  }
});

// Runs the sync folder detection again without restarting the app. Only the
// outcome goes back to the renderer; the protection itself cannot be turned off.
ipcMain.handle("sync:redetect", async () => {
  const detection = await withTimeout(syncRootDetector.detect({ force: true }), 20000, { reliable: false, roots: [] });
  return ipcOk({ reliable: detection.reliable === true, roots: detection.roots.length });
});

ipcMain.handle("signature:verify", async (_event, filePath) => {
  try {
    if (!isLocalPath(filePath)) throw new AppError("path.invalid");
    // Verifying a signature reads the whole file, which downloads a cloud-only
    // placeholder. Skip it unless the file is known to be outside sync folders.
    const detection = await withTimeout(syncRootDetector.detect(), 15000, syncRootDetector.current());
    if (!detection.reliable || syncRootRelation(filePath, detection.roots) || protectedContext(filePath) === "cloudSync") {
      return ipcOk({ status: "unknown", reason: "cloudSync" });
    }
    return ipcOk(await authenticodeVerifier.verify(filePath));
  } catch (error) {
    return ipcError(error);
  }
});

ipcMain.handle("system:createRestorePoint", async () => {
  if (process.platform !== "win32") {
    return ipcError(new AppError("restorePoint.unsupported"));
  }
  const description = `DiskSnoop v${app.getVersion()} - antes da quarentena`;
  const script = `
$ErrorActionPreference = "Stop"
Checkpoint-Computer -Description "${description.replaceAll('"', '')}" -RestorePointType "MODIFY_SETTINGS"
[PSCustomObject]@{ ok = $true; description = "${description.replaceAll('"', '')}" } | ConvertTo-Json -Compress
`;
  try {
    const output = await runPowerShell(script, { timeout: 60000 });
    const result = output ? JSON.parse(output) : { ok: true, description };
    await appendAuditEntry("restore-point-created", { description });
    return ipcOk(result);
  } catch (error) {
    await appendAuditEntry("restore-point-failed", { description, error: error.message });
    return ipcError(new AppError("restorePoint.failed"));
  }
});

// Opening a path through the shell would run executables, scripts and
// shortcuts. Only local folders are opened; for a file, Explorer just shows
// where it is, which is what the "Open" buttons of the app need.
ipcMain.handle("path:open", async (_event, targetPath) => {
  if (!targetPath) return { ok: false, error: "Caminho ausente." };
  if (!isLocalPath(targetPath)) return { ok: false, error: "Caminho inválido: use um caminho local." };
  let stat;
  try {
    stat = await fs.stat(targetPath);
  } catch (error) {
    return { ok: false, error: error.code === "ENOENT" ? "Caminho nao encontrado." : `Não foi possível abrir: ${error.code || error.message}` };
  }
  if (!stat.isDirectory()) {
    shell.showItemInFolder(targetPath);
    return { ok: true, revealed: true };
  }
  const result = await shell.openPath(targetPath);
  return result ? { ok: false, error: result } : { ok: true };
});

ipcMain.handle("path:showInFolder", async (_event, targetPath) => {
  if (!targetPath) return { ok: false, error: "Caminho ausente." };
  if (!isLocalPath(targetPath)) return { ok: false, error: "Caminho inválido: use um caminho local." };
  if (!fscb.existsSync(targetPath)) return { ok: false, error: "Caminho nao encontrado." };
  shell.showItemInFolder(targetPath);
  return { ok: true };
});

ipcMain.handle("dialog:chooseFolder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  return result.canceled ? "" : result.filePaths[0];
});

ipcMain.handle("dialog:chooseQuarantineFolder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory", "createDirectory"],
    title: "Escolha onde criar a quarentena do DiskSnoop"
  });
  if (result.canceled) return "";
  const quarantineRoot = normalizeQuarantineRoot(result.filePaths[0]);
  await fs.mkdir(quarantineRoot, { recursive: true });
  return quarantineRoot;
});

ipcMain.handle("ignore:add", (_event, itemPath) => queueSettingsSave(async () => {
  const settings = await getSettings();
  if (isLocalPath(itemPath) && !settings.ignoredPaths.includes(itemPath)) {
    settings.ignoredPaths.push(itemPath);
    await writeSettings(settings);
  }
  return settings;
}));

let quarantineActions = Promise.resolve();

function queueQuarantineAction(action) {
  const result = quarantineActions.then(action);
  quarantineActions = result.catch(() => {});
  return result;
}

ipcMain.handle("quarantine:move", (_event, item) => queueQuarantineAction(async () => {
  protectedActionCount += 1;
  const reportRevision = scanRevision;
  try {
    if (!isPlainObject(item) || !isLocalPath(item.path) || !isBoundedString(String(item.scanId ?? ""), 300)) {
      throw new AppError("quarantine.invalidItem");
    }
    const settings = await getSettings();
    const quarantineRoot = normalizeQuarantineRoot(settings.quarantinePath);
    const source = await validateQuarantineSource(item, quarantineRoot);
    const records = await syncedQuarantine();
    const id = `${Date.now()}-${crypto.randomUUID()}`;
    const target = path.join(quarantineRoot, `${id}-${safeName(path.basename(source.path))}`);
    await validateRestoreDestination(target);
    await fs.mkdir(quarantineRoot, { recursive: true });
    const sourceStat = await validateLiveSource(source);
    if (activeScan || reportRevision !== scanRevision) throw new AppError("report.changed");
    const record = {
      id,
      name: source.name || path.basename(source.path),
      originalPath: source.path,
      quarantinePath: target,
      quarantineRoot,
      size: sourceStat.isFile() ? sourceStat.size : source.size,
      movedAt: new Date().toISOString(),
      status: codes.LEGACY_STATUS["pending-move"],
      state: codes.QUARANTINE_STATES.PENDING_MOVE,
      sourceIdentity: statIdentity(sourceStat),
      type: source.type || (sourceStat.isDirectory() ? codes.LEGACY_TYPE.directory : codes.LEGACY_TYPE.file),
      kind: sourceStat.isDirectory() ? codes.ITEM_KINDS.DIRECTORY : codes.ITEM_KINDS.FILE,
      scanId: item.scanId || ""
    };
    records.unshift(record);
    await saveQuarantine(records);
    if (activeScan || reportRevision !== scanRevision) throw new AppError("report.changed");
    await movePath(source.path, target, sourceStat);
    record.quarantineIdentity = statIdentity(await fs.lstat(target));
    setState(record, codes.QUARANTINE_STATES.QUARANTINED);
    await saveQuarantine(records);
    await updateLatestHistory({ scanId: record.scanId, movedToQuarantineDelta: record.size }).catch((error) =>
      appendAuditEntry("quarantine-history-update-failed", { scanId: record.scanId, error: error.message }));
    await appendAuditEntry("quarantine-move", {
      result: "success",
      originalPath: record.originalPath,
      quarantinePath: record.quarantinePath,
      size: record.size,
      scanId: record.scanId
    });
    return ipcOk(toStored(record));
  } catch (error) {
    await appendAuditEntry("quarantine-move", {
      result: "blocked-or-failed",
      originalPath: item?.path || "",
      size: item?.size || 0,
      scanId: item?.scanId || "",
      error: error.message
    });
    return ipcError(error);
  } finally {
    protectedActionCount = Math.max(0, protectedActionCount - 1);
  }
}));

ipcMain.handle("quarantine:restore", (_event, id) => queueQuarantineAction(async () => {
  protectedActionCount += 1;
  let auditRecord = null;
  try {
    if (!isRecordId(id)) throw new AppError("quarantine.notFound");
    const records = await syncedQuarantine();
    const record = records.find((entry) => entry.id === id);
    auditRecord = record || null;
    if (!record) throw new AppError("quarantine.notFound");
    if (record.state === codes.QUARANTINE_STATES.CONFLICT) throw new AppError("quarantine.conflict");
    if (!codes.allows("restore", record.state)) throw new AppError("quarantine.notRestorable");
    if (record.deletionStartedAt) {
      throw new AppError("quarantine.deletionInterrupted");
    }
    if (!record.originalPath) throw new AppError("quarantine.noOrigin");
    await assertSafeQuarantineRecord(record);
    assertNotInternalPath(record.originalPath, path.dirname(record.quarantinePath));
    if (isSensitiveWindowsPath(record.originalPath) && !isProtectedAppDataPath(record.originalPath)) {
      throw new AppError("quarantine.sensitiveOrigin");
    }
    await validateRestoreDestination(record.originalPath);
    await fs.mkdir(path.dirname(record.originalPath), { recursive: true });
    const sourceStat = await validateQuarantinedItem(record.quarantinePath, { expected: record.quarantineIdentity });
    await movePath(record.quarantinePath, record.originalPath, sourceStat, { restoring: true });
    setState(record, codes.QUARANTINE_STATES.RESTORED);
    record.restoredAt = new Date().toISOString();
    await saveQuarantine(records);
    await updateLatestHistory({ scanId: record.scanId, restoredFromQuarantineDelta: record.size || 0 }).catch((error) =>
      appendAuditEntry("quarantine-history-update-failed", { scanId: record.scanId, error: error.message }));
    await appendAuditEntry("quarantine-restore", {
      result: "success",
      originalPath: record.originalPath,
      quarantinePath: record.quarantinePath,
      size: record.size,
      scanId: record.scanId
    });
    return ipcOk(toStored(record));
  } catch (error) {
    await appendAuditEntry("quarantine-restore", {
      result: "blocked-or-failed",
      originalPath: auditRecord?.originalPath || "",
      quarantinePath: auditRecord?.quarantinePath || "",
      error: error.message
    });
    return ipcError(error);
  } finally {
    protectedActionCount = Math.max(0, protectedActionCount - 1);
  }
}));

ipcMain.handle("quarantine:deletePermanent", (event, id) => queueQuarantineAction(async () => {
  protectedActionCount += 1;
  let auditRecord = null;
  try {
    if (!isRecordId(id)) throw new AppError("quarantine.notFound");
    const records = await syncedQuarantine();
    const record = records.find((entry) => entry.id === id);
    auditRecord = record || null;
    if (!record) throw new AppError("quarantine.notFound");
    if (record.state === codes.QUARANTINE_STATES.CONFLICT) throw new AppError("quarantine.conflict");
    if (!codes.allows("deletePermanent", record.state)) throw new AppError("quarantine.notDeletable");
    await assertSafeQuarantineRecord(record);
    assertPermanentDeletionAllowed(record);
    if (!mainWindow || mainWindow.isDestroyed() || event?.sender !== mainWindow.webContents) throw new AppError("quarantine.needsWindow");
    const { language } = await getSettings();
    const messages = loadRendererLocale(language).messages;
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: messages["cleanup.nativeDeleteTitle"],
      message: messages["cleanup.nativeDeleteMessage"],
      detail: record.quarantinePath,
      buttons: [messages["cleanup.nativeCancel"], messages["cleanup.nativeDelete"]],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (confirmation.response !== 1) return ipcOk(null);
    // A deletion interrupted earlier changed the folder (fewer entries), so
    // only the folder itself must still be the same one; its remaining
    // content is checked entry by entry as it is removed.
    const resuming = Boolean(record.deletionStartedAt);
    if (resuming && !matchesIdentity(await fs.lstat(record.quarantinePath), record.deletionIdentity, OBJECT_FIELDS)) {
      throw new AppError("quarantine.notSameItem");
    }
    const sourceStat = await validateQuarantinedItem(record.quarantinePath, {
      originalPath: record.originalPath,
      deleting: true,
      expected: resuming ? undefined : record.quarantineIdentity
    });
    if (!resuming) {
      // Recorded before anything is removed, so an interruption can be told
      // apart from an intact item on the next start.
      record.deletionStartedAt = new Date().toISOString();
      record.deletionIdentity = statIdentity(sourceStat);
      record.deletionFootprint = await treeFootprint(record.quarantinePath);
      await saveQuarantine(records);
    }
    let removedAny = false;
    try {
      await removeQuarantinedTree(record.quarantinePath, sourceStat, record.originalPath, { onRemove: () => { removedAny = true; } });
    } catch (error) {
      if (!removedAny && !resuming) {
        delete record.deletionStartedAt;
        delete record.deletionIdentity;
        delete record.deletionFootprint;
        await saveQuarantine(records).catch(() => {});
      }
      throw error;
    }
    if (fscb.existsSync(record.quarantinePath)) {
      throw new AppError("quarantine.deleteNotConfirmed");
    }
    setState(record, codes.QUARANTINE_STATES.DELETED);
    record.deletedAt = new Date().toISOString();
    await saveQuarantine(records);
    await updateLatestHistory({ scanId: record.scanId, permanentlyDeletedDelta: record.size || 0 }).catch((error) =>
      appendAuditEntry("quarantine-history-update-failed", { scanId: record.scanId, error: error.message }));
    await appendAuditEntry("quarantine-delete-permanent", {
      result: "success",
      originalPath: record.originalPath,
      quarantinePath: record.quarantinePath,
      size: record.size,
      scanId: record.scanId
    });
    return ipcOk(toStored(record));
  } catch (error) {
    await appendAuditEntry("quarantine-delete-permanent", {
      result: "blocked-or-failed",
      originalPath: auditRecord?.originalPath || "",
      quarantinePath: auditRecord?.quarantinePath || "",
      size: auditRecord?.size || 0,
      error: error.message
    });
    return ipcError(error);
  } finally {
    protectedActionCount = Math.max(0, protectedActionCount - 1);
  }
}));

ipcMain.handle("quarantine:forgetMissing", (_event, id) => queueQuarantineAction(async () => {
  try {
    if (!isRecordId(id)) throw new AppError("quarantine.notFound");
    const records = await syncedQuarantine();
    const index = records.findIndex((entry) => entry.id === id);
    if (index === -1) throw new AppError("quarantine.notFound");
    if (!codes.allows("forgetRecord", records[index].state)) {
      throw new AppError("quarantine.onlyMissing");
    }
    const [record] = records.splice(index, 1);
    await saveQuarantine(records);
    return ipcOk(toStored(record));
  } catch (error) {
    return ipcError(error);
  }
}));

ipcMain.handle("quarantine:cleanupRecords", () => queueQuarantineAction(async () => {
  try {
    const records = await syncedQuarantine();
    // Conflicts are always kept: they are not history, they await review.
    const kept = records.filter((record) => codes.allows("keepOnCleanup", record.state));
    const removed = records.length - kept.length;
    if (removed) await saveQuarantine(kept);
    return ipcOk({ removed });
  } catch (error) {
    return ipcError(error);
  }
}));

ipcMain.handle("scan:start", async (_event, options) => {
  if (protectedActionCount) throw new AppError("scan.busy");
  const driveRoot = normalizeDriveRoot(options?.drive?.letter);
  const drive = sanitizeDrive(options?.drive);
  const revision = ++scanRevision;
  if (activeScan) {
    activeScan.kill();
    activeScan = null;
  }

  const settings = await getSettings();
  // Protections depend on the app inventory and on the sync folders, so the
  // scan waits for both. A timeout or failure is passed on as "unreliable"
  // and the scanner then treats the affected areas as protected.
  const [inventory, syncDetection] = await Promise.all([
    withTimeout(installedAppsInventory.load(), 10000, null),
    withTimeout(syncRootDetector.detect({ force: true }), 10000, null)
  ]);
  if (protectedActionCount) throw new AppError("scan.busy");
  if (revision !== scanRevision) return { ok: false };
  const worker = fork(paths.scanner, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] });
  activeScan = worker;

  worker.on("message", async (message) => {
    if (activeScan !== worker || !message?.type) return;
    if (message.type === "done") {
      try {
        // Fails early, before the snapshot is saved, if the history cannot
        // be read.
        await readRecordList("history.json");
        const engineUse = message.result.measurement?.engine;
        // ENGINE_MOUNTED_ROOT: not a failure, only that root needs Node.
        if (engineUse?.used === "node" && engineUse.requested !== "compatibility" && engineUse.fallbackReason !== "ENGINE_MOUNTED_ROOT" && !nativeEngineFailed && selection.path) {
          nativeEngineFailed = true;
          await appendAuditEntry("scan-engine-fallback", { reason: engineUse.fallbackReason }).catch(() => {});
        }
        const freshDrives = await getDrives();
        if (activeScan !== worker) return;
        const freshDrive = freshDrives.find((item) => item.letter === drive.letter) || drive;
        const reviewable = candidateSpace.uniqueBytes(message.result.candidates.filter(candidateSpace.isReviewable));
        message.result.drive = { ...message.result.drive, ...freshDrive };
        await saveScanSnapshot(message.result);
        if (activeScan !== worker) return;
        const historyEntry = {
          id: message.result.id,
          date: message.result.finishedAt,
          drive: drive.letter,
          candidates: message.result.candidates.length,
          duplicates: message.result.duplicateGroups?.length || 0,
          skipped: message.result.skipped || 0,
          reviewable,
          duplicateReviewable: (message.result.duplicateGroups || []).reduce((sum, group) => sum + (group.reviewableBytes || 0), 0),
          usedBefore: drive.used,
          freeBefore: drive.free,
          usedAfter: freshDrive.used,
          freeAfter: freshDrive.free,
          durationMs: new Date(message.result.finishedAt).getTime() - new Date(message.result.startedAt).getTime(),
          movedToQuarantine: 0,
          restoredFromQuarantine: 0,
          permanentlyDeleted: 0
        };
        await updateRecordList("history.json", (history) => [historyEntry, ...history].slice(0, 50));
        if (activeScan !== worker) return;
        send("scan:done", message.result);
        taskbarBadge.markScanCompleteIfUnfocused(mainWindow, settings.language);
      } catch (error) {
        console.error("Scan completion failed:", error);
        if (activeScan === worker) send("scan:error", { error: "Não foi possível concluir o scan com segurança." });
      } finally {
        if (activeScan === worker) activeScan = null;
        if (worker.connected) worker.disconnect();
      }
      return;
    }
    send(`scan:${message.type}`, message.payload);
  });

  worker.on("exit", (code) => {
    if (activeScan !== worker) return;
    if (code !== 0) send("scan:error", { error: "O scanner foi encerrado antes de concluir." });
    activeScan = null;
  });
  worker.on("error", (error) => {
    console.error("Scanner worker failed:", error);
    if (activeScan !== worker) return;
    activeScan = null;
    send("scan:error", { error: "Não foi possível concluir o scan com segurança." });
  });

  const selection = selectEngine({ mode: settings.scanEngine, fileSystem: drive?.fileSystem, failedBefore: nativeEngineFailed, enginePath: paths.engine });
  const installedRoots = installedLocations(inventory?.apps || installedAppsInventory.cachedApps());
  worker.send({
    type: "start",
    payload: {
      drive,
      root: driveRoot,
      engine: selection,
      settings: {
        ...settings,
        installedRoots,
        appInventoryReliable: inventory?.appxReliable === true,
        syncRoots: (syncDetection?.roots || []).map((root) => root.path),
        syncRootsReliable: syncDetection?.reliable === true
      }
    }
  });
  return { ok: true };
});

ipcMain.handle("scan:control", async (_event, action) => {
  if (action === "cancel" && !activeScan) {
    // A scan still waiting for the protection checks has no worker yet:
    // dropping its revision keeps it from starting after the cancel.
    scanRevision += 1;
    return { ok: true };
  }
  if (!activeScan || !["pause", "resume", "cancel"].includes(action)) return { ok: false };
  activeScan.send({ type: action });
  return { ok: true };
});
