"use strict";

// Child process for audit-log.test.js: appends numbered entries forever and
// prints "P <n>" when entry n is persisted.
//   node audit-child.js <dir> <maxBytes> [freezeAtRotation]
// With freezeAtRotation, the first rotation freezes halfway (after the oldest
// file was deleted and one file was shifted), so the parent can kill it there.

const fsp = require("node:fs/promises");
const path = require("node:path");
const { createAuditLog } = require("../../src/main/audit-log");

const [dir, maxBytes, freeze] = process.argv.slice(2);
let renames = 0;
const fs = {
  ...fsp,
  async rename(from, to) {
    await fsp.rename(from, to);
    renames += 1;
    if (freeze && renames === 2) {
      process.stdout.write(`FROZEN ${path.basename(to)}\n`);
      await new Promise(() => {});
    }
  }
};
const log = createAuditLog({ dir, fs, maxBytes: Number(maxBytes) });

(async () => {
  for (let n = 1; ; n += 1) {
    const result = await log.append({ timestamp: new Date().toISOString(), action: "test", n, padding: "x".repeat(150) });
    if (result.persisted) process.stdout.write(`P ${n}\n`);
  }
})();
