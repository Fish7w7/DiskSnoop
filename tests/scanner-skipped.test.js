const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const scannerPath = path.join(__dirname, "..", "src", "scanner", "scanner.js");
const scannerSource = fs.readFileSync(scannerPath, "utf8");
const { skippedReason } = require(scannerPath);

test("scanner preserva código de erro dos caminhos sem acesso", () => {
  assert.equal(skippedReason({ code: "EACCES", message: "denied" }), "EACCES");
  assert.equal(skippedReason({ message: "access denied" }), "access denied");
  assert.equal(skippedReason(null), "UNKNOWN");
});

test("resultado final inclui caminhos sem acesso individualmente", () => {
  assert.match(scannerSource, /skippedPaths:\s*new Map\(\)/);
  assert.match(scannerSource, /recordSkippedPath\(dirPath, error\)/);
  assert.match(scannerSource, /recordSkippedPath\(fullPath, error\)/);
  assert.match(scannerSource, /skippedPaths:\s*\[\.\.\.state\.skippedPaths\.values\(\)\]/);
});

test("scan real com mais de 500 caminhos sem acesso: total exato, lista limitada e classificação intacta", async (t) => {
  const { execFileSync } = require("node:child_process");
  const { runScanner } = require("../bench/lib/scanner-run");
  const { MAX_SKIPPED_PATH_DETAILS } = require(scannerPath);
  const root = fs.mkdtempSync(path.join(__dirname, "..", "tmp", "skipped-"));
  const denied = path.join(root, "Denied");
  const user = process.env.USERNAME;
  t.after(() => {
    // Remove the deny entries first, or the folders cannot be deleted.
    try {
      execFileSync("icacls", [path.join(denied, "*"), "/remove:d", user, "/q"], { stdio: "ignore" });
    } catch {
      // Nothing to remove: the folders were never denied.
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const count = MAX_SKIPPED_PATH_DETAILS + 120;
  for (let index = 0; index < count; index += 1) {
    fs.mkdirSync(path.join(denied, `d${String(index).padStart(4, "0")}`), { recursive: true });
  }
  const old = Date.UTC(2024, 0, 1) / 1000;
  fs.mkdirSync(path.join(root, "Temp"));
  fs.writeFileSync(path.join(root, "Temp", "old.tmp"), Buffer.alloc(12 * 1024 * 1024, 1));
  fs.utimesSync(path.join(root, "Temp", "old.tmp"), old, old);
  fs.writeFileSync(path.join(root, "readme.txt"), "ok");
  // Deny "list folder" on each folder, as Windows does for protected folders.
  execFileSync("icacls", [path.join(denied, "*"), "/deny", `${user}:(RD)`, "/q"], { stdio: "ignore" });

  const { result } = await runScanner({ scannerPath: path.join(__dirname, "..", "src", "scanner", "scanner.js"), root, keepResult: true });
  assert.equal(result.skipped, count, "exact total");
  assert.equal(result.skippedPaths.length, MAX_SKIPPED_PATH_DETAILS, "limited list");
  assert.ok(result.skippedPaths.every((item) => item.path.startsWith(denied) && item.reason));
  assert.equal(result.files, 2, "accessible files are still counted");
  assert.ok(result.candidates.some((item) => item.path === path.join(root, "Temp", "old.tmp")), "classification unchanged");
});
