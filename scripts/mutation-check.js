"use strict";

// Mutation check of critical protections: each mutation breaks one
// protection in a copy of the code (tmp/mutation/<id>), and the listed tests
// must fail against it. A mutation the tests do not catch ("survived") means
// the protection is not really covered. The working tree is never modified.
//
//   node scripts/mutation-check.js            all mutations
//   node scripts/mutation-check.js D1 A2      only these

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const WORK = path.join(ROOT, "tmp", "mutation");

const MUTATIONS = [
  // Durable writes (src/main/durable-store.js)
  { id: "D1", what: "no fsync before replacing the file", file: "src/main/durable-store.js", find: "      await handle.sync();\n", replace: "", tests: ["tests/durable-store.test.js"] },
  { id: "D2", what: "write straight into the file instead of a temporary", file: "src/main/durable-store.js", find: 'handle = await fs.open(temporary, "wx");', replace: 'handle = await fs.open(filePath(name), "w");', tests: ["tests/durable-store.test.js"] },
  { id: "D3", what: "writes to one file are not serialized", file: "src/main/durable-store.js", find: "const run = previous.catch(() => {}).then(task);", replace: "const run = Promise.resolve().then(task);", tests: ["tests/durable-store.test.js"] },
  { id: "D4", what: "uncommitted quarantine temporaries may be deleted", file: "src/main/durable-store.js", find: 'if (target.toLowerCase() !== "quarantine.json" && targetUsable) {', replace: "if (targetUsable) {", tests: ["tests/durable-store.test.js"] },
  { id: "D5", what: "unreadable files are not copied to Recovery", file: "src/main/durable-store.js", find: "const copy = await preserveCorrupt(name, main.raw);", replace: 'const copy = "";', tests: ["tests/durable-store.test.js"] },
  { id: "D6", what: "temporaries of other programs are swept", file: "src/main/durable-store.js", find: "if (match && MANAGED_FILES.includes(match[1].toLowerCase()) && !inFlight.has(entry.name.toLowerCase())) {", replace: "if (entry.name.endsWith(\".tmp\")) { const target = (match || [])[1] || \"settings.json\";", tests: ["tests/durable-store.test.js"], extra: [["report.push({ file: entry.name, ...(await classifyTemporary(entry.name, match[1])) });", "report.push({ file: entry.name, ...(await classifyTemporary(entry.name, target)) });"]] },
  { id: "D7", what: "a missing file is not rebuilt from its complete temporary", file: "src/main/durable-store.js", find: "    if (!current.exists) {\n      // The first write", replace: "    if (false) {\n      // The first write", tests: ["tests/durable-store.test.js"] },
  { id: "D8", what: "a temporary is promoted without checking its structure", file: "src/main/durable-store.js", find: "const structured = (STRUCTURE[key] || (() => false))(temporary.value);", replace: "const structured = true;", tests: ["tests/durable-store.test.js"] },
  { id: "D9", what: "an older temporary replaces a rejected newer one", file: "src/main/durable-store.js", find: "if (!newest || !structured) {", replace: "if (!structured) {", tests: ["tests/durable-store.test.js"] },
  // How main.js uses it
  { id: "M1", what: "quarantine records replaced by their backup", file: "src/main/main.js", find: 'allowBackup: fileName !== "quarantine.json"', replace: "allowBackup: true", tests: ["tests/safety-integration.test.js"] },
  { id: "M2", what: "clearing the history keeps the backups", file: "src/main/main.js", find: 'await Promise.all(["history.json.bak", "scan-snapshots.json.bak"].map((name) => fs.rm(dataFile(name), { force: true })));', replace: "", tests: ["tests/safety-integration.test.js"] },
  // Audit log (src/main/audit-log.js)
  { id: "A1", what: "entry reported as persisted before the flush", file: "src/main/audit-log.js", find: "      await handle.datasync();\n", replace: "", tests: ["tests/audit-log.test.js"] },
  { id: "A2", what: "rotation keeps one file too many", file: "src/main/audit-log.js", find: "for (let index = maxFiles - 1; index >= 1; index -= 1) {", replace: "for (let index = maxFiles; index >= 1; index -= 1) {", tests: ["tests/audit-log.test.js"] },
  { id: "A3", what: "incomplete last line is not closed", file: "src/main/audit-log.js", find: 'if (last[0] !== 0x0a) prefix = "\\n";', replace: "", tests: ["tests/audit-log.test.js"] },
  // Scanner: limited list of inaccessible paths
  { id: "S1", what: "no limit on the inaccessible path list", file: "src/scanner/scanner.js", find: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) return;", replace: "false) return;", tests: ["tests/scanner-skipped.test.js"] },
  { id: "S2", what: "total counts only the listed paths", file: "src/scanner/scanner.js", find: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) return;", replace: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) { state.skipped -= 1; return; }", tests: ["tests/scanner-skipped.test.js"] },
  // Protections from 1.14.1
  { id: "P1", what: "IPC accepts any sender", file: "src/main/ipc-guard.js", find: "if (!event || !contents || event.sender !== contents) return false;", replace: "if (!event) return false;", tests: ["tests/security-hardening.test.js"] },
  { id: "P2", what: "sensitive Windows paths not recognized", file: "src/main/quarantine-safety.js", find: "  return matchesProtectedSegment(normalized, SENSITIVE_WINDOWS_PATH_SEGMENTS)\n", replace: "  return false && matchesProtectedSegment(normalized, SENSITIVE_WINDOWS_PATH_SEGMENTS)\n", tests: ["tests/quarantine-safety.test.js", "tests/safety-integration.test.js"] }
];

function copy(from, to) {
  fs.cpSync(path.join(ROOT, from), path.join(to, from), { recursive: true, filter: (source) => !source.includes(`${path.sep}out${path.sep}`) });
}

function applyEdit(text, find, replace, label) {
  for (const variant of [find, find.replace(/\n/g, "\r\n")]) {
    const count = text.split(variant).length - 1;
    if (count === 1) return text.replace(variant, () => replace.replace(/\n/g, variant === find ? "\n" : "\r\n"));
    if (count > 1) throw new Error(`${label}: text found ${count} times`);
  }
  throw new Error(`${label}: text not found (update the mutation list)`);
}

function run(mutation) {
  const dir = path.join(WORK, mutation.id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const item of ["src", "tests", "bench/lib", "package.json"]) copy(item, dir);
  const target = path.join(dir, mutation.file);
  let text = fs.readFileSync(target, "utf8");
  text = applyEdit(text, mutation.find, mutation.replace, mutation.id);
  for (const [find, replace] of mutation.extra || []) text = applyEdit(text, find, replace, mutation.id);
  fs.writeFileSync(target, text);
  const result = spawnSync(process.execPath, ["--test", "--test-timeout=120000", ...mutation.tests], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 600000 });
  fs.rmSync(dir, { recursive: true, force: true });
  // A run that had to be stopped is reported apart: the mutation was not
  // caught by a failing test, the tests hung.
  if (result.error?.code === "ETIMEDOUT" || result.signal) return "timeout";
  return result.status !== 0 ? "killed" : "survived";
}

function main(ids) {
  const selected = ids.length ? MUTATIONS.filter((item) => ids.includes(item.id)) : MUTATIONS;
  let survived = 0;
  for (const mutation of selected) {
    const started = Date.now();
    const outcome = run(mutation);
    if (outcome !== "killed") survived += 1;
    console.log(`${{ killed: "killed  ", survived: "SURVIVED", timeout: "TIMEOUT " }[outcome]} ${mutation.id} ${mutation.what} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  }
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(`${selected.length - survived}/${selected.length} mutations caught by the tests.`);
  if (survived) process.exitCode = 1;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { MUTATIONS };
