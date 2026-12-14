"use strict";

// Syntax check of every JavaScript file the app ships or the release uses
// (node --check). Replaces the hand-written list in package.json, so new
// files are covered automatically. ES module files (the renderer bundle
// entry) are checked as modules.

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const ROOTS = ["src", "scripts", "bench"];
const SKIP = [path.join("src", "renderer", "dist")];

function listFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(ROOT, full);
    if (SKIP.some((skip) => relative === skip || relative.startsWith(`${skip}${path.sep}`))) continue;
    if (entry.isDirectory()) {
      if (relative === path.join("bench", "out")) continue;
      files.push(...listFiles(full));
    } else if (entry.name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files;
}

let failures = 0;
const files = ROOTS.flatMap((dir) => listFiles(path.join(ROOT, dir)));
for (const file of files) {
  const source = fs.readFileSync(file, "utf8");
  const isModule = /^\s*(?:import|export)\s/m.test(source);
  try {
    if (isModule) {
      execFileSync(process.execPath, ["--input-type=module", "--check"], { input: source, stdio: ["pipe", "ignore", "pipe"] });
    } else {
      execFileSync(process.execPath, ["--check", file], { stdio: ["ignore", "ignore", "pipe"] });
    }
  } catch (error) {
    failures += 1;
    console.error(`${path.relative(ROOT, file)}\n${String(error.stderr || error.message).trim()}\n`);
  }
}
if (failures) {
  console.error(`${failures} of ${files.length} files failed the syntax check.`);
  process.exit(1);
}
console.log(`Syntax OK: ${files.length} files.`);
