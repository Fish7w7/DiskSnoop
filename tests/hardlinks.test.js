// F6 of 1.15: hard link accounting (measurementVersion 2). The real scanner
// runs over fixtures in tmp/ and its totals and per-folder figures are
// checked against an independent recount (BigInt lstat, no DiskSnoop code
// except the shared path normalization).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createHardLinkLedger, compareJoinedKeys, exactFolder, exactIdentity, needsBigIntStat, isReliableFileSystem } = require("../src/scanner/hardlinks");
const codes = require("../src/shared/codes");
const { pathKey } = require("../src/renderer/candidate-space");
const { runScanner } = require("../bench/lib/scanner-run");
const { legacySource } = require("./helpers/legacy-release");

const ROOT = path.join(__dirname, "..");
const SCANNER = path.join(ROOT, "src", "scanner", "scanner.js");
const KB = 1024;
const MB = 1024 * KB;
// Every folder becomes a "large folder", so its sizes are in the report.
const ALL_FOLDERS = { largeFolderSize: 1 };

// ---- independent recount --------------------------------------------------

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const stat = fs.lstatSync(full, { bigint: true });
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) walkFiles(full, out);
    else if (stat.isFile()) out.push({ path: full, size: Number(stat.size), key: stat.nlink > 1n ? `${stat.dev}:${stat.ino}` : "", nlink: Number(stat.nlink) });
  }
  return out;
}

// Totals and per-folder unique sizes as F6 defines them: the bytes of a file
// with several links in the scope belong to the link with the smallest
// normalized path.
function recount(roots) {
  const files = roots.flatMap((root) => walkFiles(root).map((file) => ({ ...file, root })));
  const winners = new Map();
  const seen = new Map();
  for (const file of files) {
    if (!file.key) continue;
    seen.set(file.key, (seen.get(file.key) || 0) + 1);
    const current = winners.get(file.key);
    if (!current || pathKey(file.path) < pathKey(current.path)) winners.set(file.key, file);
  }
  const counted = files.filter((file) => !file.key || winners.get(file.key) === file);
  const inside = (file, folder) => pathKey(file.path).startsWith(`${pathKey(folder)}\\`);
  return {
    logical: files.reduce((sum, file) => sum + file.size, 0),
    unique: counted.reduce((sum, file) => sum + file.size, 0),
    folderLogical: (folder) => files.filter((file) => inside(file, folder)).reduce((sum, file) => sum + file.size, 0),
    folderUnique: (folder) => counted.filter((file) => inside(file, folder)).reduce((sum, file) => sum + file.size, 0),
    shared: [...seen.values()].filter((count) => count > 1).length,
    outside: [...seen.entries()].filter(([key, count]) => files.find((file) => file.key === key).nlink > count).length,
    linkedPaths: files.filter((file) => file.key).length,
    largeIds: files.filter((file) => file.key && BigInt(file.key.split(":")[1]) > BigInt(Number.MAX_SAFE_INTEGER)).length
  };
}

// ---- fixture ----------------------------------------------------------------

function write(file, size, fill = 1) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(size, fill));
  return file;
}

function link(existing, newPath) {
  fs.mkdirSync(path.dirname(newPath), { recursive: true });
  fs.linkSync(existing, newPath);
}

function buildFixture(t) {
  fs.mkdirSync(path.join(ROOT, "tmp"), { recursive: true });
  const root = fs.mkdtempSync(path.join(ROOT, "tmp", "hardlinks-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Same folder: two names of one file.
  const same = write(path.join(root, "Mesma", "a.bin"), 300 * KB, 2);
  link(same, path.join(root, "Mesma", "a-copia.bin"));
  // Different folders. NTFS lists "Alfa" before "_Zeta" (upper-case order),
  // but the normalized path of "_Zeta" is smaller: the winner is found after
  // the first link was counted.
  const shared = write(path.join(root, "Alfa", "comp.dll"), 200 * KB, 3);
  link(shared, path.join(root, "_Zeta", "comp.dll"));
  link(shared, path.join(root, "Alfa", "sub", "comp-2.dll"));
  // "a b" is listed after "a", but its normalized path is smaller.
  const spaced = write(path.join(root, "Alfa", "a", "x.bin"), 64 * KB, 4);
  link(spaced, path.join(root, "Alfa", "a b", "x.bin"));
  // Link outside the scanned folders (for the partial scan).
  const outside = write(path.join(root, "Fora", "y.bin"), 128 * KB, 5);
  link(outside, path.join(root, "Alfa", "y.bin"));
  // Unicode names.
  const unicode = write(path.join(root, "Ünïcode ção 日本", "arquivo é.bin"), 96 * KB, 6);
  link(unicode, path.join(root, "Mesma", "日本 ü.bin"));
  // Path over 260 characters.
  let deep = path.join(root, "Longo");
  for (let level = 0; level < 5; level += 1) deep = path.join(deep, `${"segmento-muito-longo-".repeat(3)}${level}`);
  const long = write(path.join(deep, "longo.bin"), 80 * KB, 7);
  link(long, path.join(root, "Alfa", "longo.bin"));
  // A large old temporary file with two names: still a protected candidate.
  const old = Date.UTC(2024, 0, 1) / 1000;
  const temp = write(path.join(root, "Temp", "sessao.tmp"), 12 * MB, 8);
  fs.utimesSync(temp, old, old);
  link(temp, path.join(root, "Mesma", "sessao-copia.tmp"));
  // Plain files and a junction to a folder with links (never followed).
  write(path.join(root, "Alfa", "simples.txt"), 10 * KB, 9);
  write(path.join(root, "readme.txt"), 1 * KB, 9);
  fs.symlinkSync(path.join(root, "Alfa"), path.join(root, "Juncao"), "junction");
  // A file symbolic link needs Developer Mode or elevation; without them the
  // fixture has none and the junction covers links to other places.
  try {
    fs.symlinkSync(path.join(root, "Alfa", "comp.dll"), path.join(root, "Mesma", "atalho.dll"), "file");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
  }
  return { root, deep };
}

function folderOf(result, folder) {
  return [...result.largeFolders, ...(result.rootSummary ? [result.rootSummary] : [])].find((item) => pathKey(item.path) === pathKey(folder));
}

function scan(root, options = {}) {
  return runScanner({ scannerPath: SCANNER, root, keepResult: true, settings: ALL_FOLDERS, ...options }).then((run) => run.result);
}

// ---- ledger (unit) ------------------------------------------------------------

// The regular lstat: Number ids (rounded by Node above 2^53).
function numberStat(dev, ino, size, nlink = 2) {
  return { dev: Number(dev), ino: Number(ino), size, nlink };
}

function bigStat(dev, ino, size, nlink = 2) {
  return { dev, ino, size: BigInt(size), nlink: BigInt(nlink) };
}

// A link at dir\name of the file (dev, ino); the BigInt stat is given only
// when the scanner would read it.
function link2(file, dev, ino, size, { nlink = 2, big = bigStat(dev, ino, size, nlink) } = {}) {
  const stat = numberStat(dev, ino, size, nlink);
  return { dir: path.dirname(file), dirKey: pathKey(path.dirname(file)), name: path.basename(file), root: "C:\\r", stat, bigStat: needsBigIntStat(stat) ? big : null };
}

test("identidade exata: ids acima de 2^53 usam BigInt e não colidem", () => {
  const a = 2n ** 60n + 1n;
  const b = 2n ** 60n + 2n;
  assert.equal(Number(a), Number(b), "the same as Number: a rounded key would merge them");
  assert.equal(needsBigIntStat(numberStat(7n, a, 1)), true);
  assert.equal(needsBigIntStat(numberStat(7n, 2n ** 53n - 1n, 1)), false, "exact up to 2^53 - 1");
  assert.equal(needsBigIntStat(numberStat(7n, 2n ** 53n, 1)), true, "2^53 may be a rounded value");
  assert.deepEqual(exactIdentity(numberStat(7n, a, 1), bigStat(7n, a, 1)), { dev: 7, ino: a });
  assert.deepEqual(exactIdentity(numberStat(7n, 5n, 1), null), { dev: 7, ino: 5 });
  assert.equal(exactIdentity(numberStat(7n, a, 1), null), null, "no BigInt stat: no identity");

  const ledger = createHardLinkLedger({ reliable: true });
  assert.equal(ledger.add(link2("C:\\r\\a\\f", 7n, a, 100)), "first");
  assert.equal(ledger.add(link2("C:\\r\\b\\f", 7n, b, 100)), "first");
  assert.equal(ledger.excludedBytes, 0);
  assert.equal(ledger.add(link2("C:\\r\\c\\f", 7n, b, 100)), "deduplicated");
  assert.equal(ledger.excludedBytes, 100);
  // The same ino on another volume is another file.
  assert.equal(ledger.add(link2("C:\\r\\d\\f", 8n, b, 100)), "first");
  // A small id read as Number and a large one read as BigInt never mix.
  assert.equal(ledger.add(link2("C:\\r\\e\\f", 7n, 5n, 100)), "first");
  assert.equal(ledger.add(link2("C:\\r\\g\\f", 7n, 5n, 100)), "deduplicated");
  assert.equal(ledger.summary().trackedIdentities, 4);
});

test("identidade indisponível, inválida ou alterada não é deduplicada", () => {
  assert.equal(exactIdentity(null, null), null);
  assert.equal(exactIdentity({ dev: 0, ino: 5, size: 1, nlink: 2 }, null), null);
  assert.equal(exactIdentity({ dev: 1, ino: 0, size: 1, nlink: 2 }, null), null);
  assert.equal(exactIdentity({ dev: 1, ino: 2.5, size: 1, nlink: 2 }, null), null);
  assert.equal(exactIdentity(numberStat(1n, 2n ** 60n, 1), bigStat(0n, 2n ** 60n, 1)), null);
  assert.equal(isReliableFileSystem("NTFS"), true);
  for (const value of ["ReFS", "FAT32", "exFAT", "", undefined, "NTFS4"]) assert.equal(isReliableFileSystem(value), false, value);

  const big = 2n ** 59n + 9n;
  const ledger = createHardLinkLedger({ reliable: true });
  assert.equal(ledger.add({ ...link2("C:\\r\\a", 1n, big, 10), bigStat: null }), "unavailable", "BigInt lstat failed");
  assert.equal(ledger.add(link2("C:\\r\\b", 1n, big, 10)), "first");
  // Changed between the two lstat calls.
  assert.equal(ledger.add(link2("C:\\r\\c", 1n, big, 10, { big: bigStat(1n, big, 11) })), "unavailable");
  assert.equal(ledger.add(link2("C:\\r\\d", 1n, big, 10, { big: bigStat(1n, big, 10, 3) })), "unavailable");
  // Changed between two links of the same scan.
  assert.equal(ledger.add(link2("C:\\r\\e", 1n, big, 12)), "changed");
  assert.equal(ledger.excludedBytes, 0);
  assert.deepEqual([ledger.summary().identityUnavailable, ledger.summary().identityChanged], [3, 1]);
  assert.equal(ledger.uniqueBytesStatus(), "partial", "some paths counted without identity");

  const off = createHardLinkLedger({ reliable: false, reason: "fileSystem" });
  off.add(link2("C:\\r\\a", 1n, 9n, 10));
  off.add(link2("C:\\r\\b", 1n, 9n, 10));
  assert.equal(off.excludedBytes, 0);
  assert.equal(off.summary().identityReliable, false);
  assert.equal(off.summary().identityReason, "fileSystem");
  assert.equal(off.uniqueBytesStatus(), "notDeduplicated");
  const clean = createHardLinkLedger({ reliable: true });
  clean.add(link2("C:\\r\\a", 1n, 9n, 10));
  clean.add(link2("C:\\r\\b", 1n, 9n, 10));
  assert.equal(clean.uniqueBytesStatus(), "exact");
});

test("comparação sem montar o caminho: mesma ordem que a chave completa", () => {
  const folders = ["c:", "c:\\a", "c:\\a b", "c:\\a\\b", "c:\\_z", "c:\\alfa", "c:\\ä", "c:\\日本", "\\\\srv\\share"];
  const names = ["x", "x y", "xy", "f", "日本.bin", "a-b"];
  const pairs = folders.flatMap((dir) => names.map((name) => [dir, name]));
  for (const [dirA, nameA] of pairs) {
    for (const [dirB, nameB] of pairs) {
      const full = `${dirA}\\${nameA}` < `${dirB}\\${nameB}` ? -1 : `${dirA}\\${nameA}` > `${dirB}\\${nameB}` ? 1 : 0;
      assert.equal(Math.sign(compareJoinedKeys(dirA, nameA, dirB, nameB)), full, `${dirA}\\${nameA} vs ${dirB}\\${nameB}`);
    }
  }
  assert.equal(pathKey(path.join("C:\\A b", "X.bin")), `${pathKey("C:\\A b")}\\x.bin`, "folder key + name = file key");
  assert.equal(pathKey(path.join("C:\\", "X.bin")), `${pathKey("C:\\")}\\x.bin`, "also at the drive root");
});

test("caminhos diferentes com a mesma chave: desempate pelo caminho como escrito, débitos por pasta exata", () => {
  // Possible in case-sensitive folders: "A" and "a", "F.bin" and "f.bin".
  const cases = [
    [["C:\\r\\a\\f.bin", "C:\\r\\A\\f.bin"], "C:\\r\\A", "C:\\r\\a"],
    [["C:\\r\\d\\f.bin", "C:\\r\\d\\F.bin"], null, null]
  ];
  for (const [paths, winner, loser] of cases) {
    const results = [paths, [...paths].reverse()].map((order) => {
      const ledger = createHardLinkLedger({ reliable: true });
      for (const file of order) ledger.add(link2(file, 1n, 77n, 500));
      return { a: ledger.debit(path.dirname(paths[0])), b: ledger.debit(path.dirname(paths[1])), root: ledger.debit("C:\\r"), excluded: ledger.excludedBytes };
    });
    assert.deepEqual(results[0], results[1], `same result in both orders: ${paths.join(" / ")}`);
    assert.equal(results[0].excluded, 500);
    assert.equal(results[0].root, 500, "counted once in the root");
    if (winner) {
      const ledger = createHardLinkLedger({ reliable: true });
      for (const file of paths) ledger.add(link2(file, 1n, 77n, 500));
      assert.equal(ledger.debit(winner), 0, "\"A\" sorts before \"a\" (ordinal)");
      assert.equal(ledger.debit(loser), 500, "the other folder, with the same key, keeps its own debit");
    }
  }
  assert.equal(exactFolder("C:\\"), "C:");
  assert.equal(exactFolder("D:/x/Alfa/"), "D:\\x\\Alfa");
});

test("scan real com pastas que diferem só em maiúsculas (pasta com diferenciação, quando o Windows permite)", async (t) => {
  const { execFileSync } = require("node:child_process");
  fs.mkdirSync(path.join(ROOT, "tmp"), { recursive: true });
  const root = fs.mkdtempSync(path.join(ROOT, "tmp", "hardlinks-case-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // fsutil can report success when it was denied: the folder is checked.
  try {
    execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", root, "enable"], { stdio: "ignore" });
  } catch {
    // Checked below.
  }
  fs.mkdirSync(path.join(root, "a"));
  try {
    fs.mkdirSync(path.join(root, "A"));
  } catch {
    // Not case-sensitive.
  }
  if (fs.readdirSync(root).length !== 2) {
    t.skip("case-sensitive folders need elevation or the WSL feature on this machine; covered by the ledger test above");
    return;
  }
  const original = write(path.join(root, "a", "f.bin"), 64 * KB, 1);
  link(original, path.join(root, "A", "f.bin"));
  const results = [];
  for (let index = 0; index < 2; index += 1) results.push(await scan(root));
  for (const result of results) {
    assert.equal(result.measurement.uniqueBytesStatus, "exact");
    assert.equal(result.measurement.hardLinkBytesExcluded, 64 * KB);
    const folders = result.largeFolders.filter((item) => item.name === "a" || item.name === "A").sort((x, y) => (x.name < y.name ? -1 : 1));
    assert.deepEqual(folders.map((item) => [item.name, item.uniqueSize]), [["A", 64 * KB], ["a", 0]]);
  }
});

test("atribuição por pasta não depende da ordem de enumeração", () => {
  // 40 identities (half above 2^53) with 2 to 4 links in random folders,
  // added in 60 orders.
  let seed = 115;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const folders = ["A", "a", "a b", "a\\x", "_z", "Ä", "ä", "B\\c\\d", "b", "日本"].map((name) => `C:\\r\\${name}`);
  const links = [];
  for (let id = 1; id <= 40; id += 1) {
    const count = 2 + Math.floor(random() * 3);
    const size = 1 + Math.floor(random() * 1000);
    const chosen = new Set();
    while (chosen.size < count) chosen.add(folders[Math.floor(random() * folders.length)]);
    const ino = id % 2 ? BigInt(id) : 2n ** 60n + BigInt(id);
    for (const folder of chosen) links.push(link2(`${folder}\\f${id}`, 1n, ino, size, { nlink: 4 }));
  }
  const snapshot = (order) => {
    const ledger = createHardLinkLedger({ reliable: true });
    for (const item of order) ledger.add(item);
    return JSON.stringify({ excluded: ledger.excludedBytes, debits: [...folders, "C:\\r", "C:\\r\\a", "C:\\r\\B"].map((folder) => ledger.debit(folder)) });
  };
  const expected = snapshot(links);
  assert.notEqual(JSON.parse(expected).excluded, 0);
  for (let round = 0; round < 60; round += 1) {
    const shuffled = [...links];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
    }
    assert.equal(snapshot(shuffled), expected, `order ${round}`);
  }
});

// ---- real scanner -------------------------------------------------------------

test("scan real: totais e tamanhos por pasta iguais à recontagem independente", async (t) => {
  const { root, deep } = buildFixture(t);
  const result = await scan(root);
  const expected = recount([root]);

  assert.equal(result.measurementVersion, 2);
  assert.equal(result.mappedBytes, expected.logical, "mappedBytes stays logical");
  assert.deepEqual(
    { logical: result.measurement.logicalBytes, unique: result.measurement.uniqueBytes, excluded: result.measurement.hardLinkBytesExcluded },
    { logical: expected.logical, unique: expected.unique, excluded: expected.logical - expected.unique }
  );
  assert.equal(result.measurement.allocatedBytes, null, "not measured by the Node engine");
  assert.equal(result.measurement.allocatedBytesStatus, "notMeasured");
  assert.equal(result.measurement.folderAttribution, "smallestPath");
  assert.equal(result.measurement.hardLinks.identityReliable, true);
  assert.equal(result.measurement.hardLinks.linkedFiles, expected.linkedPaths);
  assert.equal(result.measurement.hardLinks.sharedIdentities, expected.shared);
  assert.equal(result.measurement.hardLinks.identityUnavailable, 0);
  assert.equal(result.measurement.uniqueBytesStatus, "exact");
  assert.equal(result.measurement.hardLinks.bigIntStatReads, expected.largeIds, "BigInt lstat only for ids above 2^53");
  assert.ok(deep.length > 260, "long path in the fixture");

  // Every folder: logical size unchanged, unique size by the stated policy.
  const folders = [root, ...result.largeFolders.map((item) => item.path)];
  assert.ok(folders.length >= 12);
  for (const folder of folders) {
    const item = folderOf(result, folder);
    assert.equal(item.size, expected.folderLogical(folder), `logical ${folder}`);
    assert.equal(item.uniqueSize, expected.folderUnique(folder), `unique ${folder}`);
    for (const child of item.children) assert.equal(child.uniqueSize, expected.folderUnique(child.path), `child ${child.path}`);
  }
  // The documented examples.
  assert.equal(folderOf(result, path.join(root, "_Zeta")).uniqueSize, 200 * KB, "_Zeta holds the smallest path");
  assert.equal(folderOf(result, path.join(root, "Alfa", "sub")).uniqueSize, 0);
  assert.equal(folderOf(result, path.join(root, "Alfa", "a b")).uniqueSize, 64 * KB, "\"a b\" wins over \"a\", listed first");
  assert.equal(folderOf(result, path.join(root, "Alfa", "a")).uniqueSize, 0);
  // Same folder: only the second name of a.bin is excluded. "Mesma" also
  // holds the smallest path of sessao.tmp and of the Unicode file, so those
  // bytes are its own and "Temp" keeps none.
  assert.equal(folderOf(result, path.join(root, "Mesma")).size - folderOf(result, path.join(root, "Mesma")).uniqueSize, 300 * KB);
  assert.equal(folderOf(result, path.join(root, "Temp")).uniqueSize, 0);
  assert.equal(folderOf(result, path.join(root, "Ünïcode ção 日本")).uniqueSize, 0);
  assert.ok(!result.largeFolders.some((item) => pathKey(item.path).includes("\\juncao")), "junction not followed");
});

test("scan real com ids acima de 2^53: o scanner usa o valor exato (BigInt), não o Number arredondado", async (t) => {
  const { root } = buildFixture(t);
  const preload = path.join(__dirname, "helpers", "large-file-ids.js");
  const result = await scan(root, { preload });
  const expected = recount([root]);
  assert.equal(result.measurement.hardLinks.bigIntStatReads, expected.linkedPaths, "every linked file read with BigInt");
  assert.equal(result.measurement.hardLinks.identityUnavailable, 0);
  assert.equal(result.measurement.uniqueBytes, expected.unique);
  assert.equal(result.measurement.hardLinks.sharedIdentities, expected.shared);
  for (const item of result.largeFolders) assert.equal(item.uniqueSize, expected.folderUnique(item.path), item.path);
});

test("scan parcial: links fora do escopo contam uma vez; raízes somam o total único", async (t) => {
  const { root } = buildFixture(t);
  const roots = [path.join(root, "Alfa"), path.join(root, "_Zeta")];
  const result = await scan(root, { includedPaths: roots });
  const expected = recount(roots);
  assert.equal(result.measurement.logicalBytes, expected.logical);
  assert.equal(result.measurement.uniqueBytes, expected.unique);
  assert.equal(result.measurement.hardLinks.identitiesWithLinksOutsideScope, expected.outside);
  assert.ok(expected.outside >= 2, "y.bin and longo.bin have links outside");
  const rootItems = roots.map((folder) => folderOf(result, folder));
  assert.equal(rootItems.reduce((sum, item) => sum + item.uniqueSize, 0), result.measurement.uniqueBytes, "roots add up to the unique total");
  assert.equal(rootItems[1].uniqueSize, 200 * KB, "the shared dll belongs to _Zeta in this scope too");
});

test("sem identidade confiável (volume não NTFS): nada é deduplicado", async (t) => {
  const { root } = buildFixture(t);
  const result = await scan(root, { fileSystem: "FAT32" });
  const expected = recount([root]);
  assert.equal(result.measurementVersion, 2);
  assert.equal(result.measurement.uniqueBytes, expected.logical);
  assert.equal(result.measurement.hardLinkBytesExcluded, 0);
  assert.equal(result.measurement.hardLinks.identityReliable, false);
  assert.equal(result.measurement.hardLinks.identityReason, "fileSystem");
  assert.equal(result.measurement.hardLinks.identityUnavailable, expected.linkedPaths);
  for (const item of result.largeFolders) assert.equal(item.uniqueSize, item.size, item.path);
  assert.equal(codes.hardLinkMeasurement(result).identityReliable, false);
  assert.equal(result.measurement.uniqueBytesStatus, "notDeduplicated");
  assert.equal(codes.hardLinkMeasurement(result).uniqueBytesStatus, "notDeduplicated");
});

test("classificação e proteções idênticas às da 1.14.1 no mesmo fixture", async (t) => {
  const { root } = buildFixture(t);
  const legacyScanner = path.join(legacySource().dir, "src", "scanner", "scanner.js");
  const [current, legacy] = await Promise.all([scan(root), runScanner({ scannerPath: legacyScanner, root, keepResult: true, settings: ALL_FOLDERS }).then((run) => run.result)]);
  // The run id and the measurement field are the only expected differences.
  const strip = (item) => {
    const copy = { ...item };
    delete copy.id;
    delete copy.uniqueSize;
    if (copy.children) copy.children = copy.children.map((child) => {
      const rest = { ...child };
      delete rest.uniqueSize;
      return rest;
    });
    return copy;
  };
  assert.deepEqual(current.candidates.map(strip), legacy.candidates.map(strip));
  assert.deepEqual(current.largeFolders.map(strip), legacy.largeFolders.map(strip));
  assert.deepEqual(current.duplicateGroups, legacy.duplicateGroups);
  assert.deepEqual([current.files, current.directories, current.mappedBytes], [legacy.files, legacy.directories, legacy.mappedBytes]);
  // The linked temporary file is still a protected candidate, blocked from moving.
  const temp = current.candidates.find((item) => item.path === path.join(root, "Temp", "sessao.tmp"));
  assert.equal(temp?.riskLevel, "protected");
  assert.equal(temp?.restrictionCode, "linkedContent");
  assert.equal(folderOf(current, path.join(root, "Mesma")).restrictionCode, "linkedContent");
  assert.equal(legacy.measurementVersion, undefined);
});

// ---- versions and comparison --------------------------------------------------------

test("relatórios sem measurementVersion são v1 e não são reinterpretados", () => {
  const dir = path.join(__dirname, "fixtures", "legacy", "scans");
  for (const name of fs.readdirSync(dir)) {
    const result = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    assert.equal(codes.measurementVersion(result), 1, name);
    assert.equal(codes.hardLinkMeasurement(result), null, name);
    assert.equal(result.mappedBytes, 2039431719, `${name}: logical bytes as recorded`);
  }
  for (const value of [undefined, null, 0, -1, 2.5, "2", true]) assert.equal(codes.measurementVersion({ measurementVersion: value }), 1, String(value));
  assert.equal(codes.hardLinkMeasurement({ measurementVersion: 2 }), null, "version 2 without data");
  const lookalike = { mappedBytes: 10, measurement: { logicalBytes: 10, uniqueBytes: 5, hardLinkBytesExcluded: 5, hardLinks: { identityReliable: true } } };
  assert.equal(codes.hardLinkMeasurement(lookalike), null, "no version: measurement data is not read");
  assert.equal(codes.hardLinkMeasurement({ measurementVersion: 2, measurement: { logicalBytes: 10, uniqueBytes: -1, hardLinkBytesExcluded: 0 } }), null);
});

test("comparação entre métodos: equivalentes comparam, diferentes são sinalizados", () => {
  const v2 = (unique, reliable = true) => ({ measurementVersion: 2, measurement: { logicalBytes: 100, uniqueBytes: unique, hardLinkBytesExcluded: 100 - unique, allocatedBytes: null, hardLinks: { identityReliable: reliable } } });
  const v1 = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "legacy", "scans", "v1.14.1.json"), "utf8"));
  assert.deepEqual(codes.compareMeasurement(v2(80), v2(90)), { current: 2, previous: 2, sameMethod: true, uniqueComparable: true });
  assert.deepEqual(codes.compareMeasurement(v2(80), v1), { current: 2, previous: 1, sameMethod: false, uniqueComparable: false });
  assert.deepEqual(codes.compareMeasurement(v1, v1), { current: 1, previous: 1, sameMethod: true, uniqueComparable: false });
  assert.equal(codes.compareMeasurement(v2(80), v2(100, false)).uniqueComparable, false, "unreliable identities are not compared");
  assert.equal(codes.hardLinkMeasurement(v2(80)).allocatedBytes, null);
});

test("identificação incompleta: bytes únicos marcados como parciais e fora da comparação", () => {
  const report = (hardLinks, extra = {}) => ({ measurementVersion: 2, measurement: { logicalBytes: 100, uniqueBytes: 80, hardLinkBytesExcluded: 20, allocatedBytes: null, hardLinks: { identityReliable: true, identityUnavailable: 0, identityChanged: 0, ...hardLinks }, ...extra } });
  const status = (value) => codes.hardLinkMeasurement(value).uniqueBytesStatus;
  assert.equal(status(report({})), "exact");
  assert.equal(status(report({ identityUnavailable: 3 })), "partial");
  assert.equal(status(report({ identityChanged: 1 })), "partial");
  assert.equal(status(report({}, { recheckedBytesWithoutIdentity: 4096 })), "partial", "elevated recheck without identities");
  assert.equal(status(report({ identityReliable: false })), "notDeduplicated");
  // The counters decide; a recorded status can only make it worse.
  assert.equal(status(report({ identityUnavailable: 2 }, { uniqueBytesStatus: "exact" })), "partial");
  assert.equal(status(report({}, { uniqueBytesStatus: "partial" })), "partial");
  assert.equal(status(report({}, { uniqueBytesStatus: "bogus" })), "exact");
  assert.equal(codes.hardLinkMeasurement(report({ identityUnavailable: 2, identityChanged: 1 })).pathsWithoutIdentity, 3);
  assert.equal(codes.compareMeasurement(report({ identityUnavailable: 1 }), report({})).uniqueComparable, false);
  assert.equal(codes.compareMeasurement(report({}), report({})).uniqueComparable, true);
  // The interface labels it: a partial total never shows as plain "Bytes únicos".
  const source = fs.readFileSync(path.join(ROOT, "src", "renderer", "renderer.js"), "utf8");
  const rows = source.slice(source.indexOf("function measurementRows"), source.indexOf("function signedBytes"));
  assert.match(rows, /uniqueBytesStatus === "exact" \? t\("overview\.uniqueSize"\) : t\("overview\.uniqueSizePartial"\)/);
  assert.match(rows, /overview\.hardLinkPartialNote/);
  for (const lang of ["pt-BR", "en-US"]) {
    const texts = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "renderer", "i18n", `${lang}.json`), "utf8"));
    assert.match(JSON.stringify(texts), lang === "pt-BR" ? /Bytes únicos \(parcial\)/ : /Unique bytes \(partial\)/);
  }
});

test("renderer: a correção de hard links nunca aparece como espaço liberado", () => {
  const source = fs.readFileSync(path.join(ROOT, "src", "renderer", "renderer.js"), "utf8");
  const comparison = source.slice(source.indexOf("function buildScanComparison"), source.indexOf("// Rows of the scan report"));
  assert.doesNotMatch(comparison, /hardLinkBytesExcluded|uniqueBytes/, "deltas use logical sizes only");
  for (const lang of ["pt-BR", "en-US"]) {
    const texts = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "renderer", "i18n", `${lang}.json`), "utf8"));
    const flat = JSON.stringify(texts);
    assert.match(flat, lang === "pt-BR" ? /não são espaço liberável/ : /not space that can be freed/);
    assert.match(flat, lang === "pt-BR" ? /não é espaço liberado/ : /not freed space/);
  }
});

test("relatório v2 gravado e relido pelo armazenamento de scans sem perder a medição", async (t) => {
  const { createScanStore } = require("../src/main/scan-store");
  const { root } = buildFixture(t);
  const result = { ...(await scan(root)), id: "1765000000000", drive: { letter: "D:" } };
  const userData = fs.mkdtempSync(path.join(ROOT, "tmp", "hardlinks-store-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const store = createScanStore({ userData });
  await store.save(result);
  const loaded = (await createScanStore({ userData }).load(result.id, { verified: true })).result;
  assert.deepEqual(loaded.measurement, result.measurement);
  assert.equal(loaded.measurementVersion, 2);
  assert.deepEqual(loaded.largeFolders.map((item) => item.uniqueSize), result.largeFolders.map((item) => item.uniqueSize));
});
