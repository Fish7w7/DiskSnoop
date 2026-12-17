// F5: scan snapshots in scans/index.json + scans/<id>.json.gz, the copy of
// scan-snapshots.json, recovery, retention, clearing, limits, and the round
// trip with the real code of v1.14.1. Every test runs on real files in tmp/.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { EventEmitter } = require("node:events");
const { createScanStore, snapshotFileName } = require("../src/main/scan-store");
const { statIdentity } = require("../src/scanner/cleanup-context");
const { loadQuarantineHandlers } = require("./helpers/quarantine-harness");
const { legacySource } = require("./helpers/legacy-release");
const { startNode, kill } = require("./helpers/process");

const FIXTURES = path.join(__dirname, "fixtures", "legacy", "scans");
const VERSIONS = ["v1.10.0", "v1.11.0", "v1.12.0", "v1.13.0", "v1.14.0", "v1.14.1"];

async function workspace(t, name = "f5") {
  const parent = path.join(__dirname, "..", "tmp");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, `${name}-`));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const userData = path.join(root, "AppConfig");
  await fs.mkdir(userData, { recursive: true });
  return { root, userData, scans: path.join(userData, "scans") };
}

const fixture = (version) => JSON.parse(fsSync.readFileSync(path.join(FIXTURES, `${version}.json`), "utf8"));

// A report as 1.14.1 stores it in scan-snapshots.json.
function legacyEntry(result, extra = {}) {
  return { id: result.id, date: result.finishedAt, drive: result.drive?.letter || "", result, ...extra };
}

function report(id, date, extra = {}) {
  const base = fixture("v1.14.1");
  return { ...base, id, startedAt: date, finishedAt: date, ...extra };
}

const iso = (n) => new Date(Date.UTC(2026, 11, 1) + n * 60000).toISOString();

async function writeLegacy(userData, entries) {
  const bytes = Buffer.from(JSON.stringify(entries, null, 2));
  await fs.writeFile(path.join(userData, "scan-snapshots.json"), bytes);
  return bytes;
}

const readIndex = async (world) => JSON.parse(await fs.readFile(path.join(world.scans, "index.json"), "utf8"));
const listDir = async (dir) => (await fs.readdir(dir).catch(() => [])).sort();
const snapshotFiles = async (world) => (await listDir(world.scans)).filter((name) => name.endsWith(".json.gz"));

function open(world, options = {}) {
  const events = [];
  const store = createScanStore({ userData: world.userData, onEvent: (event) => events.push(event), ...options });
  return Object.assign(store, { events });
}

// ---- Migration ----------------------------------------------------------------

test("migra os relatórios das versões 1.10.0 a 1.14.1 sem alterar scan-snapshots.json", async (t) => {
  const world = await workspace(t);
  // Unknown fields at both levels must survive.
  const entries = VERSIONS.map((version, index) => legacyEntry(fixture(version), { future: { version, index } }))
    .map((entry, index) => ({ ...entry, result: { ...entry.result, unknownField: `x${index}` } }))
    .reverse();
  const legacyBytes = await writeLegacy(world.userData, entries);
  const store = open(world);
  await store.ready();
  assert.deepEqual(await fs.readFile(path.join(world.userData, "scan-snapshots.json")), legacyBytes, "the old file is never changed");
  const index = await readIndex(world);
  assert.equal(index.format, 1);
  assert.equal(index.entries.length, 6);
  assert.deepEqual(index.entries.map((entry) => String(entry.id)).sort(), entries.map((entry) => String(entry.id)).sort());
  assert.ok(index.entries.every((entry) => entry.origin === "legacy" && /^[0-9a-f]{64}$/.test(entry.sha256)));
  // The index holds only what locates and presents a report.
  assert.ok(index.entries.every((entry) => !("result" in entry)));
  for (const entry of entries) {
    assert.deepEqual(await store.load(entry.id), entry, `${entry.id} reads back identical`);
    const file = path.join(world.scans, snapshotFileName(entry.id));
    const json = zlib.gunzipSync(await fs.readFile(file));
    assert.equal(json.toString("utf8"), JSON.stringify(entry));
  }
  assert.ok((await store.list()).every((item) => item.available));
  // Same reports found by the id of the result too (as 1.14.1 did).
  const withOtherId = legacyEntry({ ...fixture("v1.12.0"), id: "inner" }, { id: "outer" });
  assert.equal(withOtherId.id, "outer");
});

test("a migração é idempotente: rodar de novo não regrava nada", async (t) => {
  const world = await workspace(t);
  await writeLegacy(world.userData, VERSIONS.map((version) => legacyEntry(fixture(version))));
  await open(world).ready();
  const before = await fs.stat(path.join(world.scans, "index.json"));
  const files = await snapshotFiles(world);
  const stamps = await Promise.all(files.map((name) => fs.stat(path.join(world.scans, name)).then((stat) => stat.mtimeMs)));
  for (let round = 0; round < 3; round += 1) {
    const store = open(world);
    await store.ready();
    assert.equal((await store.list()).length, 6);
  }
  const after = await fs.stat(path.join(world.scans, "index.json"));
  assert.equal(after.mtimeMs, before.mtimeMs, "index not rewritten");
  assert.deepEqual(await snapshotFiles(world), files);
  assert.deepEqual(await Promise.all(files.map((name) => fs.stat(path.join(world.scans, name)).then((stat) => stat.mtimeMs))), stamps);
  assert.equal(await fs.stat(path.join(world.scans, "index.json.bak")).then(() => true, () => false), false, "first write only");
});

test("ids repetidos, entradas inválidas e conflito com o armazenamento novo", async (t) => {
  const world = await workspace(t);
  const a = legacyEntry(report("100", iso(1)));
  const b = legacyEntry(report("200", iso(2)));
  const bOther = legacyEntry(report("200", iso(2), { files: 999 }));
  const legacyBytes = await writeLegacy(world.userData, [a, a, null, "text", { id: "300" }, { result: {} }, b, bOther]);
  const store = open(world);
  await store.ready();
  const index = await readIndex(world);
  assert.deepEqual(index.entries.map((entry) => entry.id).sort(), ["100", "200"], "one copy per id, invalid entries not copied");
  assert.deepEqual(await store.load("200"), b, "the first report with the id is kept");
  assert.ok(store.events.some((event) => event.type === "scan-legacy-conflict" && event.id === "200"));
  assert.deepEqual(await fs.readFile(path.join(world.userData, "scan-snapshots.json")), legacyBytes, "the other one stays where it was");
  const prepared = store.events.find((event) => event.type === "scan-store-prepared");
  assert.equal(prepared.invalidLegacy, 4);
});

test("retenção: só os 20 mais recentes, e o relatório protegido é mantido", async (t) => {
  const world = await workspace(t);
  const entries = Array.from({ length: 25 }, (_, n) => legacyEntry(report(`${1000 + n}`, iso(n)))).reverse();
  await writeLegacy(world.userData, entries);
  // 1000 is the oldest, but the latest history entry points to it.
  const store = open(world, { protectedIds: async () => ["1000"] });
  await store.ready();
  const ids = (await store.list()).map((item) => item.id).sort();
  assert.equal(ids.length, 21);
  assert.ok(ids.includes("1000"));
  for (const n of [1, 2, 3, 4]) assert.ok(!ids.includes(`${1000 + n}`), `${1000 + n} is beyond retention`);
  assert.equal((await snapshotFiles(world)).length, 21, "reports beyond retention are not even written");
  // A new scan pushes the oldest unprotected one out, and deletes its file.
  await store.save(report("2000", iso(100)));
  const after = (await store.list()).map((item) => item.id);
  assert.equal(after.length, 21);
  assert.ok(after.includes("2000") && after.includes("1000") && !after.includes("1005"));
  assert.equal(fsSync.existsSync(path.join(world.scans, snapshotFileName("1005"))), false);
});

// ---- Older version in between -------------------------------------------------

test("relatórios criados pela versão antiga são copiados uma vez ao voltar", async (t) => {
  const world = await workspace(t);
  const first = legacyEntry(report("100", iso(1)));
  await writeLegacy(world.userData, [first]);
  let store = open(world);
  await store.ready();
  await store.save(report("200", iso(2)));
  // The older version adds one (unshift, as 1.14.1 does) and runs again.
  const older = legacyEntry(report("300", iso(3)));
  await writeLegacy(world.userData, [older, first]);
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["300", "200", "100"]);
  assert.deepEqual(await store.load("300"), older);
  // Again: nothing new, nothing duplicated.
  store = open(world);
  await store.ready();
  assert.equal((await readIndex(world)).entries.length, 3);
  // The older version changed a report it already had: the stored one stays.
  const changed = { ...first, result: { ...first.result, files: 1 } };
  await writeLegacy(world.userData, [older, changed]);
  store = open(world);
  await store.ready();
  assert.deepEqual(await store.load("100"), first);
  assert.ok(store.events.some((event) => event.type === "scan-legacy-conflict" && event.id === "100"));
  // The older version dropped a report (its own retention or clear): the
  // stored copy is not deleted.
  await writeLegacy(world.userData, []);
  store = open(world);
  await store.ready();
  assert.equal((await store.list()).length, 3);
});

test("um relatório antigo que a retenção descartou não volta", async (t) => {
  const world = await workspace(t);
  const old = legacyEntry(report("1", iso(-100)));
  await writeLegacy(world.userData, [old]);
  let store = open(world, { retention: 2 });
  await store.ready();
  await store.save(report("2", iso(1)));
  await store.save(report("3", iso(2)));
  assert.deepEqual((await store.list()).map((item) => item.id), ["3", "2"]);
  // The older version rewrites its file with the same report plus a new one.
  await writeLegacy(world.userData, [legacyEntry(report("4", iso(3))), old]);
  store = open(world, { retention: 2 });
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["4", "3"]);
});

// ---- Clearing ----------------------------------------------------------------

test("limpar o histórico não permite reimportar relatórios antigos", async (t) => {
  const world = await workspace(t);
  const entries = [legacyEntry(report("2", iso(2))), legacyEntry(report("1", iso(1)))];
  const legacyBytes = await writeLegacy(world.userData, entries);
  let store = open(world);
  await store.ready();
  await store.save(report("3", iso(3)));
  await fs.writeFile(path.join(world.scans, "notes.txt"), "not ours");
  await store.clear();
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await snapshotFiles(world), []);
  assert.deepEqual(await listDir(world.scans), ["index.json", "notes.txt", "removed.json", "removed.json.bak"], "files of others untouched, backup of the index removed");
  // The old file comes back (an older copy restored by the user, or 1.14.1's
  // state before the clear): nothing cleared is imported again.
  // It also holds an older report that 1.15 never copied (dated before the
  // clear): not imported either.
  await writeLegacy(world.userData, [...entries, legacyEntry(report("0", iso(0)))]);
  store = open(world);
  await store.ready();
  assert.deepEqual(await store.list(), []);
  await fs.writeFile(path.join(world.userData, "scan-snapshots.json"), legacyBytes);
  store = open(world);
  await store.ready();
  assert.deepEqual(await store.list(), []);
  // A report created after the clear by the older version is imported.
  const later = legacyEntry(report("9", new Date(Date.now() + 60000).toISOString()));
  await writeLegacy(world.userData, [later, ...entries]);
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["9"]);
});

test("limpeza interrompida é concluída na próxima abertura", async (t) => {
  const world = await workspace(t);
  let store = open(world, { hooks: { afterClearIndex: () => { throw new Error("killed"); } } });
  await store.ready();
  await store.save(report("1", iso(1)));
  await store.save(report("2", iso(2)));
  await assert.rejects(store.clear(), /killed/);
  assert.equal((await snapshotFiles(world)).length, 2, "index cleared, files still there");
  store = open(world);
  await store.ready();
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await snapshotFiles(world), []);
});

// ---- Interrupted writes -------------------------------------------------------

test("interrupção antes de atualizar o índice: o relatório é adotado", async (t) => {
  const world = await workspace(t);
  let store = open(world, { hooks: { beforeIndex: () => { throw new Error("killed"); } } });
  await store.ready();
  await assert.rejects(store.save(report("1", iso(1))), /killed/);
  assert.equal((await readIndex(world)).entries.length, 0);
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["1"]);
  assert.equal((await store.load("1")).result.id, "1");
  assert.ok(store.events.some((event) => event.type === "scan-store-prepared" && event.adopted === 1));
});

test("interrupção durante a compactação ou a gravação: nada muda no índice", async (t) => {
  const world = await workspace(t);
  for (const step of ["afterCompress", "afterTempWrite"]) {
    const store = open(world, { hooks: { [step]: () => { throw new Error("killed"); } } });
    await store.ready();
    await assert.rejects(store.save(report(`x${step.length}`, iso(1))), /killed/);
    assert.deepEqual((await readIndex(world)).entries, [], step);
    assert.deepEqual(await listDir(world.scans), ["index.json", "removed.json"], `${step}: no temporary left`);
  }
});

test("temporários: completo vira o relatório, incompleto vai para Recovery, igual é removido", async (t) => {
  const world = await workspace(t);
  let store = open(world);
  await store.ready();
  await store.save(report("1", iso(1)));
  const uuid = (n) => `0000000${n}-0000-4000-8000-000000000000`;
  const complete = zlib.gzipSync(JSON.stringify(legacyEntry(report("2", iso(2)))));
  await fs.writeFile(path.join(world.scans, `2.json.gz-${uuid(1)}.tmp`), complete);
  const truncated = zlib.gzipSync(JSON.stringify(legacyEntry(report("3", iso(3))))).subarray(0, 200);
  await fs.writeFile(path.join(world.scans, `3.json.gz-${uuid(2)}.tmp`), truncated);
  await fs.copyFile(path.join(world.scans, "1.json.gz"), path.join(world.scans, `1.json.gz-${uuid(3)}.tmp`));
  // Content of another id under this name: not promoted.
  await fs.writeFile(path.join(world.scans, `5.json.gz-${uuid(4)}.tmp`), complete);
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["2", "1"]);
  assert.deepEqual(await snapshotFiles(world), ["1.json.gz", "2.json.gz"]);
  const recovered = await listDir(path.join(world.scans, "Recovery"));
  assert.equal(recovered.length, 2);
  assert.ok(recovered.some((name) => name.startsWith(`3.json.gz-${uuid(2)}.tmp`)));
  assert.ok(recovered.some((name) => name.startsWith(`5.json.gz-${uuid(4)}.tmp`)));
});

test("disco cheio e falha de rename: o índice e os outros relatórios continuam intactos", async (t) => {
  const world = await workspace(t);
  await open(world).save(report("1", iso(1)));
  const indexBefore = await fs.readFile(path.join(world.scans, "index.json"));
  const full = {
    ...fs,
    open: async (...args) => {
      const handle = await fs.open(...args);
      if (!String(args[0]).endsWith(".tmp")) return handle;
      return Object.assign(Object.create(handle), {
        writeFile: async () => { throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); },
        close: () => handle.close()
      });
    }
  };
  await assert.rejects(open(world, { fs: full }).save(report("2", iso(2))), /ENOSPC/);
  const locked = { ...fs, rename: async (from, to) => (String(to).endsWith(".json.gz") ? Promise.reject(Object.assign(new Error("EPERM"), { code: "EPERM" })) : fs.rename(from, to)) };
  await assert.rejects(open(world, { fs: locked, renameDelays: [1, 1] }).save(report("3", iso(3))), /EPERM/);
  assert.deepEqual(await fs.readFile(path.join(world.scans, "index.json")), indexBefore);
  assert.deepEqual((await listDir(world.scans)).filter((name) => name.endsWith(".tmp") || name.endsWith(".json.gz")), ["1.json.gz"], "no temporary left");
  assert.equal((await open(world).load("1")).id, "1");
});

test("um relatório que não é lido de volta idêntico não entra no índice", async (t) => {
  const world = await workspace(t);
  const store = open(world, {
    hooks: {
      // The disk returns something else than what was written.
      afterRename: async (id) => {
        const file = path.join(world.scans, snapshotFileName(id));
        await fs.writeFile(file, zlib.gzipSync(JSON.stringify(legacyEntry(report(String(id), iso(9), { files: -1 })))));
      }
    }
  });
  await assert.rejects(store.save(report("1", iso(1))), /does not match the index/);
  assert.deepEqual((await readIndex(world)).entries, []);
  assert.deepEqual(await snapshotFiles(world), [], "the bad file was moved");
  assert.equal((await listDir(path.join(world.scans, "Recovery"))).length, 1);
});

test("gravações concorrentes não perdem relatórios", async (t) => {
  const world = await workspace(t);
  const store = open(world);
  await Promise.all(Array.from({ length: 12 }, (_, n) => store.save(report(`${n + 1}`, iso(n)))));
  const ids = (await store.list()).map((item) => item.id).sort((a, b) => a - b);
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, n) => `${n + 1}`));
  assert.equal((await readIndex(world)).entries.length, 12);
  // A clear queued between saves never leaves a cleared report listed.
  const saves = [store.save(report("50", iso(50))), store.clear(), store.save(report("51", iso(51)))];
  await Promise.all(saves);
  assert.deepEqual((await store.list()).map((item) => item.id), ["51"]);
  assert.deepEqual(await snapshotFiles(world), ["51.json.gz"]);
});

test("encerramento real do processo durante a migração", async (t) => {
  const world = await workspace(t, "f5-kill");
  // 20 reports of about 1 MB, so the copy takes long enough to be cut.
  const padding = "x".repeat(1024 * 1024);
  const entries = Array.from({ length: 20 }, (_, n) => legacyEntry(report(`${500 + n}`, iso(n), { padding: `${n}${padding}` }))).reverse();
  const legacyBytes = await writeLegacy(world.userData, entries);
  let cut = 0;
  for (let round = 0; round < 8; round += 1) {
    await fs.rm(world.scans, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    const child = startNode("scan-migration-child.js", [world.userData], /^READY/);
    await child.matched;
    await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 400)));
    await kill(child);
    if (!fsSync.existsSync(path.join(world.scans, "index.json"))) cut += 1;
    // Whatever was left, the next start completes the copy.
    const store = open(world);
    await store.ready();
    const listed = await store.list();
    assert.equal(listed.length, 20, `round ${round}`);
    for (const entry of [entries[0], entries[19]]) assert.deepEqual(await store.load(entry.id), entry, `round ${round}`);
    assert.deepEqual(await fs.readFile(path.join(world.userData, "scan-snapshots.json")), legacyBytes, `round ${round}`);
    assert.equal((await listDir(world.scans)).filter((name) => name.endsWith(".tmp")).length, 0, `round ${round}`);
  }
  t.diagnostic(`rounds cut before the index was written: ${cut}/8`);
});

test("índice e .bak corrompidos: relatórios removidos não voltam de scan-snapshots.json", async (t) => {
  const world = await workspace(t);
  const olds = [legacyEntry(report("2", iso(2))), legacyEntry(report("1", iso(1)))];
  await writeLegacy(world.userData, olds);
  let store = open(world, { retention: 2 });
  await store.ready();
  await store.save(report("3", iso(3)));
  await store.save(report("4", iso(4)));
  assert.deepEqual((await store.list()).map((item) => item.id), ["4", "3"]);
  const removed = JSON.parse(await fs.readFile(path.join(world.scans, "removed.json"), "utf8"));
  assert.deepEqual(removed.removed.map((item) => [item.id, item.reason]).sort(), [["1", "retention"], ["2", "retention"]]);
  // Index and its backup lost; retention now larger, so without the
  // register the two old reports would be imported again.
  await fs.writeFile(path.join(world.scans, "index.json"), "{");
  await fs.writeFile(path.join(world.scans, "index.json.bak"), "{");
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["4", "3"]);
  assert.ok(store.events.some((event) => event.type === "scan-store-prepared" && event.rebuilt));

  // The register is lost too: only reports dated after the loss come in.
  await fs.writeFile(path.join(world.scans, "index.json"), "{");
  await fs.writeFile(path.join(world.scans, "index.json.bak"), "{");
  await fs.writeFile(path.join(world.scans, "removed.json"), "{");
  await fs.writeFile(path.join(world.scans, "removed.json.bak"), "{");
  store = open(world);
  await store.ready();
  assert.ok(store.events.some((event) => event.type === "scan-removed-register-lost"));
  assert.deepEqual((await store.list()).map((item) => item.id), ["4", "3"], "older reports of the old file are not imported");
  const register = JSON.parse(await fs.readFile(path.join(world.scans, "removed.json"), "utf8"));
  assert.ok(register.lostAt);
  const later = legacyEntry(report("9", new Date(Date.parse(register.lostAt) + 60000).toISOString()));
  await writeLegacy(world.userData, [later, ...olds]);
  store = open(world);
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["9", "4", "3"], "a report made after the loss is imported");
});

test("retenção interrompida entre o registro e o índice é concluída", async (t) => {
  const world = await workspace(t);
  let store = open(world, { retention: 1 });
  await store.save(report("1", iso(1)));
  store = open(world, { retention: 1, hooks: { afterRemovedRecorded: () => { throw new Error("killed"); } } });
  await assert.rejects(store.save(report("2", iso(2))), /killed/);
  assert.deepEqual((await readIndex(world)).entries.map((entry) => entry.id), ["1"], "index not updated yet");
  store = open(world, { retention: 1 });
  await store.ready();
  assert.deepEqual((await store.list()).map((item) => item.id), ["2"]);
  assert.deepEqual(await snapshotFiles(world), ["2.json.gz"]);
});

test("conflito de id: o relatório abre, mas não serve para verificar a quarentena", async (t) => {
  const world = await workspace(t);
  const mine = legacyEntry(report("100", iso(1)));
  await writeLegacy(world.userData, [mine]);
  let store = open(world);
  await store.ready();
  assert.equal((await store.load("100", { verified: true })).id, "100");
  // The older version now holds another report with the same id.
  await writeLegacy(world.userData, [legacyEntry(report("100", iso(1), { files: 7 }))]);
  store = open(world);
  assert.deepEqual(await store.load("100"), mine, "the stored one is kept and opens");
  assert.equal(await store.load("100", { verified: true }), null);
  assert.equal((await store.list())[0].conflict, true);
  assert.ok((await readIndex(world)).entries[0].conflict.otherSha256);
});

test("conflito de id na quarentena real: mover é recusado como não verificado", async (t) => {
  const world = await workspace(t, "f5-conflict");
  const quarantine = path.join(world.root, "Quarantine");
  const documents = path.join(world.root, "Documents");
  await fs.mkdir(quarantine, { recursive: true });
  await fs.mkdir(documents, { recursive: true });
  const files = {};
  for (const name of ["a.txt", "b.txt"]) {
    files[name] = path.join(documents, name);
    await fs.writeFile(files[name], `content of ${name}`);
  }
  const candidates = [];
  for (const file of Object.values(files)) {
    const stat = await fs.lstat(file);
    candidates.push({ name: path.basename(file), path: file, riskLevel: "low", kind: "file", size: stat.size, identity: statIdentity(stat) });
  }
  const latest = { id: "latest", result: { cleanupVersion: 3, candidates } };
  await fs.writeFile(path.join(world.userData, "settings.json"), JSON.stringify({ language: "en-US", quarantinePath: quarantine }));
  await fs.writeFile(path.join(world.userData, "history.json"), JSON.stringify([{ id: "latest" }]));
  await writeLegacy(world.userData, [latest]);
  let app = await loadQuarantineHandlers(world.userData, []);
  assert.equal((await app("move", { path: files["a.txt"], scanId: "latest" })).ok, true, "control: the report verifies the item");
  // Another report with id "latest" appears in the old file.
  await writeLegacy(world.userData, [{ ...latest, result: { ...latest.result, note: "other" } }]);
  app = await loadQuarantineHandlers(world.userData, []);
  const refused = JSON.parse(JSON.stringify(await app("move", { path: files["b.txt"], scanId: "latest" })));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "source.unverified");
  assert.ok(fsSync.existsSync(files["b.txt"]), "the file stays where it was");
  // Viewing the report still works.
  assert.equal(JSON.parse(JSON.stringify(await app("scan:snapshot", "latest"))).cleanupVersion, 3);
});

// ---- Damage, limits and paths -------------------------------------------------

test("relatório corrompido ou ausente não impede os outros, e não é apagado", async (t) => {
  const world = await workspace(t);
  let store = open(world);
  for (const n of [1, 2, 3, 4]) await store.save(report(`${n}`, iso(n)));
  const damaged = path.join(world.scans, "2.json.gz");
  const original = await fs.readFile(damaged);
  await fs.writeFile(damaged, original.subarray(0, original.length - 30));
  // Valid snapshot with the same id but other content: does not match the index.
  await fs.writeFile(path.join(world.scans, "3.json.gz"), zlib.gzipSync(JSON.stringify(legacyEntry(report("3", iso(3), { files: 1 })))));
  await fs.rm(path.join(world.scans, "4.json.gz"));
  store = open(world);
  assert.equal(await store.load("2"), null);
  assert.equal(await store.load("3"), null);
  assert.equal(await store.load("4"), null);
  assert.equal((await store.load("1")).id, "1");
  assert.deepEqual((await store.list()).map((item) => [item.id, item.available]), [["4", false], ["3", false], ["2", false], ["1", true]]);
  assert.ok(fsSync.existsSync(damaged), "the damaged file stays in place");
  const copies = await listDir(path.join(world.scans, "Recovery"));
  assert.equal(copies.filter((name) => name.startsWith("2.json.gz.damaged-")).length, 1);
});

test("arquivo órfão inválido vai para Recovery; arquivos de outros nomes não são tocados", async (t) => {
  const world = await workspace(t);
  await fs.mkdir(world.scans, { recursive: true });
  await fs.writeFile(path.join(world.scans, "77.json.gz"), "not gzip");
  await fs.writeFile(path.join(world.scans, "readme.json.gz.txt"), "other");
  await fs.writeFile(path.join(world.scans, "88.json.gz"), zlib.gzipSync(JSON.stringify(legacyEntry(report("99", iso(1))))));
  const store = open(world);
  await store.ready();
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await listDir(world.scans), ["Recovery", "index.json", "readme.json.gz.txt", "removed.json"]);
  const recovered = await listDir(path.join(world.scans, "Recovery"));
  assert.equal(recovered.length, 2);
  assert.ok(recovered.every((name) => /^(77|88)\.json\.gz\./.test(name)));
});

test("índice corrompido (e o .bak também): reconstruído a partir dos relatórios", async (t) => {
  const world = await workspace(t);
  const store = open(world);
  for (const n of [1, 2, 3]) await store.save(report(`${n}`, iso(n)));
  await fs.writeFile(path.join(world.scans, "index.json"), "{\"format\":1,\"entries\":[");
  await fs.writeFile(path.join(world.scans, "index.json.bak"), "garbage");
  const reopened = open(world);
  await reopened.ready();
  assert.deepEqual((await reopened.list()).map((item) => item.id), ["3", "2", "1"]);
  assert.ok(reopened.events.some((event) => event.type === "scan-store-prepared" && event.rebuilt && event.adopted === 3));
  const recovery = await listDir(path.join(world.scans, "Recovery"));
  assert.ok(recovery.some((name) => name.startsWith("index.json.corrupt-")), "the unreadable index is kept");
  // Only the .bak broken: the index is used as it is.
  await fs.writeFile(path.join(world.scans, "index.json.bak"), "garbage");
  assert.equal((await open(world).list()).length, 3);
});

test("limites de descompactação: arquivo inflado é recusado sem carregar tudo", async (t) => {
  const world = await workspace(t);
  const limits = { compressedBytes: 64 * 1024, jsonBytes: 256 * 1024, indexBytes: 64 * 1024, legacyBytes: 1024 * 1024 };
  const store = open(world, { limits });
  await store.save(report("1", iso(1)));
  // 8 MB of JSON in a few KB of gzip, under the same name and id.
  const bomb = zlib.gzipSync(JSON.stringify(legacyEntry({ ...report("1", iso(1)), padding: "a".repeat(8 * 1024 * 1024) })));
  assert.ok(bomb.length < limits.compressedBytes);
  await fs.writeFile(path.join(world.scans, "1.json.gz"), bomb);
  const reopened = open(world, { limits });
  assert.equal(await reopened.load("1"), null);
  assert.ok(reopened.events.some((event) => event.type === "scan-snapshot-unavailable" && event.kind === "damaged"));
  // Too large to write: refused, nothing stored.
  await assert.rejects(reopened.save({ ...report("2", iso(2)), padding: "b".repeat(300 * 1024) }), (error) => error.code === "scans.tooLarge");
  assert.equal(fsSync.existsSync(path.join(world.scans, "2.json.gz")), false);
  // The same file not listed by the index is not adopted either.
  await fs.writeFile(path.join(world.scans, "5.json.gz"), zlib.gzipSync(JSON.stringify(legacyEntry({ ...report("5", iso(5)), padding: "a".repeat(8 * 1024 * 1024) }))));
  const orphan = open(world, { limits });
  await orphan.ready();
  assert.deepEqual((await orphan.list()).map((item) => item.id), ["1"]);
  assert.equal(fsSync.existsSync(path.join(world.scans, "5.json.gz")), false, "moved to Recovery");
  // Index larger than its limit: moved to Recovery and rebuilt.
  await fs.writeFile(path.join(world.scans, "index.json"), JSON.stringify({ format: 1, entries: [], pad: "c".repeat(70 * 1024) }));
  const third = open(world, { limits });
  await third.ready();
  assert.ok(third.events.some((event) => event.type === "scan-index-too-large"));
});

test("ids com caracteres de caminho nunca saem da pasta; pasta trocada por junction é recusada", async (t) => {
  const world = await workspace(t);
  const store = open(world);
  for (const id of ["..\\..\\evil", "../x", "C:\\Windows\\a", "UPPER", "con"]) await store.save(report(id, iso(id.length)));
  const files = await snapshotFiles(world);
  assert.equal(files.length, 5);
  assert.ok(files.filter((name) => name.startsWith("h.")).length === 4 && files.includes("con.json.gz"), files.join());
  assert.deepEqual((await listDir(world.root)).sort(), ["AppConfig"], "nothing written outside");
  assert.equal((await store.load("../x")).id, "../x");
  // An index entry is never used as a path.
  const index = await readIndex(world);
  index.entries.push({ id: "..\\..\\..\\outside", sha256: "0".repeat(64), date: iso(0) });
  await fs.writeFile(path.join(world.scans, "index.json"), JSON.stringify(index));
  await fs.writeFile(path.join(world.root, "outside.json.gz"), zlib.gzipSync(JSON.stringify(legacyEntry(report("..\\..\\..\\outside", iso(0))))));
  assert.equal(await open(world).load("..\\..\\..\\outside"), null);

  // scans/ replaced by a junction to another folder.
  const elsewhere = path.join(world.root, "Elsewhere");
  await fs.mkdir(elsewhere);
  const second = path.join(world.root, "Second");
  await fs.mkdir(second);
  await fs.symlink(elsewhere, path.join(second, "scans"), "junction");
  const linked = createScanStore({ userData: second });
  await assert.rejects(linked.ready(), (error) => error.code === "scans.unsafeFolder");
  await assert.rejects(linked.save(report("1", iso(1))), (error) => error.code === "scans.unsafeFolder");
  assert.deepEqual(await listDir(elsewhere), [], "nothing written through the junction");
});

test("índice de uma versão mais nova é lido e nunca regravado", async (t) => {
  const world = await workspace(t);
  const store = open(world);
  await store.save(report("1", iso(1)));
  const index = await readIndex(world);
  const newer = Buffer.from(JSON.stringify({ ...index, format: 2, futureField: true }));
  await fs.writeFile(path.join(world.scans, "index.json"), newer);
  const reopened = open(world);
  assert.equal((await reopened.load("1")).id, "1");
  await assert.rejects(reopened.save(report("2", iso(2))), (error) => error.code === "scans.newerFormat");
  await assert.rejects(reopened.clear(), (error) => error.code === "scans.newerFormat");
  assert.deepEqual(await fs.readFile(path.join(world.scans, "index.json")), newer);
});

// ---- The app, with the real v1.14.1 --------------------------------------------

// A scanner process that answers "start" with a finished report.
function fakeScanner(next) {
  return () => {
    const worker = new EventEmitter();
    return Object.assign(worker, {
      connected: true,
      send(message) {
        if (message?.type === "start") setImmediate(() => worker.emit("message", { type: "done", result: next() }));
      },
      disconnect() { worker.connected = false; },
      kill() {}
    });
  };
}

async function scan(app, id) {
  assert.deepEqual(JSON.parse(JSON.stringify(await app("scan:start", { drive: { letter: "C:", total: 100, free: 50, used: 50 } }))), { ok: true });
  // Saving waits for the app inventory, the sync folders and the drive list
  // (PowerShell), which can take long while the whole suite runs in parallel.
  const deadline = Date.now() + 90000;
  for (;;) {
    const history = await app("history:list");
    if (history.some((item) => String(item.id) === id)) return history;
    if (Date.now() > deadline) assert.fail(`scan ${id} was not saved in 90 s; history: ${JSON.stringify(history.map((item) => item.id))}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("ciclo 1.14.1 → 1.15 (F5) → 1.14.1 → 1.15 com o código real da tag", { timeout: 180000 }, async (t) => {
  const world = await workspace(t, "f5-cycle");
  const { mainFile } = legacySource();
  let nextId = "";
  const result = () => ({ ...fixture("v1.14.1"), id: nextId, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() });
  const old = () => loadQuarantineHandlers(world.userData, [], { mainFile, fork: fakeScanner(result) });
  const now = () => loadQuarantineHandlers(world.userData, [], { fork: fakeScanner(result) });
  const legacyIds = async () => JSON.parse(await fs.readFile(path.join(world.userData, "scan-snapshots.json"), "utf8")).map((entry) => String(entry.id));
  // Values from the VM come from another realm: compared as plain JSON.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const available = (history) => plain(history).filter((item) => item.snapshotAvailable).map((item) => String(item.id));

  // 1.14.1: scan A.
  let app = await old();
  nextId = "1800000000001";
  await scan(app, nextId);
  const legacyAfterA = await fs.readFile(path.join(world.userData, "scan-snapshots.json"));

  // 1.15: A is copied; scan B goes only to scans/.
  app = await now();
  nextId = "1800000000002";
  let history = await scan(app, nextId);
  assert.deepEqual(available(history), ["1800000000002", "1800000000001"]);
  assert.deepEqual(await fs.readFile(path.join(world.userData, "scan-snapshots.json")), legacyAfterA, "B is not written in the old format");
  assert.equal((await app("scan:snapshot", "1800000000001")).id, "1800000000001");

  // 1.14.1 again: A still opens; B is in the history without a snapshot
  // (accepted); it scans C.
  app = await old();
  history = await app("history:list");
  assert.deepEqual(available(history), ["1800000000001"]);
  assert.ok(history.some((item) => String(item.id) === "1800000000002" && item.snapshotAvailable === false));
  assert.equal((await app("scan:snapshot", "1800000000001")).id, "1800000000001");
  nextId = "1800000000003";
  await scan(app, nextId);
  assert.deepEqual(await legacyIds(), ["1800000000003", "1800000000001"]);

  // 1.15 again: C is recognized; nothing lost; nothing duplicated.
  app = await now();
  history = await app("history:list");
  assert.deepEqual(available(history), ["1800000000003", "1800000000002", "1800000000001"]);
  assert.equal((await app("scan:snapshot", "1800000000003")).id, "1800000000003");
  assert.equal((await app("scan:snapshot", "1800000000002")).id, "1800000000002");
  const index = await readIndex({ scans: path.join(world.userData, "scans") });
  assert.equal(index.entries.length, 3);
  assert.deepEqual(await legacyIds(), ["1800000000003", "1800000000001"], "still no new report in the old file");

  // Clear in 1.15: the old version sees an empty history, and 1.15 does not
  // bring anything back.
  await app("history:clear");
  app = await old();
  assert.deepEqual(plain(await app("history:list")), []);
  app = await now();
  assert.deepEqual(plain(await app("history:list")), []);
  assert.deepEqual(await snapshotFiles({ scans: path.join(world.userData, "scans") }), []);
});
