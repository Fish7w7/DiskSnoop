const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createAuditLog, fileName, MAX_BYTES, MAX_FILES, MAX_ENTRY_BYTES } = require("../src/main/audit-log");
const { startNode, kill } = require("./helpers/process");

const ROOT = path.join(__dirname, "..", "tmp");

function tempDir(t) {
  fs.mkdirSync(ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, "audit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// All lines of all log files, oldest file first.
function readAll(dir) {
  const lines = [];
  for (let index = MAX_FILES - 1; index >= 0; index -= 1) {
    const file = path.join(dir, fileName(index));
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (line) lines.push({ file: fileName(index), line });
    }
  }
  return lines;
}

const entry = (n) => ({ timestamp: new Date().toISOString(), action: "test", n, padding: "x".repeat(150) });

test("política aprovada: 5 MB por arquivo, até 5 arquivos incluindo o ativo", () => {
  assert.equal(MAX_BYTES, 5 * 1024 * 1024);
  assert.equal(MAX_FILES, 5);
});

test("rotação mantém no máximo 5 arquivos, cada um dentro do limite, e descarta só os mais antigos", async (t) => {
  const dir = tempDir(t);
  const log = createAuditLog({ dir, maxBytes: 2000 });
  for (let n = 1; n <= 200; n += 1) assert.deepEqual(await log.append(entry(n)), { persisted: true });
  const files = fs.readdirSync(dir).filter((name) => name.startsWith("audit-log"));
  assert.deepEqual(files.sort(), ["audit-log.1.jsonl", "audit-log.2.jsonl", "audit-log.3.jsonl", "audit-log.4.jsonl", "audit-log.jsonl"]);
  for (const name of files) assert.ok(fs.statSync(path.join(dir, name)).size <= 2000, name);
  const numbers = readAll(dir).map(({ line }) => JSON.parse(line).n);
  // Contiguous and in order, ending with the newest entry.
  assert.equal(numbers.at(-1), 200);
  assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, index) => 201 - numbers.length + index));
});

test("gravações concorrentes são serializadas, completas e na ordem das chamadas", async (t) => {
  const dir = tempDir(t);
  const log = createAuditLog({ dir });
  const results = await Promise.all(Array.from({ length: 300 }, (_, index) => log.append(entry(index))));
  assert.ok(results.every((result) => result.persisted));
  assert.equal(log.pendingCount(), 0);
  const numbers = readAll(dir).map(({ line }) => JSON.parse(line).n);
  assert.deepEqual(numbers, Array.from({ length: 300 }, (_, index) => index));
});

test("pendente × gravada: a promessa só resolve depois do flush, e a contagem de pendentes acompanha", async (t) => {
  const dir = tempDir(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slowFs = {
    ...fsp,
    async open(file, flags) {
      const handle = await fsp.open(file, flags);
      if (flags !== "a") return handle;
      return { write: (...args) => handle.write(...args), datasync: async () => { await gate; return handle.datasync(); }, close: () => handle.close() };
    }
  };
  const log = createAuditLog({ dir, fs: slowFs });
  let settled = false;
  const first = log.append(entry(1)).then((result) => { settled = true; return result; });
  log.append(entry(2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(settled, false, "not reported as persisted before the flush");
  assert.equal(log.pendingCount(), 2);
  release();
  assert.deepEqual(await first, { persisted: true });
  await log.flush();
  assert.equal(log.pendingCount(), 0);
});

test("encerramento real durante as gravações: tudo o que foi confirmado está no log e a linha seguinte começa limpa", async (t) => {
  const dir = tempDir(t);
  for (let round = 0; round < 5; round += 1) {
    const child = startNode("audit-child.js", [dir, String(MAX_BYTES)], null);
    await new Promise((resolve) => setTimeout(resolve, 150 + Math.floor(Math.random() * 200)));
    await kill(child);
    const confirmed = child.lines.filter((line) => line.startsWith("P ")).map((line) => Number(line.slice(2)));
    const parsed = readAll(dir).map(({ line }) => { try { return JSON.parse(line); } catch { return null; } });
    const present = new Set(parsed.filter(Boolean).map((item) => `${item.n}`));
    // Every confirmed entry of this round is present (persisted means flushed).
    // slice(-0) would be the whole log: a child killed before its first
    // confirmed entry (slow start under load) has none of its own.
    const roundEntries = confirmed.length ? parsed.filter(Boolean).slice(-confirmed.length) : [];
    assert.ok(confirmed.every((n) => present.has(`${n}`)), `round ${round}`);
    assert.ok(roundEntries.length === confirmed.length);
    // At most the entry being written when killed is incomplete.
    assert.ok(parsed.filter((item) => item === null).length <= round + 1);
  }
  // A new session appends on a new line after any incomplete one.
  const log = createAuditLog({ dir });
  await log.append({ timestamp: "t", action: "after-crash" });
  const last = readAll(dir).at(-1).line;
  assert.deepEqual(JSON.parse(last), { timestamp: "t", action: "after-crash" });
});

test("encerramento real no meio da rotação: nenhuma entrada recente se perde nem se duplica", async (t) => {
  const dir = tempDir(t);
  const child = startNode("audit-child.js", [dir, "3000", "freeze"], /^FROZEN /);
  await child.matched;
  await kill(child);
  const confirmed = child.lines.filter((line) => line.startsWith("P ")).map((line) => Number(line.slice(2)));
  // Continue in a new session: rotation resumes and completes.
  const log = createAuditLog({ dir, maxBytes: 3000 });
  // 40 entries (about 7.6 KB) fit in the 5 x 3000-byte budget with room for
  // the last entries of the killed session.
  for (let n = 10000; n < 10040; n += 1) await log.append(entry(n));
  const lines = readAll(dir);
  const numbers = lines.map(({ line }) => JSON.parse(line).n);
  assert.equal(new Set(numbers).size, numbers.length, "no duplicated entry");
  assert.ok(fs.readdirSync(dir).filter((name) => name.startsWith("audit-log")).length <= MAX_FILES);
  // The newest entries of both sessions are present and in order.
  assert.deepEqual(numbers.slice(-40), Array.from({ length: 40 }, (_, index) => 10000 + index));
  assert.ok(confirmed.length > 0);
  // The last entries confirmed before the kill are still there, in order.
  const lastConfirmed = confirmed.slice(-10);
  assert.deepEqual(numbers.slice(-50, -40), lastConfirmed);
});

test("arquivo do log bloqueado: a rotação é adiada sem perder entradas e retomada depois", async (t) => {
  const dir = tempDir(t);
  let locked = true;
  const lockedFs = {
    ...fsp,
    async rename(from, to) {
      if (locked) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return fsp.rename(from, to);
    }
  };
  const log = createAuditLog({ dir, fs: lockedFs, maxBytes: 1000, renameDelays: [1] });
  const results = [];
  for (let n = 1; n <= 12; n += 1) results.push(await log.append(entry(n)));
  assert.ok(results.every((result) => result.persisted));
  assert.ok(results.some((result) => result.rotationError));
  assert.ok(fs.statSync(path.join(dir, fileName(0))).size > 1000, "the active file passes the limit while locked");
  locked = false;
  await log.append(entry(13));
  assert.ok(fs.existsSync(path.join(dir, fileName(1))), "rotation happened once unlocked");
  assert.deepEqual(readAll(dir).map(({ line }) => JSON.parse(line).n), Array.from({ length: 13 }, (_, index) => index + 1));
});

test("falha de gravação é informada como não persistida e não trava as seguintes", async (t) => {
  const dir = tempDir(t);
  let fail = true;
  const failingFs = {
    ...fsp,
    async open(file, flags) {
      if (fail && flags === "a") throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      return fsp.open(file, flags);
    }
  };
  const log = createAuditLog({ dir, fs: failingFs });
  const failed = await log.append(entry(1));
  assert.equal(failed.persisted, false);
  assert.match(failed.error, /ENOSPC/);
  fail = false;
  assert.deepEqual(await log.append(entry(2)), { persisted: true });
  assert.deepEqual(readAll(dir).map(({ line }) => JSON.parse(line).n), [2]);
});

test("uma entrada enorme é encurtada e continua sendo uma linha JSON válida", async (t) => {
  const dir = tempDir(t);
  const log = createAuditLog({ dir });
  await log.append({ timestamp: "t", action: "big", error: "e".repeat(500000) });
  const [line] = readAll(dir);
  assert.ok(Buffer.byteLength(line.line) < MAX_ENTRY_BYTES);
  const parsed = JSON.parse(line.line);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.action, "big");
});

test("uma linha incompleta deixada por uma queda não contamina a entrada seguinte", async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, fileName(0)), '{"timestamp":"a","action":"ok"}\n{"timestamp":"b","act');
  const log = createAuditLog({ dir });
  await log.append({ timestamp: "c", action: "next" });
  const lines = fs.readFileSync(path.join(dir, fileName(0)), "utf8").split("\n").filter(Boolean);
  assert.equal(lines.length, 3);
  assert.deepEqual(JSON.parse(lines[0]), { timestamp: "a", action: "ok" });
  assert.throws(() => JSON.parse(lines[1]));
  assert.deepEqual(JSON.parse(lines[2]), { timestamp: "c", action: "next" });
});
