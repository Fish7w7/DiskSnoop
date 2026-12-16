"use strict";

// Structured errors (F4). An AppError carries a code from
// src/shared/codes.js and its params. Its `message` is the pt-BR text, the
// same text 1.14.1 used, so audit entries do not change with the language.
// IPC replies carry { ok: false, code, params, error }, where `error` is the
// text in the language the user chose. The code itself is never shown.

const codes = require("../shared/codes");
const catalogs = {
  "pt-BR": require("../renderer/i18n/pt-BR.json").messages,
  "en-US": require("../renderer/i18n/en-US.json").messages
};
const FALLBACK_LANGUAGE = "pt-BR";

function localize(code, params = {}, language = FALLBACK_LANGUAGE) {
  const key = `error.${code}`;
  const template = catalogs[language]?.[key] ?? catalogs[FALLBACK_LANGUAGE][key];
  return codes.formatMessage(template, params);
}

class AppError extends Error {
  constructor(code, params = {}, options) {
    if (!codes.isErrorCode(code) || catalogs[FALLBACK_LANGUAGE][`error.${code}`] === undefined) {
      throw new TypeError(`Unknown error code: ${code}`);
    }
    super(localize(code, params), options);
    this.name = "AppError";
    this.code = code;
    this.params = { ...params };
  }
}

function isAppError(error) {
  return Boolean(error) && codes.isErrorCode(error.code) && catalogs[FALLBACK_LANGUAGE][`error.${error.code}`] !== undefined;
}

// IPC reply for a failure. Errors without a code (from Node or the system)
// keep their message, as before.
function ipcFailure(error, language) {
  if (isAppError(error)) {
    return { ok: false, code: error.code, params: { ...error.params }, error: localize(error.code, error.params, language) };
  }
  return { ok: false, error: error?.message || localize("unexpected", {}, language) };
}

// Same text, for handlers that throw to the renderer: Electron only passes
// the message of a thrown error.
function localizedError(error, language) {
  return isAppError(error) ? new Error(localize(error.code, error.params, language)) : error;
}

module.exports = { AppError, ipcFailure, localize, localizedError };
