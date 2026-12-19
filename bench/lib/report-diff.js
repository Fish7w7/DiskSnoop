"use strict";

// Differences between the reports of the two engines, as "path: a | b"
// lines. Only what must differ is left out: ids with random parts, dates of
// the scan, and what only the native engine measures.

const IGNORED = new Set([
  "id", "startedAt", "finishedAt", "measurement.engine", "measurement.allocatedBytes", "measurement.allocatedBytesStatus",
  "measurement.cloudFiles", "measurement.hardLinks.bigIntStatReads"
]);

function differences(a, b, at = "", out = []) {
  if (IGNORED.has(at) || /^candidates\.\d+\.id$/.test(at)) return out;
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[key], b[key], at ? `${at}.${key}` : key, out);
  } else if (a !== b) out.push(`${at}: ${JSON.stringify(a)} | ${JSON.stringify(b)}`);
  return out;
}

module.exports = { differences };
