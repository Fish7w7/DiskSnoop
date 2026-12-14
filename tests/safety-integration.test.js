const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");

const {
  assertPermanentDeletionAllowed,
  canMoveToQuarantineByPolicy,
  pathProtection
} = require("../src/main/quarantine-safety");
const {
  createInstalledAppsInventory,
  parseInstalledAppsOutput
} = require("../src/main/installed-apps");
const { buildLargeFolderItem } = require("../src/scanner/scanner");
const { statIdentity } = require("../src/scanner/cleanup-context");
const { verifiedReportItem, validateLiveSource, validateQuarantinedItem } = require("../src/main/quarantine-source");

const STORE_PATH = "C:\\Users\\User\\AppData\\Local\\Packages\\Microsoft.WindowsStore_8wekyb3d8bbwe";

test("fluxo completo bloqueia pacote Store do scan ate a exclusao", () => {
  const scannedItem = buildLargeFolderItem({
    name: "Microsoft.WindowsStore_8wekyb3d8bbwe",
    path: STORE_PATH,
    size: 8 * 1024 * 1024 * 1024,
    files: 120,
    risk: "Verificar antes",
    children: []
  });

  assert.equal(scannedItem.security, "Sensivel");
  assert.equal(pathProtection(scannedItem.path).protected, true);
  assert.equal(canMoveToQuarantineByPolicy(scannedItem), false);
  assert.throws(
    () => assertPermanentDeletionAllowed({ originalPath: scannedItem.path }),
    /nao permite a exclusao permanente/
  );
});

test("falha ou resposta vazia do AppX fecha a protecao por padrao", () => {
  assert.equal(parseInstalledAppsOutput("").appxReliable, false);
  assert.equal(parseInstalledAppsOutput("invalid-json").appxReliable, false);
  const parsed = parseInstalledAppsOutput(JSON.stringify({ apps: [], appxReliable: false, appxError: "denied" }));
  assert.equal(parsed.appxReliable, false);
  assert.match(parsed.appxError, /denied/);
});

test("inventario AppX executa uma vez e reutiliza cache da sessao", async () => {
  let calls = 0;
  const inventory = createInstalledAppsInventory({
    platform: "win32",
    runPowerShell: async () => {
      calls += 1;
      return JSON.stringify({
        apps: [{ name: "Microsoft.WindowsStore", kind: "appx", packageFamilyName: "Microsoft.WindowsStore_8wekyb3d8bbwe" }],
        appxReliable: true,
        appxError: ""
      });
    }
  });

  const [first, concurrent] = await Promise.all([inventory.load(), inventory.load()]);
  const cached = await inventory.load();
  assert.equal(calls, 1);
  assert.equal(first.appxReliable, true);
  assert.equal(concurrent.apps.length, 1);
  assert.equal(cached.cached, true);
});

test("erro do PowerShell nunca vira inventario confiavel", async () => {
  const inventory = createInstalledAppsInventory({
    platform: "win32",
    runPowerShell: async () => {
      throw new Error("PowerShell timeout");
    }
  });
  const result = await inventory.load();
  assert.equal(result.appxReliable, false);
  assert.match(result.appxError, /timeout/);
});

async function createFixture(t) {
  const parent = path.join(__dirname, "..", "tmp");
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "cleanup-safety-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function reportItem(itemPath, riskLevel = "review") {
  const stat = await fs.lstat(itemPath);
  return {
    name: path.basename(itemPath),
    path: itemPath,
    riskLevel,
    kind: stat.isDirectory() ? "directory" : "file",
    size: stat.size,
    identity: statIdentity(stat)
  };
}

test("revalidação impede pai protegido, junction, hard link e arquivo substituído", async (t) => {
  const root = await createFixture(t);
  const outside = path.join(root, "Outside");
  const cache = path.join(root, "cache");
  await fs.mkdir(path.join(cache, "nested", "runtime"), { recursive: true });
  await fs.mkdir(outside);
  const source = path.join(outside, "keep.txt");
  await fs.writeFile(source, "fixture");
  await fs.writeFile(path.join(cache, "nested", "runtime", "node.exe"), "metadata only");
  await assert.rejects(validateLiveSource(await reportItem(cache)), /protegido/);
  await assert.rejects(validateLiveSource(await reportItem(path.join(cache, "nested", "runtime", "node.exe"))), /protegida/);

  await t.test("recusa junctions e links mesmo quando a origem tem identidade válida", async (subtest) => {
    const link = path.join(root, "linked");
    try {
      await fs.symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error;
      return subtest.skip(`Ambiente impediu a criação do link: ${error.code}`);
    }
    await assert.rejects(validateLiveSource(await reportItem(path.join(link, "keep.txt"))), /junction|redirecionado/);
    await assert.rejects(validateQuarantinedItem(link, { deleting: true }), /outro local|junction/);
  });
  await t.test("recusa arquivo com mais de um hard link", async (subtest) => {
    const hardLink = path.join(root, "alias.txt");
    try {
      await fs.link(source, hardLink);
    } catch (error) {
      if (!["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error;
      return subtest.skip(`Ambiente impediu a criação do link: ${error.code}`);
    }
    await assert.rejects(validateLiveSource(await reportItem(hardLink)), /hard link/);
    await fs.unlink(hardLink);
  });

  const stale = await reportItem(source);
  await fs.writeFile(source, "updated");
  await fs.utimes(source, new Date("2021-04-05"), new Date("2021-04-05"));
  await assert.rejects(validateLiveSource(stale), /mudou desde a análise/);
  assert.equal(await fs.readFile(source, "utf8"), "updated");
});

test("pasta válida é aceita e alterações num subdiretório invalidam o relatório", async (t) => {
  const root = await createFixture(t);
  const parent = path.join(root, "ProjectOutput");
  const nested = path.join(parent, "assets");
  await fs.mkdir(nested, { recursive: true });
  const original = path.join(nested, "generated.txt");
  await fs.writeFile(original, "fixture");
  const report = {
    ...(await reportItem(parent)),
    files: 1,
    size: Buffer.byteLength("fixture"),
    modifiedAt: (await fs.stat(original)).mtime.toISOString()
  };
  await assert.doesNotReject(validateLiveSource(report));
  await fs.writeFile(path.join(nested, "new.txt"), "new data");
  await assert.rejects(validateLiveSource(report), /conteúdo da pasta mudou/);
});

test("revalida dependências, distribuições gerenciadas e perfis mantendo o cache vizinho elegível", async (t) => {
  const root = await createFixture(t);
  const nodeModules = path.join(root, "Project", "node_modules");
  const dependency = path.join(nodeModules, "sample-package", "dist");
  const managed = path.join(root, "AppData", "Local", "node", "corepack", "v1", "pnpm", "test-version", "dist");
  const cef = path.join(root, "AppData", "Local", "NVIDIA Corporation", "NVIDIA App", "CefCache");
  const profile = path.join(cef, "Default");
  const cache = path.join(profile, "Cache");
  for (const folder of [dependency, managed, cache]) await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(cef, "Local State"), "{}");
  await fs.writeFile(path.join(profile, "Preferences"), "{}");
  await fs.writeFile(path.join(profile, "History"), "private");
  await fs.writeFile(path.join(dependency, "asset.js"), "component");
  await fs.writeFile(path.join(managed, "asset.js"), "component");
  const cached = path.join(cache, "index");
  await fs.writeFile(cached, "cache");
  for (const folder of [dependency, nodeModules, managed, cef, profile]) {
    await assert.rejects(validateLiveSource(await reportItem(folder, "low")), /protegido|protegida/);
  }
  const scannedCache = { ...(await reportItem(cache)), files: 1, size: 5, modifiedAt: (await fs.stat(cached)).mtime.toISOString() };
  await assert.doesNotReject(validateLiveSource(scannedCache));
});

const rendererUrl = pathToFileURL(path.resolve(__dirname, "../src/renderer/index.html")).href;

function loadQuarantineHandlers(userData, apps, { confirm = async () => ({ response: 0 }), fsOverrides, syncDetection = { roots: [], reliable: true, errors: [] }, shell = { openPath: async () => "", showItemInFolder() {} }, https, fork, version = "test", mainFile = path.resolve(__dirname, "../src/main/main.js") } = {}) {
  const requireFromMain = createRequire(mainFile);
  const handlers = new Map();
  const nativeWindow = { isDestroyed: () => false, webContents: { send() {} } };
  const electron = {
    app: {
      commandLine: { appendSwitch() {} },
      setName() {},
      setAppUserModelId() {},
      whenReady: () => ({ then() {} }),
      on() {},
      requestSingleInstanceLock: () => true,
      getPath: () => userData,
      getVersion: () => version
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    dialog: { showMessageBox: confirm },
    shell,
    nativeImage: { createFromPath() {} }
  };
  const context = {
    __dirname: path.dirname(mainFile),
    Buffer,
    URL,
    process,
    setTimeout,
    clearTimeout,
    nativeWindow,
    require(id) {
      if (id === "electron") return electron;
      if ((id === "node:https" || id === "https") && https) return https;
      if (id === "node:child_process" && fork) return { ...requireFromMain(id), fork };
      if (id === "./installed-apps") {
        return { createInstalledAppsInventory: () => ({ load: async () => ({ apps, appxReliable: true }) }) };
      }
      if (id === "node:fs/promises" && fsOverrides) return { ...fs, ...fsOverrides };
      if (id === "./sync-roots") {
        const syncRoots = requireFromMain(id);
        // A function lets a test control when detection answers.
        const detect = async () => (typeof syncDetection === "function" ? syncDetection() : syncDetection);
        return { ...syncRoots, createSyncRootDetector: () => ({ detect, current: () => (typeof syncDetection === "function" ? { roots: [], reliable: false, errors: [] } : syncDetection) }) };
      }
      return requireFromMain(id);
    }
  };
  return fs.readFile(mainFile, "utf8").then((source) => {
    vm.runInNewContext(source, context, { filename: mainFile });
    vm.runInContext("mainWindow = nativeWindow", context);
    const trusted = { sender: nativeWindow.webContents, senderFrame: { url: rendererUrl, parent: null } };
    return (channel, value, event = trusted) => handlers.get(channel.includes(":") ? channel : `quarantine:${channel}`)(event, value);
  });
}

test("IPC usa scan atual e dados verificados, serializa duplicatas e restaura sem sobrescrever", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Storage", "Quarantine");
  const documents = path.join(root, "Documents");
  const installRoot = path.join(root, "CustomInstall");
  for (const dir of [userData, quarantine, documents, installRoot]) await fs.mkdir(dir, { recursive: true });
  const file = path.join(documents, "report.txt");
  const keep = path.join(documents, "protected.txt");
  const installed = path.join(installRoot, "application.dat");
  for (const item of [file, keep, installed]) await fs.writeFile(item, "synthetic");
  const candidates = await Promise.all([reportItem(file), reportItem(keep, "protected"), reportItem(installed)]);
  const saved = {
    "settings.json": { language: "en-US", quarantinePath: quarantine },
    "history.json": [{ id: "latest" }, { id: "older" }],
    "scan-snapshots.json": [{ id: "latest", result: { cleanupVersion: 3, candidates } }]
  };
  for (const [name, data] of Object.entries(saved)) await fs.writeFile(path.join(userData, name), JSON.stringify(data));
  const invoke = await loadQuarantineHandlers(userData, [{ installLocation: installRoot }]);

  const request = { path: file, scanId: "latest", size: 999, riskLevel: "low", recommendation: "APAGAR" };
  assert.equal(verifiedReportItem({ cleanupVersion: 2, candidates }, file), null);
  assert.equal(verifiedReportItem({ cleanupVersion: 3, candidates }, path.join(documents, "REPORT.TXT")), null);
  assert.equal((await invoke("move", { ...request, scanId: "older" })).ok, false);
  assert.equal((await invoke("move", { ...request, path: keep })).ok, false);
  assert.equal((await invoke("move", { ...request, path: installed })).ok, false);
  const attempts = await Promise.all([invoke("move", request), invoke("move", request)]);
  assert.deepEqual(attempts.map((result) => result.ok), [true, false]);
  const moved = attempts[0].value;
  assert.equal(moved.size, Buffer.byteLength("synthetic"));
  const records = await invoke("list");
  assert.equal(records.length, 1);
  assert.equal(await fs.readFile(moved.quarantinePath, "utf8"), "synthetic");

  await fs.writeFile(file, "occupying destination");
  assert.equal((await invoke("restore", moved.id)).ok, false);
  assert.equal(await fs.readFile(file, "utf8"), "occupying destination");
  await fs.unlink(file);
  assert.equal((await invoke("restore", moved.id)).ok, true);
  assert.equal(await fs.readFile(file, "utf8"), "synthetic");
  assert.equal(await fs.readFile(keep, "utf8"), "synthetic");
  assert.equal(await fs.readFile(installed, "utf8"), "synthetic");
});

test("a quarentena revalida a estrutura de baixo risco e bloqueia cache de dicionários", async (t) => {
  const root = await createFixture(t);
  const profile = path.join(root, "AppData", "Roaming", "SyntheticProfile");
  const cache = path.join(profile, "Cache");
  const entry = path.join(cache, "Cache_Data", "1234abcd5678abcd_0");
  const journal = path.join(cache, "No_Vary_Search", "journal.baj");
  const dictionary = path.join(profile, "Shared Dictionary", "cache");
  for (const folder of [path.dirname(entry), path.dirname(journal), dictionary]) await fs.mkdir(folder, { recursive: true });
  for (const file of [path.join(profile, "Preferences"), path.join(profile, "History"), entry, journal]) await fs.writeFile(file, "abc");
  const report = {
    ...(await reportItem(cache, "low")),
    reasonCode: "browserCache",
    size: 6,
    files: 2,
    modifiedAt: new Date(Math.max(+(await fs.stat(entry)).mtime, +(await fs.stat(journal)).mtime)).toISOString()
  };
  await assert.doesNotReject(validateLiveSource(report));
  await fs.rename(journal, path.join(path.dirname(journal), "personal.txt"));
  await assert.rejects(validateLiveSource(report), /conteúdo da pasta mudou/);
  await assert.rejects(validateLiveSource(await reportItem(dictionary)), /protegido|protegida/);
});

test("registra intenção antes de mover e exige confirmação nativa para exclusão", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Quarantine");
  const original = path.join(root, "Documents", "sample.txt");
  const anotherOriginal = path.join(path.dirname(original), "another.txt");
  for (const folder of [userData, quarantine, path.dirname(original)]) await fs.mkdir(folder, { recursive: true });
  for (const file of [original, anotherOriginal]) await fs.writeFile(file, "synthetic");
  const recordsFile = path.join(userData, "quarantine.json");
  const candidates = await Promise.all([reportItem(original), reportItem(anotherOriginal)]);
  const saved = {
    "settings.json": { language: "en-US", quarantinePath: quarantine },
    "history.json": [{ id: "latest" }],
    "scan-snapshots.json": [{ id: "latest", result: { cleanupVersion: 3, candidates } }]
  };
  for (const [name, data] of Object.entries(saved)) await fs.writeFile(path.join(userData, name), JSON.stringify(data));

  let confirmCount = 0;
  let allowDeletion = false;
  let intent;
  const invoke = await loadQuarantineHandlers(userData, [], {
    async confirm(_window, options) {
      confirmCount += 1;
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      assert.equal(options.buttons[0], "Cancel");
      return { response: allowDeletion ? 1 : 0 };
    },
    fsOverrides: {
      async rename(from, to) {
        if (from === original) intent = JSON.parse(await fs.readFile(recordsFile, "utf8"));
        return fs.rename(from, to);
      }
    }
  });
  const moved = (await invoke("move", { path: original, scanId: "latest" })).value;
  assert.equal(intent[0].status, "Movimentação pendente");
  assert.equal(intent[0].originalPath, original);
  assert.equal(intent[0].quarantinePath, moved.quarantinePath);
  assert.equal((await invoke("deletePermanent", moved.id, { sender: {} })).ok, false);
  assert.equal(confirmCount, 0);
  assert.equal((await invoke("deletePermanent", moved.id)).value, null);
  assert.equal(await fs.readFile(moved.quarantinePath, "utf8"), "synthetic");

  // An incomplete cross-volume move can leave both copies behind.
  await fs.writeFile(original, "synthetic");
  await fs.writeFile(recordsFile, JSON.stringify(intent));
  assert.equal((await invoke("list"))[0].status, "Movimentação pendente");
  assert.equal((await invoke("cleanupRecords")).ok, true);
  assert.equal((await invoke("restore", moved.id)).ok, false);
  await fs.unlink(original);
  assert.equal((await invoke("list"))[0].status, "Em quarentena");
  allowDeletion = true;
  assert.equal((await invoke("deletePermanent", moved.id)).ok, true);
  await assert.rejects(fs.lstat(moved.quarantinePath), { code: "ENOENT" });

  const second = (await invoke("move", { path: anotherOriginal, scanId: "latest" })).value;
  await fs.rename(second.quarantinePath, second.quarantinePath + ".previous");
  await fs.writeFile(second.quarantinePath, "replacement");
  assert.equal((await invoke("deletePermanent", second.id)).ok, false);
  assert.equal(await fs.readFile(second.quarantinePath, "utf8"), "replacement");
  const recovered = (await invoke("list")).find((record) => record.recovered);
  assert.equal((await invoke("deletePermanent", recovered.id)).ok, false);
});

test("a cópia entre volumes usa destino exclusivo e preserva origens modificadas durante a cópia", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Quarantine");
  const documents = path.join(root, "Documents");
  for (const folder of [userData, quarantine, documents]) await fs.mkdir(folder, { recursive: true });
  const stable = path.join(documents, "stable.txt");
  const changing = path.join(documents, "changing.txt");
  const occupied = path.join(documents, "occupied.txt");
  const denied = path.join(documents, "denied.txt");
  const originals = [stable, changing, occupied, denied];
  for (const file of originals) await fs.writeFile(file, "synthetic");
  const candidates = await Promise.all(originals.map((file) => reportItem(file)));
  const saved = {
    "settings.json": { language: "en-US", quarantinePath: quarantine },
    "history.json": [{ id: "latest" }],
    "scan-snapshots.json": [{ id: "latest", result: { cleanupVersion: 3, candidates } }]
  };
  for (const [name, data] of Object.entries(saved)) await fs.writeFile(path.join(userData, name), JSON.stringify(data));

  const invoke = await loadQuarantineHandlers(userData, [], {
    fsOverrides: {
      async rename(from, to) {
        if (originals.includes(from)) throw Object.assign(new Error("fixture cross-device move"), { code: "EXDEV" });
        return fs.rename(from, to);
      },
      async copyFile(from, to, flags) {
        if (from === occupied) await fs.writeFile(to, "occupying destination");
        if (from === denied) throw Object.assign(new Error("fixture permission denied"), { code: "EACCES" });
        const result = await fs.copyFile(from, to, flags);
        if (from === changing) await fs.writeFile(from, "changed while copying");
        return result;
      }
    }
  });
  for (const file of [changing, occupied, denied]) {
    assert.equal((await invoke("move", { path: file, scanId: "latest" })).ok, false);
  }
  assert.equal(await fs.readFile(changing, "utf8"), "changed while copying");
  assert.equal(await fs.readFile(occupied, "utf8"), "synthetic");
  assert.equal(await fs.readFile(denied, "utf8"), "synthetic");
  const pending = (await invoke("list")).find((record) => record.originalPath === occupied);
  assert.equal(pending.status, "Movimentação pendente");
  assert.equal(await fs.readFile(pending.quarantinePath, "utf8"), "occupying destination");
  assert.equal((await invoke("list")).length, 1);

  const result = await invoke("move", { path: stable, scanId: "latest" });
  assert.equal(result.ok, true, result.error);
  assert.equal(await fs.readFile(result.value.quarantinePath, "utf8"), "synthetic");
  await assert.rejects(fs.lstat(stable), { code: "ENOENT" });
});

test("registros locais ilegíveis são preservados mesmo se a quarentena tiver arquivos", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Quarantine");
  await fs.mkdir(userData);
  await fs.mkdir(quarantine);
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "en-US", quarantinePath: quarantine }));
  const damaged = '{"truncated":';
  const recordsFile = path.join(userData, "quarantine.json");
  const fixture = path.join(quarantine, "unidentified.txt");
  await fs.writeFile(recordsFile, damaged);
  await fs.writeFile(fixture, "fixture");
  const invoke = await loadQuarantineHandlers(userData, []);
  await assert.rejects(invoke("list"), /registros existentes foram preservados/);
  assert.equal((await invoke("cleanupRecords")).ok, false);
  assert.equal(await fs.readFile(recordsFile, "utf8"), damaged);
  assert.equal(await fs.readFile(fixture, "utf8"), "fixture");
});

async function quarantineFixture(t, files) {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Storage", "Quarantine");
  const documents = path.join(root, "Documents");
  for (const dir of [userData, quarantine, documents]) await fs.mkdir(dir, { recursive: true });
  const paths = {};
  for (const [name, content] of Object.entries(files)) {
    paths[name] = path.join(documents, name);
    await fs.mkdir(path.dirname(paths[name]), { recursive: true });
    await fs.writeFile(paths[name], content);
  }
  const candidates = await Promise.all(Object.values(paths).map((item) => reportItem(item)));
  const saved = {
    "settings.json": { language: "en-US", quarantinePath: quarantine },
    "history.json": [{ id: "latest" }],
    "scan-snapshots.json": [{ id: "latest", result: { cleanupVersion: 3, candidates } }]
  };
  for (const [name, data] of Object.entries(saved)) await fs.writeFile(path.join(userData, name), JSON.stringify(data));
  return { root, userData, quarantine, documents, paths };
}

test("quarentena bloqueia pastas sincronizadas e detecção incompleta, mas a restauração continua", async (t) => {
  const { userData, documents, paths } = await quarantineFixture(t, { "report.txt": "synthetic", "notes.txt": "synthetic" });
  const detection = { roots: [], reliable: false, errors: ["registry-unavailable"] };
  const invoke = await loadQuarantineHandlers(userData, [], { syncDetection: detection });
  const request = { path: paths["report.txt"], scanId: "latest" };

  const unreliable = await invoke("move", request);
  assert.equal(unreliable.ok, false);
  assert.match(unreliable.error, /sincronizadas com a nuvem/);
  assert.equal(await fs.readFile(paths["report.txt"], "utf8"), "synthetic");

  Object.assign(detection, { reliable: true, errors: [], roots: [{ path: documents, source: "syncRootManager:Test" }] });
  const inside = await invoke("move", request);
  assert.equal(inside.ok, false);
  assert.match(inside.error, /pasta sincronizada/);
  assert.equal(await fs.readFile(paths["report.txt"], "utf8"), "synthetic");

  detection.roots = [];
  const moved = await invoke("move", request);
  assert.equal(moved.ok, true);

  // Detection failing later never traps an item in the quarantine.
  Object.assign(detection, { reliable: false, roots: [{ path: documents }] });
  assert.equal((await invoke("restore", moved.value.id)).ok, true);
  assert.equal(await fs.readFile(paths["report.txt"], "utf8"), "synthetic");
  assert.equal(await fs.readFile(paths["notes.txt"], "utf8"), "synthetic");
});

test("pasta com nome de cliente de sincronização é recusada mesmo sem registro", async (t) => {
  const root = await createFixture(t);
  const synced = path.join(root, "OneDrive - Empresa", "Projetos");
  await fs.mkdir(synced, { recursive: true });
  await fs.writeFile(path.join(synced, "plano.docx"), "synthetic");
  await assert.rejects(validateLiveSource(await reportItem(path.join(synced, "plano.docx"))), /protegid/);
  const marked = path.join(root, "Pessoal");
  await fs.mkdir(marked);
  await fs.writeFile(path.join(marked, ".dropbox"), "{}");
  await fs.writeFile(path.join(marked, "a.txt"), "synthetic");
  await assert.rejects(validateLiveSource(await reportItem(marked)), /protegid/);
  assert.equal(await fs.readFile(path.join(synced, "plano.docx"), "utf8"), "synthetic");
});

test("IPC recusa remetente não confiável e caminhos inválidos sem tocar arquivos", async (t) => {
  const { userData, documents, paths } = await quarantineFixture(t, { "report.txt": "synthetic" });
  const opened = [];
  const revealed = [];
  const invoke = await loadQuarantineHandlers(userData, [], {
    shell: { openPath: async (item) => { opened.push(item); return ""; }, showItemInFolder: (item) => revealed.push(item) }
  });
  const untrusted = { sender: {}, senderFrame: { url: "https://example.com/", parent: null } };
  assert.equal((await invoke("move", { path: paths["report.txt"], scanId: "latest" }, untrusted)).ok, false);
  assert.equal((await invoke("path:open", documents, untrusted)).ok, false);
  assert.equal(await fs.readFile(paths["report.txt"], "utf8"), "synthetic");

  for (const bad of [null, 42, { path: "C:\\x" }, { path: "\\\\server\\share\\x", scanId: "latest" }, { path: "relative.txt", scanId: "latest" }]) {
    assert.equal((await invoke("move", bad)).ok, false);
  }
  for (const bad of [null, {}, ["id"], ""]) assert.equal((await invoke("restore", bad)).ok, false);

  // Folders open; files are only revealed in Explorer, never executed.
  assert.equal((await invoke("path:open", documents)).ok, true);
  const fileResult = await invoke("path:open", paths["report.txt"]);
  assert.equal(fileResult.ok, true);
  assert.equal(fileResult.revealed, true);
  assert.equal((await invoke("path:open", "\\\\server\\share")).ok, false);
  assert.equal((await invoke("path:open", path.join(documents, "missing.exe"))).ok, false);
  assert.deepEqual([...opened], [documents]);
  assert.deepEqual([...revealed], [paths["report.txt"]]);
});

test("restaura registros das primeiras versões sem identidade, raiz nem scan", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Storage", "Quarantine");
  const documents = path.join(root, "Documents");
  for (const dir of [userData, quarantine, documents]) await fs.mkdir(dir, { recursive: true });
  const v1Target = path.join(quarantine, "1700000000000-a1b2c3d4-old.txt");
  const v2Target = path.join(quarantine, "1710000000000-e5f6a7b8-mid");
  await fs.writeFile(v1Target, "legacy v1");
  await fs.mkdir(v2Target);
  await fs.writeFile(path.join(v2Target, "inner.txt"), "legacy v2");
  const records = [
    // Shape written by the first release.
    { id: "1700000000000-a1b2c3d4", name: "old.txt", originalPath: path.join(documents, "old.txt"), quarantinePath: v1Target, size: 9, movedAt: "2024-01-01T00:00:00.000Z", status: "Em quarentena", type: "Arquivo" },
    // Later shape: root and scan, still without identities.
    { id: "1710000000000-e5f6a7b8", name: "mid", originalPath: path.join(documents, "mid"), quarantinePath: v2Target, quarantineRoot: quarantine, scanId: "gone", size: 9, movedAt: "2025-01-01T00:00:00.000Z", status: "Em quarentena", type: "Pasta" }
  ];
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "pt-BR", quarantinePath: quarantine }));
  await fs.writeFile(path.join(userData, "quarantine.json"), JSON.stringify(records));
  const invoke = await loadQuarantineHandlers(userData, []);

  const listed = JSON.parse(JSON.stringify(await invoke("list")));
  assert.deepEqual(listed.map((record) => [record.id, record.status]), [["1700000000000-a1b2c3d4", "Em quarentena"], ["1710000000000-e5f6a7b8", "Em quarentena"]]);
  assert.equal(listed[0].quarantineRoot, quarantine, "the missing root is filled in, nothing else changes");

  await fs.writeFile(path.join(documents, "old.txt"), "user's new file");
  assert.equal((await invoke("restore", "1700000000000-a1b2c3d4")).ok, false);
  assert.equal(await fs.readFile(path.join(documents, "old.txt"), "utf8"), "user's new file");
  assert.equal(await fs.readFile(v1Target, "utf8"), "legacy v1");
  await fs.unlink(path.join(documents, "old.txt"));

  assert.equal((await invoke("restore", "1700000000000-a1b2c3d4")).ok, true);
  assert.equal((await invoke("restore", "1710000000000-e5f6a7b8")).ok, true);
  assert.equal(await fs.readFile(path.join(documents, "old.txt"), "utf8"), "legacy v1");
  assert.equal(await fs.readFile(path.join(documents, "mid", "inner.txt"), "utf8"), "legacy v2");
  const after = JSON.parse(await fs.readFile(path.join(userData, "quarantine.json"), "utf8"));
  assert.deepEqual(after.map((record) => record.status), ["Restaurado", "Restaurado"]);
  assert.equal(after[0].type, "Arquivo", "legacy fields are kept");
});

test("recupera estados deixados por interrupções durante mover e gravar registros", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Storage", "Quarantine");
  const documents = path.join(root, "Documents");
  for (const dir of [userData, quarantine, documents]) await fs.mkdir(dir, { recursive: true });
  const pending = (id, name, extra = {}) => ({
    id, name, originalPath: path.join(documents, name), quarantinePath: path.join(quarantine, `${id}-${name}`),
    quarantineRoot: quarantine, scanId: "latest", size: 9, movedAt: "2026-12-01T00:00:00.000Z", status: "Movimentação pendente", ...extra
  });

  // Interrupted before the move: the source is still in place.
  await fs.writeFile(path.join(documents, "before.txt"), "synthetic");
  // Interrupted after the move, before the record was updated.
  await fs.writeFile(path.join(documents, "after.txt"), "synthetic");
  const afterIdentity = statIdentity(await fs.lstat(path.join(documents, "after.txt")));
  await fs.rename(path.join(documents, "after.txt"), path.join(quarantine, "2-after.txt"));
  // Moved, but without a recorded identity nothing proves it is the same file.
  await fs.writeFile(path.join(quarantine, "3-unknown.txt"), "synthetic");
  // Cross-volume copy interrupted: both copies exist.
  await fs.writeFile(path.join(documents, "both.txt"), "synthetic");
  await fs.writeFile(path.join(quarantine, "5-both.txt"), "synth");
  // Restore interrupted after the hard link: same file at both paths.
  await fs.writeFile(path.join(quarantine, "6-linked.txt"), "synthetic");
  await fs.link(path.join(quarantine, "6-linked.txt"), path.join(documents, "linked.txt"));

  const records = [
    pending("1", "before.txt"),
    pending("2", "after.txt", { sourceIdentity: afterIdentity }),
    pending("3", "unknown.txt"),
    pending("4", "lost.txt"),
    pending("5", "both.txt"),
    { ...pending("6", "linked.txt"), status: "Em quarentena" }
  ];
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "pt-BR", quarantinePath: quarantine }));
  await fs.writeFile(path.join(userData, "quarantine.json"), JSON.stringify(records));
  // A crash during an atomic write leaves a temporary file next to the record list.
  await fs.writeFile(path.join(userData, "quarantine.json-00000000-0000-0000-0000-000000000000.tmp"), "[{\"truncated\":");
  const invoke = await loadQuarantineHandlers(userData, []);

  const statusOf = (list) => Object.fromEntries(list.filter((record) => !record.recovered).map((record) => [record.id, record.status]));
  const listed = JSON.parse(JSON.stringify(await invoke("list")));
  assert.deepEqual(statusOf(listed), {
    2: "Em quarentena",
    3: "Movimentação pendente",
    4: "Arquivo ausente",
    5: "Movimentação pendente",
    6: "Restaurado"
  });
  assert.equal(listed.some((record) => record.id === "1"), false, "a move that never happened leaves no record");

  // No data was lost or overwritten in any state.
  assert.equal(await fs.readFile(path.join(documents, "before.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(quarantine, "2-after.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(documents, "both.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(quarantine, "5-both.txt"), "utf8"), "synth");
  // The half-finished restore was completed: only the extra name was removed.
  assert.equal(await fs.readFile(path.join(documents, "linked.txt"), "utf8"), "synthetic");
  assert.equal((await fs.lstat(path.join(documents, "linked.txt"))).nlink, 1);
  await assert.rejects(fs.lstat(path.join(quarantine, "6-linked.txt")), { code: "ENOENT" });
  assert.equal((await invoke("restore", "2")).ok, true);
  assert.equal(await fs.readFile(path.join(documents, "after.txt"), "utf8"), "synthetic");
  assert.equal((await invoke("restore", "3")).ok, false, "pending items are never restored blindly");
});

test("atualização baixada sem verificação de integridade ou alterada depois nunca é aberta", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const updates = path.join(userData, "Updates");
  await fs.mkdir(updates, { recursive: true });
  const exe = path.join(updates, "DiskSnoop-1.14.1-portable.exe");
  await fs.writeFile(exe, "synthetic build");
  const sha256 = require("node:crypto").createHash("sha256").update("synthetic build").digest("hex");
  const opened = [];
  const writeState = (downloaded) => fs.writeFile(path.join(userData, "update-state.json"), JSON.stringify({ status: "downloaded", downloaded }));
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "pt-BR", update: { checkOnStartup: false } }));
  const invoke = await loadQuarantineHandlers(userData, [], { shell: { openPath: async (item) => { opened.push(item); return ""; }, showItemInFolder() {} } });
  const open = () => invoke("update:openDownloaded").then((value) => value, (error) => ({ ok: false, error: error.message }));

  // Downloaded by 1.14.0, which recorded no integrity data.
  await writeState({ path: exe, name: path.basename(exe), downloadedAt: "2026-12-01T00:00:00.000Z" });
  assert.equal((await open()).ok, false);
  // Recorded as verified, but the file changed afterwards.
  await writeState({ path: exe, name: path.basename(exe), integrity: { algorithm: "SHA-256", sha256: "0".repeat(64), verified: true } });
  assert.equal((await open()).ok, false);
  // Verified file outside the Updates folder.
  const outside = path.join(root, "elsewhere.exe");
  await fs.writeFile(outside, "synthetic build");
  await writeState({ path: outside, name: "elsewhere.exe", integrity: { algorithm: "SHA-256", sha256, verified: true } });
  assert.equal((await open()).ok, false);
  assert.deepEqual(opened, []);

  await writeState({ path: exe, name: path.basename(exe), integrity: { algorithm: "SHA-256", sha256, verified: true } });
  assert.equal((await open()).ok, true);
  assert.deepEqual(opened, [exe]);
});

async function recoveryFixture(t) {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  const quarantine = path.join(root, "Storage", "Quarantine");
  const documents = path.join(root, "Documents");
  for (const dir of [userData, quarantine, documents]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "pt-BR", quarantinePath: quarantine }));
  const record = (id, name, extra = {}) => ({
    id, name, originalPath: path.join(documents, name), quarantinePath: path.join(quarantine, `${id}-${name}`),
    quarantineRoot: quarantine, scanId: "latest", size: 9, movedAt: "2026-12-01T00:00:00.000Z", status: "Em quarentena", ...extra
  });
  const saveRecords = (records) => fs.writeFile(path.join(userData, "quarantine.json"), JSON.stringify(records));
  const readRecords = async () => JSON.parse(await fs.readFile(path.join(userData, "quarantine.json"), "utf8"));
  return { root, userData, quarantine, documents, record, saveRecords, readRecords };
}

test("restauração interrompida só é concluída quando os dois nomes são comprovadamente o mesmo arquivo", async (t) => {
  const { userData, quarantine, documents, record, saveRecords, readRecords } = await recoveryFixture(t);
  const write = (file, content) => fs.writeFile(file, content);
  // A: interrupted after the link, identity recorded at move time.
  await write(path.join(quarantine, "a-a.txt"), "synthetic");
  const aIdentity = statIdentity(await fs.lstat(path.join(quarantine, "a-a.txt")));
  await fs.link(path.join(quarantine, "a-a.txt"), path.join(documents, "a.txt"));
  // B: same name at the original path, but a different file (user's file).
  await write(path.join(quarantine, "b-b.txt"), "synthetic");
  const bIdentity = statIdentity(await fs.lstat(path.join(quarantine, "b-b.txt")));
  await write(path.join(documents, "b.txt"), "synthetic");
  // C: linked, but the recorded identity does not match (file changed since).
  await write(path.join(quarantine, "c-c.txt"), "synthetic");
  await fs.link(path.join(quarantine, "c-c.txt"), path.join(documents, "c.txt"));
  const cIdentity = [...statIdentity(await fs.lstat(path.join(quarantine, "c-c.txt")))];
  cIdentity[3] -= 1000;
  // D: linked, plus a third name elsewhere: more names than a restore creates.
  await write(path.join(quarantine, "d-d.txt"), "synthetic");
  await fs.link(path.join(quarantine, "d-d.txt"), path.join(documents, "d.txt"));
  await fs.link(path.join(quarantine, "d-d.txt"), path.join(documents, "d-extra.txt"));
  // E: restore finished on disk (link removed), record not saved.
  await write(path.join(quarantine, "e-e.txt"), "synthetic");
  const eIdentity = statIdentity(await fs.lstat(path.join(quarantine, "e-e.txt")));
  await fs.link(path.join(quarantine, "e-e.txt"), path.join(documents, "e.txt"));
  await fs.unlink(path.join(quarantine, "e-e.txt"));
  // F: quarantine name gone and a different file at the original path.
  await write(path.join(documents, "f.txt"), "other");
  await saveRecords([
    record("a", "a.txt", { quarantineIdentity: aIdentity }),
    record("b", "b.txt", { quarantineIdentity: bIdentity }),
    record("c", "c.txt", { quarantineIdentity: cIdentity }),
    record("d", "d.txt"),
    record("e", "e.txt", { quarantineIdentity: eIdentity }),
    record("f", "f.txt", { quarantineIdentity: eIdentity })
  ]);
  const invoke = await loadQuarantineHandlers(userData, []);

  const status = Object.fromEntries((await invoke("list")).map((item) => [item.id, item.status]));
  assert.equal(JSON.stringify(status), JSON.stringify({ a: "Restaurado", b: "Em quarentena", c: "Em quarentena", d: "Em quarentena", e: "Restaurado", f: "Arquivo ausente" }));
  // A: only the extra name went away.
  assert.equal(await fs.readFile(path.join(documents, "a.txt"), "utf8"), "synthetic");
  await assert.rejects(fs.lstat(path.join(quarantine, "a-a.txt")), { code: "ENOENT" });
  // Nothing else was removed or overwritten.
  for (const file of ["b-b.txt", "c-c.txt", "d-d.txt"]) assert.equal(await fs.readFile(path.join(quarantine, file), "utf8"), "synthetic");
  for (const file of ["b.txt", "c.txt", "d.txt", "d-extra.txt", "e.txt"]) assert.equal(await fs.readFile(path.join(documents, file), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(documents, "f.txt"), "utf8"), "other");
  assert.equal((await invoke("restore", "b")).ok, false, "an occupied original path is never overwritten");
  const saved = await readRecords();
  assert.equal(saved.find((item) => item.id === "a").recoveredRestore, true);
  // Running the reconciliation again changes nothing.
  assert.equal(JSON.stringify(Object.fromEntries((await invoke("list")).map((item) => [item.id, item.status]))), JSON.stringify(status));
});

test("movimentação entre volumes interrompida descarta só a cópia redundante com a origem intacta", async (t) => {
  const { userData, quarantine, documents, record, saveRecords } = await recoveryFixture(t);
  await fs.writeFile(path.join(documents, "intact.txt"), "synthetic");
  const intactIdentity = statIdentity(await fs.lstat(path.join(documents, "intact.txt")));
  await fs.writeFile(path.join(quarantine, "1-intact.txt"), "synth");
  await fs.writeFile(path.join(documents, "changed.txt"), "synthetic");
  const changedIdentity = [...statIdentity(await fs.lstat(path.join(documents, "changed.txt")))];
  changedIdentity[3] -= 1000;
  await fs.writeFile(path.join(quarantine, "2-changed.txt"), "synthetic");
  await saveRecords([
    record("1", "intact.txt", { status: "Movimentação pendente", sourceIdentity: intactIdentity }),
    record("2", "changed.txt", { status: "Movimentação pendente", sourceIdentity: changedIdentity })
  ]);
  const invoke = await loadQuarantineHandlers(userData, []);
  const listed = await invoke("list");
  assert.equal(JSON.stringify(listed.map((item) => [item.id, item.status])), JSON.stringify([["2", "Movimentação pendente"]]));
  assert.equal(await fs.readFile(path.join(documents, "intact.txt"), "utf8"), "synthetic");
  await assert.rejects(fs.lstat(path.join(quarantine, "1-intact.txt")), { code: "ENOENT" });
  // Source differs from what was analysed: both copies stay.
  assert.equal(await fs.readFile(path.join(documents, "changed.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(quarantine, "2-changed.txt"), "utf8"), "synthetic");
});

test("exclusão permanente interrompida é retomada, bloqueia restauração parcial e não perde itens intactos", async (t) => {
  const { userData, quarantine, documents, record, saveRecords, readRecords } = await recoveryFixture(t);
  const { treeFootprint } = require("../src/main/quarantine-recovery");
  const makeFolder = async (name) => {
    const folder = path.join(quarantine, name);
    await fs.mkdir(path.join(folder, "sub"), { recursive: true });
    for (const file of ["a.txt", "b.txt", path.join("sub", "c.txt")]) await fs.writeFile(path.join(folder, file), "abc");
    return folder;
  };
  // P: deletion interrupted after removing part of the tree.
  const partial = await makeFolder("p-Projeto");
  const partialIntent = { deletionStartedAt: "2026-12-10T00:00:00.000Z", deletionIdentity: statIdentity(await fs.lstat(partial)), deletionFootprint: await treeFootprint(partial) };
  await fs.unlink(path.join(partial, "sub", "c.txt"));
  await fs.rmdir(path.join(partial, "sub"));
  // U: intent saved, then the app stopped before removing anything.
  const untouched = await makeFolder("u-Fotos");
  const untouchedIntent = { deletionStartedAt: "2026-12-10T00:00:00.000Z", deletionIdentity: statIdentity(await fs.lstat(untouched)), deletionFootprint: await treeFootprint(untouched) };
  // D: everything removed, final status not saved.
  const done = await makeFolder("d-Antigo");
  const doneIntent = { deletionStartedAt: "2026-12-10T00:00:00.000Z", deletionIdentity: statIdentity(await fs.lstat(done)), deletionFootprint: await treeFootprint(done) };
  await fs.rm(done, { recursive: true });
  await saveRecords([
    record("p", "Projeto", { ...partialIntent, size: 9, type: "Pasta" }),
    record("u", "Fotos", { ...untouchedIntent, size: 9, type: "Pasta" }),
    record("d", "Antigo", { ...doneIntent, size: 9, type: "Pasta" })
  ]);
  let allow = false;
  const invoke = await loadQuarantineHandlers(userData, [], { confirm: async () => ({ response: allow ? 1 : 0 }) });

  const listed = await invoke("list");
  assert.equal(JSON.stringify(listed.map((item) => [item.id, item.status, Boolean(item.deletionStartedAt)])),
    JSON.stringify([["p", "Em quarentena", true], ["u", "Em quarentena", false], ["d", "Excluido permanentemente", true]]));
  const partialRestore = await invoke("restore", "p");
  assert.equal(partialRestore.ok, false);
  assert.match(partialRestore.error, /exclusão permanente deste item foi iniciada/);
  assert.equal(await fs.readFile(path.join(partial, "a.txt"), "utf8"), "abc");

  // The intact folder can be restored again.
  assert.equal((await invoke("restore", "u")).ok, true);
  assert.equal(await fs.readFile(path.join(documents, "Fotos", "sub", "c.txt"), "utf8"), "abc");

  // Finishing the interrupted deletion still requires the native confirmation.
  assert.equal((await invoke("deletePermanent", "p")).value, null);
  assert.equal(await fs.readFile(path.join(partial, "a.txt"), "utf8"), "abc");
  allow = true;
  assert.equal((await invoke("deletePermanent", "p")).ok, true);
  await assert.rejects(fs.lstat(partial), { code: "ENOENT" });
  assert.equal((await readRecords()).find((item) => item.id === "p").status, "Excluido permanentemente");
});

test("exclusão permanente grava a intenção antes de remover e uma pasta substituída nunca é apagada", async (t) => {
  const { userData, quarantine, record, saveRecords, readRecords } = await recoveryFixture(t);
  const folder = path.join(quarantine, "x-Pasta");
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "a.txt"), "abc");
  const identity = statIdentity(await fs.lstat(folder));
  // Each save of quarantine.json is inspected: when the intent is first written,
  // nothing may have been removed yet.
  const savesWithIntent = [];
  const invoke = await loadQuarantineHandlers(userData, [], {
    confirm: async () => ({ response: 1 }),
    fsOverrides: {
      async rename(from, to) {
        if (path.basename(to) === "quarantine.json") {
          const pending = JSON.parse(await fs.readFile(from, "utf8"))[0];
          if (pending?.deletionStartedAt && pending.status === "Em quarentena") {
            savesWithIntent.push({ folderIntact: await fs.readFile(path.join(folder, "a.txt"), "utf8").then(() => true, () => false), pending });
          }
        }
        return fs.rename(from, to);
      }
    }
  });

  // An interrupted start, then the folder was swapped for another one.
  const intent = { deletionStartedAt: "2026-12-10T00:00:00.000Z", deletionIdentity: identity, deletionFootprint: { files: 1, folders: 1, bytes: 3 } };
  await saveRecords([record("x", "Pasta", { quarantineIdentity: identity, type: "Pasta", ...intent })]);
  await fs.rm(folder, { recursive: true });
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "other.txt"), "keep");
  const refused = await invoke("deletePermanent", "x");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /não é o mesmo/);
  assert.equal(await fs.readFile(path.join(folder, "other.txt"), "utf8"), "keep");

  // Normal deletion of a fresh item.
  await fs.rm(folder, { recursive: true });
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, "a.txt"), "abc");
  await saveRecords([record("x", "Pasta", { quarantineIdentity: statIdentity(await fs.lstat(folder)), type: "Pasta" })]);
  savesWithIntent.length = 0;
  const deleted = await invoke("deletePermanent", "x");
  assert.equal(deleted.ok, true);
  assert.equal(savesWithIntent.length, 1, "the intent is saved exactly once, before the removal");
  assert.equal(savesWithIntent[0].folderIntact, true);
  assert.deepEqual({ ...savesWithIntent[0].pending.deletionFootprint }, { files: 1, folders: 1, bytes: 3 });
  assert.equal((await readRecords())[0].status, "Excluido permanentemente");
  await assert.rejects(fs.lstat(folder), { code: "ENOENT" });
});

test("reconciliação interrompida antes de gravar os registros é retomada sem perder dados", async (t) => {
  const { userData, quarantine, documents, record, saveRecords, readRecords } = await recoveryFixture(t);
  await fs.writeFile(path.join(quarantine, "a-a.txt"), "synthetic");
  const identity = statIdentity(await fs.lstat(path.join(quarantine, "a-a.txt")));
  await fs.link(path.join(quarantine, "a-a.txt"), path.join(documents, "a.txt"));
  await saveRecords([record("a", "a.txt", { quarantineIdentity: identity })]);
  let failWrites = true;
  const invoke = await loadQuarantineHandlers(userData, [], {
    fsOverrides: {
      async rename(from, to) {
        if (failWrites && path.basename(to) === "quarantine.json") throw Object.assign(new Error("simulated crash"), { code: "EIO" });
        return fs.rename(from, to);
      }
    }
  });
  // The recovery step ran, but saving the records failed (as in a crash).
  await assert.rejects(Promise.resolve(invoke("list")).then((value) => { if (value?.ok === false) throw new Error(value.error); return value; }));
  assert.equal((await readRecords())[0].status, "Em quarentena", "the previous record file is intact");
  assert.equal(await fs.readFile(path.join(documents, "a.txt"), "utf8"), "synthetic");
  const leftovers = (await fs.readdir(userData)).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "temporary record files are cleaned up");
  failWrites = false;
  const listed = await invoke("list");
  assert.equal(listed[0].status, "Restaurado");
  assert.equal((await readRecords())[0].status, "Restaurado");
  assert.equal(await fs.readFile(path.join(documents, "a.txt"), "utf8"), "synthetic");
});

// Offline stand-in for GitHub: answers only the URLs it knows, like the real
// API and CDN, including the redirect from github.com to the asset host.
function fakeGitHub(routes) {
  const { EventEmitter } = require("node:events");
  const { Readable } = require("node:stream");
  const requested = [];
  return {
    requested,
    get(url, options, callback) {
      if (typeof options === "function") callback = options;
      const request = new EventEmitter();
      request.destroy = (error) => { if (error) process.nextTick(() => request.emit("error", error)); };
      requested.push(String(url));
      process.nextTick(() => {
        const route = routes[String(url)];
        if (!route) {
          request.emit("error", Object.assign(new Error(`getaddrinfo ENOTFOUND ${url}`), { code: "ENOTFOUND" }));
          return;
        }
        const body = Buffer.from(route.body || "");
        // The body arrives, then the connection closes a moment later, as on a
        // real network.
        let sent = false;
        const response = new Readable({
          read() {
            if (sent) return;
            sent = true;
            if (body.length) this.push(body);
            setTimeout(() => this.push(null), route.endDelayMs ?? 25);
          }
        });
        response.statusCode = route.status || 200;
        response.headers = { "content-length": String(body.length), ...(route.headers || {}) };
        callback(response);
      });
      return request;
    }
  };
}

function fakeRelease({ portable = "portable build 1.14.1", sums, extraAssets = [], redirectHost = "objects.githubusercontent.com", size, endDelayMs } = {}) {
  const sha = (text) => require("node:crypto").createHash("sha256").update(text).digest("hex");
  const base = "https://github.com/Fish7w7/DiskSnoop/releases/download/v1.14.1";
  const setup = "setup build 1.14.1";
  const checksumText = sums ?? `${sha(setup)}  DiskSnoop-Setup-1.14.1-x64.exe\n${sha("portable build 1.14.1")}  DiskSnoop-Portable-1.14.1-x64.exe\n`;
  const asset = (name, body) => ({ name, size: Buffer.byteLength(body), browser_download_url: `${base}/${name}` });
  const assets = [
    { ...asset("DiskSnoop-Portable-1.14.1-x64.exe", portable), ...(size && { size }) },
    asset("DiskSnoop-Setup-1.14.1-x64.exe", setup),
    ...(sums === null ? [] : [asset("SHA256SUMS.txt", checksumText)]),
    ...extraAssets
  ];
  const routes = {
    "https://api.github.com/repos/Fish7w7/DiskSnoop/releases": {
      body: JSON.stringify([{ id: 1, tag_name: "v1.14.1", name: "DiskSnoop 1.14.1", draft: false, prerelease: false, published_at: "2026-12-14T00:00:00Z", html_url: `${base}`, body: "notes", assets }])
    }
  };
  for (const [name, body] of [["DiskSnoop-Portable-1.14.1-x64.exe", portable], ["DiskSnoop-Setup-1.14.1-x64.exe", setup], ["SHA256SUMS.txt", checksumText]]) {
    const cdn = `https://${redirectHost}/release-asset/${name}`;
    routes[`${base}/${name}`] = { status: 302, headers: { location: cdn } };
    routes[cdn] = { body, endDelayMs };
  }
  return routes;
}

async function updateHarness(t, release, { mainFile, slowProgressWrites = false } = {}) {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(path.join(userData, "settings.json"), JSON.stringify({ language: "pt-BR", update: { checkOnStartup: false } }));
  const opened = [];
  const github = fakeGitHub(release);
  const invoke = await loadQuarantineHandlers(userData, [], {
    https: github,
    version: "1.14.0",
    mainFile,
    // Saving a "downloading" state takes longer than the final save: without
    // ordered writes, it lands last and erases the downloaded state.
    fsOverrides: slowProgressWrites ? {
      async writeFile(file, data, ...rest) {
        if (String(data).includes("\"status\": \"downloading\"")) await new Promise((resolve) => setTimeout(resolve, 60));
        return fs.writeFile(file, data, ...rest);
      }
    } : undefined,
    shell: { openPath: async (item) => { opened.push(item); return ""; }, showItemInFolder() {}, openExternal: async () => {} }
  });
  const call = (channel) => Promise.resolve(invoke(channel)).then((value) => value, (error) => ({ ok: false, error: error.message }));
  return { userData, opened, github, call };
}

test("atualização isolada: release íntegra é baixada, verificada e aberta só depois de novo hash", async (t) => {
  // No delay before the connection closes: the last progress save races the
  // final "downloaded" save, which only the serialized state writes prevent.
  const { userData, opened, github, call } = await updateHarness(t, fakeRelease({ endDelayMs: 0 }), { slowProgressWrites: true });
  const checked = await call("update:check");
  assert.equal(checked.status, "available");
  assert.equal(checked.latestVersion, "1.14.1");
  const downloaded = await call("update:download");
  assert.equal(downloaded.status, "downloaded", downloaded.error);
  assert.equal(downloaded.downloaded.integrity.verified, true);
  // Later, as when the user clicks "open": every pending save has landed.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await call("update:getState")).status, "downloaded", "the saved state still says downloaded");
  assert.equal(downloaded.downloaded.integrity.algorithm, "SHA-256");
  assert.ok(github.requested.some((url) => url.endsWith("/SHA256SUMS.txt")));
  assert.deepEqual(await fs.readdir(path.join(userData, "Updates")), [path.basename(downloaded.downloaded.path)], "no temporary download is left");

  // Replaced after the download: refused before running.
  const original = await fs.readFile(downloaded.downloaded.path);
  await fs.writeFile(downloaded.downloaded.path, "tampered after download");
  assert.equal((await call("update:openDownloaded")).ok, false);
  assert.deepEqual(opened, []);
  await fs.writeFile(downloaded.downloaded.path, original);
  assert.equal((await call("update:openDownloaded")).ok, true);
  assert.deepEqual(opened, [downloaded.downloaded.path]);
});

test("atualização isolada: arquivo adulterado, sem checksum, tamanho errado ou host não permitido é rejeitado", async (t) => {
  const cases = [
    ["adulterado", fakeRelease({ portable: "portable build 1.14.1 + malware" }), /checksum SHA-256 do arquivo baixado não confere|tamanho diferente/],
    ["sem SHA256SUMS", fakeRelease({ sums: null }), /não publica o checksum/],
    ["sem entrada para o arquivo", fakeRelease({ sums: `${"a".repeat(64)}  Other.exe\n` }), /não publica o checksum/],
    ["tamanho divergente", fakeRelease({ size: 5 }), /tamanho diferente/],
    ["redirecionamento para outro host", fakeRelease({ redirectHost: "downloads.example.net" }), /endereço não permitido/]
  ];
  for (const [label, release, expected] of cases) {
    const { userData, opened, call } = await updateHarness(t, release);
    assert.equal((await call("update:check")).status, "available", label);
    const result = await call("update:download");
    assert.notEqual(result.status, "downloaded", label);
    assert.match(String(result.error), expected, label);
    const left = await fs.readdir(path.join(userData, "Updates")).catch(() => []);
    assert.deepEqual(left, [], `${label}: nothing is kept`);
    assert.equal((await call("update:openDownloaded")).ok, false, label);
    assert.deepEqual(opened, [], label);
  }
});

test("a release com SHA256SUMS continua sendo atualização válida para o código real da 1.14.0", async (t) => {
  // The released 1.14.0 code, extracted from its tag. Skipped when the tag is
  // not available (shallow checkout).
  const { execFileSync } = require("node:child_process");
  const repo = path.resolve(__dirname, "..");
  const root = await createFixture(t);
  const oldTree = path.join(root, "v1.14.0");
  let files;
  try {
    files = execFileSync("git", ["ls-tree", "-r", "--name-only", "v1.14.0", "src"], { cwd: repo, encoding: "utf8", stdio: "pipe" }).split(/\r?\n/).filter(Boolean);
  } catch {
    t.skip("tag v1.14.0 indisponível neste checkout");
    return;
  }
  for (const file of files.filter((name) => /\.(js|json|html|css)$/.test(name))) {
    await fs.mkdir(path.join(oldTree, path.dirname(file)), { recursive: true });
    await fs.writeFile(path.join(oldTree, file), execFileSync("git", ["show", `v1.14.0:${file}`], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }));
  }
  const { userData, opened, call } = await updateHarness(t, fakeRelease(), { mainFile: path.join(oldTree, "src", "main", "main.js") });
  const checked = await call("update:check");
  assert.equal(checked.status, "available");
  assert.equal(checked.latestVersion, "1.14.1");
  assert.match(checked.asset.name, /^DiskSnoop-(Portable|Setup)-1\.14\.1-x64\.exe$/, "1.14.0 picks an executable, never the checksum list");
  const downloaded = await call("update:download");
  assert.equal(downloaded.status, "downloaded", downloaded.error);
  assert.equal((await call("update:openDownloaded")).ok, true);
  assert.equal(opened.length, 1);
  assert.ok((await fs.readFile(opened[0], "utf8")).includes("build 1.14.1"));
  assert.ok(userData);
});

test("cancelar o scan enquanto as proteções são verificadas impede que ele comece depois", async (t) => {
  const root = await createFixture(t);
  const userData = path.join(root, "AppConfig");
  await fs.mkdir(userData, { recursive: true });
  let answerDetection;
  const forks = [];
  const invoke = await loadQuarantineHandlers(userData, [], {
    syncDetection: () => new Promise((resolve) => { answerDetection = () => resolve({ roots: [], reliable: true, errors: [] }); }),
    fork: (...args) => {
      forks.push(args);
      const { EventEmitter } = require("node:events");
      return Object.assign(new EventEmitter(), { send() {}, kill() {}, connected: false });
    }
  });
  const drive = { letter: "C:", total: 1, free: 1, used: 0 };
  // Waits for the condition instead of a fixed time: the first start also
  // saves settings.json (flushed to disk), which takes longer on slow disks.
  const waitFor = async (condition, label) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (Date.now() > deadline) assert.fail(label);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const pending = invoke("scan:start", { drive });
  await waitFor(() => typeof answerDetection === "function", "the scan is waiting for detection");
  assert.deepEqual(JSON.parse(JSON.stringify(await invoke("scan:control", "cancel"))), { ok: true });
  answerDetection();
  assert.deepEqual(JSON.parse(JSON.stringify(await pending)), { ok: false });
  assert.equal(forks.length, 0, "no scanner process starts after the cancel");

  // Without a cancel, the same path does start the scanner.
  const firstAnswer = answerDetection;
  const started = invoke("scan:start", { drive });
  await waitFor(() => answerDetection !== firstAnswer, "the second scan is waiting for detection");
  answerDetection();
  assert.deepEqual(JSON.parse(JSON.stringify(await started)), { ok: true });
  assert.equal(forks.length, 1);
});

test("recuperação automática recusa caminhos indiretos, registros fora da quarentena e pastas trocadas", async (t) => {
  const { root, userData, quarantine, documents, record, saveRecords } = await recoveryFixture(t);
  const { treeFootprint } = require("../src/main/quarantine-recovery");
  // G: linked restore whose original path goes through a junction.
  const realDir = path.join(root, "RealTarget");
  await fs.mkdir(realDir, { recursive: true });
  await fs.symlink(realDir, path.join(documents, "via-junction"), "junction");
  await fs.writeFile(path.join(quarantine, "g-g.txt"), "synthetic");
  const gIdentity = statIdentity(await fs.lstat(path.join(quarantine, "g-g.txt")));
  await fs.link(path.join(quarantine, "g-g.txt"), path.join(realDir, "g.txt"));
  // H: linked pair, but the record points outside the quarantine folder.
  const elsewhere = path.join(root, "Elsewhere");
  await fs.mkdir(elsewhere, { recursive: true });
  await fs.writeFile(path.join(elsewhere, "h-h.txt"), "synthetic");
  const hIdentity = statIdentity(await fs.lstat(path.join(elsewhere, "h-h.txt")));
  await fs.link(path.join(elsewhere, "h-h.txt"), path.join(documents, "h.txt"));
  // S: deletion intent saved, then the folder was replaced by another one
  // with the same content (same footprint, different folder).
  const swapped = path.join(quarantine, "s-Notas");
  await fs.mkdir(swapped);
  await fs.writeFile(path.join(swapped, "a.txt"), "abc");
  const sIntent = { deletionStartedAt: "2026-12-10T00:00:00.000Z", deletionIdentity: statIdentity(await fs.lstat(swapped)), deletionFootprint: await treeFootprint(swapped) };
  await fs.rename(swapped, path.join(root, "Notas-original"));
  await fs.mkdir(swapped);
  await fs.writeFile(path.join(swapped, "a.txt"), "abc");
  assert.deepEqual(await treeFootprint(swapped), sIntent.deletionFootprint, "same footprint: only the identity tells them apart");

  await saveRecords([
    { ...record("g", "g.txt", { quarantineIdentity: gIdentity }), originalPath: path.join(documents, "via-junction", "g.txt") },
    { ...record("h", "h.txt", { quarantineIdentity: hIdentity }), quarantinePath: path.join(elsewhere, "h-h.txt") },
    record("s", "Notas", { ...sIntent, size: 3, type: "Pasta" })
  ]);
  const invoke = await loadQuarantineHandlers(userData, []);
  const listed = await invoke("list");
  assert.equal(JSON.stringify(listed.map((item) => [item.id, item.status, Boolean(item.deletionStartedAt)])),
    JSON.stringify([["g", "Em quarentena", false], ["h", "Em quarentena", false], ["s", "Em quarentena", true]]));
  // Nothing was removed.
  assert.equal(await fs.readFile(path.join(quarantine, "g-g.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(realDir, "g.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(elsewhere, "h-h.txt"), "utf8"), "synthetic");
  assert.equal(await fs.readFile(path.join(documents, "h.txt"), "utf8"), "synthetic");
  // The swapped folder keeps the interrupted-deletion block, and finishing the
  // deletion refuses a folder that is not the one it started on.
  assert.match((await invoke("restore", "s")).error, /exclusão permanente deste item foi iniciada/);
  const invokeConfirmed = await loadQuarantineHandlers(userData, [], { confirm: async () => ({ response: 1 }) });
  assert.match((await invokeConfirmed("deletePermanent", "s")).error, /não é o mesmo da exclusão iniciada/);
  assert.equal(await fs.readFile(path.join(swapped, "a.txt"), "utf8"), "abc");
});

test("registro de quarentena ilegível não é trocado pelo backup: operações param e o arquivo é preservado", async (t) => {
  const { userData, quarantine, record } = await recoveryFixture(t);
  await fs.writeFile(path.join(quarantine, "a-a.txt"), "synthetic");
  // A valid previous version exists, but the current file is torn.
  await fs.writeFile(path.join(userData, "quarantine.json.bak"), JSON.stringify([record("a", "a.txt")]));
  const torn = '[{"id": "a", "name": "a.txt", "status": "Em quar';
  await fs.writeFile(path.join(userData, "quarantine.json"), torn);
  const invoke = await loadQuarantineHandlers(userData, []);
  // Quarantine operations stop instead of guessing from the backup.
  await assert.rejects(Promise.resolve().then(() => invoke("list")), /registros existentes foram preservados/);
  const moved = await invoke("move", { path: path.join(quarantine, "..", "x.txt"), scanId: "s" });
  assert.equal(moved?.ok === true, false);
  assert.equal(await fs.readFile(path.join(userData, "quarantine.json"), "utf8"), torn, "the unreadable file is untouched");
  const copies = await fs.readdir(path.join(userData, "Recovery"));
  assert.equal(copies.filter((name) => name.startsWith("quarantine.json.corrupt-")).length, 1);
  assert.equal(await fs.readFile(path.join(quarantine, "a-a.txt"), "utf8"), "synthetic");
});

test("limpar o histórico remove também os backups, para que a recuperação não traga de volta o que foi limpo", async (t) => {
  const { userData } = await recoveryFixture(t);
  const invoke = await loadQuarantineHandlers(userData, []);
  const entry = { id: "scan-1", date: "2026-12-01T00:00:00.000Z", drive: "C:" };
  await fs.writeFile(path.join(userData, "history.json"), JSON.stringify([entry]));
  await fs.writeFile(path.join(userData, "scan-snapshots.json"), JSON.stringify([{ id: "scan-1", result: { id: "scan-1" } }]));
  assert.deepEqual(JSON.parse(JSON.stringify(await invoke("history:clear"))), []);
  // Later the history file is damaged: the cleared entry must not return.
  await fs.writeFile(path.join(userData, "history.json"), "[{");
  await fs.writeFile(path.join(userData, "scan-snapshots.json"), "[{");
  const history = await invoke("history:list");
  assert.ok(!JSON.stringify(history).includes("scan-1"));
});

test("histórico ilegível volta à versão anterior, com cópia do arquivo danificado", async (t) => {
  const { userData } = await recoveryFixture(t);
  const invoke = await loadQuarantineHandlers(userData, []);
  await fs.writeFile(path.join(userData, "history.json.bak"), JSON.stringify([{ id: "scan-0", date: "2026-11-01T00:00:00.000Z", drive: "C:" }]));
  await fs.writeFile(path.join(userData, "history.json"), "[{\"id\": \"scan-1\"");
  const history = await invoke("history:list");
  assert.deepEqual(history.map((item) => item.id), ["scan-0"]);
  const copies = await fs.readdir(path.join(userData, "Recovery"));
  assert.equal(copies.filter((name) => name.startsWith("history.json.corrupt-")).length, 1);
});
