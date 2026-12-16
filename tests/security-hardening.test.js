"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const {
  createSyncRootDetector,
  environmentRoots,
  normalizeRootPath,
  parseSyncRootsOutput,
  syncRootRelation
} = require("../src/main/sync-roots");
const {
  REJECTED_MESSAGE,
  createSenderValidator,
  guardIpcMain,
  isLocalPath,
  isRecordId,
  sanitizeDrive,
  sanitizeSettingsPatch
} = require("../src/main/ipc-guard");
const {
  findChecksumAsset,
  isAllowedUpdateUrl,
  parseChecksums,
  verifyDownloadedFile
} = require("../src/main/update-integrity");
const { directoryProtection, protectedContext } = require("../src/scanner/cleanup-context");
const { duplicateItemId } = require("../src/scanner/scanner");
const candidateSpace = require("../src/renderer/candidate-space");

const rendererPath = path.resolve(__dirname, "../src/renderer/index.html");
const rendererUrl = pathToFileURL(rendererPath).href;
const workspace = path.resolve(__dirname, "..", "tmp");

async function tempDir(t, prefix) {
  await fs.mkdir(workspace, { recursive: true });
  const dir = await fs.mkdtemp(path.join(workspace, prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

// --- Duplicate item IDs -----------------------------------------------------

test("IDs de duplicados não colidem para caminhos com o mesmo prefixo longo", () => {
  const prefix = "C:\\Users\\Pessoa\\Documents\\Projetos\\Cliente\\Entregas\\2026\\";
  const ids = new Set();
  for (let index = 0; index < 500; index += 1) ids.add(duplicateItemId(`${prefix}copia-${index}\\relatorio.pdf`));
  assert.equal(ids.size, 500);
  // Same file in different letter case is the same item on Windows.
  assert.equal(duplicateItemId("C:\\Dados\\A.txt"), duplicateItemId("c:/dados/a.TXT"));
  assert.match(duplicateItemId("C:\\Dados\\A.txt"), /^dup-file-[a-f0-9]{24}$/);
});

test("relatórios antigos com IDs repetidos são normalizados sem alterar caminhos", () => {
  const legacyId = "dup-file-QzpcVXNlcnNcUGVz";
  const result = {
    candidates: [{ id: "candidate-1", path: "C:\\A" }],
    largeFolders: [{ id: "folder-1", path: "C:\\B" }],
    duplicateGroups: [
      { items: [{ id: legacyId, path: "C:\\Users\\Pessoa\\x\\a.txt" }, { id: legacyId, path: "C:\\Users\\Pessoa\\y\\a.txt" }] },
      { items: [{ id: "candidate-1", path: "C:\\Users\\Pessoa\\z\\b.txt" }, { path: "C:\\Users\\Pessoa\\w\\b.txt" }] }
    ]
  };
  const before = JSON.stringify(result.duplicateGroups.map((group) => group.items.map((item) => item.path)));
  candidateSpace.ensureUniqueItemIds(result);
  const ids = [
    ...result.candidates.map((item) => item.id),
    ...result.largeFolders.map((item) => item.id),
    ...result.duplicateGroups.flatMap((group) => group.items.map((item) => item.id))
  ];
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(result.duplicateGroups[0].items[0].id, legacyId);
  assert.equal(JSON.stringify(result.duplicateGroups.map((group) => group.items.map((item) => item.path))), before);
  assert.equal(candidateSpace.ensureUniqueItemIds(null), null);
});

// --- Sync folder detection --------------------------------------------------

test("detecção de pastas sincronizadas só é confiável com o registro lido e caminhos íntegros", () => {
  const env = { OneDrive: "C:\\Users\\Pessoa\\OneDrive" };
  const ok = parseSyncRootsOutput(JSON.stringify({
    registryRead: true,
    roots: [{ path: "D:\\Dropbox\\", source: "syncRootManager:Dropbox" }],
    errors: []
  }), env);
  assert.equal(ok.reliable, true);
  assert.deepEqual(ok.roots.map((root) => root.path).sort(), ["C:\\Users\\Pessoa\\OneDrive", "D:\\Dropbox"]);

  assert.equal(parseSyncRootsOutput("not json", env).reliable, false);
  assert.equal(parseSyncRootsOutput("not json", env).roots.length, 1, "environment roots are kept even when unreliable");
  assert.equal(parseSyncRootsOutput(JSON.stringify({ registryRead: false, roots: [] }), env).reliable, false);
  assert.equal(parseSyncRootsOutput(JSON.stringify({ registryRead: true, roots: [{ path: "C:\\Users\\Jo\uFFFDo\\OneDrive" }] }), {}).reliable, false);
  assert.equal(parseSyncRootsOutput(JSON.stringify({ registryRead: true, roots: [{ path: "relative\\folder" }] }), {}).reliable, false);
  assert.equal(parseSyncRootsOutput(JSON.stringify({ registryRead: true, roots: { path: "E:\\Box" } }), {}).roots[0].path, "E:\\Box");

  assert.deepEqual(environmentRoots({ OneDriveCommercial: "C:\\Users\\Pessoa\\OneDrive - Empresa", Other: "C:\\x" }).map((root) => root.path), ["C:\\Users\\Pessoa\\OneDrive - Empresa"]);
  assert.equal(normalizeRootPath("D:\\Dropbox\\\\"), "D:\\Dropbox");
  assert.equal(syncRootRelation("E:\\Fotos", [{ path: "E:\\" }]), "inside", "a whole drive can be a sync root");
  assert.equal(normalizeRootPath("C:\\"), "C:\\");
  assert.equal(normalizeRootPath(""), "");
});

test("relação com pastas sincronizadas cobre item interno, a própria raiz e pastas que a contêm", () => {
  const roots = [{ path: "C:\\Users\\Pessoa\\OneDrive" }];
  assert.equal(syncRootRelation("C:\\Users\\Pessoa\\OneDrive", roots), "inside");
  assert.equal(syncRootRelation("c:/users/pessoa/onedrive/Fotos/a.jpg", roots), "inside");
  assert.equal(syncRootRelation("C:\\Users\\Pessoa", roots), "contains");
  assert.equal(syncRootRelation("C:\\Users\\Pessoa\\OneDriveBackup", roots), "");
  assert.equal(syncRootRelation("D:\\Dados", roots), "");
});

test("falha, plataforma diferente e chamadas simultâneas do detector fecham por padrão", async () => {
  let calls = 0;
  const failing = createSyncRootDetector({ platform: "win32", env: {}, runPowerShell: async () => { calls += 1; throw new Error("blocked"); } });
  assert.equal(failing.current().reliable, false, "before detection the state is unknown, never reliable");
  const [first, second] = await Promise.all([failing.detect(), failing.detect()]);
  assert.equal(first.reliable, false);
  assert.equal(first, second);
  assert.equal(calls, 1);

  const linux = createSyncRootDetector({ platform: "linux", runPowerShell: async () => "{}" });
  assert.equal((await linux.detect()).reliable, false);

  let time = 0;
  let runs = 0;
  const cached = createSyncRootDetector({
    platform: "win32",
    env: {},
    now: () => time,
    ttlMs: 1000,
    runPowerShell: async () => { runs += 1; return JSON.stringify({ registryRead: true, roots: [], errors: [] }); }
  });
  assert.equal((await cached.detect()).reliable, true);
  await cached.detect();
  assert.equal(runs, 1);
  time = 5000;
  await cached.detect();
  await cached.detect({ force: true });
  assert.equal(runs, 3);
});

test("heurísticas por nome e marcador protegem pastas sincronizadas sem depender do registro", () => {
  for (const item of [
    "C:\\Users\\Pessoa\\OneDrive\\Fotos",
    "C:\\Users\\Pessoa\\OneDrive - Empresa\\Projetos\\a.docx",
    "D:\\Dropbox (Pessoal)\\x",
    "D:\\Backups\\Google Drive\\Docs",
    "C:\\Users\\Pessoa\\iCloudDrive\\Notas",
    "C:\\Users\\Pessoa\\Nextcloud\\Projetos",
    "C:\\Users\\Pessoa\\Box\\Contratos",
    "C:\\Users\\Pessoa\\Meu Drive\\a.pdf"
  ]) assert.equal(protectedContext(item), "cloudSync", item);
  // Generic names are only treated as sync roots directly under the profile.
  assert.notEqual(protectedContext("D:\\Projetos\\box\\modelo.stl"), "cloudSync");
  assert.notEqual(protectedContext("C:\\Users\\Pessoa\\Documents\\sync\\notes.txt"), "cloudSync");
  assert.notEqual(protectedContext("D:\\Fotos\\Viagem"), "cloudSync");
  assert.equal(directoryProtection("D:\\Arquivos\\Pessoal", new Set([".dropbox", "docs"])), "cloudSync");
  assert.equal(directoryProtection("D:\\Arquivos\\Pessoal", new Set([".dropbox.cache"])), "cloudSync");
});

// --- IPC sender and parameters ---------------------------------------------

test("IPC só aceita o frame principal da janela do DiskSnoop com a página empacotada", async () => {
  const contents = { id: 1 };
  const isTrusted = createSenderValidator({ rendererPath, getWebContents: () => contents });
  const frame = (url, parent = null) => ({ sender: contents, senderFrame: { url, parent } });
  assert.equal(isTrusted(frame(`${rendererUrl}?bootTheme=dark&bootLanguage=en-US`)), true);
  assert.equal(isTrusted(frame(rendererUrl.toUpperCase().replace("FILE:", "file:"))), true);
  assert.equal(isTrusted(frame("https://example.com/")), false);
  assert.equal(isTrusted(frame(pathToFileURL(path.resolve(__dirname, "../README.md")).href)), false);
  assert.equal(isTrusted(frame(rendererUrl, { url: rendererUrl })), false, "subframes are never trusted");
  assert.equal(isTrusted({ sender: { id: 2 }, senderFrame: { url: rendererUrl, parent: null } }), false);
  assert.equal(isTrusted({ sender: contents }), false);
  assert.equal(isTrusted(null), false);
  assert.equal(createSenderValidator({ rendererPath, getWebContents: () => null })(frame(rendererUrl)), false);

  const handlers = new Map();
  const listeners = new Map();
  const rejected = [];
  const guarded = guardIpcMain({
    handle: (name, handler) => handlers.set(name, handler),
    on: (name, listener) => listeners.set(name, listener)
  }, isTrusted, { onRejected: (channel) => rejected.push(channel) });
  let ran = 0;
  guarded.handle("quarantine:deletePermanent", async () => { ran += 1; return { ok: true }; });
  guarded.on("path:isProtected", (event) => { ran += 1; event.returnValue = false; });
  assert.deepEqual(await handlers.get("quarantine:deletePermanent")(frame("https://example.com/"), "id"), { ok: false, error: REJECTED_MESSAGE });
  const syncEvent = frame("https://example.com/");
  listeners.get("path:isProtected")(syncEvent, "C:\\");
  assert.equal(syncEvent.returnValue, null);
  assert.equal(ran, 0);
  assert.deepEqual(rejected, ["quarantine:deletePermanent", "path:isProtected"]);
  assert.deepEqual(await handlers.get("quarantine:deletePermanent")(frame(rendererUrl), "id"), { ok: true });
});

test("parâmetros de IPC aceitam só caminhos locais, IDs e configurações bem formados", () => {
  for (const value of ["C:\\Users\\Pessoa", "d:/dados/a.txt", "C:\\"]) assert.equal(isLocalPath(value), true, value);
  for (const value of ["\\\\servidor\\share\\a", "\\\\?\\C:\\a", "\\\\.\\PhysicalDrive0", "relativo\\a", "C:", "C:\\a\0b", "", null, 42, {}, `C:\\${"a".repeat(33000)}`]) {
    assert.equal(isLocalPath(value), false, String(value).slice(0, 40));
  }
  assert.equal(isRecordId("1734-abc"), true);
  assert.equal(isRecordId(""), false);
  assert.equal(isRecordId(1734000000000), true);
  assert.equal(isRecordId(Number.NaN), false);
  assert.equal(isRecordId({ toString: () => "x" }), false);

  const defaults = { language: "pt-BR", oldFileDays: 90, verifyDuplicateHashes: true, ignoredPaths: [], update: { checkOnStartup: true, ignoredVersion: "" } };
  const patch = sanitizeSettingsPatch({
    language: "en-US",
    oldFileDays: "999",
    verifyDuplicateHashes: "yes",
    ignoredPaths: ["C:\\a", 5, "D:\\b\0"],
    update: { checkOnStartup: false, ignoredVersion: 3 },
    futureKey: { kept: true },
    installedRoots: ["C:\\Windows"],
    syncRootsReliable: true,
    ["__proto__"]: { polluted: true }
  }, defaults, ["installedRoots", "syncRoots", "syncRootsReliable", "appInventoryReliable"]);
  assert.deepEqual(patch, { language: "en-US", ignoredPaths: ["C:\\a"], update: { checkOnStartup: false }, futureKey: { kept: true } });
  assert.equal({}.polluted, undefined);
  assert.deepEqual(sanitizeSettingsPatch("x", defaults), {});
  assert.deepEqual(sanitizeDrive({ letter: "C:", total: "10", free: Number.NaN, extra: "x" }), { letter: "C:", name: "", type: "Unknown", fileSystem: "", total: 10, free: 0, used: 0 });
});

// --- Update integrity -------------------------------------------------------

test("atualizações só trafegam por HTTPS nos hosts do GitHub", () => {
  for (const url of [
    "https://github.com/Fish7w7/DiskSnoop/releases/download/v1.14.1/DiskSnoop.exe",
    "https://api.github.com/repos/Fish7w7/DiskSnoop/releases/latest",
    "https://objects.githubusercontent.com/github-production-release-asset/x",
    "https://release-assets.githubusercontent.com/x"
  ]) assert.equal(isAllowedUpdateUrl(url), true, url);
  for (const url of [
    "http://github.com/x",
    "https://github.com.evil.example/x",
    "https://evil.example/github.com",
    "https://user:pass@github.com/x",
    "https://github.com:8443/x",
    "file:///C:/Windows/notepad.exe",
    "not a url",
    ""
  ]) assert.equal(isAllowedUpdateUrl(url), false, url);
  assert.equal(findChecksumAsset([{ name: "DiskSnoop.exe", browser_download_url: "a" }, { name: "SHA256SUMS.txt", browser_download_url: "b" }]).browser_download_url, "b");
  assert.equal(findChecksumAsset([{ name: "SHA256SUMS.txt" }]), null);
  assert.equal(findChecksumAsset(null), null);
});

test("checksum SHA-256 recusa arquivo alterado, tamanho diferente, entrada ausente ou ambígua", async (t) => {
  const dir = await tempDir(t, "update-integrity-");
  const file = path.join(dir, "DiskSnoop-Portable.exe");
  await fs.writeFile(file, "synthetic portable build");
  const digest = crypto.createHash("sha256").update("synthetic portable build").digest("hex");
  const size = Buffer.byteLength("synthetic portable build");
  const sums = `${digest}  DiskSnoop-Portable.exe\r\n${"0".repeat(64)} *Other.exe\n`;

  assert.equal(parseChecksums(sums).get("diskSnoop-portable.exe".toLowerCase()), digest);
  assert.equal(parseChecksums(`${digest}  a.exe\n${"1".repeat(64)}  a.exe\n`).has("a.exe"), false);

  const ok = await verifyDownloadedFile({ filePath: file, assetName: "DiskSnoop-Portable.exe", expectedSize: size, checksumText: sums });
  assert.deepEqual({ ...ok }, { algorithm: "SHA-256", sha256: digest, size, verified: true });

  await assert.rejects(verifyDownloadedFile({ filePath: file, assetName: "DiskSnoop-Portable.exe", expectedSize: size + 1, checksumText: sums }), { code: "size-mismatch" });
  await assert.rejects(verifyDownloadedFile({ filePath: file, assetName: "Missing.exe", expectedSize: size, checksumText: sums }), { code: "checksum-missing" });
  await assert.rejects(verifyDownloadedFile({ filePath: file, assetName: "DiskSnoop-Portable.exe", expectedSize: size, checksumText: "" }), { code: "checksum-missing" });
  await fs.writeFile(file, "synthetic portable buil!");
  await assert.rejects(verifyDownloadedFile({ filePath: file, assetName: "DiskSnoop-Portable.exe", expectedSize: size, checksumText: sums }), { code: "checksum-mismatch" });
  await assert.rejects(verifyDownloadedFile({ filePath: dir, assetName: "DiskSnoop-Portable.exe", expectedSize: 0, checksumText: sums }), { code: "not-a-file" });
});

// --- Static configuration checks (code inspection backed by tests) ---------

test("index.html define CSP restritiva e não tem scripts inline", async () => {
  const html = await fs.readFile(rendererPath, "utf8");
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || "";
  assert.ok(csp, "CSP meta tag must exist");
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"), "CSP must come before the first script");
  for (const directive of ["default-src 'none'", "script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'", "connect-src 'self'"]) {
    assert.ok(csp.includes(directive), directive);
  }
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-(inline|eval)'/);
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/, "no inline <script> blocks");
  assert.doesNotMatch(html, /\son[a-z]+=/i, "no inline event handlers");
  for (const [, src] of html.matchAll(/<script src="\.\/([^"]+)"><\/script>/g)) {
    await fs.access(path.resolve(path.dirname(rendererPath), src));
  }
});

test("janela principal usa isolamento, sandbox e bloqueia navegação, popups e permissões", async () => {
  const main = await fs.readFile(path.resolve(__dirname, "../src/main/main.js"), "utf8");
  for (const flag of ["contextIsolation: true", "nodeIntegration: false", "sandbox: true", "webSecurity: true", "webviewTag: false", "allowRunningInsecureContent: false"]) {
    assert.ok(main.includes(flag), flag);
  }
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
  assert.match(main, /"will-navigate"[\s\S]*?preventDefault/);
  assert.match(main, /"will-attach-webview"[\s\S]*?preventDefault/);
  assert.match(main, /setPermissionRequestHandler\([^)]*\) => callback\(false\)\)/);
  assert.match(main, /requestSingleInstanceLock\(\)/);
  assert.match(main, /"second-instance"/);
  // Every IPC registration goes through the guarded wrapper.
  assert.doesNotMatch(main, /electronIpcMain\.(handle|on)\(/);
  // Every handler goes through the sender check; the outer wrapper only
  // translates AppError messages.
  assert.match(main, /const guardedIpcMain = guardIpcMain\(electronIpcMain/);
  assert.match(main, /const ipcMain = \{\s*handle: \(channel, handler\) => guardedIpcMain\.handle\(/);
  assert.match(main, /on: \(channel, listener\) => guardedIpcMain\.on\(channel, listener\)/);
  assert.equal((main.match(/electronIpcMain/g) || []).length, 2);
});
