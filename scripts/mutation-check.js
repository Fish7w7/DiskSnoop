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
// engine: without the built engine its tests are skipped. scripts: the
// tests use the paths of build-engine.js.
const COPIED = ["src", "tests", "bench/lib", "package.json", "engine", "scripts"];

const MUTATIONS = [
  // Durable writes (src/main/durable-store.js)
  { id: "D1", what: "no fsync before replacing the file", file: "src/main/durable-store.js", find: "      await handle.sync();\n      await handle.close();\n      handle = null;\n", replace: "      await handle.close();\n      handle = null;\n", tests: ["tests/durable-store.test.js"] },
  { id: "D2", what: "write straight into the file instead of a temporary", file: "src/main/durable-store.js", find: '      handle = await fs.open(temporary, "wx");', replace: '      handle = await fs.open(filePath(name), "w");', tests: ["tests/durable-store.test.js"] },
  { id: "D3", what: "writes to one file are not serialized", file: "src/main/durable-store.js", find: "const run = previous.catch(() => {}).then(task);", replace: "const run = Promise.resolve().then(task);", tests: ["tests/durable-store.test.js"] },
  { id: "D4", what: "uncommitted quarantine temporaries may be deleted", file: "src/main/durable-store.js", find: 'if (target.toLowerCase() !== "quarantine.json" && targetUsable) {', replace: "if (targetUsable) {", tests: ["tests/durable-store.test.js"] },
  { id: "D5", what: "unreadable files are not copied to Recovery", file: "src/main/durable-store.js", find: "const copy = await preserveCorrupt(name, main.raw);", replace: 'const copy = "";', tests: ["tests/durable-store.test.js"] },
  { id: "D6", what: "temporaries of other programs are swept", file: "src/main/durable-store.js", find: "if (match && managedFiles.has(match[1].toLowerCase()) && !inFlight.has(entry.name.toLowerCase())) {", replace: "if (entry.name.endsWith(\".tmp\")) { const target = (match || [])[1] || \"settings.json\";", tests: ["tests/durable-store.test.js"], extra: [["report.push({ file: entry.name, ...(await classifyTemporary(entry.name, match[1], examined)) });", "report.push({ file: entry.name, ...(await classifyTemporary(entry.name, target, examined)) });"]] },
  { id: "D7", what: "a missing file is not rebuilt from its complete temporary", file: "src/main/durable-store.js", find: "    if (!current.exists) {\n      // The first write", replace: "    if (false) {\n      // The first write", tests: ["tests/durable-store.test.js"] },
  { id: "D8", what: "a temporary is promoted without checking its structure", file: "src/main/durable-store.js", find: "const structured = (structure[key] || (() => false))(temporary.value);", replace: "const structured = true;", tests: ["tests/durable-store.test.js"] },
  { id: "D9", what: "an older temporary replaces a rejected newer one", file: "src/main/durable-store.js", find: "if (!newest || !structured) {", replace: "if (!structured) {", tests: ["tests/durable-store.test.js"] },
  // How main.js uses it
  { id: "M1", what: "quarantine records replaced by their backup", file: "src/main/main.js", find: 'allowBackup: fileName !== "quarantine.json"', replace: "allowBackup: true", tests: ["tests/safety-integration.test.js"] },
  { id: "M2", what: "clearing the history keeps the backups", file: "src/main/main.js", find: 'await Promise.all(["history.json.bak", "scan-snapshots.json.bak"].map((name) => fs.rm(dataFile(name), { force: true })));', replace: "", tests: ["tests/safety-integration.test.js"] },
  // Audit log (src/main/audit-log.js)
  { id: "A1", what: "entry reported as persisted before the flush", file: "src/main/audit-log.js", find: "      await handle.datasync();\n", replace: "", tests: ["tests/audit-log.test.js"] },
  // A2 changes both the file removed and the loop: the loop alone is an
  // equivalent mutant (the oldest file is already gone, ENOENT is ignored).
  { id: "A2", what: "rotation keeps one file too many", file: "src/main/audit-log.js", find: "for (let index = maxFiles - 1; index >= 1; index -= 1) {", replace: "for (let index = maxFiles; index >= 1; index -= 1) {", tests: ["tests/audit-log.test.js"], extra: [["    await fs.rm(path.join(dir, fileName(maxFiles - 1)), { force: true });", "    await fs.rm(path.join(dir, fileName(maxFiles)), { force: true });"]] },
  { id: "A3", what: "incomplete last line is not closed", file: "src/main/audit-log.js", find: 'if (last[0] !== 0x0a) prefix = "\\n";', replace: "", tests: ["tests/audit-log.test.js"] },
  // Scanner: limited list of inaccessible paths
  { id: "S1", what: "no limit on the inaccessible path list", file: "src/scanner/scanner.js", find: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) return;", replace: "false) return;", tests: ["tests/scanner-skipped.test.js"] },
  { id: "S2", what: "total counts only the listed paths", file: "src/scanner/scanner.js", find: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) return;", replace: "state.skippedPaths.size >= MAX_SKIPPED_PATH_DETAILS) { state.skipped -= 1; return; }", tests: ["tests/scanner-skipped.test.js"] },
  // Protections from 1.14.1
  { id: "P1", what: "IPC accepts any sender", file: "src/main/ipc-guard.js", find: "if (!event || !contents || event.sender !== contents) return false;", replace: "if (!event) return false;", tests: ["tests/security-hardening.test.js"] },
  { id: "P2", what: "sensitive Windows paths not recognized", file: "src/main/quarantine-safety.js", find: "  return matchesProtectedSegment(normalized, SENSITIVE_WINDOWS_PATH_SEGMENTS)\n", replace: "  return false && matchesProtectedSegment(normalized, SENSITIVE_WINDOWS_PATH_SEGMENTS)\n", tests: ["tests/quarantine-safety.test.js", "tests/safety-integration.test.js"] },
  // F4: canonical states, migration and reconciliation of the quarantine
  { id: "Q1", what: "conflicts allowed to be restored", file: "src/shared/codes.js", find: "restore: Object.freeze([\"quarantined\"]),", replace: "restore: Object.freeze([\"quarantined\", \"conflict\"]),", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q2", what: "restore does not refuse conflicts by name", file: "src/main/main.js", find: "    if (record.state === codes.QUARANTINE_STATES.CONFLICT) throw new AppError(\"quarantine.conflict\");\n    if (!codes.allows(\"restore\"", replace: "    if (!codes.allows(\"restore\"", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q3", what: "disk evidence not checked before accepting an older version's change", file: "src/main/quarantine-records.js", find: "function verifyTransition(record, to, target, matchesIdentity) {\n", replace: "function verifyTransition(record, to, target, matchesIdentity) {\n  if (to) return true;\n", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q4", what: "a status changed outside 1.14.1's moves keeps the old, actionable state", file: "src/main/quarantine-records.js", find: "  return { record: markConflict(record, \"status-changed\", record.state) };", replace: "  return { record };", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q5", what: "no copy of the old records before the new format", file: "src/main/main.js", find: "if (current.exists && !current.corrupt && hasLegacyContent(current.value)) {", replace: "if (current.exists && !current.corrupt && false) {", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q6", what: "the new format is written even if the copy failed", file: "src/main/main.js", find: "      throw new AppError(\"records.legacyBackupFailed\", {}, { cause: error });", replace: "      void error;", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q7", what: "invalid entries lose their content", file: "src/main/quarantine-records.js", find: "invalidEntry: entry === undefined ? null : entry", replace: "invalidEntry: null", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q8", what: "unknown status read as in quarantine", file: "src/main/quarantine-records.js", find: "  return { record: markConflict(record, \"unknown-status\") };", replace: "  return { record: setState(record, \"quarantined\"), legacy: true };", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q9", what: "an item that came back is accepted without its identity", file: "src/main/main.js", find: "if (target.isSymbolicLink() || (record.quarantineIdentity && !matchesIdentity(target, record.quarantineIdentity))) {", replace: "if (false) {", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q10", what: "clean up removes conflicts", file: "src/shared/codes.js", find: "keepOnCleanup: Object.freeze([\"quarantined\", \"pending-move\", \"conflict\"])", replace: "keepOnCleanup: Object.freeze([\"quarantined\", \"pending-move\"])", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q11", what: "renderer falls back to an actionable state", file: "src/shared/codes.js", find: "return stateFromStatus(record?.status) || QUARANTINE_STATES.CONFLICT;", replace: "return stateFromStatus(record?.status) || QUARANTINE_STATES.QUARANTINED;", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q12", what: "the error code is shown instead of the text", file: "src/main/app-error.js", find: "error: localize(error.code, error.params, language) };", replace: "error: error.code };", tests: ["tests/quarantine-migration.test.js"] },
  { id: "Q13", what: "move failures lose their explanation in English", file: "src/shared/codes.js", find: "    \"cloud.syncedItem\": \"sync-protected\",\n", replace: "", tests: ["tests/candidate-batch-actions.test.js"] },

  { id: "N1", what: "a snapshot is listed without reading it back", file: "src/main/scan-store.js", find: "    const check = await readSnapshotFile(fileName, { id: entry.id, sha: digest }).catch((error) => error);\n    if (check instanceof Error) {", replace: "    const check = null;\n    if (check instanceof Error) {", tests: ["tests/scan-store.test.js"] },
  { id: "N2", what: "an interrupted clear adopts the cleared reports", file: "src/main/scan-store.js", find: "      if (removedNow.has(String(snapshot.entry.id))) {\n        // Removed", replace: "      if (false) {\n        // Removed", tests: ["tests/scan-store.test.js"] },
  { id: "N3", what: "reports older than the clear are imported again", file: "src/main/scan-store.js", find: "(register.clearedAt && time(date) <= clearedAt) || ", replace: "", tests: ["tests/scan-store.test.js"] },
  { id: "N4", what: "an unusable orphan is deleted instead of preserved", file: "src/main/scan-store.js", find: "        await moveToRecovery(name, `snapshot not in the index and unusable: ${snapshot.message}`);", replace: "        await fs.rm(path.join(dir, name));", tests: ["tests/scan-store.test.js"] },
  { id: "N5", what: "the scans folder is not checked for links", file: "src/main/scan-store.js", find: "    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new AppError(\"scans.unsafeFolder\");", replace: "", tests: ["tests/scan-store.test.js"], extra: [["    if (!sameText(real, path.join(realParent, \"scans\"))) throw new AppError(\"scans.unsafeFolder\");",""]] },
  { id: "N6", what: "the file name is taken from the id as it is", file: "src/main/scan-store.js", find: "  return `${SAFE_ID.test(text) ? text : `h.${sha256(text).slice(0, 40)}`}.json.gz`;", replace: "  return `${text}.json.gz`;", tests: ["tests/scan-store.test.js"] },
  { id: "N7", what: "retention drops the report the quarantine relies on", file: "src/main/scan-store.js", find: "if (kept.length < retention || keep.has(String(entry.id))) kept.push(entry);", replace: "if (kept.length < retention) kept.push(entry);", tests: ["tests/scan-store.test.js"] },
  { id: "N8", what: "no limit when decompressing", file: "src/main/scan-store.js", find: "json = await gunzip(raw, { maxOutputLength: limits.jsonBytes });", replace: "json = await gunzip(raw);", tests: ["tests/scan-store.test.js"] },
  { id: "N9", what: "a snapshot that differs from the index is accepted", file: "src/main/scan-store.js", find: "    if (sha && digest !== sha) throw fail(\"damaged\", `${fileName} does not match the index`);\n", replace: "", tests: ["tests/scan-store.test.js"] },
  { id: "N10", what: "any leftover temporary becomes the snapshot", file: "src/main/scan-store.js", find: "if (content && current instanceof Error && current.kind === \"missing\") {", replace: "if (current instanceof Error && current.kind === \"missing\") {", tests: ["tests/scan-store.test.js"] },
  { id: "N11", what: "snapshots the index lost are not adopted", file: "src/main/scan-store.js", find: "      next.entries.push(indexEntry(snapshot.entry, snapshot.sha256, snapshot.raw.length, \"adopted\"));\n", replace: "", tests: ["tests/scan-store.test.js"] },
  { id: "N12", what: "clearing the history leaves scans/ as it was", file: "src/main/main.js", find: "    await scanStore().clear();\n", replace: "", tests: ["tests/scan-store.test.js"] },
  { id: "N13", what: "new reports are also written in the old format", file: "src/main/main.js", find: "  return scanStore().save(result);\n}", replace: "  await updateRecordList(\"scan-snapshots.json\", (list) => [{ id: result.id, date: result.finishedAt, drive: result.drive?.letter || \"\", result }, ...list].slice(0, 20));\n  return scanStore().save(result);\n}", tests: ["tests/scan-store.test.js"] },
  { id: "N14", what: "the removal register is ignored when importing", file: "src/main/scan-store.js", find: "if (removedNow.has(String(item.id)) || (register.clearedAt", replace: "if (false || (register.clearedAt", tests: ["tests/scan-store.test.js"] },
  { id: "N15", what: "a lost register lets older reports back in", file: "src/main/scan-store.js", find: " || (register.lostAt && time(date) <= lostAt)) continue;", replace: ") continue;", tests: ["tests/scan-store.test.js"] },
  { id: "N16", what: "a report with an id conflict verifies quarantine items", file: "src/main/scan-store.js", find: "    if (verified && entry.conflict) {", replace: "    if (false) {", tests: ["tests/scan-store.test.js"] },
  { id: "N17", what: "retention not recorded before the index drops reports", file: "src/main/scan-store.js", find: "      if (dropped.length) await recordRemoved(dropped, \"retention\");\n      await writeIndex({ ...index, entries: kept });", replace: "      await writeIndex({ ...index, entries: kept });", tests: ["tests/scan-store.test.js"] },
  { id: "H1", what: "rounded Number ids taken as exact", file: "src/scanner/hardlinks.js", find: "  return Number.isSafeInteger(value) && value > 0;", replace: "  return Number.isInteger(value) && value > 0;", tests: ["tests/hardlinks.test.js"] },
  { id: "H2", what: "first link found keeps the bytes (enumeration order)", file: "src/scanner/hardlinks.js", find: "    if (compareLinks(link, known) < 0) {", replace: "    if (false) {", tests: ["tests/hardlinks.test.js"] },
  { id: "H3", what: "a file changed during the scan is deduplicated", file: "src/scanner/hardlinks.js", find: "    if (known.size !== size) {", replace: "    if (false) {", tests: ["tests/hardlinks.test.js"] },
  { id: "H4", what: "unreliable volumes are deduplicated", file: "src/scanner/hardlinks.js", find: "    if (!reliable) {", replace: "    if (false) {", tests: ["tests/hardlinks.test.js"] },
  { id: "H5", what: "BigInt stat not checked against the first lstat", file: "src/scanner/hardlinks.js", find: "  if (Number(bigStat.size) !== stat.size || Number(bigStat.nlink) !== stat.nlink) return null;\n", replace: "", tests: ["tests/hardlinks.test.js"] },
  { id: "H6", what: "any file system counts as reliable", file: "src/scanner/hardlinks.js", find: "return String(fileSystem || \"\").trim().toUpperCase() === \"NTFS\";", replace: "return true;", tests: ["tests/hardlinks.test.js"] },
  { id: "H7", what: "scanner does not look up hard links", file: "src/scanner/scanner.js", find: "    if (stat.nlink > 1) counted = await trackHardLink(dirPath, (dirKey ||= candidateSpace.pathKey(dirPath)), entry, stat);\n", replace: "", tests: ["tests/hardlinks.test.js"] },
  { id: "H8", what: "unique bytes reported as the logical size", file: "src/scanner/scanner.js", find: "      uniqueBytes: state.mappedBytes - state.hardLinks.ledger.excludedBytes,", replace: "      uniqueBytes: state.mappedBytes,", tests: ["tests/hardlinks.test.js"] },
  { id: "H9", what: "folders keep no unique size", file: "src/scanner/scanner.js", find: "  state.largeFolders.forEach(withUniqueSize);\n", replace: "", tests: ["tests/hardlinks.test.js"] },
  { id: "H10", what: "reports without measurementVersion are read as version 2", file: "src/shared/codes.js", find: "    if (measurementVersion(result) < 2) return null;\n", replace: "", tests: ["tests/hardlinks.test.js"] },
  { id: "H11", what: "partial unique bytes compared", file: "src/shared/codes.js", find: "      uniqueComparable: Boolean(a && b && a.uniqueBytesStatus === \"exact\" && b.uniqueBytesStatus === \"exact\")", replace: "      uniqueComparable: Boolean(a && b && a.identityReliable && b.identityReliable)", tests: ["tests/hardlinks.test.js"] },
  { id: "H12", what: "mappedBytes no longer logical", file: "src/scanner/scanner.js", find: "    mappedBytes: state.mappedBytes,\n    // Since 1.15 (F6).", replace: "    mappedBytes: state.mappedBytes - state.hardLinks.ledger.excludedBytes,\n    // Since 1.15 (F6).", tests: ["tests/hardlinks.test.js"] },
  { id: "H13", what: "the scanner never reads BigInt ids", file: "src/scanner/scanner.js", find: "  if (state.hardLinks.reliable && needsBigIntStat(stat)) {", replace: "  if (false) {", tests: ["tests/hardlinks.test.js"] },
  { id: "H14", what: "path separator sorted before other characters", file: "src/scanner/hardlinks.js", find: "index === dir.length ? 92 :", replace: "index === dir.length ? 0 :", tests: ["tests/hardlinks.test.js"] },
  { id: "H15", what: "no tie-break between paths with the same key", file: "src/scanner/hardlinks.js", find: "\n    || compareJoinedKeys(a.dir, a.name, b.dir, b.name);", replace: "; // no tie-break", tests: ["tests/hardlinks.test.js"] },
  { id: "H16", what: "debits merged for folders with the same key", file: "src/scanner/hardlinks.js", find: "const normalized = path.win32.normalize(String(value || \"\"));", replace: "const normalized = path.win32.normalize(String(value || \"\")).toLowerCase();", tests: ["tests/hardlinks.test.js"] },
  { id: "H17", what: "partial identification shown as exact (counters ignored)", file: "src/shared/codes.js", find: "    if (status === \"exact\" && (", replace: "    if (false && (", tests: ["tests/hardlinks.test.js"] },
  { id: "I1", what: "translate=\"no\" not honoured by the translator", file: "src/renderer/i18n.js", find: "      if (root.nodeType === 1 && isProtected(root)) return counts;", replace: "", extra: [["        if (outside(node.parentElement)) texts.push(node);", "        texts.push(node);"]], tests: ["tests/i18n-data.test.js"] },
  { id: "I2", what: "message params inserted without escaping or marking", file: "src/renderer/i18n.js", find: "(part.param ? dataHtml(part.value) : escapeHtml(part.text))", replace: "(part.param ? part.value : escapeHtml(part.text))", tests: ["tests/i18n-data.test.js"] },
  { id: "I3", what: "message template text not escaped", file: "src/renderer/i18n.js", find: "(part.param ? dataHtml(part.value) : escapeHtml(part.text))", replace: "(part.param ? dataHtml(part.value) : part.text)", tests: ["tests/i18n-data.test.js"] },
  { id: "I4", what: "quotes not escaped in data", file: "src/renderer/i18n.js", find: "      .replaceAll('\"', \"&quot;\")\n      .replaceAll(\"'\", \"&#039;\");\n  }\n\n  function dataHtml", replace: "      .replaceAll(\"'\", \"&#039;\");\n  }\n\n  function dataHtml", tests: ["tests/i18n-data.test.js"] },
  { id: "I5", what: "a template shows a file name without the data mark", file: "src/renderer/renderer.js", find: "<span class=\"folder-icon\">${icon(\"file\")}</span><span ${KEEP}>${escapeHtml(item.name)}</span></td>", replace: "<span class=\"folder-icon\">${icon(\"file\")}</span><span>${escapeHtml(item.name)}</span></td>", tests: ["tests/i18n-data.test.js"] },
  { id: "I6", what: "a key missing in en-US", file: "src/renderer/i18n/en-US.json", find: "    \"settings.auditLogLine\": \"Audit log: {path}\",\n", replace: "", tests: ["tests/i18n-data.test.js"] },
  { id: "I7", what: "a parameter renamed in one language", file: "src/renderer/i18n/en-US.json", find: "\"Quarantine created at {path}.\"", replace: "\"Quarantine created at {folder}.\"", tests: ["tests/i18n-data.test.js"] },
  { id: "I8", what: "titles of marked elements translated", file: "src/renderer/i18n.js", find: "        if (!outside(element)) continue;\n", replace: "", tests: ["tests/i18n-data.test.js"] },
  { id: "H18", what: "scanner reports every unique total as exact", file: "src/scanner/hardlinks.js", find: "    return totals.identityUnavailable || totals.identityChanged ? \"partial\" : \"exact\";", replace: "    return \"exact\";", tests: ["tests/hardlinks.test.js"] },
  { id: "L1", what: "lit-html regions translated by the rendered-text translator", file: "src/renderer/i18n.js", find: "    return element.getAttribute?.(\"translate\") === \"no\" || element.hasAttribute?.(MANAGED_ATTRIBUTE) === true;", replace: "    return element.getAttribute?.(\"translate\") === \"no\";", tests: ["tests/i18n-data.test.js"], extra: [["  const PROTECTED_SELECTOR = '[translate=\"no\"], [data-i18n-managed]';","  const PROTECTED_SELECTOR = '[translate=\"no\"]';"]] },
  { id: "L2", what: "data in tab messages bound without the data mark", file: "src/renderer/tabs/shared.js", find: "(part.param ? html`<bdi translate=\"no\">${part.value}</bdi>` : part.text)", replace: "(part.param ? part.value : part.text)", tests: ["tests/tabs.test.js"] },
  { id: "L3", what: "history cards keyed by position", file: "src/renderer/tabs/history-data.js", find: "    const key = id && !seen.has(id) ? id : `${id}#${index}`;", replace: "    const key = String(index);", tests: ["tests/tabs.test.js"] },
  { id: "L4", what: "tab root without the i18n marker", file: "src/renderer/tabs/index.js", find: "  root.setAttribute(window.diskSnoopI18n.MANAGED_ATTRIBUTE, id);\n", replace: "", tests: ["tests/tabs.test.js"] },
  // 1.16: native engine
  { id: "E1", what: "the native engine starts without checking its hash", file: "src/scanner/engines/engine-binary.js", find: "  if (crypto.createHash(\"sha256\").update(content).digest(\"hex\") !== manifest.sha256) throw new EngineError(\"ENGINE_INTEGRITY\");\n", replace: "", tests: ["tests/engine.test.js"] },
  { id: "E2", what: "partial native results are kept by the fallback", file: "src/scanner/scanner.js", find: "  state = createState();\n  state.candidateRunId", replace: "  state.candidateRunId", tests: ["tests/engine.test.js"] },
  { id: "E3", what: "an engine failure fails the scan", file: "src/scanner/scanner.js", find: "if (!(error instanceof EngineError) || cancelled) throw error;", replace: "throw error;", tests: ["tests/engine.test.js"] },
  { id: "E4", what: "cloud-only files are not protected", file: "src/scanner/scanner.js", find: "      : stat.cloud ? \"cloudSync\"\n", replace: "", tests: ["tests/engine.test.js"] },
  { id: "E5", what: "allocated bytes counted once per link", file: "src/scanner/scanner.js", find: " && counted !== \"deduplicated\"", replace: "", tests: ["tests/engine.test.js"] }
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

function testCopy(dir, tests) {
  return spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-timeout=120000", ...tests], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 600000, maxBuffer: 256 * 1024 * 1024 });
}

// The same tests on an unchanged copy must pass first: otherwise a mutation
// would count as caught because of the copy, not because of a test.
function checkBaseline(selected) {
  const dir = path.join(WORK, "baseline");
  fs.rmSync(dir, { recursive: true, force: true });
  for (const item of COPIED) copy(item, dir);
  const tests = [...new Set(selected.flatMap((mutation) => mutation.tests))];
  const result = testCopy(dir, tests);
  fs.rmSync(dir, { recursive: true, force: true });
  if (result.status !== 0) {
    console.error(`The tests fail without any mutation in the copy; fix that first.\n${result.stdout.split("\n").filter((line) => /^not ok|^# fail|Error/.test(line)).slice(0, 20).join("\n")}`);
    process.exit(1);
  }
}

function run(mutation) {
  const dir = path.join(WORK, mutation.id);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const item of COPIED) copy(item, dir);
  const target = path.join(dir, mutation.file);
  let text = fs.readFileSync(target, "utf8");
  text = applyEdit(text, mutation.find, mutation.replace, mutation.id);
  for (const [find, replace] of mutation.extra || []) text = applyEdit(text, find, replace, mutation.id);
  fs.writeFileSync(target, text);
  const result = testCopy(dir, mutation.tests);
  fs.rmSync(dir, { recursive: true, force: true });
  // A run that had to be stopped is reported apart: the mutation was not
  // caught by a failing test, the tests hung.
  if (result.error?.code === "ETIMEDOUT" || result.signal) return { outcome: "timeout" };
  if (result.status === 0) return { outcome: "survived" };
  // The first test that failed, as evidence that a test caught it.
  const failed = (result.stdout || "").split(/\r?\n/).map((line) => line.match(/^\s*not ok \d+ - (.+)$/)?.[1]).filter(Boolean);
  return { outcome: "killed", by: failed.find((name) => !/\.test\.js$/.test(name)) || failed[0] || "" };
}

function main(ids) {
  const selected = ids.length ? MUTATIONS.filter((item) => ids.includes(item.id)) : MUTATIONS;
  checkBaseline(selected);
  let survived = 0;
  for (const mutation of selected) {
    const started = Date.now();
    const { outcome, by } = run(mutation);
    if (outcome !== "killed") survived += 1;
    console.log(`${{ killed: "killed  ", survived: "SURVIVED", timeout: "TIMEOUT " }[outcome]} ${mutation.id} ${mutation.what} (${((Date.now() - started) / 1000).toFixed(1)} s)${by ? `\n         by: ${by}` : ""}`);
  }
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(`${selected.length - survived}/${selected.length} mutations caught by the tests.`);
  if (survived) process.exitCode = 1;
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { MUTATIONS };
