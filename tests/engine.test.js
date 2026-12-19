// 1.16: the native engine (engine/, Rust) against the compatibility engine,
// its failures and the choice between them. Real scans over fixtures in tmp/.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const { ENGINE_FILE } = require("../scripts/build-engine");
const { runScanner } = require("../bench/lib/scanner-run");
const { differences } = require("../bench/lib/report-diff");
const { createNativeEngine, createFrameReader, encodeRequest, parseFolder } = require("../src/scanner/engines/native-engine");
const { readManifest, verifyEngineBinary } = require("../src/scanner/engines/engine-binary");
const { engineFilePath, listVolumes, normalizeEngineMode, parseVolumes, selectEngine } = require("../src/main/scan-engine");

const ROOT = path.join(__dirname, "..");
const SCANNER = path.join(ROOT, "src", "scanner", "scanner.js");
const MB = 1024 * 1024;
const ALL = { largeFolderSize: 1, duplicateFileSize: 1, largeFileSize: 100 * MB };
const built = fs.existsSync(ENGINE_FILE) && Boolean(readManifest());
// The CI builds the engine first: there a missing engine is a failure.
const options = { skip: !built && process.env.DISKSNOOP_REQUIRE_ENGINE !== "1" ? "engine not built (npm run build:engine)" : false };

function tempDir(t, name) {
  fs.mkdirSync(path.join(ROOT, "tmp"), { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, "tmp", `${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file, size, fill = 1) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, fill));
  return file;
}

function buildTree(t) {
  const root = tempDir(t, "engine");
  const old = Date.UTC(2024, 0, 1, 10, 20, 30) / 1000 + 0.1234567;
  write(path.join(root, "a.bin"), 300000, 2);
  fs.linkSync(path.join(root, "a.bin"), path.join(root, "b-link.bin"));
  write(path.join(root, "Ünïcode ção 日本 😀", "arquivo é.bin"), 5000, 3);
  // A lone surrogate is a valid NTFS name.
  write(path.join(root, "Ünïcode ção 日本 😀", "solto-\ud800.bin"), 10, 3);
  write(path.join(root, "vazio", "zero.txt"), 0);
  fs.mkdirSync(path.join(root, "pasta-vazia"));
  // Over 260 characters.
  let deep = path.join(root, "Longo");
  for (let level = 0; level < 6; level += 1) deep = path.join(deep, `${"segmento-longo-".repeat(4)}${level}`);
  write(path.join(deep, "fim.bin"), 7000, 4);
  // Names that Win32 paths cannot express without \\?\.
  fs.mkdirSync(path.join(root, "nomes"));
  for (const name of ["ponto.", "espaco ", "nul.txt"]) fs.writeFileSync(`\\\\?\\${path.join(root, "nomes")}\\${name}`, "x");
  // Cleanup candidates and duplicates.
  fs.utimesSync(write(path.join(root, "Temp", "sessao.tmp"), 12 * MB, 5), old, old);
  write(path.join(root, "Projeto", "package.json"), 20);
  write(path.join(root, "Projeto", "node_modules", "lib", "index.js"), 900, 6);
  write(path.join(root, "copia1", "mesmo.bin"), 4000, 7);
  write(path.join(root, "copia2", "mesmo.bin"), 4000, 7);
  fs.symlinkSync(path.join(root, "copia1"), path.join(root, "juncao"), "junction");
  // More entries than one listing buffer, and a wide tree.
  for (let index = 0; index < 900; index += 1) write(path.join(root, "muitos", `arquivo-${String(index).padStart(4, "0")}-${"n".repeat(40)}.dat`), index % 50);
  for (let index = 0; index < 120; index += 1) write(path.join(root, "largo", `p${index}`, "s", "f.txt"), index);
  return root;
}

async function scan(root, engine, extra = {}) {
  const run = await runScanner({ scannerPath: SCANNER, root, keepResult: true, settings: { ...ALL, ...extra.settings }, engine, ...extra.run });
  return run.result;
}

async function both(root, extra) {
  const node = await scan(root, undefined, extra);
  const native = await scan(root, { mode: "native" }, extra);
  assert.deepEqual([native.measurement.engine.used, native.measurement.engine.fallbackReason], ["native", ""]);
  assert.equal(node.measurement.engine.used, "node");
  return { node, native };
}

test("os dois motores produzem o mesmo relatório", options, async (t) => {
  const root = buildTree(t);
  const { node, native } = await both(root);
  assert.deepEqual(differences(node, native), []);
  assert.ok(native.files > 1000 && native.candidates.length > 0 && native.duplicateGroups.length > 0);
  assert.equal(native.measurement.hardLinkBytesExcluded, 300000);
  // Allocated: whole clusters, each file once, never invented by Node.
  assert.equal(node.measurement.allocatedBytes, null);
  assert.equal(node.measurement.allocatedBytesStatus, "notMeasured");
  assert.equal(native.measurement.allocatedBytesStatus, "exact");
  assert.ok(native.measurement.allocatedBytes >= 12 * MB && native.measurement.allocatedBytes < native.measurement.uniqueBytes + 1100 * 8192);
});

test("pastas ignoradas e scan parcial: mesmo relatório nos dois motores", options, async (t) => {
  const root = buildTree(t);
  const ignoredPaths = [path.join(root, "LARGO"), path.join(root, "copia1"), path.join(root, "muitos", "arquivo-0001")];
  const ignored = await both(root, { settings: { ignoredPaths } });
  assert.deepEqual(differences(ignored.node, ignored.native), []);
  assert.ok(!ignored.native.largeFolders.some((item) => item.path.includes("largo")));
  const partial = await both(root, { run: { includedPaths: [path.join(root, "copia1"), path.join(root, "largo"), path.join(root, "nao-existe")] } });
  assert.deepEqual(differences(partial.node, partial.native), []);
  assert.equal(partial.native.scanRoots.length, 3);
});

test("metadados idênticos aos do fs.lstat, campo a campo, com o id exato", options, async (t) => {
  const root = buildTree(t);
  const engine = createNativeEngine({ enginePath: ENGINE_FILE });
  t.after(() => engine.dispose());
  await engine.openRoot(root, fs.lstatSync(root));
  let compared = 0;
  const walk = async (dir, depth) => {
    const expected = fs.readdirSync(dir, { withFileTypes: true });
    const entries = await engine.readFolder(dir, depth);
    assert.deepEqual(entries.map((entry) => entry.name), expected.map((entry) => entry.name));
    for (const [index, entry] of entries.entries()) {
      const full = `${dir}\\${entry.name}`;
      const stat = engine.stat(full, entry);
      const real = fs.lstatSync(full);
      for (const key of ["dev", "ino", "nlink", "size", "mtimeMs", "ctimeMs", "birthtimeMs"]) {
        if (!(stat.isSymbolicLink() && key === "size")) assert.equal(stat[key], real[key], `${key} de ${full}`);
      }
      assert.equal(stat.mtime.getTime(), real.mtime.getTime());
      for (const type of ["isFile", "isDirectory", "isSymbolicLink"]) assert.equal(stat[type](), real[type](), `${type} de ${full}`);
      for (const type of ["isFile", "isDirectory"]) assert.equal(entry[type](), expected[index][type](), `${type} (listagem) de ${full}`);
      assert.equal(engine.exactStat(full, entry, stat).ino, fs.lstatSync(full, { bigint: true }).ino);
      assert.equal(stat.cloud, false);
      compared += 1;
      if (stat.isDirectory()) await walk(full, depth + 1);
    }
  };
  await walk(root, 0);
  await engine.finishRoot();
  assert.ok(compared > 1000);
  assert.ok(engine.usage().peakWorkingSetBytes > 0);
});

test("arquivo esparso: o espaço alocado é o real, não o lógico", options, async (t) => {
  const root = tempDir(t, "engine-sparse");
  const file = write(path.join(root, "esparso.bin"), 1);
  execFileSync("fsutil", ["sparse", "setflag", file]);
  fs.truncateSync(file, 64 * MB);
  const result = await scan(root, { mode: "native" });
  assert.equal(result.measurement.logicalBytes, 64 * MB);
  assert.ok(result.measurement.allocatedBytes < MB, `alocado: ${result.measurement.allocatedBytes}`);
});

test("hard links: o espaço alocado conta cada arquivo uma vez", options, async (t) => {
  const dir = tempDir(t, "engine-links");
  write(path.join(dir, "a", "um.bin"), MB);
  fs.mkdirSync(path.join(dir, "b"));
  for (const name of ["dois.bin", "tres.bin"]) fs.linkSync(path.join(dir, "a", "um.bin"), path.join(dir, "b", name));
  const { mappedBytes, measurement } = await scan(dir, { mode: "native" });
  assert.equal(mappedBytes, 3 * MB);
  assert.equal(measurement.uniqueBytes, MB);
  assert.equal(measurement.allocatedBytes, MB);
  assert.equal(measurement.allocatedBytesStatus, "exact");
});

test("conteúdo que não está no disco: protegido, sem hash, e a pasta não é aberta", options, async (t) => {
  const root = tempDir(t, "engine-cloud");
  // FILE_ATTRIBUTE_OFFLINE can be set on ordinary files.
  for (const dir of ["um", "dois"]) execFileSync("attrib", ["+O", write(path.join(root, dir, "grande.tmp"), 12 * MB, 8)]);
  write(path.join(root, "so-nuvem", "dentro.bin"), 5000);
  execFileSync("attrib", ["+O", path.join(root, "so-nuvem"), "/D"]);
  const result = await scan(root, { mode: "native" }, { settings: { largeFileSize: 10 * MB } });
  assert.equal(result.measurement.cloudFiles, 2);
  assert.equal(result.duplicateGroups.length, 0);
  assert.equal(result.files, 2);
  assert.deepEqual(result.skippedPaths, [{ path: path.join(root, "so-nuvem"), reason: "CLOUD_ONLY" }]);
  const files = result.candidates.filter((item) => item.kind === "file");
  assert.equal(files.length, 2);
  for (const item of files) assert.deepEqual([item.riskLevel, item.restrictionCode], ["protected", "cloudSync"]);
  for (const folder of result.largeFolders) assert.equal(folder.riskLevel, "protected", folder.path);
});

test("volume montado numa pasta: não é lido e aparece na lista; uma junction comum não", options, async (t) => {
  const root = tempDir(t, "engine-mount");
  write(path.join(root, "dados", "a.txt"), 10);
  fs.symlinkSync(path.join(root, "dados"), path.join(root, "juncao"), "junction");
  // The reparse point of a mounted volume, to a volume that does not exist:
  // a real one could be emptied by the cleanup of this folder.
  const mount = path.join(root, "volume");
  fs.symlinkSync("\\\\?\\Volume{00000000-0000-0000-0000-000000000001}\\", mount, "junction");
  try {
    const result = await scan(root, { mode: "native" });
    assert.equal(result.measurement.engine.used, "native");
    assert.deepEqual([result.files, result.skipped], [1, 1]);
    assert.deepEqual(result.skippedPaths, [{ path: mount, reason: "MOUNTED_VOLUME" }]);
  } finally {
    fs.rmdirSync(mount);
  }
});

test("raiz que é um volume montado: fica para o motor Node", options, async (t) => {
  const root = tempDir(t, "engine-mounted-root");
  const engine = createNativeEngine({ enginePath: ENGINE_FILE });
  t.after(() => engine.dispose());
  await assert.rejects(engine.openRoot(root, { dev: fs.lstatSync(root).dev + 1 }), { code: "ENGINE_MOUNTED_ROOT" });
});

for (const [fault, after, code] of [["exit", 0, "ENGINE_EXIT"], ["exit", 60000, "ENGINE_EXIT"], ["garbage", 60000, "ENGINE_PROTOCOL"], ["silent", 60000, "ENGINE_TIMEOUT"]]) {
  test(`falha do motor (${fault}, após ${after} bytes): recomeça no Node, sem misturar resultados`, options, async (t) => {
    const root = buildTree(t);
    const expected = await scan(root);
    process.env.ENGINE_FAULT = fault;
    process.env.ENGINE_FAULT_AFTER = String(after);
    t.after(() => { delete process.env.ENGINE_FAULT; delete process.env.ENGINE_FAULT_AFTER; });
    const result = await scan(root, { mode: "automatic" }, { run: { preload: path.join(__dirname, "helpers", "broken-engine.js") } });
    assert.deepEqual(result.measurement.engine, { requested: "automatic", used: "node", fallbackReason: code });
    assert.deepEqual(differences(expected, result), []);
    assert.equal(result.measurement.allocatedBytes, null);
  });
}

test("executável ausente, alterado ou em outro lugar nunca é iniciado", options, async (t) => {
  const dir = tempDir(t, "engine-binary");
  const copy = path.join(dir, "disksnoop-engine.exe");
  const missing = verifyEngineBinary(copy);
  await assert.rejects(missing, { code: "ENGINE_MISSING" });
  fs.copyFileSync(ENGINE_FILE, copy);
  await verifyEngineBinary(copy);
  const content = fs.readFileSync(copy);
  content[content.length - 1] ^= 1;
  fs.writeFileSync(copy, content);
  await assert.rejects(verifyEngineBinary(copy), { code: "ENGINE_INTEGRITY" });
  fs.writeFileSync(copy, Buffer.concat([fs.readFileSync(ENGINE_FILE), Buffer.from("x")]));
  await assert.rejects(verifyEngineBinary(copy), { code: "ENGINE_INTEGRITY" });
  await assert.rejects(verifyEngineBinary("disksnoop-engine.exe"), { code: "ENGINE_PATH" });
  await assert.rejects(verifyEngineBinary(path.join(dir, "outro.exe")), { code: "ENGINE_PATH" });
  await assert.rejects(verifyEngineBinary(ENGINE_FILE, null), { code: "ENGINE_NOT_BUILT" });
  // And the scan goes on with the compatibility engine.
  write(path.join(dir, "dados", "a.txt"), 10);
  const result = await scan(path.join(dir, "dados"), { mode: "native", path: copy });
  assert.deepEqual(result.measurement.engine, { requested: "native", used: "node", fallbackReason: "ENGINE_INTEGRITY" });
  assert.equal(result.files, 1);
});

test("o executável só importa funções de consulta: nada que grave, apague, mova ou use a rede", options, () => {
  const text = fs.readFileSync(ENGINE_FILE).toString("latin1");
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(ENGINE_FILE)).digest("hex"), readManifest().sha256);
  for (const name of ["NtOpenFile", "NtQueryInformationByName", "GetFileInformationByHandleEx"]) assert.ok(text.includes(name), name);
  for (const name of ["DeleteFile", "MoveFile", "ReplaceFile", "CopyFile", "RemoveDirectory", "CreateDirectory", "SetFileInformation", "NtSetInformationFile", "NtDeleteFile", "SetFileAttributes", "SetEndOfFile", "CreateHardLink", "CreateSymbolicLink", "DeviceIoControl", "CreateProcess", "ws2_32", "WS2_32", "winhttp", "WINHTTP", "wininet", "WSAStartup", "RegSetValue", "RegOpenKey", "ShellExecute"]) {
    assert.ok(!text.includes(name), `o executável contém ${name}`);
  }
  const source = fs.readFileSync(path.join(ROOT, "engine", "src", "main.rs"), "utf8") + fs.readFileSync(path.join(ROOT, "engine", "src", "win.rs"), "utf8");
  assert.doesNotMatch(source, /std::fs::(?!File::from_raw_handle)|std::net|std::process::Command/);
  assert.match(fs.readFileSync(path.join(ROOT, "engine", "Cargo.toml"), "utf8"), /\[dependencies\]\s+\[profile/);
});

function engineProcess(root) {
  const child = spawn(ENGINE_FILE, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  child.stdin.on("error", () => {});
  child.stdin.write(encodeRequest({ root, ignoredPaths: [], threads: 2 }));
  return { child, exited: new Promise((resolve) => child.on("exit", resolve)) };
}

test("o motor termina sozinho quando o processo que o iniciou some, e recusa pedidos inválidos", { ...options, timeout: 20000 }, async () => {
  // Nobody reads stdout: the engine is blocked on the pipe when stdin closes.
  const { child, exited } = engineProcess("C:\\Windows");
  await new Promise((resolve) => child.stdout.once("readable", resolve));
  child.stdin.end();
  assert.equal(await exited, 3);
  for (const bytes of [Buffer.from("nada de DSEQ aqui"), encodeRequest({ root: "relativo", ignoredPaths: [], threads: 1 }), encodeRequest({ root: "\\\\servidor\\pasta", ignoredPaths: [], threads: 1 })]) {
    const refused = spawn(ENGINE_FILE, [], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    refused.stdin.on("error", () => {});
    refused.stdin.end(bytes);
    assert.equal(await new Promise((resolve) => refused.on("exit", resolve)), 2);
  }
});

test("cancelar encerra o scanner e o motor", { ...options, timeout: 30000 }, async () => {
  let run;
  const child = await new Promise((onChild) => {
    run = runScanner({ scannerPath: SCANNER, root: "C:\\Windows", engine: { mode: "native" }, onChild });
    run.catch(() => {});
  });
  await new Promise((resolve) => child.on("message", (message) => { if (message.type === "progress" && message.payload.files > 500) resolve(); }));
  const started = Date.now();
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.send({ type: "cancel" });
  await assert.rejects(run, /cancelado/);
  await exited;
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  // The helper was a child of that scanner.
  const left = execFileSync("powershell.exe", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid} AND Name='disksnoop-engine.exe'").Count`], { encoding: "utf8" }).trim();
  assert.equal(left, "0");
});

test("leitor de quadros: pedaços de qualquer tamanho, e quadros malformados recusados", () => {
  const frames = [[3, Buffer.alloc(0)], [2, Buffer.from("abcdefgh")], [4, Buffer.alloc(24, 1)]];
  const stream = Buffer.concat(frames.flatMap(([kind, payload]) => {
    const header = Buffer.alloc(8);
    header.writeUInt32LE(payload.length, 0);
    header.writeUInt32LE(kind, 4);
    return [header, payload];
  }));
  for (const size of [1, 3, 8, 11, stream.length]) {
    const seen = [];
    const read = createFrameReader((kind, payload) => seen.push([kind, Buffer.from(payload)]));
    for (let at = 0; at < stream.length; at += size) read(stream.subarray(at, at + size));
    assert.deepEqual(seen, frames, `pedaços de ${size}`);
  }
  assert.throws(() => createFrameReader(() => {})(Buffer.alloc(8, 0xff)), { code: "ENGINE_PROTOCOL" });
  assert.throws(() => parseFolder(new ArrayBuffer(8)), { code: "ENGINE_PROTOCOL" });
  const lying = new Uint32Array(6);
  lying[2] = 1000;
  assert.throws(() => parseFolder(lying.buffer), { code: "ENGINE_PROTOCOL" });
});

test("escolha do motor", () => {
  const base = { mode: "automatic", fileSystem: "NTFS", enginePath: "C:\\x\\disksnoop-engine.exe", arch: "x64", platform: "win32" };
  assert.deepEqual(selectEngine(base), { mode: "automatic", path: base.enginePath });
  assert.deepEqual(selectEngine({ ...base, failedBefore: true }), { mode: "automatic", reason: "ENGINE_FAILED_BEFORE" });
  assert.deepEqual(selectEngine({ ...base, fileSystem: "exFAT" }), { mode: "automatic", reason: "ENGINE_FILE_SYSTEM" });
  assert.deepEqual(selectEngine({ ...base, arch: "arm64" }), { mode: "automatic", reason: "ENGINE_PLATFORM" });
  assert.deepEqual(selectEngine({ ...base, mode: "native", failedBefore: true, fileSystem: "exFAT" }), { mode: "native", path: base.enginePath });
  assert.deepEqual(selectEngine({ ...base, mode: "compatibility" }), { mode: "compatibility" });
  for (const value of [undefined, null, 3, "rust", "__proto__"]) assert.equal(normalizeEngineMode(value), "automatic");
  assert.equal(engineFilePath({ isPackaged: true, resourcesPath: "C:\\app\\resources" }), "C:\\app\\resources\\engine\\disksnoop-engine.exe");
});

test("lista de discos pelo motor: os mesmos valores do Windows", options, async () => {
  const volumes = await listVolumes(ENGINE_FILE);
  const system = volumes.find((item) => item.letter === (process.env.SystemDrive || "C:"));
  const stat = fs.statfsSync(`${system.letter}\\`);
  assert.equal(system.total, stat.blocks * stat.bsize);
  assert.ok(Math.abs(system.free - stat.bfree * stat.bsize) < 1024 * MB);
  assert.equal(system.used, system.total - system.free);
  assert.equal(system.fileSystem, "NTFS");
  assert.deepEqual(parseVolumes("C:\tNTFS\t10\t4\tMeu\tdisco\n"), [{ letter: "C:", name: "Meu\tdisco", type: "Unknown", total: 10, free: 4, used: 6, fileSystem: "NTFS" }]);
  for (const bad of ["C\tNTFS\t1\t1\t", "C:\tNTFS\tx\t1\t", "C:\tNTFS\t1\t2\t"]) assert.throws(() => parseVolumes(bad));
});
