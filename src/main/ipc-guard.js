"use strict";

const path = require("node:path");
const { fileURLToPath } = require("node:url");

const MAX_PATH_LENGTH = 32767;
const REJECTED_MESSAGE = "Solicitação recusada: origem não confiável.";

function rendererFilePath(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "file:") return "";
    return path.normalize(fileURLToPath(url)).toLowerCase();
  } catch {
    return "";
  }
}

// Only the main frame of DiskSnoop's own window, showing the bundled
// index.html, may call privileged IPC channels.
function createSenderValidator({ rendererPath, getWebContents }) {
  const expected = path.normalize(String(rendererPath || "")).toLowerCase();
  return function isTrustedSender(event) {
    const contents = getWebContents?.();
    if (!event || !contents || event.sender !== contents) return false;
    const frame = event.senderFrame;
    if (!frame || (frame.parent ?? null) !== null) return false;
    return Boolean(expected) && rendererFilePath(frame.url) === expected;
  };
}

// Wraps ipcMain so every handler is registered through the sender check.
function guardIpcMain(ipcMain, isTrustedSender, { onRejected } = {}) {
  return {
    handle(channel, handler) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!isTrustedSender(event)) {
          onRejected?.(channel);
          return { ok: false, error: REJECTED_MESSAGE };
        }
        return handler(event, ...args);
      });
    },
    on(channel, listener) {
      ipcMain.on(channel, (event, ...args) => {
        if (!isTrustedSender(event)) {
          onRejected?.(channel);
          if (event) event.returnValue = null;
          return undefined;
        }
        return listener(event, ...args);
      });
    }
  };
}

// Absolute paths on a local drive letter only. UNC shares, device paths
// (\\?\, \\.\) and relative paths are rejected: the renderer never needs them,
// and opening a remote path can leak credentials to the remote host.
function isLocalPath(value) {
  return typeof value === "string"
    && value.length > 2
    && value.length <= MAX_PATH_LENGTH
    && !value.includes("\0")
    && /^[a-z]:[\\/]/i.test(value);
}

function isBoundedString(value, maxLength = 4096) {
  return typeof value === "string" && value.length <= maxLength && !value.includes("\0");
}

// Record IDs have always been strings; finite numbers are accepted too so a
// hand-edited quarantine.json keeps working.
function isRecordId(value) {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && value.length > 0 && value.length <= 300 && !value.includes("\0");
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

// Keeps unknown keys for compatibility with settings written by other
// versions, but known keys must keep the type of their default value.
function sanitizeSettingsPatch(next, defaults, reservedKeys = []) {
  if (!isPlainObject(next)) return {};
  const reserved = new Set(reservedKeys);
  const result = {};
  for (const [key, value] of Object.entries(next)) {
    if (reserved.has(key) || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!Object.hasOwn(defaults, key)) {
      result[key] = value;
      continue;
    }
    const expected = defaults[key];
    if (typeof expected === "number") {
      if (Number.isFinite(value) && value >= 0) result[key] = value;
    } else if (typeof expected === "boolean") {
      if (typeof value === "boolean") result[key] = value;
    } else if (typeof expected === "string") {
      if (isBoundedString(value)) result[key] = value;
    } else if (Array.isArray(expected)) {
      if (Array.isArray(value)) result[key] = value.filter((item) => isBoundedString(item, MAX_PATH_LENGTH)).slice(0, 2000);
    } else if (isPlainObject(expected)) {
      if (isPlainObject(value)) result[key] = sanitizeSettingsPatch(value, expected);
    } else if (expected === null) {
      result[key] = value;
    }
  }
  return result;
}

function sanitizeDrive(drive) {
  if (!isPlainObject(drive)) return null;
  return {
    letter: isBoundedString(drive.letter, 8) ? drive.letter : "",
    name: isBoundedString(drive.name, 256) ? drive.name : "",
    type: isBoundedString(drive.type, 64) ? drive.type : "Unknown",
    fileSystem: isBoundedString(drive.fileSystem, 64) ? drive.fileSystem : "",
    total: finiteNumber(drive.total),
    free: finiteNumber(drive.free),
    used: finiteNumber(drive.used)
  };
}

module.exports = {
  REJECTED_MESSAGE,
  createSenderValidator,
  guardIpcMain,
  isBoundedString,
  isLocalPath,
  isPlainObject,
  isRecordId,
  sanitizeDrive,
  sanitizeSettingsPatch
};
