// F4: canonical codes, quarantine records in format 2, reconciliation of
// `status` and `state`, and the round trip with the real code of v1.14.1
// (taken from its tag). Every test runs on real files in tmp/.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const codes = require("../src/shared/codes");
const { classify, normalizeList, toStored, verifyTransition } = require("../src/main/quarantine-records");
const { localize } = require("../src/main/app-error");
const { statIdentity } = require("../src/scanner/cleanup-context");
const { loadQuarantineHandlers } = require("./helpers/quarantine-harness");
const { legacySource } = require("./helpers/legacy-release");
const { startNode, kill, lockFile } = require("./helpers/process");

const FIXTURES = path.join(__dirname, "fixtures", "legacy");
const STATES = codes.QUARANTINE_STATES;

async function workspace(t, name = "f4") {
  const parent = path.join(__dirname, "..", "tmp");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, `${name}-`));
  // Retries: on Windows another process (indexer, antivirus) can hold a
  // handle for a moment and make the removal fail with ENOTEMPTY or EPERM.
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const world = {
    root,
    userData: path.join(root, "AppConfig"),
    quarantine: path.join(root, "Storage", "Quarantine"),
    documents: path.join(root, "Documents")
  };
  for (const dir of [world.userData, world.quarantine, world.documents]) await fs.mkdir(dir, { recursive: true });
  return world;
}

async function reportItem(itemPath) {
  const stat = await fs.lstat(itemPath);
  return { name: path.basename(itemPath), path: itemPath, riskLevel: "low", kind: stat.isDirectory() ? "directory" : "file", size: stat.size, identity: statIdentity(stat) };
}

// Files to move later, all in the latest report (as a scan would list them).
async function seed(world, names, { language = "pt-BR" } = {}) {
  const files = {};
  for (const name of names) {
    files[name] = path.join(world.documents, name);
    await fs.writeFile(files[name], `content of ${name}`);
  }
  const candidates = await Promise.all(Object.values(files).map(reportItem));
  const saved = {
    "settings.json": { language, quarantinePath: world.quarantine },
    "history.json": [{ id: "latest" }],
    "scan-snapshots.json": [{ id: "latest", result: { cleanupVersion: 3, candidates } }]
  };
  for (const [file, data] of Object.entries(saved)) await fs.writeFile(path.join(world.userData, file), JSON.stringify(data));
  return files;
}

const readStored = async (world) => JSON.parse(await fs.readFile(path.join(world.userData, "quarantine.json"), "utf8"));
const recoveryCopies = (world) => {
  const dir = path.join(world.userData, "Recovery");
  return fsSync.existsSync(dir) ? fsSync.readdirSync(dir).filter((name) => name.startsWith("quarantine.json.pre-v2-")) : [];
};
const confirmed = async () => ({ response: 1 });
const byOriginal = (list, file) => list.find((record) => record.originalPath === file);

// ---- Codes -------------------------------------------------------------------

test("códigos: grafias legadas de status, tipos e riscos têm um código único", () => {
  for (const [spelling, state] of [
    ["Em quarentena", "quarantined"], [" em  QUARENTENA ", "quarantined"],
    ["Movimentação pendente", "pending-move"], ["Movimentacao pendente", "pending-move"],
    ["Restaurado", "restored"], ["Excluido permanentemente", "deleted"], ["Excluído permanentemente", "deleted"],
    ["EXCLUÍDO PERMANENTEMENTE", "deleted"], ["Arquivo ausente", "missing"]
  ]) assert.equal(codes.stateFromStatus(spelling), state, spelling);
  for (const unknown of ["Status editado manualmente", "", null, undefined, 42, "In quarantine"]) assert.equal(codes.stateFromStatus(unknown), null);
  // Written exactly as 1.14.1 compares.
  assert.equal(codes.LEGACY_STATUS.deleted, "Excluido permanentemente");
  assert.equal(codes.itemKind({ type: "Pasta" }), "directory");
  assert.equal(codes.itemKind({ type: "Arquivos grandes" }), "file");
  assert.equal(codes.itemKind({ kind: "file", type: "Pasta" }), "file");
  assert.equal(codes.itemKind({ type: "Outro" }), null);
  // Legacy risk texts only ever raise the level.
  assert.equal(codes.riskLevel({ risk: "Sensível" }), "protected");
  assert.equal(codes.riskLevel({ security: "sensivel " }), "protected");
  assert.equal(codes.riskLevel({ risk: "Seguro revisar" }), "review");
  assert.equal(codes.riskLevel({ riskLevel: "low", risk: "Sensivel" }), "low");
  // Only "quarantined" allows restore or deletion.
  for (const state of Object.values(STATES)) {
    assert.equal(codes.allows("restore", state), state === "quarantined");
    assert.equal(codes.allows("deletePermanent", state), state === "quarantined");
  }
  assert.ok(codes.allows("keepOnCleanup", "conflict"));
  // What the renderer falls back to without a state: never an actionable one
  // for an unknown text.
  assert.equal(codes.quarantineState({ status: "Status editado manualmente" }), "conflict");
  assert.equal(codes.quarantineState({ state: "bogus" }), "conflict");
  assert.equal(codes.quarantineState({ state: "restored", status: "Em quarentena" }), "restored");
});

test("códigos: riscos e tipos dos relatórios 1.10.0 a 1.14.1 continuam os mesmos", () => {
  // The rule of 1.14.1 (candidate-space.js before F4), kept here verbatim.
  const before = (item) => (["low", "review", "high", "protected"].includes(item?.riskLevel) ? item.riskLevel
    : ["Sensivel", "Sensível"].some((value) => item?.risk === value || item?.security === value) ? "protected" : "review");
  let compared = 0;
  for (const file of fsSync.readdirSync(path.join(FIXTURES, "scans"))) {
    const scan = JSON.parse(fsSync.readFileSync(path.join(FIXTURES, "scans", file), "utf8"));
    for (const item of [...(scan.candidates || []), ...(scan.largeFolders || []), ...(scan.largeFiles || [])]) {
      assert.equal(codes.riskLevel(item), before(item), `${file}: ${item.path}`);
      if (item.type === "Pasta") assert.equal(codes.isDirectory(item), true);
      compared += 1;
    }
  }
  assert.ok(compared > 50, `${compared} items compared`);
});

// ---- Normalization ---------------------------------------------------------------

test("migração em memória: registros da 1.14.1 e anteriores, sem perder entradas nem campos", () => {
  const stored = JSON.parse(fsSync.readFileSync(path.join(FIXTURES, "quarantine.json"), "utf8")).records;
  const { records: list, checks, issues } = normalizeList(stored);
  assert.equal(list.length, stored.length);
  assert.equal(checks.size, 0);
  const expected = { "Em quarentena": "quarantined", "Restaurado": "restored", "Excluido permanentemente": "deleted", "Excluído permanentemente": "deleted", "Arquivo ausente": "missing", "Movimentação pendente": "pending-move" };
  stored.forEach((original, index) => {
    const record = list[index];
    assert.equal(record.state, expected[original.status] || "conflict", original.status);
    const written = toStored(record);
    // Every original field is still there; only status may be respelled.
    for (const [key, value] of Object.entries(original)) {
      if (key === "status" && record.state !== "conflict") continue;
      assert.deepEqual(written[key], value, `${original.id}.${key}`);
    }
    assert.equal(written.v, 2);
    assert.equal(written.statusAtWrite, written.status);
    if (record.state !== "conflict") assert.equal(written.status, codes.LEGACY_STATUS[record.state]);
  });
  // The unknown status is a conflict, reported, and written back unchanged.
  const edited = list.find((record) => record.status === "Status editado manualmente");
  assert.equal(edited.conflict.reason, "unknown-status");
  assert.ok(issues.some((issue) => issue.reason === "unknown-status"));
});

test("migração em memória é idempotente", () => {
  const stored = JSON.parse(fsSync.readFileSync(path.join(FIXTURES, "quarantine.json"), "utf8")).records;
  const first = normalizeList(stored);
  assert.equal(first.changed, true);
  const written = first.records.map(toStored);
  for (let round = 0; round < 3; round += 1) {
    const again = normalizeList(JSON.parse(JSON.stringify(written)));
    assert.equal(again.changed, false, `round ${round}`);
    assert.deepEqual(again.records.map(toStored), written);
  }
});

test("entradas inválidas, ids repetidos e estados desconhecidos nunca são descartados nem acionáveis", () => {
  const stored = [null, 7, "texto", [1, 2], { name: "sem id", quarantinePath: "D:\\Q\\x", status: "Em quarentena" },
    { id: "dup", status: "Em quarentena", quarantinePath: "D:\\Q\\a" }, { id: "dup", status: "Restaurado", quarantinePath: "D:\\Q\\b" },
    { id: "future", v: 3, state: "archived", status: "Em quarentena", statusAtWrite: "Em quarentena", quarantinePath: "D:\\Q\\f" }];
  const { records: list, issues } = normalizeList(stored);
  assert.equal(list.length, stored.length);
  for (let index = 0; index < 4; index += 1) {
    assert.equal(list[index].state, "conflict");
    assert.deepEqual(list[index].invalidEntry, stored[index]);
  }
  assert.equal(new Set(list.map((record) => record.id)).size, list.length);
  assert.equal(list[4].state, "quarantined");
  assert.equal(list[7].state, "conflict");
  assert.equal(list[7].conflict.reason, "unknown-state");
  assert.equal(issues.filter((issue) => issue.reason === "invalid-record").length, 4);
  // A conflict keeps its status exactly as it was.
  assert.equal(toStored(list[7]).status, "Em quarentena");
  assert.equal(toStored(list[7]).v, 3);
});

test("reconciliação: estado e status contraditórios, por qualquer lado, viram conflito", () => {
  const base = { id: "r", v: 2, quarantinePath: "D:\\Q\\r", originalPath: "C:\\r" };
  const cases = [
    // [state, statusAtWrite, status] -> [state after classify, verify]
    [["quarantined", "Em quarentena", "Em quarentena"], ["quarantined", undefined]],
    [["quarantined", "Em quarentena", "Restaurado"], ["conflict", "restored"]],
    [["quarantined", "Em quarentena", "Excluido permanentemente"], ["conflict", "deleted"]],
    [["pending-move", "Movimentação pendente", "Em quarentena"], ["conflict", "quarantined"]],
    [["missing", "Arquivo ausente", "Em quarentena"], ["conflict", "quarantined"]],
    // Not a change 1.14.1 makes:
    [["deleted", "Excluido permanentemente", "Em quarentena"], ["conflict", undefined]],
    [["restored", "Restaurado", "Em quarentena"], ["conflict", undefined]],
    [["quarantined", "Em quarentena", "Qualquer coisa"], ["conflict", undefined]],
    // statusAtWrite matches status but not state (edited by hand):
    [["restored", "Em quarentena", "Em quarentena"], ["conflict", undefined]]
  ];
  for (const [[state, statusAtWrite, status], [expected, verify]] of cases) {
    const result = classify({ ...base, state, statusAtWrite, status });
    assert.equal(result.record.state, expected, `${state}/${status}`);
    assert.equal(result.verify, verify, `${state}/${status}`);
  }
  // Disk evidence decides the verified ones.
  const present = { isSymbolicLink: () => false };
  const matches = () => true;
  assert.equal(verifyTransition(base, "restored", null, matches), true);
  assert.equal(verifyTransition(base, "restored", present, matches), false);
  assert.equal(verifyTransition({ ...base, quarantineIdentity: [1] }, "quarantined", present, () => false), false);
  assert.equal(verifyTransition(base, "quarantined", null, matches), false);
});

// ---- On disk, with the current code ---------------------------------------------

test("primeira gravação no formato 2 guarda antes uma cópia íntegra dos registros antigos; depois não grava à toa", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt", "b.txt"]);
  const legacy = await loadQuarantineHandlers(world.userData, [], { mainFile: legacySource().mainFile });
  assert.equal((await legacy("move", { path: files["a.txt"], scanId: "latest" })).ok, true);
  const legacyBytes = await fs.readFile(path.join(world.userData, "quarantine.json"));
  assert.equal(JSON.parse(legacyBytes)[0].v, undefined);

  const current = await loadQuarantineHandlers(world.userData, []);
  const listed = await current("list");
  assert.equal(listed[0].state, "quarantined");
  assert.equal(listed[0].kind, "file");
  const copies = recoveryCopies(world);
  assert.equal(copies.length, 1);
  assert.deepEqual(await fs.readFile(path.join(world.userData, "Recovery", copies[0])), legacyBytes);
  const migrated = await fs.readFile(path.join(world.userData, "quarantine.json"));
  assert.equal(JSON.parse(migrated)[0].v, 2);

  // Idempotent: nothing to change, nothing written, no second copy.
  const before = (await fs.stat(path.join(world.userData, "quarantine.json"))).mtimeMs;
  await current("list");
  await current("list");
  assert.deepEqual(await fs.readFile(path.join(world.userData, "quarantine.json")), migrated);
  assert.equal((await fs.stat(path.join(world.userData, "quarantine.json"))).mtimeMs, before);
  assert.equal(recoveryCopies(world).length, 1);

  // End to end on migrated records: move, restore.
  const moved = await current("move", { path: files["b.txt"], scanId: "latest" });
  assert.equal(moved.ok, true);
  assert.equal(moved.value.state, "quarantined");
  const restored = await current("restore", byOriginal(await current("list"), files["a.txt"]).id);
  assert.equal(restored.ok, true);
  assert.equal(await fs.readFile(files["a.txt"], "utf8"), "content of a.txt");
});

test("sem a cópia dos registros antigos, nada é gravado no formato novo", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt"]);
  const legacy = await loadQuarantineHandlers(world.userData, [], { mainFile: legacySource().mainFile });
  await legacy("move", { path: files["a.txt"], scanId: "latest" });
  // The legacy record must change (missing item) for a write to be due.
  await fs.rm(path.join(world.quarantine), { recursive: true });
  await fs.mkdir(world.quarantine);
  const legacyBytes = await fs.readFile(path.join(world.userData, "quarantine.json"));
  const failing = await loadQuarantineHandlers(world.userData, [], {
    fsOverrides: { link: async () => { throw Object.assign(new Error("simulated"), { code: "EIO" }); } }
  });
  await assert.rejects(failing("list"), /cópia dos registros anteriores/);
  assert.deepEqual(await fs.readFile(path.join(world.userData, "quarantine.json")), legacyBytes);
  assert.equal(recoveryCopies(world).length, 0);
  const working = await loadQuarantineHandlers(world.userData, []);
  assert.equal((await working("list"))[0].state, "missing");
  assert.equal(recoveryCopies(world).length, 1);
});

test("falha ao gravar ou trocar o arquivo depois da cópia mantém os registros antigos e a cópia", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt"]);
  const legacy = await loadQuarantineHandlers(world.userData, [], { mainFile: legacySource().mainFile });
  await legacy("move", { path: files["a.txt"], scanId: "latest" });
  await fs.rm(world.quarantine, { recursive: true });
  await fs.mkdir(world.quarantine);
  const legacyBytes = await fs.readFile(path.join(world.userData, "quarantine.json"));
  for (const fsOverrides of [
    { rename: async () => { throw Object.assign(new Error("simulated"), { code: "EIO" }); } },
    { open: async (file, ...rest) => (/\.tmp$/.test(String(file)) ? Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" })) : fs.open(file, ...rest)) }
  ]) {
    const failing = await loadQuarantineHandlers(world.userData, [], { fsOverrides });
    await assert.rejects(failing("list"));
    assert.deepEqual(await fs.readFile(path.join(world.userData, "quarantine.json")), legacyBytes);
  }
  assert.equal(recoveryCopies(world).length, 1);
  assert.deepEqual(await fs.readFile(path.join(world.userData, "Recovery", recoveryCopies(world)[0])), legacyBytes);
  assert.deepEqual(fsSync.readdirSync(world.userData).filter((name) => name.endsWith(".tmp")), []);
});

test("migração interrompida por morte real do processo: arquivo antigo ou novo, sempre com a cópia antes do novo", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt", "b.txt", "c.txt"]);
  const legacy = await loadQuarantineHandlers(world.userData, [], { mainFile: legacySource().mainFile });
  for (const name of Object.keys(files)) await legacy("move", { path: files[name], scanId: "latest" });
  await fs.rm(byOriginal(await legacy("list"), files["c.txt"]).quarantinePath);
  const legacyBytes = await fs.readFile(path.join(world.userData, "quarantine.json"));
  const ids = JSON.parse(legacyBytes).map((record) => record.id).sort();
  let sawNew = 0;
  for (let round = 0; round < 10; round += 1) {
    await fs.writeFile(path.join(world.userData, "quarantine.json"), legacyBytes);
    await fs.rm(path.join(world.userData, "Recovery"), { recursive: true, force: true });
    const child = startNode("migration-child.js", [world.userData], /^READY/);
    await child.matched;
    await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 120)));
    await kill(child);
    const bytes = await fs.readFile(path.join(world.userData, "quarantine.json"));
    const stored = JSON.parse(bytes);
    assert.deepEqual(stored.map((record) => record.id).sort(), ids, `round ${round}`);
    if (!bytes.equals(legacyBytes)) {
      sawNew += 1;
      assert.ok(stored.every((record) => record.v === 2), `round ${round}`);
      const copies = recoveryCopies(world);
      assert.equal(copies.length, 1, `round ${round}: copy before the new format`);
      assert.deepEqual(await fs.readFile(path.join(world.userData, "Recovery", copies[0])), legacyBytes);
    }
  }
  // Whatever was left, the next start finishes the migration.
  const current = await loadQuarantineHandlers(world.userData, []);
  const listed = await current("list");
  assert.equal(byOriginal(listed, files["c.txt"]).state, "missing");
  assert.equal(byOriginal(listed, files["a.txt"]).state, "quarantined");
  t.diagnostic(`rounds that reached the new format before the kill: ${sawNew}/10`);
});

// ---- Round trip with the real v1.14.1 ---------------------------------------------

test("ciclo 1.14.1 → 1.15 (F4) → 1.14.1 → 1.15 com o código real da tag", async (t) => {
  const world = await workspace(t, "f4-cycle");
  const files = await seed(world, ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]);
  const { mainFile } = legacySource();
  const old = () => loadQuarantineHandlers(world.userData, [], { mainFile, confirm: confirmed });
  const now = () => loadQuarantineHandlers(world.userData, [], { confirm: confirmed });

  // 1.14.1: moves a and b.
  let app = await old();
  for (const name of ["a.txt", "b.txt"]) assert.equal((await app("move", { path: files[name], scanId: "latest" })).ok, true);

  // 1.15: reads them, moves c, writes format 2 (after a copy).
  app = await now();
  assert.equal((await app("move", { path: files["c.txt"], scanId: "latest" })).ok, true);
  let stored = await readStored(world);
  assert.ok(stored.every((record) => record.v === 2 && record.state === "quarantined"));
  assert.equal(recoveryCopies(world).length, 1);

  // 1.14.1 again: reads format 2, restores a, deletes b, moves d, and leaves
  // `state` behind in a and b.
  app = await old();
  const oldList = await app("list");
  assert.equal(oldList.length, 3);
  assert.ok(oldList.every((record) => record.status === "Em quarentena"));
  assert.equal((await app("restore", byOriginal(oldList, files["a.txt"]).id)).ok, true);
  assert.equal((await app("deletePermanent", byOriginal(oldList, files["b.txt"]).id)).ok, true);
  assert.equal((await app("move", { path: files["d.txt"], scanId: "latest" })).ok, true);
  stored = await readStored(world);
  assert.equal(byOriginal(stored, files["a.txt"]).status, "Restaurado");
  assert.equal(byOriginal(stored, files["a.txt"]).state, "quarantined");
  assert.equal(byOriginal(stored, files["d.txt"]).v, undefined);
  // 1.14.1 kept the fields it does not know.
  assert.equal(byOriginal(stored, files["c.txt"]).statusAtWrite, "Em quarentena");

  // 1.15: the disk confirms each change of 1.14.1.
  app = await now();
  let list = await app("list");
  assert.equal(byOriginal(list, files["a.txt"]).state, "restored");
  assert.equal(byOriginal(list, files["b.txt"]).state, "deleted");
  assert.equal(byOriginal(list, files["c.txt"]).state, "quarantined");
  assert.equal(byOriginal(list, files["d.txt"]).state, "quarantined");
  assert.equal(await fs.readFile(files["a.txt"], "utf8"), "content of a.txt");
  assert.equal(recoveryCopies(world).length, 2, "a new copy before rewriting what 1.14.1 changed");
  assert.equal((await app("restore", byOriginal(list, files["d.txt"]).id)).ok, true);

  // 1.14.1 once more, then 1.15: nothing lost, nothing actionable by mistake.
  app = await old();
  const finalOld = await app("list");
  assert.equal(finalOld.length, 4);
  assert.equal(byOriginal(finalOld, files["c.txt"]).status, "Em quarentena");
  app = await now();
  list = await app("list");
  assert.deepEqual(list.map((record) => record.state).sort(), ["deleted", "quarantined", "restored", "restored"]);
  assert.equal((await app("restore", byOriginal(list, files["c.txt"]).id)).ok, true);
  assert.equal(await fs.readFile(files["c.txt"], "utf8"), "content of c.txt");
});

test("1.14.1 regrava sem os campos novos, ou muda status de forma impossível: dados preservados e ações bloqueadas", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt", "b.txt", "c.txt"], { language: "en-US" });
  const app = await loadQuarantineHandlers(world.userData, [], { confirm: confirmed });
  for (const name of Object.keys(files)) await app("move", { path: files[name], scanId: "latest" });
  await app("restore", byOriginal(await app("list"), files["c.txt"]).id);

  const stored = await readStored(world);
  // a: rewritten without the new fields (as a tool or an older version may).
  const a = byOriginal(stored, files["a.txt"]);
  for (const field of ["v", "state", "statusAtWrite", "kind"]) delete a[field];
  // b: status says restored, but the item is still in the quarantine.
  byOriginal(stored, files["b.txt"]).status = "Restaurado";
  // c: restored, then status set back to "in quarantine" (not a 1.14.1 move).
  byOriginal(stored, files["c.txt"]).status = "Em quarentena";
  await fs.writeFile(path.join(world.userData, "quarantine.json"), JSON.stringify(stored));

  const list = await app("list");
  assert.equal(byOriginal(list, files["a.txt"]).state, "quarantined");
  const b = byOriginal(list, files["b.txt"]);
  const c = byOriginal(list, files["c.txt"]);
  assert.equal(b.state, "conflict");
  assert.equal(b.conflict.reason, "disk-contradicts");
  assert.equal(b.status, "Restaurado", "a conflict keeps its status");
  assert.equal(c.state, "conflict");
  assert.equal(c.conflict.reason, "status-changed");
  for (const record of [b, c]) {
    for (const action of ["restore", "deletePermanent"]) {
      const result = await app(action, record.id);
      assert.equal(result.ok, false);
      assert.equal(result.code, "quarantine.conflict");
      assert.equal(result.error, localize("quarantine.conflict", {}, "en-US"));
      assert.notEqual(result.error, result.code);
    }
  }
  // The item behind the conflict was not touched, and cleanup keeps conflicts.
  assert.equal(await fs.readFile(b.quarantinePath, "utf8"), "content of b.txt");
  await app("cleanupRecords");
  const after = await app("list");
  assert.ok(byOriginal(after, files["b.txt"]) && byOriginal(after, files["c.txt"]));
  // Once the disk agrees (item gone), the conflict of b settles as restored.
  await fs.rename(b.quarantinePath, `${files["b.txt"]}`);
  assert.equal(byOriginal(await app("list"), files["b.txt"]).state, "restored");
});

test("1.14.1 encerrada no meio de mover e de excluir: a 1.15 retoma com as verificações de sempre", async (t) => {
  const world = await workspace(t);
  const files = await seed(world, ["a.txt"]);
  const { mainFile } = legacySource();

  // Move: the process stops after recording the intent, before moving.
  const stopMove = await loadQuarantineHandlers(world.userData, [], {
    // Only the move itself stops; the record of the intent is still saved.
    mainFile, fsOverrides: { rename: async (from, to) => (String(from).endsWith(".tmp") ? fs.rename(from, to) : Promise.reject(Object.assign(new Error("stopped"), { code: "EIO" }))) }
  });
  assert.equal((await stopMove("move", { path: files["a.txt"], scanId: "latest" })).ok, false);
  assert.equal((await readStored(world))[0].status, "Movimentação pendente");

  // Delete: a folder in the quarantine, recorded as 1.14.1 records it; its
  // deletion stops partway: the last file is held open by another program.
  const folder = path.join(world.documents, "pasta");
  const stored = path.join(world.quarantine, "9-pasta");
  await fs.mkdir(stored);
  for (const name of ["1.txt", "2.txt", "3.txt"]) await fs.writeFile(path.join(stored, name), name);
  const current = await readStored(world);
  current.unshift({ id: "folder", name: "pasta", originalPath: folder, quarantinePath: stored, quarantineRoot: world.quarantine, size: 15, movedAt: "2026-12-01T00:00:00.000Z", status: "Em quarentena", quarantineIdentity: statIdentity(await fs.lstat(stored)), type: "Pasta", scanId: "latest" });
  await fs.writeFile(path.join(world.userData, "quarantine.json"), JSON.stringify(current));
  const moved = { value: { id: "folder" } };
  const lock = lockFile(path.join(stored, "3.txt"), 4000);
  await lock.locked;
  const stopDelete = await loadQuarantineHandlers(world.userData, [], { mainFile, confirm: confirmed });
  assert.equal((await stopDelete("deletePermanent", moved.value.id)).ok, false);
  await lock.exited;
  assert.ok((await readStored(world)).some((record) => record.deletionStartedAt));
  assert.ok(fsSync.readdirSync(stored).length < 3, "part of the folder was removed");

  const app = await loadQuarantineHandlers(world.userData, [], { confirm: confirmed });
  const list = await app("list");
  // The pending move whose source is still there never happened.
  assert.equal(byOriginal(list, files["a.txt"]), undefined);
  assert.equal(await fs.readFile(files["a.txt"], "utf8"), "content of a.txt");
  // The partial deletion can only be finished, never restored.
  const partial = byOriginal(list, folder);
  assert.equal(partial.state, "quarantined");
  const restore = await app("restore", partial.id);
  assert.equal(restore.code, "quarantine.deletionInterrupted");
  assert.equal((await app("deletePermanent", partial.id)).ok, true);
  assert.equal(byOriginal(await app("list"), folder).state, "deleted");
});

// ---- Recovery, in both formats -------------------------------------------------------

for (const format of ["1.14.1", "2"]) {
  test(`recuperação de operações interrompidas com registros no formato ${format}`, async (t) => {
    const world = await workspace(t);
    const write = async (list) => fs.writeFile(path.join(world.userData, "quarantine.json"),
      JSON.stringify(format === "2" ? list.map((record) => toStored(classify(record).record)) : list));
    await seed(world, []);
    const make = async (name, content = name) => {
      const file = path.join(world.documents, name);
      await fs.writeFile(file, content);
      return file;
    };
    const entry = (id, original, quarantined, status, extra = {}) => ({ id, name: path.basename(original), originalPath: original, quarantinePath: quarantined, quarantineRoot: world.quarantine, size: 1, movedAt: "2026-01-01T00:00:00.000Z", status, type: "Arquivo", scanId: "latest", ...extra });

    // Pending move that completed on disk (same identity).
    const movedSource = await make("moved.txt");
    const movedIdentity = statIdentity(await fs.lstat(movedSource));
    const movedTarget = path.join(world.quarantine, "1-moved.txt");
    await fs.rename(movedSource, movedTarget);
    // Restore that finished on disk, record not saved.
    const doneOriginal = await make("done.txt");
    const doneIdentity = statIdentity(await fs.lstat(doneOriginal));
    // Restore interrupted after the hard link: both names, same file.
    const linkedTarget = path.join(world.quarantine, "2-linked.txt");
    await fs.writeFile(linkedTarget, "linked");
    const linkedOriginal = path.join(world.documents, "linked.txt");
    await fs.link(linkedTarget, linkedOriginal);
    const linkedIdentity = statIdentity(await fs.lstat(linkedTarget));
    // Missing item; and one that came back with another identity.
    const backTarget = path.join(world.quarantine, "3-back.txt");
    await fs.writeFile(backTarget, "other file");

    await write([
      entry("moved", movedSource, movedTarget, "Movimentação pendente", { sourceIdentity: movedIdentity }),
      entry("done", doneOriginal, path.join(world.quarantine, "4-done.txt"), "Em quarentena", { quarantineIdentity: doneIdentity }),
      entry("linked", linkedOriginal, linkedTarget, "Em quarentena", { quarantineIdentity: linkedIdentity }),
      entry("missing", path.join(world.documents, "gone.txt"), path.join(world.quarantine, "5-gone.txt"), "Em quarentena"),
      entry("back", path.join(world.documents, "back.txt"), backTarget, "Arquivo ausente", { quarantineIdentity: [1, 2, 3, 4, 5, 6] })
    ]);
    const app = await loadQuarantineHandlers(world.userData, []);
    const list = await app("list");
    const state = (id) => list.find((record) => record.id === id)?.state;
    assert.equal(state("moved"), "quarantined");
    assert.equal(state("done"), "restored");
    assert.equal(state("linked"), "restored");
    assert.equal(await fs.readFile(linkedOriginal, "utf8"), "linked");
    assert.equal(fsSync.existsSync(linkedTarget), false);
    assert.equal(state("missing"), "missing");
    // Came back, but not the same file: kept for review, not actionable.
    assert.equal(state("back"), "conflict");
    assert.equal(await fs.readFile(backTarget, "utf8"), "other file");
  });
}

test("erros estruturados: código estável, texto no idioma escolhido, nunca o código na mensagem", async (t) => {
  for (const language of ["pt-BR", "en-US"]) {
    const world = await workspace(t);
    await seed(world, [], { language });
    const app = await loadQuarantineHandlers(world.userData, []);
    await app("list");
    const missing = await app("restore", "does-not-exist");
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "quarantine.notFound");
    assert.equal(missing.error, localize("quarantine.notFound", {}, language));
    assert.ok(!missing.error.includes("quarantine.notFound"));
    const invalid = await app("path:listContents", "\\\\server\\share");
    assert.equal(invalid.code, "path.invalid");
    assert.equal(invalid.error, language === "en-US" ? "Invalid path: use a local path." : "Caminho inválido: use um caminho local.");
  }
  // Every code has a text in both languages, with the same parameters.
  const catalogs = ["pt-BR", "en-US"].map((language) => JSON.parse(fsSync.readFileSync(path.join(__dirname, "../src/renderer/i18n", `${language}.json`), "utf8")).messages);
  for (const code of codes.ERROR_CODES) {
    const texts = catalogs.map((messages) => messages[`error.${code}`]);
    assert.ok(texts.every((text) => typeof text === "string" && text.length > 0), code);
    const params = texts.map((text) => (text.match(/\{\w+\}/g) || []).sort().join());
    assert.equal(params[0], params[1], code);
  }
});
