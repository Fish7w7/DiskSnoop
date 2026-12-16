const path = require("node:path");
const { AppError } = require("./app-error");
const { riskLevel } = require("../renderer/candidate-space");

const PROTECTED_APP_DATA_PATH_SEGMENTS = Object.freeze([
  "\\appdata\\local\\packages",
  "\\appdata\\local\\microsoft\\windowsapps",
  "\\appdata\\local\\microsoft\\onedrive"
]);

const SENSITIVE_WINDOWS_PATH_SEGMENTS = Object.freeze([
  "\\windows",
  "\\system volume information",
  "\\$recycle.bin",
  "\\program files",
  "\\program files (x86)",
  "\\programdata\\package cache",
  "\\programdata\\microsoft\\windows",
  "\\drivers",
  ...PROTECTED_APP_DATA_PATH_SEGMENTS
]);

function pathKey(targetPath) {
  return path.normalize(path.resolve(String(targetPath || ""))).replace(/[\\/]+$/, "").replaceAll("/", "\\").toLowerCase();
}

function sameOrInsidePath(targetPath, rootPath) {
  if (!targetPath || !rootPath) return false;
  const target = pathKey(targetPath);
  const root = pathKey(rootPath);
  return target === root || target.startsWith(`${root}\\`);
}

function matchesProtectedSegment(itemPath, segments) {
  const normalized = String(itemPath || "").replaceAll("/", "\\").toLowerCase();
  return segments.some((segment) => (
    normalized === segment.slice(1)
      || normalized.endsWith(segment)
      || normalized.includes(`${segment}\\`)
  ));
}

function isProtectedAppDataPath(itemPath) {
  return matchesProtectedSegment(itemPath, PROTECTED_APP_DATA_PATH_SEGMENTS);
}

function isSensitiveWindowsPath(itemPath) {
  const normalized = String(itemPath || "").replaceAll("/", "\\").toLowerCase();
  return matchesProtectedSegment(normalized, SENSITIVE_WINDOWS_PATH_SEGMENTS)
    || /^[a-z]:\\(?:boot|efi|recovery)(?:\\|$)/.test(normalized)
    || /^[a-z]:\\(?:bootmgr|bootnxt|(pagefile|hiberfil|swapfile)\.sys)$/.test(normalized)
    || /\\(?:ntuser\.dat|usrclass\.dat)(?:\.log\d*|$)/.test(normalized);
}

function pathProtection(itemPath) {
  if (isProtectedAppDataPath(itemPath)) {
    return {
      protected: true,
      code: "protected-app-data",
      label: "Componente protegido",
      reason: "Dados ativos do Windows, da Microsoft Store, do OneDrive ou de outro aplicativo integrado."
    };
  }
  if (isSensitiveWindowsPath(itemPath)) {
    return {
      protected: true,
      code: "protected-windows-path",
      label: "Componente protegido",
      reason: "Área sensível do Windows ou de programas instalados."
    };
  }
  return { protected: false, code: "", label: "", reason: "" };
}

function canMoveToQuarantineByPolicy(item) {
  return Boolean(item?.path)
    && !isSensitiveWindowsPath(item.path)
    && !["high", "protected"].includes(riskLevel(item));
}

function assertPermanentDeletionAllowed(record) {
  if (!record?.originalPath) throw new AppError("quarantine.originUnconfirmed");
  if (record?.originalPath && isSensitiveWindowsPath(record.originalPath)) {
    throw new AppError("quarantine.protectedOrigin");
  }
}

function isElevatedDeletionRisk(record) {
  const normalized = String(record?.originalPath || "").replaceAll("/", "\\").toLowerCase();
  return normalized.includes("\\appdata\\")
    || normalized.includes("\\programdata\\")
    || normalized.includes("\\program files\\")
    || normalized.includes("\\program files (x86)\\");
}

function quarantineFolderName(folderPath) {
  return ["quarantine", "disksnoop quarantine"].includes(path.basename(path.normalize(folderPath || "")).toLowerCase());
}

function quarantineRecordRoot(record) {
  return record?.quarantineRoot || (record?.quarantinePath ? path.dirname(record.quarantinePath) : "");
}

function assertNotInternalPath(sourcePath, roots = {}) {
  const protectedRoots = [roots.userData, roots.defaultQuarantine, roots.quarantineRoot].filter(Boolean);

  for (const protectedRoot of protectedRoots) {
    if (sameOrInsidePath(sourcePath, protectedRoot) || sameOrInsidePath(protectedRoot, sourcePath)) {
      throw new AppError("quarantine.internalPath");
    }
  }
}

function assertTrustedQuarantineRecord(record, trustedRoots = []) {
  if (!record?.quarantinePath) throw new AppError("quarantine.missingPath");
  const parent = path.dirname(record.quarantinePath);
  const trusted = trustedRoots.filter(Boolean).some((root) => sameOrInsidePath(parent, root) && sameOrInsidePath(root, parent));
  if (!trusted) {
    throw new AppError("quarantine.outsideRoot");
  }
}

function assertCanCrossVolumeMove(stat) {
  if (stat.isSymbolicLink()) {
    throw new AppError("quarantine.link");
  }
  if (stat.isDirectory()) {
    throw new AppError("quarantine.crossVolumeFolder");
  }
  if (!stat.isFile()) {
    throw new AppError("quarantine.crossVolumeType");
  }
}

module.exports = {
  sameOrInsidePath,
  pathProtection,
  canMoveToQuarantineByPolicy,
  assertPermanentDeletionAllowed,
  isElevatedDeletionRisk,
  isSensitiveWindowsPath,
  quarantineFolderName,
  quarantineRecordRoot,
  assertNotInternalPath,
  assertTrustedQuarantineRecord,
  assertCanCrossVolumeMove,
  isProtectedAppDataPath
};
