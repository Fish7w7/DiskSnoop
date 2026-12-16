const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createDurableStore } = require("../src/main/durable-store");
const { startNode, kill, lockFile } = require("./helpers/process");

const ROOT = path.join(__dirname, "..", "tmp");

function tempDir(t, prefix = "durable-") {
  fs.mkdirSync(ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const read = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
const temporaries = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith(".tmp"));

test("grava no formato da 1.14.1, guarda a versão anterior e não deixa temporários", async (t) => {
  const dir = tempDir(t);
  const store = createDurableStore({ dir });
  await store.writeJson("history.json", [{ id: 1 }]);
  await store.writeJson("history.json", [{ id: 2 }, { id: 1 }]);
  // Same bytes as 1.14.1 wrote (JSON.stringify with 2 spaces).
  assert.equal(fs.readFileSync(path.join(dir, "history.json"), "utf8"), JSON.stringify([{ id: 2 }, { id: 1 }], null, 2));
  assert.deepEqual(read(dir, "history.json.bak"), [{ id: 1 }]);
  assert.deepEqual(temporaries(dir), []);
});

test("as etapas acontecem na ordem: temporário, fsync, backup e só então a troca", async (t) => {
  const dir = tempDir(t);
  const steps = [];
  const spyFs = {
    ...fsp,
    async open(file, flags) {
      const handle = await fsp.open(file, flags);
      return {
        writeFile: async (...args) => { steps.push("write"); return handle.writeFile(...args); },
        sync: async () => { steps.push("sync"); return handle.sync(); },
        close: async () => { steps.push("close"); return handle.close(); }
      };
    },
    async link(...args) { steps.push("backup"); return fsp.link(...args); },
    async rename(from, to) { steps.push(`rename:${path.basename(to)}`); return fsp.rename(from, to); }
  };
  const store = createDurableStore({ dir, fs: spyFs });
  await store.writeJson("settings.json", { a: 1 });
  await store.writeJson("settings.json", { a: 2 });
  assert.deepEqual(steps.slice(-5), ["write", "sync", "close", "backup", "rename:settings.json"]);
});

test("encerramento real do processo em cada etapa da gravação nunca corrompe o arquivo", async (t) => {
  const steps = ["afterTempWrite", "afterTempSync", "afterBackup", "afterRename"];
  for (const step of steps) {
    const dir = tempDir(t);
    const store = createDurableStore({ dir });
    await store.writeJson("quarantine.json", [{ id: "old" }]);
    const child = startNode("durable-child.js", ["stop", dir, "quarantine.json", JSON.stringify([{ id: "new" }]), step], /^AT /);
    await child.matched;
    await kill(child);
    const value = read(dir, "quarantine.json");
    assert.deepEqual(value, step === "afterRename" ? [{ id: "new" }] : [{ id: "old" }], step);

    // The next start classifies what was left: nothing ambiguous is deleted.
    const events = [];
    const next = createDurableStore({ dir, onEvent: (event) => events.push(event) });
    const report = await next.sweepTemporaryFiles();
    assert.deepEqual(temporaries(dir), [], `${step}: no temporary file left in the data folder`);
    if (step === "afterRename") {
      assert.deepEqual(report, [], step);
    } else {
      // A complete quarantine record write that never replaced the file is
      // kept in Recovery/, never deleted.
      assert.equal(report.length, 1, step);
      assert.equal(report[0].action, "preserved", step);
      const kept = fs.readdirSync(path.join(dir, "Recovery"));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "Recovery", kept[0]), "utf8")), [{ id: "new" }]);
      assert.ok(events.some((event) => event.type === "temporary-preserved"));
    }
  }
});

test("interrupções aleatórias durante gravações seguidas: o arquivo sempre é válido e não volta no tempo", async (t) => {
  const dir = tempDir(t);
  let lastConfirmed = 0;
  for (let round = 0; round < 8; round += 1) {
    // Killed only after a first confirmed write, at a random point of the
    // writes that follow (a slow start under load would otherwise kill it
    // before history.json exists, which proves nothing).
    const child = startNode("durable-child.js", ["loop", dir, "history.json"], /^W \d+$/);
    await child.matched;
    await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 250)));
    await kill(child);
    const confirmed = child.lines.filter((line) => line.startsWith("W ")).map((line) => Number(line.slice(2)));
    const value = read(dir, "history.json");
    assert.equal(typeof value.n, "number");
    // Every write the child saw complete is on disk (or a later one).
    if (confirmed.length) assert.ok(value.n >= confirmed.at(-1), `round ${round}: ${value.n} >= ${confirmed.at(-1)}`);
    lastConfirmed = Math.max(lastConfirmed, confirmed.at(-1) || 0);
    await createDurableStore({ dir }).sweepTemporaryFiles();
    assert.deepEqual(temporaries(dir), []);
  }
  assert.ok(lastConfirmed > 0, "the child completed writes before being killed");
});

test("disco cheio durante a gravação preserva o arquivo anterior e limpa o temporário", async (t) => {
  const dir = tempDir(t);
  const store = createDurableStore({ dir });
  await store.writeJson("settings.json", { theme: "dark" });
  const fullFs = {
    ...fsp,
    async open(file, flags) {
      const handle = await fsp.open(file, flags);
      return {
        async writeFile(text) {
          await handle.write(String(text).slice(0, 5));
          throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
        },
        sync: () => handle.sync(),
        close: () => handle.close()
      };
    }
  };
  const full = createDurableStore({ dir, fs: fullFs });
  await assert.rejects(full.writeJson("settings.json", { theme: "light" }), { code: "ENOSPC" });
  assert.deepEqual(read(dir, "settings.json"), { theme: "dark" });
  assert.deepEqual(temporaries(dir), []);
  // Nothing serializable: refused before touching the disk.
  await assert.rejects(store.writeJson("settings.json", undefined), TypeError);
  assert.deepEqual(read(dir, "settings.json"), { theme: "dark" });
});

test("arquivo bloqueado pelo Windows: tenta de novo e grava quando é liberado", async (t) => {
  const dir = tempDir(t);
  const events = [];
  const store = createDurableStore({ dir, onEvent: (event) => events.push(event) });
  await store.writeJson("update-state.json", { v: 1 });
  const lock = lockFile(path.join(dir, "update-state.json"), 700);
  await lock.locked;
  await store.writeJson("update-state.json", { v: 2 });
  await lock.exited;
  assert.deepEqual(read(dir, "update-state.json"), { v: 2 });
  assert.ok(events.some((event) => event.type === "rename-retried"));
  assert.deepEqual(temporaries(dir), []);
});

test("arquivo bloqueado o tempo todo: a gravação falha sem perder a versão anterior", async (t) => {
  const dir = tempDir(t);
  const store = createDurableStore({ dir, renameDelays: [20, 20, 20] });
  await store.writeJson("history.json", [1]);
  const lock = lockFile(path.join(dir, "history.json"), 4000);
  await lock.locked;
  await assert.rejects(store.writeJson("history.json", [2]), (error) => ["EPERM", "EACCES", "EBUSY"].includes(error.code));
  lock.child.kill();
  await lock.exited;
  assert.deepEqual(read(dir, "history.json"), [1]);
  assert.deepEqual(temporaries(dir), []);
});

test("falha de rename preserva o arquivo e não deixa temporário", async (t) => {
  const dir = tempDir(t);
  await createDurableStore({ dir }).writeJson("window-state.json", { x: 1 });
  const failing = createDurableStore({ dir, fs: { ...fsp, rename: async () => { throw Object.assign(new Error("EIO"), { code: "EIO" }); } } });
  await assert.rejects(failing.writeJson("window-state.json", { x: 2 }), { code: "EIO" });
  assert.deepEqual(read(dir, "window-state.json"), { x: 1 });
  assert.deepEqual(temporaries(dir), []);
});

test("gravações e atualizações concorrentes não perdem dados nem corrompem o arquivo", async (t) => {
  const dir = tempDir(t);
  const store = createDurableStore({ dir });
  await store.writeJson("history.json", []);
  let reads = 0;
  let readerStop = false;
  const reader = (async () => {
    while (!readerStop) {
      try {
        // Read synchronously: the file is open only during the read. An async
        // read keeps it open between open() and close(), and when the thread
        // pool is busy (whole suite in parallel) that gap covers nearly every
        // rename attempt, which tests the load, not the store.
        JSON.parse(fs.readFileSync(path.join(dir, "history.json"), "utf8"));
        reads += 1;
      } catch (error) {
        // A rename in progress can briefly refuse to open the file; it is never
        // read half-written.
        assert.ok(["EPERM", "EBUSY", "EACCES", "ENOENT"].includes(error.code), error.message);
      }
      // A reader that never pauses would hold the file open all the time and
      // block every replacement (that case is the "locked" tests above).
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  })();
  try {
    await Promise.all(Array.from({ length: 40 }, (_, index) => store.update("history.json", (list) => [...list, index], { fallback: [] })));
    await Promise.all(Array.from({ length: 30 }, (_, index) => store.writeJson("settings.json", { index })));
  } finally {
    // Always stop the reader, or a failure here would leave it looping.
    readerStop = true;
    await reader.catch(() => {});
  }
  await reader;
  assert.deepEqual(read(dir, "history.json").sort((a, b) => a - b), Array.from({ length: 40 }, (_, index) => index));
  assert.deepEqual(read(dir, "settings.json"), { index: 29 }, "the last write wins");
  assert.ok(reads > 0);
  assert.deepEqual(temporaries(dir), []);
});

test("arquivo corrompido: guarda uma cópia e volta à versão anterior só onde é permitido", async (t) => {
  const dir = tempDir(t);
  const events = [];
  const store = createDurableStore({ dir, onEvent: (event) => events.push(event) });
  await store.writeJson("history.json", [{ id: "a" }]);
  await store.writeJson("history.json", [{ id: "b" }, { id: "a" }]);
  await store.writeJson("quarantine.json", [{ id: "q1" }]);
  await store.writeJson("quarantine.json", [{ id: "q2" }, { id: "q1" }]);
  const torn = '[{"id": "b"}, {"id": "a"';
  fs.writeFileSync(path.join(dir, "history.json.new"), torn);
  fs.renameSync(path.join(dir, "history.json.new"), path.join(dir, "history.json"));
  fs.writeFileSync(path.join(dir, "quarantine.json"), "");

  const history = await store.read("history.json", { validate: Array.isArray });
  assert.equal(history.source, "backup");
  assert.deepEqual(history.value, [{ id: "a" }]);
  // Quarantine records are never replaced by the backup automatically.
  const quarantine = await store.read("quarantine.json", { allowBackup: false, validate: Array.isArray });
  assert.equal(quarantine.corrupt.code, "EDISKSNOOP_CORRUPT");
  assert.equal(fs.readFileSync(path.join(dir, "quarantine.json"), "utf8"), "", "the unreadable file is left as it is");
  // update() refuses to build on an unreadable file.
  await assert.rejects(store.update("quarantine.json", () => [], { allowBackup: false, validate: Array.isArray }), { code: "EDISKSNOOP_CORRUPT" });
  // Copies of both unreadable files, once each.
  await store.read("history.json", { validate: Array.isArray });
  const copies = fs.readdirSync(path.join(dir, "Recovery"));
  assert.equal(copies.filter((name) => name.startsWith("history.json.corrupt-")).length, 1);
  assert.equal(copies.filter((name) => name.startsWith("quarantine.json.corrupt-")).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "Recovery", copies.find((name) => name.startsWith("history"))), "utf8"), torn);
  assert.ok(events.some((event) => event.type === "restored-from-backup" && event.file === "history.json"));
  assert.ok(events.some((event) => event.type === "unreadable-file" && event.file === "quarantine.json"));
  // A missing file is not "restored" from the backup (it may have been removed on purpose).
  fs.rmSync(path.join(dir, "history.json"));
  assert.deepEqual(await store.read("history.json"), { exists: false });
});

test("o salvamento final síncrono não é desfeito por uma gravação assíncrona pendente", async (t) => {
  const dir = tempDir(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const store = createDurableStore({ dir, hooks: { afterTempSync: () => gate } });
  const pending = store.writeJson("window-state.json", { width: 800 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  store.writeJsonSync("window-state.json", { width: 1200 });
  release();
  await pending;
  assert.deepEqual(read(dir, "window-state.json"), { width: 1200 });
  assert.deepEqual(temporaries(dir), []);
});

test("temporários órfãos: só os do DiskSnoop são tratados, e os ambíguos são preservados", async (t) => {
  const dir = tempDir(t);
  const store = createDurableStore({ dir });
  await store.writeJson("history.json", [1, 2]);
  await store.writeJson("settings.json", { a: 1 });
  // The committed quarantine file is newer than its leftover temporary: even
  // so, a quarantine temporary is never deleted.
  await store.writeJson("quarantine.json", [{ id: "committed" }]);
  const uuid = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;
  const put = (name, text, ageMs = 0) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    if (ageMs) {
      const time = new Date(Date.now() - ageMs);
      fs.utimesSync(file, time, time);
    }
  };
  put(`history.json-${uuid(1)}.tmp`, "[1, 2", 0); // incomplete write, target intact
  put(`history.json-${uuid(2)}.tmp`, JSON.stringify([1, 2], null, 2), 0); // same content
  put(`settings.json-${uuid(3)}.tmp`, JSON.stringify({ a: 0 }), 60000); // older than the file
  put(`settings.json-${uuid(4)}.tmp`, JSON.stringify({ a: 9 }), 0); // newer, never committed
  put(`quarantine.json-${uuid(5)}.tmp`, JSON.stringify([{ id: "x" }]), 60000); // quarantine: always kept
  put(`scan-snapshots.json-${uuid(6)}.tmp`, "{", 0); // incomplete and no target to compare
  put("notes.tmp", "user file"); // not DiskSnoop's
  put(`settings.json-not-a-uuid.tmp`, "{}"); // not DiskSnoop's pattern
  put(`other.json-${uuid(7)}.tmp`, "{}"); // not a managed file
  put(`recheck-request-${uuid(8)}.json`, "{}", 20 * 60 * 1000); // stale handoff
  put(`recheck-result-${uuid(9)}.json`, "{}", 0); // recent handoff
  fs.mkdirSync(path.join(dir, "Updates"));
  fs.writeFileSync(path.join(dir, "Updates", "1.15.0-DiskSnoop-Setup.exe.download"), "partial");
  fs.writeFileSync(path.join(dir, "Updates", "1.15.0-DiskSnoop-Setup.exe"), "verified");

  const report = await store.sweepTemporaryFiles({ updatesDir: path.join(dir, "Updates") });
  const action = (name) => report.find((item) => item.file === name || item.file.endsWith(name))?.action;
  assert.equal(action(`history.json-${uuid(1)}.tmp`), "removed");
  assert.equal(action(`history.json-${uuid(2)}.tmp`), "removed");
  assert.equal(action(`settings.json-${uuid(3)}.tmp`), "removed");
  assert.equal(action(`settings.json-${uuid(4)}.tmp`), "preserved");
  assert.equal(action(`quarantine.json-${uuid(5)}.tmp`), "preserved");
  assert.equal(action(`scan-snapshots.json-${uuid(6)}.tmp`), "preserved");
  assert.equal(action(`recheck-request-${uuid(8)}.json`), "removed");
  assert.equal(action(`recheck-result-${uuid(9)}.json`), "kept");
  assert.equal(action("1.15.0-DiskSnoop-Setup.exe.download"), "removed");
  for (const name of ["notes.tmp", "settings.json-not-a-uuid.tmp", `other.json-${uuid(7)}.tmp`, `recheck-result-${uuid(9)}.json`]) {
    assert.ok(fs.existsSync(path.join(dir, name)), `${name} is untouched`);
  }
  assert.ok(fs.existsSync(path.join(dir, "Updates", "1.15.0-DiskSnoop-Setup.exe")));
  assert.deepEqual(fs.readdirSync(path.join(dir, "Recovery")).sort(), [`quarantine.json-${uuid(5)}.tmp`, `scan-snapshots.json-${uuid(6)}.tmp`, `settings.json-${uuid(4)}.tmp`].sort());
  assert.deepEqual(read(dir, "settings.json"), { a: 1 }, "the committed files are untouched");
  assert.deepEqual(read(dir, "history.json"), [1, 2]);
  // During a download the partial file is left alone.
  fs.writeFileSync(path.join(dir, "Updates", "x.download"), "partial");
  await store.sweepTemporaryFiles({ updatesDir: path.join(dir, "Updates"), downloadInProgress: true });
  assert.ok(fs.existsSync(path.join(dir, "Updates", "x.download")));
});

test("registros de versões anteriores são lidos e regravados sem mudança de formato", async (t) => {
  const dir = tempDir(t);
  const fixtures = path.join(__dirname, "fixtures", "legacy");
  const quarantine = JSON.parse(fs.readFileSync(path.join(fixtures, "quarantine.json"), "utf8"));
  const records = quarantine.records || quarantine;
  fs.writeFileSync(path.join(dir, "quarantine.json"), JSON.stringify(records, null, 2));
  const store = createDurableStore({ dir });
  const loaded = await store.read("quarantine.json", { allowBackup: false, validate: Array.isArray });
  assert.deepEqual(loaded.value, records);
  for (const file of fs.readdirSync(path.join(fixtures, "scans"))) {
    const scan = JSON.parse(fs.readFileSync(path.join(fixtures, "scans", file), "utf8"));
    await store.update("scan-snapshots.json", (list) => [{ id: scan.id, result: scan }, ...list], { fallback: [] });
  }
  const snapshots = read(dir, "scan-snapshots.json");
  assert.equal(snapshots.length, fs.readdirSync(path.join(fixtures, "scans")).length);
  // Rewritten with the same layout 1.14.1 uses.
  await store.writeJson("quarantine.json", loaded.value);
  assert.equal(fs.readFileSync(path.join(dir, "quarantine.json"), "utf8"), JSON.stringify(records, null, 2));
});

test("primeira gravação interrompida antes da troca: o temporário completo mais novo vira o arquivo", async (t) => {
  const dir = tempDir(t);
  const uuid = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;
  const older = path.join(dir, `quarantine.json-${uuid(1)}.tmp`);
  const newer = path.join(dir, `quarantine.json-${uuid(2)}.tmp`);
  const record = (id) => ({ id, originalPath: `C:\\Data\\${id}`, quarantinePath: `D:\\Q\\${id}`, status: "Movimentação pendente" });
  fs.writeFileSync(older, JSON.stringify([record("a")]));
  fs.writeFileSync(newer, JSON.stringify([record("b"), record("a")]));
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(older, past, past);
  const events = [];
  const report = await createDurableStore({ dir, onEvent: (event) => events.push(event) }).sweepTemporaryFiles();
  assert.deepEqual(read(dir, "quarantine.json").map((item) => item.id), ["b", "a"]);
  assert.equal(report.find((item) => item.file.includes(uuid(2))).action, "promoted");
  // The other one is kept for review, never deleted.
  assert.equal(report.find((item) => item.file.includes(uuid(1))).action, "preserved");
  assert.ok(fs.existsSync(path.join(dir, "Recovery", path.basename(older))));
  assert.ok(events.some((event) => event.type === "temporary-promoted"));
  assert.deepEqual(temporaries(dir), []);
});

test("temporário com JSON válido mas estrutura inconsistente não vira o arquivo, e nenhum mais antigo o substitui", async (t) => {
  const dir = tempDir(t);
  const uuid = (n) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;
  const write = (name, value, ageMs) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(value));
    const time = new Date(Date.now() - ageMs);
    fs.utimesSync(file, time, time);
  };
  const record = (id) => ({ id, originalPath: `C:\\Data\\${id}`, quarantinePath: `D:\\Q\\${id}`, status: "Em quarentena" });
  // Newest quarantine temporary: duplicate ids. Older: consistent.
  write(`quarantine.json-${uuid(2)}.tmp`, [record("a"), record("a")], 1000);
  write(`quarantine.json-${uuid(1)}.tmp`, [record("a")], 60000);
  // Records without the paths needed to restore them.
  write(`settings.json-${uuid(3)}.tmp`, [], 1000);
  write(`history.json-${uuid(4)}.tmp`, [{ id: "x" }, 7], 1000);
  write(`scan-snapshots.json-${uuid(5)}.tmp`, [{ id: "s" }], 1000);
  const report = await createDurableStore({ dir }).sweepTemporaryFiles();
  const action = (n) => report.find((item) => item.file.includes(uuid(n))).action;
  assert.equal(action(2), "preserved");
  assert.equal(action(1), "preserved");
  assert.equal(fs.existsSync(path.join(dir, "quarantine.json")), false);
  assert.equal(action(3), "preserved");
  assert.equal(action(4), "preserved");
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "history.json")), false);
  // A well-formed one still becomes the file.
  assert.equal(action(5), "promoted");
  assert.deepEqual(read(dir, "scan-snapshots.json"), [{ id: "s" }]);
  assert.equal(fs.readdirSync(path.join(dir, "Recovery")).length, 4);
  // A record found in the quarantine folder has no original path: still valid.
  const recoveredDir = tempDir(t);
  fs.writeFileSync(path.join(recoveredDir, `quarantine.json-${uuid(7)}.tmp`), JSON.stringify([{ id: "recovered-x", originalPath: "", quarantinePath: "D:\\Q\\x", recovered: true }]));
  assert.equal((await createDurableStore({ dir: recoveredDir }).sweepTemporaryFiles())[0].action, "promoted");
  for (const missingPaths of [[{ id: "b", originalPath: "C:\\x" }], [{ id: "", originalPath: "C:\\x", quarantinePath: "D:\\q" }], [{ id: "c", quarantinePath: "D:\\q" }]]) {
    const other = tempDir(t);
    fs.writeFileSync(path.join(other, `quarantine.json-${uuid(6)}.tmp`), JSON.stringify(missingPaths));
    const [item] = await createDurableStore({ dir: other }).sweepTemporaryFiles();
    assert.equal(item.action, "preserved");
  }
});
